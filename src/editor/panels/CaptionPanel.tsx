import { Captions as CaptionsIcon, Check, Download, ListPlus, Trash2 } from 'lucide-react';
import { memo, useEffect, useMemo, useRef } from 'react';
import { saveText } from '@/client/files';
import { captionCues, rewordLine, toSrt, type Cue } from '@/core/captions';
import { DEFAULT_CAPTION_STYLE, type CaptionLine, type CaptionStyle, type ProjectDocument } from '@/core/document';
import { formatDuration } from '@/core/time';
import { updateCaptionLine, updateCaptions } from '@/core/timeline';
import { analysisText } from '@/film/words';
import { Button } from '@/ui/Button';
import { ColorField } from '@/ui/ColorField';
import { cx } from '@/ui/cx';
import { Disclosure } from '@/ui/Disclosure';
import { Notice } from '@/ui/Notice';
import { Progress } from '@/ui/Progress';
import { Select } from '@/ui/Select';
import { Slider } from '@/ui/Slider';
import { Switch } from '@/ui/Switch';
import { useDocument, useEditor, useEditorState, usePlayback } from '../context';
import { percent } from './formats';
import { FONT_NAMES } from './names';
import { InkControls, LetterControls } from './TypeControls';
import { useLiveText } from './useLiveText';

/** A caption as it can be heard in the video. A line comes twice when its footage does. */
interface Row {
  key: string;
  line: CaptionLine;
  cue: Cue;
}

function rowsOf({ captions, ...document }: Pick<ProjectDocument, 'captions' | 'settings' | 'tracks'>): Row[] {
  if (!captions) return [];
  // Whole lines are easier to read than the few words that are on screen together.
  const cues = captionCues({ ...document, captions: { ...captions, style: { ...captions.style, wordsAtOnce: null } } });
  const lines = new Map(captions.lines.map((line) => [line.id, line]));
  const times = new Map<string, number>();
  return cues.map((cue) => {
    const time = (times.get(cue.lineId) ?? 0) + 1;
    times.set(cue.lineId, time);
    return { key: `${cue.lineId}/${time}`, line: lines.get(cue.lineId)!, cue };
  });
}

