// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE WALLET, ONE FRAMED APP (kanban #4415, follow-up of #4406): the login page holds the wallet's lock at its own origin before it frames
// the app, so two tabs signed in to one wallet never run two apps with its keys (one e-cash note spent twice). Two "tabs" share one stand-in
// LockManager (exclusive, ifAvailable, signal as Web Locks has them); where locks cannot be had, the heartbeat in the page's storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { holdWallet, walletLockName, WALLET_BUSY } from '../src/verify-page.js';

const A = new Uint8Array(32).fill(0xab), B = new Uint8Array(32).fill(0xcd);
const tick = () => new Promise((r) => setImmediate(r));
// the lock name is a WebCrypto digest, which answers from the thread pool: on a loaded runner later than any fixed count of ticks
const pause = () => new Promise((r) => setTimeout(r, 2));
const until = async (ok, step = pause) => { for (const end = Date.now() + 10000; !ok() && Date.now() < end;) await step(); };

function lockManager() {
  const held = new Map(), queue = new Map(), granted = [];
  const grant = (name) => {
    const q = queue.get(name) || [];
    while (!held.has(name) && q.length) {
      const w = q.shift();
      if (w.signal && w.signal.aborted) continue;
      run(name, w);
    }
  };
  const run = (name, w) => {
    held.set(name, w); granted.push(name);
    Promise.resolve(w.cb({ name })).then(w.done, w.fail).finally(() => { held.delete(name); grant(name); });
  };
  return {
    held: (name) => held.has(name),
    queued: (name) => (queue.get(name) || []).length,
    granted: (name) => granted.filter((n) => n === name).length,
    request(name, opts, cb) {
      return new Promise((done, fail) => {
        const w = { cb, done, fail, signal: opts.signal };
        if (!held.has(name) && !(queue.get(name) || []).length) return run(name, w);
        if (opts.ifAvailable) return Promise.resolve(cb(null)).then(done, fail);
        if (opts.signal) opts.signal.addEventListener('abort', () => { const q = queue.get(name) || []; const i = q.indexOf(w); if (i >= 0) { q.splice(i, 1); fail(new Error('AbortError')); } });
        (queue.get(name) || queue.set(name, []).get(name)).push(w);
      });
    },
  };
}

test('the lock is named by the wallet, not by the seed itself, and differs between wallets', async () => {
  const a = await walletLockName(A), b = await walletLockName(B);
  assert.match(a, /^arena\.wallet\.[0-9a-f]{16}$/);
  assert.notEqual(a, b);
  assert.ok(!a.includes('abab'), 'the lock name must not show the seed');
});

test('two tabs, one wallet: the second is told and waits; it gets the wallet when the first lets go', async () => {
  const locks = lockManager();
  const t1 = await holdWallet(A, { locks });
  assert.equal(t1.ok, true); assert.equal(t1.waited, false);
  let busy = 0, second = null;
  holdWallet(A, { locks, onBusy: () => busy++ }).then((r) => { second = r; });
  await until(() => busy);
  assert.equal(busy, 1, 'the second tab is told the wallet is open in another tab');
  assert.equal(second, null, 'and does not get the wallet (its app is not framed)');
  // another wallet in a third tab is not held up
  const t3 = await holdWallet(B, { locks });
  assert.equal(t3.ok, true); assert.equal(t3.waited, false);
  t1.release();
  await until(() => second);
  assert.equal(second && second.ok, true); assert.equal(second.waited, true);
  second.release(); t3.release();
});

test('a waiting tab that signs out (or signs in to another wallet) stops waiting and takes nothing', async () => {
  const locks = lockManager(), name = await walletLockName(A);
  const t1 = await holdWallet(A, { locks });
  const stop = new AbortController();
  let r = null;
  holdWallet(A, { locks, signal: stop.signal }).then((x) => { r = x; });
  await until(() => locks.queued(name));
  assert.equal(locks.queued(name), 1, 'the second tab waits in the lock\'s queue');
  stop.abort();
  await until(() => r);
  assert.deepEqual(r, { ok: false, why: 'stopped' });
  t1.release();
  await until(() => !locks.held(name));
  assert.equal(locks.granted(name), 1, 'the stopped tab never took the lock');
});

test('no Web Locks here (a file copy, an opaque origin): the heartbeat in the page\'s storage holds the wallet', async () => {
  const m = new Map(), kept = { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => { m.set(k, v); return true; }, del: (k) => m.delete(k) };
  let t = 1_000_000; const now = () => t;
  const beats = [];
  let retries = 0;
  const timers = { setInterval: (f) => { beats.push(f); return beats.length; }, clearInterval: (i) => { beats[i - 1] = null; }, sleep: async (ms) => { t += ms; if (ms === 2000) retries++; await tick(); } };
  const throwing = { request: () => Promise.reject(new Error('SecurityError')) };
  const t1 = await holdWallet(A, { locks: throwing, kept, now, timers, tab: 'one' });
  assert.equal(t1.ok, true);
  let busy = 0;
  const stop = new AbortController();
  const p2 = holdWallet(A, { locks: null, kept, now, timers, tab: 'two', signal: stop.signal, onBusy: () => busy++ });
  // one beat per turn of the waiting tab, whose every retry moves the clock 2 s; it keeps retrying well past the first notice
  const beat = async () => { await tick(); if (beats[0]) beats[0](); };
  await until(() => busy, beat);
  const from = retries;
  await until(() => retries >= from + 5, beat);
  assert.ok(retries >= from + 5, 'the waiting tab retried while the other tab\'s heartbeat stayed fresh');
  assert.equal(busy, 1, 'a fresh heartbeat of another tab: told once, waits');
  stop.abort();
  assert.deepEqual(await p2, { ok: false, why: 'stopped' });
  t1.release();
  const t2 = await holdWallet(A, { locks: null, kept, now, timers, tab: 'two' });
  assert.equal(t2.ok, true); assert.equal(t2.waited, false);
  t2.release();
  // a tab that died without letting go: its heartbeat goes stale after 12 s
  kept.set(`arena.wallet.held.${(await walletLockName(A)).slice(13)}`, JSON.stringify({ tab: 'dead', at: t - 13000 }));
  const t4 = await holdWallet(A, { locks: null, kept, now, timers, tab: 'four' });
  assert.equal(t4.ok, true); assert.equal(t4.waited, false);
});

test('the login page holds the wallet before the app gets its keys, and lets go at sign-out', () => {
  const src = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  const run = src.slice(src.indexOf('const runApp = async'), src.indexOf("addEventListener('message'", src.indexOf('const runApp = async')));
  assert.ok(run.indexOf('holdWallet(') > 0 && run.indexOf('holdWallet(') < run.indexOf("el('iframe'"), 'runApp frames the app only after holdWallet');
  assert.match(run, /if \(!h\.ok\) return;/);
  assert.match(src, /m\.t === 'sign-out'\) \{[^}]*held\.release\(\)/);
  const page = readFileSync(new URL('../../../src/arena-ui/verify.html', import.meta.url), 'utf8');
  assert.ok(page.includes(WALLET_BUSY), 'the built verify.html carries the wallet lock (rebuild: node tools/bundle-verify.js)');
});
