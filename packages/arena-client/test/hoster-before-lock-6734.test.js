// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6734: Next Block and Orange Pill Run asked for the node that runs the game only after the stake was locked and the entry was out; an entry nobody
// can play is a FORFEIT. The hosters are asked beside the join and once more before the lock; a clear no of every one ends it, and so does no word from any of them, asked twice. The page's own
// statements run here against the seat's own door (hosting-doors.js): it answers for a round before any entry exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as H from '../src/handoff.js';
import { createHostingDoors } from '../../arena-node/src/hosting-doors.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
const RID = 'ab'.repeat(32), GAME = new Uint8Array(32).fill(0xef), ROUND = { protocolVersion: 42, gameId: GAME, stakeMsat: 100000n, federationId: new Uint8Array(32) }, WORDS = /none of this round's game nodes can run it right now\. Nothing was staked/;
const file = join(mkdtempSync(join(tmpdir(), 'h6734-')), 'client.html'); writeFileSync(file, '<html>the game</html>');
const CLIENT = new Uint8Array(createHash('sha256').update('<html>the game</html>').digest());
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n), node = schnorr.getPublicKey(sk), endpoint = `https://node${n}.example`;
  const door = (holds) => createHostingDoors({ roundOf: () => ROUND, hosted: new Map([[toHex(GAME), { manifest: { clients: [CLIENT] }, clientUrls: holds ? [pathToFileURL(file).href] : [] }]]),
    committeeOf: () => ({ ok: true, committee: [{ pubkey: node }] }), nodePubkey: node, sign: (d) => schnorr.sign(d, sk), ownAddress: () => endpoint });
  return { node: toHex(node), endpoint, has: door(true), hasNot: door(false) }; });
const by = (which) => (s, u) => { const r = s[which].ready({ headers: {}, socket: { remoteAddress: '192.0.2.7' } }, { round: u.searchParams.get('round'), nonce: u.searchParams.get('nonce') });
  return new Response(JSON.stringify(r.body), { status: r.status }); };
const ready = by('has'), no = by('hasNot');   // a seat that holds the game's client, one that does not
const down = () => { throw new TypeError('fetch failed'); }, hang = () => new Promise(() => {}), broken = () => new Response('error: no', { status: 500 }), busy = () => new Response('{"ok":false,"why":"busy"}', { status: 429 }), proxy = () => new Response('<h1>404</h1>', { status: 404 });

