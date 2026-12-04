// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE KIND IS THE MARKET DEFINITION'S (kanban #4410, ruling 12921, for #1425): a market shape of the duty template names book or pool (signed,
// in the manifest's bytes); a market round of protocol 40 or later must name a kind, and the one its definition names; below 40 nothing changes
// (#3948's certified-batch rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DUTY_KIND, dutyFits, roundFitsManifest, marketKindRefusal } from '../src/manifest.js';
import { writeDuty, readDuty, DUTY_MARKET_KIND } from '../src/manifest-info.js';
import { Writer, Reader } from '../src/encode.js';

const PERIOD = { kind: DUTY_KIND.MARKET_PERIOD, roundMs: 900000n, entryMs: 0n, lateJoinMs: 0, players: 0, stakesSat: [100n], perDay: 96 };
const market = (kind) => ({ gameName: 'updown', resultType: 2, roundPeriodMs: 900000n, requiredProtocolVersion: 40, duty: [{ ...PERIOD, marketKind: kind }] });

test('#4410 a market shape names book or pool; its byte round-trips; no other shape names one', () => {
  assert.deepEqual(DUTY_MARKET_KIND, { book: 1, pool: 2 });
  for (const k of ['book', 'pool']) {
    const w = new Writer(); writeDuty(w, [{ ...PERIOD, marketKind: k }]);
    const r = new Reader(w.finish()); r.u8();
    assert.equal(readDuty(r)[0].marketKind, k);
  }
  assert.equal(dutyFits([{ ...PERIOD, marketKind: 'book' }], market('book')).ok, true);
  assert.match(dutyFits([PERIOD], market('book')).why, /names its kind, "book" or "pool"/);
  assert.match(dutyFits([{ ...PERIOD, marketKind: 'both' }], market('book')).why, /names its kind/);
  const series = { kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 45000n, lateJoinMs: 45000, players: 0, stakesSat: [0n], perDay: 960, marketKind: 'book' };
  assert.match(dutyFits([series], { resultType: 1, requiredProtocolVersion: 40 }).why, /only a market shape names a market kind/);
});

test('#4410 a market round at 40 names its kind, its definition\'s; below 40 the certified-batch rule stays', () => {
  const at = (v, kind) => ({ protocolVersion: v, ...(kind ? { marketKind: kind } : {}) });
  assert.match(marketKindRefusal(at(40, null), market('book')), /names its kind, book or pool/);
  assert.match(marketKindRefusal(at(41, 'pool'), market('book')), /names a pool market; .* definition is a book/);
  assert.equal(marketKindRefusal(at(40, 'book'), market('book')), null);
  assert.equal(marketKindRefusal(at(39, null), market('book')), null, 'below 40: no kind, as before (#3948)');
  assert.equal(marketKindRefusal(at(40, 'pool'), { gameName: 'creator market', resultType: 2 }), null, 'a definition naming no shape takes either kind');
  // through roundFitsManifest: refused before anything else of the round is read
  const m = { ...market('book'), gameDevPubkey: new Uint8Array(32), cores: [] };
  const r = roundFitsManifest({ gameId: new Uint8Array(32).fill(1), protocolVersion: 40 }, m, new Uint8Array(32).fill(1));
  assert.equal(r.ok, false); assert.match(r.why, /names its kind, book or pool/);
});
