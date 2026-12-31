// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6656, devnet 2026-12-22, a paid Next Block round: the page's read ahead said "no proven endpoint: no bond", the stake was locked eleven seconds later
// all the same, and the entry was then refused for that very proof. A clear no ends the join before the pocket is funded and before the lock; a late answer
// changes nothing. The page's own statements run here (read ahead, funding, lock) over the client's real round read, bond search and proof; the wallet is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Client } from '../src/client.js';
import { joinFromQuery } from '../src/join.js';
import { tileWords } from '../src/handoff.js';
import { roundId, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { hash256, parseTransaction } from '../../arena-protocol/src/tx.js';
import { blockHashOf, BITCOIN_MAINNET_GENESIS_HEADER } from '../../arena-protocol/src/chain.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { bondTransaction, blockOf } from '../../arena-protocol/tools/bond.js';
import { COUNTER, CONFIGS, COUNTER_GAME_ID } from '../../arena-node/test/cores/counter.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
const b32 = (n) => new Uint8Array(32).fill(n), WORDS = /none of this round's game nodes could prove who they are\. Nothing was staked/;
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

// seven seats of one round and one outside it (the last), the bonds of the first two seats and of the outsider in mined blocks; their addresses as the join link names them
const SEATS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => { const secret = b32(n), key = schnorr.getPublicKey(secret);
  const advert = { nodePubkey: key, operatorId: 'somebody', protocolVersions: [1], hostedGames: [COUNTER_GAME_ID], roles: ['game', 'verify'], endpoint: `ws://127.0.0.1:910${n}`, region: 'eu-west', capacityClass: 2,
    softwareHash: b32(3), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(4), guardianOf: [], timestamp: 1788700000000n };
  return { key, at: `https://seat${n}.example`, tx: bondTransaction(advert, { signature: schnorr.sign(advertId(advert), secret) }) }; });
const IDS = [0, 1].map((i) => SEATS[i]).map((s) => parseTransaction(s.tx).txid);
const BLOCK = blockOf(hash256, IDS, { previous: blockHashOf(BITCOIN_MAINNET_GENESIS_HEADER) }).header, OUT = [SEATS[7], SEATS[6]].map((s) => parseTransaction(s.tx).txid);
const CHAIN = Buffer.concat([BITCOIN_MAINNET_GENESIS_HEADER, BLOCK, blockOf(hash256, OUT, { previous: blockHashOf(BLOCK) }).header]);
const [LOW] = CONFIGS;
const ROUND = { networkId: NETWORK_ID_REGTEST, configHash: LOW.hash, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: COUNTER_GAME_ID, simCoreHash: fromHex(COUNTER.hash),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 500n + MIN_ENTRY_WINDOW_MS, entryCloseMs: 200000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: LOW.config.ticks, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
  rankNumerator: 3, rankDenominator: 4, nodes: SEATS.slice(0, 7).map((s) => s.key) };
const RID = toHex(roundId(ROUND));
const good = (i) => () => Response.json({ hex: toHex(SEATS[i].tx), merkle: [toHex(IDS[1 - i])], pos: i });
const unproven = (i) => () => Response.json({ hex: toHex(SEATS[i].tx), merkle: [toHex(b32(9))], pos: i });
const outsider = () => Response.json({ hex: toHex(SEATS[7].tx), merkle: [toHex(OUT[1])], pos: 0 });
const no = () => new Response('this node was given no bond proof to serve', { status: 404 });
const late = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
const never = () => new Promise(() => {});