/** One join from its first step to the lock; `says(ask, rank, all)` how the seat of that rank answers its ask-th ask, the all-th of the join. */
async function play({ says, pocket = false, pays = true, version = 42, asked = false, held = false, over = null, answerMs = 0, walletMs = 30 }) {
  const w = { locked: 0, taken: 0, back: 0, asks: [], made: 0 }; let free = () => {}; const gate = held ? new Promise((go) => { free = go; }) : null;
  const committee = SEATS.map(({ node, endpoint }) => ({ node, endpoint })), ranks = H.handoffHosters({ roundId: RID, committee }), times = new Map();
  const fetcher = async (url) => { const u = new URL(url), rank = ranks.findIndex((x) => x.origin === u.origin); assert.equal(u.pathname, '/hosting/ready'); w.asks.push(rank + 1);
    const n = (times.get(rank) || 0) + 1, all = w.asks.length; times.set(rank, n); await gate; if (answerMs) await new Promise((r) => setTimeout(r, answerMs)); if (over) return over(url); return says(n, rank + 1, all)(SEATS.find((s) => s.node === ranks[rank].node), u); };
  const window = { ARENA_JOIN: { round: RID }, ARENA_LINK_LOADS_FIRST: async () => false, ARENA_LOCK_WASM: async () => { await new Promise((r) => setTimeout(r, walletMs)); return { default: async () => {}, LockClient: {} }; }, ARENA_HOSTERS_OF: (o) => H.handoffHosters({ roundId: o.roundIdHex, committee: o.committee }), ARENA_HOSTED_COMMITTEE: async () => committee };
  const settle = () => new Promise((r) => setTimeout(r, 40));
  if (pocket) window.ARENA_POCKET = { spent: async () => ({}), fund: async ({ receive }) => { free(); await settle(); try { await receive('notes'); w.taken++; } catch (e) { w.back++; return { ok: false, why: `the pocket's notes were not taken here: ${e.message}` }; } return { ok: true, amountMsat: 120000n }; } };
  const C = { roundKnown: async () => ({ ok: true }), censusConfirmed: () => true,   // kanban #8013: an honest round
    ...H, holdJoin: () => {}, joinOver: () => () => true, takeSeatedList: async () => {}, toHex, fromHex, roundPays: () => pays, roundLocks: () => true, savedLock: () => null, lockUnsure: () => false, savedLockRaw: () => null, encodeRoundContract: () => new Uint8Array(1), checkedCensusFor: () => null, ledgerFederations: () => [], fetchRandomness: async () => {},
    joinFundingPlan: () => ({ coveredBy: 'here', mergeFirst: [] }), playerWallet: async () => ({ balanceMsat: async () => 0n, receiveEcash: async () => '{}' }), locksForRound: async () => ({}), oneRoundNeedMsat: () => 100000n, notSpendableYet: () => false,
    fundPlayerWallet: async () => { free(); await settle(); }, isLateJoinRound: () => false, sharesNeededFor: () => 2, lockLine: () => '', lockStake: async () => { w.locked++; return { outpoint: { txid: CLIENT, outIdx: 0 }, fields: {}, feeGate: { why: '' } }; } };
  const named = { round: { ...ROUND, protocolVersion: version }, roundIdHex: RID, nodes: [], press: { asked: asked ? { round: RID } : null } };
  const src = `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; };
${cut('    const roundKnown = (roundIdHex, round)', '    function prepRound(')}
${cut('    const noHomeFor = ', '    window.ARENA_WARM_SESSION = ')}
    ${cut('    function warmTheSession(named) {', '    // ---------------------------------------------------------------- head-to-head moves')}
    return (async () => { const pays = true, thisJoin = null, earlyDeposit = null, depositEl = null, stageEl = null, donation = { donationMsat: 0n }, donationTarget = null, marketHere = null, signerNodes = null, stake = {}, claimKey = null, seed = null;
      let stakeLock = null; const player = { pubkey: new Uint8Array(32), order: 0 }, keptUseOf = () => ({ use: 'new' }), committedTo = null, namedIn = null, reuse = null, entryBuilt = Promise.resolve();   // the entry is built (kanban #7803)
      const prepRound = () => ({ signer: Promise.resolve({ signerNodes: [] }) }), press = named.press, back = null, byAddress = false, newStake = true, whoseLock = {}, keptPress = () => null, givenUp = () => false, vault = () => null, txStep = () => {}, federationTrusted = async () => {};   // the federation question (kanban #6937): page-federation-confirm.test.js
      ${cut('      if (!press.chosen && !press.hiding) ', '\n')}
      ${cut('      let funding = null;', '      if (pays) {\n        let signerNodes = null;')}
      if (reuse) {
      ${cut('          } else try {\n            // THE DEPOSIT ASKED AT THE START OF THE JOIN', '          // AND WHAT THE COLLECT NEEDS AFTER THE WINDOW')} })();`;
  const quiet = { log() {}, warn() {}, error() {} }, timer = (f, ms) => { const t = setTimeout(f, ms); if (ms > 5000) t.unref(); return t; }, t0 = performance.now();
  await new Function('window', 'ARENACLIENT', 'named', 'location', 'console', 'setTimeout', 'fetch', src)(window, C, named, { search: '', hostname: 'localhost' }, quiet, timer, fetcher);
  w.ms = Math.round(performance.now() - t0); w.refused = window.ARENA_JOIN_REFUSED || null; return w;
}

