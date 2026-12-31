// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A seat takes the marks its peers carry before it answers a resume (kanban #8094). Seven real seats and the real client.
// CASE=<the case's first word> (4b, u, e, t0, ta, tb, te, tr, ts) runs one case alone; each takes about one to two minutes.
import { test } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import assert from 'node:assert/strict';
import { rig, drive, marksAt, msAt, wait, CORE, verify } from './fixtures/resume-rig-8094.js';
import { Client } from '../../arena-client/src/client.js';
import { INPUTS_READ_HEADER, inputsReadHeader } from '../../arena-protocol/src/inputs-read.js';
import * as R from '../../arena-protocol/src/result.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeCheckpoint, checkpointId, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { WebSocket } from 'ws';
import http from 'node:http';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { decodeInputBatch } from '../../arena-protocol/src/batch.js';
import { encodeTranscript, decodeTranscript } from '../../arena-protocol/src/transcript.js';
import { canonicalMaxBytes } from '../../arena-protocol/src/audit-answers.js';
import * as V from '../src/verify.js';
const say = (...a) => console.log('  FACTS', ...a);
/** The core's own hash after `n` ticks of input 1.0 (what the game would put into its mark). */
export const hashAt = (n) => { const s = CORE.start(0, { end: 600, ticks: 6000 }); for (let i = 0; i < n; i++) CORE.step(s, [65536, 0, 0, 0, 0]); return CORE.stateHash(s); };
const splitDecode = (b) => { const p = R.splitSignedResult(b); return R.decodePlayerResult(p.body || p.result || p.bytes || p[0]); };
const facts = async (r) => Promise.all(r.seats.map(async (s) => {
  const t = await fetch(`http://127.0.0.1:${s.port}/transcript?round=${toHex(r.rid)}&entry=${toHex(r.eid)}`); await t.arrayBuffer();
  return `${t.headers.get('x-ticks')}/${await marksAt(s, r.rid, r.eid)}m/${s.round.db.prepare('SELECT COUNT(*) AS n FROM equivocations').get().n}eq`;
}));
/** Close the round at one seat and let it sign: what its own signed result says. */
const short = (x) => JSON.stringify(x, (k, v) => typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v).slice(0, 12) : v).slice(0, 420);
const signed = (r, i) => r.seats[i].round.hasResult(r.rid, r.eid, r.seats[i].round.pubkey);
// a seat that has signed is not asked again unless TWICE (its settle run a second time takes the mark from a peer and receipts it)
const closeAt = async (r, i) => { const s = r.seats[i]; if (signed(r, i) && !r.twice) return { why: 'signed before' }; try { s.round.close(r.rid); } catch (e) { say('close', i, e.message); } const o = await s.verifier.settleRound(r.rid); return o.replayed[0]; };
const settle = async (r, label, { ended = true } = {}) => {
  if (ended) r.clock.ms = msAt(6000) + 2000;
  const first = await Promise.all(r.seats.map((s, i) => closeAt(r, i)));
  const last = [...first];
  for (let n = 0; n < 12 && last.some((x, i) => !r.seats[i].round.hasResult(r.rid, r.eid, r.seats[i].round.pubkey)); n++) {
    await wait(1500);
    await Promise.all(r.seats.map(async (s, i) => { if (!s.round.hasResult(r.rid, r.eid, s.round.pubkey)) last[i] = await s.verifier.retryClose(r.rid, r.eid); }));
  }
  const g = await Promise.all(r.seats.map((s) => s.verifier.gather(r.rid, r.eid)));
  say(label, 'first try :', first.map((x) => (x.stored ? 'signed' : (x.waiting ? 'WAIT ' : 'NO ') + String(x.why).slice(0, 60))).join(' | '));
  const no = g.find((x) => !x.ok); if (no) say(label, 'no threshold:', short(no));
  const own = r.seats.map((s) => { const row = s.round.db.prepare('SELECT bytes FROM results WHERE round_id=? AND entry_id=? AND node_pubkey=?').get(r.rid, r.eid, s.round.pubkey);
    if (!row) return 'NONE'; const x = splitDecode(new Uint8Array(row.bytes)); return `${x.outcome} ${x.score} t${toHex(x.transcriptHash).slice(0, 8)}`; });
  say(label, 'canonical through:', r.seats.map((s) => { try { const c = s.round.canonicalTranscript(r.rid, r.eid); return `${c.throughTick}(${s.round.db.prepare('SELECT COUNT(*) AS n FROM receipts WHERE checkpoint_id=(SELECT checkpoint_id FROM checkpoints WHERE entry_id=? ORDER BY tick DESC LIMIT 1)').get(r.eid).n}r)`; } catch (e) { return e.message.slice(0, 80); } }).join(' '));
  say(label, 'OWN RESULT per seat:', own.join(' | '));
  say(label, 'threshold:', g.map((x) => (x.ok ? 'ok' : 'NO') + (x.held ?? '') + (x.why ? ' ' + String(x.why).slice(0, 90) : '')).join(' | '));
  return { first, last, g, own };
};
const start = async () => { const clock = { ms: msAt(0) }, r = await rig({ clock }); r.clock = clock;
  r.step = async (c, to) => { clock.ms = msAt(to); await drive(c, to - c.offered); };
  await r.step(r.client, 300); await r.client.markNow(hashAt(300), 300); await wait(500);
  return r; };
const finish = async (r) => { await r.step(r.client, 600); await r.client.coreWord({ state: 1, stateHash: hashAt(600), tick: 600 }); await wait(1500); say('after 600', (await facts(r)).join(' ')); };
const second = async (r, home = 0, words = [65536, 7, 0, 0, 0], before = null) => { const n = await r.reload(r.client, home); r.next = n; say('resumed at', n.nextTick, n.offered); r.clock.ms = msAt(601); if (before) before(); n.record(words);
  await n.coreWord({ state: 1, stateHash: hashAt(601), tick: 601 }); await wait(2500); say('after 601', n.endingLine(), 'final seats', n.finalMarkSeats(), 'refused', n.refusedWhy || '-', (await facts(r)).join(' ')); return n; };
