# Physics Walkie-Talkie // CLIL Educational Lab

İki kişilik, tarayıcıda oynanan CLIL fizik oyunu.

- **Player 1 – The Guide:** İngilizce radyo talimatını okur, kelime kartlarını görür, operatörün ekranını canlı izler. Fizik kontrolü yoktur.
- **Player 2 – The Operator:** Sadece radyodan gelen talimatı duyar; kuvvet vektörünü, sürtünme yüzeyini ve dinamometreyi o yönetir.
- Kasa hedef bayrağın üzerinde durursa görev tamamlanır. Skor, süre ve hata sayısına göre 1–3 yıldız verilir.
- **6–10. görevler uzay sınavıdır:** kasa yerine çoktan seçmeli gezegen soruları gelir
  ("en büyük gezegen hangisi?", "en sıcak gezegen?" gibi). Guide soruyu İngilizce okur,
  Operator dört gezegenden birini seçer; doğru cevap yıldız kazandırır.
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

## Görev atlayışı (test modu)

Kampanyayı sıfırdan oynamadan herhangi bir göreve başlamak için:

- **Tek kişilik mod:** `solo.html?level=13` URL'si doğrudan 13. görevi başlatır
  (`?level=` 1–20 arası her numara çalışır; ilerleme kalıcı dosyaya da yazılır).
  Arşiv ekranındaki **OPEN ALL MISSIONS · TEST** düğmesi de o oturumluk tüm görevleri açar.
- **Çift kişilik mod:** `index.html?level=11` (oyunculardan herhangi birinde) odayı doğrudan
  o göreve bağlar; görev arşiv ekranındaki **OPEN ALL MISSIONS · TEST** düğmesi tüm görevleri
  oturumluk açar (sunucu `select_level { force: true }` bayrağını kabul eder).

## Nasıl çalıştırılır

Node.js 18 veya üzeri gerekir (https://nodejs.org → LTS sürüm).

```bash
cd project
npm install        # node_modules klasörü zaten geldiyse gerekmez
npm start
```

Ardından tarayıcıda **http://localhost:3000** adresini aç.

- `index.html` → iki kişilik (co-op) mod, Socket.IO sunucusu üzerinden çalışır.
- `solo.html` → tek kişilik, tamamen çevrimdışı mod (sunucu gerekmez, ilerleme `localStorage`'da tutulur).

İki oyuncu için iki ayrı tarayıcı sekmesi/pencere açın:

1. Birinci sekmede bir çağrı adı yazıp **Create Room** → 4 karakterlik frekans kodu görünür.
2. İkinci sekmede kodu ve bir çağrı adı girip **Connect to Radio** → görev otomatik başlar.

Aynı ağdaki başka bir cihazdan oynamak için sunucuyu dinlediği adresle açın, örn.
`http://192.168.1.20:3000`. Farklı bir sunucuya bağlanmak için `?server=https://sunucu-adresi`
veya `public/config.js` içindeki `window.PHYSICS_WALKIE_SERVER` değeri kullanılabilir.

## Proje yapısı

```
project/
├── server.js              # Express + Socket.IO co-op sunucusu (oda, rol, hakemlik)
├── package.json
└── public/
    ├── index.html         # co-op lobi + Guide / Operator HUD
    ├── app.js             # co-op istemci denetleyicisi
    ├── solo.html / solo.js# tek kişilik çevrimdışı mod
    ├── physics.js         # kasa fiziği, canvas, telemetri
    ├── physics-eval.js    # iniş hesabı (tarayıcı ve sunucu aynı modülü kullanır)
    ├── shadow.js          # gölge görevleri (11-15): Güneş sürükleme motoru
    ├── shadow-eval.js     # gölge kararı (tarayıcı ve sunucu aynı modülü kullanır)
    ├── mirror.js          # ışık & ayna görevleri (16-20): ayna eğim motoru
    ├── mirror-eval.js     # yansıma kararı (tarayıcı ve sunucu aynı modülü kullanır)
    ├── levels.json        # 20 görev: 1-5 kuvvet/sürtünme, 6-10 gezegen sınavı,
    │                      # 11-15 gölge, 16-20 ışık & ayna (her konudan 5)
    ├── sfx.js             # WebAudio ses efektleri
    ├── icons.js           # gömülü Pixelarticons ikonları
    ├── style.css          # defter / telsiz teması
    ├── manifest.webmanifest
    ├── assets/pixel/      # piksel karakterler, kasa, zeminler, hedef
    └── fonts/             # Press Start 2P, VT323 (kendi kendine barındırılan)
```

## Notlar

- Oyun sunucusu kuvveti `public/physics-eval.js` ile yargılar; bu yüzden ekranda
  gördüğünüz iniş ile "başarılı" kararı her zaman aynıdır.
- Bağlantı kopunca oyuncunun koltuğu 10 saniye tutulur; bu süre içinde geri
  dönen oyuncu aynı rolden devam eder, sonra oda kapanır.
- Co-op modu kalıcı bir Node süreci ister. Sadece statik barındırma (GitHub Pages,
  Vercel statik, S3) kullanacaksanız `solo.html` çalışır; co-op için
  `server.js`'i Render / Railway / Fly.io gibi bir yerde çalıştırıp
  `config.js` içindeki sunucu adresini güncelleyin.
- Bu klasör, Vercel'de yayında olan sürümden geri getirildi. Statik dosyalar
  (HTML/CSS/JS/görseller/levels.json) birebir indirildi; Vercel yalnızca derlenmiş
  siteyi sunduğu için Node tarafındaki `server.js` istemci protokolüne göre
  yeniden yazıldı.
