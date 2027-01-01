import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Library } from '../../src/client/library.ts';
import type { Asset } from '../../src/core/asset.ts';
import { HOST } from '../../src/core/host.ts';
import { Production } from '../../src/film/production.ts';

const asset = (id: string, made: Asset['made'] = null): Asset => ({
  ...{ id, name: `${id}.mp4`, kind: 'video', status: 'ready', progress: 1, error: null, size: 1000, createdAt: '' },
  ...{ made, turn: 0, missingTurn: 0, media: null, speech: null },
  ...{ pictureUrl: null, audioUrl: null, coverUrl: null, strip: null, waveform: null },
});
const files = (count: number) => Array.from({ length: count }, (_, index) => new File(['x'], `${index + 1}.mp4`));

const { mostFootage } = HOST;
beforeEach(() => {
  HOST.mostFootage = 5;
});
afterEach(() => {
  HOST.mostFootage = mostFootage;
});

/** With two videos and what the AI has made itself. */
function start() {
  const library = new Library('proje0001', [asset('one'), asset('two'), asset('music', 'music')]);
  const add = vi.spyOn(library, 'add').mockReturnValue([]);
  const production = new Production(library);
  return { production, added: () => add.mock.calls.flatMap(([given]) => given.map(({ name }) => name)), failure: () => production.store.getState().failure?.message };
}

it('takes all files that there is room for', () => {
  const { production, added, failure } = start();
  expect(production.room).toBe(3);
  expect(production.add(files(3))).toBe(true);
  expect(added()).toEqual(['1.mp4', '2.mp4', '3.mp4']);
  expect(failure()).toBeUndefined();
});

it('says so when it leaves some of them out', () => {
  const { production, added, failure } = start();
  expect(production.add(files(8))).toBe(false);
  expect(added()).toEqual(['1.mp4', '2.mp4', '3.mp4']);
  expect(failure()).toBe('Bir filmde en fazla 5 dosya kullanılabilir. Seçtiğiniz 8 dosyadan ilk 3 tanesi eklendi.');
});

it('counts what is still on its way', () => {
  const { production, added, failure } = start();
  production.library.store.setState({ uploads: Array.from({ length: 3 }, (_, index) => ({ id: `u${index}`, name: 'x.mp4', kind: 'video', size: 1, sent: 0, status: 'sending', error: null })) as never });
  expect(production.room).toBe(0);
  expect(production.add(files(1))).toBe(false);
  expect(added()).toEqual([]);
  expect(failure()).toBe('Bir filmde en fazla 5 dosya kullanılabilir. Yenisini eklemek için önce birini silin.');
});

it('has no limit on a server', () => {
  HOST.mostFootage = mostFootage;
  const { production, added } = start();
  expect(production.add(files(400))).toBe(true);
  expect(added()).toHaveLength(400);
});