const run = (name, body) => test(name, { timeout: 110000 }, async () => { const r = await start(); try { await body(r); } finally { await r.close(...[r.client, r.next].filter(Boolean)); } });
const only = process.env.CASE; const go = (n, b) => { if (!only || n.startsWith(only + ' ')) run(n, b); };
const offered = (r, l) => say(l, 'refused marks kept', r.seats.map((s) => s.round.db.prepare('SELECT COUNT(*) AS n FROM offered_marks').get().n).join(' '), '| marks', r.seats.map((s) => s.round.db.prepare('SELECT tick FROM checkpoints WHERE entry_id=? ORDER BY tick').all(r.eid).map((x) => x.tick).join(',')).join(' '));
const silent = (r) => { for (let i = 0; i < 6; i++) { r.fronts[i].dead = '502'; for (const c of r.fronts[i].wss.clients) c.terminate(); } };
const back = (r) => { for (const f of r.fronts) f.dead = null; };
const leave = async (r) => { r.client.ended = true; r.client.leftPage = true; r.client.close(); r.fronts[6].refuse = null; await wait(300); };
const outcomes = (o) => o.own.map((x) => x.split(' ').slice(0, 2).join(' ')).join(' | ');
go('4b finished run reopened at the seat without the final mark', async (r) => { r.fronts[6].refuse = 'refused: test'; await finish(r); await leave(r); silent(r);
  await second(r, 6, undefined, () => back(r)); offered(r, '4b'); const o = await settle(r, '4b');
  assert.ok(o.own.filter((x) => x.startsWith('DELIVERED 600')).length >= 5, outcomes(o)); });
go('u unfinished run reopened at a seat without its newest mark', async (r) => { r.fronts[6].refuse = 'refused: test'; await r.step(r.client, 420); await r.client.markNow(hashAt(420), 420); await wait(800); offered(r, 'u before'); await leave(r); silent(r);
  const n = await r.reload(r.client, 6); r.next = n; say('u resumed at', n.nextTick, n.offered); back(r);
  await r.step(n, 500); try { say('u mark 500', short(await n.markNow(hashAt(500), 500))); } catch (e) { say('u mark 500 threw', e.message); } await wait(1500); offered(r, 'u at 500');
  await r.step(n, 600); await n.coreWord({ state: 1, stateHash: hashAt(600), tick: 600 }); await wait(2500); say('u end', n.endingLine(), 'final seats', n.finalMarkSeats(), 'refused', n.refusedWhy || '-'); offered(r, 'u end');
  const o = await settle(r, 'u'); assert.ok(o.own.filter((x) => x.startsWith('DELIVERED 600')).length >= 5, outcomes(o)); });
// a player who REALLY signs two marks on one parent: 500 is shown to six seats, 501 to the seventh. The catch-up must not hide it.
const ticksAt = (r) => r.seats.map((s) => s.round.db.prepare('SELECT tick FROM checkpoints WHERE entry_id=? ORDER BY tick').all(r.eid).map((x) => x.tick).join(','));
/** One frame to one seat over its own /play socket: what it answers. */
const toSeat = (s, bytes) => new Promise((ok, no) => { const ws = new WebSocket(`ws://127.0.0.1:${s.port}/play`); ws.on('error', no);
  ws.on('open', () => ws.send(bytes)); ws.on('message', (data, isBinary) => { ws.close(); ok(isBinary ? 'binary' : String(data)); }); });
go('e two marks on one parent are still forfeit after a resume', async (r) => {
  const parent = r.seats[6].round.checkpointHead(r.rid, r.eid);
  assert.equal(parent.tick, 300, 'the seventh seat holds the parent');
  r.fronts[6].refuse = 'refused: test';
  await r.step(r.client, 501); await r.client.markNow(hashAt(500), 500); await wait(1000);
  const held = r.seats[6].round.db.prepare('SELECT batch_id FROM batches WHERE round_id=? AND entry_id=? ORDER BY rowid DESC LIMIT 1').get(r.rid, r.eid);
  const c = { roundId: r.rid, entryId: r.eid, tick: 501, stateHash: Buffer.from(hashAt(501), 'hex'), inputChainHash: new Uint8Array(held.batch_id), previousHash: new Uint8Array(parent.id) };
  const said = await toSeat(r.seats[6], joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), r.session)));
  await wait(1000); offered(r, 'e sent');
  assert.deepEqual(ticksAt(r), [...Array(6).fill('300,500'), '300,501'], `the two children are where they were sent (the seventh seat said: ${said.slice(0, 120)})`);
  await leave(r);
  const n = await r.reload(r.client, 6); r.next = n; say('e resumed at', n.nextTick, n.offered); await wait(1000);
  assert.equal(ticksAt(r)[6], '300,501', 'the resume does not take the other child');
  const o = await settle(r, 'e'); assert.equal(o.own.filter((x) => x.startsWith('FORFEIT')).length, 7, outcomes(o)); });

// Who else asks, and when (#8094): the seventh seat lacks the mark at tick 420 that six seats hold, and is read for a resume.
const markOf = (r, tick, prev) => { const b = r.seats[0].round.db.prepare('SELECT batch_id FROM batches WHERE round_id=? AND entry_id=? ORDER BY seq DESC LIMIT 1').get(r.rid, r.eid);
  const c = { roundId: r.rid, entryId: r.eid, tick, stateHash: Buffer.from(hashAt(tick), 'hex'), inputChainHash: new Uint8Array(b.batch_id), previousHash: new Uint8Array(prev) };
  return joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), r.session)); };
