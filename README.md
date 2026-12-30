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

## Google Drive

Videolar Drive'dan iki yolla alınır. Her yol kendi ortam değişkeniyle açılır; tanımlanmayan yol arayüzde kapalı görünür ve nedenini söyler.

| Yol | Ne okur | Gereken ayar |
| --- | --- | --- |
| Paylaşım bağlantısı | “Bağlantıya sahip olan herkes” ile paylaşılmış dosya ve klasörler | `GOOGLE_API_KEY` |
| Google hesabı (OAuth 2.0) | Hesabın görebildiği her şey: Drive'ım, paylaşılanlar, ortak Drive'lar | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |

**API anahtarı**

1. [Google Cloud Console](https://console.cloud.google.com/)'da bir proje açın ve “APIs & Services > Library” altında **Google Drive API**'yi etkinleştirin.
2. “APIs & Services > Credentials” altında “Create credentials > API key” ile anahtar oluşturun.
3. Anahtarın “API restrictions” bölümünde “Restrict key” seçip yalnız Google Drive API'yi işaretleyin.
4. Anahtarı `.env` dosyasına `GOOGLE_API_KEY` olarak yazın.

**Google hesabı bağlama**

1. Aynı projede “Google Auth Platform” sayfasını açıp uygulama adını girin. “Data Access” altında `https://www.googleapis.com/auth/drive.readonly` kapsamını ekleyin.
2. “Clients > Create client” ile “Web application” türünde bir istemci oluşturun. “Authorized redirect URIs” listesine `<uygulamanın adresi>/api/google/callback` ekleyin, örneğin `http://localhost:3000/api/google/callback`. Google burada yalnız `https` adreslerini ve `localhost`'u kabul eder.
3. Verilen kimliği ve gizli anahtarı `.env` dosyasına yazın.
4. Yayın durumu “Testing” iken yalnız “Audience” altında eklediğiniz test kullanıcıları (en çok 100) hesap bağlayabilir ve [bağlantı 7 günde bir yenilenmelidir](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview). `drive.readonly` kısıtlı bir kapsam olduğu için herkese açmak Google doğrulaması ister.

**Güvenlik**

- Yalnızca okuma izni istenir. Drive ile konuşan tek modül (`src/server/google/api.ts`) yalnız `GET` gönderebilir, bu izinle değişiklik ve silme isteklerini Google da reddeder. Render edilen video Drive'a yazılmaz, ayrı bir dosya olarak indirilir.
- OAuth, PKCE ve tek kullanımlık `state` değeriyle yapılır. Anahtarlar AES-256-GCM ile şifrelenip sunucuda saklanır, tarayıcıya gönderilmez. “Bağlantıyı kes” hem kaydı siler hem izni Google'da geri çeker.
- Dosyalar 64 MB'lık parçalarla doğrudan diske akar, belleğe yüklenmez. Bağlantı kopar veya sunucu yeniden başlarsa aktarım kaldığı bayttan sürer, bitince Google'ın verdiği SHA-256 özetiyle karşılaştırılır.

## Geliştirme planı

1. **MVP:** yükleme, önizleme, zaman çizelgesi, kesme, ses, dışa aktarma, mobil kullanım.
2. **Kurgu araçları:** yazı ve başlıklar, geçişler, hız, filtreler, önizleme üzerinde sürükleyerek konumlandırma, çoklu seçim.
3. **Yapay zekâ:** otomatik altyazı, sessizlik ayıklama, metinden ses, metne göre kurgu.
4. **Çok kullanıcılı kullanım:** giriş, bulut depolama, ayrı render makineleri.
