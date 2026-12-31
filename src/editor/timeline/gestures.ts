import { createStore, type StoreApi } from 'zustand/vanilla';
import type { AssetKind } from '@/core/asset';
import { clipEnd, documentDuration, laneOf, type Clip, type TrackKind } from '@/core/document';
import { settle } from '@/core/follow';
import { createClip, findSnap, moveClip, snapTargets, trimClip, type Edge } from '@/core/timeline';
import { locateClip, mainTrack } from '@/core/tracks';
import type { Editor } from '../editor';
import { edgeScroll, findLanding, fixedEdges, trackAt, type Landing, type Row } from './geometry';

/** Marks drags that start in the media panel. */
export const ASSET_DRAG_TYPE = 'application/x-studio-asset';

export interface TimelineView {
  /** Pixels per frame. */
  scale: number;
  /** Width of the column with the track controls, which covers the content. */
  headerWidth: number;
  /** Pixels between that column and the first frame. */
  inset: number;
  /** The playhead stays in the middle and the content moves below it. */
  isCentered: boolean;
}

export interface GestureState {
  /** Something is held over the timeline. */
  hover: {
    clip: Clip;
    /** Position of the floating copy, or null while the browser draws it. */
    position: { left: number; top: number; height: number } | null;
    landing: Landing;
    rows: Row[];
  } | null;
  /** Frame with a vertical guide. */
  guide: number | null;
  trimmedId: string | null;
  /** Length to reserve, so the content does not shrink under the finger. */
  heldDuration: number;
}

type Gesture =
  | { type: 'pending'; clip: Clip; x: number; y: number; timer: ReturnType<typeof setTimeout> | null }
  | { type: 'move'; clip: Clip; grabFrames: number; grabTop: number; height: number; rows: Row[] }
  | { type: 'trim'; clipId: string; edge: Edge; offset: number; targets: number[]; slop: number; hasMoved: boolean }
  | { type: 'scrub'; targets: number[] }
  | { type: 'pan'; x: number; scrollLeft: number }
  | { type: 'drop'; clip: Clip; assetId: string | null; rows: Row[] };

const IDLE: GestureState = { hover: null, guide: null, trimmedId: null, heldDuration: 0 };

const LONG_PRESS_MS = 300;
const DRAG_DISTANCE = 4;
const TOUCH_SLOP = 10;
const SNAP_PIXELS = 8;

/**
 * Mouse, touch and drag-and-drop on the timeline.
 *
 * With a finger, a quick movement scrolls and a long press picks a clip up, so
 * both work on the same surface. Events are handled on the scrolling element
 * instead of the clips, because a clip may be scrolled out of the document while
 * it is being dragged.
 */
export class TimelineGestures {
  readonly store: StoreApi<GestureState> = createStore(() => IDLE);
  readonly #editor: Editor;
  readonly #scroller: HTMLElement;
  readonly #listeners = new AbortController();
  #view: TimelineView = { scale: 1, headerWidth: 0, inset: 0, isCentered: false };
  #gesture: Gesture | null = null;
  #pointer = { x: 0, y: 0 };
  #origin = { x: 0, y: 0 };
  #animation = 0;
  #ignoreClick = false;
  #pinch: { distance: number; zoom: number } | null = null;
  #zoomAnchor: number | null = null;
  #onEnd: (() => void) | null = null;

