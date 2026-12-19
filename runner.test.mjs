// Self-check runner: node --test runner.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickSingleFollowButton } from './runner.mjs';
import { parseTarget, canTakeFollow, classifyFailure, journalLine, parseJournalRecords, releaseRecord, parseWatchCycles, parseMaxOrders, logFileName, oldLogsToDelete, followState, likeState, pickFollow, pickLike, pickFollowScope, pickLikeScope, followFailureCode, actionFailureCode, earlyFollowOutcome, profilePageMarkers, PROFILE_PAGE_MARKERS, FOLLOW_LABELS, LIKE_LABELS, confirmWindowState, shouldRefreshConfirm, settleConfirm, confirmRefreshUsed, LOGIN_FORM_SELECTORS, gatherFailureEvidence, postActionFailure, danglingOrders, parseEnvNumber, sessionAbort, prepareAccount, settledAccountFor, parseIgCredentials, loginOutcome, parseNopechaKey, captchaSolverEnabled, pickCaptchaGridSize, buildRecognitionRequest, parseRecognitionGrid, describeNopechaError, describeFrames, pickChromeBinary, safeUrl, sanitizeBodySnippet } from './runner.mjs';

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

test('parseTarget tidak melempar untuk URL kosong atau bukan string', () => {
  for (const v of [undefined, null, '', '   ', 123]) {
    assert.equal(parseTarget(v), null, `masukan ${JSON.stringify(v)}`);
  }
  // Nilai coercible tidak boleh lolos jadi target palsu lewat toString.
  assert.equal(parseTarget(['https://www.instagram.com/hitam_20_00/']), null);
  // URL sah tetap terbaca seperti sebelumnya.
  assert.deepEqual(parseTarget('https://www.instagram.com/hitam_20_00/'), { type: 'profile', target: 'hitam_20_00' });
  assert.deepEqual(parseTarget('https://www.instagram.com/p/Dg5sGwDhYhk/'), { type: 'post', target: 'Dg5sGwDhYhk' });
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
  // Share, jadi hanya bar yang memuat Like+Share yang terpilih.
  assert.equal(pickLikeScope([
    { index: 0, depth: 6, labels: ['Comment', 'Reply', 'Like'] },
    { index: 1, depth: 8, labels: ['Like', 'Comment', 'Repost', 'Share post by hitam_20_00'] },
  ]), 1);
  // Post dengan komentar dimatikan tidak merender tombol Comment; bar tetap
  // dikenali dari Like/Unlike bersama Share.
  assert.equal(pickLikeScope([
    { index: 0, depth: 4, labels: ['More options', 'Save'] },
    { index: 1, depth: 8, labels: ['Like', 'Repost', 'Share post by alyaska.archive', 'Save'] },
  ]), 1);
  // Tidak ada container yang memuat pasangan penanda berarti tidak ada scope.
  assert.equal(pickLikeScope([{ index: 0, depth: 4, labels: ['Like', 'Comment'] }]), null);
  assert.equal(pickFollowScope([{ index: 0, depth: 4, labels: ['Following'] }]), null);
  assert.equal(pickFollowScope([]), null);
});

test('profil publik dengan satu tombol Follow lebar tetap punya scope', () => {
  // Terukur 2026-12-19: @_taynaraenelly hanya merender Follow selebar header.
  const wide = { index: 2, text: 'Follow', ariaLabel: '', width: 637, height: 44 };
  assert.equal(pickSingleFollowButton([{ index: 0, text: 'Options', ariaLabel: '', width: 32, height: 32 }, wide], 637), wide);
  // Carousel dengan beberapa tombol follow kecil tidak boleh dipilih.
  assert.equal(pickSingleFollowButton([
    { index: 1, text: 'Follow', ariaLabel: '', width: 110, height: 32 },
    { index: 2, text: 'Follow', ariaLabel: '', width: 110, height: 32 },
  ], 637), null);
  // Following/Requested tetap dikenali agar statusnya already/requested,
  // tetapi pickFollow tidak pernah memilihnya untuk diklik.
  const following = { index: 1, text: 'Following', ariaLabel: '', width: 637, height: 44 };
  assert.equal(pickSingleFollowButton([following], 637), following);
  assert.equal(pickFollow([{ ...following, inScope: true }]), null);
  assert.equal(pickSingleFollowButton([{ index: 1, text: 'Requested', ariaLabel: '', width: 637, height: 44 }], 637).text, 'Requested');
  assert.equal(pickSingleFollowButton([wide], 0), null);
});

