import type { AssetUses } from '@/core/edit';

const list = new Intl.ListFormat('tr');

/** Where a file plays, for a sentence that goes on with “kullanılıyor”. Empty when it plays nowhere. */
export const usesText = ({ timeline, versions, kept }: AssetUses): string =>
  list.format([
    ...(timeline ? ['timeline’da'] : []),
    ...(versions.length > 0 ? [`${list.format(versions.map((number) => `${number}.`))} sürümde`] : []),
    ...(kept > 0 ? [`elle düzenlenen ${kept === 1 ? 'bir' : kept} kurguda`] : []),
  ]);
