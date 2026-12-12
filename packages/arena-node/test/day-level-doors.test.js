// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAY LEVEL'S DOORS ON A REAL SEAT (kanban #3988): a daemon (serve) sitting on a day round's committee takes the committee's readings
// over HTTP (POST /day-level-reading), countersigns a set that holds its own reading (POST /day-level-sign), keeps the certificate that
// stands (POST /day-level-attested), serves both (GET /day-level) - and refuses a different level with 409, by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readFileSync } from 'node:fs';
import { serve } from '../src/server.js';
import { openStore, CLOSED } from '../src/store.js';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { CANDLE_S, dayLevelHash, dayLevelReadingId, dayLevelCertificateId, dayLevelReadingsStand } from '../../arena-protocol/src/day-level.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = Date.UTC(2026, 10, 29), DAY = START / 1000 - 86400;
const verify = (s, m, k) => schnorr.verify(s, m, k);
const dayOf = (d = 0) => Array.from({ length: 48 }, (_, i) => {
  const o = 9100000 + i * 1234 + d, c = o + (i % 2 ? -5000 : 7000);
  return [DAY + i * CANDLE_S, o, Math.max(o, c) + 2500, Math.min(o, c) - 3100, c];
});

test('a seat\'s day level doors: readings in, its countersignature, the certificate kept and served, a different level refused (409)', async () => {
  const seat = await serve(openStore(':memory:'), { port: 0, dayLevel: { dayRound: () => true, readDay: async () => ({ source: 'test', candles: dayOf(0) }), everyMs: 3600000 } });
  try {
    const me = seat.round.identity;
    const others = [1, 2, 3, 4, 5, 6].map((n) => { const secret = b32(n + 80); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
    const base = decodeRoundContract(fromHex(CONTRACT_HEX));
    const bytes = encodeRoundContract({ ...base, nodes: [me.pubkey, ...others.map((k) => k.pubkey)], gameVerifySlots: 7, startTimeMs: BigInt(START) });
    const rid = roundIdOf(decodeRoundContract(bytes)), rh = toHex(rid);
    seat.round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)').run(rid, bytes, CLOSED, START);
    const url = (p) => `http://127.0.0.1:${seat.port}${p}`;
    const post = (p, body) => fetch(url(p), { method: 'POST', body: JSON.stringify(body) });
    const readingOf = (k, candles) => ({ key: toHex(k.pubkey), candles, signature: toHex(schnorr.sign(dayLevelReadingId({ roundId: rid, dayStartS: DAY, candles }), k.secret)) });

    // the seat's own reading (its sources: dayOf(0)), and six of the committee's over HTTP
    seat.dayLevels.now = () => START - 1000;
    const own = await seat.dayLevels.ownReading(rid);
    assert.equal(own.ok, false, 'not before the day has ended');
    seat.dayLevels.now = () => START + 1000;
    const mine = await seat.dayLevels.ownReading(rid);
    assert.ok(mine.ok, mine.why);
    const theirs = others.map((k, i) => readingOf(k, dayOf([5, -3, 2, 7, 1, 900000][i])));
    for (const r of theirs) { const a = await post('/day-level-reading', { round: rh, ...r }); assert.equal(a.status, 200, await a.clone().text()); }
    // seat 1's key on candles another key signed
    const forged = await post('/day-level-reading', { round: rh, ...readingOf(others[1], dayOf(6)), key: theirs[0].key });
    assert.equal(forged.status, 409);
    assert.match(await forged.text(), /does not verify/);
    const held = await (await fetch(url(`/day-level?round=${rh}`))).json();
    assert.equal(held.readings.length, 7);
    assert.equal(held.certificate, null);

    // a set without the seat's own reading: refused; the whole set: countersigned
    const readings = held.readings;
    const certOf = (rs) => {
      const s = dayLevelReadingsStand({ roundId: rid, dayStartS: DAY, readings: rs, committee: [me.pubkey, ...others.map((k) => k.pubkey)], threshold: 5, verify });
      assert.ok(s.ok, s.why);
      return { levelHash: toHex(s.levelHash), readings: rs, id: dayLevelCertificateId({ roundId: rid, dayStartS: DAY, levelHash: s.levelHash, readingIds: s.readingIds }) };
    };
    // the leader of now is the committee's seat 0 (the contract's first key): its signature of the certificate goes with the ask (kanban #4565)
    const first = [me, ...others].find((k) => toHex(k.pubkey) === toHex(decodeRoundContract(bytes).nodes[0]));
    const leaderOf = (cert) => ({ key: toHex(first.pubkey), signature: toHex(schnorr.sign(cert.id, first.secret)) });
    const without = certOf(readings.filter((x) => x.key !== toHex(me.pubkey)));
    const unled = await post('/day-level-sign', { round: rh, certificate: { levelHash: without.levelHash, readings: without.readings } });
    assert.equal(unled.status, 400);
    assert.match(await unled.text(), /leader's signature/);
    const no = await post('/day-level-sign', { round: rh, certificate: { levelHash: without.levelHash, readings: without.readings }, leader: leaderOf(without) });
    assert.equal(no.status, 409);
    assert.match(await no.text(), /leaves out the reading of/);
    const all = certOf(readings);
    const yes = await post('/day-level-sign', { round: rh, certificate: { levelHash: all.levelHash, readings: all.readings }, leader: leaderOf(all) });
    assert.equal(yes.status, 200);
    const counter = await yes.json();
    assert.equal(counter.key, toHex(me.pubkey));
    assert.ok(verify(fromHex(counter.signature), all.id, me.pubkey));

    // four more of the committee sign: the certificate stands and is kept; GET /day-level serves it
    const sigs = [{ key: counter.key, signature: counter.signature }, ...others.slice(0, 4).map((k) => ({ key: toHex(k.pubkey), signature: toHex(schnorr.sign(all.id, k.secret)) }))];
    const kept = await post('/day-level-attested', { round: rh, certificate: { levelHash: all.levelHash, readings: all.readings, sigs } });
    assert.equal(kept.status, 200, await kept.clone().text());
    assert.equal((await kept.json()).levelHash, toHex(dayLevelHash({ dayStartS: DAY, candles: dayOf(2) })));   // -3 0 1 2 5 7 900000 -> 2
    const served = await (await fetch(url(`/day-level?round=${rh}`))).json();
    assert.equal(served.certificate.levelHash, all.levelHash);
    assert.equal(served.dayStartS, DAY);
    assert.deepEqual(seat.dayLevels.levelHeld(rid).candles, dayOf(2));

    // a different level, signed by five keys of the committee on five readings: refused with 409
    const five = certOf(readings.filter((x) => x.key !== toHex(others[1].pubkey) && x.key !== toHex(others[4].pubkey)));
    assert.notEqual(five.levelHash, all.levelHash);
    const fiveSigs = others.slice(0, 5).map((k) => ({ key: toHex(k.pubkey), signature: toHex(schnorr.sign(five.id, k.secret)) }));
    const other = await post('/day-level-attested', { round: rh, certificate: { levelHash: five.levelHash, readings: five.readings, sigs: fiveSigs } });
    assert.equal(other.status, 409);
    assert.match(await other.text(), /a different level .* is refused/);
    // and the seat signs no second certificate for the round
    const again = await post('/day-level-sign', { round: rh, certificate: { levelHash: five.levelHash, readings: five.readings }, leader: leaderOf(five) });
    assert.equal(again.status, 409);
    assert.match(await again.text(), /leaves out the reading of|signed another day level/);
    assert.equal((await fetch(url('/day-level?round=zz'))).status, 400);
  } finally { await seat.close(); }
});
