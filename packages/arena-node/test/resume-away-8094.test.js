// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A seat takes the marks its peers carry before it answers a resume (kanban #8094). Seven real seats and the real client.
// CASE=4b, CASE=u or CASE=e runs one case alone; each takes about one to two minutes.
import { test } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import assert from 'node:assert/strict';
import { rig, drive, marksAt, msAt, wait, CORE } from './fixtures/resume-rig-8094.js';
import * as R from '../../arena-protocol/src/result.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeCheckpoint, checkpointId, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { WebSocket } from 'ws';
import { INPUTS_READ_HEADER, inputsReadHeader } from '../../arena-protocol/src/inputs-read.js';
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
  r.step = async (c, to) => { clock.ms = msAt(to); await drive(c, to - c.offered); await wait(1500); };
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

// ---- critic 8094d ----
import http from 'node:http';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
const markOf = (r, tick, prev, hash = hashAt(tick)) => { const s = r.seats[0], b = s.round.db.prepare('SELECT batch_id FROM batches WHERE round_id=? AND entry_id=? ORDER BY seq DESC LIMIT 1').get(r.rid, r.eid);
  const c = { roundId: r.rid, entryId: r.eid, tick, stateHash: Buffer.from(hash, 'hex'), inputChainHash: new Uint8Array(b.batch_id), previousHash: new Uint8Array(prev) };
  return { id: checkpointId(c), bytes: joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), r.session)) }; };
const put = (r, m, seats) => { for (const i of seats) r.seats[i].round.checkpoint(m.bytes); };
const headOf = (r, i = 6) => r.seats[i].round.checkpointHead(r.rid, r.eid);
const SIX = [0, 1, 2, 3, 4, 5];
/** The headers of a read for a resume signed with `key` over this round and entry, as the player's page signs it (#8094: only such a read asks the peers). */
const signedRead = async (r, { rid = r.rid, eid = r.eid, key = r.session, signer = ed25519.getPublicKey(key) } = {}) => ({
  [INPUTS_READ_HEADER]: await inputsReadHeader({ roundId: rid, entryId: eid, signer, sign: (d) => ed25519.sign(d, key) }) });
const read = async (r, i = 6, rid = r.rid) => { const at = Date.now(), t = await fetch(`http://127.0.0.1:${r.seats[i].port}/transcript?round=${toHex(rid)}&entry=${toHex(r.eid)}`, { headers: await signedRead(r, { rid }) }); await t.arrayBuffer(); return { status: t.status, ms: Date.now() - at }; };
/** a peer that sends its headers and then nothing */
const hang = async (r) => { const open = new Set(), s = http.createServer((q, a) => { a.writeHead(200, { 'content-type': 'application/octet-stream' }); a.write(Buffer.alloc(1)); }); s.on('connection', (x) => open.add(x));
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); const v = r.seats[6].verifier; v.peers = [...v.peers.slice(0, 5), `http://127.0.0.1:${s.address().port}`]; return () => { for (const x of open) x.destroy(); s.close(); }; };
const eq = (r) => r.seats.map((s) => `${s.round.db.prepare('SELECT COUNT(*) AS n FROM equivocations').get().n}/${s.round.db.prepare('SELECT COUNT(*) AS n FROM offered_marks').get().n}/${s.round.provenFork(r.rid, r.eid) ? 'FORK' : '-'}`).join(' ');
go('t0 control: the read takes the mark six seats receipted', async (r) => { await r.step(r.client, 420); put(r, markOf(r, 420, headOf(r).id), SIX); const x = await read(r); say('t0', x, ticksAt(r)[6]); assert.equal(ticksAt(r)[6], '300,420'); });
go('t4 a mark with four receipts is not taken', async (r) => { await r.step(r.client, 420); put(r, markOf(r, 420, headOf(r).id), [0, 1, 2, 3]); const x = await read(r); say('t4', x, ticksAt(r)[6]); assert.equal(ticksAt(r)[6], '300'); });
go('ta a read that names another open round does not take the pull away', async (r) => { await r.step(r.client, 420); put(r, markOf(r, 420, headOf(r).id), SIX);
  const other = { ...r.contract, censusRoot: new Uint8Array(32).fill(0xaa) }; const p = await fetch(`http://127.0.0.1:${r.seats[6].port}/round`, { method: 'POST', body: encodeRoundContract(other) }); const why = await p.text();
  const row = r.seats[6].round.db.prepare('SELECT round_id FROM rounds WHERE round_id<>?').get(r.rid); say('ta other round', p.status, why.slice(0, 80), !!row); assert.ok(row, 'precondition: a second round');
  const s = await read(r, 6, new Uint8Array(row.round_id)); const x = await read(r); say('ta stranger', s, 'player', x, ticksAt(r)[6]); assert.equal(ticksAt(r)[6], '300,420'); });
