// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4027 (follow-up of #4017 / #3945 / #3946): more answers of one seat the page still read whole with r.json() or
// r.arrayBuffer() before it looked at the size -
//   - client.js: POST /entry's and POST /round's 201, GET /entry?id= (entryFor and the agreement check across seats), GET /round?id=
//     (roundFor), GET /receipts, GET /transcript (resume and the home seat's forgery check), GET /batch-signatures, GET /checkpoints,
//     GET /lock-settlement, and a donation payee's LNURL pay request and its callback;
//   - join.js: GET /randomness, GET /claim-key, GET /identity, GET /committee?role=settlement.
// One seat streams 96 MB (a gzip answer inflating to ~100 MB): the tab held all of it. Each answer is now read up to its own bound,
// and over it that seat counts as not answering. An honest answer still works.
import './held-games-3967.js';   // kanban #3967 (2.0): the page has read its games (signed manifests, census listing)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fetchRandomness, attestedClaimKey, identityAt, forgetIdentities, fetchSettlementSignerNodes, entryFor as entryOfRound } from '../src/join.js';
import { Client, postEntry } from '../src/client.js';
import { SEAT_TEXT_MAX } from '../src/reread.js';
import { pageCurve } from '../src/page-curve.js';
import { feldmanGroup } from '../../arena-node/src/curve.js';
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { TRUCK_68E2_HASH } from '../../nextblock/plugin/truck-cores.js';

// the bounds this fix sets (module-private, so named here as the fix states them)
const ID_ANSWER = 1024, CONTRACT = 64 * 1024, LNURL = 64 * 1024, SEAT_KEY = 1024, SIGNERS = 64 * 1024;
const RECEIPTS = 16 * 1024 * 1024, TRANSCRIPT = 16 * 1024 * 1024, CHECKPOINTS = 2 * 1024 * 1024;
const MB = 1024 * 1024;
const BAD_TOTAL = 96 * MB;
const CHUNK = 4096;
// the seat streams BAD_TOTAL bytes of `fill`, CHUNK at a time, counting what the page pulled
function hugeBody(counter, fill = 0x20) {
  const chunk = new Uint8Array(CHUNK).fill(fill);
  let sent = 0;
  return new ReadableStream({
    pull(c) { if (sent >= BAD_TOTAL) { c.close(); return; } sent += chunk.length; counter.pulled += chunk.length; c.enqueue(chunk); },
  });
}
const huge = (counter, status = 200, fill) => new Response(hugeBody(counter, fill), { status });
// "cut at the bound": the page read no more than the bound and the few chunks a stream reader has in flight
const cutAt = (counter, bound, what) => assert.ok(counter.pulled <= bound + 4 * CHUNK,
  `${what}: read ${counter.pulled} bytes of one seat's 96 MB answer (bound ${bound})`);
const fresh = () => ({ pulled: 0 });
const why = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };

