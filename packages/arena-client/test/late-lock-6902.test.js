// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6902: A SEAT THAT TAKES THE STAKE LOCK LATE. The page waited 60 s for five of seven, then told the player that his game did not open; the client went on
// handing the lock over, a fifth seat took it at 70 s, before the round's start deadline, and with no first mark the seats' door signs FORFEIT. The page's own entry
// (ARENA_HOSTED_GO) over the client's real join and hand-over to seven seats on a local server; the clock runs 20 times as fast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { Client } from '../src/client.js';
import { handoffStartByMs, hostedEntryTooLate, notTakenWords } from '../src/handoff.js';
import * as handoff from '../src/handoff.js';
import { decodeEntryContract, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const GO = (() => { const k = PAGE.indexOf('    const LOCK_OPEN_LAST_MS = '), a = k > 0 ? k : PAGE.indexOf('    window.ARENA_HOSTED_GO = async'), b = PAGE.indexOf('    // LOOKING (kanban #3978', a); assert.ok(a > 0 && b > a); return PAGE.slice(a, b); })();
const K = 20, realNow = Date.now.bind(Date), realLater = globalThis.setTimeout, zero = realNow();
Date.now = () => Math.round(zero + (realNow() - zero) * K); globalThis.setTimeout = (f, ms = 0, ...a) => realLater(f, ms / K, ...a);
const b32 = (n) => new Uint8Array(32).fill(n), RID = toHex(b32(0x31)), CORE = b32(7);
const FIELDS = { paymentImage: { kind: 'point', bytes: new Uint8Array(33).fill(2) }, amountMsat: 100000n, claimPk: new Uint8Array(33).fill(3), refundPk: new Uint8Array(33).fill(2), expiration: 900144 };

/** One paid entry; the round starts in `startIn` s, seat i takes the lock from `from[i]` s on. All answers in seconds from the tap. */
async function enter({ stay = null, hang = [], startIn = 90, from = [0, 0, 0, 0, 70, 70, 70], accepted = null, joinTick = 0, openS = 0, known = null, saved = null, late = false } = {}) {
  const t0 = Date.now(), at = () => (Date.now() - t0) / 1000, w = { took: {}, played: null, failed: null, why: null };
  const srv = createServer((req, res) => { const m = /^\/n(\d+)\/(entry|lock-claim|lock|fee-lock)/.exec(req.url), chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
    const i = m && Number(m[1]); if (!m) { res.writeHead(404); return res.end('no'); }
    if (m[2] === 'entry') { w.posts = (w.posts || 0) + 1; res.writeHead(201); return res.end(Buffer.from(entryId(decodeEntryContract(new Uint8Array(Buffer.concat(chunks)))))); }
    if (/lock$/.test(m[2]) && hang.includes(i)) return;
    if (m[2] === 'lock') { if (at() < from[i]) { res.writeHead(503); return res.end('this seat cannot reach the federation'); } if (w.took[i] === undefined) w.took[i] = at(); }
    res.writeHead(201); return res.end('taken'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = (i) => `http://127.0.0.1:${srv.address().port}/n${i}`, nodes = [0, 1, 2, 3, 4, 5, 6].map(base);
  const round = { gameId: b32(9), startTimeMs: BigInt(t0 + startIn * 1000), entryCloseMs: BigInt(t0 + startIn * 1000), protocolVersion: 42, stakeMsat: 100000n, gameVerifySlots: 7 };
  if (late) Object.assign(round, { seriesId: b32(2), entryCloseMs: round.startTimeMs + 45000n });   // a late-join series (kanban #8021)
  const entry = { roundId: b32(0x31), playerPubkey: b32(0x32), stakeCommitment: b32(0x34), stakeMsat: 100000n, feeMsat: 0n, donationMsat: 0n, joinTick, worldSecret: new Uint8Array(32), vssSharesRef: b32(5), stakePoint: new Uint8Array(33).fill(2),
    feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: b32(1), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  const lock = { fields: FIELDS, needed: 5, ...(accepted ? { accepted } : {}) }; if (accepted) accepted.catch(() => {});
  let client = null; const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']), pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const store = {}, C = { savedLock: (st, who) => (st === store && toHex(who.roundId) === toHex(entry.roundId) && toHex(who.playerPubkey) === toHex(entry.playerPubkey) ? saved : null), toHex, fromHex, entryId, encodeEntryContract, handoffStartByMs, lateJoinEntryTooLate: handoff.lateJoinEntryTooLate, hostedEntryTooLate, dayGameOf: () => null, dayBoardStale: () => false, dayClockRefusal: () => false,
    Client: { at: async (d, o) => { client = new Client({ base: base(0), core: {}, sign: o.sign, verify: () => true }); client.peers = nodes.slice(1); client.stakeLock = lock; client.openRound = () => new Promise((r) => setTimeout(r, openS * 1000)); return client; } } };
  const committee = nodes.map((endpoint, i) => ({ node: toHex(b32(i + 1)), endpoint })), join = { round: RID, state: 'joining' }, waits = [];
  const window = { ARENA_ROUND: round, ARENA_CHAIN: { headers: [1], bonds: [1] }, ARENA_ENTRY: entry, ARENA_NODES: nodes, ARENA_JOIN: join, ARENA_GAMES_FULL: [{ id: toHex(round.gameId), name: 'nextblock', manifest: { clients: ['cc'.repeat(32)] } }],
    ARENA_HOSTED_COMMITTEE: async () => committee, ARENA_ENTRY_SEATS: (r, cs) => cs.map((c) => c.map((node) => ({ node, at: [committee.find((x) => x.node === node).endpoint] }))), ARENA_HOSTED_SESSION_KEY: async () => ({ priv: pair.privateKey, pub, pkcs8Hex: '30'.repeat(48) }), ARENA_HOSTER_KEEP: (x) => { w.kept = x; }, ...(known ? { ARENA_LOCK_STATE: () => w.state || known, ARENA_LOCK_ENTRY: (r, state, o) => { w.state = state; (w.told ||= []).push([state, !!(o && o.closeMs)]); }, ARENA_BROWSER_STORE: () => store } : {}),
    ...(stay ? { ARENA_HOSTED_STAY: async (o, startMs) => { w.stayed = { at: at(), startIn: (startMs - t0) / 1000, committee: o.committee.length, threshold: o.threshold, entry: o.entryIdHex, startBy: (o.startByMs - t0) / 1000, locking: o.locking }; return stay(); } } : {}),
    ARENA_HANDOFF: async (o) => { w.entry = o.entryIdHex; w.played = at(); w.startBy = (o.startByMs - t0) / 1000; w.wait = join.lockWait; return { ok: true }; } };
  new Function('window', 'ARENACLIENT', 'location', 'console', 'prepRound', GO)(window, C, { hostname: 'x' }, { log() {}, warn() {}, error() {} }, () => ({ signer: Promise.resolve({ signerNodes: committee.map((c) => c.node) }) }));
  const tick = setInterval(() => { if (join.lockWait && !waits.includes(join.lockWait)) { waits.push(join.lockWait); if (/^Too few/.test(join.lockWait) && w.fewAt === undefined) w.fewAt = at(); } }, 20);
  try { await window.ARENA_HOSTED_GO(RID); } catch (e) { w.failed = at(); w.why = e.message; }
  if (client) await Promise.race([client.lockHanding, new Promise((r) => setTimeout(r, 130000))]); clearInterval(tick);
  srv.closeAllConnections(); srv.close(); const times = Object.values(w.took).sort((a, b) => a - b);
  // the seats count it when five of them saw the lock before the start deadline (round.js stakeSeen, #lateStakeVoid)
  const startBy = startIn + joinTick / 60 + 15, fifth = times[4] ?? null;
  return { ...w, waits, startBy, fifth, counted: fifth !== null && fifth <= startBy };
}
const s = (x) => (x === null || x === undefined ? 'never' : `${x.toFixed(0)} s`), facts = (n, r) => console.log(`  ${n}: start deadline ${s(r.startBy)}, fifth seat ${s(r.fifth)}, counted ${r.counted}, game opened ${s(r.played)}, told it failed ${s(r.failed)}`);

test('#6902 the measured case: the fifth seat takes the lock at 70 s, before the start deadline - the game opens then, and nobody is told it failed', async () => {
  const r = await enter(); facts('starts in 90 s', r); assert.equal(r.counted, true); assert.equal(r.failed, null, r.why); assert.ok(r.played >= r.fifth - 1 && r.played < r.fifth + 6, `${r.played}`); assert.ok(r.played < r.startBy - 20);
  assert.match(r.waits.join(' '), /Your stake is locked\. Waiting for the round’s nodes to take it, \d+ s at most/); assert.equal(r.wait, null, 'the words are gone when the game opens');
});
test('#6902 whatever the seats do, an entry whose stake can still count has its game open before the run begins', async () => {
  for (const [name, o] of [['two seats back at 95 s, near the deadline', { from: [0, 0, 0, 0, 95, 95, 95] }], ['no seat takes it before the deadline', { from: [0, 0, 0, 999, 999, 999, 999] }], ['starts in 40 s', { startIn: 40 }], ['a run that has started, its join 30 s on', { startIn: -20, joinTick: 3000 }]]) {
    const r = await enter(o); facts(name, r); assert.equal(r.failed, null, `${name}: ${r.why}`); assert.ok(r.played !== null && r.played <= r.startBy - 15 - 8, `${name}: ${r.played} of ${r.startBy}`); }
});
test('#7630 a home seat silent until the run could no longer start: no entry goes out, the lock stays free, and the player reads why', async () => {
  const late = { from: [0, 0, 0, 0, 0, 0, 0], startIn: -5, joinTick: 2100, known: 'no' };   // planned 30 s ahead, its door 45 s from the tap
  const r = await enter({ ...late, openS: 18 });
  assert.equal(r.posts, undefined, 'no seat was sent the entry'); assert.equal(r.played, null); assert.equal(r.state, 'no'); assert.equal(r.kept, undefined, 'nothing waits on it after a reload');
  assert.match(notTakenWords(r.why, { closeMs: Date.now(), locked: true, entry: r.state }), /^The round closed before its nodes had your entry/);
  const ok = await enter({ ...late, openS: 2 }); assert.equal(ok.failed, null, ok.why); assert.equal(ok.state, 'in'); assert.ok(ok.played !== null, 'a home seat that answers: as before');
  const two = await enter({ ...late, openS: 18, saved: { entry: 'ab'.repeat(32), committedTo: null } });   // another tab of this browser named its entry in the same lock
  assert.equal(two.posts, undefined); assert.equal(two.state, 'maybe'); assert.match(two.why, /another tab of this browser has entered this round/); assert.deepEqual(two.told, [['maybe', false]], 'the shared record is not marked refused');
  const mine = await enter({ ...late, openS: 18, saved: { entry: null, committedTo: null } }); assert.deepEqual(mine.told, [['no', true]]);
  const out = await enter({ ...late, openS: 18, known: 'maybe' }); assert.equal(out.failed, null, out.why); assert.ok(out.posts >= 1, 'an entry that may be out is sent again');
});
test('#8021 a late entry: the nodes stop at start + 37 s, so from 36 s on none is sent and the lock stays free; before that, and in a round without late entry, as before', async () => {
  const planned = { from: [0, 0, 0, 0, 0, 0, 0], startIn: -32, joinTick: 3720, known: 'no' };   // tapped 32 s after the start, the join tick 30 s ahead
  const r = await enter({ ...planned, late: true, openS: 6 });
  assert.equal(r.posts, undefined, 'no node was sent the entry'); assert.equal(r.played, null); assert.equal(r.state, 'no'); assert.equal(r.kept, undefined);
  assert.match(r.why, /^the entry was not sent: the round\u2019s entry closed for it/);
  const ok = await enter({ ...planned, late: true, openS: 2 }); assert.equal(ok.failed, null, ok.why); assert.ok(ok.posts >= 1); assert.equal(ok.state, 'in');
  const other = await enter({ ...planned, openS: 6 }); assert.equal(other.failed, null, other.why); assert.ok(other.posts >= 1, 'no late entry: held to the start deadline only');
  const out = await enter({ ...planned, late: true, openS: 6, known: 'maybe' }); assert.equal(out.failed, null, out.why); assert.ok(out.posts >= 1, 'an entry that may be out is sent again');
});
test('#6902 seats that take the lock at once: the game opens at once, with no words', async () => {
  const r = await enter({ from: [0, 0, 0, 0, 0, 999, 999] }); assert.equal(r.failed, null); assert.ok(r.played < 5, `${r.played}`); assert.deepEqual(r.waits, []);
});
test('#6902 a round that starts late: the lock is handed over for as long as it is waited for, past the 120 s of before', async () => {
  const r = await enter({ startIn: 160, from: [0, 0, 0, 0, 130, 130, 130] }); facts('starts in 160 s', r); assert.equal(r.failed, null, r.why); assert.ok(r.counted); assert.ok(r.played >= 129 && r.played < 140, `${r.played}`);
});
test('#6902 a lock the federation refused is no stake: said as before, and nothing is opened', async () => {
  const r = await enter({ accepted: Promise.reject(new Error('double spend')) }); assert.equal(r.played, null); assert.match(r.why, /did not take this entry's stake lock/); assert.deepEqual(r.took, {}); assert.equal(r.kept, null);
});
test('#6909 too few seats: said on this page some seconds before the game opens, and it stays until then; it costs the start nothing', async () => {
  const few = await enter({ from: [0, 0, 0, 0, 999, 999, 999] }); facts('four seats only', few); assert.ok(few.fewAt !== undefined, few.waits.join(' | ')); assert.ok(few.played - few.fewAt >= 5, `${few.played - few.fewAt} s to read`); assert.ok(few.played <= few.startBy - 23, `${few.played}`);
  assert.match(few.wait, /^Too few nodes have your stake yet\. If that stays so, this round does not count and your stake comes back\./, 'still there as the page changes');
  const late = await enter({ startIn: 90, from: [0, 0, 0, 0, 40, 40, 40] }); assert.equal(late.fewAt, undefined, 'not said while there is time'); assert.equal(late.wait, null);
});
test('#7557 once five seats have the stake he stays in the lobby, then goes with the same entry; a wait that fails takes nobody\'s game away', async () => {
  for (const stay of [async () => { await new Promise((ok) => setTimeout(ok, 20000)); return 'time'; }, async () => { throw new Error('no'); }]) {
    const r = await enter({ from: [0, 0, 0, 0, 0, 0, 0], stay }); assert.equal(r.failed, null, r.why); assert.ok(r.stayed.at >= r.fifth - 1); assert.equal(Math.round(r.stayed.startIn), 90); assert.equal(Math.round(r.stayed.startBy), 105);
    assert.deepEqual([r.stayed.committee, r.stayed.threshold, r.stayed.entry], [7, 5, r.entry]); assert.equal(r.stayed.locking, true, 'kept for a reload with its lock still to hand on (kanban #7627)'); assert.ok(r.played >= r.stayed.at); }
});
test('#7627 the live case: one seat hangs, the others have the stake at once - the game opens before that seat has answered', async () => {
  const r = await enter({ from: [0, 0, 0, 0, 0, 0, 0], hang: [6] }); facts('one seat hangs', r); assert.equal(r.failed, null, r.why); assert.ok(r.played < 28, `${r.played}`); assert.equal(r.took[6], undefined); assert.equal(r.wait || null, null);
  const four = await enter({ from: [0, 0, 0, 0, 999, 999, 0], hang: [6] }); facts('two refuse, one hangs', four); assert.ok(four.played >= four.startBy - 26, 'four seats are not enough: as long as before');
});