go('tb a mark carried after the last pull is taken by a read within 5 s', async (r) => { await r.step(r.client, 420); await read(r); await wait(300); put(r, markOf(r, 420, headOf(r).id), SIX); const x = await read(r); say('tb', x, ticksAt(r)[6]); assert.equal(ticksAt(r)[6], '300,420'); });
for (const n of [100, 1000]) go(`tc${n} time of a read with ${n} held marks`, async (r) => { await r.step(r.client, 300 + n + 1); let prev = headOf(r).id; const h = hashAt(300);
  for (let k = 1; k <= n; k++) { const m = markOf(r, 300 + k, prev, h); put(r, m, [...SIX, 6]); prev = m.id; if (k % 20 === 0) await wait(0); }
  const last = markOf(r, 301 + n, prev, h); put(r, last, SIX); let worst = 0, t = Date.now(); const beat = setInterval(() => { worst = Math.max(worst, Date.now() - t); t = Date.now(); }, 10);
  const x = await read(r); clearInterval(beat); await wait(5100); const y = await read(r); say(`tc${n}`, 'first', x, 'second', y, 'longest block ms', worst, 'taken', headOf(r).tick === 301 + n); });
go('th a peer that hangs after its headers', async (r) => { await r.step(r.client, 420); put(r, markOf(r, 420, headOf(r).id), SIX); const off = await hang(r); try { const x = await read(r); say('th', x, ticksAt(r)[6]); assert.equal(ticksAt(r)[6], '300,420'); assert.ok(x.ms < 4000, `${x.ms}`); } finally { off(); } });
go('tw the player\'s own marks arrive while the pull runs', async (r) => { await r.step(r.client, 480); const a = markOf(r, 420, headOf(r).id), b = markOf(r, 480, a.id); put(r, a, SIX); const off = await hang(r);
  try { const p = read(r); await wait(1000); assert.equal(ticksAt(r)[6], '300', 'precondition: the pull still waits'); put(r, a, [6]); put(r, b, [6]); const x = await p; say('tw', x, ticksAt(r)[6], eq(r)); assert.equal(ticksAt(r)[6], '300,420,480'); assert.match(eq(r), /^(0\/0\/- ?){7}$/); } finally { off(); } });
go('tx five and two: a real fork stays forfeit', async (r) => { await r.step(r.client, 501); const p = headOf(r).id, a = markOf(r, 500, p), b = markOf(r, 501, p); put(r, a, [0, 1, 2, 3, 4]); put(r, b, [5, 6]); await read(r, 6); await read(r, 5); say('tx', ticksAt(r).join(' '), eq(r));
  const o = await settle(r, 'tx'); assert.equal(o.own.filter((x) => x.startsWith('FORFEIT')).length, 7, outcomes(o)); });
go('te a pull that crosses the close adds nothing after the close', async (r) => { await r.step(r.client, 420); put(r, markOf(r, 420, headOf(r).id), SIX); const off = await hang(r);
  try { const p = read(r); await wait(600); r.clock.ms = msAt(6000) + 2000; r.seats[6].round.close(r.rid); const before = ticksAt(r)[6], st = r.seats[6].round.get(r.rid).state; const x = await p; say('te', x, 'state', st, 'before', before, 'after', ticksAt(r)[6], 'signed', signed(r, 6)); assert.equal(ticksAt(r)[6], before); } finally { off(); } });
