// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #4035: a restarted rank-1 duty poster must see rank 2's standing day posting on its first pass instead of posting the day again.
// When rank 1 was stopped during rank 2's POST /expected announcement and restarted before the series is held on seats, rank 2's
// publication transaction is already in the chain (or mempool), but rank 1 has neither the series template nor the expected announcement
// locally. Without reading the signed series line from the other census seats (GET /series-template?id=), the marker read UNREAD,
// posted was false, and rank 1 said "due" and published a duplicate day round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { createDutyPoster } from '../src/duty-poster.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { seriesLineOf } from '../src/series-line.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { seriesCreatorMessage } from '../../arena-protocol/src/creator.js';
import { dutyDrawOrder, dutyMarkerOutput, familyItemBase } from '../../arena-protocol/src/duty.js';
import { manifestBodyId, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { dayEntryCloseMs } from '../../arena-protocol/src/day-round.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { oprBody } from '../../../tools/manifest-v40.mjs';
import { oprRegistration, OPR_CORE_HASH, OPR_CONFIG_HASH, OPR_RUN_TICKS } from '../../orange-pill-run/plugin/opr.js';
import * as guard from '../src/duty-guard.js';

const D = 3600000;
const MIN = 60000;
const DEV_KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3e)]), format: 'der', type: 'pkcs8' });
const DEV_PUB = new Uint8Array(createPublicKey(DEV_KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const OPR_BODY = oprBody(DEV_PUB);
const OPR_MANIFEST = { ...OPR_BODY, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(OPR_BODY)), DEV_KEY)) };
const OPR_REG = oprRegistration(OPR_MANIFEST);
const OPR_PLUGINS = new Map([[toHex(OPR_REG.gameId), OPR_REG]]);
const OPR_ITEM = `${familyItemBase(OPR_MANIFEST.gameName, toHex(DEV_PUB))}-day`;

// 7 bonded nodes with real Schnorr keypairs so creator signatures verify end-to-end
const SECRETS = [1, 2, 3, 4, 5, 6, 7].map((n) => new Uint8Array(32).fill(0x20 + n));
const PUBS = SECRETS.map((s) => schnorr.getPublicKey(s));

const outBytes = (o) => Buffer.concat([
  (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(o.value || 0)); return b; })(),
  Buffer.from([o.script.length]),
  Buffer.from(o.script),
]);

let txNonce = 0;
function txOf(outputs) {
  const hex = serializeUnsigned([{ txid: (++txNonce).toString(16).padStart(64, '0'), vout: 0 }], outputs.map(outBytes), null);
  const raw = fromHex(hex);
  return { raw, hex, txid: toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()) };
}

const header = (timeS, n) => {
  const h = new Uint8Array(80);
  h[0] = n & 0xff;
  h[1] = (n >> 8) & 0xff;
  new DataView(h.buffer).setUint32(68, timeS, true);
  return h;
};

