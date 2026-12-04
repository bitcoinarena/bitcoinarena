// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1425 (ruling #1417, spec §0A.7b): the Round Contract names a market's kind - 3 bytes (0xc5, 1 book | 2 pool, 0xc5) after the source round
// and before a question, from protocol 40, only when named. Every contract that names none keeps its bytes and its id; bytes that would read back
// with another kind are refused, never misread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRoundContract, decodeRoundContract, roundId, MARKET_KIND_MARKER } from '../src/contracts.js';
import { toHex } from '../src/hash.js';
import { dayContract as base } from './day-round-3990.test.js';

const at40 = (over = {}) => ({ ...base(), protocolVersion: 40, ...over });
const b32 = (n) => new Uint8Array(32).fill(n);

test('#1425 book and pool read back, with a creator, a source round, a series or a question beside them', () => {
  for (const kind of ['book', 'pool']) {
    for (const extra of [{}, { creatorPubkey: b32(7) }, { sourceRoundId: b32(9) }, { event: { question: 'Up?', outcomes: ['Up', 'Down'], resolveAtMs: 1n } }, { seriesId: b32(3), roundIndex: 4 }]) {
      const c = at40({ marketKind: kind, ...extra });
      const bytes = encodeRoundContract(c), back = decodeRoundContract(bytes);
      assert.equal(back.marketKind, kind, JSON.stringify(Object.keys(extra)));
      assert.deepEqual(encodeRoundContract(back), bytes);
      if (extra.event) assert.equal(back.event.question, 'Up?');
      if (extra.sourceRoundId) assert.equal(toHex(back.sourceRoundId), toHex(b32(9)));
      if (extra.creatorPubkey) assert.equal(toHex(back.creatorPubkey), toHex(b32(7)));
    }
  }
  assert.notEqual(toHex(roundId(at40({ marketKind: 'book' }))), toHex(roundId(at40({ marketKind: 'pool' }))), 'the kind is in the id');
});

test('#1425 named only from 40, only book or pool; a contract naming none keeps its bytes; bytes that would misread are refused', () => {
  assert.throws(() => encodeRoundContract({ ...base(), protocolVersion: 39, marketKind: 'book' }), /from protocol version 40/);
  assert.throws(() => encodeRoundContract(at40({ marketKind: 'both' })), /"book" or "pool"/);
  const none = encodeRoundContract(at40());
  assert.equal(decodeRoundContract(none).marketKind, undefined);
  assert.equal(encodeRoundContract(at40({ marketKind: null })).length, none.length);
  // a creator key ending like the kind's 3 bytes would read back as a book: refused, as a question-like tail is
  const k = b32(7); k[29] = MARKET_KIND_MARKER; k[30] = 1; k[31] = MARKET_KIND_MARKER;
  assert.throws(() => encodeRoundContract(at40({ creatorPubkey: k })), /another market kind/);
  assert.equal(decodeRoundContract(encodeRoundContract(at40({ creatorPubkey: k, marketKind: 'pool' }))).marketKind, 'pool', 'with its kind named it reads right');
  // below 40 the same bytes are not looked at
  assert.equal(decodeRoundContract(encodeRoundContract({ ...base(), protocolVersion: 39, creatorPubkey: k })).marketKind, undefined);
});