for (const pocket of [false, true]) {
  const on = pocket ? 'pocket' : 'no pocket';
  test(`#6734 every hoster says no (${on}): refused in words, nothing locked, a pocket's notes go back untaken`, async () => {
    for (const held of [false, true]) { const w = await play({ says: () => no, pocket, held }); assert.deepEqual([w.locked, w.taken], [0, 0]); assert.match(w.refused, WORDS); assert.ok(w.refused.length < 90, w.refused); }
  });
  test(`#6734 one of them is ready (${on}): goes on; an ordinary round costs one request each time`, async () => {
    const last = await play({ says: (n, rank) => (rank === 7 ? ready : no), pocket }); assert.equal(last.refused, null); assert.equal(last.locked, 1);
    const w = await play({ says: () => ready, pocket }); assert.equal(w.locked, 1); assert.deepEqual(w.asks, [1, 1]);
  });
  test(`#6734 one is dead the first time and answers the second, or is busy, broken or behind a proxy's 404 (${on}): goes on`, async () => {
    for (const s of [(n) => (n === 1 ? down : ready), (n) => (n === 1 ? down : busy), () => busy, () => broken, () => proxy]) { const w = await play({ says: (n, rank) => (rank === 7 ? s(n) : no), pocket }); assert.equal(w.refused, null); assert.equal(w.locked, 1); assert.ok(w.ms < 1000, `${w.ms} ms`); }
  });
}
test('#6734 seven dead hosters, not reached or silent: refused before the stake in words of their own, only after a second try', async () => {
  for (const pocket of [false, true]) { const w = await play({ says: () => down, pocket }); assert.deepEqual([w.locked, w.taken], [0, 0]); assert.match(w.refused, /^no game node of this round could be reached from here\. Nothing was staked$/); assert.equal(w.asks.length, 14); }
  const w = await play({ says: () => hang, pocket: true }); console.log(`  seven silent: refused after ${w.ms} ms`); assert.deepEqual([w.locked, w.taken, w.back], [0, 0, 1]); assert.match(w.refused, /could be reached from here/); assert.ok(w.ms < 8500, `${w.ms} ms`);
  const six = await play({ says: (n, rank) => (rank === 4 ? down : no) }); assert.equal(six.locked, 0); assert.match(six.refused, WORDS); assert.equal(six.asks.length, 14);
});
test('#6734 one ready among dead ones, in any rank: goes on as soon as it has answered', async () => {
  for (const up of [1, 4, 7]) for (const s of [down, hang]) { const w = await play({ says: (n, rank) => (rank === up ? ready : s) }); assert.equal(w.refused, null); assert.equal(w.locked, 1); assert.ok(w.ms < 700, `rank ${up}: ${w.ms} ms`); }
});
test('#6734 an ordinary join waits for nothing: the first word is there before the wallet is', async () => {
  const walletMs = 600, a = await play({ says: () => ready, walletMs }), b = await play({ says: () => ready, walletMs, answerMs: 300 }), c = await play({ says: () => ready, walletMs, pays: false }); console.log(`  not asked ${c.ms} ms, answered at once ${a.ms} ms, answered after 300 ms ${b.ms} ms`);
  assert.equal(b.locked, 1); assert.ok(Math.max(a.ms, b.ms) - c.ms < 40); assert.equal(b.asks[0], 1); assert.equal(new Set(b.asks).size, 1);
});
test('#6734 a line of 300 KB/s full with the game\'s files, seven healthy hosters: not refused, though the first try is late', async () => {
  // one line for all: what is sent waits behind what is queued before it; six downloads keep 128 KB each in the queue
  let freeAt = performance.now(), on = true; const line = (bytes) => { freeAt = Math.max(freeAt, performance.now()) + bytes / 300; return new Promise((r) => setTimeout(r, freeAt - performance.now())); };
  const files = Promise.all([1, 2, 3, 4, 5, 6].map(async () => { while (on) await line(128 * 1024); })); let late = 0;
  const over = async (url) => { const u = new URL(url), t0 = performance.now(); await line(4096); await line(1024); if (performance.now() - t0 > 2000) late += 1; return ready(SEATS.find((s) => s.endpoint === u.origin), u); };
  const w = await play({ says: () => ready, over }); on = false; await files; console.log(`  asked ${w.asks.length} times, ${late} answers later than 2 s, the join ${w.ms} ms`);
  assert.equal(w.refused, null); assert.equal(w.locked, 1); assert.ok(late > 0, 'the line was full');
});
test('#6734 ready ahead, gone right before the lock: refused', async () => {
  const gone = await play({ says: (n, rank, all) => (all === 1 ? ready : no) }); assert.equal(gone.locked, 0); assert.match(gone.refused, WORDS);
});
test('#6734 not asked for a free round, an older protocol or a stake asked from the hoster itself', async () => {
  for (const o of [{ pays: false }, { version: 39 }, { asked: true }]) { const w = await play({ says: () => no, ...o }); assert.deepEqual([w.asks.length, w.locked], [0, 1]); }
});
test('#6734 the ask ahead leaves no kept failure behind: the pick after the entry asks the same seat afresh', async () => {
  const s = SEATS[0], hosters = [{ node: s.node, origin: s.endpoint, rank: 1 }], verify = (sig, m, k) => schnorr.verify(sig, m, k);
  assert.equal(await H.handoffNoneReady({ hosters, round: RID, fetcher: async (u) => no(s, new URL(u)) }), 'no');
  assert.equal((await H.handoffReadyAt(s.endpoint, { round: RID, node: s.node, clients: [toHex(CLIENT)], verify, fetcher: async (u) => ready(s, new URL(u)) })).ok, true);
  assert.equal(await H.handoffNoneReady({ hosters: [], round: RID }), false, 'no hoster known is not certain');
});
