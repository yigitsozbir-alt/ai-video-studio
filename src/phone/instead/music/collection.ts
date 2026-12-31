/// <reference types="vite/types/importMeta.d.ts" />
import type * as server from '../../../music/collection.ts';
import { fileOf } from '../../../music/recorded.ts';

/** Written by web/instruments.ts. */
const ADDRESSES = import.meta.glob<string>('../../../../web/instruments/*.sf3', { query: '?url', import: 'default', eager: true });

export type { Collection } from '../../../music/collection.ts';

/** Only the instrument itself, so nobody waits for all the others. */
export const collectionWith: typeof server.collectionWith = (recording) => {
  const name = fileOf(recording);
  return {
    name,
    read: async () => {
      const address = ADDRESSES[`../../../../web/instruments/${name}.sf3`];
      if (!address) throw new Error(`There is no file with instrument ${name}`);
      const response = await fetch(address);
      if (!response.ok) throw new Error(`Instrument ${name} could not be fetched: ${response.status}`);
      return response.arrayBuffer();
    },
  };
};
