import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuarterTurns } from '../../src/core/asset.ts';
import { Claude, ClaudeError } from '../../src/director/claude.ts';
import { findTurns, type Recording } from '../../src/director/orient.ts';
import { toolchains, type Toolchain } from '../../src/server/ffmpeg.ts';
import { prepareMedia } from '../../src/server/ingest.ts';
import { Failure, FakeClaude, namesIn, REFUSAL, type Question } from '../support/claude.ts';
import { barcodePng, makeVideo, temporaryDirectory } from '../support/media.ts';
import { lookAtBars } from '../support/orient.ts';

let root: string;
let remove: () => Promise<void>;
let fake: FakeClaude;
let tools: Toolchain;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('orient'));
  fake = await FakeClaude.start({ turn: () => [] });
  for (const [name, value] of Object.entries(fake.env)) vi.stubEnv(name, value);
  tools = (await toolchains())[0]!;
});
afterAll(async () => {
  await fake.stop();
  await remove();
});
beforeEach(() => {
  fake.forget();
  fake.script = { turn: () => [] };
});

/** A recording of the bars with the number `id`, lying on its side by some quarters. */
async function record(label: string, id: number, turn: QuarterTurns): Promise<Recording> {
  const directory = path.join(root, label);
  await mkdir(directory);
  const isPhoto = label.startsWith('P');
  const input = path.join(directory, isPhoto ? 'original.png' : 'original.mp4');
  if (isPhoto) await writeFile(input, await barcodePng(id, 0, 640, 360));
  else await makeVideo(input, { id, frames: 60 });
  const { media, picture } = await prepareMedia(input, directory, { turn });
  const { width, height, duration } = media;
  return { id: `asset${label}`, label, file: { kind: isPhoto ? 'image' : 'video', file: path.join(directory, picture!), duration, width, height } };
}

const find = (recordings: Recording[]) => {
  const signal = new AbortController().signal;
  const claude = new Claude({ model: 'claude-opus-5-6', signal });
  return findTurns(recordings, { claude, tools, signal, parallel: 2 }).then((turns) => ({ turns: Object.fromEntries(turns), cost: claude.cost.total }));
};
const fieldsOf = (questions: readonly Question[]) => questions.map(({ fields }) => fields[0]);

describe('which way is up', () => {
  const IDS = { V1: 1, V2: 2, V3: 3, V4: 4, P1: 5, P2: 6 };
  let recordings: Recording[];

  beforeAll(async () => {
    const turns = { V1: 0, V2: 1, V3: 2, V4: 3, P1: 0, P2: 1 } as const;
    recordings = await Promise.all((Object.keys(IDS) as Array<keyof typeof IDS>).map((label) => record(label, IDS[label], turns[label])));
  });

  it('is found for videos and photos', async () => {
    fake.script.ask = lookAtBars(IDS);
    const { turns, cost } = await find(recordings);
    // As many quarters as are missing for a full turn.
    expect(turns).toEqual({ assetV2: 3, assetV3: 2, assetV4: 1, assetP2: 3 });
    // Only what seems to be wrong is looked at again.
    expect(fieldsOf(fake.questions)).toEqual(['recordings', 'sheets']);
    expect(fake.questions.map(({ pictures }) => pictures)).toEqual([6, 4]);
    expect(cost).toMatchObject({ requests: 2 });
  });

  it('is left alone when nothing is wrong', async () => {
    expect((await find(recordings)).turns).toEqual({});
    expect(fieldsOf(fake.questions)).toEqual(['recordings']);
    fake.forget();
    expect(await find([])).toMatchObject({ turns: {}, cost: { requests: 0 } });
    expect(fake.requests).toBe(0);
  });

  it('only counts when two looks agree', async () => {
    const look = lookAtBars(IDS);
    fake.script.ask = async (question) => {
      const answer = (await look(question)) as { recordings?: Array<{ name: string; top: string }>; sheets?: Array<{ name: string; upright: string }> };
      // The first look takes a good recording for a wrong one, the second one cannot tell in one case and forgets another.
      for (const one of answer.recordings ?? []) if (one.name === 'V1') one.top = 'left';
      for (const one of answer.sheets ?? []) if (one.name === 'V3') one.upright = 'none';
      if (answer.sheets) answer.sheets = answer.sheets.filter(({ name }) => name !== 'V4');
      return answer;
    };
    expect((await find(recordings)).turns).toEqual({ assetV2: 3, assetP2: 3 });
  });

  it('stays open for a recording that the model refuses to look at', async () => {
    const look = lookAtBars(IDS);
    fake.script.ask = (question) => (namesIn(question.text).includes('V3') ? REFUSAL : look(question));
    expect((await find(recordings)).turns).toEqual({ assetV2: 3, assetV4: 1, assetP2: 3 });
  });

  it('is asked for in several requests when there is a lot of footage', async () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ ...recordings[index % 2]!, id: `many${index}`, label: `V${index + 10}` }));
    fake.script.ask = lookAtBars(Object.fromEntries(many.map(({ label }, index) => [label, IDS[index % 2 === 0 ? 'V1' : 'V2']])));
    const { turns } = await find(many);
    expect(turns).toEqual(Object.fromEntries(many.flatMap(({ id }, index) => (index % 2 === 1 ? [[id, 3]] : []))));
    expect(fake.questions.map(({ pictures }) => pictures).toSorted((a, b) => b - a)).toEqual([24, 8, 7, 6]);
  });

  it('says why it cannot be found out', async () => {
    fake.script.ask = () => {
      throw new Failure(402, 'billing_error', 'Your credit balance is too low.');
    };
    const failure: unknown = await find(recordings).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ClaudeError);
    expect(failure).toMatchObject({ details: 'Your credit balance is too low.' });
  });
});
