import { describe, expect, it } from 'vitest';
import { findDriveLinks } from '../../src/core/drive.ts';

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

  it('finds nothing in plain text', () => {
    expect(findDriveLinks('Tatil videoları, düğün 2026')).toEqual([]);
  });
});