go('tf the seat was away: it lacks the batches and the mark', async (r) => { r.fronts[6].dead = '502'; for (const c of r.fronts[6].wss.clients) c.terminate(); await r.step(r.client, 420); await r.client.markNow(hashAt(420), 420); await wait(800); offered(r, 'tf before'); await leave(r); r.fronts[6].dead = null; silent(r);
  const n = await r.reload(r.client, 6); r.next = n; say('tf resumed at', n.nextTick, n.offered); back(r); await r.step(n, 600); await n.coreWord({ state: 1, stateHash: hashAt(600), tick: 600 }); await wait(2500); say('tf end', n.endingLine(), n.finalMarkSeats(), n.refusedWhy || '-'); offered(r, 'tf end');
  const o = await settle(r, 'tf'); assert.ok(o.own.filter((x) => x.startsWith('DELIVERED 600')).length >= 5, outcomes(o)); });

// ---- away (#8094, third finding) ----
const away = async (r, to = 420) => { r.fronts[6].dead = '502'; for (const c of r.fronts[6].wss.clients) c.terminate(); await r.step(r.client, to); await r.client.markNow(hashAt(to), to); await wait(800); };
const ticksHeld = (r, i = 6) => Number(r.seats[i].round.nextTick(r.rid, r.eid));
/** Peers of the seventh seat whose answers are changed on the way: change(path, bytes) -> bytes. */
const bent = async (r, which, change) => { const v = r.seats[6].verifier, off = [], asked = []; r.asked = asked;
  v.peers = await Promise.all(v.peers.map(async (peer, i) => { if (!which.includes(i)) return peer;
    const s = http.createServer(async (q, a) => { try { const { host, connection, ...headers } = q.headers; const x = await fetch(peer + q.url, { headers }); let b = Buffer.from(await x.arrayBuffer());
      const p = new URL(q.url, 'http://x').pathname; if (x.ok) { asked.push(p); b = Buffer.from(change(p, b)); } a.writeHead(x.status, { 'content-type': 'application/octet-stream' }); a.end(b); } catch { a.destroy(); } });
    await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); off.push(s); return `http://127.0.0.1:${s.address().port}`; }));
  return () => { for (const s of off) { s.closeAllConnections(); s.close(); } }; };
const { decodeTranscript, encodeTranscript } = await import('../../arena-protocol/src/transcript.js');
const ALL = [0, 1, 2, 3, 4, 5];
const from300 = (b) => decodeTranscript(new Uint8Array(b)).batches.findIndex((x) => x.firstTick >= 300);
const badCase = async (r, l, which, change) => { await away(r); const before = [ticksHeld(r), ticksAt(r)[6]]; r.fronts[6].dead = null; const off = await bent(r, which, change);
  try { const x = await read(r); say(l, x, 'before', before, 'after', ticksHeld(r), ticksAt(r)[6], 'asked', r.asked.filter((p) => p === '/transcript').length, r.asked.filter((p) => p === '/batch-signatures').length); assert.ok(r.asked.includes('/transcript') && r.asked.includes('/batch-signatures'), 'the bent peers were asked'); return before; } finally { off(); } };
go('wa every peer serves wrong signatures: nothing is taken', async (r) => { const before = await badCase(r, 'wa', ALL, (p, b) => { if (p === '/batch-signatures') for (let i = 0; i < b.length; i += 64) b[i + 5] ^= 1; return b; });
  assert.deepEqual([ticksHeld(r), ticksAt(r)[6]], before); });
go('wb every peer leaves out the first missing batch: nothing is taken', async (r) => { let k = -1; const cut = (p, b) => { if (p === '/transcript') { const t = decodeTranscript(new Uint8Array(b)); k = from300(b); t.batches.splice(k, 1); return encodeTranscript(t); } return b; };
  const before = await badCase(r, 'wb', ALL, cut); assert.ok(k > 0, 'a batch was left out'); assert.deepEqual([ticksHeld(r), ticksAt(r)[6]], before); });
go('wc two peers lie, four are honest: the batches are taken', async (r) => { await badCase(r, 'wc', [0, 1], (p, b) => { if (p === '/batch-signatures') b.fill(7); return b; }); assert.equal(ticksHeld(r), 420); assert.equal(ticksAt(r)[6], '300,420'); });
go('wd the seat was away, every peer lies, the run goes on', async (r) => { await away(r); await leave(r); r.fronts[6].dead = null; silent(r); const off = await bent(r, ALL, (p, b) => { if (p === '/batch-signatures') b.fill(7); return b; });
  try { const n = await r.reload(r.client, 6); r.next = n; say('wd resumed at', n.nextTick, n.offered); assert.equal(n.nextTick, 300, 'as without the catch-up'); } finally { off(); } });
