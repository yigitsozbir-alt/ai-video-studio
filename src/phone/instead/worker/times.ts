import { EncodedPacketSink } from 'mediabunny';
import type * as server from '../../../worker/times.ts';
import { disk, toBlob } from '../../disk/disk.ts';
import { openMedia } from '../../media/open.ts';

export const timesOf: typeof server.timesOf = async (file, { signal }) => {
  const { input, video } = await openMedia(toBlob(await disk().read(file)));
  try {
    const pictures: number[] = [];
    if (video) {
      for await (const { timestamp } of new EncodedPacketSink(video).packets(undefined, undefined, { metadataOnly: true })) pictures.push(timestamp);
    }
    signal.throwIfAborted();
    return { pictures, length: await input.computeDuration() };
  } finally {
    input.dispose();
  }
};
