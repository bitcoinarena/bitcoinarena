// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT THAT MISSED ITS SEATING PULLS THE ROUND'S ENTRIES BEFORE IT TAKES A PEER'S CERTIFICATE AFTER ENTRY CLOSE (kanban #5216, ruling #5206 c15419
// point 2), through the real server path: server.js pullRoundEntries reads the drawn seats' GET /api/round-result and takes an entry with
// takeAcceptedEntry (a threshold of holders or signed results, the bytes hashed to the id, of this round). first-seating-checkin-5108 stubs the pull.
// One served seat (A) holds the round and no entry; its two drawn peers (B, C) are plain HTTP servers that answer what each test says. A census of
// three bonds (the announced-endpoints-757 wiring), settlement and game slots 2 (threshold 2), protocol 2; the entry close was hours ago.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { openStore, adoptIdentity } from '../src/store.js';
import { serve } from '../src/server.js';
import { Roster } from '../src/roster.js';
import { signSeating, encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { encodeRoundContract, decodeRoundContract, encodeEntryContract, entryId, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { chainOf, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { bondSetFor } from '../src/curve.js';
import { bondFor } from './curve.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const keyOf = (b) => { const secret = b32(b); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const HEIGHT = 900000, TIP = HEIGHT + 10, FROM = HEIGHT - 20, SPACING = 600;
// the chain's blocks end about now, so the round's entry close (block 15's time + 200 s) is some hours back: inside the pull's 24 h
const BASE = Math.floor(Date.now() / 1000) - (TIP - FROM + 2) * SPACING;
const timeOf = (i) => BASE + i * SPACING;
const COMMITTEE_MS = BigInt(BASE + 15 * SPACING) * 1000n;
const ROLES = ['game', 'settlement'];
const NOT_AFTER_CLOSE = /its entry close has passed and it holds no verified entry or lock/;

const advertFor = (key, endpoint) => ({
  nodePubkey: key, operatorId: 'operator', protocolVersions: [2], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint, region: 'eu-west',
  capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: b32(3), guardianOf: [], timestamp: BigInt(BASE) * 1000n,
});
const bondOf = (key, n, endpoint) => bondTransaction(advertFor(key, endpoint), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(key) });
const chainWith = (bonds, contract) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  if (contract) blocks[1] = { transactions: [publicationOf(contract)] };
  return chainOf(blocks, FROM, { timeOf });
};
const contractFor = (nodes, censusRoot, extra = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, protocolVersion: 2,
  gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs: COMMITTEE_MS, startTimeMs: COMMITTEE_MS + 60500n, entryCloseMs: COMMITTEE_MS + 200000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes, ...extra,
});
// a free entry of round `rid`, its bytes and id
const entryOf = (rid, n) => {
  const fields = {
    roundId: rid, playerPubkey: keyOf(0x60 + n).pubkey, sessionPubkey: keyOf(0x70 + n).pubkey, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: entryFeeMsat(0n), donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  };
  return { bytes: encodeEntryContract(fields), hex: toHex(entryId(fields)) };
};

// A PEER (B or C): GET /api/round-result lists `view` (entry ids, any strings), GET /entry?id= answers `entries[id]` (bytes), GET /seating the
// certificate of the role; every other door answers what a seat with nothing to say would. `asked`: every request it got, path and query.
// `held[path]`: a promise the door at that path waits on before it answers.
const peer = () => new Promise((resolve) => {
  const p = { view: [], entries: {}, certs: {}, asked: [], held: {} };
  p.server = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    p.asked.push(`${u.pathname}${u.search}`);
    if (p.held[u.pathname]) await p.held[u.pathname];
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/api/round-result') return json(200, { players: p.view.map((entry) => ({ entry })) });
    if (u.pathname === '/entry') { const b = p.entries[u.searchParams.get('id')]; if (!b) { res.writeHead(404); return res.end('no such entry'); } res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(Buffer.from(b)); }
    if (u.pathname === '/seating') { const c = p.certs[u.searchParams.get('role')]; return c ? json(200, { cert: c }) : json(404, {}); }
    if (u.pathname === '/seating-batch') return json(200, { rounds: {} });
    res.writeHead(404); res.end('no such door');
  });
  p.server.listen(0, '127.0.0.1', () => { p.base = `http://127.0.0.1:${p.server.address().port}`; resolve(p); });
});

