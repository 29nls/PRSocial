// Self-check runner: node --test runner.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, canTakeFollow, classifyFailure, journalLine, parseJournalRecords, parseWatchCycles, logFileName, oldLogsToDelete, followState, likeState, pickFollow, pickLike, pickFollowScope, pickLikeScope, followFailureCode, actionFailureCode, earlyFollowOutcome, profilePageMarkers, PROFILE_PAGE_MARKERS, FOLLOW_LABELS, LIKE_LABELS } from './runner.mjs';

test('profil Instagram dikenali', () => {
  assert.deepEqual(parseTarget('https://www.instagram.com/hujansegerareda/'), { type: 'profile', target: 'hujansegerareda' });
  assert.deepEqual(parseTarget('https://instagram.com/realmaceng'), { type: 'profile', target: 'realmaceng' });
});

test('post Instagram dikenali', () => {
  assert.deepEqual(parseTarget('https://www.instagram.com/p/Cabc123/'), { type: 'post', target: 'Cabc123' });
  assert.deepEqual(parseTarget('https://www.instagram.com/reel/XyZ_9/'), { type: 'post', target: 'XyZ_9' });
});

test('post dengan awalan username dikenali sebagai post, bukan profil', () => {
  // Tautan grid profil memakai bentuk /<username>/p/<shortcode>/ (terukur di
  // halaman hidup). Dulu bentuk ini terbaca profil, jadi order like dijalankan
  // sebagai follow ke akun itu.
  assert.deepEqual(parseTarget('https://www.instagram.com/hitam_20_00/p/DgIvIgzIgf5/'), { type: 'post', target: 'DgIvIgzIgf5' });
  assert.deepEqual(parseTarget('https://www.instagram.com/hitam_20_00/reel/AbC123/'), { type: 'post', target: 'AbC123' });
  // Profil dengan awalan username tetap profil.
  assert.deepEqual(parseTarget('https://www.instagram.com/hitam_20_00/'), { type: 'profile', target: 'hitam_20_00' });
  // /p/ tanpa shortcode tetap bukan post, dengan atau tanpa awalan username.
  assert.equal(parseTarget('https://www.instagram.com/p/'), null);
  assert.equal(parseTarget('https://www.instagram.com/hitam_20_00/p/'), null);
});

test('domain lain dan URL rusak ditolak', () => {
  assert.equal(parseTarget('https://evil.example/instagram.com/p/x'), null);
  assert.equal(parseTarget('https://instagram.com.evil.example/p/x'), null);
  assert.equal(parseTarget('bukan url'), null);
  assert.equal(parseTarget('https://www.instagram.com/'), null);
});

test('post tanpa shortcode dan segmen khusus Instagram ditolak', () => {
  // Dulu /p/ menghasilkan {type:'post', target:undefined} sehingga doLike
  // membuka /p/undefined/.
  assert.equal(parseTarget('https://www.instagram.com/p/'), null);
  assert.equal(parseTarget('https://www.instagram.com/reel/'), null);
  assert.equal(parseTarget('https://www.instagram.com/tv/'), null);
  // Segmen khusus bukan username profil.
  assert.equal(parseTarget('https://www.instagram.com/explore/'), null);
  assert.equal(parseTarget('https://www.instagram.com/accounts/login/'), null);
  assert.equal(parseTarget('https://www.instagram.com/stories/hujansegerareda/123456/'), null);
  assert.equal(parseTarget('https://www.instagram.com/reels/'), null);
});

test('aksi harus cocok dengan tipe target', async () => {
  const { actionFitsTarget } = await import('./runner.mjs');
  assert.equal(actionFitsTarget('follow', { type: 'profile', target: 'x' }), null);
  assert.equal(actionFitsTarget('like', { type: 'post', target: 'abc' }), null);
  assert.match(actionFitsTarget('follow', { type: 'post', target: 'abc' }), /bukan profil/);
  assert.match(actionFitsTarget('like', { type: 'profile', target: 'x' }), /bukan post/);
  assert.match(actionFitsTarget('comment', { type: 'post', target: 'abc' }), /tidak didukung/);
  assert.match(actionFitsTarget('follow', null), /tidak dikenali/);
});