function makeDaySeriesLine({ slot, creatorSecret, censusHeight = 1100, over = {} }) {
  const clock = guard.dayClockOf(NETWORK_ID_REGTEST, D).clock;
  const startMs = BigInt((slot + 1) * D);
  const base = {
    protocolVersion: 40,
    networkId: NETWORK_ID_REGTEST,
    gameId: gameIdOf(OPR_MANIFEST),
    configHash: fromHex(OPR_CONFIG_HASH),
    simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: startMs,
    entryCloseMs: 0n,
    objectionWindowMs: 600000n,
    custody: 'FEDERATION',
    federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144,
    slashMinimumServed: 20,
    slashRemainder: 'SPLIT',
    donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight,
    censusConfirmations: 6,
    censusRoot: new Uint8Array(32).fill(2),
    committeeTimeMs: startMs - BigInt(clock.committeeLeadMs),
    randomnessRule: 'bitcoin-block-hash',
    publicationRelays: ['http://127.0.0.1:1'],
    gameVerifySlots: 7,
    settlementSlots: 7,
    stakeMsat: 0n,
    bondMinSats: 50000n,
    blockTicks: OPR_RUN_TICKS,
    exposureReference: 0,
    corridorHalfWidth: 0,
    spawnFreeRadius: 0,
    timeFloor: 0,
    timeCeil: 0,
    minScore: 0,
    rankNumerator: 3,
    rankDenominator: 4,
    nodes: [PUBS[0]],
    seriesGrid: true,
    seriesPeriodMs: BigInt(D),
    seriesCount: 1,
    creatorPubkey: schnorr.getPublicKey(creatorSecret),
    ...over,
  };
  if (!over.entryCloseMs) {
    base.entryCloseMs = dayEntryCloseMs(startMs, { dayMs: BigInt(D), runTicks: base.blockTicks, deadlineTicks: startDeadlineOf(base) });
  }
  const sid = seriesId(base);
  base.creatorSignature = schnorr.sign(seriesCreatorMessage(sid), creatorSecret);
  return { template: base, sid, sidHex: toHex(sid), line: seriesLineOf(base, encodeRoundContract) };
}

