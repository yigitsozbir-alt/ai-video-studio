import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useStore } from 'zustand';
import { assetOf, documentDuration, laneOf, type ProjectDocument, type Track } from '@/core/document';
import { locateClip, mainTrack } from '@/core/timeline';
import { cx } from '@/ui/cx';
import { useDocument, useEditor, useEditorState } from '../context';
import { ClipView } from './ClipView';
import { EmptyTimeline } from './EmptyTimeline';
import { TimelineGestures, type GestureState } from './gestures';
import { Ruler } from './Ruler';
import { TrackControls } from './TrackControls';

const HEADER_WIDTH = 72;
const INSET = 12;
/** The visible range is rounded to this, so scrolling rarely draws anything new. */
const VIEW_STEP = 256;
const NEW_TRACK_HEIGHT = 4;
/** The ruler stays on top of whatever is scrolled below it. */
const RULER_HEIGHT = 28;

function rowHeight(track: Track, isMain: boolean, isCompact: boolean): number {
  if (isMain) return isCompact ? 60 : 68;
  return track.kind === 'audio' ? 40 : 44;
}

/** Names for screen readers and tooltips, for example "Ses 2". */
function trackNames(document: ProjectDocument): Map<string, string> {
  const main = mainTrack(document);
  const overlays = document.tracks.filter((track) => track.kind === 'video' && track.id !== main.id).toReversed();
  const sounds = document.tracks.filter((track) => track.kind === 'audio');
  return new Map([
    [main.id, 'Ana kanal'],
    ...overlays.map((track, index): [string, string] => [track.id, `Üst kanal ${index + 1}`]),
    ...sounds.map((track, index): [string, string] => [track.id, `Ses kanalı ${index + 1}`]),
  ]);
}

/** Scrolls up or down to a track: into the middle, or just as far as it takes to see all of it. */
function showTrack(scroller: HTMLElement, trackId: string, place: 'middle' | 'nearest'): void {
  const row = scroller.querySelector<HTMLElement>(`[data-track="${trackId}"]`);
  if (!row) return;
  const box = scroller.getBoundingClientRect();
  const top = row.getBoundingClientRect().top - box.top - RULER_HEIGHT;
  const free = scroller.clientHeight - RULER_HEIGHT - row.offsetHeight;
  const gap = Math.max(0, Math.min(6, free / 2));
  if (place === 'middle') scroller.scrollTop += top - free / 2;
  else if (top < gap) scroller.scrollTop += top - gap;
  else if (top > free - gap) scroller.scrollTop += top - free + gap;
}

