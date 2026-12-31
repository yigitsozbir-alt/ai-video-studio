import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { SoundEffectName } from '../core/sound-effects.ts';
import type { Source } from '../director/source.ts';
import { writeInPlace, writeJson } from '../server/files.ts';
import { waveFile } from './record.ts';
import { drawSoundEffect, soundEffectSource } from './sound-effects.ts';

/**
 * Writes a sound that was made for a film into a folder below `into`, laid out
 * like the media of a project. Returns the folder.
 */
export async function saveSound(into: string, { assetId, analysis }: Pick<Source, 'assetId' | 'analysis'>, samples: Float32Array): Promise<string> {
  const directory = path.join(into, assetId);
  await mkdir(directory, { recursive: true });
  await writeInPlace(path.join(directory, 'original'), waveFile(samples));
  await writeJson(path.join(directory, 'analysis.json'), analysis);
  return directory;
}

export const saveSoundEffect = (into: string, name: SoundEffectName): Promise<string> =>
  saveSound(into, soundEffectSource(name), drawSoundEffect(name));
