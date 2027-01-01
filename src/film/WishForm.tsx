import { LoaderCircle } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { ASPECT_RATIO_IDS, type AspectRatio } from '@/core/document';
import { findDriveLinks, withoutDriveLinks } from '@/core/drive';
import { MOST_REQUEST, type Brief, type EditError } from '@/core/edit';
import { HOST } from '@/core/host';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Notice } from '@/ui/Notice';
import { Select } from '@/ui/Select';
import { useEarlyInput } from '@/ui/useEarlyInput';
import { ModelChoice } from './ModelChoice';

interface WishFormProps {
  wish: Brief;
  onChange: (change: Partial<Brief>) => void;
  onSubmit: () => void;
  /** Read by screen readers, and shown above the field when there is a `title`. */
  label: string;
  placeholder: string;
  submit: string;
  /** Ready-made wishes for somebody who does not know how to begin. */
  examples?: ReadonlyArray<{ name: string; text: string }>;
  /** Without them everything is up to the text. */
  hasOptions?: boolean;
  isBusy?: boolean;
  /** The wish is on its way already, so nothing that is written now would arrive. */
  isReadOnly?: boolean;
  /** Set while the files are still being sent. Takes the wish back. */
  onStopWaiting?: () => void;
  problem?: EditError | null;
  failure?: EditError | null;
  /**
   * Called with links to Google Drive that somebody wrote here, one per line.
   * With `isReady` the wish is complete, and only their files are missing.
   */
  onDriveLinks?: (links: string, isReady: boolean) => void;
  children?: ReactNode;
}

const AUTOMATIC = 'auto';

const ASPECT_NAMES: Record<AspectRatio, string> = {
  '16:9': 'Yatay, 16:9',
  '9:16': 'Dikey, 9:16',
  '1:1': 'Kare, 1:1',
  '4:5': 'Dikey, 4:5',
  '4:3': 'Yatay, 4:3',
};
const LENGTHS = [15, 30, 45, 60, 90, 120, 180, 300, 600];

const lengthName = (seconds: number) =>
  seconds < 60 ? `${seconds} saniye` : `${(seconds / 60).toLocaleString('tr-TR')} dakika`;

/** Where somebody says what the film should be like. */
export function WishForm(props: WishFormProps) {
  const { wish, onChange, onSubmit, onStopWaiting, isBusy = false, isReadOnly = false } = props;
  const onDriveLinks = HOST.hasDrive ? props.onDriveLinks : undefined;
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  useEarlyInput(field, wish.request, (request) => onChange({ request }));
  const [isMissing, setIsMissing] = useState(false);
  const isEmpty = wish.request.trim() === '';
  const links = onDriveLinks ? driveLinksIn(wish.request) : [];

  const submit = () => {
    if (isBusy) return;
    if (isEmpty) {
      setIsMissing(true);
      field.current?.focus();
    } else if (onDriveLinks && links.length > 0) {
      onDriveLinks(links.join('\n'), withoutDriveLinks(wish.request) !== '');
    } else {
      onSubmit();
    }
  };

  return (
    <div className="flex min-w-0 flex-col">
      <label htmlFor={id} className="text-sm font-medium">
        {props.label}
      </label>
      <textarea
        ref={field}
        id={id}
        value={wish.request}
        rows={props.hasOptions ? 5 : 3}
        maxLength={MOST_REQUEST}
        readOnly={isReadOnly}
        placeholder={props.placeholder}
        aria-invalid={isMissing && isEmpty}
        aria-describedby={isMissing && isEmpty ? `${id}-missing` : undefined}
        onChange={(event) => onChange({ request: event.target.value })}
        onPaste={(event) => {
          const text = event.clipboardData.getData('text');
          // Somebody who pastes nothing but links means the files behind them.
          if (!onDriveLinks || isReadOnly || text.trim() === '' || text.split(/\s+/).filter(Boolean).length > driveLinksIn(text).length) return;
          event.preventDefault();
          onDriveLinks(text, false);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          submit();
        }}
        // At least 16px on phones, or Safari zooms in when the field is focused.
        className={cx(
          'scrollbar-quiet mt-2 max-h-[40dvh] w-full resize-none rounded-lg bg-raised px-3.5 py-3 text-base leading-6 outline-offset-0 placeholder:text-faint md:text-sm md:leading-6',
          props.hasOptions ? 'min-h-36' : 'min-h-24',
        )}
        style={{ fieldSizing: 'content' } as React.CSSProperties}
      />
      {isMissing && isEmpty && (
        <p id={`${id}-missing`} role="alert" className="mt-2 text-sm text-bad">
          Önce ne istediğinizi yazın
        </p>
      )}
      {onDriveLinks && links.length > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-soft">
          Metinde Google Drive bağlantısı var
          <button
            type="button"
            onClick={() => onDriveLinks(links.join('\n'), false)}
            className="h-9 rounded-md text-ink underline decoration-faint underline-offset-4 md:h-7"
          >
            Dosyaları ekle
          </button>
        </p>
      )}
      {props.examples && isEmpty && !isReadOnly && (
        <p className="mt-2 flex flex-wrap items-center gap-x-1 text-sm text-faint">
          Örnekler:
          {props.examples.map(({ name, text }) => (
            <button
              key={name}
              type="button"
              onClick={() => {
                onChange({ request: text });
                field.current?.focus();
              }}
              className="h-9 rounded-md px-1.5 text-soft underline decoration-faint/50 underline-offset-4 transition-colors hover:text-ink md:h-7"
            >
              {name}
            </button>
          ))}
        </p>
      )}
      {props.hasOptions ? <Options {...{ wish, onChange, isReadOnly }} /> : <ModelChoice disabled={isReadOnly} className="mt-3" />}
      {props.problem && <Notice message={props.problem.message} detail={props.problem.detail} className="mt-4" />}
      {props.failure && <Notice message={props.failure.message} detail={props.failure.detail} className="mt-4" />}
      {onStopWaiting ? (
        <div className="mt-4 flex items-center gap-3 rounded-lg bg-raised py-2 pr-2 pl-3.5">
          <LoaderCircle size={16} strokeWidth={1.75} className="shrink-0 animate-spin text-mark" aria-hidden />
          <p role="status" className="min-w-0 flex-1 text-sm">
            Yüklemeler bitince başlayacak
            <span className="block text-xs text-faint">O zamana kadar bu sayfayı kapatmayın</span>
          </p>
          <Button tone="quiet" onClick={onStopWaiting}>
            Vazgeç
          </Button>
        </div>
      ) : (
        // No submit button: before the code has arrived, that would load the page again and lose the wish.
        <Button tone="primary" disabled={isBusy} onClick={submit} className="mt-4 h-12! text-base! md:h-10! md:text-sm!">
          {isBusy && <LoaderCircle size={16} strokeWidth={1.75} className="animate-spin" aria-hidden />}
          {props.submit}
        </Button>
      )}
      {props.children}
    </div>
  );
}

