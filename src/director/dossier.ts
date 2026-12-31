import { MIN_SPEED } from '../core/document.ts';
import { HOST } from '../core/host.ts';
import { STEADY } from './beats.ts';
import { describeLines, describePicture, describeSounds, eventsIn, hearingNote, loudMoments, nameOfSound, pictureFacts, uprightShare } from './facts.ts';
import type { Footage } from './footage.ts';
import { sheetsFor, type WantedFrame } from './frames.ts';
import { isMusic } from './levels.ts';
import type { Moment } from './observe.ts';

/** Everything that is known about the footage, written down for the director. */

/** With more moments than this, dull ones are only mentioned. */
const MANY = 150;
/** Fewer pictures per second than this do not look like movement. */
const FLUENT = 24;
/** Pictures with fewer lines than this have to be enlarged to fill a film. */
const SMALL = 700;

const s = (second: number) => second.toFixed(1);

export function describeFootage(footage: readonly Footage[]): string {
  const isShort = footage.reduce((sum, { observation }) => sum + (observation?.moments.length ?? 0), 0) > MANY;
  const items = footage.map((item) => [heading(item), ...(item.kind === 'audio' ? soundFile(item) : pictures(item, isShort))].join('\n'));
  return [...(HOST.hearsWords || footage.every(({ media }) => !media.hasAudio) ? [] : [UNHEARD]), ...items].join('\n\n');
}

const UNHEARD =
  'Nobody can listen to recordings here. So it is not known what can be heard in them and whether somebody speaks, and there can be no captions. When the wish needs that, do without it and say so in your summary.';

function heading({ label, name, kind, media, recordedAt }: Footage): string {
  const facts = [
    kind === 'image' ? 'photo' : kind === 'video' ? `video, ${s(media.duration)} s` : `sound, ${s(media.duration)} s`,
    ...(kind === 'audio' ? [] : [`${media.width}×${media.height}${Math.min(media.width, media.height) < SMALL ? ' (small, so every zoom makes it softer)' : ''}`, ...uprightShare(media)]),
    ...(kind === 'video' ? [slowness(media.fps)] : []),
    ...(recordedAt ? [`recorded ${recordedAt.replace('T', ' ')}`] : []),
  ];
  return `## ${label} "${name}": ${facts.join(', ')}`;
}

/** How slow footage can be played before it stutters. */
function slowness(fps: number): string {
  const slowest = Math.max(MIN_SPEED, Math.ceil((FLUENT / fps) * 20) / 20);
  return `${Math.round(fps)} pictures per second, ${slowest > 0.85 ? 'so no slow motion' : `slow motion down to speed ${slowest}`}`;
}

function pictures(item: Footage, isShort: boolean): string[] {
  const { kind, media, observation } = item;
  const moments = observation?.moments ?? [];
  const lines = describeLines(item, 0, media.duration);
  return [
    ...(observation?.summary ? [observation.summary] : []),
    ...(observation && observation.cast.length > 0 ? [`In it: ${observation.cast.join('; ')}`] : []),
    ...(kind === 'video' ? hearingNote(item) : []),
    ...(moments.length > 0
      ? kind === 'image'
        ? [`- ${grades(moments[0]!)} ${describeMoment(item, moments[0]!)}`]
        : ['Moments:', ...moments.map((moment) => (isShort && moment.interest <= 2 ? dullLine(moment) : momentLine(item, moment)))]
      : ['Nobody watched this one, so look at it before you use it.']),
    ...(lines.length > 0 ? ['Transcript:', ...lines] : []),
  ];
}

const grades = ({ quality, interest }: Moment) => `quality ${quality}, interest ${interest};`;

const dullLine = (moment: Moment) => `- ${s(moment.start)}–${s(moment.end)}; ${grades(moment)} ${moment.shot}; ${moment.what.split(/(?<=\.) /)[0]}`;