/** One staked join: `bonds` what the first seats answer to GET /bond, `rest` the others, `named` the seat the link's own bond is asked at. -> what the player's money and the page did */
async function play({ bonds, rest = no, named: at0 = 0, pocket = false, headersHeld = false, asked = false, afterFunding = null, noInPrep = false }) {
  const w = { funded: 0, taken: 0, back: 0, locked: 0, bondReads: 0 }, serve = { bonds };
  let free = () => {}; const held = headersHeld ? new Promise((go) => { free = go; }) : null;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url)), i = SEATS.findIndex((s) => s.at === u.origin);
    if (u.pathname === '/round' && u.searchParams.has('id')) return new Response(encodeRoundContract(ROUND));
    if (u.pathname === '/round') return new Response(roundId(ROUND), { status: 201 });
    if (u.pathname === '/headers') { await held; return new Response(CHAIN.subarray(80 * Number(u.searchParams.get('from') || 0))); }
    if (u.pathname === '/bond') { w.bondReads++; return (i === 7 ? outsider : serve.bonds[i] || rest)(); }
    return new Response('no', { status: 404 });
  };
  const named = await joinFromQuery(`?round=${RID}&node=${SEATS.slice(0, 7).map((s) => s.at).join(',')}&bond=${SEATS[at0].at}/bond`, { kept: false });
  const window = { ARENA_JOIN: { round: RID, state: 'joining' }, ARENA_LINK_LOADS_FIRST: async () => false, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }) };
  named.press = { asked: asked ? { round: RID } : null };
  const settle = () => new Promise((r) => setTimeout(r, 60));   // the wallet's own time: the read ahead's answer lands in it
  // the round's signer list, which the pocket path waits for before it funds (#6990); `noInPrep`: the read ahead's answer lands in that wait
  window.PREP_SIGNER = async () => { if (noInPrep) { free(); await settle(); w.noCameInPrep = !!named.noHome; } return { signerNodes: [] }; };
  if (pocket) window.ARENA_POCKET_FRAMED = { [`${RID}:0`]: { contractHex: 'aa', order: 0 } };
  if (pocket) window.ARENA_POCKET = { spent: async () => ({}), fund: async ({ receive }) => { w.funded++; free(); await settle();
    try { await receive('notes'); w.taken++; } catch (e) { w.back++; return { ok: false, why: `the pocket's notes were not taken here: ${e.message}`, returned: true }; }
    return { ok: true, amountMsat: 120000n }; } };
  const at = (d, o) => Client.at({ ...d, proved: window.ARENA_PROVED_CHAIN }, { ...o, verify, localOk: true }).then((c) => { window.ARENA_PROVED_CHAIN = c.provedChain; return c; });
  const C = { roundPays: () => true, roundKnown: async () => ({ ok: true }), censusConfirmed: () => true,   // kanban #8013: an honest round
    toHex, fromHex, holdJoin: () => {}, joinOver: () => () => true, takeSeatedList: async () => {}, encodeRoundContract, Client: { at }, fetchRandomness: async () => {}, roundLocks: () => true, savedLock: () => null, lockUnsure: () => false, savedLockRaw: () => null, checkedCensusFor: () => null, ledgerFederations: () => [],
    joinFundingPlan: () => ({ coveredBy: 'here', mergeFirst: [] }), playerWallet: async () => ({ balanceMsat: async () => 0n, receiveEcash: async () => { w.rowAtNotes = { ...window.ARENA_POCKET_FRAMED[`${RID}:0`] }; return '{"state":"Success"}'; } }), framedRoundOf: (f, rid, n) => (f || {})[`${rid}:${n}`] || null, locksForRound: async () => ({}), oneRoundNeedMsat: () => 100000n,
    notSpendableYet: () => false, fundPlayerWallet: async () => { if (!pocket) { free(); await settle(); } if (afterFunding) afterFunding(serve); }, isLateJoinRound: () => false, sharesNeededFor: () => 2, lockLine: () => '',
    lockStake: async () => { w.locked++; return { outpoint: { txid: b32(1), outIdx: 0 }, fields: {}, feeGate: { why: '' } }; } };
  const src = `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; };
${cut('    const roundKnown = (roundIdHex, round)', '    function prepRound(')}
${PAGE.includes('const noHomeFor = ') ? cut('    const noHomeFor = ', '    window.ARENA_WARM_SESSION = ') : ''}
    ${cut('    function warmTheSession(named) {', '    // ---------------------------------------------------------------- head-to-head moves')}
    return (async () => { const pays = true, thisJoin = null, earlyDeposit = null, depositEl = null, stageEl = null, donation = { donationMsat: 0n }, donationTarget = null, marketHere = null, signerNodes = null, stake = {}, claimKey = null, seed = null;
      let stakeLock = null; const player = { pubkey: new Uint8Array(32), order: 0 }, keptUseOf = () => ({ use: 'new' }), committedTo = null, namedIn = null, reuse = null, entryBuilt = Promise.resolve();   // the entry is built (kanban #7803)
      const prepRound = () => ({ signer: window.PREP_SIGNER() }), press = named.press, back = null, byAddress = false, newStake = true, whoseLock = {}, keptPress = () => null, givenUp = () => false, vault = () => null, txStep = () => {}, federationTrusted = async () => {};   // the federation question (kanban #6937): page-federation-confirm.test.js
      warmTheSession(named);
      ${cut('      let funding = null;', '      if (pays) {\n        let signerNodes = null;')}
      if (reuse) {
      ${cut('          } else try {\n            // THE DEPOSIT ASKED AT THE START OF THE JOIN', '          // AND WHAT THE COLLECT NEEDS AFTER THE WINDOW')} })();`;
  const timer = (f, ms) => { const t = setTimeout(f, ms); if (ms > 5000) t.unref(); return t; };   // the page's sweep a minute later does not hold the test
  const quiet = { log() {}, warn() {}, error() {} }, t0 = performance.now();
  await new Function('window', 'ARENACLIENT', 'named', 'location', 'console', 'setTimeout', src)(window, C, named, { search: '', hostname: 'localhost', origin: 'https://page.example' }, quiet, timer);
  w.ms = Math.round(performance.now() - t0); w.refused = window.ARENA_JOIN_REFUSED || null; w.noHome = window.ARENA_NO_HOME || new Map();
  // the entry's own proof, after the lock: the same call over the same providers (ARENA_HOSTED_GO)
  w.readsAtLock = w.bondReads;
  w.after = () => at({ headers: named.chain.headers, bonds: named.chain.bonds, committee: named.round.nodes }, { contract: named.round, roundIdGiven: fromHex(RID) });
  return w;
}

