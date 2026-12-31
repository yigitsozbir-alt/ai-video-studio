import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { expect } from 'vitest';
import { follow, type ChatFilm } from '../../src/chat/film.ts';
import type { Question } from '../../src/chat/questions.ts';
import { usualAnswer, type Call } from './claude.ts';
import { submit } from './film.ts';
import { makeVideo, tone } from './media.ts';

/** Makes films the way a Claude in a chat does: with nothing but the command. */

export const MINUTE = 60_000;

/** A folder like people have it: two videos, one of them twice, and things that are no footage. */
export async function makeClips(directory: string): Promise<string> {
  await mkdir(path.join(directory, 'dün'), { recursive: true });
  const one = await makeVideo(path.join(directory, 'bir.mp4'), { id: 1, frames: 90, sound: tone(300, 0.3) });
  await makeVideo(path.join(directory, 'iki.mp4'), { id: 2, frames: 90, sound: tone(700, 0.3) });
  await writeFile(path.join(directory, 'dün/bir kopya.mp4'), await readFile(one));
  await writeFile(path.join(directory, 'boş.mp4'), '');
  await writeFile(path.join(directory, '._bir.mp4'), 'not a video');
  await writeFile(path.join(directory, 'liste.txt'), 'bir, iki');
  return directory;
}

/** Runs the command like in a terminal, in a folder of its own. */
async function run(args: string[], input: string): Promise<{ code: number; output: string }> {
  const child = spawn(process.execPath, [path.resolve('scripts/film.ts'), ...args], { cwd: path.dirname(process.env.DATA_DIR!), env: process.env });
  child.stdin.end(input);
  const [output, errors, code] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    new Promise<number>((resolve) => child.once('close', resolve)),
  ]);
  return { code, output: output + errors };
}

/** What the command says when it works. */
export async function film(args: string[], input = ''): Promise<string> {
  const { code, output } = await run(args, input);
  expect(code, output).toBe(0);
  return output;
}

/** What it says when it does not. */
export async function failed(args: string[], input = ''): Promise<string> {
  const { code, output } = await run(args, input);
  expect(code, output).toBe(1);
  return output;
}

export const start = (...files: string[]) => film(['start', '--wish', 'Kısa ve sakin bir film olsun.', ...files]);
export const answer = ({ number }: Question, value: unknown) => film(['answer', String(number)], JSON.stringify(value));

/** Answers everything about the footage. Returns when the director has to go on, or when the film is over. */
export async function untilDirecting(): Promise<ChatFilm> {
  for (;;) {
    const state = await follow(MINUTE, () => 300);
    if (state.status !== 'working' || state.questions[0]?.wants === 'calls') return state;
    expect(state.questions).not.toEqual([]);
    await Promise.all(state.questions.map(async (question) => answer(question, usualAnswer(await readQuestion(question)))));
  }
}

async function readQuestion({ directory, shape }: Question) {
  const request = await readFile(path.join(directory, 'request.md'), 'utf8');
  const { properties } = JSON.parse(await readFile(shape!, 'utf8')) as { properties: object };
  return { fields: Object.keys(properties), text: request.slice(request.indexOf('\n\n') + 2) };
}

/** Goes on to the director's next step, and takes it. */
export const direct = async (...calls: Call[]) => answer((await untilDirecting()).questions[0]!, calls);

const FRAME = { title: 'Çubuklar', story: 'Çubuklar gelir.', format: { aspect: '16:9', fps: 30 }, language: 'tr' };
const OPENING = { id: 's1', source: 'V1', in: 0, out: 1, why: 'Açılış.' };

/** A film from one video, and one from two. */
export const ONE_SHOT = submit({ ...FRAME, shots: [OPENING] });
export const TWO_SHOTS = submit({ ...FRAME, shots: [OPENING, { id: 's2', source: 'V2', in: 1, out: 2, why: 'Kapanış.' }] });
