// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3767 (follow-up of #3740): two gaps left in POST /expected after #3740:
// 1. On a seat that reads no chain, a stranger copying the real tx's inputs into unsigned bytes still replaced the kept txid
//    (the only check there was "spends a kept coin"). Now a replacement without a chain view requires the series creator's signature
//    over (seriesId, txid).
// 2. If a stranger posts a made-up txid first and the publisher's own first announcement arrives before its tx reaches this seat's
//    mempool, an older seat refuses it (409) and the poster only retried fee-raise re-announcements (#1126), leaving the made-up txid
//    named until a fee raise. Now: (a) a creator-signed announcement replaces an unseen kept txid immediately, and (b) the poster
//    retries a refused/failed first announcement on the #1126 schedule until every seat takes it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { parseSeriesLine, seriesLineOf } from '../src/series-line.js';
import { seriesId, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { seriesCreatorMessage } from '../../arena-protocol/src/creator.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { dutyDrawOrder, dutyMarkerOutput, dayStartMs } from '../../arena-protocol/src/duty.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { announceGrid } from '../src/grid-build.js';
import { createDayDuty } from '../src/duty-day.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const LIVE = '0100031060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a15fa9a348f9ac4441a05e8ee134d4f3615c758e907626539ef453107e306aaef7200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001a15a416e80000001a15a416e8000000000000927c001337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e0000020f0000001400a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c23779000265c100000006a12c0737cfc2bceb017bd214211880bc3c952e5604cc9753ccd82f9a66985c5f000001a15a0db25c0012626974636f696e2d626c6f636b2d6861736800070016687474703a2f2f3132372e302e302e313a33313232310016687474703a2f2f3132372e302e302e313a33313233310016687474703a2f2f3132372e302e302e313a33313234310016687474703a2f2f3132372e302e302e313a33313235310016687474703a2f2f3132372e302e302e313a33313236310016687474703a2f2f3132372e302e302e313a33313237310016687474703a2f2f3132372e302e302e313a3331323831070700000000000186a0000000000000c3501338000003e800000028000000140000001e000000960000000003040000c2583bce50d8c799bb9cb271ebc27e1224b5e1a579a2a138136b9faff7651ba87855492db3b8219967393eb93547d8a79a0deb2938f18059d7915231c146f758ab01debbf0fd2b0dea38523c3158251779b6bd8de0395f2e380cd2f03f8042cd7d53fc29005a2ff8fa0281a276f2604e6f086e80038c31936e693f891d6e21a45b010001000000000000c350000000000000c350c14326d2016d234f867dc5ddd7e52012c20978467b2b9a378b04df660899c22e89 grid period=900000 count=29 creator=575418c15f250d023ec459309e45f054d15996c478300d80001ca868b6ab5765894a4069a15432524e85ac944fbaed1c58dc9d8b0c9bb5e89512f6c171e50376';

function aGrid(secret, over = {}) {
  const t = parseSeriesLine(LIVE);
  const shift = BigInt(Date.now() + 86400000) - t.startTimeMs;
  const u = { ...t, gameId: [...HOSTED.values()][0].gameId, startTimeMs: t.startTimeMs + shift, entryCloseMs: t.entryCloseMs + shift, committeeTimeMs: t.committeeTimeMs + shift, creatorPubkey: schnorr.getPublicKey(secret), ...over };
  delete u.creatorSignature;
  const sid = seriesId(u);
  u.creatorSignature = schnorr.sign(seriesCreatorMessage(sid), secret);
  return { line: seriesLineOf(u, encodeRoundContract), sid, t: u };
}

function txWith(scripts, fill = 7) {
  const le = (n, k) => { const b = Buffer.alloc(k); b.writeUIntLE(n, 0, k); return b; };
  const outs = scripts.map((s) => Buffer.concat([Buffer.alloc(8), Buffer.from([s.length]), Buffer.from(s)]));
  return Buffer.concat([le(2, 4), Buffer.from([1]), Buffer.alloc(32, fill), le(0, 4), Buffer.from([0]), Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from([outs.length]), ...outs, le(0, 4)]).toString('hex');
}
const txidOf = (hex) => Buffer.from(parseTransaction(Buffer.from(hex, 'hex')).txid).reverse().toString('hex');

test('#3767 gap 1: on a seat with no chain, copied inputs in unsigned bytes do not replace the kept publication; creator-signed replacement does', async () => {
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => { const r = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    const secret = new Uint8Array(32).fill(9);
    const { line, sid } = aGrid(secret);
    const pub = seriesPublicationOutput(sid).script;
    // publisher announces real tx
    const real = txWith([pub, Uint8Array.from([0x51])], 7);
    assert.deepEqual(await announceGrid({ lines: [line], tx: real, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.deepEqual(await named(), [txidOf(real)]);
    // stranger copies the real tx's exact inputs (fill=7) into unsigned bytes: MUST be refused on a chain-less seat
    const copiedInputs = txWith([pub], 7);
    assert.notEqual(txidOf(copiedInputs), txidOf(real));
    const [st, body] = await post({ line, tx: copiedInputs });
    assert.equal(st, 409, `copied inputs must not replace kept txid on a chain-less seat: ${st} ${JSON.stringify(body)}`);
    assert.deepEqual(await named(), [txidOf(real)]);
    // stranger tries a forged signature (wrong key / malformed) -> 403, real still kept
    const [fst] = await post({ line, tx: copiedInputs, sig: 'ab'.repeat(64) });
    assert.equal(fst, 403);
    const [bst] = await post({ line, tx: copiedInputs, sig: 'not-hex' });
    assert.equal(bst, 403);
    assert.deepEqual(await named(), [txidOf(real)]);
    // legitimate creator-signed fee raise replaces it on the chain-less seat
    const raised = txWith([pub, Uint8Array.from([0x52])], 7);
    assert.deepEqual(await announceGrid({ lines: [line], tx: raised, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.deepEqual(await named(), [txidOf(raised)]);
    // a grid that names no creator refuses any sig (403) and refuses unsigned replacement on a chain-less seat (409)
    const t0 = parseSeriesLine(LIVE);
    const shift = BigInt(Date.now() + 86400000) - t0.startTimeMs;
    const uNoCreator = { ...t0, gameId: [...HOSTED.values()][0].gameId, startTimeMs: t0.startTimeMs + shift, entryCloseMs: t0.entryCloseMs + shift, committeeTimeMs: t0.committeeTimeMs + shift, seriesCount: 27 };
    delete uNoCreator.creatorPubkey; delete uNoCreator.creatorSignature;
    const sidNo = seriesId(uNoCreator), lineNo = seriesLineOf(uNoCreator, encodeRoundContract), pubNo = seriesPublicationOutput(sidNo).script;
    const txNo1 = txWith([pubNo, Uint8Array.from([0x51])], 5);
    const txNo2 = txWith([pubNo], 5);
    assert.equal((await post({ line: lineNo, tx: txNo1 }))[0], 200);
    assert.equal((await post({ line: lineNo, tx: txNo2 }))[0], 409);
    assert.equal((await post({ line: lineNo, tx: txNo2, sig: 'ab'.repeat(64) }))[0], 403);
    assert.ok((await named()).includes(txidOf(txNo1)));
    assert.ok(!(await named()).includes(txidOf(txNo2)));
  } finally { await s.d.close(); }
});

test('#3767 gap 2a: on a chain-reading seat, a creator-signed announcement immediately replaces a stranger\'s unseen first announcement even before mempool propagation', async () => {
  const mempool = new Set();
  const s = await joinedWithLock({ chainInMempool: async (txid) => mempool.has(txid) });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => { const r = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    const secret = new Uint8Array(32).fill(11);
    const { line, sid } = aGrid(secret);
    const pub = seriesPublicationOutput(sid).script;
    // stranger posts a made-up tx first (never broadcast)
    const fake = txWith([pub], 0x42);
    assert.equal((await post({ line, tx: fake }))[0], 200);
    assert.deepEqual(await named(), [txidOf(fake)]);
    // publisher's signed first announcement arrives BEFORE its tx reaches this seat's mempool: replaces the stranger's made-up txid
    const real = txWith([pub, Uint8Array.from([0x51])], 0x07);
    assert.deepEqual(await announceGrid({ lines: [line], tx: real, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.deepEqual(await named(), [txidOf(real)]);
    // once real is in the mempool, a stranger re-posting real unsigned cannot strip creatorSigned, and an unrelated tx in mempool is still refused
    mempool.add(txidOf(real));
    assert.equal((await post({ line, tx: real }))[0], 200);
    const unrelated = txWith([pub, Uint8Array.from([0x55])], 0x99);
    mempool.add(txidOf(unrelated));
    assert.equal((await post({ line, tx: unrelated }))[0], 409);
    assert.deepEqual(await named(), [txidOf(real)]);
    // even if a stranger broadcasts a real tx in the mempool first (unsigned), the publisher's creator-signed tx in the mempool replaces it
    const g2 = aGrid(secret, { seriesCount: 26 });
    const pub2 = seriesPublicationOutput(g2.sid).script;
    const strangerReal = txWith([pub2, Uint8Array.from([0x56])], 0x88);
    mempool.add(txidOf(strangerReal));
    assert.equal((await post({ line: g2.line, tx: strangerReal }))[0], 200);
    const pubReal = txWith([pub2, Uint8Array.from([0x57])], 0x12);
    mempool.add(txidOf(pubReal));
    assert.deepEqual(await announceGrid({ lines: [g2.line], tx: pubReal, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.ok((await named()).includes(txidOf(pubReal)));
    assert.ok(!(await named()).includes(txidOf(strangerReal)));
  } finally { await s.d.close(); }
});

test('#3767 gap 2b: the duty poster retries a refused/failed first announcement on the #1126 schedule until every seat takes it', async () => {
  const H = 3600000, MIN = 60000;
  const DAY = 20753;
  const T0 = dayStartMs(DAY);
  const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
  const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));   // the 2.0 census API (kanban #1325)
  const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
  const GID = 'c4'.repeat(32);
  const DEV = 'ab'.repeat(32);
  const FED = '33'.repeat(32);

  // Real chain-reading seat where a stranger posted a fake tx first, and the publisher's real tx is not in mempool yet
  const mempool = new Set();
  const s = await joinedWithLock({ chainInMempool: async (txid) => mempool.has(txid) });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const secret = new Uint8Array(32).fill(13);
    const { line, sid } = aGrid(secret);
    const pub = seriesPublicationOutput(sid).script;
    const outBytes = (o) => Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(o.value || 0)); return b; })(), Buffer.from([o.script.length]), Buffer.from(o.script)]);
    const realHex = serializeUnsigned([{ txid: '11'.repeat(32), vout: 0 }], [seriesPublicationOutput(sid), dutyMarkerOutput(DAY, 'nextblock-day')].map(outBytes), null);
    const realTxid = txidOf(realHex);
    const fakeHex = txWith([pub], 0x44);
    const fakeTxid = txidOf(fakeHex);

    // Stranger posts fake first
    const rFake = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify({ line, tx: fakeHex }) });
    assert.equal(rFake.status, 200);
    assert.equal((await (await fetch(base + '/expected')).json()).expected[0].publication.txid, fakeTxid);

    // Build a minimal day duty world where openGrid posts unsigned first (simulating an older seat without sig support returning 409)
    const dir = mkdtempSync(join(tmpdir(), 'duty-3767-'));
    let nowMs = T0 + 10 * MIN;
    const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
    const firstHeight = 1000;
    const blocks = [];
    for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
    const tip = firstHeight + blocks.length - 1;
    const retries = [];
    let broadcast = false;
    const d = createDayDuty({
      game: 'nextblock', item: 'nextblock-day', role: 'primary', networkId: NETWORK_ID_TESTNET4,
      local: new Set([toHex(ORDER[0])]), dir,
      chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => [base] },
      chainCall: async (m) => {
        if (m === 'getrawmempool') return broadcast ? [realTxid] : [];
        if (m === 'getrawtransaction') { if (!broadcast) throw new Error('gone'); return realHex; }
        if (m === 'getblockhash') return 'hash-ok';
        if (m === 'getblockcount') return tip;
        throw new Error(`no ${m}`);
      },
      walletRpc: async (m) => {
        if (m === 'gettransaction') return { confirmations: 0, hex: realHex };
        throw new Error(`no ${m}`);
      },
      gridBase: async (g, slot, o2 = {}) => ({ ok: true, fields: { gameId: fromHex(GID) }, periodMs: 90000, version: 24, id: GID,
        censusHeight: tip - (o2.depth || 6), censusHash: 'hash-ok', donationSetId: new Uint8Array(32) }),
      openGrid: async (kind, o2) => {
        broadcast = true;
        // First announcement arrives BEFORE realTx reaches seat's mempool (unsigned, e.g. against an older #3740 seat -> 409)
        const announcePending = announceGrid({ lines: [line], tx: realHex, targets: [base] }).then((announced) => {
          assert.deepEqual(announced, { took: 0, of: 1 }, 'first unsigned announcement is refused 409 while tx is not in mempool');
          return announced;
        });
        return { ok: true, published: true, txid: realTxid, series: [toHex(sid)], lines: [line], rounds: o2.slots, announcedTo: [base], announcePending };
      },
      // Retry path also unsigned to verify recovery purely via #1126 retry once tx reaches mempool
      announce: async ({ lines, tx, targets }) => {
        const res = await announceGrid({ lines, tx, targets });
        retries.push(res);
        return res;
      },
      postSeries: async () => ({ took: 1, of: 1, refused: [] }),
      fedsNow: async () => [FED],
      seatCatalog: async () => new Map([[GID, { id: GID, name: 'nextblock', version: 24, dev: DEV }]]),
      devOf: { nextblock: DEV },
      fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [0, 1, 2].map((i) => ({ game: { id: GID },
        startTime: new Date(T0 + 20 * MIN + i * 90000).toISOString(), committee: { drawn: { game: ['k'], settlement: ['k'] } } })) }) }),
      canPay: async () => ({ ok: true }),
      now: () => nowMs, say: () => {},
      creatorOf: async () => toHex(ORDER[0]),
    });

    // Pass 1: publishes, first announcement refused 409, does NOT retry immediately in the same pass
    await d.look();
    assert.equal(broadcast, true, 'openGrid published the grid');
    assert.equal(retries.length, 0, 'does not immediately hammer the seat before tx propagation');
    assert.equal((await (await fetch(base + '/expected')).json()).expected[0].publication.txid, fakeTxid);

    // Real tx reaches the seat's mempool
    mempool.add(realTxid);

    // Within 10 min: still waiting for retry window
    nowMs += 5 * MIN;
    await d.look();
    assert.equal(retries.length, 0);

    // After 10 min: poster retries first announcement, seat accepts 200 and replaces the stranger's fake txid!
    // (the retry is answered behind the pass since kanban #3767 review r2-3: settled() waits for it)
    nowMs += 6 * MIN;
    await d.look(); await d.settled();
    assert.equal(retries.length, 1, 'poster retried the refused first announcement');
    assert.deepEqual(retries[0], { took: 1, of: 1 });
    assert.equal((await (await fetch(base + '/expected')).json()).expected[0].publication.txid, realTxid, 'seat now names the publisher\'s real txid');

    // Once all seats took it, no further retries
    nowMs += 11 * MIN;
    await d.look(); await d.settled();
    assert.equal(retries.length, 1, 'no more retries after all seats accepted');
    const kept = JSON.parse(readFileSync(join(dir, `nextblock-day-${DAY}.json`), 'utf8'));
    assert.equal(kept.announcedTxid, realTxid);
    assert.equal(kept.announce.tries, 2);
  } finally { await s.d.close(); }
});

