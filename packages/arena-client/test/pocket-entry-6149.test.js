// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN FRAME SIGNS THE ENTRY ITS POCKET PAYS FOR (kanban #6149, spec ruling 19760): without a tap, so only its own - a round and round key it holds a
// ticket for, a stake no larger than the ticket, one entry a ticket - and the same entry again however often, also after a reload. The lobby keeps each
// entry before it asks, so a join tried again sends the same bytes, and it locks nothing the frame would sign no entry for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO, loadPockets, savePockets, pocketLedger } from '../src/wallet-frame.js';
import { pocketEntries } from '../src/pocket-lobby.js';
import { entryProofHeadersFor } from '../src/client.js';
import { encodeRoundContract, encodeEntryContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret, pocketCapMsat } from '../../arena-protocol/src/pocket.js';
import { pocketEntryDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const pointX = (sk) => schnorr.getPublicKey(sk), verify = (s, m, k) => schnorr.verify(s, m, k), b32 = (n) => new Uint8Array(32).fill(n);
const key = (n) => ({ sk: b32(n), pk: pointX(b32(n)), hex: toHex(pointX(b32(n))) });
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key), NOW = 1_800_000_000_000, SEAT1 = 'https://seat1.testnet.example', SEED = b32(9), SESSION = 'ab'.repeat(32);
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), ridHex = toHex(rid), hexContract = toHex(encodeRoundContract(contract)), CAP = pocketCapMsat(contract);
const idSk = identitySecretFor(SEED), identity = { pubkey: pointX(idSk), sign: (d) => schnorr.sign(d, idSk) };
const ROUND_KEY = pointX(playerSecretFor(SEED, rid, 0));
const keys = { roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: pointX(sk), sign: (d) => schnorr.sign(d, sk) }; }, claimKey: (h) => ({ pubkey: pointX(pocketClaimSecret(SEED, h)) }), consent: () => null };
const store = (m = new Map()) => ({ map: m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } });

/** A login page whose storage is `local`: open() its frame (again: a reload), ask(name, args) in it. */
function loginPage(local = store()) {
  const seats = new Map(SEATS.map((s) => { const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    r.get = (x) => (toHex(x) === ridHex ? { contract: encodeRoundContract(contract) } : null); return [`https://${s.hex.slice(0, 8)}`, { r, s }]; }));
  const fetcher = async (url, init) => { const { r, s } = seats.get(String(url).replace(/\/pocket-ticket$/, ''));
    const got = pocketTicketAsk(JSON.parse(init.body), { round: r, censusFor: () => ({ ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] }), sign: (d) => schnorr.sign(d, s.sk) }); return { status: got.status, json: async () => got.body }; };
  const wallet = { balanceMsat: async () => '3000000', sendEcash: async (m) => JSON.stringify({ ecash: `notes:${m}` }), receiveEcash: async () => JSON.stringify({ state: 'Success' }) };
  let f;
  const open = () => { const pockets = loadPockets(local, NOW); f = walletFrameServer({ pockets, persist: () => savePockets(local, pockets), ledger: pocketLedger(local), nodes: [{ node: SEATS[0].hex, endpoint: SEAT1 }], parentOrigin: SEAT1, wallet, identity, verify, keys,
    committeeOf: async () => ({ ok: true, seats: [...seats].map(([endpoint, { s }]) => ({ pubkey: s.hex, endpoint })) }), fetcher, now: () => NOW }); };
  open();
  const ask = (name, args = {}) => f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: name, args }, SEAT1);
  return { local, open, ask, fund: () => ask('pocket.fund', { contract: hexContract, needMsat: String(CAP), session: SESSION, order: 0 }), sign: (e, over) => ask('pocket.entry', { round: ridHex, session: SESSION, entry: toHex(encodeEntryContract(e)), ...over }) };
}
const entry = (tag = 1, over = {}) => ({ roundId: rid, playerPubkey: ROUND_KEY, sessionPubkey: b32(4), stakeMsat: contract.stakeMsat, feeMsat: 0n, donationMsat: 0n, joinTick: 0, stakeCommitment: b32(5), vssSharesRef: b32(6), worldSecret: b32(tag),
  stakePoint: Uint8Array.from([2, ...key(33).pk]), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(8), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), federationId: contract.federationId, ...over });

