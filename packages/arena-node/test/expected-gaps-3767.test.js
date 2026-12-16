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
import { mkdtempSync, readFileSync } from 'node:fs';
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
    nowMs += 6 * MIN;
    await d.look();
    assert.equal(retries.length, 1, 'poster retried the refused first announcement');
    assert.deepEqual(retries[0], { took: 1, of: 1 });
    assert.equal((await (await fetch(base + '/expected')).json()).expected[0].publication.txid, realTxid, 'seat now names the publisher\'s real txid');

    // Once all seats took it, no further retries
    nowMs += 11 * MIN;
    await d.look();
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
