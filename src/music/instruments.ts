import { BUILT_KITS, type Drum } from './drums.ts';
import type { Recording } from './recorded.ts';
import type { SynthName } from './synth.ts';

/** What a part does in the piece, which decides how loud it is next to the others. */
export type Role = 'bass' | 'chords' | 'pad' | 'melody' | 'effect';

export interface Instrument {
  /** For the composer. */
  about: string;
  role: Role;
  sound: Recording | SynthName;
  /** Lowest and highest note at which it still sounds like itself. */
  range: readonly [number, number];
  /** Degrees of a chord count from the first root at or above this note. */
  base: number;
  /** Whole chords are played around this note. */
  centre: number;
  reverb: number;
  echo?: number;
  /** Seconds between the strings of a chord. */
  strum?: number;
  /** Seconds by which a player is usually early or late. */
  loose?: number;
}

type Traits = Partial<Pick<Instrument, 'reverb' | 'echo' | 'strum' | 'loose'>>;

const instrument = (
  about: string,
  role: Role,
  sound: Recording | SynthName | number,
  range: readonly [number, number],
  base: number,
  centre: number,
  traits: Traits = {},
): Instrument => ({
  about,
  role,
  sound: typeof sound === 'number' ? { program: sound } : sound,
  range,
  base,
  centre,
  reverb: 0.2,
  ...(typeof sound === 'string' ? {} : { loose: 0.005 }),
  ...traits,
});

