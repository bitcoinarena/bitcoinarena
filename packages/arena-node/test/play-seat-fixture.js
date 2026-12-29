// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// ONE SEAT FOR THE /play TESTS (kanban #6410, #6445): an open FREE round of the counter core and the attacker's own free entry (after audit-4775.test.js),
// and a local spy peer. Nothing outside 127.0.0.1 is contacted (publicationRelays is empty).
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import v8 from 'node:v8';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { WebSocket, WebSocketServer } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { COUNTER, COUNTER_HASH } from './cores/counter.js';
import { testGame } from './plugins/sign.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { encodeRoundContract, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { assumeStakeSeen } from './assignment.js';

const TICKS = 10800;
const CONFIG = { target: 1000, ticks: TICKS };
const CONFIG_HASH = createHash('sha256').update(`counter-config:${CONFIG.target}:${CONFIG.ticks}`).digest();
const GAME = testGame({ name: 'long-counter', cores: new Map([[COUNTER_HASH, Object.freeze({ ...COUNTER, configs: new Map([[CONFIG_HASH.toString('hex'), CONFIG]]) })]]), runTicksMax: TICKS });
export const b32 = (n) => new Uint8Array(32).fill(n);
const START_MS = 60500;
const contract = {
  networkId: b32(0x4e), configHash: new Uint8Array(CONFIG_HASH), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: GAME.gameId, simCoreHash: Buffer.from(COUNTER_HASH, 'hex'),
  startTimeMs: BigInt(START_MS), entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)],
};
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function seat() {
  const node = await serve(openStore(), { plugins: [GAME], port: 0, funded: () => true, roundClock: () => START_MS + 1000 });
  const post = async (path, body) => { const r = await fetch(`http://127.0.0.1:${node.port}${path}`, { method: 'POST', body }); return new Uint8Array(await r.arrayBuffer()); };
  const session = ed25519.utils.randomSecretKey();
  const rid = await post('/round', encodeRoundContract(contract));
  assert.equal(rid.length, 32, `setup: the round: ${Buffer.from(rid)}`);
  const e = { roundId: rid, playerPubkey: b32(6), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e),
    vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  const eid = await post('/entry', encodeEntryContract(e));
  assert.equal(eid.length, 32, `setup: the free entry: ${Buffer.from(eid)}`);
  assumeStakeSeen(node.round, e);
  const sign = (id) => ed25519.sign(id, session);
  const mark = (m) => { const c = { roundId: rid, entryId: eid, ...m }; return { id: checkpointId(c), bytes: joinSigned(encodeCheckpoint(c), sign(checkpointId(c))) }; };
  return { node, rid, eid, sign, mark };
}
export const open = (port) => new Promise((resolve, reject) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/play`); ws.on('open', () => resolve(ws)); ws.on('error', reject); });
/** one frame, its one answer */
export const ask = (ws, m) => new Promise((resolve) => { ws.once('message', (d, bin) => resolve(bin ? new Uint8Array(d) : d.toString())); ws.send(m); });
/** a peer: counts GET /entry-void (answered 404 after `voidMs`) and the /play sockets opened to it */
export async function spyPeer({ voidMs = 0 } = {}) {
  const hits = { entryVoid: 0, play: 0 };
  const srv = createServer((req, res) => {
    const path = (req.url || '').split('?')[0];
    req.resume();
    if (path === '/entry-void') { hits.entryVoid++; setTimeout(() => { res.writeHead(404); res.end('none'); }, voidMs); return; }
    res.writeHead(404); res.end('none');
  });
  const wss = new WebSocketServer({ server: srv, path: '/play' });
  wss.on('connection', (ws) => { hits.play++; ws.on('message', () => ws.send('error spy')); ws.on('error', () => {}); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { hits, url: `http://127.0.0.1:${srv.address().port}`, close: async () => { for (const c of wss.clients) c.terminate(); wss.close(); srv.closeAllConnections(); await new Promise((r) => srv.close(r)); } };
}
v8.setFlagsFromString('--expose-gc');
const collect = vm.runInNewContext('gc');
export const memory = async () => { for (let i = 0; i < 3; i++) { collect(); await wait(30); } const m = process.memoryUsage(); return { heap: m.heapUsed, buffers: m.arrayBuffers }; };