async function setupRestartScenario({ inMempool = false, extraPeers = [] } = {}) {
  const slot = Math.floor(Date.now() / D);
  const slotStart = slot * D;
  const nowMs = slotStart + 3 * MIN + 29_000; // past rank-2 fallback (2m30s), like 20:03:29Z in #4035
  const entriesBase = PUBS.map((pubkey, i) => ({
    pubkey,
    txid: new Uint8Array(32).fill(0x40 + i),
    vout: 0,
    bondSats: 1_000_000n,
    roles: ['game', 'verify', 'settlement'],
    hostedGames: [gameIdOf(OPR_MANIFEST)],
    advert: { protocolVersions: [27, 33, 40], endpoint: '' },
  }));
  const order = dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot, entries: entriesBase });
  const rank1KeyHex = toHex(order[0]);
  const rank2KeyHex = toHex(order[1]);
  const rank1Idx = PUBS.findIndex((k) => toHex(k) === rank1KeyHex);
  const rank2Idx = PUBS.findIndex((k) => toHex(k) === rank2KeyHex);

  // Start a peer seat (e.g., node 1 / rank 2) that was UP when rank 2 announced POST /expected,
  // and does NOT hold the series in GET /series yet (publication not taken until beacon depth).
  const peerSeat = await serve(openStore(':memory:'), { plugins: OPR_PLUGINS, port: 0, funded: () => false });
  const peerUrl = `http://127.0.0.1:${peerSeat.port}`;

  // Rank 2's posting for `slot`: signed series line + publication tx carrying day marker + series output
  const posted = makeDaySeriesLine({ slot, creatorSecret: SECRETS[rank2Idx] });
  const pubTx = txOf([dutyMarkerOutput(slot, OPR_ITEM), seriesPublicationOutput(posted.sid)]);

  // Announce rank 2's grid to the running peer seat via POST /expected (rank 1 was stopped so it missed this!)
  const annRes = await fetch(`${peerUrl}/expected`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ line: `${posted.line} cut=0`, tx: pubTx.hex }),
  });
  assert.equal(annRes.status, 200, `peer POST /expected failed: ${await annRes.clone().text()}`);

  // Start the restarted rank-1 seat: fresh empty announced + empty heldTemplates (it missed POST /expected)
  const rank1Seat = await serve(openStore(':memory:'), { plugins: OPR_PLUGINS, port: 0, funded: () => false });
  const rank1Url = `http://127.0.0.1:${rank1Seat.port}`;

  const peerEndpoints = [...extraPeers, peerUrl];
  const entries = entriesBase.map((e) => {
    const hex = toHex(e.pubkey);
    let ep = peerUrl;
    if (hex === rank1KeyHex) ep = rank1Url;
    else if (extraPeers.length && hex === toHex(order[2])) ep = extraPeers[0];
    return { ...e, advert: { ...e.advert, endpoint: ep } };
  });

  // Build blocks covering anchor (slotStart - 7.5 min) up to nowMs
  const firstHeight = 1000;
  const blocks = [];
  for (let t = slotStart - 3 * D, i = 0; t <= nowMs; t += 20_000, i++) {
    blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  }
  const pool = new Map();
  if (inMempool) {
    pool.set(pubTx.txid, pubTx.raw);
  } else {
    // Confirmed in a block shortly after rank 2 posted (e.g. 2m50s into slot)
    const blk = blocks.find((b) => b.t >= slotStart + 2 * MIN + 50_000) || blocks[blocks.length - 1];
    blk.transactions.push(pubTx.raw);
  }
  const tip = firstHeight + blocks.length - 1;

  const walletCalls = [];
  const logs = [];
  const dir = mkdtempSync(join(tmpdir(), 'duty4035-'));
  const poster = createDutyPoster({
    call: async (m, p) => {
      if (m === 'listwallets') return ['duty'];
      if (m === 'getbestblockhash') return `hash-${tip}`;
      if (m === 'getblockcount') return tip;
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getrawmempool') return [...pool.keys()];
      if (m === 'getrawtransaction') {
        if (!pool.has(p[0])) throw new Error('gone');
        return toHex(pool.get(p[0]));
      }
      if (m === 'getblockchaininfo') return { chain: 'regtest', mediantime: Math.floor(nowMs / 1000) };
      throw new Error(`unexpected rpc ${m}`);
    },
    walletCall: () => async (m, p) => {
      walletCalls.push({ m, p });
      if (m === 'listunspent') return [{ amount: 0.1, confirmations: 10, spendable: true }];
      if (m === 'gettransaction') throw new Error(`bitcoind refused gettransaction: Invalid or non-wallet transaction id`);
      throw new Error(`unexpected wallet rpc ${m}`);
    },
    networkIdHex: () => toHex(NETWORK_ID_REGTEST),
    censusEntriesAt: async () => entries,
    dutyCensus: async () => ({ ok: true, entries, root: new Uint8Array(32).fill(2) }),
    chainBlocks: async (from, to) => ({ blocks: blocks.slice(Math.max(0, from - firstHeight), to - firstHeight + 1) }),
    dir,
    env: {
      ARENA_DUTY_POST: 'on',
      ARENA_DUTY_APPS: '',
      ARENA_DUTY_DAY_MS: String(D),
      ARENA_DUTY_ESPLORA: '0',
      ARENA_LOCAL_SEATS: '1',
    },
    nodeSecret: SECRETS[rank1Idx],
    log: (l) => logs.push(l),
    now: () => nowMs,
  });

  poster.attach({
    port: rank1Seat.port,
    host: '127.0.0.1',
    endpoint: rank1Url,
    heldTemplates: () => [],
    announcedOf: () => null,
    announcedCreatorOf: () => null,
    nameFunded: () => {},
    donationSetAt: () => donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    nodeKey: PUBS[rank1Idx],
    endpointOf: (e) => e.advert.endpoint,
  });
  // stop timers immediately; we drive pass() deterministically
  poster.stop();

  const close = async () => {
    poster.stop();
    await rank1Seat.close();
    await peerSeat.close();
  };

  return { slot, order, rank1KeyHex, rank2KeyHex, posted, pubTx, peerUrl, rank1Url, peerEndpoints, poster, walletCalls, logs, close };
}