const newest = (r) => r.seats.map((s) => toHex(s.round.db.prepare('SELECT batch_id FROM batches WHERE round_id=? AND entry_id=? ORDER BY seq DESC LIMIT 1').get(r.rid, r.eid).batch_id));
/** The inputs to tick 420 are at all seven seats (the mark built below names the newest batch), and only then. */
const inputsEverywhere = async (r) => { for (let n = 0; n < 100 && new Set(newest(r)).size > 1; n++) await wait(100); assert.equal(new Set(newest(r)).size, 1, 'precondition: all seats hold the same inputs'); };
const lacking = async (r) => { await r.step(r.client, 420); await inputsEverywhere(r); const m = markOf(r, 420, r.seats[6].round.checkpointHead(r.rid, r.eid).id); return () => { for (let i = 0; i < 6; i++) r.seats[i].round.checkpoint(m); }; };
/** The headers of a read for a resume signed with `key` over this round and entry, as the player's page signs it (#8094: only such a read asks the peers). */
const signedRead = async (r, { rid = r.rid, eid = r.eid, key = r.session, signer = ed25519.getPublicKey(key) } = {}) => ({
  [INPUTS_READ_HEADER]: await inputsReadHeader({ roundId: rid, entryId: eid, signer, sign: (d) => ed25519.sign(d, key) }) });
const statuses = [];   // every answer the three read helpers saw (i5)
const read = async (r, rid = r.rid) => { const t = await fetch(`http://127.0.0.1:${r.seats[6].port}/transcript?round=${toHex(rid)}&entry=${toHex(r.eid)}`, { headers: await signedRead(r, { rid }) }); await t.arrayBuffer(); statuses.push(t.status); return t.status; };
/** The seventh seat's sixth peer is replaced by one that answers as `answer` does. -> a way to take it down */
const stubPeer = async (r, answer) => { const open = new Set(), s = http.createServer(answer); s.on('connection', (x) => open.add(x));
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); const v = r.seats[6].verifier; v.peers = [...v.peers.slice(0, 5), `http://127.0.0.1:${s.address().port}`];
  return () => { for (const x of open) x.destroy(); s.close(); }; };
/** a peer that sends its headers and then nothing */
const hang = (r) => stubPeer(r, (q, a) => { a.writeHead(200, { 'content-type': 'application/octet-stream' }); a.write(Buffer.alloc(1)); });
go('t0 control: the read takes the mark six seats receipted', async (r) => { const give = await lacking(r); give(); await read(r); assert.equal(ticksAt(r)[6], '300,420'); });
go('ta a read that names another open round does not take the pull away', async (r) => { const give = await lacking(r); give();
  const other = { ...r.contract, censusRoot: new Uint8Array(32).fill(0xaa) }; const p = await fetch(`http://127.0.0.1:${r.seats[6].port}/round`, { method: 'POST', body: encodeRoundContract(other) }); say('ta other round', p.status, (await p.text()).slice(0, 80));
  const row = r.seats[6].round.db.prepare('SELECT round_id FROM rounds WHERE round_id<>?').get(r.rid); assert.ok(row, 'precondition: a second round');
  await read(r, new Uint8Array(row.round_id)); await read(r); assert.equal(ticksAt(r)[6], '300,420'); });
go('tb a mark carried after the last pull is taken by the next read, however soon', async (r) => { const give = await lacking(r); const t0 = Date.now(); await read(r); await wait(300); give(); const at = Date.now() - t0; await read(r); say('tb second read at ms', at, ticksAt(r)[6]); assert.equal(ticksAt(r)[6], '300,420'); });
go('te a pull that crosses the close adds nothing after the close', async (r) => { const give = await lacking(r); give(); const off = await hang(r);
  try { const p = read(r); await wait(600); r.clock.ms = msAt(6000) + 2000; r.seats[6].round.close(r.rid); const before = ticksAt(r)[6]; await p; say('te state', r.seats[6].round.get(r.rid).state, 'before', before, 'after', ticksAt(r)[6], 'signed', signed(r, 6)); assert.equal(ticksAt(r)[6], before); } finally { off(); } });
/** An empty answer: a peer that holds nothing. */
const nothing = (a) => { a.writeHead(200, { 'content-type': 'application/octet-stream' }); a.end(); };
go('tr reads at once make two pulls, reads one after the other one each, never two at once', async (r) => { let pulls = 0, running = 0, most = 0;
  const off = await stubPeer(r, (q, a) => { if (!q.url.startsWith('/checkpoints?')) return nothing(a); pulls++; most = Math.max(most, ++running); setTimeout(() => { running--; nothing(a); }, 200); });
  try { const give = await lacking(r); give();
    const held = await Promise.all(Array.from({ length: 10 }, () => read(r).then(() => ticksAt(r)[6]))); say('tr at once: pulls', pulls);
    assert.deepEqual(held, Array(10).fill('300,420'), 'every answer holds the mark'); assert.equal(pulls, 2, 'ten reads at once');
    for (let i = 0; i < 3; i++) await read(r); say('tr one after the other: pulls', pulls, 'most at once', most); assert.equal(pulls, 5, 'three reads more'); assert.equal(most, 1, 'never two pulls at once'); } finally { off(); } });
go('ts a read that arrives while a pull runs gets a mark that came after that pull asked the peers', async (r) => { let asked = 0, open; const gate = new Promise((ok) => { open = ok; });
  const give = await lacking(r), off = await stubPeer(r, (q, a) => { if (q.url.startsWith('/checkpoints?')) asked++; gate.then(() => nothing(a)); });
  try { const first = read(r).then(() => ticksAt(r)[6]); for (let n = 0; n < 100 && !asked; n++) await wait(10); assert.equal(asked, 1, 'precondition: the first pull asked the peers');
    await wait(300); give(); const second = read(r).then(() => ticksAt(r)[6]); await wait(200); open();
    assert.equal(await first, '300', 'precondition: the first pull asked before the mark came'); assert.equal(await second, '300,420'); } finally { open(); off(); } });

