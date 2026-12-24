// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOW LONG A SPENT HOLD NAMES ITS CENSUS KEY (kanban #6134, arena-protocol census-key-held.js), in a census of protocol 44: 31 days of median time, and while something its spend left under the key is unspent. Mined
// headers and real transaction bytes; the witnesses carry the leaves and no signature, which a census leaves to Bitcoin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { bond3OutputKey, fallbackLeaf, releaseLeaf, returnLeaf, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { CENSUS_KEY_HELD_SEC, censusHoldsSpent, censusKeysHeld, censusRunsHeld, keysOfHolds } from '../../arena-protocol/src/census-key-held.js';
import { chainFactsAt, chainViewOf, holdOfStart } from '../../arena-protocol/src/census.js';
import { censusKeyContract, censusKeyPlan } from '../../arena-protocol/src/census-key.js';
import { slashEscrowOutput } from '../../arena-protocol/src/slash-release.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { holdClocksOf } from '../../arena-protocol/src/slash-presig.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { openArenaIndex } from '../src/arena-index.js';
import { tweakPoint } from '../src/curve.js';
import { censusOfView } from '../src/roster.js';
import { spentHoldsOf, startedIn } from '../src/slash-starts.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const clocks = holdClocksOf(NETWORK_ID_REGTEST), NODE = b32(0x11), OWNER = b32(0x22), KEY = b32(0x33), KEY_HEX = toHex(KEY), VALUE = 1_000_000n;
const panels = { panelA: [1, 2, 3].map((n) => b32(0x40 + n)), panelB: [1, 2, 3].map((n) => b32(0x50 + n)) };
const FIRST = 600, SPENT = 620, HALF_DAY = 43200;
/** Half a day a block: the median time of a block is that of the one five below it, so a hold spent at SPENT is 31 days spent at LAST. */
const LAST = SPENT + CENSUS_KEY_HELD_SEC / HALF_DAY;
const taproot = (n) => fromHex(`5120${toHex(b32(n))}`);
const underKey = slashEscrowOutput({ ...panels, censusKey: KEY, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint }).script;
const underKeyAlone = slashEscrowOutput({ censusKey: KEY, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint }).script;
const leaves = { release: releaseLeaf({ ...panels, holdBlocks: clocks.holdBlocks }), fallback: fallbackLeaf({ censusKey: KEY, fallbackBlocks: clocks.fallbackBlocks }),
  return: returnLeaf({ ownerKey: OWNER, bondMaturity: 700, returnBlocks: clocks.returnBlocks }) };

const txidOf = (raw) => parseTransaction(raw).txid;
const spend = (from, vout, leaf, scripts, { version = 0xc0, value = 1000n } = {}) => serializeSpend({ inputs: [{ txid: txidOf(from), vout, sequence: 0xfffffffd }], outputs: scripts.map((script) => ({ value, script })),
  witnesses: [[new Uint8Array(64), leaf, Uint8Array.from([version, ...b32(9)])]] });
const plain = (n, script = taproot(0x60), value = 5000n) => serializeSpend({ inputs: [{ txid: b32(0xe0), vout: n, sequence: 0xffffffff }], outputs: [{ value, script }], witnesses: [[new Uint8Array(64)]] });
const bondOf = (n, network = 'regtest') => bondTransaction({ nodePubkey: NODE, operatorId: 'op', protocolVersions: [22], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game'], endpoint: 'ws://node', region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
  settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: b32(0), bondVout: 0, bondScriptTemplateVersion: 3, bondMaturityHeight: 700, censusKey: KEY, ownerPubkey: OWNER, payoutPubkey: b32(3), guardianOf: [],
  timestamp: 1788700000000n, guardianCapable: false, guardianEndpoint: '' }, { previousTxid: b32(n), value: Number(VALUE), network });
/** A slash as the chain has it: a bond, its start, and the spend of its hold by `path`, which pays the filer and `left`, `value` each. */
function slash(n, path, left = [], { startVersion = 0xc0, value, network } = {}) {
  const bond = bondOf(n, network), start = spend(bond, 0, slashStartLeaf(NODE, KEY), [taproot(0x70 + n)], { version: startVersion, value: VALUE }), ended = spend(start, 0, leaves[path], [taproot(0x61), ...left], { value });
  return { bond, start, ended };
}
/** The chain with `at` { height: [transactions] }, a plain one in every block, up to `tip`. */
const chain = (at, tip = LAST + 20) => chainOf(Array.from({ length: tip - FIRST + 1 }, (_, i) => ({ transactions: [plain(i), ...(at[FIRST + i] || [])] })), FIRST, { timeOf: (i) => 1_788_700_000 + i * HALF_DAY });
const heldAt = (view, height) => censusKeysHeld(view, { height, network: 'regtest', clocks, tweakPoint })[KEY_HEX] || 0;
const mined = ({ bond, start, ended }, more = {}) => chain({ [FIRST + 1]: [bond], [FIRST + 5]: [start], [SPENT]: [ended], ...more });