test('#4035 restarted rank-1 poster sees rank 2\'s confirmed day posting via peer GET /series-template and does not post again', async () => {
  const s = await setupRestartScenario({ inMempool: false });
  try {
    // Peer seat does not hold the series in GET /series yet, but serves the clean signed line from POST /expected
    const tplRes = await fetch(`${s.peerUrl}/series-template?id=${s.posted.sidHex}`);
    assert.equal(tplRes.status, 200, 'peer serves announced series line on GET /series-template');
    const servedLine = await tplRes.text();
    assert.ok(!/\bcut=/.test(servedLine), 'announced series line served without cut=');

    await s.poster.pass();
    const eng = [...s.poster.engines.values()][0];
    assert.ok(eng, 'OPR day engine created');
    const st = eng.state();
    assert.equal(st.rank, 0, 'restarted node is rank 1 (index 0)');
    assert.equal(st.posted, true, `restarted rank 1 must see rank 2's confirmed posting as posted (ignored: ${JSON.stringify(st.ignored)})`);
    assert.equal(st.due, false, 'restarted rank 1 must not treat the already-posted day as due');
    assert.equal(st.mine.length, 0, 'restarted rank 1 must not publish a duplicate day round');
    assert.equal(st.markers.some((m) => m.txid === s.pubTx.txid && m.standing === 'DUTY' && m.creator === s.rank2KeyHex), true,
      'rank 2 marker stands as DUTY with rank 2 as creator');
    assert.equal(s.walletCalls.some((c) => c.m === 'createrawtransaction' || c.m === 'fundrawtransaction' || c.m === 'sendrawtransaction'), false,
      'no publish RPC attempted');

    // GET /duty status also identifies rank 2 as the fallback poster
    const dutyStatus = s.poster.status();
    const nextDay = dutyStatus.days.find((d) => d.slot === s.slot);
    if (nextDay) {
      const app = nextDay.apps.find((a) => a.name === OPR_MANIFEST.gameName);
      assert.equal(app.postings[0].poster, s.rank2KeyHex);
      assert.equal(app.postings[0].posterRank, 2);
      assert.equal(app.postings[0].fallback, true);
    }
  } finally {
    await s.close();
  }
});

test('#4035 restarted rank-1 poster sees rank 2\'s unconfirmed mempool posting on its first pass too', async () => {
  const s = await setupRestartScenario({ inMempool: true });
  try {
    await s.poster.pass();
    const eng = [...s.poster.engines.values()][0];
    const st = eng.state();
    assert.equal(st.rank, 0);
    assert.equal(st.posted, true, `restarted rank 1 must see rank 2's mempool posting (ignored: ${JSON.stringify(st.ignored)})`);
    assert.equal(st.due, false);
    assert.equal(st.mine.length, 0);
  } finally {
    await s.close();
  }
});

test('#4035 forged peer series line is ignored (no #1168 suppression) and slow peer does not stall a valid peer', async () => {
  let slowRelease = null;
  const slowServer = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/series-template') {
      // Malicious/forged line on one path or slow hang; here hold until released
      slowRelease = () => { try { res.writeHead(404); res.end(); } catch {} };
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ games: [], rounds: [] }));
  });
  await new Promise((r) => slowServer.listen(0, '127.0.0.1', r));
  const slowUrl = `http://127.0.0.1:${slowServer.address().port}`;
  const s = await setupRestartScenario({ inMempool: false, extraPeers: [slowUrl] });
  try {
    const t0 = Date.now();
    await s.poster.pass();
    const elapsed = Date.now() - t0;
    const eng = [...s.poster.engines.values()][0];
    assert.equal(eng.state().posted, true, 'valid peer resolves immediately despite slow peer in batch');
    assert.equal(eng.state().due, false);
    assert.ok(elapsed < 4000, `batch waited ${elapsed}ms for slow peer instead of resolving on first verified answer`);
  } finally {
    if (slowRelease) slowRelease();
    await s.close();
    slowServer.closeAllConnections?.();
    await new Promise((r) => slowServer.close(r));
  }
});