go('wt the time of a catch-up over 600 ticks, one peer dead', async (r) => { await away(r, 900); r.fronts[6].dead = null; const off = await hang(r); let worst = 0, t = Date.now(); const beat = setInterval(() => { worst = Math.max(worst, Date.now() - t); t = Date.now(); }, 5);
  try { const x = await read(r); clearInterval(beat); say('wt', x, 'ticks', ticksHeld(r), ticksAt(r)[6], 'batches', r.seats[6].round.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n, 'longest block ms', worst); assert.equal(ticksHeld(r), 900); assert.equal(ticksAt(r)[6], '300,900'); assert.ok(x.ms < 5500, `${x.ms}`); } finally { clearInterval(beat); off(); } });
go('wu the same with every peer up', async (r) => { await away(r, 900); r.fronts[6].dead = null; const x = await read(r); say('wu', x, 'ticks', ticksHeld(r), ticksAt(r)[6]); assert.equal(ticksHeld(r), 900); assert.ok(x.ms < 2500, `${x.ms}`); });
go('tr as tf, but the page reaches all seven seats at the reload', async (r) => { await away(r); offered(r, 'tr before'); await leave(r); r.fronts[6].dead = null;
  const n = await r.reload(r.client, 6); r.next = n; say('tr resumed at', n.nextTick, n.offered); await wait(1000); offered(r, 'tr resumed'); await r.step(n, 600); await n.coreWord({ state: 1, stateHash: hashAt(600), tick: 600 }); await wait(2500);
  say('tr end', n.endingLine(), n.finalMarkSeats(), n.refusedWhy || '-'); offered(r, 'tr end'); const o = await settle(r, 'tr'); assert.ok(o.own.filter((x) => x.startsWith('DELIVERED 600')).length >= 5, outcomes(o)); });
// many small batches, as a real page sends them
const awaySmall = async (r, to) => { r.fronts[6].dead = '502'; for (const c of r.fronts[6].wss.clients) c.terminate(); for (let k = 306; k <= to; k += 6) { r.clock.ms = msAt(k); await drive(r.client, 6); await wait(60); } await r.step(r.client, to); await r.client.markNow(hashAt(to), to); await wait(800); r.fronts[6].dead = null; };
const batchesAt = (r, i) => r.seats[i].round.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n;
go('wg a gap in the middle: only the batches before it are taken', async (r) => { await awaySmall(r, 420); let gap = -1, left = 0; const n0 = batchesAt(r, 6);
  const off = await bent(r, ALL, (p, b) => { if (p !== '/transcript') return b; const t = decodeTranscript(new Uint8Array(b)), k = from300(b) + 3; left = t.batches.length - k - 1; gap = t.batches[k].firstTick; t.batches.splice(k, 1); return encodeTranscript(t); });
  try { const x = await read(r); say('wg', x, 'gap at', gap, 'batches after it', left, 'held', n0, '->', batchesAt(r, 6), 'ticks', ticksHeld(r), ticksAt(r)[6]); assert.ok(left > 0, 'batches follow the gap'); assert.equal(ticksHeld(r), gap); assert.equal(ticksAt(r)[6], '300'); } finally { off(); } });
go('wm 600 ticks in small batches, one peer dead', async (r) => { await awaySmall(r, 900); const n0 = batchesAt(r, 6), off = await hang(r); let worst = 0, t = Date.now(); const beat = setInterval(() => { worst = Math.max(worst, Date.now() - t); t = Date.now(); }, 5);
  try { const x = await read(r); clearInterval(beat); say('wm', x, 'batches', n0, '->', batchesAt(r, 6), 'ticks', ticksHeld(r), ticksAt(r)[6], 'longest block ms', worst); assert.ok(batchesAt(r, 6) - n0 > 50, 'many batches'); assert.equal(ticksHeld(r), 900); assert.equal(ticksAt(r)[6], '300,900'); } finally { clearInterval(beat); off(); } });
