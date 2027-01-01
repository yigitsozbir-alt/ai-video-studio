# AI Video Studio

Ham çekimlerinizi verip nasıl bir video istediğinizi yazarsınız, kurguyu yapay zekâ yapar. Claude çekimleri izler, en iyi anları seçer, kurguyu planlar, müziği besteler, çıkan videoyu izleyip düzeltir. Sonuç MP4 olarak iner. Timeline yalnızca incelemek ve elle düzeltmek isteyenler içindir, kullanmak gerekmez.

Next.js, TypeScript, Remotion ve FFmpeg üzerine kurulu. Kendi bilgisayarınızda veya sunucunuzda çalışır, telefondan da kullanılır. Bilgisayarınız yoksa filmi [Claude sohbetinden](#telefondan-bilgisayarsız) yaptırabilir ya da [telefona kurulan uygulamayı](#telefona-kurulan-uygulama) kullanabilirsiniz.

> **Durum:** Bütün akış çalışıyor: yükleme ve Google Drive, analiz, kurgu, müzik, altyazı, render, sözle düzeltme, timeline. Testler Claude’un ve Google’ın yerine geçen yerel sunucularla yapılır. Neyin gerçek hizmetlerle denenmediği [Testler](#testler) bölümünde yazılı.

- [Neler yapar](#neler-yapar)
- [Telefondan, bilgisayarsız](#telefondan-bilgisayarsız)
- [Telefona kurulan uygulama](#telefona-kurulan-uygulama)
- [Kurulum](#kurulum)
- [Mimari](#mimari)
- [Claude](#claude)
- [Google Drive](#google-drive)
- [Testler](#testler)
- [Geliştirme planı](#geliştirme-planı)
- [Sınırlar](#sınırlar)
- [Sorun giderme](#sorun-giderme)
- [Lisans](#lisans)

## Neler yapar

**Çekimleri alır.** Bilgisayardan, telefondan veya Google Drive’dan, bir seferde istediğiniz kadar dosya. HEVC, HDR, değişken kare hızı, HEIC fotoğraf ve 4 GB’a kadar dosyalar sorun değildir. Yükleme parça parçadır, bağlantı kopunca kaldığı yerden sürer. Yan kaydedilmiş videoları fark edip düzeltir.

**İzler ve dinler.** Kesimleri, kamera hareketini, netliği, ışığı ölçer. Konuşmayı kelime kelime yazıya döker, kahkahayı, alkışı, müziği ayırt eder. Claude her çekimden seçilen kareleri izleyip ne olduğunu, hangi anın değerli olduğunu, neyin sorunlu olduğunu not eder.

**Kurgular.** Hangi sahnenin, nereden nereye, hangi sırayla gireceğine ve bunların nedenine Claude karar verir: kadraj ve takip, kamera hareketi, hız, geçiş, renk, yazı, altyazı, bölünmüş ekran, ses efekti, seslerin birbirine göre düzeyi. Müziği filme göre besteler, uygulama da çalıp kaydeder.

**Kendi işini denetler.** Claude her sürümün gerçek karelerini ve ölçülmüş bir raporunu görür, gerekirse düzeltir. Teslimden önce videoyu, çekimleri hiç görmemiş ikinci bir göz izler ve takıldığı yerleri söyler.

**Sözle değiştirir.** “Müzik daha sakin olsun, açılıştaki yazıyı kaldır” demek yeter. Eski sürümler durur, istediğinize dönersiniz. Elle yaptığınız değişiklikler sonraki isteklerde korunur.

**Timeline’ı vardır.** Kesme, sıralama, katmanlar, ses, hız, geçiş, renk, yazı ve altyazı düzeltme; fareyle, klavyeyle ve parmakla. Aynı yerden 720p, 1080p ve 4K dışa aktarılır.

## Telefondan, bilgisayarsız

Kurulum ve API anahtarı gerekmez. Filmi bir sohbetteki Claude yapar: çekimleri izler, kurguyu kurar, müziği besteler. Bu depodaki uygulama da onun bulut makinesinde arka planda çalışır, ölçer ve render eder.

1. Claude uygulamasında **Code** bölümünü açın, tarayıcıda [claude.ai/code](https://claude.ai/code).
2. Bu depoyu seçip yeni bir oturum başlatın.
3. Videoları ve fotoğrafları ekleyin veya bir Google Drive bağlantısı yapıştırın, çok dosya varsa Drive daha rahattır. Nasıl bir film istediğinizi yazın, örneğin “Tatilden bir dakikalık, neşeli, dikey bir video”.
4. Film bitince sohbete MP4 olarak gelir. Dosyayı açın, paylaş menüsünden **Videoyu Kaydet** deyin.
5. Değişikliği aynı sohbete yazın: “Müzik daha sakin olsun, sondaki yazıyı kaldır.”

- Oturumun makinesi geçicidir, bir süre kullanılmazsa içindekilerle birlikte silinir. Bitmiş filmi hemen kaydedin, değişiklikleri de aynı gün isteyin. Silindikten sonra film ancak çekimler yeniden gönderilince değişir.
- Drive’daki klasör “Bağlantıya sahip olan herkes” ile paylaşılmış olmalıdır, Görüntüleyici yetkisi yeter. Claude hesabınızda Google Drive bağlayıcısı açık olmalı, oturumun ortamı da `drive.usercontent.google.com` adresine izin vermelidir.
- Claude’un bulut oturumlarını içeren bir planı gerekir. Kullanım o planın kotasından düşer, çok çekim çok kota harcar.

Claude’a ne yapacağını [`.claude/skills/film`](.claude/skills/film/SKILL.md) anlatır. Uygulamanın Claude’a soracağı her şey `scripts/film.ts` ile bir soruya dönüşür, yanıtlar diskte durur: oturum yarıda kesilse de film kaldığı yerden sürer.

## Telefona kurulan uygulama

Aynı uygulamanın sunucusuz hâli: bir web sayfası. Ana ekrana eklenir, gerçek bir uygulama gibi açılır. Hazırlık, ölçüm, müzik ve MP4 telefonun içinde yapılır, videolar telefondan çıkmaz. Kurguyu yine Claude yapar, ona yalnızca seçilen küçük kareler ve isteğiniz gider. iPhone ve iPad’de iOS 26, Android’de ve bilgisayarda güncel bir Chrome gerekir.

Sayfayı Netlify yayınlar, Claude’a da orada çalışan üç küçük işlev sorar (`netlify/functions`, `src/site`). Yanıtı telefon değil site bekler: telefon kilitlense ya da sayfa kapansa da soru ikinci kez sorulmaz ve ödenmez.

1. Netlify’da bu depoyla bir proje açın. Ayarları [`netlify.toml`](netlify.toml) içinden okur.
2. Projeye `APP_CODE` adında gizli bir ayar ekleyin. Siteye yalnızca bu kodu bilenler girer, çünkü her film para tutar.
3. Siteyi yayınlayın. Netlify yeni projeleri yalnızca size açık başlatabilir, telefondan girmek için projeyi herkese açık yapın. Kodu bilmeyen yine giremez.
4. Telefonda `https://<site>.netlify.app/#kod=<kod>` adresini açın, **Paylaş → Ana Ekrana Ekle** deyin. Uygulamayı bundan sonra ana ekrandan açın, sekmede yapılan filmler orada görünmez.

| Ayar | Anlamı |
| --- | --- |
| `APP_CODE` | Erişim kodu. Zorunludur. |
| `ANTHROPIC_API_KEY` | Kendi Claude anahtarınız. Yazılmazsa Claude’a Netlify’ın [AI Gateway](https://docs.netlify.com/build/ai-gateway/overview/) hizmetiyle sorulur ve hesabınızın kredilerinden düşer. |
| `AI_MODEL` | Uygulamadaki “En iyi” seçeneği. Varsayılan `claude-opus-5-6`. `claude-sonnet-5-6` yaklaşık yarı fiyatınadır. |
| `AI_THRIFTY_MODEL` | “Ekonomik” seçeneği. Varsayılan `claude-haiku-5-5`. |
| `AI_EFFORT` | Claude’un ne kadar düşüneceği: `low`, `medium`, `high`, `xhigh`, `max`. |
| `AI_MONTHLY_DOLLARS` | 31 günde harcanacak en çok dolar. Netlify’ın kredileriyle 1,2’dir ve Drive’dan gelen dosyalar da bundan düşer. Kendi anahtarınızla Claude’a sınır yoktur. |
| `GOOGLE_API_KEY` | İsteğe bağlı. Yazılırsa paylaşılan dosya ve klasörler Google’ın API’siyle okunur, yazılmazsa herkese açık sayfalarından. |

- Netlify’ın kredileri bitince hesaptaki bütün siteler dönem sonuna kadar durur. Sınır bunun için var. Ne harcandığı uygulamanın ana sayfasında yazar.
- Bütçe bir filmin ortasında dolarsa uygulama o ana kadarki kurguyu teslim eder, ilk kurgu çıkmadıysa film yer açılınca kaldığı yerden sürer.
- Sorular ve seçilen kareler sitede en çok bir gün durur, her gece silinir. Claude kareleri siteden alır. Adresleri tahmin edilemez, ama bilen herkes açabilir.
- Google Drive’dan “Bağlantıya sahip olan herkes” ile paylaşılmış bir dosyanın ya da klasörün bağlantısını yapıştırmak yeter. Google bunları başka bir sitenin sayfasına vermediği için dosyalar sitenin üzerinden parça parça telefona geçer, sitede saklanmaz. Her GB yaklaşık 21 krediye (0,12 $) mal olur, telefondaki videolar ise kredi harcamaz. Google hesabı bağlama bu sürümde yok.
- Yapay zekâ telefonda seçilir. “En iyi” daha özenli kurgular, ama 30 çekimlik bir film onunla yaklaşık 1,5 dolar tutar, yani ücretsiz bir hesabın aylık kredisinden fazla. “Ekonomik” aynı iş için yaklaşık 0,05 dolar harcar. “En iyi” ile izleme ölçüldü, geri kalanı istek boyutlarından hesaplandı.
- Dosya sayısında sınır yoktur. Kalan bütçe bir filme yetmeyecekse uygulama bunu film başlamadan söyler.
- Konuşma tanıma bu sürümde yok, yani altyazı da yok.
- Filmi Remotion çizer ve her filmde yalnızca bir sayaca haber verir (`remotion.pro`), içeriğini göndermez.
- Sayfayı kendiniz derlemek için `npm run build:web`, denemek için `npm run dev:web`.

## Kurulum

Gerekenler: Node.js 22.18 veya yenisi, 8 GB bellek (konuşma tanıma tek başına 2 GB kullanır), 10 GB boş yer. FFmpeg ve Chrome ayrıca kurulmaz, paketlerle gelir. Linux, macOS ve Windows’ta çalışır, testleri de üçünde çalıştırılır.

```bash
git clone https://github.com/yigitsozbir-alt/ai-video-studio.git
cd ai-video-studio
npm ci
cp .env.example .env
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm run models   # isteğe bağlı: konuşma modellerini şimdiden indirir
npm run build
npm start
```

Uygulama <http://localhost:3000> adresinde açılır. Aynı ağdaki telefondan `http://<bilgisayarın adresi>:3000` ile girilir. Bir alan adıyla açılacaksa bu adresi `APP_URL` ayarına yazın, uygulama tanımadığı adlara yanıt vermez.

- Konuşma modelleri yaklaşık 900 MB iner, diskte 1,4 GB tutar. `npm run models` çalıştırılmazsa ilk projede kendiliğinden inerler.
- Ayarların hepsi açıklamalarıyla [`.env.example`](.env.example) dosyasındadır. Yalnızca Claude girişi zorunludur, Google Drive için aşağıdaki bölüme bakın.
- Projeler, çekimler ve videolar `data/` klasöründe durur. Yedeklemek için bu klasörü kopyalamak yeter.
- Geliştirirken `npm run dev`.

> **Giriş ekranı yoktur.** Adrese ulaşan herkes projeleri görür ve sizin Claude hesabınızla video hazırlatabilir. İnternete açacaksanız önüne kimlik soran bir ters vekil sunucu koyun.

## Mimari

```mermaid
flowchart LR
  subgraph Tarayıcı
    Home[Çekimler ve istek]
    Film[Video, sürümler,<br/>değişiklik isteği]
    Editor[Timeline<br/>isteğe bağlı]
  end
  subgraph Sunucu[Next.js sunucusu]
    API[API]
    Queue[İş kuyrukları]
    Disk[(data/<br/>projeler ve medya)]
  end
  subgraph Süreçler[Ayrı süreçler]
    Ingest[FFmpeg<br/>hazırlık]
    Analysis[Analiz<br/>görüntü, ses, konuşma]
    Director[Yönetmen]
    Render[Render<br/>Remotion ve FFmpeg]
  end
  Home & Film & Editor <--> API
  API --> Queue
  API <--> Disk
  Drive[(Google Drive)] --> API
  Queue --> Ingest --> Analysis --> Director --> Render
  Director <--> Claude[Claude API]
  Ingest & Analysis & Director & Render <--> Disk
```

### Bir videonun yolu

1. **Hazırlık** (`src/server/ingest.ts`). FFmpeg her dosyadan hafif bir önizleme kopyası, tek tip ses, küçük resimler ve dalga formu çıkarır. Özgün dosyaya dokunulmaz, son render onu kullanır.
2. **Ölçüm** (`src/analysis`). Kesim yerleri, kamera ve özne hareketi, netlik, pozlama; ses düzeyi, seslerin türü; müzik dosyalarında vuruşlar. Konuşmayı Whisper yazar, ikinci bir model harf harf dinleyip her kelimenin yerini bulur, iki modelin uyuşmadığı satırlar atılır. Hepsi bu makinede çalışır.
3. **İzleme** (`src/director/observe.ts`). Claude, hareketli yerlerden sık, durağan yerlerden seyrek seçilmiş karelere bakar ve her an için not tutar: ne oluyor, çekim ölçeği, kalite, ilgi, sorunlar. Notlar çekimle birlikte saklanır, sonraki isteklerde yeniden izlenmez.
4. **Kurgu** (`src/director/direct.ts`). Claude ile araçlı bir konuşma. Claude çekimlere yakından bakar, söylenenleri okur, müzik besteler ve kurgu planını yazar.
5. **Derleme** (`src/director/compile.ts`). Plan, timeline’a çevrilir. Olmayan bir saniye, çakışan yazı, kelimenin ortasına gelen kesim gibi her sorun Claude’a açıklamasıyla geri gider, o da düzeltir.
6. **Denetim** (`storyboard.ts`, `report.ts`, `review.ts`). Claude filmin gerçek karelerini ve ölçülerini görür: hangi an ne kadar yüksek, altyazı ne kadar kalıyor, kesimler vuruşa denk geliyor mu. En sonda, yalnızca isteği bilen ayrı bir izleyici görüşünü söyler.
7. **Render** (`src/worker/render-worker.ts`). Remotion filmi parçalar hâlinde, birkaç tarayıcıda aynı anda çizer. FFmpeg sesi karıştırıp yüksekliğini ayarlar, parçaları birleştirir ve MP4’ü yazar.

Her adım diske yazılır. Sunucu yeniden başlarsa iş kaldığı yerden kendiliğinden sürer.

### Kararı kim verir

| Claude | Uygulama |
| --- | --- |
| Hangi anlar, hangi sırayla, nereden nereye, neden | Kesimi kelimenin bittiği veya vuruşun geldiği kareye oturtur |
| Müziğin notaları, çalgıları, bölümleri | Besteyi çalıp kaydeder. Vuruşların yeri kesin bilindiği için kurgu müziğe oturur |
| Kadraj, kamera hareketi, kimin takip edileceği | Takip edilecek öznenin yerini karelerde Claude’a sorar, hareketi yumuşatır |
| Yazılar, altyazı düzeltmeleri, geçişler, efektler, renk | Önizlemede ve MP4’te aynı kodla çizer |
| Seslerin birbirine göre yüksekliği | Gerçek düzeyleri ölçer, biri konuşurken müziği kısar, toplamı −14 LUFS’a getirir |

Hazır kurgu kalıpları yoktur. Claude’a ulaşılamıyorsa uygulama bunu söyler, yerine kurala bağlı sahte bir kurgu koymaz.

### Temel kararlar

| Karar | Neden |
| --- | --- |
| **Önizleme ve MP4 aynı Remotion kompozisyonundan çıkar** (`src/remotion`). | Ekranda görülen kare ile dosyadaki kare aynı koddan gelir. İki ayrı çizim motoru zamanla birbirinden ayrışırdı. |
| **Claude timeline’ı değil planı yazar.** | Plan “V3’ün 12,4. saniyesinden bu cümle bitene kadar” der, kare hesabını kod yapar. Hatalar yakalanıp geri gönderilebilir, sonraki istekler planın yalnızca ilgili yerini değiştirir. |
| **Yönetmen kendi döngümüzde, Messages API üzerinde çalışır.** | Çekimler bu sunucudan çıkmaz, Claude’a yalnızca seçilen küçük kareler ve metin gider. Araçlar da burada, dosyaların yanında çalışır. |
| **Konuşma tanıma yerel modellerle yapılır.** | Ses dışarı gönderilmez, dakika başına ücret yoktur, kelimelerin yeri kesmeye yetecek kadar kesindir. |
| **Müzik bestelenir, kütüphaneden seçilmez.** | Telif sorunu çıkmaz, uzunluğu ve doruğu filme göredir, vuruşları bilinir. Kendi müziğinizi yüklerseniz o kullanılır. |
| **Film parçalar hâlinde çizilir** (`src/worker/parts.ts`). | Bir tarayıcı bir çekirdekten fazlasını kullanamaz, birkaçı yan yana kullanır. Değişiklikten sonra yalnızca değişen sahneler çizilir, yarıda kalan render kaldığı yerden sürer. |
| **Ağır işler ayrı süreçlerde yapılır.** | Render çökerse uygulama ayakta kalır, iptal etmek süreci kapatmaktır, telefonun pilini tüketmez. |
| **Zaman birimi tam karedir, düzenleme işlemleri saf fonksiyonlardır** (`src/core`). | Kesimlerde kayma ve boş kare olmaz. Aynı işlemler arayüzde, sunucuda ve rastgele işlem dizileriyle yapılan testlerde çalışır. |
| **Veriler diskte, proje başına bir klasörde durur.** | Tek kullanıcılı kurulum için veritabanı gerekmez. İki pencere aynı projeyi değiştirirse sürüm numarası bunu fark eder, kimsenin işi kaybolmaz. |

### Değerlendirilen seçenekler

- **Yalnızca FFmpeg ile render:** Basit kesimlerde birkaç kat hızlıdır, ama yazı, geçiş ve efektlerin hem CSS’te hem FFmpeg filtrelerinde ayrı ayrı yazılmasını gerektirir.
- **Tarayıcıda render (`@remotion/web-renderer`):** Sunucuyu boşaltır, ama yeni bir tarayıcı ister ve telefonda yavaştır. Aynı kompozisyonu kullandığı için sonradan eklenebilir.
- **Remotion Lambda:** Çok kullanıcılı ölçek için uygundur, tek kullanıcılı kurulum için AWS hesabı şartı fazladır.
- **Claude Managed Agents:** Döngüyü Anthropic çalıştırır, ama çekimlerin de oraya taşınmasını gerektirir.

### Klasörler

| Klasör | İçinde |
| --- | --- |
| `src/core` | Proje belgesi ve düzenleme işlemleri. Tarayıcıda ve sunucuda çalışır, hiçbir şeye bağlı değildir |
| `src/analysis` | Görüntü, ses ve konuşma ölçümleri |
| `src/director` | Claude ile kurgu: istemler, plan, derleme, denetim |
| `src/music` | Beste biçimi, çalgılar, davullar, miks, ses efektleri |
| `src/remotion` | Önizleme ve MP4’ün ortak kompozisyonu |
| `src/worker` | Ayrı süreçlerde çalışan analiz, kurgu ve render |
| `src/server` | Depolama, yükleme, kuyruklar, Google Drive |
| `src/chat` | Bir sohbetteki Claude ile film yapmak: sorular, yanıtlar, paylaşılan dosyaları indirme |
| `src/app` | Sayfalar ve API uçları |
| `src/home`, `src/film`, `src/drive`, `src/footage`, `src/editor` | Arayüz |

## Claude

Giriş için [Claude Console](https://platform.claude.com/) hesabı gerekir. Kendi bilgisayarınızda `ant auth login` yeter. Sunucuda bir API anahtarı oluşturup `.env` dosyasına `ANTHROPIC_API_KEY` olarak yazın. Uygulama girişin geçerli olup olmadığını başlangıç sayfasında söyler.

**Ne gönderilir.** İsteğiniz, çekimlerden seçilen küçük kareler, fotoğrafların küçültülmüş hâli, ölçümler, konuşmanın metni ve hazırlanan videodan kareler. Video dosyaları ve ses gönderilmez. Bunun bir sonucu olarak Claude sesi duymaz, ölçülerinden ve yazıya dökülmüş hâlinden bilir.

**Model.** Varsayılan model `claude-opus-5-6`’dır. Bu model, hesabınızda verilerin 30 gün saklanmasına izin verilmesini ister. `AI_MODEL=claude-sonnet-5-6` daha ucuzdur. `AI_EFFORT` ne kadar ayrıntılı düşüneceğini belirler. Güvenlik denetimi bir yanıtı yanlışlıkla durdurursa aynı isteği Anthropic’in başka bir modeli yanıtlar (`fallbacks: 'default'`), böylece bütün iş yarıda kalmaz.

**Maliyet.** Çekimlerin uzunluğuna ve kaç tur düzeltme yapıldığına bağlıdır. İki denemenin istek boyutlarından hesaplanıp düşünme payı tahminle eklenince çıkan kabaca tutar: birkaç dakikalık malzemeden kısa bir video 2–5 dolar, 48 çekimden 6 dakikalık bir film ve bir büyük değişiklik 10–20 dolar. Her sürümün gerçek tutarı “Nasıl yapıldı” başlığının altında yazar. Düşürmek için `AI_PICTURES` ile izlenen kare sayısını, `AI_EFFORT` ile düşünme payını azaltın.

## Google Drive

Videolar Drive’dan iki yolla alınır. Her yol kendi ayarıyla açılır. Ayarı olmayan yol arayüzde kapalı görünür ve nedenini söyler.

| Yol | Ne okur | Gereken ayar |
| --- | --- | --- |
| Paylaşım bağlantısı | “Bağlantıya sahip olan herkes” ile paylaşılmış dosya ve klasörler | `GOOGLE_API_KEY` |
| Google hesabı (OAuth 2.0) | Hesabın görebildiği her şey: Drive’ım, paylaşılanlar, ortak Drive’lar | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |

Bağlantı, isteğin içine de yapıştırılabilir. Dosyalar aktarılınca kurgu kendiliğinden başlar.

**API anahtarı**

1. [Google Cloud Console](https://console.cloud.google.com/)’da bir proje açın ve “APIs & Services > Library” altında **Google Drive API**’yi etkinleştirin.
2. “APIs & Services > Credentials” altında “Create credentials > API key” ile anahtar oluşturun.
3. Anahtarın “API restrictions” bölümünde “Restrict key” seçip yalnız Google Drive API’yi işaretleyin.
4. Anahtarı `.env` dosyasına `GOOGLE_API_KEY` olarak yazın.

**Google hesabı bağlama**

1. Aynı projede “Google Auth Platform” sayfasını açıp uygulama adını girin. “Data Access” altında `https://www.googleapis.com/auth/drive.readonly` kapsamını ekleyin.
2. “Clients > Create client” ile “Web application” türünde bir istemci oluşturun. “Authorized redirect URIs” listesine `<uygulamanın adresi>/api/google/callback` ekleyin, örneğin `http://localhost:3000/api/google/callback`. Google burada yalnız `https` adreslerini ve `localhost`’u kabul eder.
3. Verilen kimliği ve gizli anahtarı `.env` dosyasına yazın.
4. Yayın durumu “Testing” iken yalnız “Audience” altında eklediğiniz test kullanıcıları (en çok 100) hesap bağlayabilir ve [bağlantı 7 günde bir yenilenmelidir](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview). `drive.readonly` kısıtlı bir kapsam olduğu için herkese açmak Google doğrulaması ister.

**Güvenlik**

- Yalnızca okuma izni istenir. Hesabın anahtarını kullanan tek modül (`src/server/google/api.ts`) yalnız `GET` gönderebilir, bu izinle değişiklik ve silme isteklerini Google da reddeder. Telefona kurulan uygulama paylaşılan dosyaları hesapsız okur (`src/site/shared-drive.ts`). Render edilen video Drive’a yazılmaz, ayrı bir dosya olarak indirilir.
- OAuth, PKCE ve tek kullanımlık `state` değeriyle yapılır. Google’ın verdiği anahtarlar AES-256-GCM ile şifrelenip sunucuda saklanır, tarayıcıya gönderilmez. Şifreyi `TOKEN_SECRET` ayarı veya istemcinin gizli anahtarı açar, `data/` klasörünün bir kopyası tek başına yetmez. Linux ve macOS’ta bu dosyaları yalnız uygulamayı çalıştıran kullanıcı okuyabilir. Windows’ta bunu klasörün izinleri belirler, bu yüzden uygulamayı kendi kullanıcı klasörünüze kurun. “Bağlantıyı kes” hem kaydı siler hem izni Google’da geri çeker.
- Dosyalar 64 MB’lık parçalarla doğrudan diske akar, belleğe yüklenmez. Bağlantı kopar veya sunucu yeniden başlarsa aktarım kaldığı bayttan sürer, bitince Google’ın verdiği özetle karşılaştırılır.

## Testler

```bash
npm run check              # lint, tipler, birim ve entegrasyon testleri
npm run build
npm run test:e2e           # gerçek tarayıcıda, derlenmiş uygulamayla
```

- **Birim testleri** çekirdeği, derleyiciyi ve müziği sınar. Düzenleme işlemleri rastgele dizilerle denenir: hiçbir işlem çakışma, boşluk veya kaynağın dışına taşan klip bırakmamalıdır.
- **Entegrasyon testleri** gerçek FFmpeg ve gerçek render ile çalışır. Test videolarının her karesinde bir barkod vardır, bu sayede çıkan MP4’teki her karenin hangi videonun kaçıncı karesi olduğu okunur. Sohbetten film yapmak da baştan sona, yalnızca komutuyla ve süreci ortasında öldürülerek sınanır.
- **Tarayıcı testleri** masaüstü ve telefon boyutunda bütün akışı yürütür: yükleme, kurgu, indirme, sözle düzeltme, Drive, timeline, kopan bağlantı, iki pencere, elektrik kesintisi. Timeline’daki parmak hareketleri dışında hepsi Safari’nin motoru WebKit ile de çalışır: `npx playwright install --with-deps webkit`, sonra `E2E_WEBKIT=1 npm run test:e2e`.

GitHub Actions hepsini her gönderimde çalıştırır: birim ve entegrasyon testlerini Linux, macOS ve Windows’ta, konuşma tanımayı gerçek modellerle yine üçünde, tarayıcı testlerini Chromium ve WebKit ile.

Claude’un ve Google’ın yerine, onların protokolünü konuşan yerel sunucular geçer. Bunlar akışı ve hataları sınar, kurgunun niteliğini değil.

**Gerçek hizmetlerle henüz denenmeyenler:** bir API anahtarıyla Claude, bir API anahtarı ve bağlanmış bir hesapla Google Drive, gerçek bir iPhone. Müzik ve efektler ölçülerek ayarlandı, dinlenerek değil.

## Geliştirme planı

1. **Temel** (bitti): yükleme, önizleme, timeline, kesme, ses, dışa aktarma, mobil kullanım.
2. **Otonom kurgu** (bitti): analiz, Claude ile kurgu, müzik, altyazı, geçiş, renk, kendini denetleme, sözle düzeltme.
3. **Google Drive** (bitti): paylaşım bağlantısı ve hesap bağlama.
4. **Kurgu niteliği** (sırada): çekimler arasında renk eşleme, sarsıntı giderme, gürültü azaltma, yumuşak ağır çekim, hız rampaları, kare dondurma, bölge bulanıklaştırma, canlı müziğin vuruşları, tanıyıcının kaçırdığı cümleler için daha büyük model.
5. **Elle düzeltme:** yazıyı ve resmi önizlemede sürükleme, timeline’da altyazı satırı, müzikte ses eğrisi, çoklu seçim.
6. **Çok kullanıcılı kullanım:** giriş, hesaplar, bulut depolama, ayrı render makineleri.

## Sınırlar

- Tek kullanıcı içindir: giriş ekranı, kota ve hesap ayrımı yoktur. Bir veri klasörünü aynı anda tek sunucu kullanabilir.
- Render hızı makineye bağlıdır. 4 çekirdekli ve 16 GB bellekli bir makinede 1080p bir filmin bir dakikası yaklaşık 2,5 dakikada çizildi, 4K bunun dört katı sürer.
- Kareli kumaş veya panjur gibi çok ince, düzenli desenler bölünmüş ekranda küçülünce titreyebilir.
- Konuşma tanıma gürültülü yerde ve lehçelerde yanılır. Claude yanlışları bağlamdan düzeltir, kalanlar “Altyazı” panelinden elle düzeltilir.
- Tek dosya 4 GB’ı (`MAX_UPLOAD_MB`) ve 24 saati, bir Drive aktarımı 300 dosyayı geçemez.

## Sorun giderme

**`npm run build`, `globals.css` hatasıyla duruyor.** Projenin bulunduğu klasörün yolunda `#` işareti vardır, Tailwind CSS böyle bir yolu okuyamaz. Klasörün adını değiştirin. Türkçe harf, boşluk, `%` ve kesme işareti sorun çıkarmaz.

**“Görüntüyü çizen Chrome başlatılamadı.”** Kareleri Chrome Headless Shell çizer, `npm run build` sırasında veya ilk render’da iner. Sunucunun internete çıkışı kapalıysa kendiniz kurup yolunu `RENDER_BROWSER_EXECUTABLE` ile verin. Linux sunucularda sistem kitaplıkları eksik olabilir. Ubuntu 24.04 için:

```bash
sudo apt-get install -y libnss3 libdbus-1-3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libasound2t64 \
  libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 libgbm1 libcairo2 libpango-1.0-0
```

Başka sistemler için [Remotion’ın listesine](https://www.remotion.dev/docs/miscellaneous/linux-dependencies) bakın.

**“Konuşma tanıma modeli indirilemedi.”** Modeller github.com’dan iner. Erişim kapalıysa `MODEL_DOWNLOAD_URL` ile kendi kopyanızın adresini verin. Belleği veya diski az makinede `SPEECH_MODEL=small`, konuşma gerekmiyorsa `SPEECH_MODEL=off` kullanın.

**“Sunucuda yer kalmadı.”** Her sürümün videosu `data/projects/<proje>/exports` altında durur. Film sayfasındaki “Sürümler” listesinden eskileri, başlangıç sayfasından biten projeleri silin.

**Render yarıda kalıyor.** Çoğunlukla bellek yetmez. `RENDER_CONCURRENCY=1` ve `MEDIA_CONCURRENCY=1` deneyin. Yeniden başlatılan render kaldığı yerden sürer.

**“Uygulama … adresiyle kullanılamaz.”** Uygulamayı bir alan adıyla açıyorsunuz. Tarayıcıda görünen adresi, örneğin `https://studio.example.com`, `APP_URL` ayarına yazıp yeniden başlatın. Bu denetim, açtığınız başka bir sitenin uygulamayı sizin adınıza kullanmasını önler.

**“Bu veri klasörünü başka bir sunucu kullanıyor.”** Uygulama aynı `data/` klasörüyle zaten açık. Önce onu kapatın veya ikinci sunucuya `DATA_DIR` ile başka bir klasör verin.

**Telefondan açılmıyor.** Telefon ve bilgisayar aynı ağda olmalı, bilgisayarın güvenlik duvarı 3000 numaralı bağlantı noktasına izin vermelidir. `https` olmayan bir adreste Chrome gibi tarayıcılar bazı özellikleri kapatır, önizleme o zaman daha basit bir oynatıcı kullanır.

**Bir dosya açılamıyor.** FFmpeg’in tanımadığı veya bozuk bir dosyadır. Daha çok biçim tanıyan bir sürümünüz varsa `FFMPEG_PATH` ve `FFPROBE_PATH` ile onu gösterin.

## Lisans

Bu deponun kendisi için henüz bir lisans seçilmedi. Kullandığı parçaların lisansları:

| Parça | Lisans |
| --- | --- |
| [Remotion](https://www.remotion.dev/docs/license) | Kişiler, kâr amacı gütmeyenler ve en çok 3 çalışanı olan şirketler için ücretsiz. Diğer şirketler lisans almalı ve anahtarını `REMOTION_LICENSE_KEY` olarak vermelidir |
| FFmpeg (Remotion’ın derlemesi) | GPL 2 veya sonrası |
| sharp ve libvips | Apache 2.0 ve LGPL 3 |
| Whisper (OpenAI) | MIT |
| Omnilingual ASR (Meta) | Apache 2.0 |
| CED ses sınıflandırma (Xiaomi) | Apache 2.0 |
| sherpa-onnx | Apache 2.0 |
| MuseScore General Lite çalgı sesleri | MIT. S. Christian Collins, Frank Wen, Michael Cowgill, Ethan Winer, Michael Schorsch |
| spessasynth_core | Apache 2.0 |
| IBM Plex Sans, Montserrat, Oswald, Bebas Neue, Playfair Display, Caveat, Space Mono | SIL Open Font License 1.1 |

Bestelenen müzik, uygulamanın kendi çalgılarıyla burada üretilir, başka bir kayıttan alınmaz.
