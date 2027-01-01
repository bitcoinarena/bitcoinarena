// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE REMEMBERED LOGIN (kanban #4887, the owner 2026-12-13: "Generell muss der gespeicherte Login im Browser für verify gespeichert werden,
// damit man es nicht immer eingeben muss. Dafür gibt es beim Node-Auswahl eine Logout-Funktion"). After a sign-in the login page keeps the
// wallet's seed (and the player's Nostr Wallet Connect link, when there is one) on this device, sealed with AES-GCM under a key made here
// as NON-EXTRACTABLE (WebCrypto): IndexedDB keeps the key object, the browser never hands its bytes to a script, so a copy of the store is
// not the seed - only this browser profile opens it. A later visit opens it and signs in without asking; Log out forgets it.
// THE ONE EXCEPTION (kanban #4895, #5091): a browser whose IndexedDB cannot keep a key object (put fails with a DataCloneError - WebKit) gets
// the key's RAW BYTES stored beside the sealed bytes; then a copy of the store IS the seed. Only a DataCloneError takes that path, and the
// caller is told: keyProtected false.
//   rememberLogin(kv, { seed, nwc })    the sealed copy and its key, replacing any before -> { kept: true, keyProtected }
//   recallLogin(kv)                     -> { seed, nwc, atMs } or null (none, too old, or it does not open)
//   forgetLogin(kv)                     gone
//   idbKv()                             the kv on this origin's IndexedDB (database arena-verify, store login)
export const REMEMBER_DB = 'arena-verify';
export const REMEMBER_STORE = 'login';
export const REMEMBER_ID = 'remembered';
export const REMEMBER_MS = 30 * 24 * 3600 * 1000;   // a remembered login is asked again after 30 days

import { wordsFor } from './bip39.js';

const hexOf = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const bytesOf = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));

/** Seal { seed (32 bytes), nwc, entropy (the 12 words' 16 bytes as 32 hex, kept only when they give this seed), derived (#8435) } on this device under a fresh non-extractable key; the key and the sealed bytes go to `kv`. */
export async function rememberLogin(kv, { seed, nwc = null, entropy = null, derived = false }, { subtle = globalThis.crypto.subtle, random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)), nowMs = () => Date.now() } = {}) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('a wallet seed is 32 bytes');
  // the same wallet remembered again without its words' bytes keeps those the record holds (#8435)
  const had = await recallLogin(kv, { subtle, nowMs });
  if (had && hexOf(had.seed) === hexOf(seed)) { if (!wordsFor(seed, entropy)) entropy = had.entropy; derived = derived || had.derived; }
  const iv = random(12), atMs = nowMs();
  const plain = new TextEncoder().encode(JSON.stringify({ seed: hexOf(seed), nwc: typeof nwc === 'string' && nwc ? nwc : null, entropy: wordsFor(seed, entropy) ? entropy : null, derived: !!derived, atMs }));
  const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  try { await kv.put(REMEMBER_ID, { key, iv, sealed, atMs }); return { kept: true, keyProtected: true }; } catch (e) {
    // A BROWSER THAT CANNOT KEEP A KEY OBJECT (kanban #4895, measured in WebKit: "The object can not be cloned" from IndexedDB for a CryptoKey):
    // the key's raw bytes beside the sealed bytes instead - still only in this origin's own storage. Only a DataCloneError (kanban #5091:
    // any other failure, whatever its text says, is thrown and nothing is kept)
    if (!(e && e.name === 'DataCloneError')) throw e;
    const rawKey = random(32);
    const k2 = await subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt']);
    const sealed2 = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, k2, plain));
    await kv.put(REMEMBER_ID, { rawKey, iv, sealed: sealed2, atMs });
    return { kept: true, keyProtected: false };
  }
}

/** The remembered login, opened: { seed, nwc, entropy, derived, atMs } - or null when none is kept, it is older than REMEMBER_MS, or it does not open. */
export async function recallLogin(kv, { subtle = globalThis.crypto.subtle, nowMs = () => Date.now() } = {}) {
  let r; try { r = await kv.get(REMEMBER_ID); } catch { return null; }
  if (!r || !(r.key || r.rawKey) || !r.iv || !r.sealed) return null;
  if (!(nowMs() - Number(r.atMs) < REMEMBER_MS)) { try { await kv.del(REMEMBER_ID); } catch { /* gone anyway */ } return null; }
  try {
    const key = r.key || await subtle.importKey('raw', r.rawKey, { name: 'AES-GCM' }, false, ['decrypt']);
    const j = JSON.parse(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv: r.iv }, key, r.sealed)));
    if (!/^[0-9a-f]{64}$/.test(String(j.seed))) return null;
    const seed = bytesOf(j.seed);
    return { seed, nwc: typeof j.nwc === 'string' && j.nwc ? j.nwc : null, entropy: wordsFor(seed, j.entropy) ? j.entropy : null, derived: j.derived === true, atMs: Number(j.atMs) };
  } catch { return null; }
}

export async function forgetLogin(kv) { try { await kv.del(REMEMBER_ID); } catch { /* nothing kept */ } return true; }

/** A small kv on this origin's IndexedDB: get / put / del by id. Every call opens the database (a page asks a few times a visit). */
export function idbKv({ indexedDB = globalThis.indexedDB, db = REMEMBER_DB, store = REMEMBER_STORE } = {}) {
  const open = () => new Promise((ok, no) => {
    if (!indexedDB) { no(new Error('this browser keeps no IndexedDB here')); return; }
    const q = indexedDB.open(db, 1);
    q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains(store)) q.result.createObjectStore(store); };
    q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error || new Error('IndexedDB did not open'));
  });
  const run = async (mode, fn) => {
    const d = await open();
    try {
      return await new Promise((ok, no) => {
        const t = d.transaction(store, mode), s = t.objectStore(store), q = fn(s);
        t.oncomplete = () => ok(q ? q.result : undefined); t.onerror = () => no(t.error); t.onabort = () => no(t.error);
      });
    } finally { d.close(); }
  };
  return {
    get: (id) => run('readonly', (s) => s.get(id)),
    put: (id, v) => run('readwrite', (s) => s.put(v, id)),
    del: (id) => run('readwrite', (s) => s.delete(id)),
  };
}