function momentLine(item: Footage, moment: Moment): string {
  const { start, end, best, peak, events } = moment;
  const { analysis, listening } = item;
  const heard = eventsIn(item, start, end)
    .filter(({ name }) => (listening?.lines.length ?? 0) === 0 || !/speech|conversation|narration/i.test(name))
    .slice(0, 3)
    .map(nameOfSound);
  const loud = analysis?.sound ? loudMoments(analysis.sound, start, end).slice(0, 3).toSorted((a, b) => a - b) : [];
  const facts = [
    ...(analysis?.picture ? [describePicture(pictureFacts(analysis.picture, start, end))] : []),
    ...(heard.length > 0 ? [`heard: ${heard.join(', ')}`] : []),
    ...(loud.length > 0 ? [`loudest at ${loud.map(s).join(', ')}`] : []),
  ];
  const when = `${s(start)}–${s(end)}, best ${s(best.start)}–${s(best.end)}${peak === null ? '' : `, peak ${s(peak)}`};`;
  const happens = events.length > 0 ? ` At ${events.map(({ second, what }) => `${s(second)} ${what.replace(/\.$/, '')}`).join(', ')}.` : '';
  return `- ${when} ${grades(moment)} ${describeMoment(item, moment)}${happens}${facts.length > 0 ? ` [${facts.join('; ')}]` : ''}`;
}

function describeMoment({ media }: Footage, { what, shot, subject, upright, problems }: Moment): string {
  const parts = [
    `${shot};`,
    what,
    `Subject: ${subject}.`,
    ...(media.width > media.height ? [`Upright crop ${upright}.`] : []),
    ...(problems ? [`Problems: ${problems}.`] : []),
  ];
  return parts.join(' ').replaceAll('..', '.');
}

function soundFile(item: Footage): string[] {
  const { analysis, listening, media } = item;
  const lines = describeLines(item, 0, media.duration);
  const music = analysis?.music;
  const known: string[] = [];
  if (isMusic(item) && music) {
    if (music.confidence < STEADY) known.push('Music without a steady beat that was found.');
    else {
      const first = music.beats[music.firstDownbeat] ?? 0;
      known.push(`Music at ${Math.round(music.tempo * 10) / 10} beats per minute. A bar lasts ${(((music.beatsPerBar ?? 4) * 60) / music.tempo).toFixed(2)} s, the first one starts at ${first.toFixed(2)}.`);
    }
    if (music.sections.length > 1) {
      known.push(`Energy: ${music.sections.map(({ start, end, energy }) => `${s(start)}–${s(end)} ${Math.round(energy * 100)}%`).join(', ')}`);
    }
  }
  const sounds = listening ? describeSounds(item, 0, media.duration).slice(0, 40) : [];
  return [
    ...known,
    ...hearingNote(item),
    ...(sounds.length > 0 ? [`Can be heard: ${sounds.join('; ')}`] : []),
    ...(lines.length > 0 ? ['Transcript:', ...lines] : []),
  ];
}

/** One picture of every moment. When there are too many moments, the ones that matter most, but something of every source. */
export function overviewFrames(footage: readonly Footage[], budget: number, sheets = Number.POSITIVE_INFINITY): WantedFrame[] {
  const all = footage.flatMap((item) => {
    const file = item.file;
    if (!file) return [];
    const moments = item.observation?.moments ?? [];
    if (item.kind === 'image' || moments.length === 0) {
      const second = item.media.duration / 2;
      const label = item.kind === 'image' ? item.label : `${item.label} ${s(second)}`;
      return [{ frame: { footage: file, second, label }, worth: Number.POSITIVE_INFINITY }];
    }
    const best = Math.max(...moments.map(worthOf));
    return moments.map((moment) => {
      const second = moment.peak ?? (moment.best.start + moment.best.end) / 2;
      return {
        frame: { footage: file, second, label: `${item.label} ${s(second)}` },
        worth: worthOf(moment) === best ? Number.POSITIVE_INFINITY : worthOf(moment),
      };
    });
  });
  const chosen = new Set<(typeof all)[number]>();
  for (const one of all.toSorted((a, b) => b.worth - a.worth)) {
    if (chosen.size === budget) break;
    // Where a sheet is full, there may still be room on the one for another shape.
    if (sheetsFor([...chosen, one].map(({ frame }) => frame.footage), 'small') <= sheets) chosen.add(one);
  }
  return all.filter((one) => chosen.has(one)).map(({ frame }) => frame);
}

const worthOf = ({ interest, quality }: Moment) => interest * 2 + quality;