test('#4035 forged or wrong-day peer /series-template answer is rejected and does not suppress posting', async () => {
  const slot = Math.floor(Date.now() / D);
  const slotStart = slot * D;
  const nowMs = slotStart + 3 * MIN + 29_000;
  const entriesBase = PUBS.map((pubkey, i) => ({
    pubkey,
    txid: new Uint8Array(32).fill(0x40 + i),
    vout: 0,
    bondSats: 1_000_000n,
    roles: ['game', 'verify', 'settlement'],
    hostedGames: [gameIdOf(OPR_MANIFEST)],
    advert: { protocolVersions: [27, 33, 40], endpoint: '' },
  }));
  const order = dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot, entries: entriesBase });
  const rank1KeyHex = toHex(order[0]);
  const rank2KeyHex = toHex(order[1]);
  const rank1Idx = PUBS.findIndex((k) => toHex(k) === rank1KeyHex);
  const rank2Idx = PUBS.findIndex((k) => toHex(k) === rank2KeyHex);

  // Build a forged line (signed by wrong key) for the claimed series id, and a yesterday line (#1204)
  const real = makeDaySeriesLine({ slot, creatorSecret: SECRETS[rank2Idx] });
  const forged = { ...real.template, creatorSignature: schnorr.sign(seriesCreatorMessage(real.sid), SECRETS[rank1Idx]) };
  const forgedLine = seriesLineOf(forged, encodeRoundContract);
  const yesterday = makeDaySeriesLine({ slot: slot - 1, creatorSecret: SECRETS[rank2Idx] });

  const evilServer = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/series-template') {
      const id = u.searchParams.get('id');
      if (id === real.sidHex) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(forgedLine); }
      if (id === yesterday.sidHex) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(yesterday.line); }
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ games: [], rounds: [] }));
  });
  await new Promise((r) => evilServer.listen(0, '127.0.0.1', r));
  const evilUrl = `http://127.0.0.1:${evilServer.address().port}`;

  const rank1Seat = await serve(openStore(':memory:'), { plugins: OPR_PLUGINS, port: 0, funded: () => false });
  const rank1Url = `http://127.0.0.1:${rank1Seat.port}`;
  const entries = entriesBase.map((e) => ({ ...e, advert: { ...e.advert, endpoint: toHex(e.pubkey) === rank1KeyHex ? rank1Url : evilUrl } }));

  const forgedTx = txOf([dutyMarkerOutput(slot, OPR_ITEM), seriesPublicationOutput(real.sid)]);
  const copiedTx = txOf([dutyMarkerOutput(slot, OPR_ITEM), seriesPublicationOutput(yesterday.sid)]);
  const firstHeight = 1000;
  const blocks = [];
  for (let t = slotStart - 3 * D, i = 0; t <= nowMs; t += 20_000, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  blocks[blocks.length - 1].transactions.push(forgedTx.raw, copiedTx.raw);
  const tip = firstHeight + blocks.length - 1;

  const poster = createDutyPoster({
    call: async (m, p) => {
      if (m === 'listwallets') return []; // canPay = false so we assert due=true without needing full publish mock
      if (m === 'getbestblockhash') return `hash-${tip}`;
      if (m === 'getblockcount') return tip;
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getrawmempool') return [];
      throw new Error(`unexpected rpc ${m}`);
    },
    walletCall: () => async () => { throw new Error('no wallet'); },
    networkIdHex: () => toHex(NETWORK_ID_REGTEST),
    censusEntriesAt: async () => entries,
    dutyCensus: async () => ({ ok: true, entries, root: new Uint8Array(32).fill(2) }),
    chainBlocks: async (from, to) => ({ blocks: blocks.slice(Math.max(0, from - firstHeight), to - firstHeight + 1) }),
    dir: mkdtempSync(join(tmpdir(), 'duty4035-evil-')),
    env: { ARENA_DUTY_POST: 'on', ARENA_DUTY_APPS: '', ARENA_DUTY_DAY_MS: String(D), ARENA_DUTY_ESPLORA: '0', ARENA_LOCAL_SEATS: '1' },
    nodeSecret: SECRETS[rank1Idx],
    log: () => {},
    now: () => nowMs,
  });
  poster.attach({
    port: rank1Seat.port,
    host: '127.0.0.1',
    endpoint: rank1Url,
    heldTemplates: () => [],
    announcedOf: () => null,
    announcedCreatorOf: () => null,
    nameFunded: () => {},
    donationSetAt: () => donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    nodeKey: PUBS[rank1Idx],
    endpointOf: (e) => e.advert.endpoint,
  });
  poster.stop();

  try {
    await poster.pass();
    const eng = [...poster.engines.values()][0];
    assert.equal(eng.state().posted, false, 'forged signature and wrong-day line must not count as posted');
    assert.equal(eng.state().due, true, 'rank 1 stays due when only forged/copied markers exist');
  } finally {
    poster.stop();
    await rank1Seat.close();
    evilServer.closeAllConnections?.();
    await new Promise((r) => evilServer.close(r));
  }
});

