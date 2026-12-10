# DESIGN.md: PR.SOCIAL Dashboard

## Tujuan

Dashboard ini alat kerja harian untuk ambil order, kerjakan tugas di Instagram, dan lapor hasil. Tampilan harus bantu Anda selesai cepat. Tampilan tidak boleh rebut perhatian.

## Arah utama

Pemilik meminta redesign mengikuti referensi linkedin.com. Arah visual terukur dari halaman tamu LinkedIn pada 10 Desember 2026 itu sekarang menggantikan arah gelap sebelumnya. Isi dan fungsi dashboard tidak berubah: order aktif dan sisa waktunya tetap fokus utama.

Batas penyalinan: yang diambil adalah sistem visual terukur (warna, spasi, radius, ukuran huruf) dan tumpukan font sistem yang memang dipakai LinkedIn. Logo, aset gambar, teks, dan font proprietor LinkedIn tidak disalin, karena izin pemilik proyek tidak memindahkan hak pihak ketiga. Merek di halaman ini tetap PR.SOCIAL.

## Token terukur dari referensi

Sumber: computed style halaman https://www.linkedin.com/ (halaman tamu, viewport 1365px), diukur langsung di browser.

| Token | Nilai terukur | Dipakai sebagai |
| --- | --- | --- |
| Latar halaman | rgb(244, 242, 238) | `--bg: #f4f2ee` |
| Teks utama | rgba(0, 0, 0, 0.9), 14px/17.5px | `--text: #191919`, badan 14px |
| Teks sekunder | rgba(0, 0, 0, 0.75) untuk navigasi, 12px untuk label kecil | `--muted: #595959`, label 12px |
| Biru primer | rgb(10, 102, 194), tombol radius 24px tinggi 48px | `--accent: #0a66c2`, tombol pill |
| Header | tinggi 52px | Topbar putih setinggi 52px |
| Judul kartu | 16px/20px, bobot 600 (h3 terukur) | Judul section 16px/600 |
| Angka besar | 24px/27px (h2 terukur) | Statistik ringkasan 24px/600 |
| Font | system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, dst. | Tumpukan yang sama, tanpa unduhan font |

Nilai turunan yang tidak terukur langsung, dicatat apa adanya: kartu putih radius 8px dengan garis tepi rgba(0, 0, 0, 0.08), kontainer lebar 1128px, dan keadaan hover biru yang lebih gelap. Ketiganya turunan dari sistem referensi yang sama dan bisa dikoreksi bila pengukuran berikutnya berbeda.

## Dials

Dial: ENERGY 1 / RHYTHM 1 / MOTION 1

- ENERGY 1: sapaan visual pelan. Latar krem terang dan kartu putih yang tenang, biru hanya untuk aksi utama.
- RHYTHM 1: bagian seragam. Kartu dan tabel pakai urutan sama supaya mata cepat menemukan tombol dan angka.
- MOTION 1: hanya perubahan saat hover dan fokus, ditambah loader di awal muat dan latar WebGL di age-gate. Timer bergerak tiap detik karena itu info waktu, bukan animasi dekoratif.

## Warna dan huruf

- Latar krem terang #f4f2ee dan panel putih. Alasan: mengikuti latar terukur referensi, dan angka tetap mudah dibaca di layar yang dipakai lama.
- Biru #0a66c2 hanya untuk aksi utama, tautan, dan fokus keyboard. Alasan: satu aksen cukup, sama seperti referensi.
- Hijau, merah, kuning hanya untuk status: berhasil, gagal, menunggu. Alasan: warna status harus langsung dimengerti. Warna status oranye lama digantikan biru primer.
- Huruf sistem bawaan perangkat sesuai tumpukan terukur referensi. Alasan: dashboard lokal ini tidak butuh unduhan font, dan teks terbaca persis seperti di perangkat pengguna.

## Elemen dari referensi

- Topbar: putih, 52px, logo di kiri, navigasi ringkas ke bagian halaman, status kesehatan API di kanan. Alasan: referensi menaruh identitas dan aksi global di bar atas yang selalu terlihat.
- Loader: garis biru di tepi atas saat halaman dimuat, selesai penuh lalu hilang saat load tuntas. Alasan: memberi tanda proses tanpa menutup konten lebih lama dari yang perlu.
- Age-gate: layar konfirmasi 18+ sekali per browser, disimpan di localStorage. Alasan: permintaan pemilik mengikuti pola referensi, dan konfirmasi hanya ditanya sekali.
- WebGL: latar geser biru lembut hanya di dalam kartu age-gate. Alasan: permintaan pemilik; area kerja dashboard tetap diam. Gerakan berhenti bila pengguna memilih reduced motion.

## Aturan pakai

- Setiap tombol punya tinggi minimum 44px.
- Fokus keyboard selalu terlihat dengan garis tebal.
- Tiap data punya keadaan kosong, memuat, dan error.
- Teks dilarang pakai em dash. Pakai koma, titik dua, atau titik.
