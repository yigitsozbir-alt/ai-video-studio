import type { HOST as server } from '../../../core/host.ts';
import { isInClaude } from '../../capability.ts';

/** What is different when the phone does all the work itself. */
export const HOST: typeof server = {
  /** Pages in Claude’s app reach nobody else. */
  get hasDrive() {
    return !isInClaude();
  },
  hasGoogleAccounts: false,
  hearsWords: false,
  // Claude watches all of it. With more, that alone would use up what a site may spend in a month.
  mostFootage: 30,
  // Phones close pages in the background all the time, which says nothing about the work.
  attempts: 6,
  words: {
    privacy: 'Videolarınız bu cihazda kalır. Claude’a yalnızca seçilen kareler ve isteğiniz gönderilir.',
    whileEditing: 'Bitene kadar bu sayfa açık kalsın. Başka uygulamaya geçerseniz kurgu durur, dönünce kaldığı yerden sürer.',
    unexpected: 'Beklenmeyen bir hata oluştu. Sayfayı yenileyip yeniden deneyin.',
    isFull: 'Cihazda yer kalmadı. Eski projeleri silip yeniden deneyin.',
    editInterrupted: 'Sayfa birkaç kez kapandığı için yarıda kaldı.',
    editFailed: 'Kurgu beklenmeyen bir hata yüzünden tamamlanamadı. Yeniden deneyin.',
    exportInterrupted: 'Sayfa kapandığı için yarıda kaldı. Yeniden oluşturulursa kaldığı yerden devam eder.',
    exportFailed: 'Video oluşturulamadı. Yeniden deneyin.',
    preparationInterrupted: 'Bu dosya hazırlanırken sayfa birkaç kez kapandı.',
    listeningOff: 'Bu cihazda konuşma tanıma kullanılamıyor.',
    googleUnreachable: 'Google Drive’a ulaşılamadı. İnternet bağlantınızı kontrol edip yeniden deneyin.',
  },
};
