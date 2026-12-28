// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7561: in an ordinary run a seat may be sent the end mark twice. At a seat's own /play door: the same bytes twice in one moment, on one socket and on two, and again past the 25 s
// a mark is taken in, get the one receipt; one mark is held, nothing is kept against the player and no refusal is remembered.
import { test } from 'node:test'; import assert from 'node:assert/strict'; import { WebSocket } from 'ws';
import { rig, drive, msAt, wait, HASH } from './marks-rig-6074.js';
import { toHex } from '../../arena-protocol/src/hash.js'; import { checkpointId, decodeCheckpoint, splitSigned } from '../../arena-protocol/src/checkpoint.js';
const open = (seat) => new Promise((ok, no) => { const s = new WebSocket(`ws://127.0.0.1:${seat.port}/play`); s.on('open', () => ok(s)); s.on('error', no); });
/** The mark `n` times on each of the sockets, all sent before any answer is read. -> every answer, as text or hex */
const offer = async (socks, bytes, n) => { const got = [], all = new Promise((ok) => { for (const s of socks) s.on('message', (d, bin) => { got.push(bin ? toHex(new Uint8Array(d)) : String(d)); if (got.length === socks.length * n) ok(); }); }); for (let i = 0; i < n; i++) for (const s of socks) s.send(bytes); await all; for (const s of socks) s.removeAllListeners('message'); return got; };
test('#7561 the end mark twice at a real seat: in the same moment, and again after the 25 s: one receipt, one mark, no refusal that sticks; a first offer past the limit is refused and remembered', async () => {
  const clock = { ms: msAt(0) }, r = await rig({ clock }), socks = [];
  try {
    let at = 0; const to = async (t) => { clock.ms = msAt(t); await drive(r.client, t - at); at = t; };
    for (let t = 60; t <= 360; t += 60) { await to(t); assert.ok((await r.client.markNow(HASH, t)).live); }
    // the end mark goes to the home seat alone: at the six others no such frame arrives
    await to(420); for (const f of r.fronts.slice(1)) f.refuse = 'error not now';
    await r.client.finish({ stateHash: HASH, tick: 420, why: 'the core said DELIVERED at tick 420' }); const mark = [...r.client.marks.values()].find((m) => m.tick === 420); assert.ok(mark); r.client.close(); await wait(300);
    const held = (s) => { const { bytes, count } = s.round.checkpoints(r.rid, r.eid), n = mark.bytes.length; return Array.from({ length: count }, (_, i) => decodeCheckpoint(splitSigned(bytes.slice(i * n, (i + 1) * n)).body)); }, lags = (s) => s.round.db.prepare('SELECT COUNT(*) n FROM lag_refused_marks').get().n, against = (s) => s.round.db.prepare('SELECT COUNT(*) n FROM equivocations').get().n;
    const offered = (s) => { try { return s.round.db.prepare('SELECT COUNT(*) n FROM offered_marks').get().n; } catch { return 0; } };
    for (const s of r.seats.slice(1)) { assert.equal(held(s).length, 6, 'it holds the six marks before and not the end mark'); assert.equal(s.round.nextTick(r.rid, r.eid), 420, 'and every tick'); }
    const five = r.seats.slice(1, 6), last = r.seats[6], receipts = [], kept = five.map(offered);
    for (const [i, s] of five.entries()) { const two = [await open(s), await open(s)]; socks.push(...two); const got = await offer(two, mark.bytes, 2); console.log(`  FACTS seat ${i + 1}: ${got.length} answers in one moment, ${new Set(got).size} different, ${got[0].length / 2} bytes`);
      assert.equal(got.length, 4); assert.equal(new Set(got).size, 1, `${got}`); assert.match(got[0], /^[0-9a-f]+$/, 'a receipt'); receipts.push(got[0]); }
    clock.ms = msAt(420 + 1500 + 60);   // past the 25 s
    for (const [i, s] of five.entries()) { const got = await offer(socks.slice(2 * i, 2 * i + 2), mark.bytes, 2); assert.deepEqual([...new Set(got)], [receipts[i]], 'the receipt of before'); }
    for (const [i, s] of five.entries()) { const m = held(s); assert.equal(m.length, 7); assert.equal(m.filter((c) => c.tick === 420).length, 1); assert.equal(toHex(checkpointId(m.at(-1))), toHex(mark.id));
      assert.equal(lags(s), 0, 'no refusal for lag is remembered'); assert.equal(s.round.lagRefused(mark.id, m.at(-1)), false); assert.equal(against(s), 0); assert.equal(offered(s), kept[i], 'and no mark is kept as offered and refused'); assert.equal(s.round.equivocation(r.rid, r.eid).length, 0); }
    // the door is the real one: a seat that is offered it for the first time now refuses it, and remembers that
    const s6 = await open(last); socks.push(s6); const no = await offer([s6], mark.bytes, 1); assert.match(no[0], /behind the round's clock .*not receipted here/); assert.equal(lags(last), 1); console.log(`  FACTS the first offer past the limit: ${no[0].slice(0, 120)}; remembered ${lags(last)}`);
  } finally { for (const s of socks) s.terminate(); await r.close(r.client); }
});
