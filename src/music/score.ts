import { z } from 'zod';
import { DRUM_NAMES, INSTRUMENT_NAMES, INSTRUMENTS, KIT_NAMES, KITS } from './instruments.ts';
import { METERS, type Meter } from './pattern.ts';
import { nameOfNote } from './theory.ts';

/** A piece of music as the composer writes it. The descriptions are read by the model that composes. */

const share = z.number().min(0).max(1);

const partSchema = z.strictObject({
  name: z
    .string()
    .regex(/^[A-Za-z][\w-]{0,31}$/, 'use a letter first, then letters, digits, - and _')
    .describe('Short name of your choice, such as bass or theme.'),
  instrument: z.enum(INSTRUMENT_NAMES),
  volume: share.optional().describe('Every part is brought to a balanced loudness first. 0.7 (default) leaves it there, 1 is up front, 0.4 far back.'),
  octave: z.number().int().min(-3).max(3).optional().describe('Moves degrees and chords. Note names stay as written.'),
  pan: z.number().min(-1).max(1).optional().describe('-1 is left, 1 is right.'),
  tone: share.optional().describe('1 (default) is open, 0.6 soft, 0.3 like music behind a wall.'),
  reverb: share.optional(),
  echo: share.optional().describe('Repeats in time with the beat.'),
});
export type Part = z.infer<typeof partSchema>;

const playSchema = z.strictObject({
  part: z.string().describe('Name of a part.'),
  notes: z.string().min(1).max(8000).describe('Pattern in the notation above. It repeats until the section ends.'),
  volume: share.optional().describe("Instead of the part's own volume in this section."),
  volumeEnd: share.optional().describe('The volume moves there over the section, for a crescendo or a fade.'),
  tone: share.optional(),
  toneEnd: share.optional().describe('The tone moves there over the section. Opening from 0.3 to 1 builds tension.'),
  gate: z.number().min(0.05).max(1).optional().describe('How much of its length every note sounds. 0.4 is short and dry, 1 (default) connected.'),
});

const drumPattern = z.string().min(1).max(4000).optional();

const sectionSchema = z.strictObject({
  name: z.string().min(1).max(40).describe('intro, build, drop, verse, break, ending and so on.'),
  bars: z.number().int().min(1).max(128),
  chords: z.string().max(4000).optional().describe('Such as "Am | F | C G | Em7". Repeats until the section ends. Left out: the chords of the section before.'),
  play: z.array(playSchema).max(24).optional(),
  drums: z
    .strictObject(Object.fromEntries(DRUM_NAMES.map((name) => [name, drumPattern])) as Record<(typeof DRUM_NAMES)[number], typeof drumPattern>)
    .optional(),
  drumVolume: share.optional().describe('0.7 by default.'),
  drumVolumeEnd: share.optional(),
  drumTone: share.optional(),
  drumToneEnd: share.optional(),
});
export type Section = z.infer<typeof sectionSchema>;

export const scoreSchema = z.strictObject({
  title: z.string().trim().min(1).max(80).describe('Name of the piece. The person sees it.'),
  tempo: z.number().min(40).max(200).describe('Beats per minute.'),
  meter: z
    .enum(Object.keys(METERS) as [Meter, ...Meter[]])
    .describe('In 6/8 and 12/8 a beat is three eighths long. 7/8 and 9/8 are the limping meters of Turkey and the Balkans: every beat has two eighths and the last one three.'),
  swing: z
    .strictObject({ unit: z.union([z.literal(8), z.literal(16)]), amount: share })
    .optional()
    .describe('Delays every second eighth or sixteenth. 0.3 is relaxed, 1 is jazz.'),
  kit: z.enum(KIT_NAMES).optional().describe(`The drums. ${KIT_NAMES.map((name) => `${name}: ${KITS[name].about}`).join('; ')}.`),
  space: share.optional().describe('Size of the room: 0.2 a studio, 0.4 (default) a hall, 0.9 a cathedral.'),
  pump: share.optional().describe('How far every kick pushes the other parts down for a moment. 0.6 is typical for house, 0 (default) for anything natural.'),
  parts: z.array(partSchema).max(24),
  sections: z.array(sectionSchema).min(1).max(40),
});
export type Score = z.infer<typeof scoreSchema>;

const catalogue = () =>
  INSTRUMENT_NAMES.map((name) => {
    const { about, role, base, centre } = INSTRUMENTS[name];
    return `${name}: ${about}${role === 'effect' ? '' : ` [${nameOfNote(base)} ${nameOfNote(centre)}]`}`;
  }).join('\n');

/** How to write a score, for the description of the tool. */
export const COMPOSING = `Records a piece of music that you write for the film, played by recorded and electronic instruments. Answers with the time of every section. The piece can then be used in the plan like any other sound, and its beats are known exactly.

What makes it work in a film:
- The tempo decides how fast the film can be cut: at 120 beats per minute a bar of four beats lasts two seconds. Count the bars you need for every part of the story.
- Give it a shape. Begin with one or two parts, add one every two to eight bars, take things away right before the high point, and let everything play there. Music that is the same from start to end tires.
- Three to six parts are enough, with one of them leading. Keep the melody away where people talk.
- A melody that stays in the ear is short, comes back with small changes, moves mostly in steps, rests, and has notes of the chord on strong beats.
- Chords that change every bar or two, and at least one that is less expected, carry a feeling better than two that alternate.
- Bass and kick belong together. The bass plays the root on the first beat.
- End with a section of one or two bars in which a last chord is struck and held.

How notes are written: bars are separated by |. Everything in a bar shares its length evenly, so "c" is a whole bar, "1 5" two halves and sixteen steps are sixteenths. % repeats the bar before. A pattern repeats until its section ends.

notes, one entry per step with spaces in between:
. rest
- the note before goes on, also into the next bar
1 to 15: degree of the chord that is playing. 1 is its root, 3 its third (minor in a minor chord), 5 its fifth, 7 its seventh, 8 the root an octave higher. ' raises by an octave, a comma lowers by one: 3' or 5,
c the whole chord, with smooth movement from one to the next
A4, F#3, Bb5: exact notes. C4 is the middle of a piano. Best for melodies
+ joins notes that sound together: 1+5 or E4+G4
! after a note accents it, ? makes it soft

Drums have one sign per step without spaces: x hit, X accent, o soft, . rest, 2 3 4 that many quick hits within the step.

Example of one section of 4 bars in 4/4:
chords "Am | F | C | G"
bass "1 . . 1 . . 1 . 1 . . 1 . 5 . 8"
keys "c - - - . . c - - - - - . . . ."
theme "A4 - C5 E5 | D5 - C5 - | G4 - - E4 | D4 - - ."
kick "x...x...x...x..."
snare "....x.......x..."
hat "..x...x...x...x. | % | % | ..x...x...x.x.44"

Instruments. In brackets are the note from which 1 is counted upwards and the note around which c lies, and octave moves both:
${catalogue()}`;