export function Timeline({ isCompact, onPickFiles }: { isCompact: boolean; onPickFiles: () => void }) {
  const editor = useEditor();
  const document = useDocument();
  const zoom = useEditorState((state) => state.zoom);
  const selectedId = useEditorState((state) => state.selectedId);
  const assets = useEditorState((state) => state.assets);
  const assetsById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);

  const scroller = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const [gestures, setGestures] = useState<TimelineGestures | null>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState({ from: 0, to: 0 });
  const [heldDuration, setHeldDuration] = useState(0);

  const { fps } = document.settings;
  const scale = zoom / fps;
  const headerWidth = isCompact ? 0 : HEADER_WIDTH;
  const inset = isCompact ? Math.round(width / 2) : INSET;
  const lead = headerWidth + inset;
  const duration = documentDuration(document);
  const isEmpty = duration === 0;
  // Behind the end there is room to drop clips. On phones the end stops in the middle.
  const trailing = isCompact ? width - inset : Math.max(200, width * 0.4);
  const contentWidth = lead + Math.max(duration, heldDuration) * scale + trailing;
  const main = mainTrack(document);
  const names = useMemo(() => trackNames(document), [document]);

  /** What the scroll position was set to last, to tell the user's scrolling from ours. */
  const expectedScroll = useRef(0);

  useEffect(() => {
    if (!scroller.current) return;
    const created = new TimelineGestures(editor, scroller.current);
    setGestures(created);
    return () => created.dispose();
  }, [editor]);

  useEffect(() => {
    gestures?.setView({ scale, headerWidth, inset, isCentered: isCompact });
  }, [gestures, scale, headerWidth, inset, isCompact]);

  useEffect(
    () => gestures?.store.subscribe((state) => setHeldDuration(state.heldDuration)),
    [gestures],
  );

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      setWidth(node.clientWidth);
      editor.timelineWidth = node.clientWidth - HEADER_WIDTH - INSET;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [editor]);

  // Show the whole project first, unless that would make the clips tiny or huge.
  const hasZoomed = useRef(false);
  useEffect(() => {
    if (hasZoomed.current || isEmpty || width === 0) return;
    hasZoomed.current = true;
    editor.playback.setDuration(duration);
    if (!isCompact) editor.zoomToFit(100);
    // Many tracks do not fit on a phone, and the one that matters most is not the first.
    if (scroller.current) showTrack(scroller.current, main.id, 'middle');
  }, [editor, isEmpty, width, duration, isCompact, main.id]);

  // A clip that was selected from outside, or was just added, may lie on a track that is out of view.
  const selectedTrack = selectedId && locateClip(document, selectedId)?.track.id;
  useEffect(() => {
    if (selectedTrack && scroller.current && !gestures?.isPressed) showTrack(scroller.current, selectedTrack, 'nearest');
  }, [gestures, selectedId, selectedTrack]);

  /* Keeps a point of the timeline in place while the scale changes. */
  const shown = useRef({ zoom, lead });
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const before = shown.current;
    shown.current = { zoom, lead };
    const wantedAnchor = gestures?.takeZoomAnchor() ?? null;
    if (before.zoom !== zoom || before.lead !== lead) {
      if (isCompact) {
        node.scrollLeft = editor.playback.frame * scale;
      } else {
        const playheadX = before.lead + (editor.playback.frame / fps) * before.zoom - node.scrollLeft;
        const isPlayheadVisible = playheadX >= HEADER_WIDTH && playheadX <= node.clientWidth;
        const anchor = wantedAnchor ?? (isPlayheadVisible ? playheadX : node.clientWidth / 2);
        const seconds = Math.max(0, node.scrollLeft + anchor - before.lead) / before.zoom;
        node.scrollLeft = seconds * zoom + lead - anchor;
      }
      expectedScroll.current = node.scrollLeft;
    }
  }, [editor, gestures, zoom, lead, scale, fps, isCompact]);

  /* The visible range decides which clips and pictures exist at all. */
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const update = () => {
      const left = node.scrollLeft - lead;
      const from = Math.floor(left / VIEW_STEP - 1) * VIEW_STEP;
      const to = Math.ceil((left + node.clientWidth) / VIEW_STEP + 1) * VIEW_STEP;
      setView((current) => (current.from === from && current.to === to ? current : { from, to }));
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    return () => node.removeEventListener('scroll', update);
  }, [lead, zoom, width]);

  /* On phones, scrolling moves the playhead. */
  useEffect(() => {
    const node = scroller.current;
    if (!node || !isCompact || !gestures) return;
    let isFollowing = false;
    const readScroll = () => {
      // Every touch and wheel movement pauses first, so while playing only we scroll.
      if (editor.playback.store.getState().isPlaying || gestures.isHoldingClip) return;
      if (Math.abs(node.scrollLeft - expectedScroll.current) < 1) return;
      expectedScroll.current = node.scrollLeft;
      isFollowing = true;
      editor.playback.seek(node.scrollLeft / scale);
      isFollowing = false;
    };
    const writeScroll = () => {
      if (isFollowing || gestures.isHoldingClip) return;
      node.scrollLeft = editor.playback.frame * scale;
      expectedScroll.current = node.scrollLeft;
    };
    writeScroll();
    gestures.setEndListener(readScroll);
    node.addEventListener('scroll', readScroll, { passive: true });
    const unsubscribe = editor.playback.store.subscribe((state, previous) => {
      if (state.isPlaying && !previous.isPlaying) stopMomentum(node);
      if (state.frame !== previous.frame) writeScroll();
    });
    return () => {
      gestures.setEndListener(null);
      node.removeEventListener('scroll', readScroll);
      unsubscribe();
    };
  }, [editor, gestures, isCompact, scale]);

  /* On larger screens the playhead moves over the content and stays in view. */
  useEffect(() => {
    const node = scroller.current;
    if (!node || isCompact) return;
    const place = () => {
      if (playhead.current) playhead.current.style.transform = `translateX(${editor.playback.frame * scale}px)`;
    };
    place();
    return editor.playback.store.subscribe((state, previous) => {
      if (state.frame === previous.frame) return;
      place();
      if (gestures?.isActive) return;
      const x = lead + state.frame * scale;
      const left = node.scrollLeft + HEADER_WIDTH;
      const right = node.scrollLeft + node.clientWidth - 16;
      if (x < left || x > right) {
        node.scrollLeft = x - HEADER_WIDTH - (node.clientWidth - HEADER_WIDTH) * (state.isPlaying ? 0.08 : 0.4);
      }
    });
  }, [editor, gestures, isCompact, scale, lead]);

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={scroller}
        data-testid="timeline"
        className={cx(
          'relative h-full overflow-auto overscroll-contain bg-panel',
          isCompact ? 'scrollbar-none' : 'scrollbar-quiet',
        )}
      >
        <div
          className="relative flex min-h-full min-w-full"
          style={{ width: contentWidth, '--inset': `${inset}px` } as CSSProperties}
        >
          {!isCompact && (
            <div
              data-no-gesture
              className="sticky left-0 z-30 flex shrink-0 flex-col border-r border-line bg-panel"
              style={{ width: HEADER_WIDTH }}
            >
              <div className="sticky top-0 z-10 shrink-0 border-b border-line bg-panel" style={{ height: RULER_HEIGHT }} />
              <div className="my-auto flex flex-col gap-1.5 py-8">
                {document.tracks.map((track) => (
                  <div
                    key={track.id}
                    className="flex items-center justify-center"
                    style={{ height: rowHeight(track, track.id === main.id, false) }}
                  >
                    {!isEmpty && <TrackControls track={track} name={names.get(track.id) ?? ''} isCompact={false} />}
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="relative flex min-w-0 flex-1 flex-col">
            <Ruler fps={fps} scale={scale} viewFrom={view.from} viewTo={view.to} isCompact={isCompact} />
            <div className="my-auto flex flex-col gap-1.5 py-8">
              {document.tracks.map((track) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  name={names.get(track.id) ?? ''}
                  height={rowHeight(track, track.id === main.id, isCompact)}
                  isCompact={isCompact}
                  gestures={gestures}
                  {...{ assetsById, selectedId, fps, scale, view }}
                />
              ))}
            </div>
            <div className="pointer-events-none absolute inset-y-0" style={{ left: 'var(--inset)' }}>
              {gestures && <GestureLayer gestures={gestures} {...{ assetsById, fps, scale, view }} />}
              {!isCompact && !isEmpty && (
                <div ref={playhead} data-testid="playhead" className="absolute inset-y-0 left-0 z-20 will-change-transform">
                  <PlayheadLine />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {isCompact && !isEmpty && (
        <div data-testid="playhead" className="pointer-events-none absolute inset-y-0 left-1/2 z-20">
          <PlayheadLine />
        </div>
      )}
      {isEmpty && <EmptyTimeline isCompact={isCompact} onPickFiles={onPickFiles} />}
    </div>
  );
}

/** A flicked timeline keeps gliding, which would work against playback. */
function stopMomentum(node: HTMLElement): void {
  node.style.overflow = 'hidden';
  requestAnimationFrame(() => (node.style.overflow = ''));
}

function PlayheadLine() {
  return (
    <>
      <div className="absolute inset-y-0 -left-px w-0.5 bg-ink shadow-[0_0_0_1px_rgb(0_0_0/0.4)]" />
      <svg width="13" height="14" viewBox="0 0 13 14" aria-hidden className="absolute top-2 -left-1.5 text-ink">
        <path d="M0 2a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v5.5L6.5 14 0 7.5Z" fill="currentColor" />
      </svg>
    </>
  );
}

interface SharedRowProps {
  assetsById: Map<string, Parameters<typeof ClipView>[0]['asset'] & object>;
  fps: number;
  scale: number;
  view: { from: number; to: number };
}

function TrackRow({
  track,
  name,
  height,
  isCompact,
  gestures,
  assetsById,
  selectedId,
  fps,
  scale,
  view,
}: SharedRowProps & {
  track: Track;
  name: string;
  height: number;
  isCompact: boolean;
  gestures: TimelineGestures | null;
  selectedId: string | null;
}) {
  const editor = useEditor();
  const liftedId = useLiftedClip(gestures);
  const visible = track.clips.filter(
    (clip) => clip.start * scale < view.to && (clip.start + clip.duration) * scale > view.from,
  );
  return (
    <div
      role="group"
      aria-label={name}
      data-track={track.id}
      data-lane={track.kind}
      className="relative bg-bench/60"
      style={{ height }}
    >
      <div className="absolute inset-y-0" style={{ left: 'var(--inset)' }}>
        {isCompact && track.clips.length > 0 && (
          <div className="absolute inset-y-0 right-full mr-2 flex items-center pointer-coarse:mr-8">
            <TrackControls track={track} name={name} isCompact />
          </div>
        )}
        {visible.map((clip) => (
          <ClipView
            key={clip.id}
            clip={clip}
            asset={assetsById.get(assetOf(clip) ?? '')}
            fps={fps}
            scale={scale}
            height={height}
            viewFrom={view.from}
            viewTo={view.to}
            isSelected={clip.id === selectedId}
            isTrackMuted={track.muted}
            isTrackHidden={track.hidden}
            isLifted={clip.id === liftedId}
            onSelect={selectIn(editor)}
          />
        ))}
      </div>
    </div>
  );
}

/** One stable function per editor, so unchanged clips are not drawn again. */
const selectors = new WeakMap<object, (clipId: string) => void>();
function selectIn(editor: ReturnType<typeof useEditor>): (clipId: string) => void {
  let select = selectors.get(editor);
  if (!select) {
    select = (clipId) => editor.select(clipId);
    selectors.set(editor, select);
  }
  return select;
}

const NOTHING = { subscribe: () => () => {}, getState: () => null, getInitialState: () => null };

function useGestureState<T>(gestures: TimelineGestures | null, selector: (state: GestureState) => T): T | null {
  return useStore<typeof NOTHING | TimelineGestures['store'], T | null>(gestures?.store ?? NOTHING, (state) =>
    state === null ? null : selector(state as GestureState),
  );
}

function useLiftedClip(gestures: TimelineGestures | null): string | null {
  return useGestureState(gestures, (state) => (state.hover?.position ? state.hover.clip.id : null));
}

/** The floating clip, the place where it will land, and the snapping guide. */
function GestureLayer({ gestures, assetsById, fps, scale, view }: SharedRowProps & { gestures: TimelineGestures }) {
  const hover = useStore(gestures.store, (state) => state.hover);
  const guide = useStore(gestures.store, (state) => state.guide);
  return (
    <>
      {guide !== null && (
        <div className="absolute inset-y-0 z-20 w-px bg-mark" style={{ left: guide * scale }} data-testid="snap-guide" />
      )}
      {hover && (
        <>
          <LandingMarker hover={hover} scale={scale} />
          {hover.position && (
            <div
              className="absolute left-0 z-30 opacity-85 drop-shadow-lg"
              style={{ transform: `translate(${hover.position.left}px, ${hover.position.top}px)` }}
            >
              <ClipView
                clip={{ ...hover.clip, start: 0 }}
                asset={assetsById.get(assetOf(hover.clip) ?? '')}
                fps={fps}
                scale={scale}
                height={hover.position.height}
                viewFrom={view.from - hover.position.left}
                viewTo={view.to - hover.position.left}
                isSelected
              />
            </div>
          )}
        </>
      )}
    </>
  );
}

function LandingMarker({ hover, scale }: { hover: NonNullable<GestureState['hover']>; scale: number }) {
  const { landing, clip, rows } = hover;
  const row = rows.find(({ trackId }) => trackId === landing.target.trackId);
  const left = landing.start * scale;
  const width = Math.max(3, clip.duration * scale);
  if (row && landing.type === 'gap') {
    return (
      <div
        data-testid="landing"
        className="absolute z-20 w-1 -translate-x-1/2 rounded-full bg-mark"
        style={{ left, top: row.top - 4, height: row.height + 8 }}
      />
    );
  }
  if (row) {
    return (
      <div
        data-testid="landing"
        className="absolute z-10 rounded-md border-2 border-dashed border-mark bg-mark/15"
        style={{ left, top: row.top, width, height: row.height }}
      />
    );
  }
  // A new track opens above the pictures or below the sounds.
  const lane = laneOf(clip);
  const last = rows.at(-1);
  const top = lane === 'video' ? (rows[0]?.top ?? 0) - 6 - NEW_TRACK_HEIGHT : (last ? last.top + last.height : 0) + 6;
  return (
    <div
      data-testid="landing"
      className="absolute z-20 rounded-full bg-mark"
      style={{ left, top, width, height: NEW_TRACK_HEIGHT }}
    />
  );
}