test('a hold that left nothing under the key names it for 31 days of median time, to the block, and then the key is retired', () => {
  const view = mined(slash(1, 'release', [taproot(0x62)]));
  assert.deepEqual([SPENT - 1, SPENT, LAST - 1, LAST, LAST + 1].map((h) => heldAt(view, h)), [0, 1, 1, 1, 0], 'before its spend the hold output itself names the key');
  const plan = (named) => censusKeyPlan({ keys: [{ named, heldNow: 7, threshold: 7, totalShares: 10 }] });
  assert.equal(plan(heldAt(view, LAST)).reshare.named, 1, 'and is reshared while it is named');
  assert.deepEqual([plan(heldAt(view, LAST + 1)).reshare, plan(heldAt(view, LAST + 1)).retired.length], [null, 1]);
});

test('an escrow names the key until its last output under it is spent, by whichever leaf the hold was spent', () => {
  for (const [path, script] of [['release', underKey], ['fallback', underKeyAlone]]) {
    const s = slash(1, path, [script]), again = spend(s.ended, 1, leaves.fallback, [taproot(0x63), script]), last = spend(again, 1, leaves.fallback, [taproot(0x64)]);
    const view = mined(s, { [LAST + 3]: [again], [LAST + 7]: [last] });
    assert.deepEqual([LAST, LAST + 1, LAST + 3, LAST + 6, LAST + 7].map((h) => heldAt(view, h)), [1, 1, 1, 1, 0], path);
    assert.equal(heldAt(mined(s, { [SPENT + 1]: [again], [SPENT + 2]: [last] }), LAST), 1, `${path}: emptied early, it is kept the 31 days all the same`);
  }
});

test('nobody but the key and the panels prolongs it: not a payment to the escrow\'s script, not the owner\'s return, not a start no signature was needed for', () => {
  const stranger = { [SPENT + 1]: [plain(1000, underKey), plain(1001, underKeyAlone)] };
  assert.equal(heldAt(mined(slash(1, 'release', [taproot(0x62)]), stranger), LAST + 1), 0, 'a payment from outside');
  assert.equal(heldAt(mined(slash(1, 'return', [underKey, underKeyAlone])), LAST), 1);
  assert.equal(heldAt(mined(slash(1, 'return', [underKey, underKeyAlone])), LAST + 1), 0, 'the owner pays the escrow\'s script out of its own return');
  assert.equal(heldAt(mined(slash(1, 'release', [underKey], { startVersion: 0xc2 })), SPENT), 0, 'a leaf of a version Bitcoin does not run is no start');
});

test('an output below dust does not name the key, nor does any payment of a stranger: 200 sat left, 10,000 sat sent', () => {
  const left = (value) => slash(1, 'release', [underKey], { value });
  assert.deepEqual([200n, 329n, 330n].map((v) => heldAt(mined(left(v)), LAST + 1)), [0, 0, 1]);
  assert.equal(heldAt(mined(left(200n)), LAST), 1, 'the 31 days it has all the same');
  const s = left(1000n), rest = spend(s.ended, 1, leaves.fallback, [taproot(0x63), underKey], { value: 200n });
  assert.deepEqual([LAST + 2, LAST + 3].map((h) => heldAt(mined(s, { [LAST + 3]: [rest] }), h)), [1, 0], 'what a later spend of the escrow left');
  assert.equal(heldAt(mined(left(200n), { [SPENT + 1]: [plain(1000, underKey, 10_000n)] }), LAST + 1), 0);
});

// ---- FROM PROTOCOL 44 ON ----
const nodes = (...lists) => lists.map((versions, i) => ({ pubkey: b32(i + 1), bondSats: 1_000_000n, roles: ['game', 'settlement'], advert: { protocolVersions: versions } }));

