# Physics Walkie-Talkie // CLIL Educational Lab

İki kişilik, tarayıcıda oynanan CLIL fizik oyunu.

- **Player 1 – The Guide:** İngilizce radyo talimatını okur, kelime kartlarını görür, operatörün ekranını canlı izler. Fizik kontrolü yoktur.
- **Player 2 – The Operator:** Sadece radyodan gelen talimatı duyar; kuvvet vektörünü, sürtünme yüzeyini ve dinamometreyi o yönetir.
- Kasa hedef bayrağın üzerinde durursa görev tamamlanır. Skor, süre ve hata sayısına göre 1–3 yıldız verilir.
- **6–10. görevler uzay sınavıdır:** kasa yerine çoktan seçmeli gezegen soruları gelir
  ("en büyük gezegen hangisi?", "en sıcak gezegen?" gibi). Guide soruyu İngilizce okur,
  Operator dört gezegenden birini seçer; doğru cevap yıldız kazandırır. Seçenekler her
  denemede karışık sırayla gelir (tekrar denemede konum ezberlenemez, gezegen telsizden
  adıyla söylenmeli); yanlış cevapta seçilen gezegenin "scanner file" bilgi kartı
  (Güneş'ten sırası, çapı, uydu sayısı) gösterilir, doğru gezegenin adı verilmez.
- **11–15. görevler gölge laboratuvarıdır (kooperatif 2 kimlikli Oyun):** Operator gökyüzünde
  Güneş'i sürükler ama **hedef bayrağı göremez** — bayrak, target pad'i ve başarı rengi yalnızca
  Guide'ın CRT ekranındadır. Guide telsiz brifinginden bayrağın mesafesini/doğrultusunu okur
  ("the flag is 240 steps to the WEST"), canlı feed'de gölge ucunun kaç px kısa/uzun olduğunu
  izler ve **tek kilitleme** butonuna o basar. Alçak güneş uzun gölge, yüksek güneş kısa gölge
  yapar; gölge her zaman Güneş'in ters tarafına düşer. Karar `public/shadow-eval.js` ile
  verilir; sunucu da aynı modülü kullandığı için ekrandaki gölge ile "başarılı" kararı her
  zaman aynıdır. Solo modda her şey görünür ve kilitleme yereldir.
- **16–20. görevler ışık & ayna laboratuvarıdır:** Batı duvarındaki sabit lazer aynaya çarpar;
  Operator ayna şeridini sürükleyerek **kör** eğim yapar (alıcı pad Operator'ın tuvalinde yoktur).
  Yatık ayna ışığı uzağa, dik ayna yakına yansıtır; 45°'yi aşan eğim ışığı batıya geri çevirir
  (giren açı = çıkan açı × 2). Guide pad'in mesafesini brifingden okur, canlı feed'de ışığın
  pad'e kaç px kısa/uzun düştüğünü izler ve tek kilitleme butonuna o basar. Karar
  `public/mirror-eval.js` ile verilir (gölge kurallarının aynadaki ikizi); sunucu aynı modülü
  kullandığı için ekrandaki ışık ile karar her zaman aynıdır. Solo modda pad görünür ve
  kilitleme yereldir.
- **21–25. görevler eğimli rampa laboratuvarıdır:** Kartı rampasının tepesinde durur;
  Operator tahtanın tepesindeki kolu sürükleyerek rampayı ayağı etrafında bir kaldıraç
  gibi **kör** eğim yapar (rampa her zaman gerçek açısıyla çizilir; iniş
  pad'i Operator'ın tuvalinde yoktur). Okul enerji modeli: tepe serbest bırakılan kartın
  düzlem üzeri stopping mesafesi
  `runOut(θ) = (H / μ_zemin) · (1 − μ_rampa / tanθ)`.
  Kritik açı `atan(μ_rampa)` altında statik sürtünme kazanır ve kart **kımıldamaz**
  (hakemlik `too_shallow` der); eğim arttıkça durulma uzar, çok dik eğim pad'i aşar
  (`too_long`). Guide pad'in mesafesini brifingden okur ("the cart should stop 240 steps
  from the foot"), canlı feed'de park izinin kaç px kısa/uzun düştüğünü izler ve tek
  kilitleme butonuna o basar. Karar `public/ramp-eval.js` ile verilir; sunucu aynı modülü
  kullandığı için ekrandaki iniş ile karar her zaman aynıdır. Rampa her görevde farklı
  yüzeydir: ıslak tahta, ahşap, halı, cam ve çakıl (artan sürtünme çeşitliliği). Solo
  modda pad görünür ve kilitleme yereldir.

## Görev atlayışı (test modu)

Kampanyayı sıfırdan oynamadan herhangi bir göreve başlamak için:

- **Tek kişilik mod:** `solo.html?level=13` URL'si doğrudan 13. görevi başlatır
  (`?level=` 1–25 arası her numara çalışır; ilerleme kalıcı dosyaya da yazılır).
  Arşiv ekranındaki **OPEN ALL MISSIONS · TEST** düğmesi de o oturumluk tüm görevleri açar.
- **Çift kişilik mod:** `index.html?level=11` (oyunculardan herhangi birinde) odayı doğrudan
  o göreve bağlar; görev arşiv ekranındaki **OPEN ALL MISSIONS · TEST** düğmesi tüm görevleri
  oturumluk açar (sunucu `select_level { force: true }` bayrağını kabul eder).

## Öğretmen paneli

`http://localhost:3000/teacher` adresi, sınıf içindeki tüm frekansları (odaları)
canlı izleyen okunabilir bir konsol açar — saniyede yarım kez yenilenir:

- Açık oda kodları, Rehber/Operatör koltukları ve bağlantı durumları
- Her odanın güncel görevi, kavramı, açılan görev ilerlemesi ve
  **görev başına yıldız matrisi** (1–25)
- Etkinlik defteri: frekans davetleri, hata/başarı kararları, kopma-tutma bilgisi
- Üst şeritte sınıf özeti: aktif frekans, bağlı öğrenci, toplam yıldız,
  kampanyayı tamamlayan oda sayısı
- Sunucu yeniden başlatılmış ama ekibi hiç gelmemiş kampanyalar **KAYITLI**
  rozetiyle görünür; ekibin eski çağrı adlarından ikisi gelirse oda canlanır.

Panel salt-okunurdur ve kasıtlı olarak **gizli bilgi taşımaz**: hedef kuvvet,
tolerans, doğru cevap, pad mesafesi ve görev bilgisi (`guide_data`) asla
snapshot'a girmez — öğrenci sayfasının kaynağını açsa da iki oyuncu arasındaki
bilgi boşluğu kırılmaz.

İsteğe bağlı koruma: sunucuyu `TEACHER_KEY=ornek-anahtar node server.js` ile
başlatırsanız panel anahtar ister (öğretmenin tarayıcısında bir kez saklanır).
Ağdaki herkes `/api/teacher/rooms`'a ulaşabilir; okul LAN'ında açık bırakmak
sorun değil, internette açılırsa mutlaka anahtar kullanın.

## Araştırma modu: ön/son test ve CSV dışa aktarım

Oyunun CLIL iddiasını ölçülebilir kılmak için Araştırma katmanı: aynı ölçme
aracı kampanyadan **önce (PRE)** ve **sonra (POST)** uygulanır, kazanım
karşılaştırılır.

**Ölçme aracı — 20 soru, İngilizce:** 10 fizik kavramı + 10 görev kelimesi
(sürtünme, gölge, yansıma, eğim...), kampanyadaki 5 konu bloğuyla hizalı.
PRE ve POST aynı soruları sorar — kazanımlar ancak böyle karşılaştırılabilir.
Havuz kök dizindeki `exam-bank.json`'da durur; dosya cevap anahtarını
taşıdığı için bilerek `public/` DIŞINDADIR (statik olarak indirilemez).

**Öğrenci sayfası — `http://localhost:3000/test`:** faz seçimi (PRE/POST),
çağrı adı + opsiyonel 4 karakterlik oda kodu, tek soru/ekran. Puanlama
sunucuda yapılır; doğru cevap ve açıklama yalnızca gönderimden sonra
döner. `GET /api/exam/bank` anahtar sızdırılmış soruları verir,
`POST /api/exam/submit` puanlar ve kaydeder.

**Tek denem politikası:** her (faz, oda kodu, çağrı adı) üçlüsü için tek
kayıt tutulur (`data/exams.json`, atomik tmp+rename). Aynı öğrenci aynı fazı
yeniden girerse eski denemenin ÜZERİNE yazılır — tekrar test sınıf
ortalamasını şişiremez. Ad eşleştirmesi büyük/küçük harf ve boşluk
körlüdür.

**Öğretmen paneli — ÖN/SON TEST bölümü:** panel aynı snapshot'tan
(`/api/teacher/rooms` → `exams` + `examQuestionIds`) beslenir. ÖN↔SON
satırları oda kodu + çağrı adına göre eşleştirilir; yalnızca eşleşen
öğrenciler üzerinden ortalama kazanım (toplam, kavram, kelime) gösterilir,
eşleşmemiş tek-faz denemeler ayrı tabloda listelenir.

**CSV dışa aktarım** (panel düğmeleri; UTF-8 BOM + `;` ayraç — Türkçe Excel
doğrudan açar):

- `pwt-gorevler-*.csv` — oda başına bir satır: koltuklar, görev/tip/yüzey,
  açılan görev, toplam yıldız ve görev başına yıldız sütunları
  (`gorev1_yildiz`... `gorev25_yildiz`).
- `pwt-testler-*.csv` — deneme başına bir satır: faz, öğrenci, oda, puan,
  yüzde, kavram/kelime puanı, mükerrer (üzerine yazım) bayrağı, eşleşme ve
  kazanç sütunu + her soru için 1 (doğru) / 0 (yanlış) sütunları
  (`q1_c01`... `q20_v10`). Madde analizi (güçlü/zayıf soru, güçlü/zayıf
  öğrenci) bu dosyadan yapılır.

**Çalışma deseni (önerilen):** A sınıfı 25 görevlik kampanyayı oynar, B
sınıfı (kontrol) aynı konuları geleneksel yöntemle işler. Her iki sınıfa da
PRE ve POST uygulanır; ortalama kazanç (POST−PRE) iki grup arasında
karşılaştırılır ve madde analizi ile desteklenir. Sonuç, panelin istatistik
şeridinde ve iki CSV dosyasında hazır bekler.

## Kampanya dayanıklılığı ve yıldız otoritesi

- **Kampanya kalıcılığı:** her oda, ilerlemesi (görev indeksi, açılan görevler,
  yıldızlar, etkinlik defteri) ve koltuk çağrı adlarıyla
  `data/rooms.json`'a yazılır (1,5 sn aralıklı debounce, asenkron yazma +
  kapanışta senkron flush, 24 saat TTL, atomik tmp+rename). Sunucu çöksüp yeniden başladığında
  öğrenciler aynı 4 karakterlik frekansı girip kaldıkları görevden devam eder;
  kendi çağrı adlarını yazanlar koltuklarına (rolüne) geri oturur.
- **Yıldız otoritesi sunucudadır:** her "başarılı" kararı sunucu tarafından
  verilirken süreyi (görev saati) ve başarısız deneme sayısını sunucunun
  kendi karnesi belirler; istemcinin `report_stars` talebi yalnızca
  sunucunun doğruladığı değere kadar yükseltilebilir — hileli istemci kendine
  daha çok yıldız yazamaz.
- **Çevrimdışı taşıma:** taşınabilir kurulum bir servis çalışanı
  (`public/sw.js`) ile tamamen çevrimdışı başlayabilir. Co-op trafiği
  (`/socket.io`) ve öğretmen snapshot'u (`/api/*`) önbelleğe alınmaz.

## Nasıl çalıştırılır

Node.js 20 veya üzeri gerekir (https://nodejs.org → LTS sürüm; 22 önerilir). Node 18
artık güvenlik güncellemesi almıyor.

```bash
cd project
npm install        # node_modules klasörü zaten geldiyse gerekmez
npm start
```

Ortam değişkenleri: `PORT` (varsayılan 3000), `TEACHER_KEY` (öğretmen paneli şifresi,
isteğe bağlı; panel onu `X-Teacher-Key` başlığında gönderir, URL'de değil), `DATA_DIR`
(varsayılan `./data`), `CORS_ORIGINS` (co-op soketine bağlanabilecek başka siteler,
virgülle ayrılmış; boşsa herkese açık — protokolde çerez ya da kimlik bilgisi yok).

Sunucu taşkın korumalıdır: socket olayları (kilitleme/gönderme, telsiz, telemetri) ve
sınav/öğretmen API'leri istemci başına hız sınırlıdır; sınırı aşan paketler düşürülür,
oyun diğer herkes için devam eder.

### Testler ve sürüm hazırlığı

```bash
npm test           # 25 görevin çözülebilirlik taraması + sunucu uçtan uca testleri
npm run test:e2e   # tarayıcı testleri: solo + co-op, telefon, klavye, erişilebilirlik
npm run stamp-sw   # public/ değiştiyse: sw.js önbellek adını içerikten yeniden üretir
```

Tarayıcı testleri bir kez Chromium indirmeyi gerektirir: `npx playwright install chromium`.
GitHub Actions her push'ta `npm test`'i (Node 20 ve 22) ve tarayıcı testlerini çalıştırır.

`npm test`, `sw.js`'deki `CACHE_NAME` güncel değilse başarısız olur: çevrimdışı kurulumlar
yeni sürümü ancak bu ad değişince alır, bu yüzden `public/` altındaki her değişiklikten
sonra `npm run stamp-sw` çalıştırın.

Ardından tarayıcıda **http://localhost:3000** adresini aç.

- `index.html` → iki kişilik (co-op) mod, Socket.IO sunucusu üzerinden çalışır.
- `solo.html` → tek kişilik, tamamen çevrimdışı mod (sunucu gerekmez, ilerleme `localStorage`'da tutulur).
- `/test` → öğrenci ön/son test sayfası (Araştırma modu, aşağıda).
- `/teacher` → öğretmen konsolu: canlı sınıf izleme + CSV dışa aktarım.

İki oyuncu için iki ayrı tarayıcı sekmesi/pencere açın:

1. Birinci sekmede bir çağrı adı yazıp **Create Room** → 4 karakterlik frekans kodu görünür.
2. İkinci sekmede kodu ve bir çağrı adı girip **Connect to Radio** → görev otomatik başlar.

Aynı ağdaki başka bir cihazdan oynamak için sunucuyu dinlediği adresle açın, örn.
`http://192.168.1.20:3000`. Farklı bir sunucuya bağlanmak için `?server=https://sunucu-adresi`
veya `public/config.js` içindeki `window.PHYSICS_WALKIE_SERVER` değeri kullanılabilir.

## Proje yapısı

```
project/
├── server.js              # giriş noktası (npm start): server/ modüllerini başlatır
├── server/
│   ├── index.js           # Express 5 + Socket.IO kurulumu, createServer()
│   ├── rooms.js           # oda/rol protokolü, hakemlik, yıldız otoritesi
│   ├── levels.js          # levels.json + role göre süzülmüş görev paketleri
│   ├── teacher.js         # /api/teacher/rooms (salt okunur öğretmen akışı)
│   ├── exam.js            # /api/exam/* (ön/son test, sunucuda puanlama)
│   ├── store.js           # data/rooms.json + data/exams.json (asenkron, atomik)
│   └── limits.js          # hız sınırları (socket + HTTP), sabit zamanlı şifre karşılaştırma
├── test/                  # node:test testleri (npm test); test/e2e: tarayıcı testleri
├── scripts/stamp-sw.js    # sw.js önbellek adını içerikten üretir
├── package.json
├── exam-bank.json         # 20 soruluk ön/son test havuzu + CEVAP ANAHTARI
│                          #   (bilerek public/ dışında: statik indirilemez)
├── data/                  # sunucu çalışırken oluşur: rooms.json (kampanya kaydı),
│                          #   exams.json (ön/son test denemeleri)
└── public/
    ├── index.html         # co-op lobi + Guide / Operator HUD
    ├── app.js             # co-op istemci denetleyicisi
    ├── teacher.html       # öğretmen paneli (canlı sınıf izleme + CSV)
    ├── teacher.js         # panel istemcisi (2 sn'de bir snapshot çeker)
    ├── test.html          # öğrenci ön/son test sayfası (Araştırma modu)
    ├── test.js            # test istemcisi (banka + puanlama API'si)
    ├── solo.html / solo.js# tek kişilik çevrimdışı mod
    ├── sw.js              # servis çalışanı (taşınabilir kurulum tam çevrimdışı)
    ├── physics.js         # kasa fiziği, canvas, telemetri
    ├── physics-eval.js    # iniş hesabı (tarayıcı ve sunucu aynı modülü kullanır)
    ├── lab-engine.js      # tüm sahne motorlarının ortak çekirdeği (canvas, HiDPI,
    │                      #   telefon ölçeği, klavye, sürükleme, telemetri, Guide feed)
    ├── mission-ui.js      # co-op ve solo'nun ortak görev ekranları (ilerleme,
    │                      #   yıldızlar, sonuç penceresi)
    ├── planets.js         # gezegen sprite'ları + bilgi kartları
    ├── shadow.js          # gölge görevleri (11-15): Güneş sürükleme motoru
    ├── shadow-eval.js     # gölge kararı (tarayıcı ve sunucu aynı modülü kullanır)
    ├── mirror.js          # ışık & ayna görevleri (16-20): ayna eğim motoru
    ├── mirror-eval.js     # yansıma kararı (tarayıcı ve sunucu aynı modülü kullanır)
    ├── ramp.js            # eğimli rampa görevleri (21-25): kart kolu eğim motoru
    ├── ramp-eval.js       # durulma kararı (tarayıcı ve sunucu aynı modülü kullanır)
    ├── levels.json        # 25 görev: 1-5 kuvvet/sürtünme, 6-10 gezegen sınavı,
    │                      # 11-15 gölge, 16-20 ışık & ayna, 21-25 eğimli rampa
    ├── sfx.js             # WebAudio ses efektleri
    ├── icons.js           # gömülü Pixelarticons ikonları
    ├── style.css          # defter / telsiz teması
    ├── manifest.webmanifest
    ├── assets/pixel/      # piksel karakterler, kasa, zeminler, hedef
    └── fonts/             # Press Start 2P, VT323 (kendi kendine barındırılan)
```

## Notlar

- Oyun sunucusu kararları paylaşılan eval modülleriyle (`public/physics-eval.js`,
  `shadow-eval.js`, `mirror-eval.js`, `ramp-eval.js`) verir; bu yüzden ekranda
  gördüğünüz fizik ile "başarılı" kararı her zaman aynıdır.
- Bağlantı kopunca oyuncunun koltuğu 10 saniye tutulur; bu süre içinde geri
  dönen oyuncu aynı rolden devam eder, sonra oda kapanır (kayıt diskte kalır,
  frekans sonradan diriltilebilir).
- Co-op modu kalıcı bir Node süreci ister. Sadece statik barındırma (GitHub Pages,
  Vercel statik, S3) kullanacaksanız `solo.html` çalışır; co-op için
  `server.js`'i Render / Railway / Fly.io gibi bir yerde çalıştırıp
  `config.js` içindeki sunucu adresini güncelleyin.
- Bu klasör, Vercel'de yayında olan sürümden geri getirildi. Statik dosyalar
  (HTML/CSS/JS/görseller/levels.json) birebir indirildi; Vercel yalnızca derlenmiş
  siteyi sunduğu için Node tarafındaki `server.js` istemci protokolüne göre
  yeniden yazıldı.
