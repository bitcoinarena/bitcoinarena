// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4572 (WF20 c0-seat-census #4): ONE SEATED MEMBER FILLS A TABLE'S STALLED-WORD CAP AHEAD OF TIME, AND NO EARLY RESEAT CAN EVER TRIGGER.
// keepWord() refuses every word once a table holds WORDS_PER_TABLE (256) rows, counted per table and not per signer. A STALLED word needs
// no proof that the epoch failed: any member signs one for any key epoch it likes, and every word is its own row (anchor, scope, base,
// key_epoch, signer). One member of the seating signs 256 words for key epochs 1000..1255 and serves them at GET /claim-key-stalled; every
// honest seat's pull keeps them (they are valid and of its own committee). When the real key epoch then FAILS, the honest members' own
// words are refused by keepWord (signWord answers null), the f+1 trigger never stands, and the table stays VOID with its seating.
// The safe behaviour: one signer's words cannot keep out another member's word (a cap per signer, or room kept for each member).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createEarlyReseat, WORDS_PER_TABLE } from '../src/early-reseat-seat.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const person = (i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, key: schnorr.getPublicKey(secret), hex: toHex(schnorr.getPublicKey(secret)) }; };

test('audit-4572: one member\'s 256 STALLED words for invented key epochs do not keep out the honest members\' words', async () => {
  const members = Array.from({ length: 7 }, (_, i) => person(i));
  const nodes = members.map((m) => m.hex).sort();
  const evil = members[6];
  const seatOf = (m) => createEarlyReseat({ db: openStore(':memory:'), me: m.key, sign: (d) => schnorr.sign(d, m.secret), verify, fetcher: async () => { throw new Error('offline'); },
    tipHeight: async () => 1000, log: () => {} });
  const honest = [0, 1, 2].map((i) => ({ m: members[i], er: seatOf(members[i]) }));
  // the evil member's words, signed ahead of any failure, for key epochs it invents
  const junk = Array.from({ length: WORDS_PER_TABLE }, (_, i) => makeStalled({ anchor: ANCHOR, keyEpoch: 1000 + i, tip: 900, nodes, absent: [], signer: evil.hex }, (d) => schnorr.sign(d, evil.secret)));
  const ctx = { anchorHex: ANCHOR, ownNodes: nodes, drawn: [], slots: 7 };
  for (const h of honest) h.er.takeWords(junk, ctx);   // every honest seat's pull carries them (valid words of its own committee)
  // key epoch 1 now FAILS at the three honest members, each naming the three outside members that never took part
  const absent = [members[3].hex, members[4].hex, members[5].hex].sort();
  const own = [];
  for (const h of honest) own.push(await h.er.signWord({ anchorHex: ANCHOR, nodes, stall: { keyEpoch: 1, absent } }));
  console.log('honest signWord answers:', own.map((w) => (w ? `word@${w.tip}` : 'null')).join(' '));
  // the words travel between the honest seats as a pull would carry them
  const all = own.filter(Boolean);
  for (const h of honest) h.er.takeWords(all, ctx);
  const said = await honest[0].er.evaluate(ctx, {});
  console.log('honest seat 0 holds', honest[0].er.wordsOf(ANCHOR).filter((w) => w.keyEpoch === 1).length, 'words of key epoch 1; evaluate:', JSON.stringify(said));
  assert.ok(own.every(Boolean), 'each honest member keeps its own STALLED word');
  assert.equal(honest[0].er.wordsOf(ANCHOR).filter((w) => w.keyEpoch === 1).length, 3, 'f+1 = 3 words of the failed epoch are held: the trigger stands');
});