test('a census is of 44 where that version is in force over its own entries, on a regtest always', () => {
  const now = [25, 41, 42], next = [...now, 44];
  for (const [entries, of44] of [[nodes(next, next, next, next, now), true], [nodes(next, next, next, now), false], [nodes(now, now, now, now), false], [nodes(now), false], [[], false]]) {
    assert.deepEqual([censusRunsHeld(entries, 'testnet4'), censusRunsHeld(entries, 'regtest')], [of44, true], `${entries.length} nodes`);
  }
  assert.equal(censusRunsHeld(nodes([...SUPPORTED_PROTOCOL_VERSIONS], [...SUPPORTED_PROTOCOL_VERSIONS]), 'testnet4'), false, 'no build lists 44 yet');
});

test('in a census of 44 the key is named 31 days after its hold was spent and retired on day 32; in one below it goes with the hold', () => {
  const view = mined(slash(1, 'release', [taproot(0x62)], { network: 'testnet4' })), day = (n) => SPENT + n * 86400 / HALF_DAY;
  const at = (height, versions) => censusKeysHeld(view, { entries: nodes(versions, versions), height, network: 'testnet4', clocks, tweakPoint });
  assert.deepEqual([1, 31, 32].map((n) => at(day(n), [25, 42, 44])), [{ [KEY_HEX]: 1 }, { [KEY_HEX]: 1 }, {}]);
  assert.deepEqual([1, 31, 32].map((n) => at(day(n), [25, 42])), [{}, {}, {}]);
});

test('two slashes under one key are two, and a chain without one names nothing', () => {
  const a = slash(1, 'release', [underKey]), b = slash(2, 'release', [taproot(0x62)]);
  const view = chain({ [FIRST + 1]: [a.bond, b.bond], [FIRST + 5]: [a.start, b.start], [SPENT]: [a.ended], [SPENT + 4]: [b.ended] });
  assert.deepEqual([SPENT, SPENT + 4, LAST + 4, LAST + 5].map((h) => heldAt(view, h)), [1, 2, 2, 1]);
  assert.deepEqual(censusKeysHeld(chain({}), { height: LAST, network: 'regtest', clocks, tweakPoint }), {});
});

test('each spent hold that still names its key is named by its start, as the census of the start\'s block names that hold: the same txid, that block\'s height; an unspent or retired one is not', () => {
  const a = slash(1, 'release', [underKey]), b = slash(2, 'release', [taproot(0x62)]);
  const view = chain({ [FIRST + 1]: [a.bond, b.bond], [FIRST + 5]: [a.start], [FIRST + 9]: [b.start], [SPENT]: [a.ended], [SPENT + 4]: [b.ended] });
  const spentAt = (height, o = {}) => censusHoldsSpent(view, { height, network: 'regtest', clocks, tweakPoint, ...o });
  const A = { key: KEY_HEX, txid: toHex(txidOf(a.start)), height: FIRST + 5 }, B = { key: KEY_HEX, txid: toHex(txidOf(b.start)), height: FIRST + 9 };
  assert.deepEqual([SPENT - 1, SPENT, SPENT + 4, LAST + 4, LAST + 5].map((h) => spentAt(h)), [[], [A], [A, B], [A, B], [A]], 'the second left nothing under the key and goes after its 31 days');
  for (const [s, named] of [[a, A], [b, B]]) {
    const hold = holdOfStart(chainFactsAt(chainViewOf(view).blocks, named.height), `${toHex(txidOf(s.bond))}:0`, NODE);
    assert.deepEqual([hold.txid, hold.height], [named.txid, named.height], 'what a seat joins the two censuses by');
  }
  assert.deepEqual([keysOfHolds(spentAt(SPENT + 4)), heldAt(view, SPENT + 4)], [{ [KEY_HEX]: 2 }, 2]);
  const t4 = mined(slash(1, 'release', [underKey], { network: 'testnet4' })), on = (versions) => censusHoldsSpent(t4, { entries: nodes(versions, versions), height: SPENT, network: 'testnet4', clocks, tweakPoint }).length;
  assert.deepEqual([censusHoldsSpent(chain({}), { height: LAST, network: 'regtest', clocks, tweakPoint }), on([25, 42, 44]), on([25, 42])], [[], 1, 0], 'none on a chain without a slash, and none in a census below 44');
});

