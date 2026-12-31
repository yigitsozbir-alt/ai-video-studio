import type { CaptionReport } from '../core/captions.ts';
import { isPlayingClip, type ProjectDocument } from '../core/document.ts';
import { missingLines } from '../director/caption-lines.ts';
import { labelAll, loadFootage, toRecord } from '../director/footage.ts';
import { analysisProgress, needsAnalysis, requestAnalysis, retryAnalysis } from './analysis.ts';
import { listStoredAssets, type StoredAsset } from './asset-store.ts';
import { config } from './config.ts';
import { HttpError } from './errors.ts';
import { paths } from './paths.ts';
import { getProject } from './projects.ts';

/**
 * Writes down what is said in a film, for captions that somebody adds by hand.
 * The computer listens to the footage anyway, so this needs no AI service.
 */
export async function writeCaptions(projectId: string, document: ProjectDocument, isRetry: boolean): Promise<CaptionReport> {
  await getProject(projectId);
  if (config.transcriber === null) {
    throw new HttpError(409, 'listening_off', 'Bu sunucuda konuşma tanıma kapalı. SPEECH_MODEL ayarıyla açılabilir.');
  }
  const heard = new Set(
    document.tracks
      .filter(({ muted }) => !muted)
      .flatMap(({ clips }) => clips)
      .filter(isPlayingClip)
      .filter(({ muted, volume }) => !muted && volume > 0)
      .map(({ assetId }) => assetId),
  );
  // Music that the AI composed has no words.
  const usable = ({ id, made, prepared }: StoredAsset) => heard.has(id) && !made && prepared?.media.hasAudio === true;
  if (isRetry) await retryAnalysis(projectId);
  const assets = (await listStoredAssets(projectId)).filter(usable);
  if (assets.length === 0) throw new HttpError(409, 'nothing_to_hear', 'Videoda sesi açık olan bir çekim yok.');

  if (assets.some(needsAnalysis)) {
    requestAnalysis(projectId);
    const { stage, fraction } = analysisProgress(projectId) ?? { stage: 'waiting', fraction: 0 };
    return { isReady: false, step: stage, fraction };
  }
  const problem = assets.find(({ heard: record }) => record?.problem)?.heard?.problem;
  if (problem && assets.every(({ heard: record }) => record?.problem)) {
    throw new HttpError(502, 'not_heard', 'Konuşmalar yazıya dökülemedi.', { detail: problem });
  }

  const labels = labelAll(assets);
  const footage = await Promise.all(
    assets.map((asset) => loadFootage(toRecord(asset, labels[asset.id]!, paths.asset(projectId, asset.id)))),
  );
  return missingLines(document, new Map(footage.map((source) => [source.label, source])));
}