// Who starts work at the peers, how many at once, and nothing after the close (#8094, review of the door).
const readWith = async (r, headers = {}, eid = r.eid) => { const t = await fetch(`http://127.0.0.1:${r.seats[6].port}/transcript?round=${toHex(r.rid)}&entry=${toHex(eid)}`, { headers }); await t.arrayBuffer(); statuses.push(t.status); return { status: t.status, ticks: t.headers.get('x-ticks') }; };
/** Every peer of the seventh seat behind a counter: `asks` holds what was asked. Each request waits for `hold()`, then goes on to the real peer. */
const watched = async (r, hold = () => null) => { const v = r.seats[6].verifier, asks = [], open = new Map(), servers = [], count = { most: 0 };
  v.peers = await Promise.all(v.peers.map(async (peer) => { const s = http.createServer(async (q, a) => { const u = new URL(q.url, 'http://x'), e = u.searchParams.get('entry');
      const pull = ['/checkpoints', '/receipts', '/transcript', '/batch-signatures'].includes(u.pathname) && !!e;   // what a pull asks; the seat's other duties are not counted
      if (pull) { asks.push({ path: u.pathname, entry: e }); open.set(e, (open.get(e) || 0) + 1); } count.most = Math.max(count.most, [...open.values()].filter(Boolean).length);
      try { if (pull) await hold(e); const { host, connection, ...headers } = q.headers; const x = await fetch(peer + q.url, { headers }), b = Buffer.from(await x.arrayBuffer()), h = {};
        x.headers.forEach((val, k) => { if (!['content-length', 'transfer-encoding', 'connection'].includes(k)) h[k] = val; }); if (pull) open.set(e, open.get(e) - 1); a.writeHead(x.status, h); a.end(b); } catch { a.destroy(); } });
    await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); servers.push(s); return `http://127.0.0.1:${s.address().port}`; }));
  return { asks, count, entries: () => new Set(asks.map((x) => x.entry)), off: () => { for (const s of servers) { s.closeAllConnections(); s.close(); } } }; };
const gated = () => { let open; const p = new Promise((ok) => { open = ok; }); return { hold: () => p, open }; };
/** Until `what` asks the peers no more for half a second. */
const still = async (what) => { let n = -1; while (n !== what.asks.length) { n = what.asks.length; await wait(500); } return n; };
const closeSeventh = (r) => { r.clock.ms = msAt(6000) + 2000; r.seats[6].round.close(r.rid); assert.notEqual(Number(r.seats[6].round.get(r.rid).state), 0, 'precondition: closed'); };
/** One more player of the round, known to the seventh seat: its own session key and entry. */
const another = async (r, k) => { const key = ed25519.utils.randomSecretKey(), entry = { ...r.entry, playerPubkey: new Uint8Array(32).fill(100 + k), sessionPubkey: ed25519.getPublicKey(key), stakeCommitment: new Uint8Array(32).fill(120 + k) };
  const c = new Client({ base: `http://127.0.0.1:${r.seats[6].port}`, core: CORE, sign: (id) => ed25519.sign(id, key), verify }); await c.openRound(r.contract); const eid = await c.join(entry); c.close(); return { eid, key }; };

go('g1 a read nobody signed starts nothing at the peers', async (r) => { const give = await lacking(r); give(); const w = await watched(r);
  try { const x = await readWith(r); await still(w); assert.deepEqual([w.asks.length, x.status, ticksAt(r)[6]], [0, 200, '300']); assert.ok(Number(x.ticks) >= 420, `the held run is answered (${x.ticks})`); } finally { w.off(); } });
go('g2 a read signed with another key starts nothing at the peers', async (r) => { const give = await lacking(r); give(); const w = await watched(r), key = ed25519.utils.randomSecretKey();
  try { const x = await readWith(r, await signedRead(r, { key })); const y = await readWith(r, await signedRead(r, { key, signer: ed25519.getPublicKey(r.session) })); await still(w);
    assert.deepEqual([w.asks.length, x.status, y.status, ticksAt(r)[6]], [0, 200, 200, '300']); } finally { w.off(); } });
go('g3 control: a read the player signed makes one pull and holds the mark', async (r) => { const give = await lacking(r); give(); const w = await watched(r);
  try { await readWith(r, await signedRead(r)); await still(w); assert.equal(w.asks.filter((x) => x.path === '/checkpoints').length, 6, 'one pull: each peer asked once'); assert.equal(ticksAt(r)[6], '300,420'); } finally { w.off(); } });
go('g4 six entries at once: four pulls run, the other two reads are answered at once with the held run, status 200, no peer asked for them', async (r) => { const mine = [{ eid: r.eid, key: r.session }]; for (let k = 1; k < 6; k++) mine.push(await another(r, k));
  const gate = gated(), w = await watched(r, gate.hold), done = [];
  try { const all = mine.map(async (m) => { const x = await readWith(r, await signedRead(r, m), m.eid); done.push({ id: toHex(m.eid), status: x.status }); return x; });
    await until(() => done.length === 2, 3000); await still(w);
    say('g4 entries asked at the peers', w.entries().size, 'reads answered while the peers held back', done.length);
    assert.deepEqual([w.entries().size, w.count.most, done.length], [4, 4, 2]); assert.deepEqual(done.map((x) => x.status), [200, 200]);
    assert.deepEqual(done.filter((x) => w.entries().has(x.id)), [], 'no peer asked for them');
    gate.open(); assert.deepEqual((await Promise.all(all)).map((x) => x.status), Array(6).fill(200)); } finally { gate.open(); w.off(); } });
go('g5 a follower whose round closed before its turn asks no peer', async (r) => { const give = await lacking(r); give(); const gate = gated(), w = await watched(r, gate.hold);
  try { const h = await signedRead(r), first = readWith(r, h); await still(w); const n = w.asks.length; assert.ok(n > 0, 'precondition: the first pull asked');
    const second = readWith(r, h); await wait(300); assert.equal(w.asks.length, n, 'precondition: the second read waits for a follower'); closeSeventh(r); gate.open(); await first; await second; await still(w);
    assert.equal(w.asks.length, n, 'reads at the peers after the close'); } finally { gate.open(); w.off(); } });