test('a seat takes the named starts under a census key that stands: every start the census of its own block shows started is among them, under an older key too, and a stranger\'s under a key of his own is not', () => {
  const pk = (n) => schnorr.getPublicKey(b32(n)), [older, newer, own] = [0x33, 0x34, 0x35].map(pk), CONF = 6, tip = FIRST + 40;
  const standing = [{ epoch: 0, publicKey: older, height: 0 }, { epoch: 1, publicKey: newer, height: FIRST + 20 }];
  /** A bond of a node of its own under `censusKey`, whose output key is the one its advertisement gives, with its start and the spend of its hold. */
  const slashed = (n, censusKey) => {
    const nodeKey = pk(0x60 + n), ownerKey = pk(0x70 + n), bondMaturity = 760;
    const bond = bondTransaction({ nodePubkey: nodeKey, operatorId: 'op', protocolVersions: [22], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game'], endpoint: 'ws://node', region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
      settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: b32(0), bondVout: 0, bondScriptTemplateVersion: 3, bondMaturityHeight: bondMaturity, censusKey, ownerPubkey: ownerKey, payoutPubkey: b32(3), guardianOf: [],
      timestamp: 1788700000000n, guardianCapable: false, guardianEndpoint: '' },
    { previousTxid: b32(n), value: Number(VALUE), network: 'regtest', outputKey: bond3OutputKey({ nodeKey, ownerKey, censusKey, bondMaturity }, { tweakPoint }).outputKey });
    const start = spend(bond, 0, slashStartLeaf(nodeKey, censusKey), [taproot(0x70 + n)], { value: VALUE });
    return { bond, start, ended: spend(start, 0, leaves.release, [taproot(0x61)]), id: toHex(txidOf(start)) };
  };
  // the first bond names the key that stood when it was made and is not the newest now; the second the newest; the third a key that never stood
  const [first, second, strangers] = [slashed(1, older), slashed(2, newer), slashed(3, own)], startAt = new Map([[first.id, FIRST + 12], [second.id, FIRST + 29], [strangers.id, FIRST + 12]]);
  const view = chain({ [FIRST + 1]: [first.bond, strangers.bond], [FIRST + 12]: [first.start, strangers.start], [FIRST + 15]: [first.ended, strangers.ended], [FIRST + 22]: [second.bond], [FIRST + 29]: [second.start], [FIRST + 32]: [second.ended] }, tip);
  const census = (height, keys = standing) => { const c = censusOfView(view, censusKeyContract({ networkId: NETWORK_ID_REGTEST, network: 'regtest', height, censusConfirmations: CONF }), { standingKeys: keys }); assert.equal(c.ok, true, c.why); return c; };
  const walk = censusHoldsSpent(view, { entries: census(tip).entries, height: tip, network: 'regtest', clocks, tweakPoint });
  assert.deepEqual(walk.map((h) => [h.txid, h.height]).sort(), [...startAt].sort(), 'the walk names all three: it reads no key list');
  const shown = [...startAt].filter(([id, height]) => startedIn(census(height)).some((e) => e.hold.txid === id)).map(([id]) => id), taken = (keys) => spentHoldsOf({ heldStarts: walk }, keys).map((x) => toHex(fromHex(x.start).reverse())).sort();
  assert.deepEqual([shown.sort(), taken(standing)], [[first.id, second.id].sort(), [first.id, second.id].sort()], 'what the census of each start\'s block shows started is what the seat takes, no more and no less');
  assert.deepEqual([taken(standing.slice(0, 1)), startedIn(census(FIRST + 29, standing.slice(0, 1)))], [[first.id], []], 'and a seat that has not read the newer key yet takes what its own census of that block would show');
});

test('a seat that reads its census from its index names the same keys at every height, through each spend of an escrow, two of them in one block', () => {
  const s = slash(1, 'release', [underKey]), again = spend(s.ended, 1, leaves.fallback, [taproot(0x63), underKey]), third = spend(again, 1, leaves.fallback, [underKey]), last = spend(third, 0, leaves.fallback, [taproot(0x64)]);
  const view = mined(s, { [LAST + 3]: [again, third], [LAST + 7]: [last] }), index = openArenaIndex({ network: 'regtest', firstHeight: FIRST });
  view.blocks.forEach((b, i) => assert.equal(index.addBlock(FIRST + i, b).ok, true));
  const tip = FIRST + view.blocks.length - 1, partial = index.viewOf(FIRST, tip);
  for (let h = SPENT - 1; h <= tip; h++) assert.equal(heldAt(partial, h), heldAt(view, h), `height ${h}`);
  assert.deepEqual([heldAt(partial, LAST + 6), heldAt(partial, LAST + 7)], [1, 0]);
  assert.equal(index.range(FIRST, tip).transactions.length, 6, 'the bond and the five that spend on from it, nothing else');
});