/** Captions for what is said in the video: written by the computer, corrected by people. */
export function CaptionPanel() {
  const editor = useEditor();
  // While somebody writes, the list stays as it was, or the field would move away under the cursor.
  const { captions, settings, tracks } = useEditorState((state) => state.history.present);
  const { problem, unsure } = useEditorState((state) => state.captions);
  const rows = useMemo(() => rowsOf({ captions, settings, tracks }), [captions, settings, tracks]);
  const active = usePlayback(({ frame }) => rows.findIndex(({ cue }) => cue.from <= frame && frame < cue.to));

  return (
    <div className="flex flex-col gap-3">
      {captions && captions.lines.length > 0 ? (
        <>
          <Switch
            label="Altyazıları göster"
            isOn={!captions.hidden}
            onChange={(isOn) => editor.edit((document) => updateCaptions(document, { hidden: !isOn }))}
          />
          <Disclosure title="Yazı biçimi" note={FONT_NAMES[captions.style.font]} className="border-b">
            <CaptionStyleControls />
          </Disclosure>
          {rows.length === 0 && (
            <p className="text-sm text-faint">Altyazısı olan konuşmalar videodan çıkarılmış ya da sesleri kapatılmış.</p>
          )}
          <ol className="-mx-2 flex flex-col">
            {rows.map(({ key, line, cue }, index) => (
              <CaptionRow
                key={key}
                {...{ line, cue }}
                fps={settings.fps}
                isActive={index === active}
                isUnsure={unsure.includes(line.id)}
              />
            ))}
          </ol>
          {problem && <Notice {...problem} />}
          <div className="flex flex-wrap gap-2">
            <WriteButton label="Eksik konuşmaları ekle" icon={ListPlus} />
            {rows.length > 0 && (
              <Button
                tone="quiet"
                icon={Download}
                onClick={() => saveText(`${editor.document.name}.srt`, toSrt(rows.map(({ cue }) => cue), settings.fps))}
              >
                SRT olarak indir
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-soft">
            Videodaki konuşmalar kendiliğinden yazıya dökülür. Satırları burada düzeltebilir, yazının biçimini
            değiştirebilirsiniz.
          </p>
          {problem && <Notice {...problem} />}
          <WriteButton label="Konuşmalardan altyazı oluştur" icon={CaptionsIcon} />
        </>
      )}
    </div>
  );
}

function WriteButton({ label, icon }: { label: string; icon: typeof ListPlus }) {
  const editor = useEditor();
  const progress = useEditorState((state) => state.captions.progress);
  if (progress) {
    const text = progress.step === 'waiting' ? 'Sırada bekliyor' : analysisText(progress.step);
    return (
      <div role="status" className="w-full">
        <p className="mb-2 flex justify-between gap-3 text-sm text-soft">
          {text}
          <span className="tabular-nums">{percent(progress.fraction)}</span>
        </p>
        <Progress value={progress.fraction} label={text} />
      </div>
    );
  }
  return (
    <Button icon={icon} onClick={() => void editor.writeCaptions()}>
      {label}
    </Button>
  );
}

const CaptionRow = memo(function CaptionRow({
  line,
  cue,
  fps,
  isActive,
  isUnsure,
}: {
  line: CaptionLine;
  cue: Cue;
  fps: number;
  isActive: boolean;
  isUnsure: boolean;
}) {
  const editor = useEditor();
  const row = useRef<HTMLLIElement>(null);
  const isPlaying = usePlayback((state) => state.isPlaying);
  const text = cue.words.map((word) => word.text).join(' ');
  const { draft, write, finish, cancel } = useLiveText({
    onShow: (next) => editor.preview((document) => updateCaptionLine(document, line.id, rewordLine(line, cue.words, next))),
    onCommit: () => {
      editor.commitPreview();
      editor.approveCaption(line.id);
    },
    onCancel: () => editor.cancelPreview(),
  });

  useEffect(() => {
    if (isActive && isPlaying) row.current?.scrollIntoView({ block: 'nearest' });
  }, [isActive, isPlaying]);

  return (
    <li
      ref={row}
      aria-current={isActive || undefined}
      className={cx(
        // Long videos have hundreds of lines. Only those in view are drawn.
        'group grid scroll-my-2 grid-cols-[2.75rem_minmax(0,1fr)_2.5rem] items-start rounded-lg [contain-intrinsic-size:auto_44px] [content-visibility:auto]',
        'md:grid-cols-[2.5rem_minmax(0,1fr)_1.75rem]',
        isActive && 'bg-raised',
      )}
    >
      <button
        type="button"
        aria-label={`${formatDuration(cue.from / fps)} anına git`}
        onClick={() => editor.playback.seek(cue.from)}
        className={cx(
          'h-10 rounded-lg pl-2 text-left text-xs tabular-nums transition-colors hover:text-ink md:h-8',
          isActive ? 'text-mark' : 'text-faint',
        )}
      >
        {formatDuration(cue.from / fps)}
      </button>
      <div className="min-w-0">
        {/* The hidden copy gives the field its height. */}
        <div className="grid text-base leading-6 *:col-start-1 *:row-start-1 *:px-1.5 *:py-2 *:break-words *:whitespace-pre-wrap md:text-sm md:leading-5 md:*:py-1.5">
          <span aria-hidden className="invisible">
            {draft ?? text}{' '}
          </span>
          <textarea
            aria-label={`${formatDuration(cue.from / fps)} altyazısı`}
            rows={1}
            maxLength={500}
            value={draft ?? text}
            onFocus={() => {
              const { frame } = editor.playback;
              if (frame < cue.from || frame >= cue.to) editor.playback.seek(cue.from);
              // With what stands below the field.
              row.current?.scrollIntoView({ block: 'nearest' });
            }}
            onChange={(event) => write(event.target.value)}
            onBlur={finish}
            onKeyDown={(event) => {
              if (event.key === 'Escape') cancel();
              if (event.key !== 'Enter' && event.key !== 'Escape') return;
              event.preventDefault();
              event.currentTarget.blur();
            }}
            // The row cuts off whatever reaches beyond it.
            className="resize-none overflow-hidden rounded-md bg-transparent -outline-offset-2 hover:bg-lifted/60 focus:bg-lifted"
          />
        </div>
        {isUnsure && (
          <p className="flex items-center gap-1 px-1.5 pb-1 text-xs text-mark">
            Net duyulmadı
            <button
              type="button"
              onClick={() => editor.approveCaption(line.id)}
              className="flex h-8 items-center gap-1 rounded-md px-1.5 text-soft hover:bg-lifted hover:text-ink md:h-6"
            >
              <Check size={14} strokeWidth={1.75} aria-hidden />
              Doğru yazılmış
            </button>
          </p>
        )}
      </div>
      <button
        type="button"
        aria-label={`${text}: satırı sil`}
        title="Satırı sil"
        onClick={() => editor.edit((document) => updateCaptionLine(document, line.id, ''))}
        className="grid h-10 w-10 place-items-center rounded-lg text-faint transition-opacity group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 md:h-8 md:w-7 md:pointer-fine:opacity-0"
      >
        <Trash2 size={15} strokeWidth={1.75} aria-hidden />
      </button>
    </li>
  );
});

const LARGEST = 0.15;
/** Words on screen together. */
const PORTIONS = [1, 2, 3, 4, 5, 6, 8];
const HIGHLIGHTS = ['#ffd23f', '#5ee0a0', '#6cc5ff', '#ff8a65'];

function CaptionStyleControls() {
  const editor = useEditor();
  const style = useDocument().captions?.style ?? DEFAULT_CAPTION_STYLE;
  const patch = {
    onShow: (change: Partial<CaptionStyle>) => editor.preview((document) => updateCaptions(document, { style: change })),
    onCommit: () => editor.commitPreview(),
    onApply: (change: Partial<CaptionStyle>) => editor.edit((document) => updateCaptions(document, { style: change })),
  };
  const portions = [...new Set([...PORTIONS, ...(style.wordsAtOnce ? [style.wordsAtOnce] : [])])].toSorted((a, b) => a - b);
  return (
    <div className="flex flex-col gap-2">
      <Select
        label="Aynı anda görünen"
        value={String(style.wordsAtOnce)}
        options={[
          { value: 'null', label: 'Satırın tamamı' },
          ...portions.map((count) => ({ value: String(count), label: count === 1 ? 'Tek kelime' : `En çok ${count} kelime` })),
        ]}
        onChange={(value) => patch.onApply({ wordsAtOnce: value === 'null' ? null : Number(value) })}
        className="mb-2"
      />
      <LetterControls style={style} usualSize={DEFAULT_CAPTION_STYLE.size} largestSize={LARGEST} {...patch} />
      <Slider
        label="Yukarıdan uzaklık"
        value={style.y}
        min={0.05}
        max={0.95}
        step={0.01}
        initial={DEFAULT_CAPTION_STYLE.y}
        format={percent}
        onChange={(y) => patch.onShow({ y })}
        onCommit={patch.onCommit}
      />
      <InkControls style={style} {...patch} />
      <Switch
        label="Söylenen kelimeyi renklendir"
        isOn={style.highlight !== null}
        onChange={(isOn) => patch.onApply({ highlight: isOn ? HIGHLIGHTS[0]! : null })}
      />
      {style.highlight !== null && (
        <ColorField
          label="Vurgu rengi"
          value={style.highlight}
          swatches={HIGHLIGHTS}
          onChange={(highlight) => patch.onShow({ highlight })}
          onCommit={patch.onCommit}
        />
      )}
    </div>
  );
}
