/**
 * What depends on the computer that does the work. Here that is a server. The
 * app for phones does everything in the browser, and has a module of its own in
 * the place of this one: src/phone/instead/core/host.ts.
 */
export const HOST = {
  /** Whether files can be fetched from Google Drive. */
  hasDrive: true,
  /** Whether somebody can connect their Google account. Google only gives keys for that to servers. */
  hasGoogleAccounts: true,
  /** Whether somebody's words can be understood, which captions need. */
  hearsWords: true,
  /** Files that one film can be made of. */
  mostFootage: Number.POSITIVE_INFINITY,
  /** Restarts after which a piece of work is given up, in case it is the reason for them. */
  attempts: 3,
  words: {
    privacy: 'Videolarınız sunucuda kalır. Claude’a yalnızca seçilen kareler, konuşma dökümü ve isteğiniz gönderilir.',
    whileEditing: 'Bu sayfayı kapatabilirsiniz, kurgu sunucuda devam eder',
    unexpected: 'Sunucuda beklenmeyen bir hata oluştu.',
    isFull: 'Sunucuda yer kalmadı. Eski dosyaları silip yeniden deneyin.',
    editInterrupted: 'Sunucu birkaç kez yeniden başladığı için yarıda kaldı.',
    editFailed: 'Kurgu beklenmeyen bir hata yüzünden tamamlanamadı. Yeniden deneyin; sorun sürerse sunucu günlüğüne bakın.',
    exportInterrupted: 'Sunucu yeniden başladığı için yarıda kaldı. Yeniden oluşturulursa kaldığı yerden devam eder.',
    exportFailed: 'Video oluşturulamadı. Yeniden deneyin; sorun sürerse sunucu günlüğüne bakın.',
    preparationInterrupted: 'Sunucu bu dosya hazırlanırken birkaç kez kapandı.',
    listeningOff: 'Bu sunucuda konuşma tanıma kapalı. SPEECH_MODEL ayarıyla açılabilir.',
    googleUnreachable: 'Google Drive’a ulaşılamadı. Sunucunun internet bağlantısını kontrol edin.',
  },
};