test('profil publik tanpa tombol Message memakai Similar accounts sebagai penanda scope', () => {
  // Terukur 2026-12-19: @kebe221 dan @a___lzb menampilkan Follow selebar baris
  // di samping Similar accounts, tanpa tombol Message. Baris aksi tetap
  // dikenali, yang dipilih container terdalam, bukan header yang lebih lebar.
  assert.equal(pickFollowScope([
    { index: 0, depth: 6, labels: ['Options', 'Follow', 'Similar accounts'] },
    { index: 1, depth: 9, labels: ['Follow', 'Similar accounts'] },
  ]), 1);
  // Profil private hanya punya Follow: tetap bukan scope, order dilepas aman.
  assert.equal(pickFollowScope([{ index: 0, depth: 8, labels: ['Options', 'Follow'] }]), null);
  // Similar accounts sendirian bukan baris aksi; tetap butuh kontrol follow.
  assert.equal(pickFollowScope([{ index: 0, depth: 8, labels: ['Similar accounts'] }]), null);
  // Container dengan Follow dan label lain tidak cukup.
  assert.equal(pickFollowScope([{ index: 0, depth: 8, labels: ['Follow', 'Options'] }]), null);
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

test('record released membawa target dan target_type seperti executed', () => {
  const rec = releaseRecord({
    orderId: 3932628,
    account: 'hujansegerareda1',
    reason: 'profile_private',
    target: 'bodhigoldsmith_',
    targetType: 'profile',
    ts: '2026-12-15T10:00:10.123Z',
  });
  assert.deepEqual(rec, {
    ts: '2026-12-15T10:00:10.123Z',
    order_id: 3932628,
    account: 'hujansegerareda1',
    target: 'bodhigoldsmith_',
    target_type: 'profile',
    state: 'released',
    reason: 'profile_private',
  });
  // Urutan field sama dengan record executed, supaya baris jurnal mudah dibaca.
  assert.deepEqual(Object.keys(rec), ['ts', 'order_id', 'account', 'target', 'target_type', 'state', 'reason']);
});

test('record released tanpa target tidak menulis field kosong', () => {
  const rec = releaseRecord({ orderId: 2, account: 'a', reason: 'browser gagal', ts: '2026-12-15T10:00:11.000Z' });
  assert.deepEqual(rec, {
    ts: '2026-12-15T10:00:11.000Z',
    order_id: 2,
    account: 'a',
    state: 'released',
    reason: 'browser gagal',
  });
  assert.ok(!('target' in rec));
  assert.ok(!('target_type' in rec));
  // Target string kosong juga tidak menghasilkan field null atau kosong.
  const kosong = releaseRecord({ orderId: 4, account: 'a', reason: 'x', target: '', targetType: 'profile', ts: '2026-12-15T10:00:12.000Z' });
  assert.ok(!('target' in kosong));
  assert.ok(!('target_type' in kosong));
});

test('record released terbaca kembali lewat journalLine', () => {
  const rec = releaseRecord({
    orderId: 3932628,
    account: 'hujansegerareda1',
    reason: 'profile_private',
    target: 'bodhigoldsmith_',
    targetType: 'profile',
    ts: '2026-12-15T10:00:10.123Z',
  });
  assert.deepEqual(parseJournalRecords(journalLine(rec)), [rec]);
  assert.equal(journalLine(rec), JSON.stringify(rec) + '\n');
});

test('record released untuk like membawa target_type post', () => {
  const rec = releaseRecord({
    orderId: 3,
    account: 'a',
    reason: 'profile_private',
    target: 'Dg5sGwDhYhk',
    targetType: 'post',
    ts: '2026-12-15T10:00:13.000Z',
  });
  assert.equal(rec.target, 'Dg5sGwDhYhk');
  assert.equal(rec.target_type, 'post');
  assert.equal(rec.state, 'released');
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

// Promosi konfirmasi harus jatuh ke akun pemilik order, bukan akun pertama.
test('settledAccountFor menemukan akun pemilik order tanpa peduli huruf besar kecil', () => {
  const aku = { username: 'Aku', confirm: { state: 'checking' } };
  const lain = { username: 'lain' };
  assert.equal(settledAccountFor([lain, aku], 'aku'), aku);
  assert.equal(settledAccountFor([aku], 'AKU'), aku);
});

test('settledAccountFor mengembalikan null untuk username yang tidak ada', () => {
  assert.equal(settledAccountFor([{ username: 'Aku' }], 'lain'), null);
  // Baris batch tanpa account atau berisi nilai aneh tidak boleh mencocokkan apa pun.
  assert.equal(settledAccountFor([{ username: 'Aku' }], undefined), null);
  assert.equal(settledAccountFor([{ username: 'Aku' }], 42), null);
});

test('settledAccountFor mengembalikan null untuk daftar akun kosong', () => {
  assert.equal(settledAccountFor([], 'aku'), null);
  assert.equal(settledAccountFor(null, 'aku'), null);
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

test('batas order: 0 tanpa batas, kosong dan isian rusak kembali ke 25', () => {
  assert.equal(parseMaxOrders(0), Infinity);
  assert.equal(parseMaxOrders('0'), Infinity);
  assert.equal(parseMaxOrders(' 0 '), Infinity);
  assert.equal(parseMaxOrders(5), 5);
  assert.equal(parseMaxOrders('4.7'), 4);
  for (const raw of [undefined, null, '', '   ', 'abc', '-3', 'Infinity', 'NaN']) {
    assert.equal(parseMaxOrders(raw), 25, String(raw));
  }
});

// Order menggantung: satu executed yang diulang tiga kali tetap dilaporkan
// sekali. Kuncinya order_id, jadi duplikat tidak menambah hitungan.
test('executed yang berulang tetap menggantung sekali', () => {
  const rek = [
    { order_id: 1, account: 'a', state: 'executed' },
    { order_id: 1, account: 'a', state: 'executed' },
    { order_id: 1, account: 'a', state: 'executed' },
  ];
  assert.deepEqual(danglingOrders(rek), [1]);
});

test('executed yang ditutup reported, unreported, atau released tidak menggantung', () => {
  const buka = { order_id: 1, account: 'a', state: 'executed' };
  assert.deepEqual(danglingOrders([buka, { order_id: 1, account: 'a', state: 'reported', status: 'done' }]), []);
  assert.deepEqual(danglingOrders([buka, { order_id: 1, account: 'a', state: 'unreported', code: 'flood' }]), []);
  assert.deepEqual(danglingOrders([buka, { order_id: 1, account: 'a', state: 'released', reason: 'url tidak dikenali' }]), []);
});

test('executed order 1 dan reported order 2 hanya menyisakan order 1', () => {
  assert.deepEqual(danglingOrders([
    { order_id: 1, account: 'a', state: 'executed' },
    { order_id: 2, account: 'b', state: 'reported', status: 'done' },
  ]), [1]);
});

test('jurnal kosong atau rusak tidak menghasilkan order menggantung', () => {
  assert.deepEqual(danglingOrders([]), []);
  assert.deepEqual(danglingOrders(null), []);
  // Record tanpa order_id atau tanpa state dilewati, bukan dihitung menggantung.
  assert.deepEqual(danglingOrders([null, { state: 'executed' }, { order_id: 3 }]), []);
});

// Hanya tiga kode sesi yang menghentikan run; kode lain melewati akun itu saja.
test('penghenti run hanya sesi, checkpoint, dan captcha', () => {
  for (const code of ['session_expired', 'checkpoint', 'captcha']) assert.equal(sessionAbort(code), true, code);
  for (const code of ['not_json', 'profile_private', 'rate_limited', undefined, '']) assert.equal(sessionAbort(code), false, String(code));
});

// ---------- Angka env ----------

// Kriteria yang sama untuk keempat variabel: tidak ada nilai yang diterima
// membuat sleep(NaN), batas order tanpa batas, atau jeda negatif.
test('angka env rusak, nol, atau negatif kembali ke default dan tercatat ditolak', () => {
  for (const raw of ['abc', '', '0', '-3', 'Infinity', 'NaN', undefined]) {
    assert.deepEqual(parseEnvNumber(raw, 25, { integer: true }), { value: 25, rejected: true }, String(raw));
  }
  // Nilai yang diterima dibulatkan ke bawah, jadi 4.7 berarti 4 order.
  assert.deepEqual(parseEnvNumber('4.7', 25, { integer: true }), { value: 4, rejected: false });
});

test('pengali dan jeda watch memakai aturan yang sama tanpa pembulatan', () => {
  for (const fallback of [2, 8000, 90]) {
    for (const raw of ['abc', '', '0', '-3', 'Infinity', 'NaN', undefined]) {
      assert.deepEqual(parseEnvNumber(raw, fallback), { value: fallback, rejected: true }, `${String(raw)}/${fallback}`);
    }
    assert.deepEqual(parseEnvNumber('4.7', fallback), { value: 4.7, rejected: false }, String(fallback));
  }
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

// prepareAccount diekspor dan dipanggil dengan api/browser palsu serta
// settleConfirm yang diganti lewat `rows`: satu-satunya kegagalan yang
// dihasilkan berasal dari baris akun itu sendiri, jadi tidak ada browser,
// jaringan, atau disk. `readConfirm` hanya membaca isi `rows`.
function prepareFixture(rows) {
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    const username = decodeURIComponent(String(path).split('usernames=')[1] || '');
    const row = rows[username];
    if (row instanceof Error) throw row;
    return { accounts: row ? [row] : [] };
  };
  const browser = { open: async () => { throw new Error('browser palsu tidak dipakai'); }, close: async () => {} };
  const accounts = [
    { username: 'akun-a', confirm: { state: 'waiting' } },
    { username: 'akun-b', confirm: { state: 'waiting' } },
  ];
  return { api, browser, accounts, calls };
}

test('prepareAccount melewati akun yang gagal tanpa melempar', async () => {
  const f = prepareFixture({
    'akun-a': new Error('launch browser timeout 60 dtk'),
    'akun-b': { username: 'akun-b', state: 'confirmed', until: null },
  });
  const result = await prepareAccount({ api: f.api, browser: f.browser, accounts: f.accounts });
  // Akun yang gagal ditandai dilewati, akun berikutnya tetap diproses.
  assert.deepEqual(result.skipped, ['akun-a']);
  assert.equal(f.accounts[0].confirm.state, 'waiting');
  assert.equal(f.accounts[1].confirm.state, 'confirmed');
});

test('prepareAccount tetap melempar untuk sesi yang mati', async () => {
  const f = prepareFixture({ 'akun-a': Object.assign(new Error('sesi mati'), { code: 'session_expired' }) });
  await assert.rejects(
    prepareAccount({ api: f.api, browser: f.browser, accounts: f.accounts }),
    /Sesi Instagram butuh perhatian \(session_expired\)/,
  );
});

test('prepareAccount melewati akun yang dashboardnya membalas bukan JSON', async () => {
  // not_json datang dari makeApi saat dashboard membalas HTML, bukan dari sesi.
  const notJson = Object.assign(new Error('Dashboard membalas bukan JSON (HTTP 502)'), { code: 'not_json' });
  const f = prepareFixture({ 'akun-a': notJson, 'akun-b': notJson });
  const result = await prepareAccount({ api: f.api, browser: f.browser, accounts: f.accounts });
  assert.deepEqual(result.skipped, ['akun-a', 'akun-b']);
});

// ---------- Jendela konfirmasi ----------

const NOW_CONFIRM = Date.parse('2026-12-15T15:53:41Z');

test('jendela konfirmasi yang masih di depan valid', () => {
  assert.equal(confirmWindowState({ state: 'waiting', until: '2026-12-15T16:10:00Z', now: NOW_CONFIRM }), 'valid');
  // Tanpa until sama sekali berarti jendelanya belum terbaca, bukan valid.
  assert.equal(confirmWindowState({ state: 'waiting', until: undefined, now: NOW_CONFIRM }), 'missing');
});

test('jendela konfirmasi yang sudah lewat kedaluwarsa', () => {
  // Kasus terukur hari ini: tujuh akun tetap waiting dengan until lewat.
  assert.equal(confirmWindowState({ state: 'waiting', until: '2026-12-15T15:50:29Z', now: NOW_CONFIRM }), 'expired');
  // Batas tepat di detik yang sama sudah dianggap lewat.
  assert.equal(confirmWindowState({ state: 'waiting', until: '2026-12-15T15:53:41Z', now: NOW_CONFIRM }), 'expired');
});

test('until kosong atau rusak tidak pernah dianggap valid', () => {
  const input = { state: 'waiting', now: NOW_CONFIRM };
  assert.equal(confirmWindowState({ ...input, until: undefined }), 'missing');
  assert.equal(confirmWindowState({ ...input, until: null }), 'missing');
  assert.equal(confirmWindowState({ ...input, until: '' }), 'missing');
  assert.equal(confirmWindowState({ ...input, until: '   ' }), 'missing');
  // Tanggal rusak diperlakukan sebagai lewat: arah aman adalah satu segarkan,
  // bukan like ke post yang jendelanya tidak bisa dipastikan.
  assert.equal(confirmWindowState({ ...input, until: 'bukan tanggal' }), 'expired');
  assert.equal(confirmWindowState({ ...input, until: '2026-13-45T99:99:99Z' }), 'expired');
});

test('state lain tidak pernah disegarkan walau until sudah lewat', () => {
  const lewat = { until: '2026-12-15T15:50:29Z', now: NOW_CONFIRM };
  // confirmed dan checking bukan urusan jendela like, jadi tidak ada segarkan.
  assert.equal(confirmWindowState({ state: 'confirmed', ...lewat }), 'valid');
  assert.equal(confirmWindowState({ state: 'checking', ...lewat }), 'valid');
  assert.equal(shouldRefreshConfirm({ state: 'confirmed', until: lewat.until }, 'expired', false), false);
  assert.equal(shouldRefreshConfirm({ state: 'checking', until: lewat.until }, 'expired', false), false);
  // Jendela valid tidak pernah disegarkan, jendela lewat hanya bila anggaran ada.
  assert.equal(shouldRefreshConfirm({ state: 'waiting' }, 'valid', false), false);
  assert.equal(shouldRefreshConfirm({ state: 'waiting' }, 'expired', false), true);
  assert.equal(shouldRefreshConfirm({ state: 'waiting' }, 'expired', true), false);
});

test('confirmWindowState murni: jam tidak dibaca bila now diberikan', () => {
  const input = { state: 'waiting', until: '2026-12-15T15:50:29Z', now: NOW_CONFIRM };
  const first = confirmWindowState({ ...input });
  assert.equal(first, 'expired');
  // Penjaga: kalau helper membaca jam sendiri, panggilan ini akan melempar.
  const asli = Date.now;
  Date.now = () => { throw new Error('Date.now dipanggil di dalam helper'); };
  try {
    assert.equal(confirmWindowState({ ...input }), first);
    assert.equal(confirmWindowState({ ...input }), first);
  } finally {
    Date.now = asli;
  }
});

// Dunia palsu untuk settleConfirm: hanya endpoint confirm yang dijawab, tanpa
// jaringan dan tanpa browser sungguhan. `goto` melempar supaya like gagal.
function confirmWorld({ initial, onRefresh }) {
  let row = initial;
  const calls = { read: 0, post: 0, open: 0, goto: 0 };
  const api = async (path) => {
    if (path.startsWith('/accounts/confirm?post=1')) {
      calls.post++;
      const next = onRefresh(calls.post);
      if (!next) throw Object.assign(new Error('post belum tersedia'), { code: 'confirm_unavailable' });
      row = next;
      return { accounts: [row] };
    }
    calls.read++;
    return { accounts: [row] };
  };
  const browser = {
    open: async () => {
      calls.open++;
      return { goto: async () => { calls.goto++; throw new Error('halaman post mati'); } };
    },
    close: async () => {},
  };
  return { api, browser, calls };
}

test('like gagal setelah segarkan tidak memakai anggaran kedua di proses yang sama', async () => {
  const username = 'ujicoba-segarkan';
  const world = confirmWorld({
    initial: { username, state: 'waiting', post_url: 'https://www.instagram.com/p/CC6wz1HHoF0/', until: '2026-12-15T15:50:29Z' },
    onRefresh: () => ({ username, state: 'waiting', post_url: 'https://www.instagram.com/p/Baru123/', until: '2026-12-15T17:30:00Z' }),
  });
  let clock = Date.parse('2026-12-15T16:00:00Z');
  const now = () => clock;
  // Like gagal: goto melempar, jadi settleConfirm melempar. prepareAccount yang
  // menangkapnya di run sungguhan. Anggaran segarkan harus tetap terpakai.
  await assert.rejects(() => settleConfirm({ api: world.api, browser: world.browser, username, now }));
  assert.equal(world.calls.post, 1);
  assert.equal(world.calls.goto, 1);
  assert.equal(confirmRefreshUsed.has(username), true);
  // Jendela baru ikut lewat tanpa like, lalu putaran berikutnya di proses yang
  // sama tidak boleh menyegarkan lagi walau jendelanya sudah lewat.
  clock = Date.parse('2026-12-15T18:00:00Z');
  const info = await settleConfirm({ api: world.api, browser: world.browser, username, now });
  assert.equal(world.calls.post, 1);
  assert.equal(world.calls.goto, 1);
  assert.equal(info.state, 'waiting');
  confirmRefreshUsed.delete(username);
});

test('segarkan tanpa post_url tidak memicu like', async () => {
  const username = 'ujicoba-tanpa-post';
  const world = confirmWorld({
    initial: { username, state: 'waiting', post_url: 'https://www.instagram.com/p/CC6wz1HHoF0/', until: '2026-12-15T15:50:29Z' },
    // Server membalas waiting tapi tanpa post yang bisa di-like.
    onRefresh: () => ({ username, state: 'waiting', post_url: '', until: '2026-12-15T17:30:00Z' }),
  });
  const info = await settleConfirm({
    api: world.api,
    browser: world.browser,
    username,
    now: () => Date.parse('2026-12-15T16:00:00Z'),
  });
  assert.equal(world.calls.post, 1);
  assert.equal(world.calls.open, 0);
  assert.equal(world.calls.goto, 0);
  assert.equal(info.state, 'waiting');
  confirmRefreshUsed.delete(username);
});

// ---------- Form login ----------

test('bukti form login menang atas sinyal lain', () => {
  // Halaman login bisa memuat teks captcha, challenge, dan batas laju sekaligus.
  // Sesi mati tetap harus menang supaya run berhenti dengan instruksi --login,
  // bukan melepas order sebagai kegagalan biasa.
  const evidence = {
    hasLoginForm: true,
    url: 'https://www.instagram.com/challenge/xyz/',
    bodyText: 'captcha recaptcha suspicious unusual activity verify your identity try again later',
    hasChallengeText: true,
  };
  assert.equal(classifyFailure(evidence), 'session_expired');
  assert.equal(classifyFailure({ hasLoginForm: true, url: 'https://www.instagram.com/auth_platform/recaptcha/xyz/' }), 'session_expired');
  assert.equal(classifyFailure({ hasLoginForm: true }), 'session_expired');
});

test('daftar selector login memuat nama field lama dan baru', () => {
  for (const sel of ['input[name="username"]', 'input[name="email"]', 'input[name="pass"]', 'input[name="password"]', 'input[type="password"]']) {
    assert.ok(LOGIN_FORM_SELECTORS.includes(sel), `selector ${sel} hilang`);
  }
});

test('halaman biasa tanpa form, challenge, atau batas laju tetap unknown', () => {
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/p/Dg5sGwDhYhk/', bodyText: 'komentar suka bagikan' }), 'unknown');
  assert.equal(classifyFailure({}), 'unknown');
});

// DOM palsu: hanya selector yang disebut yang cocok, sisanya null.
function domWith(fields, bodyText = '') {
  return {
    body: { innerText: bodyText },
    querySelector: (sel) => (fields.includes(sel) ? { nodeName: 'INPUT' } : null),
  };
}

// Halaman palsu yang benar-benar menjalankan fungsi page-side milik runner
// dengan global document di atas, tanpa browser dan tanpa jaringan.
function evidencePage(fields, { url = 'https://www.instagram.com/auth_platform/recaptcha/abc/', bodyText = '' } = {}) {
  return {
    url: () => url,
    evaluate: async (fn, arg) => fn(arg),
  };
}

async function withDom(fields, fn, bodyText = '') {
  const asli = globalThis.document;
  globalThis.document = domWith(fields, bodyText);
  try {
    return await fn();
  } finally {
    globalThis.document = asli;
  }
}

test('halaman login hidup dengan field email dan pass terbaca sebagai form login', async () => {
  // Markup produksi hari ini: input[name="email"] dan input[name="pass"], bukan
  // username/password. Dulu keduanya tidak dikenali sehingga hasLoginForm selalu
  // false dan sesi mati bisa lolos sebagai unknown.
  const evidence = await withDom(['input[name="email"]', 'input[name="pass"]'], () =>
    gatherFailureEvidence(evidencePage(['input[name="email"]', 'input[name="pass"]'])));
  assert.equal(evidence.hasLoginForm, true);
  // URL recaptcha dengan teks captcha pun tetap sesi mati, bukan captcha.
  assert.equal(classifyFailure(evidence), 'session_expired');
});

test('halaman login markup lama tetap terbaca', async () => {
  const evidence = await withDom(['input[name="username"]'], () => gatherFailureEvidence(evidencePage(['input[name="username"]'])));
  assert.equal(evidence.hasLoginForm, true);
  assert.equal(classifyFailure(evidence), 'session_expired');
});

test('halaman tanpa field login tidak menyatakan form login', async () => {
  const evidence = await withDom([], () => gatherFailureEvidence(evidencePage([], { url: 'https://www.instagram.com/p/abc/' })));
  assert.equal(evidence.hasLoginForm, false);
  assert.equal(classifyFailure(evidence), 'unknown');
});

test('URL auth_platform tanpa teks apa pun terdeteksi sesi mati', () => {
  // Interstitial recaptcha setelah submit login: body kosong karena captcha
  // dirender di iframe atau canvas, tidak ada input login. URL satu-satunya
  // sinyal yang tersisa.
  assert.equal(classifyFailure({
    url: 'https://www.instagram.com/auth_platform/recaptcha/?apc=abc',
    bodyText: '',
    hasLoginForm: false,
  }), 'session_expired');
});

test('URL auth_platform menang atas kata captcha di body', () => {
  // Presedensi lama dipertahankan: sesi mati paling awal.
  assert.equal(classifyFailure({
    url: 'https://www.instagram.com/auth_platform/recaptcha/?apc=abc',
    bodyText: 'captcha recaptcha hcaptcha',
    hasLoginForm: false,
  }), 'session_expired');
});

test('profil normal dengan body bersih tetap unknown', () => {
  assert.equal(classifyFailure({
    url: 'https://www.instagram.com/hitam_20_00/',
    bodyText: 'posts followers following',
    hasLoginForm: false,
  }), 'unknown');
});

test('kegagalan setelah klik di halaman auth_platform membawa code session_expired', async () => {
  const url = 'https://www.instagram.com/auth_platform/recaptcha/?apc=abc';
  const r = await withDom([], () => postActionFailure(evidencePage([], { url }), 'tombol Like tidak ditemukan'));
  assert.equal(r.ok, false);
  // Dulu code tidak terpasang karena klasifikasinya unknown, sehingga run
  // melepas order. Sekarang code ini masuk daftar penghenti run.
  assert.equal(r.code, 'session_expired');
  assert.equal(['session_expired', 'checkpoint', 'captcha'].includes(r.code), true);
});

// ---------- Login otomatis ----------

test('parseIgCredentials membaca username dan password', () => {
  assert.deepEqual(parseIgCredentials('IG_USERNAMES=a,b\nIG_PASSWORD=rahasia'), { usernames: ['a', 'b'], password: 'rahasia' });
  // Spasi dipangkas, entri kosong dibuang, duplikat dihapus.
  assert.deepEqual(parseIgCredentials('IG_USERNAMES= a , b ,a, ,\nIG_PASSWORD= rahasia '), { usernames: ['a', 'b'], password: 'rahasia' });
});

test('parseIgCredentials null bila password atau username kosong', () => {
  assert.equal(parseIgCredentials('IG_USERNAMES=a,b'), null);
  assert.equal(parseIgCredentials('IG_PASSWORD=x'), null);
  assert.equal(parseIgCredentials('IG_USERNAMES=\nIG_PASSWORD=x'), null);
  assert.equal(parseIgCredentials('IG_USERNAMES=a,b\nIG_PASSWORD=   '), null);
  assert.equal(parseIgCredentials(''), null);
});

test('loginOutcome mengenali kelima hasil', () => {
  // URL recaptcha dengan body kosong tetap captcha: captcha dirender di iframe
  // atau canvas sehingga teks halaman tidak memuat apa pun.
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/auth_platform/recaptcha/?apc=1', bodyText: '', loggedIn: false }), 'captcha');
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/challenge/abc/', bodyText: '', loggedIn: false }), 'challenge');
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/accounts/login/', bodyText: 'Sorry, your password was incorrect. Please double-check your password.', loggedIn: false }), 'bad_credentials');
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/', bodyText: 'Save your login info?', loggedIn: true }), 'logged_in');
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/accounts/login/', bodyText: 'Instagram', loggedIn: true }), 'unknown');
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/', bodyText: '', loggedIn: false }), 'unknown');
  assert.equal(loginOutcome({}), 'unknown');
});

test('loginOutcome mengenali teks challenge dan kredensial', () => {
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/', bodyText: 'We detected unusual activity. Verify your identity', loggedIn: false }), 'challenge');
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/', bodyText: 'Confirm it\u2019s you', loggedIn: false }), 'challenge');
  assert.equal(loginOutcome({ url: 'https://www.instagram.com/', bodyText: 'Couldn\u2019t find your account', loggedIn: false }), 'bad_credentials');
});

// ---------- Pemilihan biner Chromium ----------

test('pickChromeBinary mengenali tata letak chrome-linux64 dan chrome-linux', () => {
  const root = '/cache/ms-playwright';
  const exists64 = (p) => p === '/cache/ms-playwright/chromium-1140/chrome-linux64/chrome';
  assert.equal(pickChromeBinary(root, ['chromium-1140'], exists64), '/cache/ms-playwright/chromium-1140/chrome-linux64/chrome');
  const existsLegacy = (p) => p === '/cache/ms-playwright/chromium-1140/chrome-linux/chrome';
  assert.equal(pickChromeBinary(root, ['chromium-1140'], existsLegacy), '/cache/ms-playwright/chromium-1140/chrome-linux/chrome');
});

test('pickChromeBinary mengabaikan chromium_headless_shell dan direktori lain', () => {
  const root = '/cache/ms-playwright';
  const exists = () => true;
  assert.equal(pickChromeBinary(root, ['chromium_headless_shell-1255', 'ffmpeg-1011'], exists), null);
  assert.equal(pickChromeBinary(root, ['chromium_headless_shell-1255'], () => true), null);
});

test('pickChromeBinary mengembalikan null untuk daftar kosong atau tanpa biner', () => {
  assert.equal(pickChromeBinary('/cache/ms-playwright', [], () => true), null);
  assert.equal(pickChromeBinary('/cache/ms-playwright', null, () => true), null);
  assert.equal(pickChromeBinary('/cache/ms-playwright', ['chromium-1140'], () => false), null);
});

test('pickChromeBinary memilih direktori revisi terbaru', () => {
  const root = '/cache/ms-playwright';
  const exists = () => true;
  const picked = pickChromeBinary(root, ['chromium-1140', 'chromium-1200', 'chromium_headless_shell-1300'], exists);
  assert.equal(picked, '/cache/ms-playwright/chromium-1200/chrome-linux64/chrome');
  // Revisi numerik, bukan urutan leksikal: 1000 lebih baru dari 999.
  const numeric = pickChromeBinary(root, ['chromium-999', 'chromium-1000'], exists);
  assert.equal(numeric, '/cache/ms-playwright/chromium-1000/chrome-linux64/chrome');
  // Direktori terbaru tanpa biner jatuh ke revisi berikutnya yang punya biner.
  const onlyOld = (p) => p.includes('chromium-1140/');
  assert.equal(pickChromeBinary(root, ['chromium-1140', 'chromium-1200'], onlyOld), '/cache/ms-playwright/chromium-1140/chrome-linux64/chrome');
});

// ---------- Solver captcha (NopeCHA) ----------

test('parseNopechaKey membaca key opsional dari teks env', () => {
  assert.equal(parseNopechaKey('PRSOCIAL_API_KEY=x\nNOPECHA_API_KEY= abc123 \nIG_PASSWORD=y'), 'abc123');
  assert.equal(parseNopechaKey('NOPECHA_API_KEY=\n'), '');
  assert.equal(parseNopechaKey('PRSOCIAL_API_KEY=x'), '');
  assert.equal(parseNopechaKey(''), '');
});

test('captchaSolverEnabled aktif default tanpa key dan mati hanya bila IG_CAPTCHA_SOLVER=0', () => {
  assert.equal(captchaSolverEnabled({}), true);
  assert.equal(captchaSolverEnabled({ NOPECHA_API_KEY: '' }), true);
  assert.equal(captchaSolverEnabled({ IG_CAPTCHA_SOLVER: '1' }), true);
  assert.equal(captchaSolverEnabled({ IG_CAPTCHA_SOLVER: '0' }), false);
});

test('pickCaptchaGridSize memakai nilai grid NopeCHA 3x3 dan 4x4', () => {
  assert.equal(pickCaptchaGridSize(Array(9).fill('x')), '3x3');
  assert.equal(pickCaptchaGridSize(Array(16).fill('x')), '4x4');
  assert.equal(pickCaptchaGridSize(9), '3x3');
  assert.equal(pickCaptchaGridSize(16), '4x4');
  assert.equal(pickCaptchaGridSize(Array(8).fill('x')), null);
  assert.equal(pickCaptchaGridSize(Array(12).fill('x')), null);
  assert.equal(pickCaptchaGridSize(Array(25).fill('x')), null);
  assert.equal(pickCaptchaGridSize([]), null);
  assert.equal(pickCaptchaGridSize(null), null);
});

test('buildRecognitionRequest memakai bentuk schema NopeCHA', () => {
  const data = 'data:image/png;base64,AAAA';
  const body = buildRecognitionRequest({ task: 'Select all squares with vehicles.', grid: '4x4', imageData: data });
  assert.deepEqual(body, { task: 'Select all squares with vehicles.', grid: '4x4', image_data: [data] });
  assert.equal('key' in body, false);
  const multi = buildRecognitionRequest({ task: 't', grid: '3x3', imageData: ['a', 'b'] });
  assert.deepEqual(multi.image_data, ['a', 'b']);
  const withKey = buildRecognitionRequest({ task: 't', grid: '3x3', imageData: data, key: 'k' });
  assert.equal(withKey.key, 'k');
});

test('parseRecognitionGrid memilih indeks true dari array boolean', () => {
  const data = [false, false, false, false, false, true, true, false, false, false, true, false, false, false, false, false];
  assert.deepEqual(parseRecognitionGrid(data, 16), [5, 6, 10]);
  assert.deepEqual(parseRecognitionGrid([true, false, true, false, false, false, false, false, false], 9), [0, 2]);
  assert.deepEqual(parseRecognitionGrid(Array(9).fill(false), 9), []);
  // Indeks di luar jumlah sel dibuang; nilai bukan boolean true diabaikan.
  assert.deepEqual(parseRecognitionGrid([true, 1, 'true', false], 2), [0]);
  assert.equal(parseRecognitionGrid(null, 9), null);
  assert.equal(parseRecognitionGrid({ data: [] }, 9), null);
  assert.equal(parseRecognitionGrid(undefined, 9), null);
});

test('describeNopechaError merangkum status, kode, dan hint tanpa membocorkan key', () => {
  const body403 = { error: 12, message: 'IP address is ineligible to use the Free plan.' };
  const text403 = describeNopechaError(403, body403, 'rahasia123');
  assert.ok(text403.includes('HTTP 403'));
  assert.ok(text403.includes('(12)'));
  assert.ok(text403.toLowerCase().includes('free tier tidak tersedia untuk ip ini'));
  assert.equal(text403.includes('rahasia123'), false);
  assert.ok(describeNopechaError(429, { error: 11, message: 'Rate limited' }).includes('rate limit'));
  assert.ok(describeNopechaError(400, { error: 10, message: 'Invalid request' }).includes('request tidak valid'));
  assert.ok(describeNopechaError(503, { error: 9, message: 'Service temporarily unavailable' }).includes('layanan NopeCHA tidak tersedia'));
  assert.ok(describeNopechaError(403, { error: 16, message: 'Out of credit' }).includes('kredit habis'));
  assert.ok(describeNopechaError(401, {}).includes('API key tidak valid'));
  // Key yang muncul di pesan error ikut disamarkan.
  assert.equal(describeNopechaError(400, { message: 'key rahasia123 salah' }, 'rahasia123').includes('rahasia123'), false);
});

test('safeUrl dan cuplikan body login aman untuk log', () => {
  assert.equal(safeUrl('https://www.instagram.com/auth_platform/recaptcha/?apc=rahasia#x'), 'https://www.instagram.com/auth_platform/recaptcha/');
  assert.equal(safeUrl('bukan url'), '');
  assert.equal(safeUrl(null), '');
  // Cuplikan merapatkan spasi, meng-escape newline, dipotong 240 karakter,
  // dan tetap berupa string JSON walau body kosong atau evidence null.
  assert.equal(sanitizeBodySnippet('  Login\n\tInstagram  '), '"Login Instagram"');
  assert.equal(sanitizeBodySnippet('a'.repeat(300)), `"${'a'.repeat(240)}"`);
  assert.equal(sanitizeBodySnippet(''), '""');
  assert.equal(sanitizeBodySnippet(null), '""');
});

test('describeFrames hanya memuat nama dan url frame', () => {
  const lines = describeFrames([
    { name: '', url: 'https://www.google.com/recaptcha/api2/anchor?k=1' },
    { name: 'a-xyz', url: 'https://www.google.com/recaptcha/api2/bframe?k=1' },
  ]);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].includes('recaptcha/api2/anchor'));
  assert.equal(lines[0].includes('k=1'), false);
  assert.ok(lines[1].startsWith('a-xyz('));
  assert.deepEqual(describeFrames(null), []);
});
