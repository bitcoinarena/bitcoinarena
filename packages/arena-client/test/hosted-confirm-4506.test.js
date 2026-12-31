// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE rc3 HOSTED FLOW'S STAKE CONFIRMATION (kanban #4506, found by the rc3 smoke, #3896 comment 13915): index.html's confirmation acts, run in a
// stand-in window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { handoffSessionSecret, handoffSessionPkcs8 } from '../src/handoff.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32);

// the confirmation acts (from their comment to openMoney), as the page has them
function acts({ lobbyOn }) {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a, 'index.html has no confirmJoin before openMoney');
  const loc = { pathname: '/', search: '' };
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} } };
  w.window = w;
  const joined = [];
  Object.assign(w, {
    location: loc, URLSearchParams, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 0 },
    openMoney: async () => ({ ok: true }),
    // the page's own lobby opener: it opens the lobby of the game the address names, and that lobby lists the round
    showTheLobbyIfOneWasNamed: async () => {
      const g = new URLSearchParams(loc.search).get('game');
      if (g !== lobbyOn) return false;
      w.ARENA_LOBBY_ROWS = [{ id: R, joinable: true, stakeSats: 0 }];   // a free round (kanban #4511: the stake asked is the round's)
      w.ARENA_LOBBY_ACT = { join: (id, { press }) => { joined.push(id); setTimeout(() => { press.done = { ok: true, entry: 'ee'.repeat(32) }; }, 20); return true; } };
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  return { w, loc, joined };
}

test('#4506 (1) the confirmation window with no game open opens the round\'s game itself and makes the entry', async () => {
  const { w, loc, joined } = acts({ lobbyOn: G });
  assert.equal(w.ARENA_LOBBY_ACT, undefined);   // the login page's frame shows the chooser: no lobby
  const out = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', round: R, session: 'ab'.repeat(32), stake: 0 }, { round: R, game: G, index: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { ok: true, result: { entry: 'ee'.repeat(32) } });
  assert.deepEqual(joined, [R]);
  assert.equal(new URLSearchParams(loc.search).get('game'), G);
});

test('#4506 (1) a round no lobby lists is still refused in words, nothing joined', async () => {
  const { w, joined } = acts({ lobbyOn: 'ab'.repeat(32) });
  const out = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', round: R, session: 'ab'.repeat(32), stake: 0 }, { round: R, game: G, index: 0 });
  assert.equal(out.ok, false);
  assert.match(out.why, /could not start the entry/);
  assert.deepEqual(joined, []);
});

// the page's key and proof helpers (ARENA_ENTRY_PROOF .. joinTheRoundIfOneWasNamed), with the real Web Crypto
function keys(seed) {
  const a = PAGE.indexOf('    window.ARENA_ENTRY_PROOF = async function entryProof');
  const b = PAGE.indexOf('    async function joinTheRoundIfOneWasNamed', a);
  assert.ok(a > 0 && b > a, 'index.html has no ARENA_ENTRY_PROOF before joinTheRoundIfOneWasNamed');
  const w = { crypto: webcrypto, atob, TextEncoder, Uint8Array, DataView, Number, String, Object, Promise, console: { log() {}, warn() {}, error() {} }, sessionStorage: {},
    ARENACLIENT: { fromHex, toHex, entryProofDigest, entryId: (e) => e.id, tabSeed: () => seed, handoffSessionSecret, handoffSessionPkcs8 } };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  return w;
}

test('#4506 (2) the stake a hosted round asked for goes out with its entry proof, signed by the hosted session key', async () => {
  const seed = new Uint8Array(32).fill(7), w = keys(seed);
  const k = await w.ARENA_HOSTED_SESSION_KEY(R, 1, 2);   // the key the handoff handed over: entry index 1, draw 2
  assert.equal(typeof w.ARENA_ASKED_STAKE_PROOF, 'function', 'index.html has no ARENA_ASKED_STAKE_PROOF');
  const entry = { id: new Uint8Array(32).fill(9) };
  const proof = await w.ARENA_ASKED_STAKE_PROOF(entry, { round: R, session: k.pubHex, index: 1 });
  const ed = await webcrypto.subtle.importKey('raw', fromHex(k.pubHex), { name: 'Ed25519' }, false, ['verify']);
  assert.ok(await webcrypto.subtle.verify({ name: 'Ed25519' }, ed, fromHex(proof), entryProofDigest(entry.id)));   // what a seat's entryProofHolds checks
  // a session key this wallet does not make: no proof (the seat says why)
  assert.equal(await w.ARENA_ASKED_STAKE_PROOF(entry, { round: R, session: 'ab'.repeat(32), index: 0 }), null);
  // behind it the wallet frame's signature, where a pocket pays this entry (kanban #6149)
  const pocketProof = vm.runInContext('pocketProof', w), asks = [];
  w.ARENACLIENT.encodeEntryContract = (e) => e.id;
  assert.equal(await pocketProof(R, 1, entry, proof, { choice: 'c' }, 42), proof, 'no pocket: the proof as it is');
  w.ARENA_POCKET_ENTRIES = { sign: async (...a) => { asks.push(a); return '5a'.repeat(64); } };
  assert.equal(await pocketProof(R, 1, entry, proof, { choice: 'c' }, 42), proof + '5a'.repeat(64));
  assert.equal(asks.length, 1); assert.deepEqual(asks[0].slice(0, 3), [R, 1, entry.id]);
  assert.deepEqual({ ...asks[0][3] }, { choice: 'c', version: 42 });   // the round's protocol goes with it
  // and the asked stake's entry carries it to the seats, the index from the handoff record
  const asked = PAGE.slice(PAGE.indexOf("if (joinAs.way === 'asked') {"), PAGE.indexOf("if (joinAs.way === 'move') {"));
  assert.match(asked, /const proof = await window\.ARENA_ASKED_STAKE_PROOF\(entry, askedStake\)/);
  // kanban #5374: the stake lock goes out as lockFor (the same lock, with onCommitted/onHeld counting the seats that hold it)
  // behind it the wallet frame's signature, asked before the stake is marked as one that may stand (kanban #6083)
  assert.match(asked, /await pocketProof\(named\.roundIdHex, player\.order \|\| 0, entry, proof, \{ choice: askedChoice \}, named\.round\.protocolVersion\)\);[\s\S]*?maybe: true[\s\S]*?ARENACLIENT\.submitPick\(\{ entry, stakeLock: lockFor, nodes: named\.nodes, proof: signed \}\)/);
  // signed before the round's row says that the entry may stand: not signed, it did not go out
  const signs = asked.indexOf('const signed = await signedOnce(entry, proof, async () => await pocketProof(named.roundIdHex, player.order || 0, entry, proof, { choice: askedChoice }, named.round.protocolVersion));'); assert.ok(signs > 0 && signs < asked.indexOf('maybe: true'));
  assert.match(PAGE, /asked: \{ round: req\.round, session: req\.session, index: \(rec && rec\.index\) \|\| 0,/);
});

test('#4506 (4) the login page boots its frame with ?returned= and ?via= (the way back), as it does ?confirm=', async () => {
  const { returnedOfSearch } = await import('../src/confirm-relay.js');
  const K = 'ef'.repeat(32);
  assert.deepEqual(returnedOfSearch(`?returned=${R}&via=${K},zz,${K.toUpperCase()}`), { returned: R, via: [K] });
  assert.deepEqual(returnedOfSearch(`?returned=${R.toUpperCase()}`), { returned: R, via: [] });
  assert.equal(returnedOfSearch('?returned=abc'), null);
  assert.equal(returnedOfSearch(''), null);
  const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  assert.match(VP, /\.\.\.\(back \? \{ returned: back\.returned, via: back\.via \} : \{\}\)/);
});

// found by the #4506 devnet smoke: the stake was taken (entry 41e87143), the way back showed "No signed result yet: no entry kept for that
// round" - the handoff record (a "looking" handoff names no entry) never learned the entry the confirmation made
test('#4506 (5) the entry a confirmed stake or order made is kept in the round\'s handoff record, so the way back reads its result', () => {
  const a = PAGE.indexOf('      const confirmPage = (rid, emb = null) => {'), b = PAGE.indexOf('      const start = () => {', a);
  const cp = PAGE.slice(a, b);
  assert.match(cp, /const keepEntry = \(out\) => \{/);
  assert.match(cp, /C\.handoffRemember\(store\(\), \{ \.\.\.now, entry \}\)/);
  // kanban #5122: and the stake of the entry the player started, entered without a second question
  assert.equal((cp.match(/keepEntry\(out\);/g) || []).length, 3, 'the started stake, the allowance path and the confirmed path keep it');
});
