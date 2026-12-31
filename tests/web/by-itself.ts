/** Functions that run in the page where no driver can press its buttons. They must not use anything from outside of them. */

/** Tells the test what the page complains about. */
export function tellProblems(address: string): void {
  const tell = (kind: string, parts: unknown[]) => {
    const text = parts.map((part) => (part instanceof Error ? `${part} ${part.stack ?? ''}` : typeof part === 'object' ? JSON.stringify(part) : String(part))).join(' ');
    void fetch(address, { method: 'POST', body: `${kind}: ${text}` });
  };
  for (const [level, usual] of Object.entries({ error: console.error, warn: console.warn })) {
    const both = (...parts: unknown[]) => {
      usual(...parts);
      tell(level, parts);
    };
    Object.assign(console, { [level]: both });
  }
  window.addEventListener('error', (event) => tell('error', [event.error ?? event.message]));
  window.addEventListener('unhandledrejection', (event) => tell('error', [event.reason]));
}

export interface Act {
  files: string[];
  wish: string;
  /** What is asked for once the film is there. */
  change: string;
}

/**
 * Makes a film and changes it, the way somebody does it with a finger. Then it
 * opens the page again and takes the film once more. Tells every step.
 */
export function makeFilmByItself({ files, wish, change }: Act): void {
  const tell = (text: string) => fetch('/test/said', { method: 'POST', body: text });
  const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const until = async <T>(what: string, find: () => T | null | undefined, seconds = 60): Promise<T> => {
    for (let tries = 0; tries < seconds * 5; tries += 1) {
      const found = find();
      if (found) return found;
      await wait(200);
    }
    throw new Error(`Waited in vain for ${what}. The page says: ${document.body.innerText.slice(0, 600)}`);
  };
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((one) => one.textContent.trim() === name && !one.disabled && one.getClientRects().length > 0);
  const activity = () => document.querySelector('[aria-label="İlerleme"] [role="status"]')?.textContent.trim();
  const write = (field: HTMLTextAreaElement, text: string) => {
    // React only notices what goes through the setter of the browser.
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const saved = async () => Number(await (await fetch('/test/saved')).text());
  const handOver = async (found: HTMLButtonElement) => {
    const before = await saved();
    found.click();
    while ((await saved()) === before) await wait(200);
  };
  /** Waits for the film and hands it over. */
  const save = async () => {
    let last: string | undefined;
    const watch = setInterval(() => {
      const now = activity();
      if (now && now !== last) void tell(now);
      last = now;
    }, 100);
    const found = await until('the film', () => button('Kaydet') ?? (document.body.innerText.includes('Video tamamlanamadı') ? 'failed' : null), 600);
    clearInterval(watch);
    if (found === 'failed') throw new Error(document.body.innerText.slice(0, 1500));
    await tell('The film is there.');
    await handOver(found);
  };

  const play = async () => {
    await until('the start page', () => button('Dosya seç'));
    const footage = new DataTransfer();
    for (const name of files) {
      const response = await fetch(`/test/files/${encodeURIComponent(name)}`);
      footage.items.add(new File([await response.blob()], name, { type: 'video/mp4' }));
    }
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: footage, bubbles: true, cancelable: true }));
    await until('a project', () => window.location.hash.startsWith('#/projects/'));
    write(await until('a field for the wish', () => document.querySelector('textarea')), wish);
    (await until('a button that begins', () => button('Videoyu hazırla'))).click();
    await save();
    write(await until('a field for the change', () => document.querySelector('textarea')), change);
    (await until('a button that changes', () => button('Değiştir'))).click();
    await until('the change to begin', activity);
    await save();
    await tell('The page is opened again.');
    sessionStorage.setItem(MARK, '');
    window.location.reload();
  };
  const goOn = async () => {
    await handOver(await until('the film that was kept', () => button('Kaydet')));
    await tell('Done.');
  };
  const MARK = 'has made the film';
  window.addEventListener('load', () => {
    const work = sessionStorage.getItem(MARK) === null ? play : goOn;
    work().catch((error: unknown) => tell(`Failed: ${String(error)}`));
  });
}
