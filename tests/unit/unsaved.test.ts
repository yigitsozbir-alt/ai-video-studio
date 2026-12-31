import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, offlineError } from '../../src/client/api.ts';
import { forgetUnsaved, keepUnsaved, readUnsaved, sendUnsaved } from '../../src/client/unsaved.ts';
import { createDocument } from '../../src/core/document.ts';
import type { StoredProject, TimelineSave } from '../../src/core/project.ts';

/** Its entries are properties of its own, like those of the real one. */
class FakeStorage {
  [key: string]: unknown;
  getItem(key: string): unknown {
    return this[key] ?? null;
  }
  setItem(key: string, value: string): void {
    this[key] = value;
  }
  removeItem(key: string): void {
    delete this[key];
  }
}

const PROJECT = 'proje0001';
const saveOf = (name: string): TimelineSave => ({ document: createDocument(name), baseRevision: 3, saveId: `save-${name}`, after: [] });
const project = (saveId: string | null = null): StoredProject => ({
  ...{ id: PROJECT, revision: 3, saveId, createdAt: '', updatedAt: '' },
  document: createDocument('Sunucudaki'),
});
const conflict = () => new ApiError(409, 'project_conflict', 'Çakışma.', { project: project() });

let storage: FakeStorage;
const saveProject = vi.spyOn(api, 'saveProject');
const sent = () => saveProject.mock.calls.map(([, save]) => save.document.name);

beforeEach(() => {
  storage = new FakeStorage();
  vi.stubGlobal('localStorage', storage);
  saveProject.mockReset().mockResolvedValue({ revision: 4 });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** What a page could not save. Every one is a second newer than the one before. */
function leave(name: string, session = name): void {
  keepUnsaved(PROJECT, session, saveOf(name));
  vi.advanceTimersByTime(1000);
}

describe('what a page could not save', () => {
  it('is sent by the next one, the oldest first', async () => {
    leave('Eski');
    leave('Yeni');
    keepUnsaved('proje0002', 'x', saveOf('Başka'));
    await sendUnsaved(PROJECT);
    expect(sent()).toEqual(['Eski', 'Yeni']);
    expect(Object.keys(storage)).toEqual(['unsaved:proje0002:x']);
  });

  it('waits as long as there is no connection', async () => {
    leave('Benimki');
    saveProject.mockRejectedValue(offlineError());
    await expect(sendUnsaved(PROJECT)).rejects.toMatchObject({ code: 'offline' });
    expect(readUnsaved(project())?.save.document.name).toBe('Benimki');
  });

  it('is offered to the editor when somebody else has saved, and not sent again', async () => {
    leave('Benimki');
    saveProject.mockRejectedValue(conflict());
    await sendUnsaved(PROJECT);
    await sendUnsaved(PROJECT);
    expect(sent()).toEqual(['Benimki']);
    expect(readUnsaved(project())).toMatchObject({ session: 'Benimki', save: { saveId: 'save-Benimki' } });
  });

  it('is forgotten together with the project', async () => {
    leave('Bir');
    leave('İki');
    saveProject.mockRejectedValue(new ApiError(404, 'project_not_found', 'Yok.'));
    await sendUnsaved(PROJECT);
    expect(sent()).toEqual(['Bir']);
    expect(Object.keys(storage)).toEqual([]);

    leave('Üç');
    forgetUnsaved(PROJECT);
    expect(Object.keys(storage)).toEqual([]);
  });

  it('stays when its page wrote something newer in the meantime', async () => {
    leave('İlk', 'sayfa');
    saveProject.mockImplementation(async () => {
      leave('Sonraki', 'sayfa');
      return { revision: 4 };
    });
    await sendUnsaved(PROJECT);
    expect(readUnsaved(project())?.save.document.name).toBe('Sonraki');
  });

  it('is only read when it can be used and the server does not have it', () => {
    leave('Ulaşan');
    storage.setItem(`unsaved:${PROJECT}:bozuk`, JSON.stringify({ session: 'bozuk', at: Date.now(), save: { document: {} } }));
    storage.setItem(`unsaved:${PROJECT}:yarım`, '{"session":');
    expect(readUnsaved(project('save-Ulaşan'))).toBeNull();
    // What cannot be read at all is left alone.
    expect(Object.keys(storage)).toEqual([`unsaved:${PROJECT}:yarım`]);
  });

  it('is remembered by the tab when the browser stores nothing', async () => {
    vi.stubGlobal('localStorage', undefined);
    leave('Benimki');
    expect(readUnsaved(project())?.save.document.name).toBe('Benimki');
    await sendUnsaved(PROJECT);
    expect(sent()).toEqual(['Benimki']);
    expect(readUnsaved(project())).toBeNull();
  });
});
