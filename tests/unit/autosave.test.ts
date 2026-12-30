import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument, type ProjectDocument } from '../../src/core/document.ts';
import type { StoredProject } from '../../src/core/project.ts';
import { ApiError, offlineError } from '../../src/editor/api.ts';
import { Autosave, type SaveStatus } from '../../src/editor/autosave.ts';

/** Behaves like the project routes: revisions, conflicts, deletion, bad connections. */
class FakeServer {
  project: StoredProject | null = {
    id: 'proje0001',
    revision: 1,
    createdAt: '',
    updatedAt: '',
    document: createDocument('Başlangıç'),
  };
  mode: 'ok' | 'offline' | 'answer-lost' = 'ok';
  saves: string[] = [];

  save = async (document: ProjectDocument, baseRevision: number): Promise<{ revision: number }> => {
    await tick(50);
    if (this.mode === 'offline') throw offlineError();
    if (!this.project) throw new ApiError(404, 'project_not_found', 'Yok.');
    if (this.project.revision !== baseRevision) {
      throw new ApiError(409, 'project_conflict', 'Çakışma.', { project: structuredClone(this.project) });
    }
    this.write(document);
    this.saves.push(document.name);
    if (this.mode === 'answer-lost') throw offlineError();
    return { revision: this.project.revision };
  };

  load = async (): Promise<StoredProject> => {
    await tick(50);
    if (this.mode === 'offline') throw offlineError();
    if (!this.project) throw new ApiError(404, 'project_not_found', 'Yok.');
    return structuredClone(this.project);
  };

  /** Saves as another device would. Keys come back in another order, as after parsing. */
  write(document: ProjectDocument): void {
    const reordered = Object.fromEntries(Object.entries(structuredClone(document)).toReversed()) as ProjectDocument;
    this.project = { ...this.project!, revision: this.project!.revision + 1, document: reordered };
  }
}

const tick = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

let server: FakeServer;
let statuses: SaveStatus[];
let newer: StoredProject[];
let autosave: Autosave;
let opened: ProjectDocument;
const named = (name: string): ProjectDocument => ({ ...opened, name });
const lastStatus = () => statuses.at(-1);

beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeServer();
  statuses = [];
  newer = [];
  opened = server.project!.document;
  autosave = new Autosave({
    project: server.project!,
    save: server.save,
    load: server.load,
    onStatus: (status) => statuses.push(status),
    onNewer: (project) => newer.push(project),
  });
});
afterEach(() => {
  autosave.dispose();
  vi.useRealTimers();
});

describe('Autosave', () => {
  it('saves once after a burst of edits', async () => {
    for (const name of ['a', 'ab', 'abc']) {
      autosave.change(named(name));
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(server.saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.saves).toEqual(['abc']);
    expect(lastStatus()).toEqual({ type: 'saved' });
  });

  it('saves edits made while a save was on its way', async () => {
    autosave.change(named('bir'));
    void autosave.flush();
    await vi.advanceTimersByTimeAsync(10);
    autosave.change(named('iki'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.saves).toEqual(['bir', 'iki']);
    expect(server.project!.document.name).toBe('iki');
    expect(lastStatus()).toEqual({ type: 'saved' });
  });

  it('does nothing when an edit is undone before it was saved', async () => {
    autosave.change(named('yanlış'));
    autosave.change(opened);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
    expect(lastStatus()).toEqual({ type: 'saved' });
  });

  it('keeps trying while offline and then saves the latest version', async () => {
    server.mode = 'offline';
    autosave.change(named('çevrimdışı 1'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(lastStatus()).toMatchObject({ type: 'retrying' });
    autosave.change(named('çevrimdışı 2'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lastStatus()).toMatchObject({ type: 'retrying' });
    server.mode = 'ok';
    await vi.advanceTimersByTimeAsync(31_000);
    expect(server.saves).toEqual(['çevrimdışı 2']);
    expect(lastStatus()).toEqual({ type: 'saved' });
  });

  it('recognises its own save when only the answer was lost', async () => {
    server.mode = 'answer-lost';
    autosave.change(named('kayıp yanıt'));
    await vi.advanceTimersByTimeAsync(900);
    expect(lastStatus()).toMatchObject({ type: 'retrying' });
    server.mode = 'ok';
    await vi.advanceTimersByTimeAsync(5000);
    expect(lastStatus()).toEqual({ type: 'saved' });
    autosave.change(named('devam'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.project!.document.name).toBe('devam');
    expect(statuses.some((status) => status.type === 'conflict')).toBe(false);
  });

  it('stops instead of overwriting another device', async () => {
    server.write(named('telefon'));
    autosave.change(named('bilgisayar'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(lastStatus()).toMatchObject({ type: 'conflict', theirs: { revision: 2, document: { name: 'telefon' } } });
    autosave.change(named('bilgisayar 2'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.project!.document.name).toBe('telefon');

    // The user chooses the other version and goes on from there.
    autosave.adopt(server.project!);
    autosave.change({ ...server.project!.document, name: 'ikisi' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.project!.document.name).toBe('ikisi');
  });

  it('takes over a newer version when nothing is unsaved here', async () => {
    server.write(named('telefon'));
    void autosave.check();
    await vi.advanceTimersByTimeAsync(100);
    expect(newer.map((project) => project.document.name)).toEqual(['telefon']);
    autosave.change({ ...newer[0]!.document, name: 'devam' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.project!.document.name).toBe('devam');
  });

  it('reports a project that was deleted elsewhere and does not bring it back', async () => {
    server.project = null;
    autosave.change(named('geç kaldı'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(lastStatus()).toEqual({ type: 'deleted' });
    expect(server.project).toBeNull();
  });

  it('sends the last edit when the page closes, also during a save', async () => {
    autosave.change(named('bir'));
    void autosave.flush();
    await vi.advanceTimersByTimeAsync(10);
    autosave.change(named('son'));
    autosave.flushOnExit();
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.project!.document.name).toBe('son');
    expect(statuses.some((status) => status.type === 'conflict')).toBe(false);

    // The page may come back from the browser's cache and continue.
    autosave.change(named('geri döndü'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.project!.document.name).toBe('geri döndü');
    expect(lastStatus()).toEqual({ type: 'saved' });
  });

  it('settles after any mix of edits, exits and connection problems', async () => {
    // A small random walk with a fixed seed. No other device is involved, so
    // the last edit must win and a conflict would be a bug.
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % limit;
    };
    for (let round = 0; round < 40; round += 1) {
      let name = '';
      for (let step = 0; step < 12; step += 1) {
        server.mode = (['ok', 'ok', 'offline', 'answer-lost'] as const)[random(4)]!;
        const action = random(5);
        if (action <= 2) {
          name = `${round}.${step}`;
          autosave.change(named(name));
        }
        if (action === 3) autosave.flushOnExit();
        if (action === 4) void autosave.check();
        await vi.advanceTimersByTimeAsync(random(1500));
      }
      server.mode = 'ok';
      await vi.advanceTimersByTimeAsync(120_000);
      expect(lastStatus()).toEqual({ type: 'saved' });
      if (name) expect(server.project!.document.name).toBe(name);
      expect(statuses.filter((status) => status.type === 'conflict')).toEqual([]);
    }
  });
});