test('hasil /report dibaca sesuai kontrak server', async () => {
  const { readReportResult } = await import('./runner.mjs');
  // Bentuk nyata saat diterima.
  assert.deepEqual(readReportResult({ ok: true, settled: 1, results: [{ order_id: 1, account: 'a', ok: true, status: 'done' }] }),
    { ok: true, status: 'done', error: null });
  // Bentuk nyata saat ditolak: tanpa field ok.
  assert.deepEqual(readReportResult({ ok: true, settled: 0, results: [{ order_id: 1, account: 'a', error: 'order_not_taken' }] }),
    { ok: false, status: 'done', error: 'order_not_taken' });
  // Respons kosong atau rusak tidak boleh dianggap sukses.
  assert.equal(readReportResult({}).ok, false);
  assert.equal(readReportResult(null).ok, false);
  assert.equal(readReportResult({ results: [] }).ok, false);
});

test('follow hanya untuk akun yang sudah terkonfirmasi', () => {
  assert.equal(canTakeFollow({ state: 'confirmed' }), true);
  for (const state of ['none', 'waiting', 'checking', 'failed']) {
    assert.equal(canTakeFollow({ state }), false, state);
  }
  assert.equal(canTakeFollow(null), false);
  assert.equal(canTakeFollow(undefined), false);
});

test('klasifikasi kegagalan Instagram', () => {
  // Sesi mati menang paling awal, dari URL login maupun form login.
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/accounts/login/?next=%2Faku%2F', bodyText: '', hasLoginForm: false, hasChallengeText: false }), 'session_expired');
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: '', hasLoginForm: true, hasChallengeText: false }), 'session_expired');
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/accounts/emailsignup/', bodyText: '', hasLoginForm: false, hasChallengeText: false }), 'session_expired');
  // Checkpoint dari URL challenge maupun teks peringatan di halaman.
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/challenge/123/', bodyText: '', hasLoginForm: false, hasChallengeText: false }), 'checkpoint');
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: 'We detected suspicious activity. Please verify your identity.', hasLoginForm: false, hasChallengeText: true }), 'checkpoint');
  // Captcha dan batas laju dibaca dari teks halaman.
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: 'Please solve the captcha to continue', hasLoginForm: false, hasChallengeText: false }), 'captcha');
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: 'Action blocked. Try again later.', hasLoginForm: false, hasChallengeText: false }), 'rate_limited');
  // Halaman biasa tanpa tanda di atas jatuh ke unknown: caller memetakannya ke
  // profile_scope_missing bila tombol memang tidak ditemukan.
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: 'Profil publik biasa', hasLoginForm: false, hasChallengeText: false }), 'unknown');
  assert.equal(classifyFailure({}), 'unknown');
});

test('penanda halaman profil memisahkan private, tidak tersedia, dan scope', () => {
  // Wording terukur di halaman hidup: @mohammad110gha memakai "This profile is
  // private". Versi lama "This account is private" tetap dikenali supaya akun
  // lain tidak jatuh ke kode scope.
  assert.equal(followFailureCode({ scopeFound: false, buttons: [], markers: profilePageMarkers('This profile is private') }), 'profile_private');
  assert.equal(followFailureCode({ scopeFound: false, buttons: [], markers: profilePageMarkers('This account is private') }), 'profile_private');
  // Pencocokan tidak peka huruf besar/kecil.
  assert.equal(followFailureCode({ markers: profilePageMarkers('THIS ACCOUNT IS PRIVATE') }), 'profile_private');
  // Halaman tidak tersedia punya kode sendiri, dan menang bila penanda lain ikut.
  assert.equal(followFailureCode({ markers: profilePageMarkers("Sorry, this page isn't available.") }), 'profile_not_found');
  assert.equal(followFailureCode({ markers: { privateProfile: true, unavailable: true } }), 'profile_not_found');
  // Negatif: fragmen ini bisa muncul di bio, caption, atau sidebar profil
  // publik. Body text adalah seluruh halaman, jadi fragmen tidak boleh
  // memutuskan privasi; hasilnya tetap scope yang hilang.
  for (const bio of [
    'budi private account, DM for collab',
    'follow to see their photos',
    'private',
  ]) {
    assert.equal(followFailureCode({ scopeFound: false, buttons: [], markers: profilePageMarkers(bio) }), 'profile_scope_missing', bio);
  }
  // Tanpa penanda: scope yang hilang, bukan tebakan private.
  assert.equal(followFailureCode({ scopeFound: false, buttons: [] }), 'profile_scope_missing');
  assert.equal(followFailureCode(undefined), 'profile_scope_missing');
  // Daftar wording tetap diekspor supaya varian baru cukup satu string, dan
  // fragmen lama tidak boleh kembali.
  assert.ok(PROFILE_PAGE_MARKERS.privateProfile.includes('this profile is private'));
  assert.ok(PROFILE_PAGE_MARKERS.unavailable.includes("sorry, this page isn't available"));
  assert.ok(!PROFILE_PAGE_MARKERS.privateProfile.includes('private account'));
  assert.ok(!PROFILE_PAGE_MARKERS.privateProfile.includes('follow to see their photos'));
  // Pelepasan tidak berubah bentuk: status tetap missing dan tidak ada target
  // klik, jadi Follow tidak pernah diklik di profil private.
  const snap = { scopeFound: false, buttons: [], markers: { privateProfile: true } };
  assert.equal(followState(snap), 'missing');
  assert.equal(pickFollow(snap.buttons), null);
});