go('g6 the round closes between two batches of one pull: the second is not taken', async (r) => { r.fronts[6].dead = '502'; for (const c of r.fronts[6].wss.clients) c.terminate();
  for (const to of [340, 380, 420]) await r.step(r.client, to); await wait(800); await leave(r); r.fronts[6].dead = null;
  const s = r.seats[6].round, stored = (i) => r.seats[i].round.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n, before = stored(6); assert.ok(stored(0) - before >= 2, `precondition: two batches or more are missing (${before}/${stored(0)})`);
  const real = s.signedBatch; let calls = 0; s.signedBatch = function (bytes) { const n = ++calls, x = real.call(this, bytes); if (n === 1) closeSeventh(r); return x; };
  try { await readWith(r, await signedRead(r)); say('g6 stored', before, '->', stored(6), 'batches offered to the door', calls); assert.equal(stored(6), before + 1, 'stored'); assert.equal(calls, 1, 'offered to the door after the close'); } finally { s.signedBatch = real; } });

// Best effort (#8094): where the seat has no room or the pull is slow, a read is answered with the held run, never refused.
const urlOf = (r, eid = r.eid, more = '') => `http://127.0.0.1:${r.seats[6].port}/transcript?round=${toHex(r.rid)}&entry=${toHex(eid)}${more}`;
const readText = async (r, headers = {}, more = '') => { const t = await fetch(urlOf(r, r.eid, more), { headers }); statuses.push(t.status); return [t.status, t.status === 200 ? '' : await t.text()]; };
const until = async (what, ms = 1000) => { for (let n = 0; n < ms / 20 && !what(); n++) await wait(20); return !!what(); };
/** n more players, each with the headers of his signed read. */
const crowd = async (r, n) => { const mine = []; for (let k = 1; k <= n; k++) { const m = await another(r, k); mine.push({ ...m, h: await signedRead(r, m) }); } return mine; };
/** A peer that takes every question of a pull and never answers it. -> a way to take it down */
const hangPeer = (r) => stubPeer(r, (q, a) => { if (!/^\/(checkpoints|receipts|transcript|batch-signatures)\?/.test(q.url)) nothing(a); });

go('i1 a signed read whose pull is slower than the wait is answered 200 with the held run after the wait, and the pull runs on: a second read finds the mark', async (r) => { const give = await lacking(r); give(); const gate = gated(), w = await watched(r, gate.hold), v = r.seats[6].verifier;
  try { v.catchUpWaitMs = 300; const x = await readWith(r, await signedRead(r)); assert.ok(w.asks.length > 0, 'precondition: the pull asks'); assert.deepEqual([x.status, ticksAt(r)[6]], [200, '300'], 'after the wait, with the held run');
    gate.open(); assert.ok(await until(() => ticksAt(r)[6] === '300,420', 5000), 'the pull runs on'); delete v.catchUpWaitMs;
    const y = await readWith(r, await signedRead(r)); assert.deepEqual([y.status, ticksAt(r)[6]], [200, '300,420']); } finally { gate.open(); w.off(); } });
go('i2 an unsigned read while a pull of that entry runs is answered 200 at once', async (r) => { const give = await lacking(r); give(); const gate = gated(), w = await watched(r, gate.hold), v = r.seats[6].verifier;
  try { let done = false; const first = readWith(r, await signedRead(r)).then((x) => { done = true; return x; }); assert.ok(await until(() => w.asks.length > 0), 'precondition: the pull asks');
    assert.deepEqual(await readText(r), [200, ''], 'under way'); assert.deepEqual(await readText(r, {}, '&held=1'), [200, ''], 'a seat that catches up itself'); assert.equal(done, false, 'answered before the pull\'s read'); gate.open(); await first;
    const second = readWith(r, await signedRead(r)), run = () => v.caughtUp.get(toHex(r.rid) + toHex(r.eid));
    assert.ok(await until(() => !!run().next && !run().pull), 'precondition: promised, not started'); assert.deepEqual(await readText(r), [200, ''], 'promised'); await second; await still(w); } finally { gate.open(); w.off(); } });
go('i3 a pull that throws gives its place back: four pulls that fail, then a fifth starts', async (r) => { const give = await lacking(r), mine = await crowd(r, 4); give(); const w = await watched(r), s = r.seats[6].round, real = s.checkpoints;
  const bad = new Set(mine.map((m) => toHex(m.eid))); s.checkpoints = function (rid, eid) { if (bad.delete(toHex(eid))) throw new Error('i3: the pull fails'); return real.call(this, rid, eid); };   // once each: the pull's own look, before any peer is asked
  try { for (const m of mine) assert.equal((await readWith(r, m.h, m.eid)).status, 200); assert.deepEqual([bad.size, w.asks.length], [0, 0], 'precondition: four pulls threw');
    const x = await readWith(r, await signedRead(r)); assert.deepEqual([x.status, w.entries().has(toHex(r.eid)), ticksAt(r)[6]], [200, true, '300,420']); } finally { s.checkpoints = real; w.off(); } });
go('i4 with four pulls under way (their peers silent) a fifth entry\'s signed read is answered at once and holds what the seat held', async (r) => { const give = await lacking(r), mine = await crowd(r, 4); give(); const w = await watched(r), off = await hangPeer(r); let done = 0, reads = [];
  try { reads = mine.map((m) => readWith(r, m.h, m.eid).then(() => done++)); assert.ok(await until(() => mine.every((m) => w.entries().has(toHex(m.eid))), 3000), 'precondition: four pulls under way');
    const x = await readWith(r, await signedRead(r));
    assert.deepEqual([x.status, w.entries().has(toHex(r.eid)), ticksAt(r)[6], done], [200, false, '300', 0], 'status, peer asked, held, reads of the four answered'); } finally { off(); await Promise.all(reads); w.off(); } });
// stays last: it looks at what the cases above were answered
if (!only) test('i5 no answer of GET /transcript is 503 in any case of this file', () => { say('i5 answers', statuses.length); assert.ok(statuses.length, 'precondition: reads were made'); assert.deepEqual(statuses.filter((x) => x === 503), []); });

