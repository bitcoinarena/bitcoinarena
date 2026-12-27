// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The seat of listing-signer-dies-6958.test.js, in a process of its own, for the question is whether that process ends. Its listing signer is ended twice while it signs
// several rows: at the first window, and at rows whose facts changed. The last line it prints says what the askers got. With `form2` every asker asks for the list under
// one signature (kanban #6940); with `lists` the signer is ended at that list's signature, while a window stands.
import { Worker } from 'node:worker_threads';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { seriesTemplate, seriesIndexAt } from '../../arena-protocol/src/series.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { lobbyListHash, lobbyListId } from '../../arena-protocol/src/lobby-list.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const base = (nodes) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1,
  gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 4920,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
});

// the signer is known by what it is sent: { id, messages }. While `armed`, one asked for several rows is ended with the ask in its hands
const how = process.argv.slice(2), lists = how.includes('lists'), form = how.includes('form2') ? '&form=2' : '';
let always = how.includes('always'), armed = !lists, listsRead = 0; const ended = [], signers = new Set();
const post = Worker.prototype.postMessage;
// The signer ends before it reads the ask: handed over first, a quick one had signed it by then, and the asker rightly got the list (kanban #7750)
Worker.prototype.postMessage = function (m, ...more) {
  const ask = Array.isArray(m?.messages); if (ask) signers.add(this);
  if (!ask || !armed || !(always || m.messages.length > 1)) return post.call(this, m, ...more);
  armed = always; ended.push(m.messages.length); this.terminate();
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const first = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, now: () => NOW }), nodes = [first.round.pubkey];
await first.close();
const k0 = seriesIndexAt(NETWORK_ID_REGTEST, NOW) - 1;
const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, series: [0, 1, 2, 3].map((j) => seriesTemplate(base(nodes), k0 + j)) });
// an answer in either form: today's JSON, or the list's head line and one line a row
// `ms` is what an asker waited while the seat stood idle: a wait for a signer that is gone is idle time, a slow machine's work is not.
// `busyMs` is the processor time the process used meanwhile: a wait that spins is not idle, and a slow machine adds none (kanban #7750)
const ask = async (q, more = form) => { const from = performance.eventLoopUtilization(), cpu = process.cpuUsage(), r = await fetch(`http://127.0.0.1:${s.port}/rounds${q}${more}`), text = await r.text();
  let body;
  if (/ndjson/.test(r.headers.get('content-type'))) { const [first, ...lines] = text.split('\n'), head = JSON.parse(first); listsRead++; body = { node: head.node, nowMs: head.nowMs, head, lines, rounds: lines.map((l) => JSON.parse(l)) }; }
  else body = JSON.parse(text);
  const used = process.cpuUsage(cpu);
  return { status: r.status, body, ms: performance.eventLoopUtilization(from).idle, busyMs: (used.user + used.system) / 1000 }; };
const listStands = ({ head, lines, rounds }) => head.rows === lines.length && toHex(lobbyListHash(rounds.map(({ id }, i) => ({ id, line: lines[i] })))) === head.listHash
  && schnorr.verify(fromHex(head.sig), lobbyListId({ nodePubkey: fromHex(head.node), nowMs: head.nowMs, builtMs: head.builtMs, question: head.question, rows: head.rows, listHash: fromHex(head.listHash) }), fromHex(head.node));
const stands = (body) => (body.head ? listStands(body) : body.rounds.every((x) => schnorr.verify(fromHex(x.sig), lobbyListingId({ roundId: fromHex(x.id), nodePubkey: fromHex(body.node), nowMs: BigInt(body.nowMs), phase: x.phase,
  assignedHere: !!x.assignedHere, joined: Number(x.joined), playing: Number(x.playing) }), fromHex(body.node))));
const listed = async (ms) => { let r; const t = performance.now(); do { r = await ask('?next=8'); if (r.body.rounds.length) break; await wait(250); } while (performance.now() - t < ms); return { ...r, after: Math.round(performance.now() - t) }; };
if (lists) {                                             // a window stands; then every signer dies for 13 s, at the lists' signatures, with five askers each 300 ms
  const first = await ask('?next=8', ''), before = signers.size; armed = true; always = true;
  const t = performance.now(), got = []; let i = 0;
  while (performance.now() - t < 13000) { got.push(...await Promise.all(Array.from({ length: 5 }, () => ask(`?next=${(i++ % 64) + 1}`, '&form=2')))); await wait(300); }
  const workers = signers.size - before, signed = s.listsSigned(), ends = ended.length; armed = false;
  let back = null; const u = performance.now();
  for (let k = 0; performance.now() - u < 30000; k++) { back = await ask(`?next=${(k % 64) + 1}&compact=1`, '&form=2'); if (back.body.head) break; await wait(500); }
  const after = Math.round(performance.now() - u);       // read here: checking the 1,500 to 3,100 signatures below is the test's own time, 4 s and more (kanban #7750)
  await s.close();
  console.log(`OUT ${JSON.stringify({ first: first.body.rounds.length, asks: got.length, ok: got.filter((r) => r.status === 200 && !r.body.head && r.body.rounds.length && stands(r.body)).length,
    slowest: Math.round(Math.max(...got.map((r) => r.ms))), busiest: Math.round(Math.max(...got.map((r) => r.busyMs))), workers, ends, signed, back: [!!back.body.head, stands(back.body), after] })}`);
  process.exit(0);
}
if (always) {                                            // every signer dies for 13 s, with twenty askers a second and a half
  const t = performance.now(), got = [];
  while (performance.now() - t < 13000) { got.push(...await Promise.all(Array.from({ length: 20 }, (_, i) => ask(`?next=${i + 1}`)))); await wait(1500); }
  const workers = signers.size, signed = s.listsSigned(); armed = false; const back = await listed(30000);
  await s.close();
  console.log(`OUT ${JSON.stringify({ asks: got.length, ok: got.filter((r) => r.status === 200 && !r.body.head && !r.body.rounds.length).length, slowest: Math.round(Math.max(...got.map((r) => r.ms))), busiest: Math.round(Math.max(...got.map((r) => r.busyMs))), workers, signed, back: [back.body.rounds.length, stands(back.body), back.after] })}`);
  process.exit(0);
}
const at = await ask('?next=8'), next = await listed(10000);
const out = { ended, atDeath: [at.status, at.body.rounds.length], next: [next.status, next.body.rounds.length, stands(next.body)] };
// five rows' facts change at once: signed again behind the asker, and the signer ends there too
const joined = new Set(next.body.rounds.slice(0, 5).map((r) => r.id)), own = s.round.playersOf.bind(s.round);
s.round.playersOf = (rid) => (joined.has(toHex(rid)) ? { joined: 1, playing: 0 } : own(rid));
armed = true; await ask('?next=9'); for (let i = 0; i < 50 && ended.length < 2; i++) await wait(100);
let last = null; for (let i = 10; i < 30; i++) { last = await ask(`?next=${i}`); if (last.body.rounds.filter((r) => r.joined === 1).length === 5) break; await wait(500); }
out.changed = [last.status, last.body.rounds.filter((r) => r.joined === 1).length, stands(last.body)]; out.signers = signers.size; out.lists = listsRead;
await s.close();
console.log(`OUT ${JSON.stringify(out)}`);
process.exit(0);
