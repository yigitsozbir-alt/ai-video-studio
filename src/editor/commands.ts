import {
  AudioLines,
  Copy,
  Magnet,
  Maximize2,
  Minus,
  PanelLeftClose,
  PanelRightClose,
  Plus,
  Redo2,
  SkipBack,
  SkipForward,
  SquareSplitHorizontal,
  TextCursorInput,
  Trash2,
  Type,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import type { MediaMap } from '@/core/asset';
import { clipEnd, type Clip, type ProjectDocument } from '@/core/document';
import { settle } from '@/core/follow';
import {
  canSplit,
  detachAudio,
  duplicateClip,
  removeClip,
  splitClip,
  trimClip,
  updateSettings,
  type AddResult,
  type Edge,
} from '@/core/timeline';
import { locateClip, mainTrack } from '@/core/tracks';
import { documentOf, type Editor } from './editor';

/**
 * Everything a button, a shortcut or the help can offer. The same command backs
 * all of them, so they cannot drift apart.
 */
export interface Command {
  label: string;
  /** Shorter label for the toolbar on phones. */
  shortLabel?: string;
  icon: LucideIcon;
  keys?: string;
  isEnabled?: (context: CommandContext) => boolean;
  /** For switches. */
  isOn?: (context: CommandContext) => boolean;
  run: (editor: Editor) => void;
}

export interface CommandContext {
  document: ProjectDocument;
  media: MediaMap;
  selectedId: string | null;
  frame: number;
  canUndo: boolean;
  canRedo: boolean;
  isSnapping: boolean;
}

export function contextOf(editor: Editor): CommandContext {
  const state = editor.store.getState();
  return {
    document: documentOf(state),
    media: state.media,
    selectedId: state.selectedId,
    frame: editor.playback.frame,
    canUndo: state.history.past.length > 0,
    canRedo: state.history.future.length > 0,
    isSnapping: state.isSnapping,
  };
}

const selectedClip = ({ document, selectedId }: Pick<CommandContext, 'document' | 'selectedId'>): Clip | null =>
  (selectedId && locateClip(document, selectedId)?.clip) || null;

/** The clip a cut at the playhead applies to: the selected one, else the main track, else the top one. */
export function clipToCut(context: Pick<CommandContext, 'document' | 'selectedId' | 'frame'>): Clip | null {
  const isUnderPlayhead = (clip: Clip) => canSplit(clip, context.frame);
  const selected = selectedClip(context);
  if (selected && isUnderPlayhead(selected)) return selected;
  return (
    mainTrack(context.document).clips.find(isUnderPlayhead) ??
    context.document.tracks.flatMap((track) => track.clips).find(isUnderPlayhead) ??
    null
  );
}

function trimToPlayhead(editor: Editor, edge: Edge): void {
  const context = contextOf(editor);
  const clip = clipToCut(context);
  if (!clip) return;
  const { frame, media } = context;
  editor.edit((before) => settle(trimClip(before, clip.id, edge, frame, media), { before, media }));
  editor.select(clip.id);
  // On the main track the rest moves up, so the picture under the playhead does too.
  const trimmed = locateClip(editor.document, clip.id)?.clip;
  if (trimmed) editor.playback.seek(edge === 'start' ? trimmed.start : clipEnd(trimmed));
}

/** Deletes the selected clip. What lay on it goes too, and that may be out of sight. */
function removeSelected(editor: Editor, options?: { ripple: boolean }): void {
  const { selectedId } = editor.store.getState();
  if (!selectedId) return;
  editor.commitPreview();
  const before = editor.document;
  editor.edit((document) => removeClip(document, selectedId, options));
  const gone = before.tracks.flatMap(({ clips }) => clips).filter(({ id }) => id !== selectedId && !locateClip(editor.document, id));
  if (gone.length > 0) editor.notify(`Klibin üzerindeki ${countKinds(gone)} silindi.`);
}

/** “2 yazı ve 1 ses de” */
function countKinds(clips: readonly Clip[]): string {
  const count = (isKind: (clip: Clip) => boolean, noun: string) => ({ text: `${clips.filter(isKind).length} ${noun}`, isThere: clips.some(isKind) });
  const kinds = [
    count(({ kind }) => kind === 'text', 'yazı da'),
    count(({ kind }) => kind === 'video' || kind === 'image', 'görüntü de'),
    count(({ kind }) => kind === 'audio', 'ses de'),
  ].filter(({ isThere }) => isThere);
  // Only the last one takes the particle.
  return kinds.map(({ text }, index) => (index === kinds.length - 1 ? text : text.replace(/ d[ae]$/, ''))).join(' ve ');
}

function applyResult(editor: Editor, result: AddResult | null): void {
  if (!result) return;
  editor.edit(() => result.document);
  editor.select(result.clipId);
}

/** Clip edges in order, for jumping from cut to cut. */
function cuts(document: ProjectDocument): number[] {
  const edges = new Set([0]);
  for (const track of document.tracks) {
    for (const clip of track.clips) edges.add(clip.start).add(clipEnd(clip));
  }
  return [...edges].toSorted((a, b) => a - b);
}

export const commands = {
  undo: {
    label: 'Geri al',
    icon: Undo2,
    keys: 'Ctrl+Z',
    isEnabled: (context) => context.canUndo,
    run: (editor) => editor.undo(),
  },
  redo: {
    label: 'Yinele',
    icon: Redo2,
    keys: 'Ctrl+Shift+Z',
    isEnabled: (context) => context.canRedo,
    run: (editor) => editor.redo(),
  },
  split: {
    label: 'Oynatma çizgisinden böl',
    shortLabel: 'Böl',
    icon: SquareSplitHorizontal,
    keys: 'S',
    isEnabled: (context) => clipToCut(context) !== null,
    run: (editor) => {
      const context = contextOf(editor);
      const clip = clipToCut(context);
      const result = clip && splitClip(context.document, clip.id, context.frame);
      if (!result) return;
      editor.edit(() => result.document);
      editor.select(result.rightId);
    },
  },
  trimStart: {
    label: 'Çizginin öncesini sil',
    shortLabel: 'Öncesini sil',
    icon: PanelLeftClose,
    keys: 'Q',
    isEnabled: (context) => clipToCut(context) !== null,
    run: (editor) => trimToPlayhead(editor, 'start'),
  },
  trimEnd: {
    label: 'Çizginin sonrasını sil',
    shortLabel: 'Sonrasını sil',
    icon: PanelRightClose,
    keys: 'W',
    isEnabled: (context) => clipToCut(context) !== null,
    run: (editor) => trimToPlayhead(editor, 'end'),
  },
  remove: {
    label: 'Klibi sil',
    shortLabel: 'Sil',
    icon: Trash2,
    keys: 'Delete',
    isEnabled: (context) => selectedClip(context) !== null,
    run: (editor) => removeSelected(editor),
  },
  removeAndClose: {
    label: 'Klibi sil ve boşluğu kapat',
    icon: Trash2,
    keys: 'Shift+Delete',
    isEnabled: (context) => selectedClip(context) !== null,
    run: (editor) => removeSelected(editor, { ripple: true }),
  },
  duplicate: {
    label: 'Klibi çoğalt',
    shortLabel: 'Çoğalt',
    icon: Copy,
    keys: 'Ctrl+D',
    isEnabled: (context) => selectedClip(context) !== null,
    run: (editor) => {
      const { selectedId } = editor.store.getState();
      if (selectedId) applyResult(editor, duplicateClip(editor.document, selectedId, editor.media));
    },
  },
  addTitle: {
    label: 'Yazı ekle',
    icon: Type,
    keys: 'T',
    run: (editor) => editor.addTitle(),
  },
  detachAudio: {
    label: 'Sesi videodan ayır',
    shortLabel: 'Sesi ayır',
    icon: AudioLines,
    isEnabled: (context) => {
      const clip = selectedClip(context);
      return clip?.kind === 'video' && !clip.muted && Boolean(context.media[clip.assetId]?.hasAudio);
    },
    run: (editor) => {
      const { selectedId } = editor.store.getState();
      if (selectedId) applyResult(editor, detachAudio(editor.document, selectedId, editor.media));
    },
  },
  magnet: {
    label: 'Ana kanaldaki boşlukları kapat',
    icon: Magnet,
    isOn: (context) => context.document.settings.magnet,
    run: (editor) =>
      editor.edit((document) => updateSettings(document, { magnet: !document.settings.magnet })),
  },
  snap: {
    label: 'Kenarlara yapış',
    icon: TextCursorInput,
    keys: 'N',
    isOn: (context) => context.isSnapping,
    run: (editor) => editor.store.setState((state) => ({ isSnapping: !state.isSnapping })),
  },
  zoomOut: {
    label: 'Uzaklaştır',
    icon: Minus,
    keys: '-',
    run: (editor) => editor.setZoom(editor.store.getState().zoom / 1.5),
  },
  zoomIn: {
    label: 'Yakınlaştır',
    icon: Plus,
    keys: '+',
    run: (editor) => editor.setZoom(editor.store.getState().zoom * 1.5),
  },
  zoomToFit: {
    label: 'Tümünü göster',
    icon: Maximize2,
    keys: 'Shift+Z',
    run: (editor) => editor.zoomToFit(),
  },
  previousCut: {
    label: 'Önceki kesim',
    icon: SkipBack,
    keys: 'Yukarı ok',
    isEnabled: (context) => context.frame > 0,
    run: (editor) =>
      editor.playback.seek(cuts(editor.document).findLast((cut) => cut < editor.playback.frame) ?? 0),
  },
  nextCut: {
    label: 'Sonraki kesim',
    icon: SkipForward,
    keys: 'Aşağı ok',
    isEnabled: (context) => cuts(context.document).some((cut) => cut > context.frame),
    run: (editor) =>
      editor.playback.seek(
        cuts(editor.document).find((cut) => cut > editor.playback.frame) ?? editor.playback.duration,
      ),
  },
} satisfies Record<string, Command>;

export type CommandId = keyof typeof commands;

export function runCommand(editor: Editor, id: CommandId): void {
  const command: Command = commands[id];
  if (command.isEnabled && !command.isEnabled(contextOf(editor))) return;
  command.run(editor);
}