  constructor(editor: Editor, scroller: HTMLElement) {
    this.#editor = editor;
    this.#scroller = scroller;
    const { signal } = this.#listeners;
    const on = <K extends keyof HTMLElementEventMap>(
      name: K,
      listener: (event: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => scroller.addEventListener(name, listener, { ...options, signal });
    on('pointerdown', this.#onPointerDown);
    on('pointermove', this.#onPointerMove);
    on('pointerup', this.#onPointerUp);
    on('pointercancel', () => this.cancel());
    on('click', this.#onClick);
    on('wheel', this.#onWheel, { passive: false });
    on('touchstart', this.#onTouchStart, { passive: true });
    // Must be able to stop the browser from scrolling once a clip is picked up.
    on('touchmove', this.#onTouchMove, { passive: false });
    on('touchend', () => (this.#pinch = null));
    on('contextmenu', (event) => {
      if (this.#gesture) event.preventDefault();
    });
    on('dragover', this.#onDragOver);
    on('dragleave', this.#onDragLeave);
    on('drop', this.#onDrop);
    // Safari on iOS would zoom the page.
    scroller.addEventListener('gesturestart', (event) => event.preventDefault(), { signal });
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !this.isActive) return;
        event.preventDefault();
        event.stopPropagation();
        this.cancel();
      },
      { signal, capture: true },
    );
  }

  /** True while the timeline follows the pointer. */
  get isActive(): boolean {
    return this.#gesture !== null && this.#gesture.type !== 'pending';
  }

  /** True from the moment something is touched, whatever comes of it. */
  get isPressed(): boolean {
    return this.#gesture !== null;
  }

  /** True while a clip is held. Scrolling then has nothing to do with the playhead. */
  get isHoldingClip(): boolean {
    const type = this.#gesture?.type;
    return type === 'move' || type === 'trim' || type === 'drop';
  }

  /** Called after a gesture that may have scrolled the content. */
  setEndListener(listener: (() => void) | null): void {
    this.#onEnd = listener;
  }

  /**
   * Distance from the left where the last change of scale should keep the
   * content still, or null if any place will do. Can be read once.
   */
  takeZoomAnchor(): number | null {
    const anchor = this.#zoomAnchor;
    this.#zoomAnchor = null;
    return anchor;
  }

  setView(view: TimelineView): void {
    this.#view = view;
    if (this.isActive) this.#update();
  }

  dispose(): void {
    this.cancel();
    this.#listeners.abort();
  }

  cancel(): void {
    const gesture = this.#gesture;
    if (!gesture) return;
    this.#stop();
    if (gesture.type === 'trim') {
      this.#editor.cancelPreview();
      this.#editor.playback.peek(null);
    }
    if (gesture.type !== 'pending') this.#onEnd?.();
  }

  /* ---------------------------------------------------------------- */
  /* Positions                                                         */
  /* ---------------------------------------------------------------- */

  #frameAt(clientX: number): number {
    const { left } = this.#scroller.getBoundingClientRect();
    const { headerWidth, inset, scale } = this.#view;
    return (clientX - left + this.#scroller.scrollLeft - headerWidth - inset) / scale;
  }

  #heightAt(clientY: number): number {
    return clientY - this.#scroller.getBoundingClientRect().top + this.#scroller.scrollTop;
  }

  #measureRows(): Row[] {
    const rows = this.#scroller.querySelectorAll<HTMLElement>('[data-track]');
    return [...rows].map((row) => ({
      trackId: row.dataset.track!,
      kind: row.dataset.lane as TrackKind,
      top: this.#heightAt(row.getBoundingClientRect().top),
      height: row.offsetHeight,
    }));
  }

  get #snapDistance(): number {
    return this.#editor.store.getState().isSnapping ? SNAP_PIXELS / this.#view.scale : 0;
  }

  /** How far the pointer is from where it was pressed. */
  get #distance(): number {
    return Math.hypot(this.#pointer.x - this.#origin.x, this.#pointer.y - this.#origin.y);
  }

  /* ---------------------------------------------------------------- */
  /* Pointer                                                           */
  /* ---------------------------------------------------------------- */

  readonly #onPointerDown = (event: PointerEvent): void => {
    this.#ignoreClick = false;
    if (this.#gesture || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const { target } = event;
    if (target.closest('[data-no-gesture]')) return;
    this.#pointer = this.#origin = { x: event.clientX, y: event.clientY };
    const clipId = target.closest<HTMLElement>('[data-clip]')?.dataset.clip;
    const located = clipId ? locateClip(this.#editor.document, clipId) : null;
    const edge = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as Edge | undefined;
    const isTouch = event.pointerType === 'touch';

    if (located && edge) {
      event.preventDefault();
      this.#startTrim(located.clip, edge, isTouch ? TOUCH_SLOP : 0);
      this.#scroller.setPointerCapture(event.pointerId);
    } else if (located) {
      const { pointerId } = event;
      const lift = () => {
        this.#startMove();
        this.#scroller.setPointerCapture(pointerId);
        navigator.vibrate?.(10);
      };
      if (!isTouch) this.#editor.select(located.clip.id);
      this.#gesture = {
        type: 'pending',
        clip: located.clip,
        ...this.#origin,
        timer: isTouch ? setTimeout(lift, LONG_PRESS_MS) : null,
      };
    } else if (this.#view.isCentered) {
      this.#editor.playback.pause();
      // A finger scrolls by itself, a mouse in a narrow window needs help.
      if (!isTouch) this.#begin({ type: 'pan', x: event.clientX, scrollLeft: this.#scroller.scrollLeft }, event);
    } else if (!isTouch || target.closest('[data-testid="ruler"]')) {
      if (!target.closest('[data-testid="ruler"]')) this.#editor.select(null);
      this.#begin({ type: 'scrub', targets: snapTargets(this.#editor.document, 0) }, event);
      this.#update();
    }
  };

  readonly #onPointerMove = (event: PointerEvent): void => {
    if (!event.isPrimary || !this.#gesture) return;
    this.#pointer = { x: event.clientX, y: event.clientY };
    if (this.#gesture.type === 'pending') {
      if (this.#gesture.timer !== null) {
        if (this.#distance > TOUCH_SLOP) this.#stop();
      } else if (this.#distance > DRAG_DISTANCE) {
        this.#startMove();
        this.#scroller.setPointerCapture(event.pointerId);
        this.#update();
      }
      return;
    }
    this.#update();
  };

  readonly #onPointerUp = (event: PointerEvent): void => {
    if (!event.isPrimary || !this.#gesture) return;
    const gesture = this.#gesture;
    if (gesture.type === 'pending') return this.#stop();
    this.#pointer = { x: event.clientX, y: event.clientY };
    this.#update();
    const { hover } = this.store.getState();
    this.#ignoreClick = true;
    this.#stop();
    if (gesture.type === 'move' && hover) {
      this.#editor.edit((document) => moveClip(document, gesture.clip.id, hover.landing.target, this.#editor.media));
    }
    if (gesture.type === 'trim') {
      this.#editor.commitPreview();
      this.#editor.playback.peek(null);
      if (!gesture.hasMoved) this.#selectBelow(gesture.clipId);
    }
    this.#onEnd?.();
  };

  /** For fingers the handles lie above the clips beside, which can be tapped all the same. */
  #selectBelow(clipId: string): void {
    const { x, y } = this.#pointer;
    const clips = document.elementsFromPoint(x, y).map((element) => element.closest<HTMLElement>('[data-clip]')?.dataset.clip);
    const below = clips.find((id) => id && id !== clipId);
    if (below) this.#editor.select(below);
  }

  readonly #onClick = (event: MouseEvent): void => {
    if (this.#ignoreClick) {
      this.#ignoreClick = false;
      return;
    }
    // A tap beside the clips. With a mouse this already happened on pointer down.
    if (event.target instanceof Element && !event.target.closest('[data-clip], button')) this.#editor.select(null);
  };

  #begin(gesture: Gesture, event: PointerEvent): void {
    this.#gesture = gesture;
    this.#scroller.setPointerCapture(event.pointerId);
    this.#hold();
  }

  #startMove(): void {
    if (this.#gesture?.type !== 'pending') return;
    const { clip, x, y, timer } = this.#gesture;
    if (timer !== null) clearTimeout(timer);
    const rows = this.#measureRows();
    const trackId = locateClip(this.#editor.document, clip.id)?.track.id;
    const row = rows.find((candidate) => candidate.trackId === trackId);
    this.#editor.select(clip.id);
    this.#editor.playback.pause();
    this.#gesture = {
      type: 'move',
      clip,
      grabFrames: this.#frameAt(x) - clip.start,
      grabTop: row ? this.#heightAt(y) - row.top : 0,
      height: row?.height ?? 40,
      rows,
    };
    this.#hold();
    this.#update();
  }

  /** The edge follows once the pointer is further than `slop` from where it was pressed. A finger never stays quite still. */
  #startTrim(clip: Clip, edge: Edge, slop: number): void {
    // A text that is still being written counts as finished.
    this.#editor.commitPreview();
    const { document, media, playback } = this.#editor;
    if (!locateClip(document, clip.id)) return;
    this.#editor.select(clip.id);
    playback.pause();
    const edgeFrame = edge === 'start' ? clip.start : clipEnd(clip);
    const targets = [0, playback.frame, edgeFrame, ...fixedEdges(document, clip, edge, media)];
    const offset = this.#frameAt(this.#pointer.x) - edgeFrame;
    this.#gesture = { type: 'trim', clipId: clip.id, edge, offset, targets, slop, hasMoved: false };
    this.store.setState({ trimmedId: clip.id });
    this.#hold();
  }

  #hold(): void {
    this.store.setState({ heldDuration: documentDuration(this.#editor.document) });
    cancelAnimationFrame(this.#animation);
    this.#animation = requestAnimationFrame(this.#tick);
  }

  #stop(): void {
    if (this.#gesture?.type === 'pending' && this.#gesture.timer !== null) clearTimeout(this.#gesture.timer);
    this.#gesture = null;
    cancelAnimationFrame(this.#animation);
    if (this.store.getState() !== IDLE) this.store.setState(IDLE, true);
  }

  /** Scrolls while something is held near the edge. */
  readonly #tick = (): void => {
    this.#animation = requestAnimationFrame(this.#tick);
    const gesture = this.#gesture;
    if (!gesture || gesture.type === 'pan' || gesture.type === 'pending') return;
    if (this.#distance <= DRAG_DISTANCE && gesture.type !== 'drop') return;
    const { left, right, top, bottom } = this.#scroller.getBoundingClientRect();
    const byX = edgeScroll(this.#pointer.x, left + this.#view.headerWidth, right);
    const byY =
      gesture.type === 'move' || gesture.type === 'drop' ? edgeScroll(this.#pointer.y, top, bottom) / 3 : 0;
    if (byX === 0 && byY === 0) return;
    const before = [this.#scroller.scrollLeft, this.#scroller.scrollTop];
    this.#scroller.scrollBy(byX, byY);
    if (this.#scroller.scrollLeft !== before[0] || this.#scroller.scrollTop !== before[1]) this.#update();
  };

  /** Applies the current pointer position to the running gesture. */
  #update(): void {
    const gesture = this.#gesture;
    const editor = this.#editor;
    if (!gesture) return;
    switch (gesture.type) {
      case 'pending':
        return;
      case 'pan':
        this.#scroller.scrollLeft = gesture.scrollLeft - (this.#pointer.x - gesture.x);
        return;
      case 'scrub': {
        const frame = Math.round(this.#frameAt(this.#pointer.x));
        const snap = findSnap([frame], gesture.targets, this.#snapDistance * 0.75);
        editor.playback.seek(frame + (snap?.delta ?? 0));
        return;
      }
      case 'trim':
        gesture.hasMoved ||= this.#distance > gesture.slop;
        if (gesture.hasMoved) this.#updateTrim(gesture);
        return;
      case 'move': {
        const start = this.#frameAt(this.#pointer.x) - gesture.grabFrames;
        const landing = this.#land(gesture.clip, start, gesture.rows);
        this.store.setState({
          hover: {
            clip: gesture.clip,
            position: {
              left: (landing.guide === null ? start : landing.start) * this.#view.scale,
              top: this.#heightAt(this.#pointer.y) - gesture.grabTop,
              height: gesture.height,
            },
            landing,
            rows: gesture.rows,
          },
          guide: landing.guide,
        });
        return;
      }
      case 'drop': {
        const landing = this.#land(gesture.clip, this.#frameAt(this.#pointer.x), gesture.rows);
        this.store.setState({
          hover: { clip: gesture.clip, position: null, landing, rows: gesture.rows },
          guide: landing.guide,
        });
      }
    }
  }

  #updateTrim({ clipId, edge, offset, targets }: Extract<Gesture, { type: 'trim' }>): void {
    const editor = this.#editor;
    const { media } = editor;
    const wanted = Math.round(this.#frameAt(this.#pointer.x) - offset);
    const snap = findSnap([wanted], targets, this.#snapDistance);
    const frame = wanted + (snap?.delta ?? 0);
    editor.preview((before) => {
      const trimmed = trimClip(before, clipId, edge, frame, media);
      // Trimming the end moves the following clips at once. At the start the
      // handle stays under the pointer, and the gap closes on release.
      return edge === 'end' ? settle(trimmed, { before, media }) : trimmed;
    });
    const clip = locateClip(editor.document, clipId)?.clip;
    const shown = locateClip(settle(editor.document), clipId)?.clip;
    if (!clip || !shown) return;
    editor.playback.peek(edge === 'start' ? shown.start : clipEnd(shown) - 1);
    const edgeFrame = edge === 'start' ? clip.start : clipEnd(clip);
    this.store.setState({ guide: snap && snap.target === edgeFrame ? edgeFrame : null });
  }

  #land(clip: Clip, start: number, rows: Row[]): Landing {
    const { document, playback } = this.#editor;
    const main = mainTrack(document);
    const lane = laneOf(clip);
    // The first picture always belongs on the main track.
    const isMainFree = main.clips.every((other) => other.id === clip.id);
    const trackId =
      lane === 'video' && isMainFree ? main.id : trackAt(rows, lane, this.#heightAt(this.#pointer.y));
    return findLanding(document, clip, { trackId, start }, { playhead: playback.frame, snapDistance: this.#snapDistance });
  }

  /* ---------------------------------------------------------------- */
  /* Zoom                                                              */
  /* ---------------------------------------------------------------- */

  readonly #onWheel = (event: WheelEvent): void => {
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    const deltaX = event.deltaX * unit;
    const deltaY = event.deltaY * unit;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      this.#zoomAnchor = event.clientX - this.#scroller.getBoundingClientRect().left;
      const { zoom } = this.#editor.store.getState();
      // Trackpads send many small steps, wheels a few large ones.
      this.#editor.setZoom(zoom * Math.exp(-Math.max(-25, Math.min(25, deltaY)) * 0.01));
    } else if (!event.shiftKey && Math.abs(deltaY) > Math.abs(deltaX)) {
      const isTall = this.#scroller.scrollHeight > this.#scroller.clientHeight + 1;
      if (isTall) return;
      // Nothing to scroll vertically, so the wheel moves along the time.
      event.preventDefault();
      if (this.#view.isCentered) this.#editor.playback.pause();
      this.#scroller.scrollLeft += deltaY;
    } else if (this.#view.isCentered && deltaX !== 0) {
      this.#editor.playback.pause();
    }
  };

  readonly #onTouchStart = (event: TouchEvent): void => {
    if (event.touches.length === 1) {
      if (this.#view.isCentered) this.#editor.playback.pause();
      return;
    }
    if (event.touches.length !== 2 || this.isActive) return;
    this.cancel();
    this.#pinch = { distance: touchDistance(event), zoom: this.#editor.store.getState().zoom };
  };

  readonly #onTouchMove = (event: TouchEvent): void => {
    if (this.#pinch && event.touches.length === 2) {
      if (event.cancelable) event.preventDefault();
      const middle = (event.touches[0]!.clientX + event.touches[1]!.clientX) / 2;
      this.#zoomAnchor = middle - this.#scroller.getBoundingClientRect().left;
      this.#editor.setZoom((this.#pinch.zoom * touchDistance(event)) / this.#pinch.distance);
    } else if (this.isActive && event.cancelable) {
      event.preventDefault();
    }
  };

  /* ---------------------------------------------------------------- */
  /* Drag and drop from the media panel or the computer                */
  /* ---------------------------------------------------------------- */

  readonly #onDragOver = (event: DragEvent): void => {
    const transfer = event.dataTransfer;
    if (!transfer) return;
    if (this.#gesture?.type !== 'drop') {
      const dragged = this.#draggedClip(transfer);
      if (!dragged) return;
      this.#gesture = { type: 'drop', ...dragged, rows: this.#measureRows() };
      this.#hold();
    }
    event.preventDefault();
    event.stopPropagation();
    transfer.dropEffect = 'copy';
    this.#pointer = { x: event.clientX, y: event.clientY };
    this.#update();
  };

  readonly #onDragLeave = (event: DragEvent): void => {
    const isInside = event.relatedTarget instanceof Node && this.#scroller.contains(event.relatedTarget);
    if (!isInside && this.#gesture?.type === 'drop') this.cancel();
  };

  readonly #onDrop = (event: DragEvent): void => {
    const gesture = this.#gesture;
    const { hover } = this.store.getState();
    if (gesture?.type !== 'drop' || !hover) return;
    event.preventDefault();
    event.stopPropagation();
    this.#stop();
    if (gesture.assetId) this.#editor.addToTimeline(gesture.assetId, hover.landing.target);
    else this.#editor.upload([...(event.dataTransfer?.files ?? [])], hover.landing.target);
    this.#onEnd?.();
  };

  /** A stand-in for what is being dragged. The browser reveals files only after the drop. */
  #draggedClip(transfer: DataTransfer): { clip: Clip; assetId: string | null } | null {
    const editor = this.#editor;
    const { fps } = editor.document.settings;
    const assetId = editor.draggedAssetId;
    const media = assetId ? editor.media[assetId] : undefined;
    if (assetId && media && transfer.types.includes(ASSET_DRAG_TYPE)) {
      return { clip: createClip(assetId, media, fps), assetId };
    }
    if (!transfer.types.includes('Files')) return null;
    const isAudio = [...transfer.items].some((item) => item.type.startsWith('audio/'));
    const kind: AssetKind = isAudio ? 'audio' : 'video';
    const info = { kind, duration: 3, hasAudio: true, width: 0, height: 0, fps };
    return { clip: createClip('file', info, fps), assetId: null };
  }
}

function touchDistance(event: TouchEvent): number {
  const [first, second] = [event.touches[0]!, event.touches[1]!];
  return Math.max(1, Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY));
}
