import { LoaderCircle } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { api, detailOf, messageOf } from '@/client/api';
import { chooseItems, findDriveLinks, type GoogleStatus, type LinkResult } from '@/core/drive';
import { HOST } from '@/core/host';
import { Button } from '@/ui/Button';
import { Notice } from '@/ui/Notice';
import { ItemList, type Selection } from './ItemList';

type State =
  | { type: 'idle' }
  | { type: 'reading' }
  | { type: 'done'; result: LinkResult }
  | { type: 'failed'; message: string; detail: string | null };

interface LinkTabProps {
  google: GoogleStatus | null;
  selection: Selection;
  /** Links that are looked up right away. */
  links?: string;
  /** How many files can be chosen. */
  room: number;
}

/** Lists what is behind links that people share. */
export function LinkTab({ google, selection, links: given = '', room }: LinkTabProps) {
  const inputId = useId();
  const [text, setText] = useState(given);
  const [state, setState] = useState<State>({ type: given === '' ? 'idle' : 'reading' });
  const wasPasted = useRef(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const read = (links: string) => {
    if (state.type === 'done') selection.change(state.result.items, false);
    setState({ type: 'reading' });
    void look(links);
  };
  const look = async (links: string) => {
    running.current?.abort();
    const abort = new AbortController();
    running.current = abort;
    try {
      const result = await api.readDriveLinks(links, abort.signal);
      setState({ type: 'done', result });
      selection.change(chooseItems(result.items, room), true);
    } catch (error) {
      if (!abort.signal.aborted) setState({ type: 'failed', message: messageOf(error), detail: detailOf(error) });
    }
  };

  const lookAtGiven = useEffectEvent(() => {
    if (given !== '') void look(given);
  });
  useEffect(() => lookAtGiven(), []);

  const canRead = google === null || google.canReadLinks || google.account !== null;
  if (!canRead) {
    return (
      <p className="text-sm text-soft">
        Paylaşım bağlantılarını okumak için sunucuda GOOGLE_API_KEY tanımlanmalı. Adımlar README’deki “Google Drive” bölümünde.
      </p>
    );
  }
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim() !== '') read(text);
        }}
      >
        <label htmlFor={inputId} className="text-sm text-soft">
          Dosya veya klasör bağlantısı
        </label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-start">
          <textarea
            id={inputId}
            value={text}
            rows={2}
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            placeholder="https://drive.google.com/…"
            onPaste={() => {
              wasPasted.current = true;
            }}
            onChange={(event) => {
              const next = event.target.value;
              setText(next);
              if (wasPasted.current && findDriveLinks(next).some(({ reference }) => reference)) read(next);
              wasPasted.current = false;
            }}
            className="scrollbar-quiet max-h-36 min-h-16 w-full min-w-0 flex-1 resize-none rounded-lg bg-raised px-3 py-2 text-base outline-offset-0 placeholder:text-faint md:text-sm"
            style={{ fieldSizing: 'content' } as React.CSSProperties}
          />
          <Button type="submit" className="h-11 sm:h-10" disabled={text.trim() === '' || state.type === 'reading'}>
            {state.type === 'reading' && <LoaderCircle size={16} strokeWidth={1.75} className="animate-spin" aria-hidden />}
            Videoları bul
          </Button>
        </div>
        <p className="mt-2 text-xs text-faint">
          Paylaşım ayarı “Bağlantıya sahip olan herkes” olmalı. Birden fazla bağlantı yapıştırabilirsiniz
        </p>
      </form>
      <div className="mt-4" aria-live="polite">
        {state.type === 'reading' && <p className="text-sm text-soft">Bağlantı okunuyor</p>}
        {state.type === 'failed' && <Notice message={state.message} detail={state.detail} />}
        {state.type === 'done' && <Found result={state.result} selection={selection} room={room} />}
      </div>
    </>
  );
}

function Found({ result, selection, room }: { result: LinkResult; selection: Selection; room: number }) {
  const count = result.items.filter(({ problem }) => problem === null).length;
  return (
    <>
      {result.failures.map(({ link, message, detail }) => (
        <Notice
          key={link}
          message={`${message} (${link.length > 60 ? `${link.slice(0, 60)}…` : link})`}
          detail={detail}
          className="mb-3"
        />
      ))}
      {result.isTruncated && (
        <p className="mb-2 text-sm text-soft">Klasör çok büyük, yalnızca ilk {result.items.length} dosya listelendi</p>
      )}
      {count > room && (
        <p className="mb-2 text-sm text-soft">
          {room > 0
            ? `Bir filmde en fazla ${HOST.mostFootage} dosya kullanılabilir. ${count} dosyanın içinden ${room} tanesi seçildi, seçimi değiştirebilirsiniz.`
            : `Bir filmde en fazla ${HOST.mostFootage} dosya kullanılabilir, projede o kadar dosya var. Yenisini eklemek için önce birini silin.`}
        </p>
      )}
      <ItemList items={result.items} selection={selection} />
    </>
  );
}