// THE WORLD: seat A served with seating on, over a census of A, B and C; the round opened at A with no entry. certOf(role): the certificate its
// first two drawn sign, which B and C hand at GET /seating. `logs`: A's console lines. `tickMs`: A's seating tick (ARENA_SEATING_TICK_MS).
async function world(t, { tickMs = null } = {}) {
  const env = { ARENA_SEEN_REACH: '0', ...(tickMs ? { ARENA_SEATING_TICK_MS: String(tickMs) } : {}) };   // the peers answer no /identity
  for (const [k, v] of Object.entries(env)) {
    const prior = process.env[k];
    process.env[k] = v;
    t.after(() => { if (prior === undefined) delete process.env[k]; else process.env[k] = prior; });
  }
  const logs = [];
  const log = console.log;
  t.mock.method(console, 'log', (...a) => { logs.push(a.map(String).join(' ')); if (process.env.PULL_TEST_LOG) log(...a); });
  const [b, c] = [await peer(), await peer()];
  t.after(() => { b.server.close(); c.server.close(); });
  const ka = keyOf(0x11), kb = keyOf(0x12), kc = keyOf(0x13);
  const keys = [ka.pubkey, kb.pubkey, kc.pubkey];
  const bonds = [bondOf(keys[0], 1, 'ws://127.0.0.1:1'), bondOf(keys[1], 2, b.base.replace('http', 'ws')), bondOf(keys[2], 3, c.base.replace('http', 'ws'))];
  const view = chainWith(bonds);
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, {
    contract: decodeRoundContract(encodeRoundContract(contractFor(keys, b32(2)))), bond: bondSetFor('regtest'),
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; },
  });
  assert.equal(census.ok, true, census.why);
  const contract = contractFor(keys, census.root);
  const published = chainWith(bonds, contract);
  const named = beaconFromChain(contract, { headers: published.blocks.map((x) => x.header), firstHeight: published.firstHeight });
  const beacon = { hash: named.hash, height: named.height, timeMs: named.timeMs };
  const chain = { chainFor: () => published, randomnessFor: () => beacon };
  const db = openStore(':memory:');
  adoptIdentity(db, ka.secret);
  const a = await serve(db, { plugins: HOSTED, port: 0, funded: () => true, seatingOn: true, ...chain });
  t.after(() => a.close());
  const rid = a.round.open(contract);
  const roster = new Roster(a.round, chain);
  const joined = roster.assignSignerNodes(rid);
  assert.equal(joined.ok, true, joined.why);
  const secretOf = new Map([[toHex(ka.pubkey), ka.secret], [toHex(kb.pubkey), kb.secret], [toHex(kc.pubkey), kc.secret]]);
  const made = new Map();
  const certOf = (role) => made.get(role) || made.set(role, makeCert(role)).get(role);
  const makeCert = (role) => {
    const drawn = roster.committeeFor(rid, role);
    assert.equal(drawn.ok, true, drawn.why);
    const seated = drawn.drawn.slice(0, 2).map((e) => e.pubkey);
    const signatures = seated.map((k) => ({ nodePubkey: k, signature: signSeating({ roundId: rid, role, seated }, (d) => schnorr.sign(d, secretOf.get(toHex(k)))) }));
    return toHex(encodeSeatingCertificate({ roundId: rid, role, seated, signatures }));
  };
  for (const p of [b, c]) for (const role of ROLES) p.certs[role] = certOf(role);
  const at = (path, init) => fetch(`http://127.0.0.1:${a.port}${path}`, init);
  const status = async (path) => { const r = await at(path); await r.arrayBuffer(); return r.status; };
  return { a, b, c, db, rid, ridHex: toHex(rid), contract, certOf, logs, at, status };
}

// a peer's certificate handed to A by POST /seating: refused for want of an entry, and that refusal starts the pull
const postCert = async (w, role = 'game') => {
  const r = await w.at('/seating', { method: 'POST', body: Buffer.from(w.certOf(role), 'hex') });
  return { status: r.status, why: await r.text() };
};
const until = async (ok, ms = 15000) => { for (const stop = Date.now() + ms; Date.now() < stop; await new Promise((r) => setTimeout(r, 50))) if (await ok()) return true; return false; };
const asked = (p, path) => p.asked.filter((x) => x.startsWith(path));