function Options({ wish, onChange, isReadOnly }: Pick<WishFormProps, 'wish' | 'onChange' | 'isReadOnly'>) {
  const automatic = { value: AUTOMATIC, label: 'Otomatik' };
  const yesOrNo = [automatic, { value: 'yes', label: 'Olsun' }, { value: 'no', label: 'Olmasın' }];
  const fromChoice = (choice: string) => (choice === AUTOMATIC ? null : choice === 'yes');
  const toChoice = (choice: boolean | null) => (choice === null ? AUTOMATIC : choice ? 'yes' : 'no');
  return (
    <div className="mt-3 grid grid-cols-2 gap-2 xl:auto-cols-fr xl:grid-flow-col xl:grid-cols-none">
      <Select
        label="Biçim"
        disabled={isReadOnly}
        value={wish.aspect ?? AUTOMATIC}
        options={[automatic, ...ASPECT_RATIO_IDS.map((value) => ({ value: value as string, label: ASPECT_NAMES[value] }))]}
        onChange={(aspect) => onChange({ aspect: ASPECT_RATIO_IDS.find((value) => value === aspect) ?? null })}
      />
      <Select
        label="Süre"
        disabled={isReadOnly}
        value={wish.seconds === null ? AUTOMATIC : String(wish.seconds)}
        options={[automatic, ...LENGTHS.map((seconds) => ({ value: String(seconds), label: lengthName(seconds) }))]}
        onChange={(seconds) => onChange({ seconds: seconds === AUTOMATIC ? null : Number(seconds) })}
      />
      {HOST.hearsWords && (
        <Select
          label="Altyazı"
          disabled={isReadOnly}
          value={toChoice(wish.captions)}
          options={yesOrNo}
          onChange={(captions) => onChange({ captions: fromChoice(captions) })}
        />
      )}
      <Select
        label="Müzik"
        disabled={isReadOnly}
        value={toChoice(wish.music)}
        options={yesOrNo}
        onChange={(music) => onChange({ music: fromChoice(music) })}
        className="last:odd:col-span-2 xl:last:odd:col-span-1"
      />
      <ModelChoice disabled={isReadOnly} />
    </div>
  );
}

const driveLinksIn = (text: string): string[] =>
  findDriveLinks(text)
    .filter(({ reference }) => reference)
    .map(({ link }) => link);