export const INSTRUMENTS = {
  piano: instrument('grand piano', 'chords', 0, [21, 108], 48, 60, { strum: 0.004 }),
  soft_piano: instrument('mellow piano for quiet, intimate scenes', 'chords', { program: 0, bank: 8 }, [21, 108], 48, 60, { strum: 0.006, reverb: 0.32, loose: 0.009 }),
  electric_piano: instrument('warm, for soul and lo-fi', 'chords', 4, [28, 103], 48, 60, { strum: 0.005 }),
  organ: instrument('drawbar organ', 'chords', { program: 16, shift: 12 }, [36, 96], 48, 62),
  church_organ: instrument('solemn', 'pad', 19, [28, 96], 48, 60, { reverb: 0.4 }),
  accordion: instrument('folk and street music', 'chords', 21, [41, 89], 53, 64),
  harmonica: instrument('lonely, open road', 'melody', 22, [60, 96], 60, 72, { reverb: 0.3 }),
  celesta: instrument('small soft bells, wonder', 'melody', 8, [60, 108], 72, 78, { reverb: 0.35 }),
  glockenspiel: instrument('bright bells', 'melody', 9, [67, 108], 72, 80, { reverb: 0.3 }),
  music_box: instrument('childhood', 'melody', 10, [60, 108], 72, 78, { reverb: 0.35 }),
  vibraphone: instrument('soft metal bars, jazz and night', 'chords', 11, [53, 89], 60, 67, { reverb: 0.3 }),
  marimba: instrument('wooden, light and playful', 'chords', 12, [45, 96], 60, 67),
  xylophone: instrument('dry and comic', 'melody', 13, [65, 108], 72, 79),
  kalimba: instrument('thumb piano, intimate and warm', 'melody', 108, [55, 96], 60, 72, { reverb: 0.28 }),
  steel_drums: instrument('Caribbean beach', 'melody', 114, [52, 90], 60, 70),
  nylon_guitar: instrument('soft acoustic guitar', 'chords', 24, [40, 83], 48, 57, { strum: 0.014 }),
  steel_guitar: instrument('folk and pop guitar, for strumming and picking', 'chords', 25, [40, 84], 48, 57, { strum: 0.012 }),
  ukulele: instrument('sunny and carefree', 'chords', { program: 24, bank: 8 }, [55, 88], 60, 67, { strum: 0.012 }),
  clean_guitar: instrument('clean electric guitar', 'chords', 27, [40, 86], 52, 60, { strum: 0.01, echo: 0.12 }),
  muted_guitar: instrument('palm muted, for a driving pulse', 'chords', 28, [40, 76], 40, 52, { echo: 0.1 }),
  overdrive_guitar: instrument('rough rock guitar', 'chords', 29, [40, 88], 40, 52, { strum: 0.008 }),
  distortion_guitar: instrument('heavy guitar, for power chords such as E5', 'chords', 30, [40, 88], 40, 50, { strum: 0.006 }),
  banjo: instrument('country', 'chords', 105, [48, 84], 55, 64, { strum: 0.012 }),
  sitar: instrument('India', 'melody', 104, [48, 84], 60, 67, { reverb: 0.3 }),
  acoustic_bass: instrument('double bass, plucked', 'bass', 32, [28, 62], 28, 40, { reverb: 0.06 }),
  finger_bass: instrument('round electric bass', 'bass', 33, [28, 62], 28, 40, { reverb: 0.04 }),
  pick_bass: instrument('electric bass with bite, for rock', 'bass', 34, [28, 62], 28, 40, { reverb: 0.04 }),
  slap_bass: instrument('funk', 'bass', 36, [28, 62], 28, 40, { reverb: 0.04 }),
  violin: instrument('solo', 'melody', 40, [55, 100], 60, 74, { reverb: 0.35 }),
  cello: instrument('solo, deep and human', 'melody', 42, [36, 76], 48, 55, { reverb: 0.35 }),
  strings: instrument('string orchestra, slow and full', 'pad', 49, [28, 96], 48, 62, { reverb: 0.35 }),
  fast_strings: instrument('string orchestra with a quick attack, for rhythms', 'chords', 48, [28, 96], 48, 62, { reverb: 0.3 }),
  tremolo_strings: instrument('trembling strings, suspense', 'pad', 44, [28, 96], 48, 62, { reverb: 0.35 }),
  pizzicato: instrument('plucked strings, light and curious', 'chords', 45, [36, 96], 48, 64, { reverb: 0.3 }),
  harp: instrument('for arpeggios', 'chords', 46, [24, 103], 48, 64, { strum: 0.03, reverb: 0.35 }),
  timpani: instrument('orchestra kettledrums, play the root', 'bass', 47, [36, 60], 36, 43, { reverb: 0.35 }),
  choir: instrument('wordless choir', 'pad', 52, [40, 84], 48, 62, { reverb: 0.4 }),
  oohs: instrument('soft human voices', 'pad', 53, [48, 84], 55, 65, { reverb: 0.35 }),
  trumpet: instrument('solo', 'melody', 56, [54, 86], 60, 70, { reverb: 0.3 }),
  trombone: instrument('solo', 'melody', 57, [36, 74], 48, 58, { reverb: 0.3 }),
  horns: instrument('French horns, noble', 'pad', 60, [41, 77], 48, 60, { reverb: 0.4 }),
  brass: instrument('brass section, for hits and fanfares', 'chords', 61, [36, 86], 48, 62, { reverb: 0.3 }),
  saxophone: instrument('tenor, night and jazz', 'melody', 66, [44, 78], 56, 64, { reverb: 0.3 }),
  clarinet: instrument('solo', 'melody', 71, [50, 91], 60, 70, { reverb: 0.3 }),
  oboe: instrument('solo, longing', 'melody', 68, [58, 90], 60, 72, { reverb: 0.35 }),
  flute: instrument('solo, airy', 'melody', 73, [60, 96], 60, 76, { reverb: 0.35 }),
  pan_flute: instrument('wide landscapes', 'melody', 75, [60, 96], 60, 74, { reverb: 0.4 }),
  shakuhachi: instrument('breathy bamboo flute, close to a ney', 'melody', 77, [55, 91], 60, 71, { reverb: 0.4 }),
  shenai: instrument('piercing reed, close to a zurna', 'melody', 111, [55, 86], 60, 70, { reverb: 0.25 }),
  whistle: instrument('a person whistling', 'melody', 78, [60, 96], 72, 79, { reverb: 0.3 }),
  taiko: instrument('huge drums, whose pitch hardly shows', 'bass', 116, [36, 72], 36, 48, { reverb: 0.4 }),
  saws: instrument('wide wall of saws, for big electronic chords', 'chords', 'saws', [36, 96], 48, 64, { reverb: 0.25, echo: 0.1 }),
  pluck: instrument('short electronic notes, for patterns', 'chords', 'pluck', [36, 100], 60, 67, { reverb: 0.25, echo: 0.25 }),
  lead: instrument('singing electronic melody', 'melody', 'lead', [48, 96], 60, 72, { reverb: 0.22, echo: 0.22 }),
  bell: instrument('electronic bell', 'melody', 'bell', [60, 100], 72, 79, { reverb: 0.35, echo: 0.2 }),
  glass: instrument('soft glassy keys', 'chords', 'glass', [48, 100], 60, 69, { reverb: 0.35, echo: 0.15 }),
  warm_pad: instrument('soft carpet of sound', 'pad', 'pad', [36, 90], 48, 60, { reverb: 0.4 }),
  drone: instrument('dark and low, tension', 'pad', 'drone', [24, 67], 36, 43, { reverb: 0.35 }),
  synth_bass: instrument('punchy, for house and pop', 'bass', 'bass', [28, 60], 28, 40, { reverb: 0 }),
  dark_bass: instrument('growling, for drum and bass and trailers', 'bass', 'dark', [28, 58], 28, 40, { reverb: 0.02 }),
  acid_bass: instrument('squelching, for techno', 'bass', 'acid', [28, 62], 36, 43, { reverb: 0.04, echo: 0.08 }),
  sub_bass: instrument('almost only felt', 'bass', 'sub', [26, 52], 28, 36, { reverb: 0 }),
  bass_808: instrument('long booming bass that dies away, for hip hop and trap', 'bass', 'boom', [26, 55], 28, 36, { reverb: 0 }),
  riser: instrument('noise that rises over the whole note and stops where the note ends', 'effect', 'riser', [0, 127], 60, 60, { reverb: 0.2 }),
  downer: instrument('noise that falls over the whole note', 'effect', 'downer', [0, 127], 60, 60, { reverb: 0.3 }),
  impact: instrument('one deep hit for a big moment', 'effect', 'impact', [0, 127], 60, 60, { reverb: 0.35 }),
} satisfies Record<string, Instrument>;
export type InstrumentName = keyof typeof INSTRUMENTS;
export const INSTRUMENT_NAMES = Object.keys(INSTRUMENTS) as [InstrumentName, ...InstrumentName[]];

