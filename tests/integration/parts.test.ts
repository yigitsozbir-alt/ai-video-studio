import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toolchains, type Toolchain } from '../../src/server/ffmpeg.ts';
import { joinVideo } from '../../src/worker/mixdown.ts';
import { takeOut } from '../../src/worker/parts.ts';
import { makeVideo, readFrames, temporaryDirectory } from '../support/media.ts';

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

/** When each frame is shown, counted in the steps of the file. */
async function timesOf(file: string): Promise<number[]> {
  const { stdout } = await promisify(execFile)(
    tools.ffprobe,
    ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts', '-of', 'json', file],
    { env: tools.env, maxBuffer: 1e9 },
  );
  return (JSON.parse(stdout) as { packets: Array<{ pts: number }> }).packets.map(({ pts }) => pts).toSorted((a, b) => a - b);
}

describe('the parts of a video', () => {
  it.each([24, 30, 60])('are joined to the exact frame at %i frames per second, and can be taken out again', async (fps) => {
    // Seconds that cannot be written exactly, and that are all rounded the same way.
    const lengths = [5, 8, 11, 14];
    const files = await Promise.all(
      lengths.map((frames, id) => makeVideo(path.join(directory, `${fps} ${id}.mp4`), { id, frames, fps, width: 280, height: 64 })),
    );
    // So many that small errors in the times would add up to a large one.
    const order = Array.from({ length: 240 }, (_, index) => (index * 7 + Math.floor(index / 5)) % 4);
    const frames = (ids: number[]) => ids.flatMap((id) => Array.from({ length: lengths[id]! }, (_, frame) => `${id}:${frame}`));
    const video = path.join(directory, `${fps}.mp4`);
    await joinVideo(order.map((id) => files[id]!), null, video, { tools, signal, fps, loudness: null });
    expect(await timesOf(video)).toEqual(frames(order).map((_, index) => index * 10));
    expect(await readFrames(video)).toEqual(frames(order));

    const chosen = [239, 0, 120, 121, 57];
    const taken = await Promise.all(
      chosen.map(async (index) => {
        const from = order.slice(0, index).reduce((sum, id) => sum + lengths[id]!, 0);
        const output = path.join(directory, `${fps} taken ${index}.mp4`);
        await takeOut({ video, from, until: from + lengths[order[index]!]! }, output, { tools, signal, fps });
        return output;
      }),
    );
    const again = path.join(directory, `${fps} again.mp4`);
    await joinVideo(taken, null, again, { tools, signal, fps, loudness: null });
    expect(await readFrames(again)).toEqual(frames(chosen.map((index) => order[index]!)));
  });
});
