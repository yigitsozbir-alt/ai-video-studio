import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument, type ProjectDocument } from '../../src/core/document.ts';
import type { StoredProject, TimelineSave } from '../../src/core/project.ts';
import { ApiError, offlineError, outlivesPage } from '../../src/client/api.ts';
import { Autosave, type SaveStatus } from '../../src/editor/autosave.ts';

type Mode = 'ok' | 'offline' | 'answer-lost';

/** Behaves like the project routes: revisions, conflicts, deletion, bad connections. */
class FakeServer {
  project: StoredProject | null = {
    ...{ id: 'proje0001', revision: 1, saveId: null, createdAt: '', updatedAt: '' },
    document: createDocument('Başlangıç'),
  };
  mode: Mode = 'ok';
  saves: string[] = [];

  /** `isClosed` tells whether the page that sent it is gone. Then only a request that outlives it arrives. */
  save = async (save: TimelineSave, keepalive: boolean, isClosed: () => boolean = () => false): Promise<{ revision: number }> => {
    const { mode } = this;
    await tick(50);
    if (mode === 'offline' || (isClosed() && !keepalive)) throw offlineError();
    if (!this.project) throw new ApiError(404, 'project_not_found', 'Yok.');
    const { revision, saveId } = this.project;
    if (saveId !== save.saveId) {
      if (revision !== save.baseRevision && !(saveId && save.after.includes(saveId))) {
        throw new ApiError(409, 'project_conflict', 'Çakışma.', { project: structuredClone(this.project) });
      }
      this.write(save.document, save.saveId);
      this.saves.push(save.document.name);
    }
    if (mode === 'answer-lost') throw offlineError();
    return { revision: this.project.revision };
  };

  load = async (): Promise<StoredProject> => {
    const { mode } = this;
    await tick(50);
    if (mode === 'offline') throw offlineError();
    if (!this.project) throw new ApiError(404, 'project_not_found', 'Yok.');
    return structuredClone(this.project);
  };

  /** Without an id this is a save of another device. Keys come back in another order, as after parsing. */
  write(document: ProjectDocument, saveId: string | null = null): void {
    const reordered = Object.fromEntries(Object.entries(structuredClone(document)).toReversed()) as ProjectDocument;
    this.project = { ...this.project!, revision: this.project!.revision + 1, saveId, document: reordered };
  }
}

const tick = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** One page with the project, and what it leaves behind in the browser. */
class Page {
  readonly statuses: SaveStatus[] = [];
  readonly newer: StoredProject[] = [];
  readonly autosave: Autosave;
  document: ProjectDocument;
  #isClosed = false;

  constructor(server: FakeServer, project: StoredProject, browser: { copy: TimelineSave | null }) {
    // It arrived, but nobody was there to see the answer.
    if (browser.copy?.saveId === project.saveId) browser.copy = null;
    const unsaved = browser.copy;
    this.document = unsaved?.document ?? project.document;
    this.autosave = new Autosave({
      ...{ project, unsaved },
      save: (save, keepalive) => server.save(save, keepalive && outlivesPage(save), () => this.#isClosed),
      load: server.load,
      keep: (save) => {
        // A page that is gone cannot tidy up.
        if (!this.#isClosed) browser.copy = structuredClone(save);
      },
      onStatus: (status) => this.statuses.push(status),
      onNewer: (next) => {
        this.newer.push(next);
        this.document = next.document;
      },
      onRenamed: (name) => this.change({ name }),
    });
    if (unsaved) void this.autosave.flush();
  }

  get status() {
    return this.statuses.at(-1);
  }

  change(part: Partial<ProjectDocument>): void {
    this.document = { ...this.document, ...part };
    this.autosave.change(this.document);
  }

  /** With `isSudden` the browser had no time to say anything. */
  close(isSudden = false): void {
    if (!isSudden) this.autosave.leave();
    this.#isClosed = true;
    this.autosave.dispose();
  }
}

let server: FakeServer;
let browser: { copy: TimelineSave | null };
let page: Page;
const later = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);
const nameOnServer = () => server.project!.document.name;
const conflicts = () => page.statuses.filter((status) => status.type === 'conflict');
const background = (color: string) => ({ settings: { ...page.document.settings, background: color } });
/** Too large for a request that outlives the page. */
const large = (color: string) => ({
  ...background(color),
  captions: {
    hidden: true,
    style: {} as never,
    lines: [{ id: 'line0001', assetId: 'video0001', start: 0, end: 1, text: 'a'.repeat(70_000), times: [] }],
  },
});

/** Opens the project again in the same browser. */
function reopen(): Page {
  page = new Page(server, structuredClone(server.project!), browser);
  return page;
}

beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeServer();
  browser = { copy: null };
  reopen();
});
afterEach(() => {
  page.close(true);
  vi.useRealTimers();
});