test('#5216 a seat that missed its seating, after entry close: its two drawn peers hold an entry (the threshold) - it pulls the entry, then holds the certificate', async (t) => {
  const w = await world(t);
  const e = entryOf(w.rid, 1);
  for (const p of [w.b, w.c]) { p.view = [e.hex]; p.entries[e.hex] = e.bytes; }
  assert.equal(await w.status(`/entry?id=${e.hex}`), 404, 'A holds no entry to begin with');
  assert.equal(await w.status(`/seating?round=${w.ridHex}&role=game`), 404, 'A holds no certificate to begin with');
  const first = await postCert(w);
  assert.equal(first.status, 409, `the first certificate is not kept before an entry is held: ${first.why}`);
  assert.match(first.why, NOT_AFTER_CLOSE);
  assert.ok(await until(async () => (await w.status(`/entry?id=${e.hex}`)) === 200), 'the entry the threshold of drawn seats holds is pulled: GET /entry answers it');
  assert.ok(await until(async () => (await w.status(`/seating?round=${w.ridHex}&role=game`)) === 200), 'then the certificate is asked again and kept: GET /seating answers it');
  assert.ok(await until(async () => (await w.status(`/seating?round=${w.ridHex}&role=settlement`)) === 200), 'the other role\'s certificate is kept too');
  const cert = await (await w.at(`/seating?round=${w.ridHex}&role=game`)).json();
  assert.equal(cert.cert, w.certOf('game'), 'the certificate kept is the peers\'');
  for (const p of [w.b, w.c]) assert.ok(asked(p, '/api/round-result').length >= 1, 'each drawn peer\'s view was read');
});

test('#5216 the same, but only one of the two drawn seats lists the entry and no signed result names it: no entry is taken, no certificate kept', async (t) => {
  const w = await world(t);
  const e = entryOf(w.rid, 2);
  w.b.view = [e.hex];
  w.b.entries[e.hex] = e.bytes;   // C holds nothing (404 from its /entry, an empty view); /results answers 404 at both
  const first = await postCert(w);
  assert.equal(first.status, 409, first.why);
  assert.match(first.why, NOT_AFTER_CLOSE);
  const refused = (l) => l.includes(`entry ${e.hex.slice(0, 16)} named by 1 of 2 seats not taken`);
  assert.ok(await until(() => w.logs.some(refused)), `the pull tried the entry and refused it: ${w.logs.filter((l) => /5216/.test(l)).join(' | ')}`);
  assert.ok(w.logs.find(refused).includes('0 of 2 seats signed a result naming it, 1 hold it'), 'refused because one holder is below the threshold and no signed result names it');
  assert.equal(await w.status(`/entry?id=${e.hex}`), 404, 'no entry is taken on one peer\'s word');
  for (const role of ROLES) assert.equal(await w.status(`/seating?round=${w.ridHex}&role=${role}`), 404, `no ${role} certificate is kept`);
  const again = await postCert(w);
  assert.equal(again.status, 409, 'the certificate handed again is still refused');
});

test('#5216 the peers list junk ahead of an honest entry - an id not 64 hex, bytes that hash to another id, an entry of another round: none is taken, the honest entry lands', async (t) => {
  const w = await world(t);
  const honest = entryOf(w.rid, 3);
  const other = entryOf(roundIdOf({ ...w.contract, startTimeMs: w.contract.startTimeMs + 1n }), 4);   // an entry of another round, its own id
  const forged = toHex(b32(0xf0));   // an id whose bytes the peers serve are the honest entry's: they hash to another id
  for (const p of [w.b, w.c]) {
    p.view = ['not-an-entry-id', forged, other.hex, honest.hex];
    p.entries[forged] = honest.bytes;
    p.entries[other.hex] = other.bytes;
    p.entries[honest.hex] = honest.bytes;
  }
  w.b.view.unshift(toHex(b32(0xf1)));   // and one id B alone lists, of no entry at all
  const first = await postCert(w);
  assert.equal(first.status, 409, first.why);
  assert.ok(await until(async () => (await w.status(`/entry?id=${honest.hex}`)) === 200), `the honest entry lands: ${w.logs.filter((l) => /5216/.test(l)).join(' | ')}`);
  assert.ok(await until(async () => (await w.status(`/seating?round=${w.ridHex}&role=game`)) === 200), 'and the certificate is kept');
  for (const id of [forged, other.hex, toHex(b32(0xf1))]) assert.equal(await w.status(`/entry?id=${id}`), 404, `junk ${id.slice(0, 16)} is not taken`);
  const held = await (await w.at(`/api/round-result?round=${w.ridHex}`)).json();
  assert.deepEqual(held.players.map((p) => p.entry), [honest.hex], 'the round holds the honest entry alone');
  for (const id of [forged, other.hex]) {
    assert.ok(asked(w.b, `/entry?id=${id}`).length + asked(w.c, `/entry?id=${id}`).length >= 1, `junk ${id.slice(0, 16)} was asked for`);
    assert.ok(w.logs.some((l) => l.includes(`entry ${id.slice(0, 16)} named by 2 of 2 seats not taken`)), `junk ${id.slice(0, 16)} was tried and refused`);
  }
  for (const p of [w.b, w.c]) assert.equal(asked(p, '/entry?id=not-an-entry-id').length, 0, 'an id not 64 hex is never asked for');
});

