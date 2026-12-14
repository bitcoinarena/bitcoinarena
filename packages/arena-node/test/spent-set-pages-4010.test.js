// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4010: federation A's guardians answered blwp_spent_nonces with "Response is too big" - the whole spent set in one answer
// is over the guardian's response limit. The producer reads blwp_spent_nonces_page { after, limit } -> { nonces, next } page by page
// (guardian stubbed here as the fork's endpoint answers: key order, `next` the last nonce of a full page), on the socket and the CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { produceSpentSet, readSpentPages, SPENT_PAGE_NONCES } from '../src/spent-set-producer.js';
import { decodeSpentSet } from '../../arena-protocol/src/spent-set.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { GUARDIAN_ANSWER_MOST } from '../src/ws-dial.js';

const FED = 'ab'.repeat(32);
const secret = new Uint8Array(32).fill(9);
const nonceOf = (i) => '02' + i.toString(16).padStart(64, '0');
// the fork's blwp_spent_nonces_page over a sorted set: the nonces after `after`, at most `limit`, `next` the last of a full page
const guardianPage = (set) => ({ after, limit }) => {
  const from = after ? set.findIndex((x) => x > after) : 0;
  const nonces = from < 0 ? [] : set.slice(from, from + limit);
  return { nonces, next: nonces.length === limit ? nonces[nonces.length - 1] : null };
};
const guardianDir = (extra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-4010-'));
  writeFileSync(join(dir, 'local.json'), JSON.stringify({ identity: 3, p2p_endpoints: {} }));
  writeFileSync(join(dir, 'admin-password'), 'pw\n');
  writeFileSync(join(dir, 'client.json'), JSON.stringify({ modules: { 0: { kind: 'lnv2' }, 1: { kind: 'mintv2' } } }));
  for (const [k, v] of Object.entries(extra)) writeFileSync(join(dir, k), v);
  return dir;
};

test('a page of the default size fits the 1 MiB this node reads of one guardian answer', () => {
  const page = JSON.stringify({ jsonrpc: '2.0', id: 1, result: guardianPage(Array.from({ length: SPENT_PAGE_NONCES + 1 }, (_, i) => nonceOf(i)))({ after: null, limit: SPENT_PAGE_NONCES }) });
  assert.ok(page.length < GUARDIAN_ANSWER_MOST * 0.8, `${page.length} bytes`);
});

test('over the socket: 25,001 nonces read in pages of 10,000, 10,000 and 5,001, all of them in the signed copy', async () => {
  const set = Array.from({ length: 25001 }, (_, i) => nonceOf(i * 7 + 1));
  const page = guardianPage(set), asked = [];
  const call = async (endpoint, method, { auth = null, params = null } = {}) => {
    asked.push([method, auth, params && params.after ? params.after.slice(-4) : params && 'first', params && params.limit]);
    if (method === 'module_1_blwp_spent_nonces_page') return page(params);
    if (method === 'module_1_blwp_spent_nonces') throw new Error('{"code":-32001,"message":"Unspecified server error: Response is too big"}');
    if (method === 'session_count') return 13842;
    throw new Error('unknown'); };
  const got = await produceSpentSet({ guardianDir: guardianDir(), endpoint: 'ws://127.0.0.1:1/guardian', federationId: FED, nodeSecret: secret, call });
  assert.equal(got.ok, true, got.why);
  assert.deepEqual([got.nonces, got.session], [25001, 13841]);
  assert.deepEqual(asked.map((a) => a[0]), ['module_1_blwp_spent_nonces_page', 'module_1_blwp_spent_nonces_page', 'module_1_blwp_spent_nonces_page', 'session_count'],
    'never the whole-set endpoint: 10,000 + 10,000 + 5,001 - the third page is short, so no fourth');
  assert.deepEqual(asked.slice(0, 3).map((a) => [a[1], a[3]]), [['pw', 10000], ['pw', 10000], ['pw', 10000]]);
  const copy = decodeSpentSet(fromHex(got.copy.spentSet));
  assert.deepEqual(copy.nonces.map((n) => Buffer.from(n).toString('hex')), set);
});

test('through fedimint-cli: the pages are asked with { after, limit } and the copy holds every nonce', async () => {
  const set = Array.from({ length: 5 }, (_, i) => nonceOf(1000 + i));
  const page = guardianPage(set), asked = [];
  const run = async (bin, args) => { asked.push(args.slice(4, 6).join(' '));
    if (args[4] === 'blwp_spent_nonces_page') return { ok: true, out: JSON.stringify({ value: page(JSON.parse(args[5])) }) };
    if (args[4] === 'session_count') return { ok: true, out: '7' };
    return { ok: false, err: 'Unspecified server error: Response is too big' }; };
  const got = await produceSpentSet({ guardianDir: guardianDir(), clientDir: '/client', federationId: FED, nodeSecret: secret, run, pageNonces: 2 });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.nonces, 5);
  assert.deepEqual(asked, [`blwp_spent_nonces_page {"after":null,"limit":2}`, `blwp_spent_nonces_page {"after":"${set[1]}","limit":2}`,
    `blwp_spent_nonces_page {"after":"${set[3]}","limit":2}`, 'session_count null']);
});

test('a set of exactly one full page ends on the empty page after it', async () => {
  const set = [nonceOf(1), nonceOf(2)];
  const pages = [];
  const got = await readSpentPages(async (after) => { pages.push(after); return guardianPage(set)({ after, limit: 2 }); });
  assert.deepEqual(got, set);
  assert.deepEqual(pages, [null, nonceOf(2)]);
});

test('pages skipped, repeated or out of order are said, never signed', async () => {
  // a page that starts again at the beginning
  await assert.rejects(readSpentPages(async (after) => ({ nonces: [nonceOf(1), nonceOf(2)], next: after ? null : nonceOf(2) })), /at or before|not in order/);
  // a next that is not the page's last nonce (a page would be skipped)
  await assert.rejects(readSpentPages(async () => ({ nonces: [nonceOf(1), nonceOf(2)], next: nonceOf(9) })), /not its last/);
  // out of order within a page
  await assert.rejects(readSpentPages(async () => ({ nonces: [nonceOf(2), nonceOf(1)], next: null })), /not in order/);
  // a next with an empty page
  await assert.rejects(readSpentPages(async () => ({ nonces: [], next: nonceOf(1) })), /not its last/);
  // not a page at all (a guardian that answers the whole-set shape)
  await assert.rejects(readSpentPages(async () => [nonceOf(1)]), /not \{ nonces, next \}/);
});

test('the guardian\'s "Response is too big" on a page is said, and the whole set is not asked instead', async () => {
  const asked = [];
  const call = async (endpoint, method) => { asked.push(method);
    if (method.endsWith('_page')) throw new Error('{"code":-32001,"message":"Unspecified server error: Response is too big"}');
    return []; };
  const got = await produceSpentSet({ guardianDir: guardianDir(), endpoint: 'ws://127.0.0.1:1/guardian', federationId: FED, nodeSecret: secret, call });
  assert.equal(got.ok, false);
  assert.match(got.why, /did not answer its spent nonces: .*Response is too big/);
  assert.deepEqual(asked, ['module_1_blwp_spent_nonces_page']);
});