describe('Autosave', () => {
  it('saves once after a burst of edits', async () => {
    for (const name of ['a', 'ab', 'abc']) {
      page.change({ name });
      await later(300);
    }
    expect(server.saves).toEqual([]);
    await later(2000);
    expect(server.saves).toEqual(['abc']);
    expect(page.status).toEqual({ type: 'saved' });
  });

  it('saves edits made while a save was on its way', async () => {
    page.change({ name: 'bir' });
    void page.autosave.flush();
    await later(10);
    page.change({ name: 'iki' });
    await later(2000);
    expect(server.saves).toEqual(['bir', 'iki']);
    expect(page.status).toEqual({ type: 'saved' });
  });

  it('does nothing when an edit is undone before it was saved', async () => {
    const { document } = page;
    page.change({ name: 'yanlış' });
    page.autosave.change(document);
    await later(5000);
    expect(server.saves).toEqual([]);
    expect(page.status).toEqual({ type: 'saved' });
  });

  it('keeps trying while offline and then saves the latest version', async () => {
    server.mode = 'offline';
    page.change({ name: 'çevrimdışı 1' });
    await later(1000);
    expect(page.status).toMatchObject({ type: 'retrying' });
    page.change({ name: 'çevrimdışı 2' });
    await later(60_000);
    expect(page.status).toMatchObject({ type: 'retrying' });
    server.mode = 'ok';
    await later(31_000);
    expect(server.saves).toEqual(['çevrimdışı 2']);
    expect(page.status).toEqual({ type: 'saved' });
    expect(browser.copy).toBeNull();
  });

  it('stops instead of overwriting another device', async () => {
    server.write({ ...page.document, ...background('#111111') });
    page.change(background('#222222'));
    await later(2000);
    expect(page.status).toMatchObject({ type: 'conflict', theirs: { revision: 2, document: { settings: { background: '#111111' } } } });
    page.change(background('#333333'));
    await later(60_000);
    expect(server.project).toMatchObject({ revision: 2, document: { settings: { background: '#111111' } } });

    // Somebody chooses the other version and goes on from there.
    page.autosave.adopt(server.project!);
    page.document = server.project!.document;
    page.change({ name: 'ikisi' });
    await later(2000);
    expect(nameOnServer()).toBe('ikisi');
  });

  it('takes over a newer version when nothing is unsaved here', async () => {
    server.write({ ...page.document, ...background('#111111') });
    void page.autosave.check();
    await later(100);
    expect(page.newer).toHaveLength(1);
    page.change({ name: 'devam' });
    await later(2000);
    expect(server.project!.document).toMatchObject({ name: 'devam', settings: { background: '#111111' } });
  });

  it('takes over another name without asking', async () => {
    server.write({ ...page.document, name: 'Yaz tatili' });
    page.change(background('#222222'));
    await later(2000);
    expect(conflicts()).toEqual([]);
    expect(server.project!.document).toMatchObject({ name: 'Yaz tatili', settings: { background: '#222222' } });

    // Two people renamed it: the last one wins.
    server.write({ ...server.project!.document, name: 'Deniz' });
    page.change({ name: 'Kumsal' });
    await later(2000);
    expect(conflicts()).toEqual([]);
    expect(nameOnServer()).toBe('Kumsal');

    const { revision } = server.project!;
    server.write({ ...server.project!.document, name: 'Ağustos' });
    void page.autosave.check();
    await later(2000);
    expect(page.document.name).toBe('Ağustos');
    expect(server.project!.revision).toBe(revision + 1);
    expect(page.newer).toEqual([]);
  });

  it('asks when the server went back to an older version', async () => {
    page.change({ name: 'yeni' });
    await later(2000);
    // For example from a backup.
    server.project = { ...server.project!, revision: 1, saveId: null, document: { ...page.document, ...background('#111111') } };
    void page.autosave.check();
    await later(100);
    expect(page.status).toMatchObject({ type: 'conflict' });
  });

  it('reports a project that was deleted elsewhere and does not bring it back', async () => {
    server.project = null;
    page.change({ name: 'geç kaldı' });
    await later(2000);
    expect(page.status).toEqual({ type: 'deleted' });
    expect(server.project).toBeNull();
    expect(browser.copy).toBeNull();
  });

  it('does not take the 404 of a proxy for a deleted project', async () => {
    const { save } = server;
    server.save = async () => {
      throw new ApiError(404, 'unknown', 'Sunucu beklenmeyen bir yanıt verdi (404).');
    };
    page.change({ name: 'bekleyen' });
    await later(5000);
    expect(page.status).toMatchObject({ type: 'retrying' });
    server.save = save;
    await later(31_000);
    expect(nameOnServer()).toBe('bekleyen');
  });

  it('ignores an answer that is older than what was saved since', async () => {
    void page.autosave.check();
    // The answer is slow, and a save is faster.
    const old = structuredClone(server.project!);
    const { load } = server;
    server.load = async () => (await tick(3000), old);
    page.close(true);
    reopen();
    void page.autosave.check();
    await later(10);
    page.change({ name: 'hızlı' });
    await later(2000);
    expect(nameOnServer()).toBe('hızlı');
    await later(5000);
    expect(page.newer).toEqual([]);
    expect(page.document.name).toBe('hızlı');
    server.load = load;
  });
});

