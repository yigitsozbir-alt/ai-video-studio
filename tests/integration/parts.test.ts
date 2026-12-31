import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toolchains, type Toolchain } from '../../src/server/ffmpeg.ts';
import { joinVideo } from '../../src/worker/mixdown.ts';
import { takeOut } from '../../src/worker/parts.ts';
import { makeVideo, pictureTimes, readFrames, temporaryDirectory } from '../support/media.ts';

const { signal } = new AbortController();
let directory: string;
let remove: () => Promise<void>;
let tools: Toolchain;

beforeAll(async () => {
  // The list of the parts has to cope with such a name.
  ({ directory, remove } = await temporaryDirectory("Ali'nin parçaları"));
  [tools] = (await toolchains()) as [Toolchain];
});
afterAll(() => remove());

/** Like Remotion writes them. */
const encode = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-video_track_timescale', '90000'];

describe('the parts of a video', () => {
  it.each([24, 30, 60])('are joined to the exact frame at %i frames per second, and can be taken out again', async (fps) => {
    // Seconds that cannot be written exactly, and that are all rounded the same way.
    const lengths = [5, 8, 11, 14];
    const files = await Promise.all(
      lengths.map((frames, id) => makeVideo(path.join(directory, `${fps} ${id}.mp4`), { id, frames, fps, width: 280, height: 64, encode })),
    );
    // So many that small errors in the times would add up to a large one.
    const order = Array.from({ length: 240 }, (_, index) => (index * 7 + Math.floor(index / 5)) % 4);
    const frames = (ids: number[]) => ids.flatMap((id) => Array.from({ length: lengths[id]! }, (_, frame) => `${id}:${frame}`));
    const join = async (name: string, parts: string[], ids: number[]) => {
      const video = path.join(directory, `${fps} ${name}.mp4`);
      await joinVideo(parts, null, video, { tools, signal, fps, loudness: null });
      expect(await pictureTimes(video, fps)).toEqual(frames(ids).map((_, index) => index));
      expect(await readFrames(video)).toEqual(frames(ids));
      return video;
    };
    const video = await join('first', order.map((id) => files[id]!), order);

    const chosen = [239, 0, 120, 121, 57];
    const taken = await Promise.all(
      chosen.map(async (index) => {
        const from = order.slice(0, index).reduce((sum, id) => sum + lengths[id]!, 0);
        const output = path.join(directory, `${fps} taken ${index}.mp4`);
        await takeOut({ video, from, until: from + lengths[order[index]!]! }, output, { tools, signal, fps });
        return output;
      }),
    );
    const ids = chosen.map((index) => order[index]!);
    await join('again', taken, ids);
    // After a change some parts are new.
    await join('changed at the start', [files[1]!, ...taken], [1, ...ids]);
    await join('changed in the middle', [...taken.slice(0, 2), files[3]!, ...taken.slice(2)], [...ids.slice(0, 2), 3, ...ids.slice(2)]);
  });
});
