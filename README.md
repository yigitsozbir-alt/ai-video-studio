# AI Video Studio

Tarayıcıda çalışan, telefonda da kullanılabilen bir video editörü. Next.js, TypeScript, Remotion ve FFmpeg üzerine kurulu.

> **Durum:** 1. aşama (MVP) geliştiriliyor.

## Mimari

```mermaid
flowchart LR
  subgraph Tarayıcı
    UI[Editör arayüzü] --> Core[Düzenleme çekirdeği]
    Core --> Doc[(Proje belgesi)]
    Doc --> Player[Remotion Player<br/>önizleme]
  end
  subgraph Sunucu[Next.js sunucusu]
    API[API uçları] --> Store[(Disk: projeler, medya)]
    API --> Ingest[FFmpeg<br/>medya hazırlama]
    API --> Queue[Dışa aktarma kuyruğu]
  end
  subgraph Worker[Ayrı süreç]
    Render[Remotion render<br/>Chromium + FFmpeg] --> MP4[MP4]
  end
  UI <--> API
  Ingest --> Store
  Queue --> Render
  Store --> Render
```

### Temel kararlar

| Karar | Neden |
| --- | --- |
| **Önizleme ve dışa aktarma aynı Remotion kompozisyonunu kullanır.** | Ekranda görülen kare ile çıkan MP4'teki kare aynı koddan gelir. İkinci bir çizim motoru olsaydı her özellik iki kez yazılır, ikisi zamanla ayrışırdı. |
| **Dosyalar yüklenince FFmpeg ile hazırlanır.** | Telefonlar HEVC, HDR, değişken kare hızlı ve döndürülmüş videolar üretir; tarayıcıların çoğu bunları akıcı oynatamaz. Her dosyadan hafif bir önizleme kopyası, tek tip ses, küçük resimler ve dalga formu üretilir. Dışa aktarma özgün dosyayı kullanır. |
| **Dışa aktarma sunucuda, ayrı bir süreçte yapılır.** | Telefonun pilini ve belleğini tüketmez; render çökerse uygulama ayakta kalır; iptal etmek süreci kapatmaktır. |
| **Zaman birimi tam karedir.** | Saniye cinsinden ondalık sayılar kesim noktalarında kayma ve boş kare üretir. |
| **Düzenleme işlemleri saf fonksiyonlardır** (`src/core`). | Arayüzden ve sunucudan bağımsızdır, rastgele işlem dizileriyle test edilebilir, geri al/yinele doğal olarak çıkar. |
| **Yükleme parçalıdır.** | Mobil bağlantı koptuğunda yükleme kaldığı yerden sürer; ters vekil sunucuların gövde sınırına takılmaz. |

### Değerlendirilen seçenekler

- **Yalnız FFmpeg ile dışa aktarma:** Basit kesimlerde birkaç kat hızlıdır, ancak yazı, geçiş ve efektlerin hem CSS'te hem FFmpeg filtrelerinde ayrı ayrı yazılmasını gerektirir. Yalnız kesim içeren projeler için ileride hızlı yol olarak eklenebilir.
- **Tarayıcıda dışa aktarma (`@remotion/web-renderer`):** Sunucu gerektirmez, ama WebCodecs desteği ister (Chrome 94+, Firefox 130+, Safari 26+) ve telefonda yavaştır. Aynı kompozisyonu kullandığı için sonradan ikinci motor olarak eklenebilir.
- **Remotion Lambda:** Çok kullanıcılı ölçek için uygundur; tek kullanıcılı kurulum için AWS hesabı şartı fazladır.

## Geliştirme planı

1. **MVP:** yükleme, önizleme, zaman çizelgesi, kesme, ses, dışa aktarma, mobil kullanım.
2. **Kurgu araçları:** yazı ve başlıklar, geçişler, hız, filtreler, önizleme üzerinde sürükleyerek konumlandırma, çoklu seçim.
3. **Yapay zekâ:** otomatik altyazı, sessizlik ayıklama, metinden ses, metne göre kurgu.
4. **Çok kullanıcılı kullanım:** giriş, bulut depolama, ayrı render makineleri.