describe('a lost answer', () => {
  it('is no conflict, also when the timeline went on in the meantime', async () => {
    server.mode = 'answer-lost';
    page.change(background('#111111'));
    await later(900);
    expect(page.status).toMatchObject({ type: 'retrying' });
    server.mode = 'offline';
    page.change(background('#222222'));
    await later(5000);
    server.mode = 'ok';
    await later(20_000);
    expect(page.status).toEqual({ type: 'saved' });
    expect(server.project!.document.settings.background).toBe('#222222');
    expect(conflicts()).toEqual([]);
  });

  it('does not count twice', async () => {
    server.mode = 'answer-lost';
    page.change({ name: 'kayıp yanıt' });
    await later(900);
    server.mode = 'ok';
    await later(5000);
    expect(page.status).toEqual({ type: 'saved' });
    expect(server.project!.revision).toBe(2);
  });

  it('is remembered when the change is undone', async () => {
    const { document } = page;
    server.mode = 'answer-lost';
    page.change({ name: 'vazgeçilen' });
    await later(900);
    server.mode = 'offline';
    page.autosave.change(document);
    await later(500);
    // The server may hold what was undone, so this is not over yet.
    expect(page.status).toMatchObject({ type: 'retrying' });
    server.mode = 'ok';
    await later(31_000);
    expect(page.status).toEqual({ type: 'saved' });
    expect(nameOnServer()).toBe('Başlangıç');
  });
});

describe('closing the page', () => {
  it('sends the last edit, also during a save', async () => {
    page.change({ name: 'bir' });
    void page.autosave.flush();
    await later(10);
    page.change({ name: 'son' });
    page.autosave.leave();
    await later(5000);
    expect(nameOnServer()).toBe('son');
    expect(conflicts()).toEqual([]);

    // The page may come back from the browser's cache and go on.
    page.change({ name: 'geri döndü' });
    await later(2000);
    expect(nameOnServer()).toBe('geri döndü');
    expect(page.status).toEqual({ type: 'saved' });
  });

  it('sends again what is on its way in a request that ends with the page', async () => {
    page.change({ name: 'yolda' });
    void page.autosave.flush();
    await later(10);
    page.close();
    await later(100);
    expect(nameOnServer()).toBe('yolda');
    expect(server.project!.revision).toBe(2);
  });

  it('never overwrites another device, whose save arrived first', async () => {
    server.write({ ...page.document, ...background('#111111') });
    page.change(background('#222222'));
    void page.autosave.flush();
    await later(10);
    page.change(background('#333333'));
    page.close();
    await later(1000);
    expect(server.project).toMatchObject({ revision: 2, document: { settings: { background: '#111111' } } });

    // Nothing is lost on this side either: the next page asks.
    reopen();
    await later(1000);
    expect(page.status).toMatchObject({ type: 'conflict', theirs: { revision: 2 } });
    expect(page.document.settings.background).toBe('#333333');
    page.close();
    reopen();
    await later(1000);
    expect(page.status).toMatchObject({ type: 'conflict' });
    page.autosave.adopt(server.project!);
    expect(browser.copy).toBeNull();
  });

  it('keeps what does not reach the server for the next page', async () => {
    server.mode = 'offline';
    page.change({ name: 'trende' });
    await later(1000);
    page.change({ name: 'tünelde' });
    page.close();
    await later(1000);
    expect(nameOnServer()).toBe('Başlangıç');
    server.mode = 'ok';
    reopen();
    await later(1000);
    expect(nameOnServer()).toBe('tünelde');
    expect(browser.copy).toBeNull();
  });

  it('asks first when something could get lost', async () => {
    expect(page.autosave.isAtRisk).toBe(false);
    page.change({ name: 'küçük' });
    // A small timeline still arrives.
    expect(page.autosave.isAtRisk).toBe(false);
    page.change(large('#111111'));
    expect(page.autosave.isAtRisk).toBe(true);
    await later(2000);
    expect(page.autosave.isAtRisk).toBe(false);
    server.mode = 'offline';
    page.change({ name: 'küçük', captions: null });
    expect(page.autosave.isAtRisk).toBe(false);
    await later(2000);
    expect(page.autosave.isAtRisk).toBe(true);
  });

  it('keeps a large timeline that it could not send in time', async () => {
    page.change(large('#111111'));
    page.close();
    await later(1000);
    expect(server.project!.revision).toBe(1);
    reopen();
    expect(page.document.settings.background).toBe('#111111');
    await later(1000);
    expect(server.project!.document.settings.background).toBe('#111111');
  });
});