// A chain longer than a run can be is not read (#8094).
/** A made-up chain of `n` one-tick batches for `eid`: a real batch's shape, following nothing. */
const forged = (r, eid, n) => { const b = decodeInputBatch(new Uint8Array(r.seats[6].round.db.prepare('SELECT bytes FROM batches WHERE entry_id=? ORDER BY seq LIMIT 1').get(r.eid).bytes));
  const one = { ...b, entryId: eid, ticks: [b.ticks[0]], loads: [], liquidations: [], samples: [], tapes: [], attests: [], previousHash: new Uint8Array(32).fill(9) };
  return Buffer.from(encodeTranscript({ roundId: r.rid, entryId: eid, batches: Array.from({ length: n }, (_, i) => ({ ...one, firstTick: i })), marks: [] })); };
go('j1 a chain no run can be is told by its length and its count, before it is decoded', async (r) => { const bt = r.contract.blockTicks;
  const t = await fetch(urlOf(r, r.eid, '&held=1'), { headers: await signedRead(r) }), held = new Uint8Array(await t.arrayBuffer());
  assert.ok(decodeTranscript(held).batches.length > 0, 'precondition: the seat holds batches');
  assert.equal((held[67] << 8) | held[68], decodeTranscript(held).batches.length, 'precondition: the count is at bytes 67 and 68');
  const counted = (len, n) => { const b = new Uint8Array(len); b[67] = n >> 8; b[68] = n & 255; return b; };
  assert.deepEqual([V.chainCanBeARun(held, bt), V.chainCanBeARun(forged(r, r.eid, bt + 64), bt), V.chainCanBeARun(forged(r, r.eid, bt + 65), bt)], [true, true, false], 'held, the longest, one more');
  assert.deepEqual([V.chainCanBeARun(counted(69, 65000), bt), V.chainCanBeARun(counted(canonicalMaxBytes(bt) + 1, 0), bt), V.chainCanBeARun(counted(68, 0), bt)], [false, false, false], 'count, too many bytes, too few'); });
go('j2 a peer that answers a catch-up with 65,000 made-up batches is not read: the read is answered 200, nothing of it is stored, the pull gives its place back', async (r) => { const m = await another(r, 1), v = r.seats[6].verifier;
  const body = forged(r, m.eid, 65000); assert.ok(body.length <= canonicalMaxBytes(r.contract.blockTicks), 'precondition: it is the count that is too high, not the bytes'); let asked = 0;
  const off = await stubPeer(r, (q, a) => { if (!q.url.startsWith('/transcript?') || !q.url.includes(toHex(m.eid))) return nothing(a); asked++; a.writeHead(200); a.end(body); });
  try { const x = await readWith(r, await signedRead(r, m), m.eid); assert.ok(await until(() => asked > 0 && v.catchUpRunning === 0, 10000), 'precondition: the pull asked the peer and ended');
    const rows = r.seats[6].round.db.prepare('SELECT COUNT(*) AS n FROM batches WHERE entry_id=?').get(m.eid).n;
    assert.equal(x.status, 200); assert.ok(v.catchUpTooLong >= 1, `the chain is not read (catchUpTooLong ${v.catchUpTooLong})`); assert.deepEqual([rows, v.catchUpRunning], [0, 0]); } finally { off(); } });

// A peer's chain is read batch by batch, and its signatures have a cap (#8094).
const heldBytes = async (r) => new Uint8Array(await (await fetch(urlOf(r, r.eid, '&held=1'), { headers: await signedRead(r) })).arrayBuffer());
/** Where the batch with index `n` starts in a transcript: at its u16 length. */
const batchAt = (b, n) => { let at = 69; for (let i = 0; i < n; i++) at += 2 + ((b[at] << 8) | b[at + 1]); return at; };
go('k1 a chain is read batch by batch: the batches of a transcript the rig\'s seat holds come out equal to decodeTranscript\'s, a chain cut in the middle of a batch gives the whole ones before the cut, a chain whose third batch does not decode gives two', async (r) => {
  const held = await heldBytes(r), real = decodeTranscript(held).batches; assert.ok(real.length > 0, 'precondition: the seat holds batches');
  assert.deepEqual([...V.chainBatches(held)], real, 'held');
  const made = forged(r, r.eid, 5), all = decodeTranscript(made).batches;
  assert.deepEqual([...V.chainBatches(made)], all, 'five');
  assert.deepEqual([...V.chainBatches(made.subarray(0, batchAt(made, 2) + 12))], all.slice(0, 2), 'cut in the third batch');
  assert.deepEqual([...V.chainBatches(made.subarray(0, batchAt(made, 2) + 1))], all.slice(0, 2), 'cut in the third length');
  const broken = Buffer.from(made); broken[batchAt(made, 2) + 2] = 0xff;
  assert.deepEqual([...V.chainBatches(broken)], all.slice(0, 2), 'the third does not decode'); });
