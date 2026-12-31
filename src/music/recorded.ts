import { SoundBankLoader, SpessaLog, SpessaSynthProcessor } from 'spessasynth_core';
import { collectionWith } from './collection.ts';
import { RATE, silence, type Stereo } from './dsp.ts';
import type { PlayedNote } from './synth.ts';

/** A place in the collection, by the numbers of the General MIDI standard. */
export interface Recording {
  program: number;
  bank?: number;
  isKit?: boolean;
  /** Semitones, for recordings that sound lower than they are written. */
  shift?: number;
}

/** Name of the file a recording is in where every instrument is a file of its own. What shares recordings is in the same one. */
export const fileOf = ({ program, isKit = false }: Recording): string => (isKit ? `kit-${program}` : String(program));

/** Reading a collection takes a second, so every one of them gets a player that stays. */
const players = new Map<string, Promise<SpessaSynthProcessor>>();

function playerFor(recording: Recording): Promise<SpessaSynthProcessor> {
  const { name, read } = collectionWith(recording);
  let player = players.get(name);
  if (!player) {
    player = open(read);
    players.set(name, player);
    // Without a connection it may work the next time.
    player.catch(() => players.delete(name));
  }
  return player;
}

async function open(read: () => Promise<ArrayBuffer>): Promise<SpessaSynthProcessor> {
  const collection = await read();
  // A new player complains that it has no instruments yet.
  SpessaLog.setLogLevel(false, false, false);
  const player = new SpessaSynthProcessor(RATE, { eventsEnabled: false, effectsEnabled: false });
  await player.ready;
  player.soundBankManager.addSoundBank(SoundBankLoader.fromArrayBuffer(collection), 'main');
  SpessaLog.setLogLevel(false, true, false);
  return player;
}

/** Plays notes on a recorded instrument. `length` is in samples. */
export async function playRecorded(recording: Recording, notes: readonly PlayedNote[], length: number): Promise<Stereo> {
  const { program, bank = 0, isKit = false, shift = 0 } = recording;
  const player = await playerFor(recording);
  player.stopAll(true);
  player.reset();
  // The tenth channel plays drums, every other one a single instrument.
  const channel = isKit ? 9 : 0;
  player.controllerChange(channel, 0, bank);
  player.programChange(channel, program);

  const events = notes
    .flatMap(({ start, length: held, note, strength }) => [
      { at: Math.round(start * RATE), note: note + shift, velocity: Math.max(1, Math.min(127, Math.round(strength * 127))) },
      { at: Math.round((start + held) * RATE), note: note + shift, velocity: 0 },
    ])
    // A note ends before the same one is struck again.
    .toSorted((a, b) => a.at - b.at || a.velocity - b.velocity);
  const sound = silence(length);
  let position = 0;
  const playUntil = (end: number) => {
    while (position < end) {
      const count = Math.min(128, end - position);
      player.process(sound[0] as Float32Array, sound[1] as Float32Array, position, count);
      position += count;
    }
  };
  for (const { at, note, velocity } of events) {
    playUntil(Math.min(at, length));
    if (at >= length) break;
    if (velocity > 0) player.noteOn(channel, note, velocity);
    else player.noteOff(channel, note);
  }
  playUntil(length);
  return sound;
}
