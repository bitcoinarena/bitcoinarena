// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE FEDERATION COUNTED TWICE WHILE MERGING (kanban #3807, feedback #591, UI 760): after a second tab was opened the wallet header read
// 5,739 sat for 2,928 held - 337ae01a 5,489 = 2,678 + 2,811. The new tab plays with its own phrase and its merge asks the first tab to hand
// its notes over (one ask per federation, at once). The first tab's handover removes its remembered balance (arena.wallet.known.<fed>.<phrase>),
// but a balance sum of that tab already running - started by the handover of the other federation - had read 2,811 sat in 337ae01a before the
// send and wrote them back after the removal. The asking tab then counted the sats in its own wallet and once more as "merging".
// Here: index.html's own handover listener and ARENA_SUM_BALANCES, run as written, two tabs over one browser storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';
import * as ET from '../src/ecash-transfer.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const F1 = '4dc88be7'.padEnd(64, '1'), F2 = '337ae01a'.padEnd(64, '2');
const P = 'ab'.repeat(32), Q = 'cd'.repeat(32);   // the first tab's phrase, the second tab's
const TEXT = readFileSync(PAGE, 'utf8');
// the page's text from `a` up to `b` (with `b` when `withEnd`)
const between = (a, b, withEnd = false) => { const i = TEXT.indexOf(a); const j = TEXT.indexOf(b, i); assert.ok(i > 0 && j > i, 'not in index.html: ' + a.trim().slice(0, 40)); return TEXT.slice(i, withEnd ? j + b.length : j); };
const tick = () => new Promise((r) => setTimeout(r, 15));

function store() {
  const s = {};
  Object.defineProperties(s, {
    getItem: { value: (k) => (Object.prototype.hasOwnProperty.call(s, k) ? s[k] : null) },
    setItem: { value: (k, v) => { s[k] = String(v); } },
    removeItem: { value: (k) => { delete s[k]; } },
    key: { value: (i) => Object.keys(s)[i] ?? null },
    length: { get: () => Object.keys(s).length },
  });
  return s;
}
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open, armed: true }; };
function wallet(msat, { send = null, issuing = null } = {}) {
  let bal = BigInt(msat), n = 0;
  return {
    balanceMsat: async () => String(bal),
    issuing: async () => { if (issuing && issuing.armed) { issuing.armed = false; await issuing.p; } return 0n; },
    sendAllEcash: async () => { if (send) await send.p; if (bal === 0n) return '{}'; const out = bal; bal = 0n; return JSON.stringify({ ecash: 'fedimint' + 'q'.repeat(24) + (++n), msat: String(out) }); },
  };
}
class Channel { constructor() { this.on = null; this.sent = []; } addEventListener(_t, fn) { this.on = fn; } removeEventListener() {} postMessage(m) { this.sent.push(m); } }

// one tab: the page's handover listener and its balance sum, lifted from index.html, over `L` with phrase `phrase`
function tab(L, phrase, wallets) {
  const window = { ARENA_WALLETS: new Map(wallets), ARENA_FED_LOADS: new Map() };
  const sessionStorage = { getItem: (k) => (k === 'arena.player.seed' ? phrase : null) };
  window.sessionStorage = sessionStorage;
  const ARENACLIENT = { ...PL, ...ET, fromHex, ledgerFederations: () => wallets.map(([f]) => f), seedRecovers: () => false, issuingMsat: (c) => c.issuing() };
  let channel = null;
  const BroadcastChannel = class extends Channel { constructor() { super(); channel = this; } };
  const make = pageFunction(PAGE, ['window', 'ARENACLIENT', 'sessionStorage', 'walletSeed', 'vault', 'lastBalance', 'console', 'setTimeout', 'BroadcastChannel'],
    [between('      const handover = (() => {', '      window.ARENA_ASK_HANDOVER = '), between('      let summing = null;\n', '      })().finally(() => { summing = null; }));', true)],
    'return window;');
  make(window, ARENACLIENT, sessionStorage, () => fromHex(phrase), () => L, () => {}, { log() {}, warn() {}, error() {} }, setTimeout, BroadcastChannel);
  return { window, ask: (fed, to, tapped = true) => channel.on({ data: { kind: 'ask', id: fed.slice(0, 6), phrase: phrase.slice(0, 16), fed, to: to.slice(0, 16), tapped } }), channel };
}

