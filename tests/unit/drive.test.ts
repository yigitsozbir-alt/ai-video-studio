import { describe, expect, it } from 'vitest';
import type { AssetKind } from '../../src/core/asset.ts';
import { chooseItems, findDriveLinks, withoutDriveLinks, type DriveItem } from '../../src/core/drive.ts';

const ID = '1AbC-dEf_GhIjKlMnOpQrStUvWxYz0123';
const only = (text: string) => {
  const found = findDriveLinks(text);
  expect(found).toHaveLength(1);
  return found[0]!.reference;
};

describe('Drive links', () => {
  it.each([
    `https://drive.google.com/file/d/${ID}/view?usp=sharing`,
    `https://drive.google.com/file/d/${ID}/view?usp=drive_link`,
    `https://drive.google.com/file/u/0/d/${ID}/edit`,
    `https://drive.google.com/open?id=${ID}&usp=drive_copy`,
    `https://drive.google.com/uc?export=download&id=${ID}`,
    `https://drive.usercontent.google.com/download?id=${ID}&export=download`,
    `https://drive.google.com/drive/folders/${ID}?usp=sharing`,
    `https://drive.google.com/drive/u/1/folders/${ID}`,
    `https://drive.google.com/drive/mobile/folders/${ID}?usp=drive_link`,
    `https://drive.google.com/folderview?id=${ID}`,
    `drive.google.com/drive/folders/${ID}`,
    `HTTPS://Drive.Google.com/file/d/${ID}`,
    `https://www.google.com/url?q=https%3A%2F%2Fdrive.google.com%2Ffile%2Fd%2F${ID}%2Fview&sa=D`,
  ])('reads %s', (link) => {
    expect(only(link)).toEqual({ id: ID, resourceKey: null });
  });

  it('keeps the resource key of older links', () => {
    expect(only(`https://drive.google.com/file/d/${ID}/view?resourcekey=0-aBcD_12`)).toEqual({
      id: ID,
      resourceKey: '0-aBcD_12',
    });
  });

  it('finds several links in a message and drops repeats and punctuation', () => {
    const other = `2${ID.slice(1)}`;
    const text = `Videolar burada: https://drive.google.com/file/d/${ID}/view, bir de (https://drive.google.com/drive/folders/${other}).
Tekrar: https://drive.google.com/open?id=${ID}`;
    expect(findDriveLinks(text).map(({ reference }) => reference?.id)).toEqual([ID, other]);
  });

  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://drive.google.com/drive/my-drive',
    'https://drive.google.com.evil.example/file/d/1AbCdEfGhIjKlMnOpQrStUv/view',
    'https://evil.example/?u=drive.google.com/file/d/',
    "https://drive.google.com/file/d/..%2F..%2Fabout'or'1/view",
    'https://drive.google.com/file/d/kisa/view',
  ])('reports %s as unusable', (link) => {
    expect(only(link)).toBeNull();
  });

  it('leaves the words around them', () => {
    const folder = `https://drive.google.com/drive/folders/${ID}?usp=sharing`;
    const file = `https://drive.google.com/file/d/2${ID.slice(1)}/view`;
    expect(withoutDriveLinks(`${folder}\n\nBu klasörü kurgula`)).toBe('Bu klasörü kurgula');
    expect(withoutDriveLinks(`Şundan ${folder} ve ${file}, bir de ${folder} kısa bir film`)).toBe('Şundan ve bir de kısa bir film');
    expect(withoutDriveLinks(`Kısa film\n${file}\n\n${folder}\n\nMüzik sakin olsun`)).toBe('Kısa film\n\nMüzik sakin olsun');
    expect(withoutDriveLinks(folder)).toBe('');
    // Whose files have not been taken over, and what does not lead to Drive at all.
    expect(withoutDriveLinks(`${file} ve ${folder}`, folder)).toBe(`${file} ve`);
    expect(withoutDriveLinks('Şunun gibi: https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('Şunun gibi: https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });

  it('finds nothing in plain text', () => {
    expect(findDriveLinks('Tatil videoları, düğün 2026')).toEqual([]);
  });
});

describe('choosing among many files', () => {
  const list = (kind: AssetKind, count: number, more: Partial<DriveItem> = {}): DriveItem[] =>
    Array.from({ length: count }, (_, index) => ({
      ...{ id: `${kind}${index}`, resourceKey: null, access: 'link', kind, name: `${kind} ${index}`, folder: '', size: 1, duration: null },
      ...{ modifiedAt: null, thumbnailUrl: null, problem: null, ...more },
    }));
  const chosen = (items: DriveItem[], room: number) => chooseItems(items, room).map(({ id }) => id);

  it('takes them from everywhere in the list, in its order', () => {
    expect(chosen(list('video', 10), 5)).toEqual(['video0', 'video2', 'video4', 'video6', 'video8']);
    expect(chosen(list('video', 7), 3)).toEqual(['video0', 'video2', 'video4']);
    const [first, second] = [list('video', 200), list('image', 90)];
    expect(chosen([...first.slice(0, 100), ...second, ...first.slice(100)], 30)).toEqual(Array.from({ length: 30 }, (_, index) => `video${Math.floor((index * 200) / 30)}`));
  });

  it('takes the music, then videos, and photos where there is room left', () => {
    const items = [...list('image', 8), ...list('video', 4), ...list('audio', 1)];
    expect(chosen(items, 7)).toEqual(['image0', 'image4', 'video0', 'video1', 'video2', 'video3', 'audio0']);
    expect(chosen(items, 3)).toEqual(['video0', 'video2', 'audio0']);
  });

  it('takes everything that can be used where there is no limit, and nothing where there is no room', () => {
    const items = [...list('video', 3), ...list('image', 2, { problem: 'Dosya boş' }), ...list('audio', 2)];
    expect(chosen(items, Number.POSITIVE_INFINITY)).toEqual(['video0', 'video1', 'video2', 'audio0', 'audio1']);
    expect(chosen(items, 5)).toHaveLength(5);
    expect(chosen(items, 0)).toEqual([]);
  });
});
