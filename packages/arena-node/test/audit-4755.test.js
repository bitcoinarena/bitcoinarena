// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4755 (audit wf20 d1-page-hosting-1): the hosted Rock Paper Scissors client checked lock-set certificates against `round.nodes` - the
// contract the FIRST seat whose GET /round hashes to the round id served (join.js fetchRound). From protocol 2 on the id hashes the contract with
// `nodes` emptied, so that seat (rank 1 of the handoff; it need not host) could name a committee of its own key, serve a lock set only that key
// signs without the player's entry, and the honest client never revealed: the player's paid entry FORFEITed.
// SAFE BEHAVIOUR: the committee the hosted RPS client checks against is the handoff's verified draw (rps.js committeeKeysOf), so the honest
// seats' certificate holding the entry stands, the forged one does not, and the reveal is posted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { GAMES, LIBS } from '../../../tools/hosted-games/client.mjs';
import { fetchRound } from '../../arena-client/src/join.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { lockSetOf, lockSetId, lockSetSignatureId, encodeLockSetCertificate } from '../../arena-protocol/src/lock-set.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
function frozenLibOf(game) {
  const libs = GAMES[game].libs || LIBS;
  const path = libs.find((l) => l[0] === 'client')[1];
  const ctx = { module: { exports: {} }, TextEncoder, TextDecoder, URL, crypto: webcrypto, AbortController, AbortSignal, setTimeout, clearTimeout,
    console, Uint8Array, fetch: async () => { throw new Error('no network in this test'); } };
  ctx.globalThis = ctx; ctx.window = ctx; ctx.self = ctx;
  runInNewContext(readFileSync(join(ROOT, path), 'utf8'), ctx);
  return ctx.module.exports;
}
function rpsParts() {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-games/rps.js'), 'utf8'), { window: W, URL, TextEncoder, globalThis: W });
  return W.ARENA_RPS;
}

const b32 = (n) => new Uint8Array(32).fill(n);
const secrets = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(0x31 + i));
const honestKeys = secrets.map((s) => schnorr.getPublicKey(s));
const fakeSecret = new Uint8Array(32).fill(0x77);
const CLOSE = BigInt(Date.now() - 4000);
const ROUND = {
  protocolVersion: 40, networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x67), simCoreHash: b32(1),
  startTimeMs: CLOSE - 60000n, entryCloseMs: CLOSE, objectionWindowMs: 60000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: CLOSE - 120000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: honestKeys,
};

test('#4755: rank 1 seat rewrites the unsigned `nodes` of a hosted RPS round; the client checks the handoff\'s committee and reveals', async () => {
  const C = frozenLibOf('rock-paper-scissors');
  const R = rpsParts();
  assert.equal(typeof R.committeeKeysOf, 'function', 'rps.js takes the committee from the handoff (committeeKeysOf)');
  const rid = roundId(ROUND), ridHex = toHex(rid);
  const forged = { ...ROUND, nodes: [schnorr.getPublicKey(fakeSecret)] };
  assert.equal(toHex(roundId(forged)), ridHex, 'the id does not hash `nodes`: the forged contract is the same round');
  const MINE = 'a1'.repeat(32), THEIRS = 'b2'.repeat(32);
  const at = CLOSE + 1500n;
  const certOf = (entries, sks) => {
    const set = lockSetOf({ roundId: rid, entries });
    return toHex(encodeLockSetCertificate({ set, sigs: sks.map((sk) => ({ key: schnorr.getPublicKey(sk), atMs: at, sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs: at }), sk) })).sort((a, b) => (toHex(a.key) < toHex(b.key) ? -1 : 1)) }));
  };
  const honestCert = certOf([MINE, THEIRS], secrets.slice(0, 6));
  const forgedCert = certOf([THEIRS], [fakeSecret]);
  const seats = ['https://evil.example', ...[2, 3, 4, 5, 6, 7].map((i) => `https://seat${i}.example`)];
  // the handoff the login page made: the drawn keys in rank order (rank 1 is the hostile seat, holding an honest drawn key)
  const handoff = { round: ridHex, committee: honestKeys.map((k, i) => ({ node: toHex(k).toUpperCase(), endpoint: seats[i] })) };
  const posted = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetcher = async (url) => {
    const u = String(url);
    const evil = u.startsWith('https://evil.example');
    if (u.includes('/round?id=')) return new Response(encodeRoundContract(evil ? forged : ROUND), { status: 200 });
    if (u.includes('/lock-set?')) return json(200, { required: true, certificate: evil ? forgedCert : honestCert });
    if (u.includes('/reveal')) { posted.push(u); return json(201, { held: true, fresh: true }); }
    return json(404, {});
  };
  const { contract: round } = await fetchRound(ridHex, seats, { fetcher });
  assert.deepEqual(round.nodes.map((k) => toHex(k)), [toHex(forged.nodes[0])], 'the attack holds: the first seat\'s forged `nodes` is what fetchRound hands over');
  const committee = Array.from(R.committeeKeysOf(handoff));   // (an array of the vm realm, copied into this one)
  assert.deepEqual(committee, honestKeys.map((k) => toHex(k)), 'the committee is the handoff\'s drawn keys, lowercase, in rank order');
  let t = Date.now();
  const said = await C.revealWhenCertified({ roundIdHex: ridHex, entryIdHex: MINE, move: 1, salt: new Uint8Array(32), nodes: seats,
    committee, verify: (sig, msg, key) => schnorr.verify(sig, msg, key), entryCloseMs: round.entryCloseMs,
    sign: async () => new Uint8Array(64), fetcher, now: () => t, sleep: async (ms) => { t += ms; } });
  assert.ok(!said.notCertified && !said.void, 'one seat\'s forged committee made the hosted client drop its reveal: ' + said.why);
  assert.ok(posted.length >= 6, 'the reveal is posted to the seats');
  // the page itself hands revealWhenCertified that committee, not the served contract's nodes
  const src = readFileSync(join(ROOT, 'tools/hosted-games/rps.js'), 'utf8');
  assert.ok(!/committee:\s*\(round\.nodes/.test(src), 'rps.js no longer checks certificates against round.nodes');
  assert.match(src, /committee:\s*committeeKeysOf\(h\)/);
  // malformed or repeated handoff entries are left out
  assert.deepEqual(Array.from(R.committeeKeysOf({ committee: [{ node: 'zz' }, { node: toHex(honestKeys[0]) }, { node: toHex(honestKeys[0]) }, null] })), [toHex(honestKeys[0])]);
  assert.deepEqual(Array.from(R.committeeKeysOf(null)), []);
});
