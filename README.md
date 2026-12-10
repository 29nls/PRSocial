# PRSocial Dashboard

Dashboard lokal untuk PR.SOCIAL Worker API. Dashboard ini membantu Anda:

- Melihat kesehatan API dan layanan yang tersedia.
- Mengaitkan akun Instagram.
- Mengambil order like atau follow.
- Mengerjakan dan melaporkan order.
- Memantau status akun dan laporan.
- Menjalankan mode semi-otomatis: dashboard mengambil order berikutnya, tetapi Anda tetap mengerjakan order di Instagram dan menekan tombol selesai sendiri.

Dashboard berjalan hanya di komputer Anda sendiri. Dashboard tidak dapat diakses dari komputer lain.

## Cara jalan

### Syarat

- [Bun](https://bun.sh/) sudah terpasang.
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

Jangan tulis key asli di README, `index.html`, atau file lain. Jangan commit file `.env`. File `.env` sudah ada di `.gitignore`.

Cara isi `.env.example` untuk orang lain atau contoh aman:

```env
PRSOCIAL_API_KEY=prsa_ganti_dengan_key_anda
```

Bagian topic ini hanya contoh. Isi key asli hanya di file `.env` lokal Anda.

### 2. Jalankan server

```bash
bun run start
```

atau:

```bash
bun run dev
```

Keduanya menjalankan perintah yang sama: `bun run server.ts`.

### 3. Buka dashboard

Buka alamat ini di browser:

```text
http://127.0.0.1:3000/
```

Hentikan server dengan `Ctrl+C` di terminal.

## Isi file utama

| File | Guna |
|---|---|
| `index.html` | Halaman dashboard. Semua tombol, logika order, mode otomatis, timer, catatan penghasilan lokal, dan notifikasi browser ada di sini. Browser meminta data lewat server lokal. Browser tidak pernah melihat API key. |
| `server.ts` | Server proxy lokal. Server meneruskan permintaan browser ke `https://api.pr.social/api/v1`. Server menambahkan API key dari environment variable. Server hanya berjalan di `127.0.0.1:3000`. |
| `package.json` | Nama proyek dan perintah jalan: `bun run start` dan `bun run dev`. |
| `.env` | Key asli Anda. File ini hanya untuk komputer Anda. Jangan bagikan dan jangan commit. |
| `.env.example` | Contoh isi `.env` yang aman dibagikan. Isi file ini hanya contoh, bukan key asli. |
| `.gitignore` | Daftar file yang Git abaikan: `.env` dan `node_modules/`. |
| `README.md` | Penjelasan proyek ini. |

## Cara kerja singkat

1. Browser membuka `index.html` dari server lokal.
2. Browser memanggil alamat lokal seperti `/api/v1/services`.
3. `server.ts` meneruskan panggilan itu ke PR.SOCIAL Worker API.
4. `server.ts` menambahkan `PRSOCIAL_API_KEY` dari file `.env`.
5. Browser tidak melihat key. Browser hanya menerima hasil dari server lokal.

API percaya hanya browser dari `https://pr.social`. API menolak panggilan langsung dari `localhost`. Karena itu proxy lokal di `server.ts` perlu ada.

## Keamanan

- Simpan key hanya di `.env`.
- Jangan tulis key di `index.html`.
- Jangan tulis key di README.
- Jangan commit file `.env`.
- Jalankan dashboard hanya di `127.0.0.1`.
- Jika key bocor, buat key baru di PR.SOCIAL dan ganti isi `.env`.

## Catatan data lokal

Browser menyimpan data berikut di `localStorage`:

- `prsocial.assignments` — order yang sedang aktif. Order yang sudah lewat batas waktu dibuang saat halaman dimuat ulang.
- `prsocial.auto` — keadaan mode otomatis, supaya mode dapat dilanjutkan setelah halaman dimuat ulang.
- `prsocial.earnings` — catatan penghasilan lokal. Catatan ini hanya perkiraan dari laporan yang diterima server. Catatan ini bukan saldo resmi PR.SOCIAL.

Data ini hanya ada di browser Anda. Data ini tidak dikirim ke server lain.
