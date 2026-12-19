# PRSocial Dashboard

Dashboard lokal untuk PR.SOCIAL Worker API. Dashboard ini membantu Anda:

- Melihat kesehatan API dan layanan yang tersedia.
- Mengaitkan akun Instagram.
- Mengambil order like atau follow.
- Mengerjakan dan melaporkan order.
- Memantau status akun dan laporan.
- Menjalankan mode semi-otomatis: dashboard mengambil order berikutnya, tetapi Anda tetap mengerjakan order di Instagram dan menekan tombol selesai sendiri.
- Laporan otomatis yang gagal diulang sampai 3 percobaan total, berjarak 4 detik lalu 9 detik. Kode permanen tidak diulang: `order_closed`, `order_not_taken`, `order_not_found`, dan kode akun yang diblokir server. Bila percobaan ketiga tetap gagal, mode normal berhenti, mode penuh berhenti lewat pengamannya.

Mode lokal berjalan hanya di komputer Anda sendiri. Ada juga versi produksi di Cloudflare Worker, lihat bagian Deploy ke Cloudflare di bawah.

## Cara jalan

### Syarat

- [Node.js](https://nodejs.org/) sudah terpasang.
- API key PR.SOCIAL Worker API. Key dimulai dengan `prsa_`.
- Akun Instagram yang sudah dikaitkan, atau Anda kaitkan dari dashboard.

### 1. Isi file `.env`

Salin contoh file menjadi file `.env`:

```bash
cp .env.example .env
```

Buka file `.env`. Ganti teks contoh dengan key asli Anda:

```env
PRSOCIAL_API_KEY=prsa_ganti_dengan_key_anda
```

Jangan tulis key asli di README, `public/index.html`, atau file lain. Jangan commit file `.env`. File `.env` sudah ada di `.gitignore`.

Cara isi `.env.example` untuk orang lain atau contoh aman:

```env
PRSOCIAL_API_KEY=prsa_ganti_dengan_key_anda
```

Bagian topic ini hanya contoh. Isi key asli hanya di file `.env` lokal Anda.

### 2. Jalankan server

```bash
npm start
```

atau:

```bash
npm run dev
```

Keduanya menjalankan perintah yang sama: `node server.ts`.

### 3. Buka dashboard

Buka alamat ini di browser:

```text
http://127.0.0.1:3000/
```

Hentikan server dengan `Ctrl+C` di terminal.

Perilaku dashboard:

- Setiap pemuat data dashboard (health, layanan, akun, traffic) menjalankan satu request sekaligus: klik beruntun tidak menjadi badai request, dan balasan yang generasinya sudah lama dibuang sebelum menyentuh DOM, jadi balasan lambat tidak menimpa render yang lebih baru, termasuk nilai pilihan akun dan layanan.
- Tombol "Ambil order" dan "Ambil batch" berbagi satu penjaga, jadi keduanya tidak bisa berjalan bersamaan.
- Tombol "Muat ulang" tidak bisa diklik dua kali selagi masih memuat, dan labelnya dipulihkan walau permintaannya gagal.
- Laporan otomatis dan tombol "Selesai" manual berbagi kunci per order (order_id dan akun), jadi satu order tidak bisa dilaporkan dua kali.

## Isi file utama

| File | Guna |
|---|---|
| `public/index.html` | Halaman dashboard. Semua tombol, logika order, mode otomatis, timer, catatan penghasilan lokal, dan notifikasi browser ada di sini. Browser meminta data lewat proxy. Browser tidak pernah melihat API key. |
| `server.ts` | Server proxy lokal untuk jalan dengan Node.js. Server meneruskan permintaan browser ke `https://api.pr.social/api/v1`. Server menambahkan API key dari environment variable. Server hanya berjalan di `127.0.0.1:3000`. |
| `worker.ts` | Worker Cloudflare untuk produksi. Isinya proxy yang sama dengan `server.ts`: meneruskan `/api/v1/*` ke PR.SOCIAL Worker API dan menambahkan key dari secret Worker. |
| `wrangler.jsonc` | Konfigurasi deploy Cloudflare: nama Worker `prsocial-dashboard`, folder aset `public/`, dan secret wajib `PRSOCIAL_API_KEY`. |
| `package.json` | Nama proyek dan perintah jalan: `npm start` untuk lokal, `npm run dev:worker` untuk Worker lokal, `npm run deploy` untuk produksi, dan `npm run runner` untuk runner otomatis. |
| `runner.mjs` | Runner lokal Playwright: ambil order, lakukan follow/like di Instagram lewat browser yang sudah login, lalu lapor ke dashboard. Lihat bagian Runner otomatis. |
| `runner.test.mjs` | Self-check kecil untuk pembacaan URL target. Jalankan `node --test runner.test.mjs`. |
| `.env` | Key asli Anda. File ini hanya untuk komputer Anda. Jangan bagikan dan jangan commit. |
| `.env.example` | Contoh isi `.env` yang aman dibagikan. Isi file ini hanya contoh, bukan key asli. |
| `.gitignore` | Daftar file yang Git abaikan: `.env`, `node_modules/`, `.wrangler/`, dan `.dev.vars*`. |
| `README.md` | Penjelasan proyek ini. |

## Cara kerja singkat

1. Browser membuka `public/index.html` dari server lokal atau dari Worker.
2. Browser memanggil alamat proxy seperti `/api/v1/services`.
3. Proxy meneruskan panggilan itu ke PR.SOCIAL Worker API.
4. Proxy menambahkan `PRSOCIAL_API_KEY`: dari file `.env` di mode lokal, dari secret Worker di mode produksi.
5. Browser tidak melihat key. Browser hanya menerima hasil dari proxy.

API percaya hanya browser dari `https://pr.social`. API menolak panggilan langsung dari `localhost`. Karena itu proxy lokal di `server.ts` perlu ada.

## Deploy ke Cloudflare

Versi produksi berjalan sebagai Cloudflare Worker bernama `prsocial-dashboard`. Worker menyajikan `public/index.html` dan meneruskan panggilan `/api/v1/*` ke PR.SOCIAL Worker API, sama seperti `server.ts` untuk jalan lokal.

```bash
npm install
npx wrangler secret put PRSOCIAL_API_KEY
npm run deploy
```

Perintah `secret put` membaca key dari input terminal, bukan dari file yang di-commit. URL `*.workers.dev` dicetak Wrangler saat deploy selesai. Untuk menjalankan Worker yang sama di komputer sendiri, jalankan `npm run dev:worker`. Wrangler membaca `PRSOCIAL_API_KEY` dari file `.env` lokal Anda.

Catatan: URL produksi terbuka, tetapi dashboard dan proxy API terkunci login API key. Halaman `/login` publik; data baru terbuka setelah key yang benar dimasukkan.

## Keamanan

- Simpan key hanya di `.env`.
- Jangan tulis key di `public/index.html`.
- Jangan tulis key di README.
- Jangan commit file `.env`.
- Jalankan dashboard hanya di `127.0.0.1`.
- Jika key bocor, buat key baru di PR.SOCIAL dan ganti isi `.env`.

## Catatan data lokal

Browser menyimpan data berikut di `localStorage`:

- `prsocial.assignments`: order yang sedang aktif. Order yang sudah lewat batas waktu dibuang saat halaman dimuat ulang.
- `prsocial.auto`: keadaan mode otomatis, supaya mode dapat dilanjutkan setelah halaman dimuat ulang.
- `prsocial.earnings`: catatan penghasilan lokal. Catatan ini hanya perkiraan dari laporan yang diterima server. Catatan ini bukan saldo resmi PR.SOCIAL.

Data ini hanya ada di browser Anda. Data ini tidak dikirim ke server lain.

## Login dashboard

Buka URL Worker, lalu masukkan API key PR.SOCIAL di halaman login. Worker menukar key dengan cookie sesi `HttpOnly` bertanda tangan HMAC yang berlaku 24 jam. Key tidak disimpan di browser. Tombol **Keluar** ada di kanan atas dashboard. Merotasi key di PR.SOCIAL dan mengganti secret Worker otomatis membatalkan semua sesi lama. Percobaan login dibatasi 10 kali per menit per IP.

## Runner otomatis (follow/like)

`runner.mjs` menjalankan aksi follow/like di Instagram memakai browser Chromium yang sudah login dengan akun Instagram Anda sendiri, lalu melaporkan order ke dashboard.

**Peringatan.** Aksi otomatis di Instagram melanggar Terms of Service Instagram. Akun bisa dibatasi, kena checkpoint, atau banned permanen. PR.SOCIAL juga bisa menganggap reward tidak sah. Semua risiko ada di pemilik akun. Jalankan hanya bila Anda menerima risiko itu.

Syarat:

```bash
npm install
npx playwright install chromium
```

Login Instagram sekali (jendela browser terbuka, login, lalu tutup jendela):

```bash
npm run runner -- --login
```

Login otomatis memakai kredensial di `.env`: `IG_USERNAMES` berisi daftar username dipisah koma dan `IG_PASSWORD` satu password. Tiap akun memakai profil `~/.prsocial-ig-<username>`. Tanpa argumen, semua akun di `IG_USERNAMES` diproses satu per satu dengan jeda `IG_LOGIN_PAUSE_MS` (default 120000 ms); dengan argumen, hanya username itu yang diproses:

```bash
npm run runner -- --auto-login
npm run runner -- --auto-login hujansegerareda2
```

Setiap akun login sekali per run dan tidak dicoba ulang bila gagal. Bila muncul captcha, runner mencoba menyelesaikannya otomatis lewat NopeCHA Recognition API (gratis tanpa key, 100 pengenalan per 24 jam per IP; `NOPECHA_API_KEY` opsional di `.env` untuk Token API/paket berbayar) lebih dulu; `IG_CAPTCHA_SOLVER=0` menonaktifkan solver. Klasifikasi grid reCAPTCHA v2 memakai akun IP gratis; bila IP ditolak (403) atau limit tercapai (429), runner jatuh ke mode manual. Bila solver gagal atau muncul checkpoint, jendela browser dibiarkan terbuka; selesaikan verifikasi di jendela itu, runner menunggu sampai `IG_LOGIN_CAPTCHA_WAIT_MS` (default 120000 ms). Bila batas waktu habis, akun itu dilewati dan perlu login manual dengan `--login`. `--auto-login` tidak mengambil order dan tidak memakai `PRSOCIAL_PROFILE`.

Uji tanpa menyentuh Instagram dan tanpa mengambil order:

```bash
npm run runner -- --dry-run
```

Jalankan sekali (berhenti setelah tidak ada order):

```bash
npm run runner
```

Jalankan terus-menerus, mencoba lagi tiap 90 detik sampai batas putaran:

```bash
npm run runner -- --watch
```

Perilaku:

- Runner login ke dashboard memakai `PRSOCIAL_API_KEY` dari `.env`, lalu memanggil proxy Worker. Panggilan langsung ke `api.pr.social` ditolak Cloudflare (error 1010), jadi proxy wajib.
- Profil browser disimpan di `~/.prsocial-ig-profile`, terpisah dari browser harian Anda.
- Runner tidak mengambil follow untuk akun yang belum `confirmed`; like pertama adalah ujian konfirmasi. Bila server memberi post konfirmasi (`/accounts/confirm?post=1`), runner me-like post itu; setelah like dilaporkan, runner menunggu hasil cek server sampai `confirmed` atau `failed`. `post=1` adalah permintaan tulis yang membuka jendela like 30 menit (`until`). Terukur 2026-12-15: setelah jendela itu lewat tanpa like, server sendiri memindahkan `waiting` ke `failed` dengan `how: like_task` dan mengosongkan `post_url` serta `until`; `failed` lalu menetap (terukur berhari-hari) tanpa field durasi maupun alasan. Runner meminta ulang `post=1` untuk akun `failed` di setiap putaran, dan pemulihan hanya terjadi bila server membalas jendela baru yang lalu di-like runner. Akun `failed` tetap menerima order like, karena hanya follow yang dibatasi `confirmed`. Runner tetap menyegarkan jendela `waiting` yang `until`-nya sudah lewat, sekali per proses, tepat sebelum like dicoba di proses yang sama, sehingga jendela baru tidak pernah dibuka tanpa like. Bila like gagal atau halaman tidak bisa dibuka, proses itu tidak menyegarkan lagi. Jalur penyegaran ini baru diuji unit test dan belum pernah teramati menyala ke server hidup.
- Runner melewati slot akun untuk sementara bila server menolak dengan `account_check_pending`, `account_check_failed`, atau `account_not_linked`.
- Order yang gagal dikerjakan dilepas dengan `/ignore` supaya tidak menahan akun. Order yang berhasil dilaporkan dengan `/report`.
- Jeda antar-order mengikuti kolom `delay` layanan (15 detik).
- Batas order per run: `PRSOCIAL_MAX_ORDERS` (default 25; `0` berarti tanpa batas).
- `--dry-run` hanya membaca layanan dan akun, tidak mengambil order.
- `--watch` mengulang putaran tiap `PRSOCIAL_WATCH_DELAY` detik (default 90) sampai `PRSOCIAL_WATCH_CYCLES` putaran (default 20; `0` berarti tanpa batas). Chromium dibuka hanya saat ada aksi lalu ditutup, jadi crash satu order tidak mematikan run dan memori tidak menumpuk. Saat server menjawab `flood`/`account_limit`/`account_paused`, runner menunggu `retry_after` (maks 120 detik) lalu lanjut.
- Putaran `--watch` yang gagal tidak menghentikan run: runner menulis `Putaran N gagal: ...` lalu menunggu backoff seperti biasa. Sesi Instagram yang mati dikecualikan: run berhenti dan meminta `--login`.
- Setiap baris log juga ditulis ke berkas di `PRSOCIAL_LOG_DIR` (default `~/.prsocial-logs`), nama `run-YYYYMMDD-HHMMSS.log`, tiap baris berstempel ISO, dan path-nya dicetak sekali sebagai `Log run: <path>`. Hanya 30 berkas terbaru yang disimpan; yang lebih lama dihapus saat berkas log run dibuat. Bila berkas gagal dibuat, runner lanjut ke stdout saja.
- `empty` berarti server tidak punya order untuk akun itu saat ini, bukan error; jalankan `--watch` atau coba lagi nanti.
- `PRSOCIAL_DELAY_MULT` (default 2) mengalikan jeda layanan antar-order; `PRSOCIAL_JITTER_MS` (default 8000) menambah jeda acak. Ini pacing sopan terhadap rate limit, bukan teknik menghindari deteksi.
- `PRSOCIAL_HEADLESS=0` memaksa jendela browser terlihat saat run; default headless agar stabil di X11.
- Runner membaca username Instagram yang login dan hanya mengerjakan order untuk akun itu. Order untuk akun lain dilepas dengan `/ignore`, karena aksi dari akun yang salah tidak dibayar.
- Mode default `single` (`PRSOCIAL_MODE=batch` untuk batch). Dokumen PR.SOCIAL: `empty` pada `/getOrder` hanya mengunci akun itu, sedangkan `empty` pada `/getOrders` mengunci seluruh key.
- Jurnal lokal JSONL di `~/.prsocial-journal.jsonl` (bisa diubah lewat `PRSOCIAL_JOURNAL`). Aksi yang sudah dieksekusi dicatat sebelum `/report`, dan order yang tercatat `executed` tanpa `reported` akan disebutkan sekali di awal run berikutnya. Record `released` juga membawa `target` dan `target_type` bila diketahui, sehingga order yang dilepas bisa dilacak ke profil atau post penyebabnya. Jurnal dipadatkan ke 500 baris terakhir bila melewati 2000 baris.
- Klasifikasi kegagalan Instagram: bila tombol Follow atau Like tidak ditemukan, runner membaca URL dan teks halaman untuk membedakan `session_expired`, `checkpoint`, `captcha`, dan `rate_limited`, lalu memakai penanda halaman profil untuk kode pelepasan `profile_private`, `profile_not_found`, atau `profile_scope_missing`. Status yang sudah final dilepas dengan kode `already_following` atau `follow_requested` tanpa klik. Untuk tiga kode pertama, order TIDAK dilepas dan run berhenti dengan instruksi menjalankan `--login`. Untuk kode lain, order tetap dilepas seperti sebelumnya.
- Deteksi status follow dan like memakai konstanta `FOLLOW_LABELS` dan `LIKE_LABELS`: label Inggris dan Indonesia (`Ikuti`, `Mengikuti`, `Diminta`, `Suka`, `Batal suka`, `Tidak suka`) plus Spanyol dan Portugis, dicocokkan ke teks tombol maupun `aria-label` dengan awalan bukan sama persis, karena teks tombol ikut memuat nama ikonnya. Sebelumnya halaman berbahasa Indonesia terbaca sebagai tombol tidak ditemukan dan ordernya dilepas tanpa aksi.
- Pencarian tombol dibatasi scope yang lebih sempit dari halaman: follow hanya dari baris aksi profil (container terdalam yang memuat kontrol pesan `Message`/`Email`/`Pesan` atau `Similar accounts` bersama kontrol follow), bukan seluruh `<header>`, karena carousel akun rekomendasi kini berada DI DALAM header (terukur pada halaman hidup: header profil `@instagram` berisi 21 tombol termasuk `Similar accounts` dan chevron `Next`). `Similar accounts` ikut menjadi penanda karena sebagian profil publik tidak merender tombol `Message`; profil private hanya punya `Follow` sehingga tetap tidak dianggap punya baris aksi. Like hanya dari action bar post (container yang memuat kontrol `Like`/`Unlike` dan `Share`; tombol `Comment` tidak selalu dirender), bukan `<article>`: di halaman post hidup tidak ada elemen `article` sama sekali dan tombol `Like` 16x16 milik komentar muncul lebih dulu di DOM, jadi scope lebar akan mengklik komentar. Tombol di luar scope tidak pernah menyatakan sudah follow atau sudah like dan tidak pernah dipilih untuk diklik, karena tombol akun rekomendasi dan tombol suka komentar pernah membuat status salah baca, termasuk melepas like pada post yang sudah di-like. Kalau container scope tidak ditemukan, runner tidak mengklik tombol apa pun: ordernya dilepas tanpa aksi (aman dan bisa diulang), bukan klik pada tombol sembarang. Container dikenali dari label penanda (`COMMENT_LABELS`, `SHARE_LABELS`, `MESSAGE_LABELS`, `SIMILAR_LABELS`) dan scope ini sudah diverifikasi terhadap halaman hidup lewat probe baca saja; `pickFollow` juga menolak tombol berlabel `Following`/`Mengikuti`/`Diminta` walau pemanggil lupa memeriksa status. `parseTarget` menerima bentuk tautan grid `/<username>/p/<shortcode>/` (juga `/reel/` dan `/tv/` di posisi mana pun); sebelumnya bentuk itu terbaca profil sehingga order like dijalankan sebagai follow.
- Kegagalan sesudah klik sudah membawa `code` hasil klasifikasi. `session_expired`, `checkpoint`, dan `captcha` yang muncul tepat sesudah klik menghentikan run dan ordernya dibiarkan, bukan dilepas. Sebelumnya sesi yang mati tengah klik terus melepas order sampai akun di-rest server.
- Sebelum menyatakan aksi gagal, runner memuat ulang halaman sekali, dan hanya bila klasifikasinya `unknown`.

Catatan API PR.SOCIAL (diukur 2026-12-11):

- `POST /accounts/add` dengan `country` **huruf besar** (`"ID"`, `"US"`) menjawab `server_error`. Huruf kecil (`"id"`) diterima. Ini bug validasi di server mereka.
- `GET /accounts/confirm?post=1` menjawab `confirm_unavailable` saat tidak ada post konfirmasi tersedia.
- `available` di `/services` adalah jumlah order terbuka global, bukan jumlah yang akan ditawarkan ke akun Anda. `empty` dengan `available > 0` normal: order bisa sudah pernah dikerjakan akun itu, sudah member, beda negara, atau di-ignore dalam 24 jam terakhir.

Variabel opsional: `PRSOCIAL_DASHBOARD` (default `https://prsocial-dashboard.maceng.workers.dev`), `PRSOCIAL_PROFILE`, `CHROME_PATH`, `PRSOCIAL_MAX_ORDERS`, `PRSOCIAL_JOURNAL`, `PRSOCIAL_LOG_DIR` (default `~/.prsocial-logs`), `PRSOCIAL_WATCH_CYCLES` (`0` berarti tanpa batas).

## Bridge lokal (kontrol runner dari dashboard)

Bridge menghubungkan tombol start/stop di dashboard Worker dengan `runner.mjs` di komputer ini. Bridge hanya melakukan polling keluar ke Worker (`POST /bridge/poll`), jadi tidak ada port masuk yang dibuka di komputer.

Jalankan di terminal lain:

```bash
node bridge.mjs
```

atau:

```bash
npm run bridge
```

Bridge membaca `.env` seperti `server.ts` dan memakai `PRSOCIAL_API_KEY` untuk autentikasi ke Worker. Worker harus sudah di-deploy ulang (`npm run deploy`) karena endpoint bridge memakai Durable Object `BridgeState` dengan binding `BRIDGE`.

Cara pakai:

- Buka dashboard, buka panel **Runner lokal**, pilih satu akun atau **Semua akun aktif**, lalu tekan **Mulai runner lokal**. Satu akun berjalan dengan `--watch`. Mode semua akun berjalan **sequential**: bridge menjalankan satu pass runner per akun secara bergantian (default 1 order per giliran), berhenti sebentar, lalu lanjut ke akun berikutnya dan mengulang. Hanya satu Chromium aktif pada satu waktu.
- Profil browser akun harus sudah ada di `~/.prsocial-ig-<username>`. Login sekali dengan `npm run runner -- --login` atau `--auto-login` sebelum start dari bridge. Pada mode satu akun, profil yang belum ada dilaporkan sebagai error tanpa menjalankan runner; pada mode semua akun, akun tanpa profil dilewati dan dicatat di log selama masih ada akun lain yang siap.
- Tekan **Hentikan runner** untuk mengirim SIGTERM ke grup proses runner. Bila belum berhenti dalam 8 detik, bridge mengirim SIGKILL. Pada mode semua akun, stop membatalkan giliran berikutnya dan menghentikan proses yang sedang aktif.
- Bridge mencatat PID di `~/.prsocial-bridge.pid` supaya dua instance tidak berjalan bersamaan, dan membersihkan proses anak saat `Ctrl+C` atau SIGTERM.
- Log runner (40 baris terakhir) dan status proses tampil di panel **Runner lokal** dashboard.

Variabel bridge:

- `PRSOCIAL_BRIDGE_POLL_MS` (default 3000): jeda polling ke Worker.
- `PRSOCIAL_BRIDGE_RUNNER`: path lain ke `runner.mjs` (default `runner.mjs` di folder yang sama dengan `bridge.mjs`).
- `PRSOCIAL_BRIDGE_ACCOUNT_PAUSE_MS` (default 1000): jeda antar-giliran akun pada mode semua akun. Mode satu akun tetap memakai jeda internal runner.
- `PRSOCIAL_DASHBOARD` (default `https://prsocial-dashboard.maceng.workers.dev`): URL Worker tujuan polling.

Proses runner yang dijalankan bridge mewarisi environment bridge dengan `PRSOCIAL_PROFILE=~/.prsocial-ig-<username>`, `PRSOCIAL_DASHBOARD`, serta default `PRSOCIAL_WATCH_CYCLES=0`, `PRSOCIAL_MAX_ORDERS=0`, dan `PRSOCIAL_HEADLESS=0` (jendela browser terlihat) bila variabel itu belum diatur. Pada mode semua akun, tiap giliran memakai `PRSOCIAL_MAX_ORDERS=1` dan `PRSOCIAL_WAIT_REST=0` agar satu akun tidak menahan akun lain. Peringatan Terms of Service Instagram di bagian runner tetap berlaku untuk semua run yang dimulai dari bridge.