test('klasifikasi sesi mati menang atas penanda profil private', () => {
  const privateSnap = { scopeFound: false, buttons: [], markers: { privateProfile: true } };
  // Sesi mati, checkpoint, dan captcha tetap menang: halaman login juga bisa
  // memuat kata private, tapi tindakan yang benar adalah berhenti dan login.
  assert.equal(actionFailureCode('session_expired', privateSnap), 'session_expired');
  assert.equal(actionFailureCode('checkpoint', privateSnap), 'checkpoint');
  assert.equal(actionFailureCode('captcha', privateSnap), 'captcha');
  assert.equal(actionFailureCode('unknown', privateSnap), 'profile_private');
  // Tanpa klasifikasi dan tanpa penanda tetap jujur: scope yang hilang.
  assert.equal(actionFailureCode('unknown', { scopeFound: false, buttons: [] }), 'profile_scope_missing');
});

test('jalur like memakai resolver yang sama tanpa kehilangan prioritas', () => {
  // readLikeSnapshot juga membawa markers: post akun private dialihkan ke gate
  // profil, jadi kode private berlaku di jalur like juga.
  assert.equal(actionFailureCode('unknown', { markers: { privateProfile: true } }), 'profile_private');
  // Klasifikasi nyata tetap menang di jalur like.
  assert.equal(actionFailureCode('checkpoint', { markers: { privateProfile: true } }), 'checkpoint');
});

test('pelepasan awal follow membawa kode stabil, bukan teks note', () => {
  assert.deepEqual(earlyFollowOutcome('already'), {
    ok: false,
    already: true,
    note: 'sudah follow sebelum order ini, tidak ada aksi',
    code: 'already_following',
  });
  assert.deepEqual(earlyFollowOutcome('requested'), {
    ok: false,
    already: true,
    note: 'permintaan follow sudah terkirim sebelumnya, tidak ada aksi',
    code: 'follow_requested',
  });
  // State yang masih butuh aksi bukan urusan helper ini.
  assert.equal(earlyFollowOutcome('follow'), null);
  assert.equal(earlyFollowOutcome('missing'), null);
});

test('label follow bahasa Inggris dan Indonesia dikenali', () => {
  for (const text of ['Follow', 'Follow back', 'Ikuti', 'Ikuti balik']) {
    assert.equal(followState({ buttons: [{ text, ariaLabel: '', inHeader: true }] }), 'follow', text);
  }
  for (const text of ['Following', 'Mengikuti']) {
    assert.equal(followState({ buttons: [{ text, ariaLabel: '', inHeader: true }] }), 'already', text);
  }
  // "following" juga berawalan "follow": urutan pemeriksaan tidak boleh tertukar.
  assert.equal(followState({ buttons: [{ text: 'FollowingDown chevron icon', ariaLabel: '', inHeader: true }] }), 'already');
  for (const text of ['Requested', 'Diminta']) {
    assert.equal(followState({ buttons: [{ text, ariaLabel: '', inHeader: true }] }), 'requested', text);
  }
});