for (const pocket of [false, true]) {
  const on = pocket ? 'pocket' : 'no pocket';
  test(`#6656 every seat says no (${on}): refused in words, nothing funded, nothing locked`, async () => {
    const w = await play({ bonds: [no, no], pocket });
    assert.deepEqual([w.funded, w.locked], [0, 0]); assert.match(w.refused, WORDS);
    assert.match(tileWords({ tapped: RID, join: { round: RID, state: 'refused', why: w.refused } }).words, /^Could not start: none of this round's .* Nothing was staked\. Tap to try again\.$/);
  });
  test(`#6656 the no comes while the money is on its way (${on}): nothing locked, a pocket's notes go back untaken`, async () => {
    const w = await play({ bonds: [unproven(0), unproven(1)], pocket, headersHeld: true });
    assert.deepEqual([w.taken, w.locked], [0, 0]); assert.equal(w.back, pocket ? 1 : 0); assert.match(w.refused, WORDS); assert.ok(w.refused.length < 90, 'the plain words, not wrapped in the lock\'s');
  });
  if (pocket) test('#6656 a no that lands while the pocket path waits for the round\'s signer list: the notes go back untaken, nothing staked', async () => {
    const w = await play({ bonds: [unproven(0), unproven(1)], pocket, headersHeld: true, noInPrep: true });
    assert.equal(w.noCameInPrep, true, 'it landed in that wait'); assert.deepEqual([w.taken, w.back, w.locked], [0, 1, 0]); assert.match(w.refused, WORDS);
  });
  test(`#6656 one of several seats proves (${on}): goes on`, async () => {
    for (const bonds of [[no, good(1)], [unproven(0), good(1)]]) { const w = await play({ bonds, pocket }); assert.equal(w.refused, null); assert.equal(w.locked, 1); }
  });
  test(`#6656 all slow, or one no and the rest slow (${on}): goes on as today, with no wait`, async () => {
    let first = true; const slowThenSilent = () => { if (first) { first = false; return late(); } return never(); };
    for (const [bonds, rest] of [[[slowThenSilent], late], [[], late], [[no, no, no, no, no, no, late], no], [[() => new Response('', { status: 502 })], no]]) {
      const w = await play({ bonds, rest, pocket }); assert.equal(w.refused, null); assert.equal(w.locked, 1); assert.ok(w.ms < 1000, `${w.ms} ms`);
    }
  });
}

test('#6656 the proof was good ahead and its seat is gone right before the lock: goes on, and the entry\'s own proof holds from the one read ahead', async () => {
  const w = await play({ bonds: [good(0), good(1)], afterFunding: (s) => { s.bonds = [no, no]; } });
  assert.equal(w.refused, null); assert.equal(w.locked, 1);
  assert.equal((await w.after()).base, 'http://127.0.0.1:9101'); assert.equal(w.bondReads, w.readsAtLock, 'no seat asked again');
});

test('#6656 the link names the bond of a seat outside this round: the clear no of the round\'s own seven counts, a late one of them does not', async () => {
  for (const pocket of [false, true]) { const w = await play({ bonds: [], named: 7, pocket }); assert.deepEqual([w.funded, w.locked], [0, 0]); assert.match(w.refused, WORDS); await assert.rejects(w.after(), /not on this round's committee/); }
  const one = await play({ bonds: [late], named: 7 }); assert.equal(one.locked, 1);
  const has = await play({ bonds: [good(0)], named: 7 }); assert.equal(has.locked, 1); assert.equal((await has.after()).base, 'http://127.0.0.1:9101');
});

test('#6656 a stake a hosted game asked for needs no proven seat: goes on', async () => {
  const w = await play({ bonds: [no, no], asked: true }); assert.equal(w.refused, null); assert.equal(w.locked, 1);
});

test('#6656 a chain that could not be read again is no clear no', async () => {
  const say = (tag, f) => Object.assign(f, { tag }), chain = [BITCOIN_MAINNET_GENESIS_HEADER];
  const at = (proved, headers) => Client.at({ proved, headers, bonds: [say('b', async () => ({ transaction: SEATS[0].tx, branch: [IDS[1]], position: 0 }))] },
    { contract: ROUND, roundIdGiven: roundId(ROUND), verify, localOk: true }).then(() => null, (e) => e);
  const broken = ['x', 'y'].map((t) => say(t, async () => { throw new Error('no answer'); })), whole = ['x', 'y'].map((t) => say(t, async () => chain));
  assert.equal((await at({ ok: true, headers: chain }, broken)).clear, false);
  assert.equal((await at(undefined, whole)).clear, true);
});

test('#6656 the refused round is left out of the tile\'s choice for a minute, the next one is offered', async () => {
  const w = await play({ bonds: [no, no] }), next = 'bb'.repeat(32), gid = toHex(ROUND.gameId), contract = { gameId: ROUND.gameId };
  const row = (id, free = false) => ({ id, free, joinable: true, contract, entryCloseMs: Date.now() + 90000 });
  const rows = (map, list) => new Function('window', 'ARENACLIENT', 'ids', 'id', 'rowHosted', 'tileFrames', 'freeOffered', 'left', 'market', `${cut('      const openRows = () =>', '      // THE TILE\'S OWN VERSION FIRST')}; return openRows();`)(
    { ARENA_LOBBY_ROWS: list, ARENA_NO_HOME: map }, { toHex }, new Set([gid]), gid, () => true, false, true, new Set(), false).map((r) => r.id);
  assert.deepEqual(rows(w.noHome, [row(RID), row(next)]), [next]);
  assert.deepEqual(rows(w.noHome, [row(RID, true)]), [RID], 'a free round takes no stake');
  assert.deepEqual(rows(new Map([[RID, Date.now() - 61000]]), [row(RID)]), [RID]);
});

test('the row says that a ticket pays before its notes are taken, also after a reload', async () => {
  const w = await play({ bonds: [good(0), good(1)], rest: no, pocket: true });
  assert.equal(w.taken, 1); assert.deepEqual([w.rowAtNotes.ticketed, w.rowAtNotes.funded], [true, undefined]);
});