test('#4035 top duty-order ranks are queried first when census exceeds maxPeers (rank 2 past index 12)', async () => {
  const slot = Math.floor(Date.now() / D);
  const slotStart = slot * D;
  const nowMs = slotStart + 3 * MIN + 29_000;
  // 16 census nodes so 14 dead/404 peers precede rank 2 in census order (exceeding maxPeers=12)
  const secrets16 = Array.from({ length: 16 }, (_, i) => new Uint8Array(32).fill(0x50 + i));
  const pubs16 = secrets16.map((s) => schnorr.getPublicKey(s));
  const entriesBase = pubs16.map((pubkey, i) => ({
    pubkey,
    txid: new Uint8Array(32).fill(0x70 + i),
    vout: 0,
    bondSats: 1_000_000n,
    roles: ['game', 'verify', 'settlement'],
    hostedGames: [gameIdOf(OPR_MANIFEST)],
    advert: { protocolVersions: [27, 33, 40], endpoint: '' },
  }));
  const order = dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot, entries: entriesBase });
  const rank1KeyHex = toHex(order[0]);
  const rank2KeyHex = toHex(order[1]);
  const rank1Idx = pubs16.findIndex((k) => toHex(k) === rank1KeyHex);
  const rank2Idx = pubs16.findIndex((k) => toHex(k) === rank2KeyHex);

  const posted = makeDaySeriesLine({ slot, creatorSecret: secrets16[rank2Idx] });
  const pubTx = txOf([dutyMarkerOutput(slot, OPR_ITEM), seriesPublicationOutput(posted.sid)]);

  const peerSeat = await serve(openStore(':memory:'), { plugins: OPR_PLUGINS, port: 0, funded: () => false });
  const peerUrl = `http://127.0.0.1:${peerSeat.port}`;
  const annRes = await fetch(`${peerUrl}/expected`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ line: posted.line, tx: pubTx.hex }),
  });
  assert.equal(annRes.status, 200);

  const deadServer = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/series-template') { res.writeHead(404); return res.end('none'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ games: [], rounds: [] }));
  });
  await new Promise((r) => deadServer.listen(0, '127.0.0.1', r));
  const deadPort = deadServer.address().port;

  const rank1Seat = await serve(openStore(':memory:'), { plugins: OPR_PLUGINS, port: 0, funded: () => false });
  const rank1Url = `http://127.0.0.1:${rank1Seat.port}`;

  // Put all 14 non-rank1/non-rank2 peers first (distinct URLs via query-free distinct loopback aliases 127.0.0.2..15) and rank 2 LAST
  const others = entriesBase.filter((e) => toHex(e.pubkey) !== rank1KeyHex && toHex(e.pubkey) !== rank2KeyHex);
  const rank1Entry = entriesBase.find((e) => toHex(e.pubkey) === rank1KeyHex);
  const rank2Entry = entriesBase.find((e) => toHex(e.pubkey) === rank2KeyHex);
  const entries = [
    ...others.map((e, i) => ({ ...e, advert: { ...e.advert, endpoint: `http://127.0.0.${i + 2}:${deadPort}` } })),
    { ...rank1Entry, advert: { ...rank1Entry.advert, endpoint: rank1Url } },
    { ...rank2Entry, advert: { ...rank2Entry.advert, endpoint: peerUrl } },
  ];

  const firstHeight = 1000;
  const blocks = [];
  for (let t = slotStart - 3 * D, i = 0; t <= nowMs; t += 20_000, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  blocks[blocks.length - 1].transactions.push(pubTx.raw);
  const tip = firstHeight + blocks.length - 1;

  const poster = createDutyPoster({
    call: async (m, p) => {
      if (m === 'listwallets') return ['duty'];
      if (m === 'getbestblockhash') return `hash-${tip}`;
      if (m === 'getblockcount') return tip;
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getrawmempool') return [];
      throw new Error(`unexpected rpc ${m}`);
    },
    walletCall: () => async (m) => {
      if (m === 'listunspent') return [{ amount: 0.1, confirmations: 10, spendable: true }];
      throw new Error(`unexpected wallet rpc ${m}`);
    },
    networkIdHex: () => toHex(NETWORK_ID_REGTEST),
    censusEntriesAt: async () => entries,
    dutyCensus: async () => ({ ok: true, entries, root: new Uint8Array(32).fill(2) }),
    chainBlocks: async (from, to) => ({ blocks: blocks.slice(Math.max(0, from - firstHeight), to - firstHeight + 1) }),
    dir: mkdtempSync(join(tmpdir(), 'duty4035-prio-')),
    env: { ARENA_DUTY_POST: 'on', ARENA_DUTY_APPS: '', ARENA_DUTY_DAY_MS: String(D), ARENA_DUTY_ESPLORA: '0', ARENA_LOCAL_SEATS: '1' },
    nodeSecret: secrets16[rank1Idx],
    log: () => {},
    now: () => nowMs,
  });
  poster.attach({
    port: rank1Seat.port,
    host: '127.0.0.1',
    endpoint: rank1Url,
    heldTemplates: () => [],
    announcedOf: () => null,
    announcedCreatorOf: () => null,
    nameFunded: () => {},
    donationSetAt: () => donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    nodeKey: pubs16[rank1Idx],
    endpointOf: (e) => e.advert.endpoint,
  });
  poster.stop();

  try {
    await poster.pass();
    const eng = [...poster.engines.values()][0];
    assert.equal(eng.state().posted, true, 'rank 2 past index 12 is still reached via duty-order prioritization');
    assert.equal(eng.state().due, false);
    assert.equal(eng.state().mine.length, 0);
  } finally {
    poster.stop();
    await rank1Seat.close();
    await peerSeat.close();
    deadServer.closeAllConnections?.();
    await new Promise((r) => deadServer.close(r));
  }
});

