import { setTimeout as sleep } from 'node:timers/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, offlineError } from '../../src/client/api.ts';
import { Library } from '../../src/client/library.ts';
import type { Asset, QuarterTurns } from '../../src/core/asset.ts';

const LYING: Asset = {
  ...{ id: 'videoasset0001', name: 'yan.mp4', kind: 'video', status: 'ready', progress: 1, error: null, size: 1000, createdAt: '' },
  ...{ made: null, turn: 0, missingTurn: 0, media: null, speech: null },
  ...{ pictureUrl: null, audioUrl: null, coverUrl: null, strip: null, waveform: null },
};

const turnMedia = vi.spyOn(api, 'turnMedia');
/** The way it lies after every request. */
const asked = () => turnMedia.mock.calls.map(([, , turn]) => turn);

const answer = async (_projectId: string, _assetId: string, turn: QuarterTurns): Promise<Asset> => {
  await sleep(20);
  return { ...LYING, turn, missingTurn: turn, status: 'processing' };
};

beforeEach(() => {
  turnMedia.mockReset().mockImplementation(answer);
});

describe('turning a picture', () => {
  it('counts every press, also those before the server has answered', async () => {
    const library = new Library('proje0001', [LYING]);
    await Promise.all([library.turn(LYING), library.turn(LYING), library.turn(LYING)]);
    expect(asked()).toEqual([1, 2, 3]);
    expect(library.store.getState().assets).toMatchObject([{ turn: 3 }]);
  });

  it('goes on from where it was when a request failed', async () => {
    const library = new Library('proje0001', [LYING]);
    turnMedia.mockRejectedValueOnce(offlineError());
    const presses = await Promise.allSettled([library.turn(LYING), library.turn(LYING)]);
    expect(presses.map(({ status }) => status)).toEqual(['rejected', 'fulfilled']);
    expect(library.store.getState().assets).toMatchObject([{ turn: 1 }]);
  });

  it('leaves alone what was deleted meanwhile', async () => {
    vi.spyOn(api, 'deleteMedia').mockResolvedValue(undefined);
    const library = new Library('proje0001', [LYING]);
    await Promise.all([library.turn(LYING), library.remove(LYING.id), library.turn(LYING)]);
    expect(asked()).toEqual([1]);
    expect(library.store.getState().assets).toEqual([]);
  });
});
