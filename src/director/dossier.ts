import { STEADY } from './beats.ts';
import { describeLines, describePicture, describeSounds, eventsIn, pictureFacts } from './facts.ts';
import type { Footage } from './footage.ts';
import type { WantedFrame } from './frames.ts';
import { isMusic } from './levels.ts';
import type { Moment } from './observe.ts';

/** Everything that is known about the footage, written down for the director. */

const s = (second: number) => second.toFixed(1);

export function describeFootage(footage: readonly Footage[]): string {
  return footage.map((item) => [heading(item), ...(item.kind === 'audio' ? soundFile(item) : pictures(item))].join('\n')).join('\n\n');
}

function heading({ label, name, kind, media, recordedAt }: Footage): string {
  const facts = [
    kind === 'image' ? 'photo' : kind === 'video' ? `video, ${s(media.duration)} s` : `sound, ${s(media.duration)} s`,
    ...(kind === 'audio' ? [] : [`${media.width}×${media.height}`]),
    ...(kind === 'video' ? [`${Math.round(media.fps)} pictures per second`, media.hasAudio ? 'with sound' : 'without sound'] : []),
    ...(recordedAt ? [`recorded ${recordedAt.replace('T', ' ')}`] : []),
  ];
  return `## ${label} "${name}": ${facts.join(', ')}`;
}

function pictures(item: Footage): string[] {
  const { kind, media, observation } = item;
  const moments = observation?.moments ?? [];
  const lines = describeLines(item, 0, media.duration);
  return [
    ...(observation?.summary ? [observation.summary] : []),
    ...(observation && observation.cast.length > 0 ? [`In it: ${observation.cast.join('; ')}`] : []),
    ...(moments.length > 0
      ? kind === 'image'
        ? [`- ${grades(moments[0]!)} ${describeMoment(moments[0]!)}`]
        : ['Moments:', ...moments.map((moment) => momentLine(item, moment))]
      : ['Nobody watched this one, so look at it before you use it.']),
    ...(lines.length > 0 ? ['Transcript:', ...lines] : []),
  ];
}

const grades = ({ quality, interest }: Moment) => `quality ${quality}, interest ${interest};`;

function momentLine(item: Footage, moment: Moment): string {
  const { start, end, best, peak } = moment;
  const picture = item.analysis?.picture;
  const heard = eventsIn(item, start, end)
    .filter(({ name }) => (item.listening?.lines.length ?? 0) === 0 || !/speech|conversation|narration/i.test(name))
    .slice(0, 3)
    .map(({ name, certainty }) => `${name} ${Math.round(certainty * 100)}%`);
  const loud = (item.analysis?.sound?.peaks ?? []).filter(({ at }) => at >= start && at < end).slice(0, 3);
  const facts = [
    ...(picture ? [describePicture(pictureFacts(picture, start, end))] : []),
    ...(heard.length > 0 ? [`heard: ${heard.join(', ')}`] : []),
    ...(loud.length > 0 ? [`suddenly loud at ${loud.map(({ at }) => at.toFixed(1)).toSorted((a, b) => Number(a) - Number(b)).join(', ')}`] : []),
  ];
  const when = `${s(start)}–${s(end)}, best ${s(best.start)}–${s(best.end)}${peak === null ? '' : `, peak ${s(peak)}`};`;
  return `- ${when} ${grades(moment)} ${describeMoment(moment)}${facts.length > 0 ? ` [${facts.join('; ')}]` : ''}`;
}

const describeMoment = ({ what, shot, subject, feeling, problems }: Moment) =>
  [`${shot};`, what, `Subject: ${subject}.`, `Feels ${feeling}.`, ...(problems ? [`Problems: ${problems}.`] : [])].join(' ').replaceAll('..', '.');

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
    ...(sounds.length > 0 ? [`Can be heard: ${sounds.join('; ')}`] : []),
    ...(lines.length > 0 ? ['Transcript:', ...lines] : []),
  ];
}

/** One picture of every moment. When there are too many moments, the ones that matter most, but something of every source. */
export function overviewFrames(footage: readonly Footage[], budget: number): WantedFrame[] {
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
  const chosen = new Set(all.toSorted((a, b) => b.worth - a.worth).slice(0, budget));
  return all.filter((one) => chosen.has(one)).map(({ frame }) => frame);
}

const worthOf = ({ interest, quality }: Moment) => interest * 2 + quality;
