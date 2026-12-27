// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PRICE COMMITTEE ON ONE MADE-UP CLOCK (kanban #6655, #6917): seven real price feeds, each beating every 5 s and certifying every second as
// server.js drives it, over requests that take time. Every request is counted.
import { schnorr } from '@noble/curves/secp256k1.js';
import { readFileSync } from 'node:fs';
import { HELD_FIXES_VERSION } from '../../arena-protocol/src/constants.js';
import { PRICE_TAPE_LENGTH } from '../../arena-protocol/src/price-sample.js';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { PriceFeed, readingMoment, priceRefusalAsJson } from '../src/price-feed.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
export const START = 1791700000000;
const ASK_TIMEOUT = 2000;
const keyOf = (n) => { const secret = new Uint8Array(32).fill(n + 50); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const byKey = (a, b) => (toHex(a.pubkey) < toHex(b.pubkey) ? -1 : 1);

/**
 * `playerIn(seat, ms)`: whether that seat holds an entry or a handout of the round then (kanban #6917).
 * `clockOff(ms)`: how far the seats' wall clock is off at that time of the round.
 * `ticks`: the round's length. `delay(seat, ms)`: ms until a request at that seat is answered (Infinity: it is down). `lost({ door, from, to, body, ms })`: true, that request never
 * arrives; a number, it arrives that many ms late.
 * `reseatMs`: that long after the start (negative: before it) an eighth seat takes the place of seat 0 in the round's committee; each seat learns it a little later.
 */
export async function play({ delay = () => 20, lost = () => false, untilMs = 60000, everyMs = 100, reseatMs = null, clockOff = () => 0, playerIn = () => true, ticks = null } = {}) {
  const all = Array.from({ length: reseatMs === null ? 7 : 8 }, (_, i) => keyOf(i + 1)).sort(byKey);
  const n = all.length, base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const contractOf = (keys) => encodeRoundContract({ ...base, protocolVersion: HELD_FIXES_VERSION, nodes: keys.map((k) => k.pubkey), committeeTimeMs: BigInt(START - 600000),
    startTimeMs: BigInt(START), entryCloseMs: BigInt(START + 60000), stakeMsat: 0n, ...(ticks ? { blockTicks: ticks } : {}) });
  const first = contractOf(all.slice(0, 7)), after = reseatMs === null ? first : contractOf(all.slice(1));   // seat 0 left, seat 7 came
  const rid = roundIdOf(decodeRoundContract(first)), rh = toHex(rid);
  let t = START - 6000;
  const due = [];
  const at = (ms, f) => due.push([t + ms, f]);
  const moved = (i) => reseatMs !== null && t >= START + reseatMs + i * 100;
  const inRound = (i) => (moved(i) ? i > 0 : i < 7);
  const counts = new Map();   // door -> per minute of the round -> per seat
  const certifiedAt = new Map(), seats = [], said = [];
  const fetcher = (from) => (url, o) => new Promise((resolve, reject) => {
    const [, to, door] = /^seat(\d)\/([a-z-]+)/.exec(url), i = Number(to), body = o && o.body ? JSON.parse(o.body) : null, wait = delay(i, t - START);
    const c = counts.get(door) || []; counts.set(door, c);
    const m = Math.floor((t - START + 6000) / 60000); (c[m] ||= Array(n).fill(0))[i]++;
    const how = lost({ door, from, to: i, body, ms: t - START }), late = Number(how === true ? 0 : how);
    const gone = wait === Infinity || how === true;
    if (gone || wait > ASK_TIMEOUT) at(ASK_TIMEOUT, () => reject(new Error('no answer')));
    if (gone) return;
    at(late + wait / 2, () => {
      const s = seats[i];
      let got;
      if (door === 'price-samples') { const q = new URL(url, 'http://x/').searchParams; got = s.list(rh, Number(q.get('since') || 0), q.has('ks') ? q.get('ks').split(',').map(Number) : null); }
      else got = door === 'price-reading' ? s.reading(body) : door === 'price-cert-sign' ? s.countersign(body) : s.holdCertified(body);
      // as server.js answers: a refusal is plain text unless it carries a certificate or the missing readings
      const refused = got.ok === false, json = !refused || priceRefusalAsJson(door, got);
      const res = new Response(json ? JSON.stringify(got) : got.why, { status: refused ? 409 : 200 });
      at(wait / 2, () => resolve(res));
    });
  });
  all.forEach((k, i) => {
    const row = () => ({ contract: moved(i) ? after : first, state: 0, closed_ms: null });
    const s = new PriceFeed({ identity: k, pubkey: k.pubkey, get: (id) => (toHex(id) === rh ? row() : null), openHeld: () => [rid], hexOf: toHex, contractOf: () => decodeRoundContract(row().contract) }, {
      priceRound: () => true, readPrice: async () => 8300000 + i * 100, now: () => t + clockOff(t - START), steady: () => t, playerIn: () => playerIn(i, t - START), fetcher: fetcher(i), log: () => {},
      peersFor: () => all.map((_, j) => j).filter((j) => j !== i && inRound(j)).map((j) => `seat${j}`) });
    for (let j = 1; j <= PRICE_TAPE_LENGTH + 2; j++) { const ms = START - 5000 - j * 5000; s.readings.set(ms, { cents: 8290000 + j * 10 + i, atMs: ms, src: 'trade' }); }
    seats.push(s);
  });
  const alive = seats.map((_, i) => i).filter((i) => delay(i, -6000) !== Infinity);
  const beat = (i) => { if (t < START + untilMs) seats[i].beat().then((out) => { for (const [w, g] of out) if (!g.ok) said.push(`${w}: ${g.why}`); at(5000 - ((t - START + 9700) % 5000), () => beat(i)); }); };
  const certify = (i) => { seats[i].certify().catch(() => {}); if (t < START + untilMs) at(1000, () => certify(i)); };
  for (const i of alive) { at(1300, () => beat(i)); at(100 * i, () => certify(i)); }
  const turn = async () => { for (let j = 0; j < 3; j++) await new Promise((r) => setImmediate(r)); };
  for (; t < START + untilMs; t += everyMs) {
    for (;;) {
      const now = due.filter((x) => x[0] <= t);
      if (!now.length) break;
      for (const x of now) due.splice(due.indexOf(x), 1);
      for (const x of now) x[1]();
      await turn();
    }
    for (const i of alive) { const l = seats[i].list(rh); for (const x of [...(l.tape ? [{ k: 'tape' }] : []), ...l.samples]) { const w = `${x.k}:${i}`; if (!certifiedAt.has(w)) certifiedAt.set(w, t); } }
  }
  const perMin = (door) => Math.max(0, ...(counts.get(door) || []).filter(Boolean).flat());
  // ms after the moment of sample k until `need` seats held its certificate
  const heldIn = (k, need) => { const l = alive.map((i) => certifiedAt.get(`${k}:${i}`)).filter((x) => x !== undefined).sort((a, b) => a - b); return l.length < need ? null : l[need - 1] - (k === 'tape' ? START - 5000 : readingMoment(START, k)); };
  return { minutes: (door) => Array.from(counts.get(door) || [], (x) => (x ? Math.max(...x) : 0)), perMin, heldIn, seats, rh, rid, said, all, first, after };
}
