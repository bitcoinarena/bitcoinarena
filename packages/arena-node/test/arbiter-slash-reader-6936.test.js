// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: the arbitration service finds this set's slashes on its chain for as long as an escrow can be held, reads each block once, and keeps what it found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slashReader, arbitrationMembers, bondKey, SLASH_SCAN_S, SLASH_HOLD_S } from '../src/arbiter.js';
import { blockCache } from '../src/chain-rpc.js';
import { tweakPoint, combine } from '../src/curve.js';
import { escrowOutput } from '../../arena-protocol/src/arbitration-tx.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { COINBASE } from './stub-bitcoind.js';

const set = arbitrationMembers('regtest'), escrow = escrowOutput({ arbitrationKeys: set.keys, k: set.k }, { tweakPoint, combine });
const SPACING_S = 600, DAY = 24 * 3600 / SPACING_S, TIP = 12000;
const le = (n, size) => Array.from({ length: size }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const sized = (bytes) => [...(bytes.length < 0xfd ? [bytes.length] : [0xfd, ...le(bytes.length, 2)]), ...bytes];
const CONTROL = [0xc1, ...Array(64).fill(7)];
/** A slash of the bond `n` for the proof `n`, as this set signs one, its hint `hint`; `last` what its witness ends with. */
const slash = (n, { hint = 'arena', last = CONTROL } = {}) => Uint8Array.from([...le(2, 4), 0, 1, 1, ...Array(32).fill(n), ...le(0, 4), 0, ...le(0xffffffff, 4),
  2, ...le(0, 8), ...sized([0x6a, ...sized([...Array(32).fill(n), 0, 0, 0, n, ...Buffer.from(hint)])]), ...le(100000 + n, 8), ...sized(escrow.script),
  3, 1, 0, ...sized(escrow.leafScript), ...sized(last), ...le(0, 4)]);

/** A chain of a block every ten minutes, `slashes` by height, on `branch` above the height `fork`; `reads` the heights whole blocks were asked for. */
function chainWith(slashes, { pruneheight = 0 } = {}) {
  const c = { tip: TIP, slashes, branch: 'a', fork: TIP - 5, fails: () => false, reads: [] };
  const hashAt = (h) => `${h > c.fork ? c.branch : '0'}${h.toString(16).padStart(63, '0')}`, heightOf = (hash) => parseInt(hash.slice(1), 16);
  const answers = {
    getblockcount: () => c.tip, getbestblockhash: () => hashAt(c.tip), getblockhash: ([h]) => hashAt(h),
    getblockheader: ([hash]) => ({ mediantime: 1_700_000_000 + heightOf(hash) * SPACING_S }), getblockchaininfo: () => ({ pruneheight }),
    getblock: ([hash]) => {
      const h = heightOf(hash);
      if (h < pruneheight || c.fails(h)) throw new Error(`no block ${h}`);
      c.reads.push(h);
      const own = c.slashes[h] || [];
      return toHex(Uint8Array.from([...new Uint8Array(80), 1 + own.length, ...COINBASE, ...own.flatMap((raw) => [...raw])]));
    },
  };
  c.rpc = async (method, params = []) => answers[method](params);
  c.rpc.batch = async (asked) => asked.map(([method, params]) => answers[method](params));
  return c;
}
// `cache`: the service's shared one, which the reader took before it asked for every hash itself
const reader = (c, kept, keep, pruned) => slashReader({ rpc: c.rpc, set, kept, keep, pruned, cache: blockCache() });
const proofs = (found) => [...found.values()].map((x) => parseInt(x.proof.slice(0, 2), 16)).sort((a, b) => a - b);

test('with nothing kept, a slash is found for as long as its escrow can be held and five days more, and each block is read once', async () => {
  const held = TIP - 30 * DAY + 1, c = chainWith({ [held]: [slash(1)], [TIP - 34 * DAY]: [slash(2)], [TIP - 36 * DAY]: [slash(3)], [TIP - 1]: [slash(4)] }), kept = {};
  assert.equal(SLASH_SCAN_S - SLASH_HOLD_S, 5 * 24 * 3600);
  const slashes = reader(c, kept), found = await slashes();
  assert.deepEqual(proofs(found), [1, 2, 4]);
  assert.deepEqual(found.get(bondKey({ txid: '01'.repeat(32), vout: 0 })).escrowSats, '100001');
  assert.equal(new Set(c.reads).size, c.reads.length);
  assert.equal(c.reads.length, 35 * DAY);
  c.reads = []; c.tip += 3;
  assert.deepEqual(proofs(await slashes()), [1, 2, 4]);
  assert.ok(c.reads.length <= 6, `three new blocks, and as many that left the newest ones: ${c.reads.length}`);
  // what is kept outlives the process: the next one reads the newest blocks alone
  const next = chainWith({}); next.tip = c.tip;
  assert.deepEqual(proofs(await reader(next, JSON.parse(JSON.stringify(kept)))()), [1, 2]);
  assert.ok(next.reads.length <= 100, String(next.reads.length));
});

test('stopped on the way, it goes on where it was', async () => {
  const c = chainWith({ [TIP - 20 * DAY]: [slash(1)] }), kept = {};
  let written = null;
  c.fails = (h) => h === TIP - 10 * DAY;
  await assert.rejects(reader(c, kept, () => { written = JSON.stringify(kept); })());
  c.fails = () => false; c.reads = [];
  assert.deepEqual(proofs(await reader(c, JSON.parse(written))()), [1]);
  assert.ok(Math.min(...c.reads) > TIP - 11 * DAY, 'the blocks before the stop are not read again');
});

test('a pruned node gives what it has, and says what it no longer has', async () => {
  const first = TIP - 10 * DAY, said = [];
  const c = chainWith({ [TIP - 3 * DAY]: [slash(1)], [TIP - 20 * DAY]: [slash(2)] }, { pruneheight: first }), told = (x) => said.push(x);
  assert.deepEqual(proofs(await reader(c, {}, undefined, told)()), [1]);
  assert.deepEqual(proofs(await reader(c, { next: 5, found: [] }, undefined, told)()), [1], 'an old copy goes on from there too');
  assert.deepEqual(said, [{ from: TIP - 35 * DAY + 1, first }, { from: 5, first }]);
  const enough = chainWith({}, { pruneheight: TIP - 36 * DAY });
  await reader(enough, {}, undefined, told)();
  assert.equal(said.length, 2, 'nothing is said where it has all that is looked for');
});

test('a slash whose block another branch replaced is gone, and one into a liquidation escrow is none', async () => {
  const c = chainWith({ [TIP - 2]: [slash(1), slash(2, { hint: 'f'.repeat(32) })] }), slashes = reader(c, {});
  assert.deepEqual(proofs(await slashes()), [1]);
  c.branch = 'b'; c.slashes = {};
  assert.deepEqual(proofs(await slashes()), []);
});

test('another branch from 70 blocks down: what it holds is read by the same reader at once', async () => {
  const c = chainWith({ [TIP - 60]: [slash(1)] }), slashes = reader(c, {});
  assert.deepEqual(proofs(await slashes()), [1]);
  c.fork = TIP - 70; c.branch = 'b'; c.slashes = { [TIP - 50]: [slash(2)] };
  assert.deepEqual(proofs(await slashes()), [2]);
});

test('an output of another kind, spent with the slash leaf as mere data in its witness, is no slash', async () => {
  const c = chainWith({ [TIP - 2]: [slash(1, { last: [0x51] })], [TIP - 200]: [slash(2, { last: [0x51] }), slash(3)] });
  assert.deepEqual(proofs(await reader(c, {})()), [3]);
});
