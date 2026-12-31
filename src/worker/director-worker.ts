import path from 'node:path';
import type { Captions } from '../core/document.ts';
import type { EditMoment, EditResult, EditShot } from '../core/edit.ts';
import type { PlacedShot } from '../director/compile.ts';
import { Claude, ClaudeError, Refusal } from '../director/claude.ts';
import { describeDocument } from '../director/describe.ts';
import { direct, type EarlierEdit, type Edit } from '../director/direct.ts';
import { SubjectFinder } from '../director/follow.ts';
import { loadFootage, type Footage } from '../director/footage.ts';
import { watchFootage } from '../director/observe.ts';
import type { Source, SourceMap } from '../director/source.ts';
import { compose, loadComposition } from '../music/compose.ts';
import { saveSoundEffect } from '../music/save.ts';
import { isSoundEffect, soundEffectSource } from '../music/sound-effects.ts';
import type { NewSound } from '../server/assets.ts';
import { toolchains } from '../server/ffmpeg.ts';
import { writeJson } from '../server/files.ts';
import { hostJob, type Run } from './host.ts';
import { FILM_FILE, type DirectJob, type DirectReport, type Film } from './messages.ts';
import { openStudio } from './studio.ts';

/** Watches the footage, makes the film with Claude and writes it down. */

type Report = (report: DirectReport) => void;

export const run: Run<DirectJob, DirectReport> = async (job, { signal, report }) => {
  const claude = new Claude({ model: job.model, signal });
  try {
    await makeFilm(job, claude, signal, report);
  } catch (error) {
    // Only text crosses over to the server when a job fails.
    if (error instanceof ClaudeError) report({ type: 'problem', error: { message: error.message, detail: error.details } });
    throw error;
  } finally {
    report({ type: 'cost', cost: claude.cost.total });
  }
};
hostJob(run);

async function makeFilm(job: DirectJob, claude: Claude, signal: AbortSignal, report: Report): Promise<void> {
  const { directory, brief, language, parallel } = job;
  const at = (stage: EditMoment['stage'], change: Partial<EditMoment> = {}) =>
    report({ type: 'moment', moment: { stage, step: null, fraction: null, shots: null, ...change } });
  const paid = () => report({ type: 'cost', cost: claude.cost.total });

  const [tools] = await toolchains();
  if (!tools) throw new Error('No usable FFmpeg was found');
  const footage = await Promise.all(job.footage.map(loadFootage));
  const music = (await Promise.all(job.music.map(loadComposition))).filter((piece) => piece !== null);

  // Opened before anything costs money, because without it there is no film.
  at('watching', { step: 'opening' });
  const studio = await openStudio({
    files: Object.fromEntries(footage.map(({ assetId, media, file }) => [assetId, { picture: file?.file ?? null, media }])),
    browserExecutable: job.browserExecutable,
    signal,
    onProgress: (fraction) => at('watching', { step: 'opening', fraction }),
  });
  try {
    at('watching', { fraction: 0 });
    const refused = new Set<Footage>();
    await watchFootage(footage, {
      ...{ claude, language, parallel, tools, signal, budget: job.pictures },
      onWatched: ({ assetId, name }, { summary }) => {
        report({ type: 'news', news: { kind: 'watched', assetId, name, summary } });
        paid();
      },
      onRefused: (item) => {
        refused.add(item);
        report({ type: 'warning', text: `“${item.name}” kullanılmadı, çünkü Claude bu içerik üzerinde çalışmayı reddetti.` });
      },
      onProgress: (fraction) => at('watching', { fraction }),
    });
    const usable = footage.filter((item) => !refused.has(item));
    if (!usable.some(({ file }) => file)) throw new Refusal('Claude bu çekimlerin hiçbiri üzerinde çalışmayı kabul etmedi.');

    at('directing');
    const sources = new Map<string, Source>([...usable, ...music].map((source) => [source.label, source]));
    let shots = 0;
    const edit = await direct({
      ...{ claude, language, brief, tools, signal, effort: job.effort },
      footage: usable,
      earlier: job.earlier && earlierEdit(job.earlier, sources, report),
      compositions: music,
      finder: new SubjectFinder({ claude, parallel, tools, signal }),
      drawStills: studio.renderStills,
      compose: (score, label) => compose(score, { label, into: path.join(directory, 'sounds'), signal }),
      onNote: (text) => {
        at('directing');
        report({ type: 'news', news: { kind: 'note', text } });
        paid();
      },
      onWriting: (count) => {
        if (count !== shots) at('directing', { step: 'writing', shots: count });
        shots = count;
      },
      onVersion: (_, { shots: placed, document }) => {
        at('directing');
        const { fps } = document.settings;
        const draft = shotsOf(placed, fps).map(({ assetId, from, to, seconds }) => ({ assetId, from, to, seconds }));
        report({ type: 'news', news: { kind: 'version', shots: draft, seconds: placed.at(-1)!.end / fps } });
        paid();
      },
      onReview: () => {
        at('directing', { step: 'reviewing' });
        report({ type: 'news', news: { kind: 'review' } });
      },
    });
    await writeJson(path.join(directory, FILM_FILE), await filmOf(edit, directory, job.earlier?.document.captions ?? null));
  } finally {
    await studio.close();
  }
}

/** The film on the timeline as the director knows it, with what the person did to it by hand. */
function earlierEdit({ document, version, requests }: NonNullable<DirectJob['earlier']>, sources: SourceMap, report: Report): EarlierEdit {
  const { plan, lost, ...byHand } = describeDocument(document, { sources, version });
  if (lost.length > 0) {
    const text = `Timeline’daki ${lost.length} öğe yeni kurguya aktarılamadı. Önceki hâli sürümler arasında duruyor.`;
    report({ type: 'warning', text });
  }
  return { plan, requests, byHand };
}

async function filmOf(edit: Edit, directory: string, before: Captions | null): Promise<Film> {
  const { plan, compiled, compositions, effects } = edit;
  const into = path.join(directory, 'sounds');
  const sounds: NewSound[] = compositions.map(({ assetId, name, directory: from }) => ({ id: assetId, name: `Müzik: ${name}`, made: 'music', directory: from }));
  for (const effect of effects) {
    if (!isSoundEffect(effect)) continue;
    const { assetId, name } = soundEffectSource(effect);
    sounds.push({ id: assetId, name, made: 'effect', directory: await saveSoundEffect(into, effect) });
  }
  // Captions that somebody switched off are not in the plan, but may have been corrected by hand.
  const captions = compiled.document.captions ?? (before?.hidden ? before : null);
  return {
    ...{ plan, sounds, document: { ...compiled.document, captions }, items: compiled.items },
    result: resultOf(edit),
    music: Object.fromEntries(compositions.map(({ assetId, label }) => [assetId, label])),
  };
}

function resultOf({ plan, compiled: { shots, document }, summary, decisions, missing }: Edit): EditResult {
  const { fps, aspect } = document.settings;
  return {
    ...{ title: plan.title, summary, decisions, missing, aspect },
    seconds: shots.at(-1)!.end / fps,
    shots: shotsOf(shots, fps),
  };
}

const shotsOf = (shots: readonly PlacedShot[], fps: number): EditShot[] =>
  shots.map(({ shot, source, pieces, start, end }) => ({
    ...{ id: shot.id, why: shot.why, assetId: source?.assetId ?? null },
    ...{ from: pieces[0]!.from, to: pieces.at(-1)!.to },
    ...{ start: start / fps, seconds: (end - start) / fps },
  }));
