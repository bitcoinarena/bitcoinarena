// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5091: the raw-key fallback of rememberLogin is taken ONLY for a DataCloneError (a browser that cannot keep a key object), the
// caller learns whether the key stayed non-extractable, and the header no longer promises it unconditionally.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rememberLogin, recallLogin, REMEMBER_ID } from '../src/remember-login.js';

const memKv = (putErr) => {
  const m = new Map();
  return { m, put: async (id, v) => { const e = putErr && putErr(v); if (e) throw e; m.set(id, v); }, get: async (id) => m.get(id), del: async (id) => m.delete(id) };
};
const seed = new Uint8Array(32).fill(9);

test('#5091 an error that only mentions "clone" in its text is not a DataCloneError: no raw key is stored, the error is thrown', async () => {
  const kv = memKv((v) => { if (v.key) { const e = new Error('quota exceeded while trying to clone the record'); e.name = 'QuotaExceededError'; return e; } return null; });
  await assert.rejects(rememberLogin(kv, { seed }), /quota exceeded/);
  assert.equal(kv.m.size, 0, 'nothing kept, above all no raw key bytes');
});

test('#5091 the caller learns whether the key stayed non-extractable', async () => {
  const ok = memKv(null);
  assert.deepEqual(await rememberLogin(ok, { seed }), { kept: true, keyProtected: true });
  assert.ok(ok.m.get(REMEMBER_ID).key && !ok.m.get(REMEMBER_ID).rawKey);
  const webkit = memKv((v) => { if (v.key) { const e = new Error('The object can not be cloned.'); e.name = 'DataCloneError'; return e; } return null; });
  assert.deepEqual(await rememberLogin(webkit, { seed }), { kept: true, keyProtected: false });
  assert.deepEqual((await recallLogin(webkit)).seed, seed);
});

test('#5091 the header names the raw-key fallback instead of promising the key bytes never reach a script', () => {
  const src = readFileSync(new URL('../src/remember-login.js', import.meta.url), 'utf8');
  const header = src.slice(0, src.indexOf('export const'));
  assert.match(header, /DataCloneError/);
  assert.match(header, /keyProtected/);
  assert.doesNotMatch(src, /\/clone\/i/);
});
