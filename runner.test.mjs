// Self-check runner: node --test runner.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget } from './runner.mjs';

test('profil Instagram dikenali', () => {
  assert.deepEqual(parseTarget('https://www.instagram.com/hujansegerareda/'), { type: 'profile', target: 'hujansegerareda' });
  assert.deepEqual(parseTarget('https://instagram.com/realmaceng'), { type: 'profile', target: 'realmaceng' });
});

test('post Instagram dikenali', () => {
  assert.deepEqual(parseTarget('https://www.instagram.com/p/Cabc123/'), { type: 'post', target: 'Cabc123' });
  assert.deepEqual(parseTarget('https://www.instagram.com/reel/XyZ_9/'), { type: 'post', target: 'XyZ_9' });
});

test('domain lain dan URL rusak ditolak', () => {
  assert.equal(parseTarget('https://evil.example/instagram.com/p/x'), null);
  assert.equal(parseTarget('https://instagram.com.evil.example/p/x'), null);
  assert.equal(parseTarget('bukan url'), null);
  assert.equal(parseTarget('https://www.instagram.com/'), null);
});