// The #5216 review, finding 3: one pull tries at most 3 ids, the most held first. Three ids both peers list and neither can hand over come ahead of
// the honest entry both list too; the next pull, with the same views, tries the ids not tried yet - the honest entry lands
test('#5216 review 3: three ids no peer can hand over ahead of the honest entry, the same views twice: the second pull tries the fourth id and it lands', async (t) => {
  const w = await world(t);
  const honest = entryOf(w.rid, 5), junk = [0xd1, 0xd2, 0xd3].map((n) => toHex(b32(n)));
  for (const p of [w.b, w.c]) { p.view = [...junk, honest.hex]; p.entries[honest.hex] = honest.bytes; }
  const real = Date.now.bind(Date);
  let shift = 0;
  t.mock.method(Date, 'now', () => real() + shift);
  assert.equal((await postCert(w)).status, 409, 'posted: refused, a pull begun');
  const tried = (id) => w.logs.some((l) => l.includes(`entry ${id.slice(0, 16)} named by 2 of 2 seats not taken`));
  assert.ok(await until(() => junk.every(tried)), `the first pull tried the three junk ids: ${w.logs.filter((l) => /5216/.test(l)).join(' | ')}`);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await w.status(`/entry?id=${honest.hex}`), 404, 'and not the honest entry: three ids a pull');
  shift = 61000;   // past the rest
  assert.equal((await postCert(w)).status, 409, 'posted again after the rest: refused, a second pull begun');
  assert.ok(await until(async () => (await w.status(`/entry?id=${honest.hex}`)) === 200), `the second pull tries the fourth id: the honest entry lands: ${w.logs.filter((l) => /5216/.test(l)).join(' | ')}`);
  assert.ok(await until(async () => (await w.status(`/seating?round=${w.ridHex}&role=game`)) === 200), 'and the certificate is kept');
  for (const p of [w.b, w.c]) assert.equal(asked(p, '/api/round-result').length, 2, 'each peer\'s view read once a pull');
});

// Finding 4: a pull running when A closes writes nothing after close begins - no entry, no handout, no certificate - whether close comes while a view
// or an entry's bytes are on their way, and before or after the seating agent's first tick
for (const ticked of [false, true]) {
  for (const door of ['/api/round-result', '/entry']) {
    test(`#5216 review 4: A closes while ${door === '/entry' ? 'an entry\'s bytes are' : 'the peers\' views are'} on their way (${ticked ? 'after' : 'before'} the first tick): nothing is written after close`, async (t) => {
      const w = await world(t, { tickMs: ticked ? 50 : 600000 });
      if (ticked) await new Promise((r) => setTimeout(r, 300));
      const e = entryOf(w.rid, 6);
      let go;
      const held = new Promise((r) => { go = r; });
      for (const p of [w.b, w.c]) { p.view = [e.hex]; p.entries[e.hex] = e.bytes; p.held[door] = held; }
      assert.equal((await postCert(w)).status, 409, 'posted: refused, a pull begun');
      assert.ok(await until(() => [w.b, w.c].some((p) => asked(p, door).length)), `the pull is waiting on ${door}`);
      await w.a.close();
      go();
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(w.a.round.entriesOf(w.rid).length, 0, 'no entry written after close began');
      assert.equal(w.db.prepare('SELECT COUNT(*) n FROM seat_certs').get().n, 0, 'no certificate written after close began');
      for (const p of [w.b, w.c]) assert.equal(asked(p, '/seating?').length, 0, 'no certificate asked for again');
    });
  }
}
