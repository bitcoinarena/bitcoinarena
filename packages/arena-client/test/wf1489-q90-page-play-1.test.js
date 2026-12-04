// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-page-play-1 (kanban #1489, angle: the player page against ONE malicious seat).
//
// A HOME SEAT THAT GOES SILENT HOLDS EVERY LATER MARK OF THE RUN. #3170/#3172 gave a batch a deadline on the home
// seat's answer (#sendWithin), so a home seat that keeps its /play socket open and answers nothing no longer stalls the
// INPUTS: they time out and the peers carry them (#2515). The MARKS were left on plain send(): `mark()` awaits the home
// seat's answer and every peer's together (Promise.all), with no deadline. The silent home seat never answers, so the
// first mark after the silence never settles - the peers' real receipts are never read, the head never moves,
// `marking` stays set and every later markNow is skipped ("marksSkipped"), the final mark included. The peers hold all
// the inputs and could carry every mark (6 of 7 > 5), yet the run's canonical chain stops at the silence: one seat cuts
// an honest run at a tick it chooses.
//
// SAFE BEHAVIOUR asserted: with six honest peers receipting, a mark taken after the home seat went silent settles,
// goes live on the peers' receipts, and the run's final mark (finish) goes out and lives too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { WebSocketServer } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';

import { Client } from '../src/client.js';
import { decodeCheckpoint, checkpointId, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, joinSignedReceipt, receiptId } from '../../arena-protocol/src/receipt.js';
import { TYPE_CHECKPOINT, TYPE_SIGNED_INPUT_BATCH, SIGNED_INPUT_BATCH_WIRE_BYTE } from '../../arena-protocol/src/constants.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';

const require = createRequire(import.meta.url);
const core = require('../../nextblock/dist/blwp-core.js');
const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const race = (p, ms) => Promise.race([p, wait(ms).then(() => 'STILL WAITING')]);

/** A seat's /play door on a plain http server: `onFrame(ws, data, isBinary)`; any http request is answered 404. */
async function seat(onFrame) {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end('no'); });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('message', (data, isBinary) => onFrame(ws, new Uint8Array(data), isBinary));
  }));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); server.close(() => ok()); server.closeAllConnections?.(); }),
  };
}

/** An honest peer seat: takes every batch, receipts every mark with a real signature under its committee key. */
function honestPeer(secret) {
  const pub = schnorr.getPublicKey(secret);
  return seat((ws, bytes, isBinary) => {
    if (!isBinary) { ws.send('error unknown text message'); return; }
    // on 2.0 a client sends a signed batch under 1.9's wire byte 0x36 (kanban #3923, SIGNED_INPUT_BATCH_WIRE_BYTE); a 2.0 seat's /play takes both
    if (bytes[0] === SIGNED_INPUT_BATCH_WIRE_BYTE || bytes[0] === TYPE_SIGNED_INPUT_BATCH) { ws.send('60'); return; }
    if (bytes[0] === TYPE_CHECKPOINT) {
      const id = checkpointId(decodeCheckpoint(splitSigned(bytes).body));
      const r = { checkpointId: id, nodePubkey: pub, receivedAtMs: BigInt(Date.now()) };
      ws.send(joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), secret)), { binary: true });
      return;
    }
    ws.send('error what is this');
  });
}

test('wf1489-q90-page-play-1: a silent home seat does not hold every later mark: the peers\' receipts carry it', async () => {
  const home = await seat(() => { /* the malicious home seat: socket open, says nothing */ });
  const secrets = Array.from({ length: 6 }, () => schnorr.utils.randomSecretKey());
  const peers = await Promise.all(secrets.map(honestPeer));
  const session = ed25519.utils.randomSecretKey();
  const client = new Client({ base: home.base, core, sign: (id) => ed25519.sign(id, session), verify });
  try {
    client.nodes = [b32(0x44), ...secrets.map((s) => schnorr.getPublicKey(s))];   // the round's 7: home + 6 peers
    client.gameVerifySlots = 7;
    client.deliverTo(peers.map((p) => p.base));
    client.batchAnswerMs = 300;
    await client.connect();
    const roundId = b32(1), entryId = b32(2);
    client.setRound({ roundId, entryId, blockTicks: BLOCK_TICKS });

    // 60 ticks: the silent home seat lets the batch time out, the six peers carry it (#3172, #2515) - this part works
    for (let i = 0; i < 60; i++) client.record([45875, 0, 0, 0, 0]);
    for (let i = 0; i < 20 && client.nextTick < 60; i++) { await race(client.drain() || Promise.resolve(), 2000); await wait(20); }
    assert.equal(client.nextTick, 60, `the peers carried the inputs past the silent home seat (nextTick ${client.nextTick})`);
    assert.ok(client.peers.every((b) => client.peerFeed(b).ticks >= 60), 'every peer holds the 60 ticks');

    // the mark at 60: six honest peers receipt it at once - 6 of 7, above the 5 a mark needs
    const m1 = await race(client.markNow('ab'.repeat(32), 60), 8000);
    console.log(`  mark at 60: ${m1 === 'STILL WAITING' ? 'STILL WAITING after 8 s' : `${m1.answer} live=${m1.live}`}; `
      + `head ${Buffer.from(client.head).toString('hex').slice(0, 16)}; marking ${!!client.marking}`);
    // and the run's end: DELIVERED at 120, the final mark (finish -> awaitPublishes -> markNow final)
    for (let i = 0; i < 60; i++) client.record([45875, 0, 0, 0, 0]);
    const fin = await race(client.finish({ stateHash: 'cd'.repeat(32), tick: 120, why: 'DELIVERED' }), 8000);
    console.log(`  finish at 120: ${fin === 'STILL WAITING' ? 'STILL WAITING after 8 s' : `unsent ${fin.unsent} final mark ${fin.mark && fin.mark.answer} live=${fin.mark && fin.mark.live}`}; `
      + `ended ${client.ended} (${client.ending}); marksSkipped ${client.marksSkipped}`);
    assert.notEqual(m1, 'STILL WAITING', 'the mark at 60 never settled: mark() waits on the silent home seat with no deadline');
    assert.equal(m1.live, true, 'six peers receipted the mark at 60, so it is live');
    assert.notEqual(fin, 'STILL WAITING', 'finish() never returned: the DELIVERED run\'s final mark was never sent');
    assert.ok(fin.mark && fin.mark.live === true, `the final mark went out and lived on the peers' receipts: ${fin.mark && fin.mark.answer}`);
  } finally {
    client.ended = true; client.close();
    await home.close(); for (const p of peers) await p.close();
  }
});
