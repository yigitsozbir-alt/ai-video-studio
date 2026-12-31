import { Player, type PlayerRef } from '@remotion/player';
import { LoaderCircle, Maximize, Minimize, Pause, Play } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { documentDuration } from '@/core/document';
import { settle } from '@/core/follow';
import { formatDuration, formatTimecode } from '@/core/time';
import { StudioComposition, type StudioProps } from '@/remotion/StudioComposition';
import { EFFECT_BACKEND, outputSize } from '@/remotion/props';
import { Button, IconButton } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { CommandButton } from './CommandButton';
import { useEditor, useEditorState, usePlayback } from './context';

/** The prepared copies have 720 pixels on the short side, so more would not be sharper. */
const PREVIEW_SHORT_SIDE = 720;

/**
 * Without WebCodecs (old browsers, or a plain http address in the local network)
 * Remotion plays sound through audio elements, which it needs to know in advance.
 */
const SHARED_AUDIO_TAGS = typeof AudioDecoder === 'undefined' ? 24 : 5;

interface PreviewProps {
  isCompact: boolean;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

export function Preview({ isCompact, isFullscreen, onToggleFullscreen }: PreviewProps) {
  const editor = useEditor();
  const before = useEditorState((state) => state.history.present);
  const draft = useEditorState((state) => state.draft);
  const media = useEditorState((state) => state.media);
  // While a clip is being trimmed there may be a gap that closes on release. The picture skips it.
  const document = useMemo(() => (draft ? settle(draft, { before, media }) : before), [before, draft, media]);
  const sources = useEditorState((state) => state.sources);
  const player = useRef<PlayerRef>(null);
  const duration = documentDuration(document);
  const { fps, aspect } = document.settings;
  const { width, height } = outputSize(aspect, PREVIEW_SHORT_SIDE);

  const inputProps = useMemo<StudioProps>(() => ({ document, sources }), [document, sources]);

  useEffect(() => (player.current ? editor.playback.attach(player.current) : undefined), [editor]);
  useEffect(() => editor.playback.setDuration(duration), [editor, duration]);

  return (
    <section
      aria-label="Önizleme"
      className={cx('flex min-h-0 min-w-0 flex-col bg-bench', isFullscreen ? 'fixed inset-0 z-40' : 'h-full')}
    >
      <div className={cx('relative min-h-0 flex-1', !isFullscreen && 'm-2 mb-0 md:m-4 md:mb-0')}>
        <Player
          ref={player}
          component={StudioComposition}
          inputProps={inputProps}
          durationInFrames={Math.max(1, duration)}
          fps={fps}
          compositionWidth={width}
          preferredEffectBackend={EFFECT_BACKEND}
          compositionHeight={height}
          numberOfSharedAudioTags={SHARED_AUDIO_TAGS}
          errorFallback={PlayerError}
          // The playhead stays at the end as well.
          moveToBeginningWhenEnded={false}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
        />
        <BufferingIndicator />
      </div>
      <Transport isCompact={isCompact} isFullscreen={isFullscreen} onToggleFullscreen={onToggleFullscreen} />
    </section>
  );
}

function BufferingIndicator() {
  const isWaiting = usePlayback((state) => state.isWaiting);
  if (!isWaiting) return null;
  return (
    <div role="status" className="pointer-events-none absolute inset-0 grid place-items-center">
      <span className="grid size-12 place-items-center rounded-full bg-black/60">
        <LoaderCircle size={24} strokeWidth={1.75} className="animate-spin" aria-hidden />
        <span className="sr-only">Medya yükleniyor</span>
      </span>
    </div>
  );
}

function PlayerError({ error }: { error: Error }) {
  return (
    <div className="grid size-full place-content-center justify-items-center gap-6 bg-panel p-8 text-center text-[28px]">
      <p>Önizleme gösterilemedi</p>
      <p className="max-w-3xl text-soft">{error.message}</p>
      <Button onClick={() => window.location.reload()} className="h-16! px-8! text-[24px]!">
        Sayfayı yenile
      </Button>
    </div>
  );
}

function Transport({ isCompact, isFullscreen, onToggleFullscreen }: PreviewProps) {
  const editor = useEditor();
  const isPlaying = usePlayback((state) => state.isPlaying);
  const duration = useEditorState(() => documentDuration(editor.document));
  return (
    <div className="grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center px-2 md:h-14 md:px-4">
      <Timecode isCompact={isCompact} />
      <div className="flex items-center gap-1">
        <CommandButton id="previousCut" />
        <button
          type="button"
          aria-label={isPlaying ? 'Duraklat' : 'Oynat'}
          title={`${isPlaying ? 'Duraklat' : 'Oynat'} (Boşluk)`}
          disabled={duration === 0}
          onClick={(event) => editor.playback.toggle(event)}
          className="grid size-11 place-items-center rounded-full bg-ink text-bench transition-[background-color,transform] hover:bg-white active:scale-95 disabled:opacity-30 md:size-10"
        >
          {isPlaying ? (
            <Pause size={18} fill="currentColor" strokeWidth={0} aria-hidden />
          ) : (
            <Play size={18} fill="currentColor" strokeWidth={0} className="translate-x-px" aria-hidden />
          )}
        </button>
        <CommandButton id="nextCut" />
      </div>
      <div className="flex justify-end">
        <IconButton
          icon={isFullscreen ? Minimize : Maximize}
          label={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
          shortcut="F"
          onClick={onToggleFullscreen}
        />
      </div>
    </div>
  );
}

/** Written to the page directly, since it changes with every frame. */
function Timecode({ isCompact }: { isCompact: boolean }) {
  const editor = useEditor();
  const current = useRef<HTMLSpanElement>(null);
  const fps = useEditorState((state) => (state.draft ?? state.history.present).settings.fps);
  const duration = useEditorState((state) => documentDuration(state.draft ?? state.history.present));

  useEffect(() => {
    const write = () => {
      if (current.current) current.current.textContent = formatTimecode(editor.playback.frame, fps);
    };
    write();
    return editor.playback.store.subscribe(write);
  }, [editor, fps]);

  return (
    <p className="truncate pl-1 text-xs text-faint tabular-nums md:text-sm">
      <span ref={current} data-testid="timecode" className="text-ink" />
      <span className="px-1.5" aria-hidden>
        /
      </span>
      <span data-testid="duration" aria-label="Toplam süre">
        {isCompact ? formatDuration(duration / fps) : formatTimecode(duration, fps)}
      </span>
    </p>
  );
}