const b32 = (n) => new Uint8Array(32).fill(n);
const CONTRACT_HEX = readFileSync(new URL('./page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const PLAIN = decodeRoundContract(fromHex(CONTRACT_HEX));
const PLAIN_ID = roundId(PLAIN);

// the Client methods read the global fetch
async function withFetch(fake, fn) {
  const was = globalThis.fetch;
  globalThis.fetch = fake;
  try { return await fn(); } finally { globalThis.fetch = was; }
}
let n = 0;
const client = () => new Client({ base: `http://seat${++n}.test`, core: {}, sign: async () => new Uint8Array(64), verify: () => true });

// ---- client.js ----

test('client.js postEntry: a huge 201 is no answer, a huge refusal is cut at the bound; an honest 201 is taken', async () => {
  let c = fresh();
  const over = await why(postEntry('http://seat.test/entry', new Uint8Array(8), { fetcher: async () => huge(c, 201), tries: 1 }));
  cutAt(c, ID_ANSWER, 'POST /entry (201)');
  assert.match(over, /more than 1024/);
  c = fresh();
  const refused = await why(postEntry('http://seat.test/entry', new Uint8Array(8), { fetcher: async () => huge(c, 409, 0x61), tries: 1 }));
  cutAt(c, SEAT_TEXT_MAX, 'POST /entry (409)');
  assert.match(refused, /^the node refused the entry: a{100}/);
  const honest = await postEntry('http://seat.test/entry', new Uint8Array(8), { fetcher: async () => new Response(b32(0xee), { status: 201 }), tries: 1 });
  assert.equal(honest.status, 201);
  assert.deepEqual(honest.bytes, b32(0xee));
  assert.match(await why(postEntry('http://seat.test/entry', new Uint8Array(8), { fetcher: async () => new Response('that round is closed\n', { status: 409 }), tries: 1 })),
    /: that round is closed$/);
});

test('client.js openRound: a huge 201 to POST /round is no answer; the honest round id is taken', async () => {
  const c = fresh();
  const over = await why(withFetch(async () => huge(c, 201), () => client().openRound({ ...PLAIN, nodes: [...PLAIN.nodes] })));
  cutAt(c, ID_ANSWER, 'POST /round (201)');
  assert.match(over, /more than 1024/);
  const id = await withFetch(async () => new Response(PLAIN_ID, { status: 201 }), () => client().openRound({ ...PLAIN, nodes: [...PLAIN.nodes] }));
  assert.equal(toHex(id), toHex(PLAIN_ID));
});

test('client.js entryFor / roundFor: a huge 200 is no answer; an honest round contract is taken', async () => {
  for (const [name, call] of [['entryFor', (x) => x.entryFor(b32(9))], ['roundFor', (x) => x.roundFor(PLAIN_ID)]]) {
    const c = fresh();
    const said = await why(withFetch(async () => huge(c), () => call(client())));
    cutAt(c, CONTRACT, name);
    assert.match(said, /more than 65536/, name);
  }
  const round = await withFetch(async () => new Response(fromHex(CONTRACT_HEX)), () => client().roundFor(PLAIN_ID));
  assert.equal(toHex(roundId(round)), toHex(PLAIN_ID));
});

test('client.js recoverReceipts, resume, carriedHead: the home seat\'s huge /receipts, /transcript and /checkpoints are cut at their caps', async () => {
  const where = { roundId: b32(7), entryId: b32(8) };
  let c = fresh();
  assert.match(await why(withFetch(async () => huge(c), () => client().recoverReceipts(where))), /more than one node's answer may be/);
  cutAt(c, RECEIPTS, 'GET /receipts');
  assert.deepEqual(await withFetch(async () => new Response(new Uint8Array(0)), () => client().recoverReceipts(where)), []);
  c = fresh();
  assert.match(await why(withFetch(async () => huge(c), () => client().resume(where))), /the node's transcript: more than/);
  // 2.0 (kanban #4093): resume signs its inputs read, and to sign it first reads the entry (entryFor, bounded at CONTRACT) from the same seat
  cutAt(c, TRANSCRIPT + CONTRACT + 4 * CHUNK, 'GET /transcript');
  c = fresh();
  const seat = async (url) => (new URL(url).pathname === '/checkpoints' ? huge(c) : new Response(new Uint8Array(0)));
  assert.match(await why(withFetch(seat, () => client().carriedHead(where))), /more than/);
  cutAt(c, CHECKPOINTS, 'GET /checkpoints');
});

const SET = TEST_DONATION_SET_REGTEST;
const paying = { id: b32(0x21), stakeMsat: 100000n, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: fromHex(TRUCK_68E2_HASH), federationId: TEST_FEDERATION_ID };
const locked = {
  claimKey: { ok: true, ref: new Uint8Array(32).fill(0x9a) },
  stakeLock: { outpoint: { txid: new Uint8Array(32).fill(0xd8), outIdx: 0 }, fields: { paymentImage: { kind: 'point', bytes: Uint8Array.of(2, ...new Uint8Array(32).fill(0x6c)) } } },
};
const donor = () => ({ ...entryOfRound(paying, { seed: b32(0x5e), curve: feldmanGroup, random: (k) => new Uint8Array(randomBytes(k)), donationMsat: 2000n, ...locked }), roundId: b32(0x21) });

test('client.js payDonation: a payee\'s huge pay request and a huge callback answer are cut at the bound; that share is not paid', async () => {
  for (const at of ['pay request', 'callback']) {
    const c = fresh();
    const fetcher = async (url) => {
      if (at === 'pay request' || /amount=/.test(String(url))) return huge(c);
      return new Response(JSON.stringify({ tag: 'payRequest', callback: `${String(url)}/cb`, metadata: JSON.stringify([['text/plain', 'test']]),
        minSendable: 1, maxSendable: 1000000000, commentAllowed: 64 }));
    };
    const x = client();
    x.stakeCommitted = true;
    let paid = 0;
    const said = await x.payDonation(donor(), SET, { fetcher, random: (k) => new Uint8Array(randomBytes(k)), payWith: async () => { paid++; return { ok: false }; } });
    cutAt(c, LNURL * SET.recipients.length, `the ${at}`);
    assert.equal(paid, 0, `a ${at} over the bound was paid`);
    assert.equal(said.failed && said.failed.length, SET.recipients.length, `${at}: ${(said.failed || []).map((f) => f.why).join('; ') || said.why}`);
    for (const f of said.failed) assert.match(f.why, /did not answer: its answer is over 65536 bytes/);
  }
});

// ---- join.js ----

test('join.js fetchRandomness: one seat\'s huge answer is cut at the bound and refused by name; the honest 32 bytes are taken', async () => {
  const c = fresh();
  const fetcher = async (url) => (new URL(url).host === 'bad.test' ? huge(c) : new Response(b32(0xbe)));
  const said = await fetchRandomness(toHex(b32(0x31)), ['https://good.test', 'https://bad.test', 'https://good2.test'], { fetcher }).catch((e) => ({ error: e.message }));
  cutAt(c, SEAT_KEY, 'GET /randomness');
  assert.ok(!said.error, said.error);
  assert.equal(toHex(said.randomness), toHex(b32(0xbe)));
  assert.equal(said.agreed, 2);
  assert.deepEqual(said.refused, ['https://bad.test: its answer is more than 1024 bytes']);
});

test('join.js attestedClaimKey: one seat\'s huge /claim-key answer is cut at the bound and refused by name', async () => {
  const c = fresh();
  const said = await attestedClaimKey({ round: { id: b32(0x31), settlementSlots: 7 }, signerNodes: [], nodes: ['https://bad.test'], curve: pageCurve,
    fetcher: async () => huge(c), timeoutMs: 5000 }).catch((e) => ({ error: e.message }));
  cutAt(c, SEAT_KEY, 'GET /claim-key');
  assert.match(JSON.stringify(said), /bad\.test: its answer is more than 1024 bytes/);
});

test('join.js identityAt: a huge /identity answer is no answer; an honest key is taken', async () => {
  forgetIdentities();
  const c = fresh();
  assert.match(await why(identityAt(async () => huge(c), 'https://bad.test')), /more than 1024/);
  cutAt(c, SEAT_KEY, 'GET /identity');
  assert.equal(await identityAt(async () => new Response(b32(0x42)), 'https://good.test'), toHex(b32(0x42)));
  forgetIdentities();
});

test('join.js fetchSettlementSignerNodes: one seat\'s huge answer is cut at the bound; the honest seat\'s signer list is taken', async () => {
  const c = fresh();
  const keys = new Uint8Array([...b32(1), ...b32(2), ...b32(3)]);
  const fetcher = async (url) => (new URL(url).host === 'bad.test' ? huge(c) : new Response(keys));
  const said = await fetchSettlementSignerNodes(toHex(b32(0x31)), ['https://bad.test', 'https://good.test'], { fetcher }).catch((e) => ({ error: e.message }));
  cutAt(c, SIGNERS, 'GET /committee?role=settlement');
  assert.ok(!said.error, said.error);
  assert.deepEqual(said.signerNodes.map(toHex), [b32(1), b32(2), b32(3)].map(toHex));
  assert.deepEqual(said.refused, ['https://bad.test: its answer is more than 65536 bytes']);
});

// ---- and no other door reads a seat's answer whole ----
// The doors above without a light test of their own (the agreement check across seats, the home seat's forgery check, the batch
// signatures of a resume, /lock-settlement in the final mark's catch-up) read through the same bytesCapped / readJsonUpTo calls.
// This holds the two files to that: the only whole reads left are the stand-in fallbacks of the bounded helpers.
test('client.js and join.js: no seat answer is read whole with r.json() or r.arrayBuffer() any more', () => {
  for (const file of ['client.js', 'join.js']) {
    const src = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').split('\n');
    const whole = src.map((line, i) => [i + 1, line]).filter(([, line]) => !/^\s*(\/\/|\*)/.test(line) && /\.(json|arrayBuffer)\(\)/.test(line))
      .filter(([, line]) => !/typeof r\.arrayBuffer === 'function' \? new Uint8Array\(await r\.arrayBuffer\(\)\)/.test(line));
    assert.deepEqual(whole, [], `${file} still reads whole: ${whole.map(([l, s]) => `${l}: ${s.trim().slice(0, 100)}`).join(' | ')}`);
  }
});