export const DRUM_NAMES = [
  'kick', 'snare', 'clap', 'rim', 'snap', 'hat', 'open_hat', 'ride', 'crash', 'shaker', 'tambourine', 'tom_low', 'tom_mid', 'tom_high',
  'conga_low', 'conga_high', 'bongo_low', 'bongo_high', 'cowbell', 'woodblock', 'triangle',
] as const;
export type DrumName = (typeof DRUM_NAMES)[number];

/** Notes of the General MIDI drum map. */
const DRUM_NOTES: Partial<Record<DrumName, number>> = {
  kick: 36, snare: 38, clap: 39, rim: 37, hat: 42, open_hat: 46, ride: 51, crash: 49, shaker: 70, tambourine: 54, tom_low: 43, tom_mid: 47, tom_high: 50,
  conga_low: 64, conga_high: 63, bongo_low: 61, bongo_high: 60, cowbell: 56, woodblock: 76, triangle: 81,
};

export interface Kit {
  about: string;
  built: Partial<Record<DrumName, Drum>>;
  /** Number of the recorded kit that plays the rest. */
  recorded: number;
  notes: Partial<Record<DrumName, number>>;
  reverb: number;
  /** How far the peaks are rounded off. */
  drive: number;
}

const { club, trap, lofi, cinematic } = BUILT_KITS;

export const KITS = {
  club: { about: 'electronic, for house, techno and pop', built: club, recorded: 0, notes: {}, reverb: 0.06, drive: 1.3 },
  trap: { about: 'electronic, deep and crisp, for hip hop and trap', built: trap, recorded: 0, notes: {}, reverb: 0.06, drive: 1.3 },
  lofi: { about: 'soft and dusty, for relaxed beats', built: lofi, recorded: 0, notes: {}, reverb: 0.08, drive: 1.6 },
  cinematic: { about: 'huge and slow, for trailers', built: cinematic, recorded: 48, notes: { crash: 59 }, reverb: 0.4, drive: 1.2 },
  acoustic: { about: 'natural drum set, for pop and folk', built: { snap: club.snap }, recorded: 0, notes: {}, reverb: 0.12, drive: 1.1 },
  rock: { about: 'loud drum set', built: { snap: club.snap }, recorded: 16, notes: {}, reverb: 0.16, drive: 1.5 },
  jazz: { about: 'light drum set', built: { snap: club.snap }, recorded: 32, notes: {}, reverb: 0.14, drive: 1 },
  brushes: { about: 'drum set played with brushes, for ballads', built: { snap: club.snap }, recorded: 40, notes: {}, reverb: 0.16, drive: 1 },
} satisfies Record<string, Kit>;
export type KitName = keyof typeof KITS;
export const KIT_NAMES = Object.keys(KITS) as [KitName, ...KitName[]];

export const drumNote = (kit: Kit, drum: DrumName): number | null => kit.notes[drum] ?? DRUM_NOTES[drum] ?? null;
