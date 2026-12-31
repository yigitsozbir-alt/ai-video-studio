import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { toolchains, type Toolchain } from '../../src/server/ffmpeg.ts';
import { faultOf } from '../../src/worker/check.ts';
import { ffmpegBundled, makeVideo, temporaryDirectory, tone } from '../support/media.ts';

const { signal } = new AbortController();
let directory: string;
let remove: () => Promise<void>;
let tools: Toolchain;

beforeAll(async () => {
  ({ directory, remove } = await temporaryDirectory('check'));
  [tools] = (await toolchains()) as [Toolchain];
});
afterAll(() => remove());

it('tells a video that is as planned from one that is not', async () => {
  const file = (name: string) => path.join(directory, `${name}.mp4`);
  const small = { width: 280, height: 64 };
  const h264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'];
  const video = await makeVideo(file('whole'), { id: 1, frames: 30, sound: tone(440, 0.5), ...small });
  const slower = await makeVideo(file('slower'), { id: 1, frames: 30, fps: 25, ...small });
  const late = await makeVideo(file('late'), { id: 1, frames: 30, ...small, encode: [...h264, '-bf', '0', '-bsf:v', 'setts=ts=TS+gte(N\\,20)/30/TB'] });
  await ffmpegBundled(['-i', video, '-map', '0:v', '-map', '0:a', '-c', 'copy', '-af', 'apad=pad_dur=2', '-c:a', 'aac', file('long')]);
  const check = (name: string, frames = 30) => faultOf(name, { frames, fps: 30, tools, signal });

  expect(await check(video)).toBeNull();
  expect(await check(video, 31)).toBe('it has 30 pictures instead of 31');
  expect(await check(slower)).toContain('picture 1 of 30 is shown at 1.2 instead of 1');
  expect(await check(late)).toContain('picture 20 of 30 is shown at 21 instead of 20');
  expect(await check(file('long'))).toMatch(/^it is 3\.\d+ s long instead of 1 s$/);
});
