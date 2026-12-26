# Supabase + Vercel'e taşıma rehberi

Bu rehber, oyunu **GitHub (kodlar) + Vercel (yayın) + Supabase (veritabanı)**
düzenine adım adım taşır. Üç hesabın hepsi **"Continue with Google"** ile
açılabilir. Toplam süre yaklaşık 20–30 dakikadır.

## Önce bilinmesi gereken tek şey

Oyunda iki öğrenci aynı anda, **canlı bağlantı** (Socket.IO) ile oynuyor.
Vercel bu tür sürekli açık bağlantıyı tutamaz: Vercel'deki her kod parçası
birkaç saniye çalışıp kapanır. Bu yüzden düzen şöyle olur:

| Parça | Nerede | Ne yapar |
|---|---|---|
| Kodlar | **GitHub** | Her şeyin asıl kopyası |
| Oyun sayfaları (HTML/CSS/JS, görseller) | **Vercel** | Öğrencilerin açtığı adres, hızlı ve ücretsiz |
| Veriler (kampanya ilerlemesi, ön/son test sonuçları) | **Supabase** | Kalıcı veritabanı, Excel'e aktarılabilir |
| Canlı oyun sunucusu (iki oyuncuyu bağlayan) | **Render** (zaten var) | Telsiz bağlantısı ve hakemlik |

**Neden Supabase şart?** Render'ın ücretsiz planı, sunucu her yeniden
başladığında diski siler. Şu an test sonuçları `data/exams.json` dosyasında
duruyor ve bir güncelleme sonrası **kaybolabilir**. Supabase ile sonuçlar
kalıcı olur.

> İleride Render'ı tamamen kaldırmak istenirse canlı bağlantı Supabase
> Realtime'a taşınabilir, ancak bu oyun sunucusunun (yaklaşık 850 satırlık
> hakemlik kodu) yeniden yazılması demektir. Şimdilik önerilmez.

---

## 1. adım: Supabase projesi (yaklaşık 5 dakika)

1. <https://supabase.com> → **Start your project** → **Continue with Google**.
2. **New project**:
   - Name: `physics-walkie-talkie` (ya da mevcut bir projeyi kullanın, aşağıdaki nota bakın)
   - Database password: güçlü bir şifre seçin ve bir yere not edin
   - Region: **Central EU (Frankfurt)**, Türkiye'ye en yakın bölge
3. Proje açılınca soldan **SQL Editor** → **New query**.
4. Bu repodaki `supabase/schema.sql` dosyasının **tamamını** kopyalayıp yapıştırın → **Run**.
   "Success. No rows returned" görünmeli.
5. Soldan **Project Settings → API** sayfasından iki değeri not edin:
   - **Project URL**: `https://xxxx.supabase.co`
   - **service_role** anahtarı (`secret` yazan, "Reveal" ile görünür)

> ⚠️ `service_role` anahtarı **gizlidir**: yalnızca Render'a girilir. GitHub'a,
> WhatsApp'a veya `public/` klasörüne asla yazılmaz.

> **Ücretsiz planda 2 proje sınırı:** Supabase ücretsiz planda en fazla 2 proje
> açılabilir. Sınır dolduysa yeni proje açmayın, var olan projede 4. adımı
> çalıştırmanız yeterli. Tablolar `walkie_` önekiyle başladığı için diğer
> projenin tablolarıyla karışmaz (ayrı bir alt şema açmak gerekmez).

## 2. adım: Render'a Supabase bilgilerini girin (yaklaşık 3 dakika)

1. <https://dashboard.render.com> → **physics-walkie-talkie-new** servisi (main dalından çalışan aktif servis).
2. **Environment** → **Add Environment Variable**:

   | Key | Value |
   |---|---|
   | `SUPABASE_URL` | 1. adımdaki Project URL |
   | `SUPABASE_SERVICE_ROLE_KEY` | 1. adımdaki service_role anahtarı |
   | `CORS_ORIGINS` | Vercel adresi (3. adımdan sonra doldurulur, ör. `https://physics-walkie-talkie.vercel.app`) |

3. **Save Changes**. Render sunucuyu kendiliğinden yeniden başlatır.
4. Kontrol: `https://physics-walkie-talkie-new.onrender.com/health` adresinde
   `"storage":"supabase"` yazmalı. `"file"` yazıyorsa değişkenleri kontrol edin.

