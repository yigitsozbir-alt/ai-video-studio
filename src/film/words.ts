import type { EditJob, EditMoment, EditStage, EditStep } from '@/core/edit';

export const STAGE_NAMES: Record<EditStage, string> = {
  preparing: 'Hazırlık',
  analysing: 'Ölçüm',
  watching: 'İzleme',
  directing: 'Kurgu',
  rendering: 'Video',
};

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
