import { z } from 'zod';
import type { QuarterTurns } from '../core/asset.ts';
import { mapLimited } from '../server/parallel.ts';
import { Refusal, type Claude, type Content } from './claude.ts';
import { inQuestions, readFrame, sheetsOf, type FootageFile, type FrameOptions } from './frames.ts';
import { LIMITS } from './limits.ts';
import { pictureOf } from './observe.ts';
import { turnInSquare, type RawPicture } from './pictures.ts';
import { drawSheet } from './sheet.ts';

/**
 * Phones sometimes do not notice how they are held, and store a video on its
 * side. Claude finds such footage from a few small pictures. What looks wrong is
 * shown again in all four directions, and only turned when both answers agree,
 * because turning a good recording would be worse than leaving a bad one.
 */

export interface Recording {
  id: string;
  /** Unique among the recordings that are looked at together. */
  label: string;
  file: FootageFile;
}

interface OrientOptions extends FrameOptions {
  claude: Claude;
  /** Requests at the same time. */
  parallel: number;
}

/** Where a video is looked at, as parts of its length. */
const MOMENTS = [0.15, 0.5, 0.85];
/** Side of the square that a picture has to fit into, first of all recordings and then of the few that may be wrong. */
const [FIRST, SECOND] = [336, 300];
/** Pictures that are read at the same time. */
const PARALLEL = 6;

const EDGES = ['top', 'right', 'bottom', 'left', 'unclear'] as const;
const firstSchema = z.object({
  recordings: z
    .array(
      z.object({
        name: z.string(),
        shown_by: z.string().describe('What tells it, in two to six words.'),
        top: z.enum(EDGES).describe('The edge of the picture that the top of the scene points to.'),
      }),
    )
    .describe('One for every recording.'),
});

const COLUMNS = ['1', '2', '3', '4'] as const;
const secondSchema = z.object({
  sheets: z.array(z.object({ name: z.string(), shown_by: z.string().describe('What tells it, in two to six words.'), upright: z.enum([...COLUMNS, 'none']) })),
});

/** Clockwise turns that bring an edge to the top. */
const TURNS: Record<(typeof EDGES)[number], QuarterTurns> = { top: 0, left: 1, bottom: 2, right: 3, unclear: 0 };

const FIRST_PROMPT = `You check whether recordings are the right way up. Phones and cameras sometimes store a video or a photo turned by a quarter or by half, so that people lie on their side and walls run sideways. Such a file has to be turned before anybody works with it.

${
  LIMITS.isShared
    ? 'You get sheets with small pictures of them. The label above each picture names its recording. A video is shown at three moments, with their seconds in the labels, and a photo once.'
    : 'You get pictures, each after the name of its recording. A video is shown at three moments side by side, and a photo once.'
}

For every recording say towards which edge of its picture the top of the scene points, as you see it there: the edge where the sky or the ceiling is, and the heads of people who stand.
- top: it is the right way up. This is by far the most common.
- right, bottom, left: the scene is turned that way. With right, standing people have their heads at the right edge.
- unclear: nothing shows it, or the moments of a video disagree.

Go by gravity: people who stand or sit, faces, buildings, trees, the horizon, liquids, hanging lamps and writing. A camera that was only held at a slant does not count, and neither does somebody who lies down in a room that is the right way up. The shape of a picture says nothing, because people film both upright and wide on purpose. A table or a floor seen straight from above has no top, so that is unclear.`;

const SECOND_PROMPT = `You decide how recordings have to be turned so that they are the right way up.

You get one sheet for each recording, after its name. The columns 1 to 4 show the same pictures turned in four different ways. A video has three rows, which are three moments of it.

Say in which column people, buildings and everything else stand upright, as somebody saw it who was there with a level head. In one column the scene is right, in the others it lies on its side or stands on its head. Go by gravity and by faces and writing, not by the shape of the pictures. Answer none when nothing in them shows it, or when no column is right for all rows.`;