describe('any mix of edits, closed pages, other devices and connection problems', () => {
  const step = fc.record({
    mode: fc.constantFrom<Mode>('ok', 'ok', 'offline', 'answer-lost'),
    action: fc.constantFrom('edit', 'edit', 'edit', 'undo', 'hide', 'check', 'close', 'other'),
    wait: fc.integer({ min: 0, max: 1500 }),
    isLarge: fc.constantFrom(false, false, false, true),
  });

  /** `mine` is the last thing that was on this side. */
  const walk = async (steps: Array<{ mode: Mode; action: string; wait: number; isLarge: boolean }>, hasOthers: boolean) => {
    page.close(true);
    server = new FakeServer();
    browser = { copy: null };
    reopen();
    /** Versions of other devices that this side was shown, by name. */
    const seen = new Set<string>();
    const overwritten: string[] = [];
    const { save } = server;
    server.save = async (request, ...rest) => {
      const answer = save(request, ...rest);
      // Nothing else happens between the look and the save.
      await tick(49);
      const before = server.project!;
      await answer.catch(() => {});
      const isStored = before.saveId !== request.saveId && server.project!.saveId === request.saveId;
      if (isStored && before.document.name.startsWith('other') && !seen.has(before.document.name)) overwritten.push(before.document.name);
      return answer;
    };
    const look = () => page.newer.forEach(({ document }) => seen.add(document.name));

    for (const [index, { mode, action, wait, isLarge }] of steps.entries()) {
      server.mode = mode;
      const { document } = page;
      if (action === 'edit') page.change({ name: `${index}`, ...(isLarge ? large('#000000') : { captions: null }) });
      if (action === 'undo') {
        page.change({ name: `${index}` });
        await later(wait);
        // A question in front of the page has to be answered first.
        if (page.status?.type === 'conflict') break;
        page.autosave.change((page.document = document));
      }
      if (action === 'hide') page.autosave.leave();
      if (action === 'check') void page.autosave.check();
      if (action === 'other' && hasOthers) server.write({ ...server.project!.document, ...background(`#${100_000 + index}`), name: `other ${index}` });
      look();
      if (action === 'close') {
        const before = page.document.name;
        page.close();
        await later(200);
        const held = nameOnServer();
        reopen();
        // Without changes of its own, the page shows what the server holds.
        if (browser.copy) expect(page.document.name).toBe(before);
        else expect(page.document.name).toBe(held);
        if (held.startsWith('other') && !browser.copy) seen.add(held);
      }
      await later(wait);
      look();
      if (page.status?.type === 'conflict') break;
    }
    server.mode = 'ok';
    await later(120_000);
    // Somebody comes back to the page.
    void page.autosave.check();
    await later(2000);
    look();
    return { status: page.status, mine: page.document.name, overwritten };
  };

  it('ends with the last edit on the server', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 14 }), async (steps) => {
        const { status, mine } = await walk(steps, false);
        expect(status === undefined || status.type === 'saved').toBe(true);
        expect(nameOnServer()).toBe(mine);
        expect(browser.copy).toBeNull();
      }),
      { numRuns: 500 },
    );
  });

  it('overwrites nobody, and loses nothing without asking', async () => {
    let asked = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 14 }), async (steps) => {
        const { status, mine, overwritten } = await walk(steps, true);
        expect(overwritten).toEqual([]);
        if (status?.type === 'conflict') {
          asked += 1;
          expect(browser.copy?.document.name).toBe(mine);
        } else {
          expect(nameOnServer()).toBe(page.document.name);
          expect(browser.copy).toBeNull();
        }
      }),
      { numRuns: 500 },
    );
    expect(asked).toBeGreaterThan(20);
  });
});
