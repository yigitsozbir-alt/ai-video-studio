import type { DraftShot, EditJob, EditMoment, EditStage, EditStep } from '@/core/edit';
import type { ExportJob } from '@/core/export';
import { formatBytes } from '@/core/size';
import { formatDuration } from '@/core/time';

export const STAGE_NAMES: Record<EditStage, string> = {
  preparing: 'Hazırlık',
  analysing: 'Ölçüm',
  watching: 'İzleme',
  directing: 'Kurgu',
  rendering: 'Video',
};

type Shots = readonly Pick<DraftShot, 'assetId'>[];

/** How many scenes there are to see. A title on an empty screen is none. */
export const countScenes = (shots: Shots): number => shots.filter(({ assetId }) => assetId !== null).length;

const inWords = (facts: unknown[]) => facts.filter(Boolean).join(', ');
const scenesText = (shots: Shots) => countScenes(shots) > 0 && `${countScenes(shots)} sahne`;

/** Length and shape of a film in a few words. */
export const filmFacts = (seconds: number, shots: Shots, video: ExportJob | null): string =>
  inWords([formatDuration(seconds), scenesText(shots), video && `${video.width}×${video.height}`, video?.size && formatBytes(video.size)]);

export const draftText = (number: number, { shots, seconds }: { shots: Shots; seconds: number }): string =>
  inWords([`${number}. taslak`, scenesText(shots), formatDuration(seconds)]);

/** What is being done right now. */
export function momentText({ status, moment }: Pick<EditJob, 'status' | 'moment'>): string {
  if (status === 'queued' || !moment || moment.step === 'waiting') return 'Sırada bekliyor';
  return stepText(moment);
}

/** What the computer is doing while it gets to know the footage. */
export function analysisText(step: EditStep | null): string {
  if (step === 'fetching') return 'Konuşma tanıma modeli indiriliyor';
  if (step === 'listening') return 'Sesler dinleniyor';
  if (step === 'transcribing') return 'Konuşmalar yazıya dökülüyor';
  return 'Görüntü ve ses ölçülüyor';
}

function stepText({ stage, step, shots }: EditMoment): string {
  switch (stage) {
    case 'preparing':
      return step === 'orienting' ? 'Çekimlerin yönü denetleniyor' : 'Çekimler hazırlanıyor';
    case 'analysing':
      return analysisText(step);
    case 'watching':
      return step === 'opening' ? 'Çekimler açılıyor' : 'Claude çekimleri izliyor';
    case 'directing':
      if (step === 'writing') return shots ? `Kurgu yazılıyor, ${shots} sahne` : 'Kurgu yazılıyor';
      return step === 'reviewing' ? 'Kurgu baştan sona izleniyor' : 'Claude kurguyu düşünüyor';
    case 'rendering':
      if (step === 'finishing') return 'Video dosyası tamamlanıyor';
      return step === 'rendering' ? 'Video oluşturuluyor' : 'Video hazırlanıyor';
  }
}