// Three peers, a chain of their own each: the count of turns then stands far above the line on a fast machine too.
go('k2 a peer that answers a catch-up with a few huge batches does not hold the loop in one piece: the read is answered 200, nothing of it is stored, and none of its batches is decoded (they do not follow the seat\'s head)', async (r) => {
  const m = await another(r, 1), v = r.seats[6].verifier, s = r.seats[6].round;
  const b = decodeInputBatch(new Uint8Array(s.db.prepare('SELECT bytes FROM batches WHERE entry_id=? ORDER BY seq LIMIT 1').get(r.eid).bytes));
  const fat = (k) => { const one = { ...b, entryId: m.eid, ticks: [b.ticks[0]], loads: Array.from({ length: 3250 }, (_, i) => [i, 1, 1, 1]), liquidations: [], samples: [], tapes: [], attests: [], previousHash: new Uint8Array(32).fill(k) };
    return Buffer.from(encodeTranscript({ roundId: r.rid, entryId: m.eid, batches: Array.from({ length: 127 }, () => one), marks: [] })); };
  const bodies = { a: fat(9), b: fat(10), c: fat(11) };
  for (const x of Object.values(bodies)) assert.equal(V.chainCanBeARun(x, r.contract.blockTicks), true, 'precondition: the chain check takes it');
  let answered = false, turns = 0, on = true, from = null, to = null, running = v.catchUpRunning || 0;
  const turn = () => { turns++; if (on) setImmediate(turn); };
  const off = await stubPeer(r, (q, a) => { const k = /^\/([abc])\/transcript\?/.exec(q.url); if (!k || !q.url.includes(toHex(m.eid))) return nothing(a); answered = true; a.writeHead(200); a.end(bodies[k[1]]); });
  v.peers = [...v.peers.slice(0, 3), ...Object.keys(bodies).map((k) => `${v.peers[5]}/${k}`)];
  // the head is read once a chain, after its body is here and before it is walked; the pull ends where its place is given back
  const real = s.head; s.head = function (rid, eid) { if (answered && from === null && toHex(eid) === toHex(m.eid)) from = turns; return real.call(this, rid, eid); };
  Object.defineProperty(v, 'catchUpRunning', { configurable: true, get: () => running, set: (x) => { running = x; if (x === 0 && from !== null && to === null) to = turns; } });
  try { const h = await signedRead(r, m); setImmediate(turn); const x = await readWith(r, h, m.eid); assert.ok(await until(() => to !== null, 10000), 'precondition: the pull read the chain and ended');
    const rows = s.db.prepare('SELECT COUNT(*) AS n FROM batches WHERE entry_id=?').get(m.eid).n;
    say('k2 bytes a chain', bodies.a.length, 'turns of the loop while the chains were read', to - from);
    assert.deepEqual([x.status, rows], [200, 0]);
    // since the held batches are skipped without decoding (l1, l2) such a chain costs the loop no turns: what is asserted is that nothing of it is decoded
    const head = real.call(s, r.rid, m.eid);
    for (const [k, body] of Object.entries(bodies)) assert.equal([...V.chainBatches(body, head)].filter(Boolean).length, 0, `chain ${k}: a batch came out decoded`);
  } finally { on = false; s.head = real; Object.defineProperty(v, 'catchUpRunning', { configurable: true, writable: true, value: running }); off(); } });
go('k3 a peer whose /batch-signatures answer is longer than a run\'s can be shows nothing: the honest peers\' chain is still taken', async (r) => {
  r.fronts[6].dead = '502'; for (const c of r.fronts[6].wss.clients) c.terminate();
  for (const to of [340, 380, 420]) await r.step(r.client, to); await wait(800); await leave(r); r.fronts[6].dead = null;
  const v = r.seats[6].verifier, stored = (i) => r.seats[i].round.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n, before = stored(6);
  assert.ok(stored(0) > before, `precondition: batches are missing (${before}/${stored(0)})`);
  const cap = (r.contract.blockTicks + 64) * 64, honest = v.peers.slice(0, 5); let length = cap + 1, asked = 0;
  // a peer that serves what an honest one does, its signatures followed by zeros up to `length`
  const off = await stubPeer(r, async (q, a) => { if (!/^\/(transcript|batch-signatures)\?/.test(q.url)) return nothing(a);
    const { host, connection, ...headers } = q.headers, x = await fetch(honest[0] + q.url, { headers }); let b = Buffer.from(await x.arrayBuffer());
    if (q.url.startsWith('/batch-signatures?')) { asked++; b = Buffer.concat([b, Buffer.alloc(length - b.length)]); } a.writeHead(x.status); a.end(b); });
  const liar = v.peers[5], pulled = async (n) => { await readWith(r, await signedRead(r)); assert.ok(await until(() => asked >= n && v.catchUpRunning === 0, 10000), 'precondition: the pull asked and ended'); };
  try { v.peers = [liar]; await pulled(1); assert.equal(stored(6), before, 'one byte longer than a run\'s: nothing of that peer is taken');
    v.peers = [...honest, liar]; await pulled(2); assert.equal(stored(6), stored(0), 'the honest peers\' chain is taken');
  } finally { off(); } });
go('k4 control: signatures of exactly the longest run\'s length are read', async (r) => {
  r.fronts[6].dead = '502'; for (const c of r.fronts[6].wss.clients) c.terminate();
  for (const to of [340, 380, 420]) await r.step(r.client, to); await wait(800); await leave(r); r.fronts[6].dead = null;
  const v = r.seats[6].verifier, stored = (i) => r.seats[i].round.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n, before = stored(6);
  assert.ok(stored(0) > before, `precondition: batches are missing (${before}/${stored(0)})`);
  const cap = (r.contract.blockTicks + 64) * 64, honest = v.peers[0]; let asked = 0;
  const off = await stubPeer(r, async (q, a) => { if (!/^\/(transcript|batch-signatures)\?/.test(q.url)) return nothing(a);
    const { host, connection, ...headers } = q.headers, x = await fetch(honest + q.url, { headers }); let b = Buffer.from(await x.arrayBuffer());
    if (q.url.startsWith('/batch-signatures?')) { asked++; b = Buffer.concat([b, Buffer.alloc(cap - b.length)]); } a.writeHead(x.status); a.end(b); });
  try { v.peers = [v.peers[5]]; await readWith(r, await signedRead(r)); assert.ok(await until(() => asked > 0 && v.catchUpRunning === 0, 10000), 'precondition: the pull asked and ended');
    assert.equal(stored(6), stored(0), 'taken'); } finally { off(); } });