test('label like bahasa Inggris dan Indonesia dikenali', () => {
  for (const ariaLabel of ['Like', 'Suka']) {
    assert.equal(likeState({ buttons: [{ ariaLabel, pressed: false, inArticle: true }] }), 'like', ariaLabel);
  }
  for (const ariaLabel of ['Unlike', 'Batal suka', 'Tidak suka']) {
    assert.equal(likeState({ buttons: [{ ariaLabel, pressed: false, inArticle: true }] }), 'already', ariaLabel);
  }
  // aria-pressed membaca status tekan tanpa bergantung bahasa label.
  assert.equal(likeState({ buttons: [{ ariaLabel: '', pressed: true, inArticle: true }] }), 'already');
});

test('tombol tanpa teks dibaca dari aria-label', () => {
  assert.equal(followState({ buttons: [{ text: '', ariaLabel: 'Following', inHeader: true }] }), 'already');
  assert.equal(followState({ buttons: [{ text: '   ', ariaLabel: 'Ikuti', inHeader: true }] }), 'follow');
  assert.equal(followState({ buttons: [{ text: '', ariaLabel: 'Diminta', inHeader: true }] }), 'requested');
  assert.equal(likeState({ buttons: [{ ariaLabel: 'Suka', pressed: false, inArticle: true }] }), 'like');
});

test('snapshot kosong berarti tombolnya tidak ada', () => {
  assert.equal(followState({ buttons: [] }), 'missing');
  assert.equal(followState({}), 'missing');
  assert.equal(followState(undefined), 'missing');
  assert.equal(likeState({ buttons: [] }), 'missing');
  assert.equal(likeState(undefined), 'missing');
});

test('tombol follow di luar header tidak pernah menyatakan sudah follow', () => {
  // Dulu tombol "Following" milik akun rekomendasi membuat profil yang belum
  // di-follow terbaca sudah, lalu ordernya dilepas tanpa aksi.
  assert.equal(followState({ buttons: [{ text: 'Following', ariaLabel: '', inHeader: false }] }), 'missing');
  assert.equal(followState({ buttons: [{ text: 'Diminta', ariaLabel: '', inHeader: false }] }), 'missing');
  // Tombol header menang atas apa pun di luar header.
  assert.equal(followState({
    buttons: [
      { text: 'Mengikuti', ariaLabel: '', inHeader: true },
      { text: 'Follow', ariaLabel: '', inHeader: false },
    ],
  }), 'already');
  // Tombol header "Diminta" (permintaan ke akun private) punya hasil sendiri.
  assert.equal(followState({ buttons: [{ text: 'Diminta', ariaLabel: '', inHeader: true }] }), 'requested');
});

test('tombol like di luar artikel post tidak menyatakan sudah like', () => {
  // Post yang sudah di-like: statusnya hanya boleh dari dalam artikel post.
  assert.equal(likeState({ buttons: [{ ariaLabel: 'Unlike', pressed: false, inArticle: true }] }), 'already');
  // Tombol suka komentar atau post rekomendasi tidak boleh memutuskan apa pun.
  assert.equal(likeState({ buttons: [{ ariaLabel: 'Unlike', pressed: false, inArticle: false }] }), 'missing');
  assert.equal(likeState({ buttons: [{ ariaLabel: 'Like', pressed: true, inArticle: false }] }), 'missing');
  // Kalau aria-pressed tidak ada, label Suka yang menentukan.
  assert.equal(likeState({ buttons: [{ ariaLabel: 'Suka', pressed: false, inArticle: true }] }), 'like');
});

test('scope tidak ditemukan berarti status missing, bukan tebakan', () => {
  // Header atau artikel tidak ada di halaman. Tombol yang kebetulan berlabel
  // sama tidak boleh dipakai memutuskan status, walau penanda scope-nya true.
  assert.equal(followState({ scopeFound: false, buttons: [{ text: 'Follow', ariaLabel: '', inHeader: false }] }), 'missing');
  assert.equal(followState({ scopeFound: false, buttons: [{ text: 'Following', ariaLabel: '', inHeader: true }] }), 'missing');
  assert.equal(likeState({ scopeFound: false, buttons: [{ ariaLabel: 'Like', pressed: false, inArticle: false }] }), 'missing');
  assert.equal(likeState({ scopeFound: false, buttons: [{ ariaLabel: 'Unlike', pressed: false, inArticle: true }] }), 'missing');
});

