import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BasicSoundBank, SoundBankLoader, SpessaLog } from 'spessasynth_core';
import { COLLECTION } from '../src/music/collection.ts';
import { INSTRUMENTS, KITS } from '../src/music/instruments.ts';
import { fileOf, type Recording } from '../src/music/recorded.ts';

/**
 * All instruments together are a file of 36 MB. A phone only gets the ones a
 * piece is written for, so every one of them is a file of its own.
 */
export async function writeInstruments(directory: string): Promise<void> {
  const files = new Map<string, Recording[]>();
  for (const recording of recordings()) files.set(fileOf(recording), [...(files.get(fileOf(recording)) ?? []), recording]);
  const wanted = JSON.stringify({ from: path.basename(COLLECTION), files: [...files] });
  const note = path.join(directory, 'files.json');
  if ((await readFile(note, 'utf8').catch(() => null)) === wanted) return;

  await mkdir(directory, { recursive: true });
  SpessaLog.setLogLevel(false, false, false);
  await BasicSoundBank.ready;
  const collection = await readFile(COLLECTION);
  const all = SoundBankLoader.fromArrayBuffer(collection.buffer.slice(collection.byteOffset, collection.byteOffset + collection.byteLength));
  for (const [name, together] of files) {
    const bank = new BasicSoundBank('sf2');
    bank.soundBankInfo = { ...all.soundBankInfo };
    const presets = together.map(({ program, bank: number = 0, isKit = false }) =>
      all.getPreset({ program, bankMSB: number, bankLSB: 0, isGMGSDrum: isKit }, 'gs'),
    );
    bank.addCompletePresets([...new Set(presets)]);
    await writeFile(path.join(directory, `${name}.sf3`), new Uint8Array(bank.writeSF3()));
  }
  await writeFile(note, wanted);
}

function recordings(): Recording[] {
  const instruments = Object.values(INSTRUMENTS).flatMap(({ sound }) => (typeof sound === 'string' ? [] : [sound]));
  const kits = Object.values(KITS).map(({ recorded }) => ({ program: recorded, isKit: true }));
  return [...instruments, ...kits];
}