// THE 2.0 LINE (kanban #3767 checked on 2.0): a version-40 grid is announced only with its creator's signature over (series id, txid)
// (kanban #4284, ruling #4447), so neither gap is open for one - a stranger's bytes, copied inputs or made up, carry no such signature
const aGrid40 = (secret, over = {}) => aGrid(secret, { protocolVersion: 40, ...over });

test('#3767 gap 1 on a version-40 grid: a seat with no chain takes no stranger\'s copied inputs - unsigned or forged, refused; its creator\'s fee raise taken', async () => {
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => { const r = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    const secret = new Uint8Array(32).fill(21);
    const { line, sid } = aGrid40(secret);
    const pub = seriesPublicationOutput(sid).script;
    const real = txWith([pub, Uint8Array.from([0x51])], 7);
    assert.deepEqual(await announceGrid({ lines: [line], tx: real, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.deepEqual(await named(), [txidOf(real)]);
    const copiedInputs = txWith([pub], 7);
    assert.equal((await post({ line, tx: copiedInputs }))[0], 422);
    assert.equal((await post({ line, tx: copiedInputs, sig: 'ab'.repeat(64) }))[0], 403);
    assert.deepEqual(await named(), [txidOf(real)]);
    const raised = txWith([pub, Uint8Array.from([0x52])], 7);
    assert.deepEqual(await announceGrid({ lines: [line], tx: raised, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.deepEqual(await named(), [txidOf(raised)]);
  } finally { await s.d.close(); }
});

test('#3767 gap 2 on a version-40 grid: a stranger cannot announce first, so the publisher\'s first announcement is taken before its tx reaches the mempool', async () => {
  const mempool = new Set();
  const s = await joinedWithLock({ chainInMempool: async (txid) => mempool.has(txid) });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => { const r = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    const secret = new Uint8Array(32).fill(22);
    const { line, sid } = aGrid40(secret);
    const pub = seriesPublicationOutput(sid).script;
    const fake = txWith([pub], 0x42);
    assert.equal((await post({ line, tx: fake }))[0], 422);
    assert.equal((await post({ line, tx: fake, sig: 'ab'.repeat(64) }))[0], 403);
    assert.deepEqual(await named(), []);
    const real = txWith([pub, Uint8Array.from([0x51])], 0x07);
    assert.deepEqual(await announceGrid({ lines: [line], tx: real, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.deepEqual(await named(), [txidOf(real)]);
  } finally { await s.d.close(); }
});

// THE REVIEW OF THE 2.0 PORT (kanban #3767, review round 1): four findings, each reproduced here before its fix
const sigOf = (sent, txid) => sent.find((b) => txidOf(b.tx) === txid);
const capturing = (sent) => (u, init) => { sent.push(JSON.parse(init.body)); return fetch(u, init); };

test('#3767 review 1: on a seat with no chain, a signed publication it replaced does not come back over its signed successor - across a restart too', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'exp-3767-r1-')), 'node.db');
  const start = () => serve(openStore(path), { plugins: HOSTED, port: 0 });
  let d = await start();
  try {
    const at = () => `http://127.0.0.1:${d.port}`;
    const post = async (body) => (await fetch(at() + '/expected', { method: 'POST', body: JSON.stringify(body) })).status;
    const named = async () => (await (await fetch(at() + '/expected')).json()).expected.map((e) => e.publication.txid);
    const secret = new Uint8Array(32).fill(31);
    const { line, sid } = aGrid(secret);
    const pub = seriesPublicationOutput(sid).script;
    const sent = [];
    const A = txWith([pub, Uint8Array.from([0x51])], 7), B = txWith([pub, Uint8Array.from([0x52])], 8);
    assert.deepEqual(await announceGrid({ lines: [line], tx: A, targets: [at()], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.deepEqual(await announceGrid({ lines: [line], tx: B, targets: [at()], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.deepEqual(await named(), [txidOf(B)]);
    // anyone may post A's announcement again, its creator's signature included: B stays named
    const replay = sigOf(sent, txidOf(A));
    assert.ok(replay && replay.sig);
    assert.equal(await post(replay), 409, 'a replaced signed publication must not return over its signed successor on a chain-less seat');
    assert.deepEqual(await named(), [txidOf(B)]);
    // and after a restart of the seat
    await d.close();
    d = await start();
    assert.deepEqual(await named(), [txidOf(B)]);
    assert.equal(await post(replay), 409, 'nor after a restart');
    assert.deepEqual(await named(), [txidOf(B)]);
    // the creator's next fee raise is still taken, and B cannot come back over it either
    const C = txWith([pub, Uint8Array.from([0x53])], 9);
    assert.deepEqual(await announceGrid({ lines: [line], tx: C, targets: [at()], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.equal(await post(sigOf(sent, txidOf(B))), 409);
    assert.equal(await post(replay), 409);
    assert.deepEqual(await named(), [txidOf(C)]);
  } finally { await d.close(); }
});

test('#3767 review 1 on a chain-reading seat: a replaced signed publication comes back only once this node sees it', async () => {
  const mempool = new Set();
  const s = await joinedWithLock({ chainInMempool: async (txid) => mempool.has(txid) });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => (await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) })).status;
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    const secret = new Uint8Array(32).fill(32);
    const { line, sid } = aGrid(secret);
    const pub = seriesPublicationOutput(sid).script;
    const sent = [];
    const A = txWith([pub, Uint8Array.from([0x51])], 7), B = txWith([pub, Uint8Array.from([0x52])], 8);
    assert.deepEqual(await announceGrid({ lines: [line], tx: A, targets: [base], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.deepEqual(await announceGrid({ lines: [line], tx: B, targets: [base], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.equal(await post(sigOf(sent, txidOf(A))), 409, 'A, seen by no chain here, does not return over B');
    assert.deepEqual(await named(), [txidOf(B)]);
    mempool.add(txidOf(A));
    assert.equal(await post(sigOf(sent, txidOf(A))), 200, 'A in this node\'s mempool and B not: A is the publication');
    assert.deepEqual(await named(), [txidOf(A)]);
  } finally { await s.d.close(); }
});

test('#3767 review 3: a fee raise that spends a kept coin and is in this node\'s mempool is taken without reading a block - version 40 and below', async () => {
  const mempool = new Set();
  let reads = 0;
  const s = await joinedWithLock({ chainInMempool: async (txid) => mempool.has(txid), chainTip: async () => 5000, chainBlockTxids: async () => { reads++; return []; } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => (await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) })).status;
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    // version 40: every announcement creator-signed (#4284)
    const secret = new Uint8Array(32).fill(33);
    const g40 = aGrid40(secret);
    const pub40 = seriesPublicationOutput(g40.sid).script;
    const A = txWith([pub40, Uint8Array.from([0x51])], 7), B = txWith([pub40, Uint8Array.from([0x52])], 7);
    assert.deepEqual(await announceGrid({ lines: [g40.line], tx: A, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    mempool.add(txidOf(B));
    reads = 0;
    assert.deepEqual(await announceGrid({ lines: [g40.line], tx: B, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.equal(reads, 0, 'a version-40 fee raise in the mempool spending a kept coin reads no block');
    // below version 40, unsigned: the same fee raise reads no block either (as on 2.0 before the port)
    const g = aGrid(secret, { seriesCount: 25 });
    const pub = seriesPublicationOutput(g.sid).script;
    const C = txWith([pub, Uint8Array.from([0x51])], 6), D = txWith([pub, Uint8Array.from([0x52])], 6);
    assert.equal(await post({ line: g.line, tx: C }), 200);
    mempool.add(txidOf(D));
    reads = 0;
    assert.equal(await post({ line: g.line, tx: D }), 200);
    assert.equal(reads, 0, 'an unsigned fee raise in the mempool spending a kept coin reads no block');
    assert.ok((await named()).includes(txidOf(B)) && (await named()).includes(txidOf(D)));
  } finally { await s.d.close(); }
});

// A DAY DUTY WHOSE FIRST ANNOUNCEMENT IS HELD OPEN (review 2 and 4): openGrid hands back an announcement the test settles; the retries counted
function heldWorld(dir) {
  const H = 3600000, MIN = 60000, DAY = 20753, T0 = dayStartMs(DAY);
  const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
  const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
  const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
  const GID = 'c4'.repeat(32), DEV = 'ab'.repeat(32), FED = '33'.repeat(32);
  const secret = new Uint8Array(32).fill(34);
  const { line, sid } = aGrid(secret);
  const outBytes = (o) => Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(o.value || 0)); return b; })(), Buffer.from([o.script.length]), Buffer.from(o.script)]);
  const realHex = serializeUnsigned([{ txid: '11'.repeat(32), vout: 0 }], [seriesPublicationOutput(sid), dutyMarkerOutput(DAY, 'nextblock-day')].map(outBytes), null);
  const realTxid = txidOf(realHex);
  const w = { nowMs: T0 + 10 * MIN, retries: [], firsts: [], held: [], holdRetries: false, posted: 0, hook: null, opts: [], sentWith: [], file: join(dir, `nextblock-day-${DAY}.json`), realTxid };
  const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= w.nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  const tip = firstHeight + blocks.length - 1;
  w.duty = () => createDayDuty({
    game: 'nextblock', item: 'nextblock-day', role: 'primary', networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[0])]), dir,
    chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://seat'] },
    chainCall: async (m) => { if (m === 'getrawmempool') return w.posted ? [realTxid] : []; if (m === 'getrawtransaction') { if (!w.posted) throw new Error('gone'); return realHex; } if (m === 'getblockhash') { const h = w.hook; w.hook = null; if (h && w.posted) await h(); return 'hash-ok'; } if (m === 'getblockcount') return tip; throw new Error(`no ${m}`); },
    walletRpc: async (m) => { if (m === 'gettransaction') return { confirmations: 0, hex: realHex }; throw new Error(`no ${m}`); },
    gridBase: async (g, slot, o2 = {}) => ({ ok: true, fields: { gameId: fromHex(GID) }, periodMs: 90000, version: 24, id: GID, censusHeight: tip - (o2.depth || 6), censusHash: 'hash-ok', donationSetId: new Uint8Array(32) }),
    openGrid: async (kind, o2) => {
      w.posted++;
      w.opts.push(o2);
      let settle; const announcePending = new Promise((r) => { settle = r; });
      const sent = () => { w.sentWith.push(existsSync(w.file) ? w.kept() : null); w.firsts.push(settle); return announcePending; };
      // a duty that asks for the send later (o2.announceLater) gets it as a function; otherwise it is out at once
      return { ok: true, published: true, txid: realTxid, series: [toHex(sid)], lines: [line], rounds: o2.slots, announcedTo: ['http://seat'],
        ...(o2.announceLater ? { announceLater: sent } : { announcePending: sent() }) };
    },
    announce: async () => { w.retries.push(w.nowMs); return w.holdRetries ? new Promise((r) => w.held.push(r)) : { took: 1, of: 1 }; },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[GID, { id: GID, name: 'nextblock', version: 24, dev: DEV }]]), devOf: { nextblock: DEV },
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [0, 1, 2].map((i) => ({ game: { id: GID }, startTime: new Date(T0 + 20 * MIN + i * 90000).toISOString(), committee: { drawn: { game: ['k'], settlement: ['k'] } } })) }) }),
    canPay: async () => ({ ok: true }), now: () => w.nowMs, say: () => {}, creatorOf: async () => toHex(ORDER[0]),
  });
  w.kept = () => JSON.parse(readFileSync(w.file, 'utf8'));
  return w;
}
const within = (p, ms) => Promise.race([p.then(() => true), new Promise((r) => { const t = setTimeout(() => r(false), ms); t.unref?.(); })]);

test('#3767 review 4: the duty pass does not wait for the first announcement - its answer is merged when it comes, into the posting as it stands', async () => {
  const w = heldWorld(mkdtempSync(join(tmpdir(), 'duty-3767-r4-')));
  const d = w.duty();
  const pass = d.look();
  try {
    assert.equal(await within(pass, 3000), true, 'the duty pass waited for the first announcement');
    assert.equal(w.posted, 1);
    assert.deepEqual([w.kept().announcedTxid, w.kept().announce.tries], [null, 1]);
    w.firsts[0]({ took: 1, of: 1 });
    await d.settled();
    assert.deepEqual([w.kept().announcedTxid, w.kept().announce.took, w.kept().announce.of], [w.realTxid, 1, 1], 'the answer merged once it came');
    w.nowMs += 11 * 60000; await d.look(); await d.settled();
    assert.equal(w.retries.length, 0, 'every seat took it: no retry');
  } finally { for (const s of w.firsts) s({ took: 0, of: 0 }); await pass; }
});

test('#3767 review 4: a first announcement answering after the posting moved on (a fee raise) does not mark the new txid announced', async () => {
  const w = heldWorld(mkdtempSync(join(tmpdir(), 'duty-3767-r4b-')));
  const d = w.duty();
  const pass = d.look();
  try {
    assert.equal(await within(pass, 3000), true, 'the duty pass waited for the first announcement');
    const k = w.kept();
    writeFileSync(w.file, JSON.stringify({ ...k, txid: 'ee'.repeat(32), bumped: true }) + '\n');
    w.firsts[0]({ took: 1, of: 1 });
    await d.settled();
    assert.deepEqual([w.kept().txid, w.kept().announcedTxid, w.kept().announce.took], ['ee'.repeat(32), null, undefined]);
  } finally { for (const s of w.firsts) s({ took: 0, of: 0 }); await pass; }
});

test('#3767 review 2: a restart while the first announcement is out waits the #1126 resend time before sending it again; after a success it sends none', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duty-3767-r2-'));
  const w = heldWorld(dir);
  const d1 = w.duty();
  const pass1 = d1.look();
  try {
    // the first send is out, unanswered, when the node stops
    for (let i = 0; i < 200 && !w.firsts.length; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(w.firsts.length, 1);
    for (let i = 0; i < 200; i++) { try { if (w.kept().txid) break; } catch { /* not yet kept */ } await new Promise((r) => setTimeout(r, 10)); }
    // a new process on the same posting, a minute later
    w.nowMs += 60000;
    const d2 = w.duty();
    await d2.look(); await d2.settled();
    assert.equal(w.posted, 1, 'the restarted duty posts no second grid');
    assert.equal(w.retries.length, 0, 'the restarted duty sent the first announcement again at once');
    w.nowMs += 10 * 60000;
    await d2.look(); await d2.settled();
    assert.equal(w.retries.length, 1, 'sent again once the resend time passed');
    assert.equal(w.kept().announce.tries, 2);
    assert.equal(w.kept().announcedTxid, w.realTxid);
    // after that success, another restart sends nothing more
    w.nowMs += 11 * 60000;
    const d3 = w.duty();
    await d3.look();
    // (this world's next pass posts the day's emergency grid, whose own first announcement is held: answered here)
    for (const s of w.firsts.slice(1)) s({ took: 1, of: 1 });
    await d3.settled();
    assert.equal(w.retries.length, 1, 'no send after a success');
    assert.equal(w.kept().announcedTxid, w.realTxid);
  } finally { for (const s of w.firsts) s({ took: 0, of: 0 }); await pass1; }
});

test('#3767 review 2: a restart while a retry of the first announcement is out counts that try and waits the resend time', async () => {
  const w = heldWorld(mkdtempSync(join(tmpdir(), 'duty-3767-r2b-')));
  const until = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
  const d1 = w.duty();
  const pass1 = d1.look();
  await until(() => w.firsts.length === 1);
  w.firsts[0]({ took: 0, of: 1 });   // refused by the one seat
  await pass1; await d1.settled();
  assert.deepEqual([w.kept().announcedTxid, w.kept().announce.tries], [null, 1]);
  w.nowMs += 11 * 60000;
  w.holdRetries = true;
  const d2 = w.duty();
  const pass2 = d2.look();
  let pass3 = null;
  try {
    await until(() => w.retries.length === 1);
    // the node stops while that retry is out; a new process a minute later
    w.nowMs += 60000;
    pass3 = w.duty().look();
    await within(pass3, 3000);
    assert.equal(w.retries.length, 1, 'the restarted duty sent the retry again at once');
    assert.equal(w.kept().announce.tries, 2, 'the retry out at the restart was counted');
  } finally { for (const r of w.held) r({ took: 0, of: 1 }); await pass2; await pass3; }
});

// THE RE-REVIEW OF THE 2.0 PORT (kanban #3767, review round 2): four findings, each reproduced here before its fix
test('#3767 review 2-1: a first announcement every seat took while the pass judged its posting stays taken - no send after a restart', async () => {
  const w = heldWorld(mkdtempSync(join(tmpdir(), 'duty-3767-r21-')));
  const d = w.duty();
  // the answer comes while the pass reads the posting's census block (judge), between watch()'s read of the file and its verdict write
  w.hook = async () => { w.firsts[0]({ took: 1, of: 1 }); await d.settled(); };
  try {
    await d.look(); await d.settled();
    assert.equal(w.hook, null, 'the answer came inside judge()');
    assert.deepEqual([w.kept().announcedTxid, w.kept().announce.took, w.kept().announce.of], [w.realTxid, 1, 1], 'the pass\'s verdict write lost the answer');
    w.nowMs += 11 * 60000;
    await w.duty().look();
    assert.equal(w.retries.length, 0, 'a restart sent the taken announcement again');
  } finally { for (const s of w.firsts) s({ took: 0, of: 0 }); }
});

test('#3767 review 2-3: a held retry of a refused first announcement does not hold the duty pass; its answer is merged by its try', async () => {
  const w = heldWorld(mkdtempSync(join(tmpdir(), 'duty-3767-r23-')));
  const d = w.duty();
  await d.look();
  w.firsts[0]({ took: 0, of: 1 });   // refused by the one seat
  await d.settled();
  w.nowMs += 11 * 60000; w.holdRetries = true;
  const pass = d.look();
  try {
    assert.equal(await within(pass, 3000), true, 'the duty pass waited for the retry');
    assert.equal(w.retries.length, 1);
    assert.deepEqual([w.kept().announcedTxid, w.kept().announce.tries], [null, 2]);
    w.held[0]({ took: 1, of: 1 });
    await d.settled();
    assert.deepEqual([w.kept().announcedTxid, w.kept().announce.tries, w.kept().announce.took], [w.realTxid, 2, 1], 'the retry\'s answer merged once it came');
    w.nowMs += 11 * 60000; await d.look();
    for (const s of w.firsts.slice(1)) s({ took: 1, of: 1 });   // (this world's next pass posts the day's emergency grid: its first announcement answered)
    await d.settled();
    assert.equal(w.retries.length, 1, 'every seat took it: no more retries');
  } finally { for (const s of w.firsts) s({ took: 0, of: 0 }); for (const r of w.held) r({ took: 0, of: 1 }); await pass; }
});

test('#3767 review 2 (ordering): a day posting is kept before its first announcement goes out', async () => {
  const w = heldWorld(mkdtempSync(join(tmpdir(), 'duty-3767-r2o-')));
  const d = w.duty();
  const pass = d.look();
  try {
    assert.equal(await within(pass, 3000), true);
    assert.equal(w.opts[0].announceLater, true, 'the duty asks openGrid for a send it starts itself');
    assert.equal(w.sentWith.length, 1, 'the first announcement was sent');
    assert.ok(w.sentWith[0], 'the first announcement went out before the posting was kept');
    assert.deepEqual([w.sentWith[0].txid, w.sentWith[0].announce.tries], [w.realTxid, 1]);
    w.firsts[0]({ took: 1, of: 1 }); await d.settled();
    assert.equal(w.kept().announcedTxid, w.realTxid);
  } finally { for (const s of w.firsts) s({ took: 0, of: 0 }); await pass; }
});

test('#3767 review 2-2: after a same-height reorg, a replaced publication now in this node\'s block comes back - the height cache is no proof', async () => {
  let tipIds = [], reads = 0;
  const mempool = new Set();
  const s = await joinedWithLock({ chainInMempool: async (txid) => mempool.has(txid), chainTip: async () => 5000, chainBlockTxids: async (h) => { reads++; return h === 5000 ? tipIds : []; } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => (await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) })).status;
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    const secret = new Uint8Array(32).fill(41);
    const { line, sid } = aGrid(secret);
    const pub = seriesPublicationOutput(sid).script;
    const sent = [];
    const A = txWith([pub, Uint8Array.from([0x51])], 7), B = txWith([pub, Uint8Array.from([0x52])], 8);
    assert.deepEqual(await announceGrid({ lines: [line], tx: A, targets: [base], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.deepEqual(await announceGrid({ lines: [line], tx: B, targets: [base], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.equal(await post(sigOf(sent, txidOf(A))), 409, 'A, seen by no chain here, does not return over B');
    // a reorg at the same height: block 5000 now holds A, and B is in no block and no mempool
    tipIds = [txidOf(A)]; reads = 0;
    assert.equal(await post(sigOf(sent, txidOf(A))), 200, 'A in this node\'s block at the tip, B nowhere: A is the publication');
    assert.ok(reads > 0, 'the blocks were read again');
    assert.deepEqual(await named(), [txidOf(A)]);
    // B, in the mempool now, spends none of A's coins and A is in a block: B does not return
    mempool.add(txidOf(B));
    assert.equal(await post(sigOf(sent, txidOf(B))), 409);
    assert.deepEqual(await named(), [txidOf(A)]);
  } finally { await s.d.close(); }
});

// a grid whose last round closes `ms` from now
function aGridClosingIn(secret, ms) {
  const t = parseSeriesLine(LIVE);
  const last = t.entryCloseMs + BigInt(Number(t.seriesCount) - 1) * BigInt(t.seriesPeriodMs);
  const shift = BigInt(Date.now() + ms) - last;
  return aGrid(secret, { startTimeMs: t.startTimeMs + shift, entryCloseMs: t.entryCloseMs + shift, committeeTimeMs: t.committeeTimeMs + shift });
}
const rowOf = (path, sid) => { const db = new DatabaseSync(path, { readOnly: true }); try { const r = db.prepare('SELECT body FROM expected_grids WHERE series = ?').get(toHex(sid)); return r ? JSON.parse(r.body) : null; } finally { db.close(); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const restart of [false, true]) {
  test(`#3767 review 2-4: the txids a series replaced are forgotten once its last round closed - ${restart ? 'at the next start' : 'by the running seat\'s sweep'}`, async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'exp-3767-r24-')), 'node.db');
    const was = process.env.ARENA_EXPECTED_SWEEP_MS;
    process.env.ARENA_EXPECTED_SWEEP_MS = restart ? '3600000' : '100';
    const start = () => serve(openStore(path), { plugins: HOSTED, port: 0 });
    let d = await start();
    try {
      const at = () => `http://127.0.0.1:${d.port}`;
      const secret = new Uint8Array(32).fill(restart ? 43 : 42);
      const { line, sid } = aGridClosingIn(secret, 4000);
      const pub = seriesPublicationOutput(sid).script;
      const A = txWith([pub, Uint8Array.from([0x51])], 7), B = txWith([pub, Uint8Array.from([0x52])], 8);
      assert.deepEqual(await announceGrid({ lines: [line], tx: A, targets: [at()], creatorSecret: secret }), { took: 1, of: 1 });
      assert.deepEqual(await announceGrid({ lines: [line], tx: B, targets: [at()], creatorSecret: secret }), { took: 1, of: 1 });
      assert.deepEqual(rowOf(path, sid).superseded, [txidOf(A)], 'kept while the grid runs');
      if (restart) await d.close();
      await sleep(4600);
      if (restart) d = await start();
      else await sleep(400);
      const row = rowOf(path, sid);
      assert.equal(row.superseded, undefined, 'the replaced txids outlived the grid');
      assert.deepEqual([row.publication.txid, row.series, row.line, row.creatorSigned], [txidOf(B), toHex(sid), line, true], 'the rest of the row is kept');
    } finally { await d.close(); if (was === undefined) delete process.env.ARENA_EXPECTED_SWEEP_MS; else process.env.ARENA_EXPECTED_SWEEP_MS = was; }
  });
}

test('#3767 review 3-1: a replacement whose chain read ends after the grid\'s last close is refused (410), and no replaced txid outlives the grid', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'exp-3767-r31-')), 'node.db');
  const was = process.env.ARENA_EXPECTED_SWEEP_MS;
  process.env.ARENA_EXPECTED_SWEEP_MS = '100';
  let release, reading = false;
  const held = new Promise((r) => { release = r; });
  const d = await serve(openStore(path), { plugins: HOSTED, port: 0, chainInMempool: async () => { reading = true; await held; return false; } });
  try {
    const at = `http://127.0.0.1:${d.port}`;
    const secret = new Uint8Array(32).fill(44);
    const { line, sid } = aGridClosingIn(secret, 1500);
    const pub = seriesPublicationOutput(sid).script;
    const A = txWith([pub, Uint8Array.from([0x51])], 7), B = txWith([pub, Uint8Array.from([0x52])], 8);
    assert.deepEqual(await announceGrid({ lines: [line], tx: A, targets: [at], creatorSecret: secret }), { took: 1, of: 1 });
    const codes = [];
    const replacing = announceGrid({ lines: [line], tx: B, targets: [at], creatorSecret: secret, fetchFn: async (u, init) => { const r = await fetch(u, init); codes.push(r.status); return r; } });
    while (!reading) await sleep(10);
    // the grid's last round closes and the sweep runs while the replacement waits on this node's mempool
    await sleep(1800);
    release();
    await replacing;
    assert.deepEqual(codes, [410], 'a grid closed meanwhile takes no replacement');
    await sleep(300);
    const row = rowOf(path, sid);
    assert.equal(row.superseded, undefined, 'the replaced txids outlived the grid');
    assert.equal(row.publication.txid, txidOf(A));
  } finally { release(); await d.close(); if (was === undefined) delete process.env.ARENA_EXPECTED_SWEEP_MS; else process.env.ARENA_EXPECTED_SWEEP_MS = was; }
});

test('#3767 review 3-2: the heights a return read again leave the height cache once the tip moves past them, as every other read does', async () => {
  let tip = 1000;
  const reads = new Map();
  const s = await joinedWithLock({ chainInMempool: async () => false, chainTip: async () => tip, chainBlockTxids: async (h) => { reads.set(h, (reads.get(h) || 0) + 1); return []; } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => (await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) })).status;
    const secret = new Uint8Array(32).fill(45);
    const { line, sid } = aGrid(secret);
    const pub = seriesPublicationOutput(sid).script;
    const sent = [];
    const A = txWith([pub, Uint8Array.from([0x51])], 7), B = txWith([pub, Uint8Array.from([0x52])], 8), C = txWith([pub, Uint8Array.from([0x53])], 9);
    assert.deepEqual(await announceGrid({ lines: [line], tx: A, targets: [base], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.deepEqual(await announceGrid({ lines: [line], tx: B, targets: [base], creatorSecret: secret, fetchFn: capturing(sent) }), { took: 1, of: 1 });
    assert.equal(await post(sigOf(sent, txidOf(A))), 409, 'a return at tip 1000 reads blocks 1000..701 again');
    tip = 5000;
    assert.equal(await post(sigOf(sent, txidOf(A))), 409, 'a return at tip 5000 reads blocks 5000..4701');
    // back at tip 1000 (a test fixture's tip, so the cache can be seen): blocks 1000..701 are read again - they had left the cache
    tip = 1000; reads.clear();
    assert.deepEqual(await announceGrid({ lines: [line], tx: C, targets: [base], creatorSecret: secret }), { took: 1, of: 1 });
    assert.ok((reads.get(1000) || 0) > 0, 'the heights a return read stayed in the height cache after the tip moved 4000 blocks past them');
  } finally { await s.d.close(); }
});

test('#3767 review 3-3: the sweep of replaced txids reads its rows through an index of the rows still carrying them - no scan of the grids kept', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'exp-3767-r33-')), 'node.db');
  const d = await serve(openStore(path), { plugins: HOSTED, port: 0 });
  await d.close();
  const db = new DatabaseSync(path);
  try {
    const put = db.prepare('INSERT INTO expected_grids (series, body, last_close_ms) VALUES (?, ?, ?)');
    for (let i = 0; i < 2000; i++) put.run(`s${i}`, JSON.stringify({ series: `s${i}`, lastCloseMs: Date.now() + 3600000 }), Date.now() + 3600000);
    put.run('r', JSON.stringify({ series: 'r', superseded: ['ab'] }), Date.now() + 3600000);
    db.exec('ANALYZE');
    // the sweep's own statement, as server.js runs it
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT series, body FROM expected_grids WHERE last_close_ms <= ? AND body LIKE '%"superseded":[%' LIMIT 1000`).all(Date.now()).map((r) => r.detail);
    assert.ok(plan.length === 1 && /^SEARCH expected_grids USING INDEX expected_grids_replaced /.test(plan[0]), `the sweep scans every kept grid: ${plan.join('; ')}`);
    assert.deepEqual(db.prepare(`SELECT series FROM expected_grids INDEXED BY expected_grids_replaced WHERE last_close_ms > 0 AND body LIKE '%"superseded":[%'`).all().map((r) => r.series), ['r'], 'the index holds only the rows awaiting their strike');
  } finally { db.close(); }
});