test('tombol di luar scope tidak pernah dipilih untuk diklik', () => {
  // Follow di luar header: status missing dan tidak ada target klik. Dulu
  // fallback ke tombol pertama di halaman dan men-follow akun rekomendasi.
  assert.equal(followState({ scopeFound: true, buttons: [{ text: 'Follow', ariaLabel: '', inHeader: false }] }), 'missing');
  assert.equal(pickFollow([{ text: 'Follow', ariaLabel: '', inHeader: false }]), null);
  // Like di luar artikel: tombol suka komentar tidak boleh jadi target.
  assert.equal(likeState({ scopeFound: true, buttons: [{ ariaLabel: 'Unlike', pressed: false, inArticle: false }] }), 'missing');
  assert.equal(likeState({ scopeFound: true, buttons: [{ ariaLabel: 'Like', pressed: false, inArticle: false }] }), 'missing');
  assert.equal(pickLike([{ ariaLabel: 'Unlike', pressed: false, inArticle: false }]), null);
  assert.equal(pickLike([{ ariaLabel: 'Like', pressed: false, inArticle: false }]), null);
  // Tombol header tetap menang walau ada Follow lain di luar scope.
  const header = { text: 'Follow', ariaLabel: '', inHeader: true };
  assert.equal(pickFollow([{ text: 'Follow', ariaLabel: '', inHeader: false }, header]), header);
});

test('pickFollow tidak pernah memilih tombol yang sudah Following atau Diminta', () => {
  // "following".startsWith("follow"): pencocokan awalan saja membuat tombol
  // unfollow ikut terpilih. Di halaman hidup ini terjadi pada profil yang sudah
  // di-follow (label "FollowingDown chevron icon").
  assert.equal(pickFollow([{ text: 'FollowingDown chevron icon', ariaLabel: 'Down chevron icon', inScope: true }]), null);
  assert.equal(pickFollow([{ text: 'Mengikuti', ariaLabel: '', inScope: true }]), null);
  assert.equal(pickFollow([{ text: 'Diminta', ariaLabel: '', inScope: true }]), null);
  // Penjaga berlaku walau tombol Follow asli ada di daftar yang sama.
  const follow = { text: 'Follow', ariaLabel: '', inScope: true };
  assert.equal(pickFollow([{ text: 'Mengikuti', ariaLabel: '', inScope: true }, follow]), follow);
});

test('container scope: yang terdalam dipilih, bukan header atau main', () => {
  // Header memuat Message+Following dan baris aksi di dalamnya memuat pasangan
  // yang sama; yang dipakai harus baris aksi (kedalaman terbesar).
  assert.equal(pickFollowScope([
    { index: 0, depth: 5, labels: ['Following', 'Message'] },
    { index: 1, depth: 9, labels: ['Following', 'Message'] },
  ]), 1);
  // Action bar post: Like 16x16 milik komentar tidak satu container dengan
  // Share, jadi hanya bar yang memuat Comment+Share yang terpilih.
  assert.equal(pickLikeScope([
    { index: 0, depth: 6, labels: ['Comment', 'Reply', 'Like'] },
    { index: 1, depth: 8, labels: ['Like', 'Comment', 'Repost', 'Share post by hitam_20_00'] },
  ]), 1);
  // Tidak ada container yang memuat pasangan penanda berarti tidak ada scope.
  assert.equal(pickLikeScope([{ index: 0, depth: 4, labels: ['Like', 'Comment'] }]), null);
  assert.equal(pickFollowScope([{ index: 0, depth: 4, labels: ['Following'] }]), null);
  assert.equal(pickFollowScope([]), null);
});

test('tombol like yang sudah pressed tidak pernah dipilih', () => {
  // Mengklik tombol pressed justru melepas like post target.
  assert.equal(pickLike([{ ariaLabel: 'Unlike', pressed: true, inArticle: true }]), null);
  assert.equal(pickLike([{ ariaLabel: 'Like', pressed: true, inArticle: true }]), null);
  const target = { ariaLabel: 'Like', pressed: false, inArticle: true };
  assert.equal(pickLike([{ ariaLabel: 'Unlike', pressed: true, inArticle: true }, target]), target);
});