/** How recordings have to be turned to be the right way up. Those that are fine, or where nobody can tell, are not in it. */
export async function findTurns(recordings: readonly Recording[], options: OrientOptions): Promise<Map<string, QuarterTurns>> {
  const { claude, parallel } = options;
  const found = new Map<string, QuarterTurns>();
  const suspects: Array<{ recording: Recording; turn: QuarterTurns }> = [];

  const picturesOf = ({ file }: Recording) => secondsOf(file).map(() => file);
  await mapLimited(inQuestions(recordings, { most: LIMITS.recordings, size: 'small', picturesOf }), parallel, async (group) => {
    const answers = await askAll(group, async (some) => {
      const content = await (LIMITS.isShared ? together(some, options) : oneByOne(some, options));
      return (await claude.ask({ system: FIRST_PROMPT, content, schema: firstSchema, effort: 'medium' })).recordings;
    });
    for (const recording of group) {
      const turn = TURNS[answers.find(({ name }) => name === recording.label)?.top ?? 'unclear'];
      if (turn !== 0) suspects.push({ recording, turn });
    }
  });

  await mapLimited(groupsOf(suspects, LIMITS.suspects), parallel, async (group) => {
    const sheets = await mapLimited(group, PARALLEL, ({ recording }) => allWays(recording, options));
    const answers = await askAll(group, async (some) => {
      const content = some.flatMap((suspect): Content[] => introduce(suspect.recording, sheets[group.indexOf(suspect)]!));
      return (await claude.ask({ system: SECOND_PROMPT, content, schema: secondSchema, effort: 'medium' })).sheets;
    });
    for (const { recording, turn } of group) {
      const column = answers.find(({ name }) => name === recording.label)?.upright ?? 'none';
      if (column !== 'none' && turnIn(recording, COLUMNS.indexOf(column)) === turn) found.set(recording.id, turn);
    }
  });
  return found;
}

function groupsOf<Item>(items: readonly Item[], size: number): Item[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

/** One recording that Claude does not want to look at must not stand in the way of the others. */
async function askAll<Item, Answer>(items: Item[], ask: (items: Item[]) => Promise<Answer[]>): Promise<Answer[]> {
  try {
    return await ask(items);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    if (items.length === 1) return [];
    const middle = Math.ceil(items.length / 2);
    return [...(await askAll(items.slice(0, middle), ask)), ...(await askAll(items.slice(middle), ask))];
  }
}

const introduce = ({ label, file }: Recording, sheet: Buffer): Content[] => [
  { type: 'text', text: `${file.kind === 'image' ? 'Photo' : 'Video'} ${label}:` },
  pictureOf(sheet),
];

const secondsOf = ({ kind, duration }: FootageFile): number[] => (kind === 'image' ? [0] : MOMENTS.map((part) => part * duration));

function readMoments({ file }: Recording, side: number, options: FrameOptions): Promise<Array<{ second: number; picture: RawPicture }>> {
  const box = { width: side, height: side };
  return Promise.all(secondsOf(file).map(async (second) => ({ second, picture: await readFrame(file, second, box, options) })));
}

/** Every recording on a sheet of its own. */
async function oneByOne(recordings: Recording[], options: FrameOptions): Promise<Content[]> {
  const sheets = await mapLimited(recordings, PARALLEL, async (recording) => {
    const moments = await readMoments(recording, FIRST, options);
    const cells = moments.map(({ second, picture }) => ({ picture, label: recording.file.kind === 'image' ? '' : `${second.toFixed(1)} s` }));
    return drawSheet(cells, cells.length);
  });
  return recordings.flatMap((recording, index) => introduce(recording, sheets[index]!));
}

async function together(recordings: Recording[], options: FrameOptions): Promise<Content[]> {
  const wanted = recordings.flatMap(({ label, file }) =>
    secondsOf(file).map((second) => ({ footage: file, second, label: file.kind === 'image' ? label : `${label} ${second.toFixed(1)}` })),
  );
  const sheets = await sheetsOf(wanted, 'small', options);
  return [{ type: 'text', text: `The recordings are ${recordings.map(({ label }) => label).join(', ')}.` }, ...sheets.map(({ data }) => pictureOf(data))];
}

/** The same pictures in all four directions, one below the other. */
async function allWays(recording: Recording, options: FrameOptions): Promise<Buffer> {
  const moments = await readMoments(recording, SECOND, options);
  const cells = moments.flatMap(({ picture }) =>
    COLUMNS.map(async (label, column) => ({ label, picture: await turnInSquare(picture, turnIn(recording, column) * 90, SECOND) })),
  );
  return drawSheet(await Promise.all(cells), COLUMNS.length);
}

/** How the pictures in a column are turned. The first one is not always as it was recorded, so that nobody can guess. */
function turnIn({ id }: Recording, column: number): QuarterTurns {
  const start = [...id].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0);
  return ((start + column) % COLUMNS.length) as QuarterTurns;
}