// Held batches are skipped to the seat's head without being decoded (#8094).
go('l1 a chain is skipped to the seat\'s head without decoding: chainBatches(bytes, head) gives the batches from the one that follows the head on, equal to decodeTranscript\'s; a head that is in no batch gives none; a batch before the head that would not decode does not end the chain', async (r) => {
  const src = decodeTranscript(forged(r, r.eid, 5)).batches, prev = (k) => new Uint8Array(32).fill(20 + k);
  const chainOf = (n) => Buffer.from(encodeTranscript({ roundId: r.rid, entryId: r.eid, batches: Array.from({ length: n }, (_, i) => ({ ...src[0], firstTick: i, previousHash: prev(i % 200) })), marks: [] }));
  const made = chainOf(5), all = decodeTranscript(made).batches, skipped = { n: 0 };
  assert.deepEqual([...V.chainBatches(made, prev(2), skipped)], all.slice(2), 'from the head on'); assert.equal(skipped.n, 2, 'the skipped ones are counted');
  assert.deepEqual([...V.chainBatches(made, prev(0))], all, 'the first follows the head');
  assert.deepEqual([...V.chainBatches(made, prev(100))], [], 'a head in no batch');
  const broken = Buffer.from(made); broken[batchAt(made, 0) + 2] = 0xff;
  assert.deepEqual([...V.chainBatches(broken, prev(2))], all.slice(2), 'the first does not decode, it is before the head');
  assert.deepEqual([...V.chainBatches(made.subarray(0, batchAt(made, 2) + 12), prev(3))], [], 'cut while skipping');
  const short = Buffer.concat([made.subarray(0, batchAt(made, 1)), Buffer.from([0, 98]), made.subarray(batchAt(made, 1) + 2, batchAt(made, 1) + 100), made.subarray(batchAt(made, 2))]);
  assert.deepEqual([...V.chainBatches(short, prev(2))], [], 'a batch too short to name a head ends the chain');
  const long = chainOf(2100), none = { n: 0 };
  assert.deepEqual([...V.chainBatches(long, new Uint8Array(32).fill(1), none)], [null, null], 'a turn every 1024 skipped'); assert.equal(none.n, 2100); });

go('l2 two hostile seats with huge chains that do not hold the seat\'s head, three honest seats that each hold a different length, the loop busy: the seat still takes the honest batches', async (r) => {
  r.fronts[6].dead = '502'; for (const c of r.fronts[6].wss.clients) c.terminate();
  for (const to of [340, 380, 420, 460, 500]) await r.step(r.client, to); await wait(800); await leave(r); r.fronts[6].dead = null;
  const v = r.seats[6].verifier, s = r.seats[6].round, stored = (i) => r.seats[i].round.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n, before = stored(6), most = stored(0);
  assert.ok(most - before >= 3, `precondition: three batches or more are missing (${before}/${most})`);
  const honest = v.peers[0], src = decodeTranscript(forged(r, r.eid, 1)).batches[0];
  // the largest chain the check takes, of batches that are slow to decode
  const fat = (k) => { const one = { ...src, liquidations: Array.from({ length: 8000 }, (_, i) => [i, 1]), previousHash: new Uint8Array(32).fill(k) };
    const n = Math.floor((canonicalMaxBytes(r.contract.blockTicks) - 200) / (encodeTranscript({ roundId: r.rid, entryId: r.eid, batches: [one], marks: [] }).length - 69));
    return Buffer.from(encodeTranscript({ roundId: r.rid, entryId: r.eid, batches: Array.from({ length: n }, () => one), marks: [] })); };
  const hostile = { x: fat(9), y: fat(10) }, short = { a: 0, b: 1, c: 2 };
  for (const t of Object.values(hostile)) assert.equal(V.chainCanBeARun(t, r.contract.blockTicks), true, 'precondition: the chain check takes it');
  const off = await stubPeer(r, async (q, a) => { const m = /^\/([abcxy])\/(transcript|batch-signatures)\?/.exec(q.url); if (!m) return nothing(a); const [, k, what] = m;
    if (hostile[k]) { if (what !== 'transcript') return nothing(a); a.writeHead(200); return a.end(hostile[k]); }
    const { host, connection, ...headers } = q.headers, x = await fetch(honest + q.url.slice(2), { headers }); let body = Buffer.from(await x.arrayBuffer());
    if (what === 'transcript') { const n = ((body[67] << 8) | body[68]) - short[k]; body = Buffer.from(body.subarray(0, batchAt(body, n))); body[67] = n >> 8; body[68] = n & 255; }
    a.writeHead(x.status); a.end(body); });
  v.peers = [...v.peers.slice(0, 5), ...['a', 'b', 'c', 'x', 'y'].map((k) => `${v.peers[5]}/${k}`)].slice(5);
  // the timer works 100 ms in every turn, from where the first chain is walked (the bodies are read by then: a peer that is slow shows nothing);
  // with 20 ms two chains of the rig's size leave enough of the two seconds, on the code that decodes them too
  let on = true, busy = false; const turn = () => { const e = Date.now() + 100; while (Date.now() < e); if (on) setImmediate(turn); };
  const real = s.head; s.head = function (rid, eid) { if (!busy) { busy = true; setImmediate(turn); } return real.call(this, rid, eid); };
  try { const h = await signedRead(r), at = Date.now(); await readWith(r, h); assert.ok(await until(() => busy && v.catchUpRunning === 0, 30000), 'precondition: the pull read the chains and ended');
    say('l2 hostile chain bytes', hostile.x.length, 'stored', before, '->', stored(6), 'of', most, 'ms', Date.now() - at);
    assert.equal(stored(6), most, 'the honest batches beyond the head are stored after one read');
  } finally { on = false; s.head = real; off(); } });

go('m1 a chain whose first (held) batch does not decode is still walked to the head by the seat', async (r) => {
  r.fronts[6].dead = '502'; for (const c of r.fronts[6].wss.clients) c.terminate();
  for (const to of [340, 380, 420, 460, 500]) await r.step(r.client, to); await wait(800); await leave(r); r.fronts[6].dead = null;
  const v = r.seats[6].verifier, stored = (i) => r.seats[i].round.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n, before = stored(6), most = stored(0), honest = v.peers[0]; let asked = 0;
  assert.ok(before >= 1 && most > before, `precondition ${before}/${most}`);
  const off = await stubPeer(r, async (q, a) => { const { host, connection, ...headers } = q.headers, x = await fetch(honest + q.url, { headers }); const b = Buffer.from(await x.arrayBuffer());
    if (q.url.startsWith('/transcript?')) { asked++; b[batchAt(b, 0) + 2] = 0xff; } a.writeHead(x.status); a.end(b); });
  try { v.peers = [v.peers[5]]; await readWith(r, await signedRead(r)); assert.ok(await until(() => asked > 0 && v.catchUpRunning === 0, 10000), 'precondition: the pull ended'); say('m1 stored', before, '->', stored(6), 'of', most);
    assert.equal(stored(6), most); } finally { off(); } });