test('#3807: a sum that read a wallet before its handover does not write that reading back - the asking tab counts 337ae01a once', async () => {
  const L = store();
  L.setItem('arena.seeds', JSON.stringify([{ hex: P }, { hex: Q }]));
  // the first tab's last sum remembered both its wallets for its phrase
  L.setItem('arena.wallet.known.' + F1.slice(0, 16) + '.' + P.slice(0, 16), '250000');
  L.setItem('arena.wallet.known.' + F2.slice(0, 16) + '.' + P.slice(0, 16), '2811000');
  const send2 = gate(), issuing2 = gate();
  const A = tab(L, P, [[F1, wallet(250000)], [F2, wallet(2811000, { send: send2, issuing: issuing2 })]]);
  // the second tab's merge asks for both federations at once: 4dc88be7's handover is done first and starts a sum, which reads
  // 337ae01a's 2,811 sat while that federation's send is still under way
  const h1 = A.ask(F1, Q), h2 = A.ask(F2, Q);
  await h1; await tick();
  send2.open(); await h2; await tick();
  assert.equal(L.getItem('arena.wallet.known.' + F2.slice(0, 16) + '.' + P.slice(0, 16)), null, 'the handover removed the remembered balance');
  issuing2.open(); await tick(); await tick();
  assert.deepEqual(A.channel.sent.map((m) => m.ok), [true, true], 'both federations handed over');
  assert.equal(L.getItem('arena.wallet.known.' + F2.slice(0, 16) + '.' + P.slice(0, 16)), null,
    'a sum that read 2,811 sat before the handover wrote them back as this phrase\'s remembered balance in 337ae01a');
  assert.equal(A.window.ARENA_WALLET_BALANCE.parts.find((x) => x.federation === F2).sats, 2811, 'the first tab: 0 in its wallet, 2,811 kept on their way');

  // the second tab receives both kept copies (as its merge does)
  for (const k of Object.keys(L).filter((x) => x.startsWith(ET.ECASH_PENDING_PREFIX))) {
    const rec = ET.readEcashTransfer(L, k);
    const r = await ET.receiveKeptEcash({ storage: L, key: k, rec, receive: async () => JSON.stringify({ state: 'Success', msat: rec.msat }) });
    assert.equal(r.ok, true);
  }
  const B = tab(L, Q, [[F1, wallet(250000)], [F2, wallet(2811000)]]);
  await B.window.ARENA_SUM_BALANCES();
  const bal = B.window.ARENA_WALLET_BALANCE;
  assert.equal(bal.parts.find((x) => x.federation === F2).sats, 2811, '337ae01a counted twice: its wallet and the first tab\'s stale reading "merging"');
  assert.equal(bal.merging, 0);
  assert.equal(bal.sats, 3061);
});

test('#3807: a sum with no handover meanwhile still remembers this phrase\'s balance (as before)', async () => {
  const L = store();
  const A = tab(L, P, [[F2, wallet(2811000)]]);
  await A.window.ARENA_SUM_BALANCES();
  assert.equal(L.getItem('arena.wallet.known.' + F2.slice(0, 16) + '.' + P.slice(0, 16)), '2811000');
  assert.equal(A.window.ARENA_WALLET_BALANCE.sats, 2811);
});

test('#6937 a tab hands nothing over when the other tab names no tap', async () => {
  const L = store(), w = wallet(2811000), A = tab(L, P, [[F2, w]]); await A.ask(F2, Q, false); await tick();
  assert.equal(await w.balanceMsat(), '2811000'); assert.equal(A.channel.sent.length, 1); assert.equal(A.channel.sent[0].ok, false);
  assert.deepEqual(Object.keys(L).filter((k) => k.startsWith(ET.ECASH_PENDING_PREFIX)), []);
});