## 3. adım: Vercel'de yayın (yaklaşık 5 dakika)

1. <https://vercel.com> → **Continue with Google** (GitHub'ı da bağlayın).
2. **Add New… → Project** → listeden **physics-walkie-talkie** reposu → **Import**.
3. Ayarlara dokunmayın: repodaki `vercel.json` her şeyi ayarlıyor
   (yayın klasörü `public/`, derleme yok). **Deploy**.
4. Çıkan adres, ör. `https://physics-walkie-talkie.vercel.app`, öğrencilere
   verilecek adrestir:
   - Oyun: `https://…vercel.app`
   - Ön/son test: `https://…vercel.app/test`
5. Bu adresi 2. adımdaki `CORS_ORIGINS` değerine yazın.

Bundan sonra GitHub'daki `main` dalına her gönderimde Vercel kendiliğinden yeniden yayınlar.

> **Kendi alan adı** (ör. `fizik.okulum.k12.tr`) eklenirse, bu adı
> `public/config.js` içindeki `PHYSICS_WALKIE_STATIC_HOSTS` listesine ve
> `CORS_ORIGINS` değerine de ekleyin.

## 4. adım: Deneme (yaklaşık 5 dakika)

1. Vercel adresini iki ayrı cihazda (ya da iki tarayıcı sekmesinde) açın,
   biri Guide olarak oda kursun, diğeri koda katılsın. Bir görev bitirin.
2. `/test` sayfasında deneme bir PRE testi gönderin.
3. Supabase → **Table Editor**:
   - `walkie_rooms` içinde oda kodunuz,
   - `walkie_exam_attempts` içinde deneme testiniz görünmeli.
4. Render'da **Manual Deploy → Restart service** yapın, sonra aynı oda koduyla
   tekrar girin. Kampanya kaldığı yerden devam etmelidir.

> İlk açılışta oyun 30–50 saniye "bağlanıyor" diyebilir: Render ücretsiz
> sunucusu 15 dakika boşta kalınca uyur. Derse başlamadan birkaç dakika önce
> sayfayı bir kez açmak yeterli.

## Araştırma verisini almak (ön/son test)

Supabase → **Table Editor** → **walkie_exam_results** görünümü, her
öğrencinin PRE ve POST puanını ve kazanımını (`gain`) yan yana gösterir.
Sağ üstten **Export → CSV** ile Excel'e aktarılır.

---

## Yapılanlar (kod tarafı, bu repoda hazır)

- `server/supabase.js`: Supabase'e ek paket gerektirmeden bağlanan küçük istemci.
- `server/store.js`: kampanya ve test kayıtları artık Supabase'e de yazılıyor,
  sunucu açılırken oradan geri yükleniyor. Supabase ayarlı değilse ya da
  erişilemezse oyun eskisi gibi dosyayla çalışmaya devam eder (ders yarıda kalmaz).
- `supabase/schema.sql`: tablolar, güvenlik (RLS) ve PRE/POST karşılaştırma görünümü.
- `vercel.json`: Vercel statik yayın ayarı; `/api/...` istekleri (test sayfası)
  Render'a yönlendirilir.
- `public/config.js`: sayfa Vercel'de açılınca canlı bağlantı için Render sunucusunu kullanır.
- `.env.example`: gereken ortam değişkenlerinin listesi.
- Testler: "disk silinse de Supabase'den geri gelir" ve "Supabase çökse de
  oyun ve test çalışır" senaryoları eklendi.

## Sizin yapmanız gerekenler (kontrol listesi)

- [ ] 1. adım: Supabase projesi + `schema.sql`
- [ ] 2. adım: Render'a `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
- [ ] 3. adım: Vercel'de repoyu içe aktar → Deploy
- [ ] 2. adıma dön: `CORS_ORIGINS` = Vercel adresi
- [ ] 4. adım: deneme
- [ ] (İsteğe bağlı) Render'daki fazla servisleri temizleyin: üç oyun servisi var.
      Vercel ve Android uygulaması (1.1 ve sonrası) `physics-walkie-talkie-new` servisini
      kullanır (aktif, main dalı);
      `physics-walkie-talkie` askıya alınmış durumda; `-1` servisini yalnızca eski Android
      uygulaması (1.0) kullanıyor, telefonlar güncellenince kapatılabilir.