test('the frame signs the entry of its ticket, and the same one again after a reload; a second entry for that ticket is refused and named', async () => {
  const p = loginPage(), e = entry();
  assert.deepEqual([(await p.sign(e)).ok, (await p.sign(e)).noTicket], [false, true], 'before a ticket: nothing to sign');
  assert.equal((await p.fund()).ok, true);
  const free = await p.ask('pocket.entry', { round: ridHex, session: SESSION });
  assert.deepEqual([free.ok, free.signed], [true, null]);
  const first = await p.sign(e);
  assert.equal(first.ok, true, first.why);
  assert.equal(verify(fromHex(first.sig), pocketEntryDigest(entryId(e)), ROUND_KEY), true);
  p.open();
  const again = await p.sign(e);
  assert.equal(verify(fromHex(again.sig), pocketEntryDigest(entryId(e)), ROUND_KEY), true, 'after a reload of the frame');
  const second = await p.sign(entry(2));
  assert.deepEqual([second.ok, second.sig, second.signed], [false, undefined, toHex(entryId(e))]);
  assert.equal((await p.ask('pocket.entry', { round: ridHex, session: SESSION })).signed, toHex(entryId(e)));
});

test('the frame signs no entry of another round or key, above the ticket\'s amount, or asked by another session', async () => {
  const p = loginPage();
  await p.fund();
  const no = { 'another round': [entry(1, { roundId: b32(0x55) }), /another round/], 'another key': [entry(1, { playerPubkey: key(44).pk }), /another key/], 'a larger stake': [entry(1, { stakeMsat: CAP + 1n }), /more than the ticket/] };
  for (const [what, [e, why]] of Object.entries(no)) { const r = await p.sign(e); assert.deepEqual([r.ok, r.sig], [false, undefined], what); assert.match(r.why, why); }
  assert.match((await p.sign(entry(), { session: 'cd'.repeat(32) })).why, /not from that pocket's session key/);
  assert.match((await p.sign(entry(), { entry: 'zz' })).why, /not an entry/);
  assert.equal((await p.ask('pocket.entry', { round: ridHex, session: SESSION })).signed, null, 'and none of them used the ticket up');
  assert.equal((await p.sign(entry())).ok, true);
  assert.equal((await p.ask('pocket.entry', { round: ridHex, session: SESSION, order: 1 })).noTicket, true, 'the player\'s next order in that round is not this ticket\'s');
});

test('two entries asked at once: one is signed', async () => {
  const p = loginPage();
  await p.fund();
  assert.deepEqual((await Promise.all([p.sign(entry(1)), p.sign(entry(2))])).map((r) => r.ok).sort(), [false, true]);
});

/** The lobby's entries over that login page; `session` the tab's storage, `down` how many asks the frame does not answer. */
function lobby(p, { session = store(), funded = true, down = 0 } = {}) {
  let ms = 0;
  const P = { entrySig: async (round, order, e) => (down-- > 0 ? { ok: false, why: 'the wallet did not answer' } : p.ask('pocket.entry', { round, order, session: SESSION, ...(e !== undefined && { entry: e }) })) };
  return { session, ...pocketEntries({ pocket: () => P, framed: () => ({ [`${ridHex}:0`]: { contractHex: hexContract, order: 0, funded } }), session, now: () => ms, sleep: async (n) => { ms += n; } }) };
}
const LOCK = entry().stakeLockOutpoint;

test('a join tried again after a reload finds its entry and secrets, and the frame signs the same bytes', async () => {
  const p = loginPage(), a = lobby(p);
  await p.fund();
  assert.equal(await a.kept(ridHex, 0, LOCK, 'move:1'), null);
  assert.equal(await a.refusal(ridHex), null, 'free to lock');
  const sig = await a.sign(ridHex, 0, encodeEntryContract(entry()), { choice: 'move:1', keep: { salt: 'aa' } });
  assert.match(sig, /^[0-9a-f]{128}$/);
  p.open();
  const b = lobby(p, { session: a.session, down: 2 }), kept = await b.kept(ridHex, 0, LOCK, 'move:1');
  assert.deepEqual([toHex(entryId(kept.entry)), kept.keep], [toHex(entryId(entry())), { salt: 'aa' }]);
  assert.match(await b.sign(ridHex, 0, encodeEntryContract(kept.entry), { choice: 'move:1', keep: kept.keep }), /^[0-9a-f]{128}$/, 'a frame that does not answer is asked again');
  await assert.rejects(b.kept(ridHex, 0, LOCK, 'move:2'), (e) => e.stop && /signed your first choice/.test(e.message));
  assert.match(await b.refusal(ridHex), /signed an entry for this round already.*Nothing was locked/);
});

test('a frame that signed nothing yet leaves the choice free; one that cannot sign stops the entry before a lock and before it goes out', async () => {
  const p = loginPage();
  await p.fund();
  const dead = lobby(p, { down: 1e9 });
  await assert.rejects(dead.sign(ridHex, 0, encodeEntryContract(entry()), { choice: 'move:1' }), (e) => e.stop && /It was not sent/.test(e.message));
  assert.match(await dead.refusal(ridHex), /cannot sign this entry.*Nothing was locked/);
  assert.equal(await lobby(p, { session: dead.session }).kept(ridHex, 0, LOCK, 'move:2'), null, 'another choice: a new entry');
  const cleared = loginPage();
  assert.match(await lobby(cleared).refusal(ridHex), /no longer holds this round's ticket/);
  assert.equal(await lobby(cleared, { funded: false }).refusal(ridHex), null, 'money that came another way needs no ticket');
  assert.equal(await lobby(cleared, { funded: false }).sign(ridHex, 0, encodeEntryContract(entry()), { choice: 'run' }), '');
});

test('the client\'s join carries the signature behind its proof, and a stop is not swallowed', async () => {
  const e = entry(), id = entryId(e), bytes = encodeEntryContract(e), session = async () => new Uint8Array(64).fill(1);
  let given = null;
  const h = await entryProofHeadersFor(id, session, async (_digest, eid, b) => { given = [eid, b]; return new Uint8Array(64).fill(2); }, bytes);
  assert.equal(h[ENTRY_PROOF_HEADER], '01'.repeat(64) + '02'.repeat(64));
  assert.deepEqual(given, [id, bytes]);
  await assert.rejects(entryProofHeadersFor(id, session, async () => { throw Object.assign(new Error('not signed'), { stop: true }); }, bytes), /not signed/);
  assert.equal((await entryProofHeadersFor(id, session, async () => { throw new Error('a day round\'s frame is gone'); }, bytes))[ENTRY_PROOF_HEADER], '01'.repeat(64));
});

test('the page keeps the hidden move of an entry it sends again, whether the frame does not sign or no seat takes it', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), from = page.indexOf("if (joinAs.way === 'move') {");
  const branch = page.slice(from, page.indexOf('window.ARENA_HIDDEN = { round: named.roundIdHex', from));
  const [, body] = /const forgetUnsent = \(\) => \{(.*)\};/.exec(branch), forgets = (hiddenKept, back = null) => { let n = 0; new Function('hiddenKept', 'back', 'forgetHidden', 'named', body)(hiddenKept, back, () => { n++; }, { roundIdHex: 'ab' }); return n; };
  assert.deepEqual([forgets(null), forgets({ entry: {} }), forgets(null, { sent: true })], [1, 0, 0]);
  assert.equal(branch.split('forgetHidden(').length - 1, 1, 'the branch forgets a move nowhere else');
  assert.equal(branch.split('forgetUnsent();').length - 1, 2);
});
