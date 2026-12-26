// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6136: what one or two seats list, serve or announce falsely does not stop the arbitration service, five false signers are each slashed,
// and a seat is heard at the address it is routed or moved to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { auditRunMaxBytes } from '../../arena-protocol/src/audit-answers.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { w, rows, proofId, listing, allListed, honestRows, json, service, pooled, dishonest, honest, madeUp } from './arbiter-seats-service.js';

test('five false signers and one made-up entry: every one of the five bonds is slashed, and the winner gets the loss once', { concurrency: true, timeout: 400000 }, async (t) => {
  const forms = { 'of a stranger': [rows.stranger], 'of the loser': [madeUp(rows.B, 1)], 'of the winner': [madeUp(rows.A, 2)], 'two of strangers, signed by two': [rows.stranger, rows.stranger2] };
  const five = (more) => pooled(() => service(dishonest(2, { rows: (r) => [...r, ...more] }), { slashes: { slashes: allListed }, every: true }));
  assert.equal(allListed.length, 5);
  await Promise.all(Object.entries(forms).map(([form, more]) => t.test(form, { timeout: 400000 }, async () => {   // its own: a subtest takes the command's limit, not its parent's (kanban #7692)
    const got = await five(more);
    assert.deepEqual([got.slashed, got.paid], [5, { A: 190000 }]);
  })));
});

test('one seat that lists the proof and hands nothing usable beside it does not block it', { concurrency: true, timeout: 120000 }, async (t) => {
  const want = await honest();
  const listed = (over) => json({ slashes: [{ ...listing, ...over }] });
  const forged = () => json({ announcements: w.others.map((_, i) => ({ node: toHex(schnorr.getPublicKey(w.others[i])), endpoint: 'http://127.0.0.1:1/s0', atMs: Date.now() + 3600000, sig: '00'.repeat(64) })) });
  const stale = () => json({ announcements: [signAddressAnnouncement({ node: toHex(schnorr.getPublicKey(w.others[5])), endpoint: 'http://127.0.0.1:1/s6', atMs: 1 }, (m) => schnorr.sign(m, w.others[5]))] });
  const cases = {
    'no proof bytes': { proof: [404, ''] },
    'other bytes than the proof': { proof: [200, 'not that proof'] },
    'a slow proof': { proof: null },
    'a listing that is no list': { slashes: json({ slashes: 5 }) },
    'a listing of junk rows': { slashes: json({ slashes: [null, 7, { proof: 7 }, { proof: '../x' }], abandonedSlashes: [null, { proof: proofId, since: 1e9 }] }) },
    'a listing that is null': { slashes: [200, 'null'] },
    'another node, round and entry in the listing': { slashes: listed({ node: '11'.repeat(32), round: '22'.repeat(32), entry: '33'.repeat(32) }) },
    'the proof listed as two results': { slashes: json({ doubleSlashes: [listing] }) },
    'the proof listed as a false table': { slashes: json({ tableSlashes: [listing] }) },
    'announcements that are no list': { announcements: json({ announcements: 5 }) },
    'announcements nobody signed': { announcements: forged() },
    'an old announcement of an honest seat': { announcements: stale() },
  };
  await Promise.all(Object.entries(cases).map(([name, lie]) => t.test(name, async () => {
    assert.deepEqual(await pooled(() => service({ 0: lie })), want);
  })));
});

// ROWS OF EACH HOSTILE FORM IN FRONT OF THE TRUE PROOF: seat 0 names a made-up proof with a lower id and the true one, every other field of
// that form; seat 1 a row whose proof field is of it too
const HOSTILE = { 'an object with a toString of its own': { toString: 1, valueOf: 1 }, 'a number': 5, 'a long string': 'x'.repeat(100000), 'null': null };
const rowOf = (h, proof) => ({ proof, node: h, entry: h, round: h, proofRef: h, since: h });
const listingOf = (...list) => ({ slashes: json({ slashes: list, abandonedSlashes: list }) });
const hostile = (h, name) => ({ 0: listingOf(rowOf(h, '00'.repeat(32)), rowOf(h, name)), 1: listingOf(null, rowOf(h, h)) });

test('one listed row of a hostile form neither stops the pass nor blocks the true proof behind it', { concurrency: true, timeout: 120000 }, async (t) => {
  const want = await honest();
  await Promise.all(Object.entries(HOSTILE).map(([form, h]) => t.test(form, async () => {
    assert.deepEqual(await pooled(() => service(hostile(h, proofId))), want);
  })));
});

test('a seat whose answer is a redirect, or larger than any honest one, is not heard', { concurrency: true, timeout: 120000 }, async (t) => {
  const silent = dishonest(3, { audit: [503, ''] });
  const cases = { 'a redirect to a seat that answers': [302, '', { location: '/s4/audit-run' }],
    'the honest entries, padded past the largest honest answer': json({ entries: honestRows(), pad: 'x'.repeat(auditRunMaxBytes(9)) }) };
  for (const [name, audit] of Object.entries(cases)) await t.test(name, async () => {
    const got = await pooled(() => service({ ...silent, 3: { audit } }));
    assert.match(got.why || JSON.stringify(got), /3 of the round's seats answer with its entries, 4 are needed/);
  });
});

test('a seat is heard where this machine routes its census address, and a moved seat where it says it is', { concurrency: true, timeout: 120000 }, async (t) => {
  const want = await honest();
  const all = (announcements) => Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i, { announcements: json({ announcements }) }]));
  await t.test('ARENA_ROUTE_MAP routes each census address', async () => {
    const routes = (bases) => bases.map((b, i) => `http://${i ? `node${i}` : `127.0.0.1:${w.holder.port}`}=${b}`);
    assert.deepEqual(await pooled(() => service(all([]), { routes })), want);
  });
  await t.test('six seats moved and signed their new address', async () => {
    const moved = w.others.map((secret, i) => signAddressAnnouncement({ node: toHex(schnorr.getPublicKey(secret)), endpoint: `ws://moved${i + 1}`, atMs: Date.now() }, (m) => schnorr.sign(m, secret)));
    // the seventh, which moved nowhere, stays at its census address, here the holder's: routed to its stub seat
    const routes = (bases) => [`http://127.0.0.1:${w.holder.port}=${bases[0]}`, ...bases.slice(1).map((b, i) => `http://moved${i + 1}=${b}`)];
    assert.deepEqual(await pooled(() => service(all(moved), { routes })), want);
  });
});