test('daftar label ikut diekspor dan memuat label Indonesia', () => {
  for (const label of ['follow', 'ikuti', 'mengikuti', 'diminta']) {
    assert.ok([...FOLLOW_LABELS.already, ...FOLLOW_LABELS.requested, ...FOLLOW_LABELS.follow].includes(label), label);
  }
  for (const label of ['like', 'unlike', 'suka']) {
    assert.ok([...LIKE_LABELS.already, ...LIKE_LABELS.like].includes(label), label);
  }
});

test('jurnal roundtrip dan baris rusak dilewati', () => {
  const pertama = { ts: '2026-01-01T00:00:00.000Z', order_id: 7, account: 'aku', action: 'follow', target: 'target', target_type: 'profile', state: 'executed' };
  const kedua = { ts: '2026-01-01T00:00:05.000Z', order_id: 7, account: 'aku', state: 'reported', status: 'done' };
  assert.equal(journalLine(pertama), JSON.stringify(pertama) + '\n');
  assert.deepEqual(parseJournalRecords(journalLine(pertama) + journalLine(kedua)), [pertama, kedua]);
  // Baris rusak dan kosong dilewati, record valid tetap terbaca.
  assert.deepEqual(parseJournalRecords(`${journalLine(pertama)}bukan json {\n\n   \n${journalLine(kedua)}`), [pertama, kedua]);
});

test('jurnal kosong menghasilkan daftar kosong', () => {
  assert.deepEqual(parseJournalRecords(''), []);
  assert.deepEqual(parseJournalRecords('\n\n'), []);
  assert.deepEqual(parseJournalRecords('   \n  '), []);
});

test('backoff tumbuh eksponensial dan berhenti di batas', async () => {
  const { nextBackoff } = await import('./runner.mjs');
  assert.equal(nextBackoff(1, 90000, 600000), 90000);
  assert.equal(nextBackoff(2, 90000, 600000), 180000);
  assert.equal(nextBackoff(3, 90000, 600000), 360000);
  assert.equal(nextBackoff(4, 90000, 600000), 600000); // cap
  assert.equal(nextBackoff(9, 90000, 600000), 600000);
  assert.equal(nextBackoff(0, 90000, 600000), 90000); // dijepit ke 1
});

test('putaran watch: 0 tanpa batas, nilai aneh kembali ke 20', () => {
  assert.equal(parseWatchCycles(0), Infinity);
  assert.equal(parseWatchCycles('0'), Infinity);
  assert.equal(parseWatchCycles(5), 5);
  assert.equal(parseWatchCycles('7'), 7);
  // Tidak diisi sama sekali dan isian rusak sama sama jatuh ke jumlah aman.
  assert.equal(parseWatchCycles(undefined), 20);
  assert.equal(parseWatchCycles('abc'), 20);
  assert.equal(parseWatchCycles(-3), 20);
});

test('nama berkas log run memakai waktu lokal berformat padat', () => {
  // Bug yang dicegah: bulan 0-based bocor ke nama berkas tanpa +1.
  const d = new Date(2026, 0, 5, 7, 8, 9);
  assert.equal(logFileName(d), 'run-20260105-070809.log');
  assert.equal(logFileName(new Date(2026, 11, 31, 23, 59, 59)), 'run-20261231-235959.log');
});

test('rotasi log hanya menghapus run lama sesuai urutan nama', () => {
  const names = ['run-20260101-000000.log', 'run-20260102-000000.log', 'run-20260103-000000.log', 'run-20260104-000000.log', 'notes.txt'];
  // Dua tertua dibuang, berkas asing tidak pernah ikut.
  assert.deepEqual(oldLogsToDelete(names, 2), ['run-20260101-000000.log', 'run-20260102-000000.log']);
  assert.deepEqual(oldLogsToDelete(names, 0), ['run-20260101-000000.log', 'run-20260102-000000.log', 'run-20260103-000000.log', 'run-20260104-000000.log']);
  // Jumlah berkas di bawah batas simpan berarti tidak ada yang dihapus.
  assert.deepEqual(oldLogsToDelete(['run-20260101-000000.log'], 30), []);
  assert.deepEqual(oldLogsToDelete([], 30), []);
  assert.deepEqual(oldLogsToDelete(['notes.txt', 'run-x.log'], 0), []);
});