test('#4035 tx confirming between initial chain.view() and mempool read is still seen on first pass', async () => {
  const slot = Math.floor(Date.now() / D);
  const slotStart = slot * D;
  const nowMs = slotStart + 3 * MIN + 29_000;
  const entriesBase = PUBS.map((pubkey, i) => ({
    pubkey,
    txid: new Uint8Array(32).fill(0x40 + i),
    vout: 0,
    bondSats: 1_000_000n,
    roles: ['game', 'verify', 'settlement'],
    hostedGames: [gameIdOf(OPR_MANIFEST)],
    advert: { protocolVersions: [27, 33, 40], endpoint: '' },
  }));
  const order = dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot, entries: entriesBase });
  const rank1KeyHex = toHex(order[0]);
  const rank2KeyHex = toHex(order[1]);
  const rank1Idx = PUBS.findIndex((k) => toHex(k) === rank1KeyHex);
  const rank2Idx = PUBS.findIndex((k) => toHex(k) === rank2KeyHex);

  const peerSeat = await serve(openStore(':memory:'), { plugins: OPR_PLUGINS, port: 0, funded: () => false });
  const peerUrl = `http://127.0.0.1:${peerSeat.port}`;
  const posted = makeDaySeriesLine({ slot, creatorSecret: SECRETS[rank2Idx] });
  const pubTx = txOf([dutyMarkerOutput(slot, OPR_ITEM), seriesPublicationOutput(posted.sid)]);
  const annRes = await fetch(`${peerUrl}/expected`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ line: posted.line, tx: pubTx.hex }),
  });
  assert.equal(annRes.status, 200);

  const rank1Seat = await serve(openStore(':memory:'), { plugins: OPR_PLUGINS, port: 0, funded: () => false });
  const rank1Url = `http://127.0.0.1:${rank1Seat.port}`;
  const entries = entriesBase.map((e) => ({ ...e, advert: { ...e.advert, endpoint: toHex(e.pubkey) === rank1KeyHex ? rank1Url : peerUrl } }));

  const firstHeight = 1000;
  const blocks = [];
  for (let t = slotStart - 3 * D, i = 0; t <= nowMs - 20_000; t += 20_000, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  let confirmedBlockMined = false;
  const confirmBlock = { header: header(Math.floor(nowMs / 1000), blocks.length), transactions: [pubTx.raw], t: nowMs };

  const poster = createDutyPoster({
    call: async (m, p) => {
      const tip = firstHeight + blocks.length - 1 + (confirmedBlockMined ? 1 : 0);
      if (m === 'listwallets') return ['duty'];
      if (m === 'getbestblockhash') return `hash-${tip}`;
      if (m === 'getblockcount') return tip;
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getrawmempool') {
        // Simulate rank 2's tx confirming into a block right after the initial chain.view() and leaving mempool before getrawmempool
        confirmedBlockMined = true;
        return [];
      }
      throw new Error(`unexpected rpc ${m}`);
    },
    walletCall: () => async (m) => {
      if (m === 'listunspent') return [{ amount: 0.1, confirmations: 10, spendable: true }];
      throw new Error(`unexpected wallet rpc ${m}`);
    },
    networkIdHex: () => toHex(NETWORK_ID_REGTEST),
    censusEntriesAt: async () => entries,
    dutyCensus: async () => ({ ok: true, entries, root: new Uint8Array(32).fill(2) }),
    chainBlocks: async (from, to) => {
      const all = confirmedBlockMined ? [...blocks, confirmBlock] : blocks;
      return { blocks: all.slice(Math.max(0, from - firstHeight), to - firstHeight + 1) };
    },
    dir: mkdtempSync(join(tmpdir(), 'duty4035-race-')),
    env: { ARENA_DUTY_POST: 'on', ARENA_DUTY_APPS: '', ARENA_DUTY_DAY_MS: String(D), ARENA_DUTY_ESPLORA: '0', ARENA_LOCAL_SEATS: '1' },
    nodeSecret: SECRETS[rank1Idx],
    log: () => {},
    now: () => nowMs,
  });
  poster.attach({
    port: rank1Seat.port,
    host: '127.0.0.1',
    endpoint: rank1Url,
    heldTemplates: () => [],
    announcedOf: () => null,
    announcedCreatorOf: () => null,
    nameFunded: () => {},
    donationSetAt: () => donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    nodeKey: PUBS[rank1Idx],
    endpointOf: (e) => e.advert.endpoint,
  });
  poster.stop();

  try {
    await poster.pass();
    const eng = [...poster.engines.values()][0];
    assert.equal(eng.state().posted, true, 'tx confirming between chain.view() and mempool read must still be seen');
    assert.equal(eng.state().due, false);
    assert.equal(eng.state().mine.length, 0);
  } finally {
    poster.stop();
    await rank1Seat.close();
    await peerSeat.close();
  }
});
