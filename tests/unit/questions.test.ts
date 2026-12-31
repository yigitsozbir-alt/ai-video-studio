import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { kindOf, readList } from '../../src/chat/drive.ts';
import { BadAnswer, readAnswer, withLimits } from '../../src/chat/questions.ts';

const answerSchema = z.object({
  summary: z.string().max(20),
  moments: z.array(
    z.object({ quality: z.number().int().min(1).max(5).describe('How good it is.'), peak: z.number().nullable(), shot: z.enum(['wide', 'close']) }),
  ).max(2),
});

let directory: string;
let shape: string;

beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'questions-'));
  shape = path.join(directory, 'shape.json');
  await writeFile(shape, JSON.stringify(betaZodOutputFormat(answerSchema).schema));
});
afterAll(() => rm(directory, { recursive: true }));

const moment = { quality: 4, peak: null, shot: 'wide' };
const read = (value: unknown) => readAnswer({ wants: 'answer', shape, tools: [] }, typeof value === 'string' ? value : JSON.stringify(value));
const problemsOf = (reading: Promise<unknown>) =>
  reading.then(
    () => [],
    (error: unknown) => (error instanceof BadAnswer ? error.problems : Promise.reject(error as Error)),
  );

describe('an answer with a fixed shape', () => {
  it('is taken when it fits', async () => {
    const answer = { summary: 'Güzel.', moments: [moment, { ...moment, peak: 2.5 }] };
    await expect(read(answer)).resolves.toEqual({ answer });
  });

  it('is checked for limits as well, which the client of the API moves into the descriptions', async () => {
    const { schema } = betaZodOutputFormat(answerSchema);
    expect(JSON.stringify(schema)).not.toContain('"maximum"');
    expect(JSON.stringify(withLimits(schema))).toContain('"maximum":5');
    const wrong = async (value: unknown) => (await problemsOf(read(value))).map((problem) => problem.split(':')[0]);
    expect(await wrong({ summary: 'x'.repeat(21), moments: [moment, { ...moment, quality: 6 }] })).toEqual(['summary', 'moments[1].quality']);
    expect(await wrong({ summary: 'Güzel.', moments: [moment, moment, moment] })).toEqual(['moments']);
  });

  it('says where it is wrong, in words', async () => {
    expect((await problemsOf(read('{"summary": ')))[0]).toMatch(/^This is no valid JSON: /);
    expect(await problemsOf(read([]))).toEqual([expect.stringMatching(/^The answer: .*expected object/)]);
    const problems = await problemsOf(read({ summary: 'Güzel.', moments: [{ quality: 4, shot: 'far' }] }));
    expect(problems).toEqual([expect.stringMatching(/^moments\[0\]\.peak: .*undefined.*, or: .*undefined/), expect.stringMatching(/^moments\[0\]\.shot: .*"wide"/)]);
  });
});

describe('calls of tools', () => {
  const calls = (value: unknown) => readAnswer({ wants: 'calls', shape: null, tools: ['look', 'finish'] }, JSON.stringify(value));

  it('may be one or several', async () => {
    const look = { tool: 'look', input: { seconds: [1] } };
    await expect(calls(look)).resolves.toEqual({ calls: [look] });
    await expect(calls([look, { tool: 'finish', input: {} }])).resolves.toEqual({ calls: [look, { tool: 'finish', input: {} }] });
  });

  it('need a tool that exists and an input', async () => {
    expect(await problemsOf(calls([{ tool: 'jump', input: {} }]))).toEqual(['There is no tool jump. There are look, finish.']);
    expect((await problemsOf(calls([])))[0]).toMatch(/^Write one or more calls/);
    expect((await problemsOf(calls({ tool: 'look' })))[1]).toMatch(/^\[0\]\.input: /);
  });
});

describe('a list of shared files', () => {
  it('is read the way the connector gives it', () => {
    const files = [
      { id: 'a-1_B', title: 'IMG_1.MOV', mimeType: 'video/quicktime', fileSize: '1234', viewUrl: 'https://…' },
      { id: 'folder', title: 'Alt klasör.mp4', mimeType: 'application/vnd.google-apps.folder' },
      { id: 'text', title: 'Notlar', mimeType: 'application/vnd.google-apps.document' },
      { id: 'c', title: 'Sahil', mimeType: 'video/mp4', fileSize: '0' },
    ];
    expect(readList(JSON.stringify({ files, nextPageToken: 'more' }))).toEqual([
      { id: 'a-1_B', name: 'IMG_1.MOV', size: 1234 },
      { id: 'c', name: 'Sahil.mp4', size: 0 },
    ]);
  });

  it('may be a plain one', () => {
    expect(readList('[{"id":"x","name":"bir.heic","size":5},{"id":"y","name":"iki.wav"},{"id":"z"}]')).toEqual([
      { id: 'x', name: 'bir.heic', size: 5 },
      { id: 'y', name: 'iki.wav', size: null },
    ]);
    expect(() => readList('[{"id":"../../etc"}]')).toThrow();
  });

  it('knows footage by its name', () => {
    expect(['a.MOV', 'b.heic', 'c.mp3', 'd.txt', 'mp4'].map(kindOf)).toEqual(['video', 'image', 'audio', null, null]);
  });
});
