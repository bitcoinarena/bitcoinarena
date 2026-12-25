// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5939 (spec ruling of 2026-12-19): ONE version in force at a height, read from the round census by every rule.
//
// Measured on testnet4 at tip 167174: the round and series door and the duty poster read 42 in force (the round census of the height,
// 81.88 % of its capital listing 42), while the new-round tip floor (#4803), protocol 42's gateway-seating rule (#5109), the served-file
// slash (#5192) and the ballot depth (#5242) read 39 off the chain's own census, which also counts bonds no round is seated from
// (nodes that do not list the version a round census is read at, 73.22 %). One seat applied rounds at 42 and seat rules at 39.
//
// THE FIXTURE is that state on a regtest chain: four large nodes that list every version (42 from the block of the roll on), one that
// stops at 39, and eight small bonds whose nodes list nothing above 20 - seating does not count them, the chain census does, and they
// hold its read back. SAFE: every rule reads what the round door reads, at every height; the bonds seating does not count change nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { chainCensusContract } from '../../arena-protocol/src/census.js';
import { bondMinDefaultSats } from '../../arena-protocol/src/census-median.js';
import { SERVED_FILE_SLASH_VERSION } from '../../arena-protocol/src/served-file.js';
import { chainOf as minedChain } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction, advertUpdateTransaction } from '../../arena-protocol/tools/bond.js';
import { buildRules } from '../../arena-protocol/src/rules.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { censusOfView } from '../src/roster.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { createInForceRead, inForceCensusContract, versionOfCensus, IN_FORCE_READ_VERSION } from '../src/in-force-read.js';
import { keyFor, bondFor } from './curve.js';
import { TALLY, TALLY_CORE_HASH, TALLY_CONFIG_HASH, TALLY_GAME_ID } from './plugins/tally/index.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRET = (n) => new Uint8Array(32).fill(n);
const NET = toHex(NETWORK_ID_REGTEST);
const FIRST = 900000, ROLL = FIRST + 20, TIP = ROLL + 12;   // 42 is listed from ROLL on; the seat's tip floor reads TIP - 6
const upTo = (most) => SUPPORTED_PROTOCOL_VERSIONS.filter((v) => v <= most);
const LARGE = [0x11, 0x12, 0x13, 0x14], STOPS_AT_39 = 0x15, UNDER_FLOOR = 0x16, SMALL = [0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28];

const advertFor = (n, most, over = {}) => ({
  nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: upTo(most),
  hostedGames: [TALLY_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1,
  softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: b32(3), guardianOf: [], timestamp: 1000n, ...over,
});
const bond = (n, most, value, prev) => {
  const a = advertFor(n, most);
  return bondTransaction(a, { previousTxid: b32(prev), previousVout: 0, outputKey: bondFor(keyFor(n)), value, signature: schnorr.sign(advertId(a), SECRET(n)) });
};
/** The chain: `small` whether the bonds seating does not count are on it. */
function chain({ small = true } = {}) {
  const at = {};
  const large = LARGE.map((n) => bond(n, 41, 600000, n));
  at[FIRST + 2] = [...large, bond(STOPS_AT_39, 39, 200000, STOPS_AT_39)];
  // what the round census counts and the chain census does not: an output under the default bond_min (no floor of the round census's own)
  at[FIRST + 3] = [bond(UNDER_FLOOR, 41, 30000, UNDER_FLOOR)];
  // what the chain census counts and the round census does not: bonds of nodes that list nothing above 20
  if (small) at[FIRST + 4] = SMALL.map((n) => bond(n, 20, 100000, n));
  // THE ROLL: the four large nodes list 42 from this block on
  at[ROLL] = LARGE.map((n, i) => {
    const upd = advertFor(n, 42, { timestamp: 5000n });
    return advertUpdateTransaction(upd, { bondTxid: parseTransaction(large[i]).txid, bondVout: 0, signature: schnorr.sign(advertId(upd), SECRET(n)), previousTxid: b32(0xd0 + i) });
  });
  const blocks = []; for (let h = FIRST; h <= TIP; h++) blocks.push({ transactions: at[h] || [] });
  return minedChain(blocks, FIRST);
}
const viewTo = (view, h) => ({ ...view, blocks: view.blocks.slice(0, h - view.firstHeight + 1) });
// the two censuses a seat read: the chain's own (main.js chainRead) and the round census (in-force-read.js)
const chainEntries = (view, h) => { const c = censusOfView(viewTo(view, h), chainCensusContract({ networkId: NETWORK_ID_REGTEST, height: h, bondMinSats: BigInt(bondMinDefaultSats('regtest')) })); return c.ok ? c.entries : null; };
const roundEntries = (view, h) => { const c = censusOfView(viewTo(view, h), inForceCensusContract({ networkId: NETWORK_ID_REGTEST, height: h })); return c.ok ? c.entries : null; };
const sumOf = (entries) => entries.reduce((s, e) => s + BigInt(e.bondSats), 0n);
const HEIGHTS = [ROLL - 2, ROLL - 1, ROLL, ROLL + 1, TIP - 6, TIP];

const contract = (protocolVersion, censusHeight) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TALLY_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2, gameId: TALLY_GAME_ID,
  simCoreHash: TALLY_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 600, startDeadlineTicks: 300, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], protocolVersion,
  rules: buildRules({ claimWindowDays: 1, bondMinGameVerifySats: 50000n, bondMinSettlementSats: 50000n }),
});

/** A seat on that chain as main.js wires it: the chain's own census and the round census, each read counted. */
async function seat(view, { tip = TIP } = {}) {
  const reads = { chain: [], round: [] };
  const node = await serve(openStore(), { plugins: [TALLY], port: 0, funded: () => true, chain: 'bitcoin-regtest', chainTip: async () => tip, chainFor: () => view,
    ballot: { censusEntriesAt: async (_net, h) => { reads.chain.push(h); return chainEntries(view, h); },
      roundCensusEntriesAt: async (_net, h) => { reads.round.push(h); return roundEntries(view, h); } } });
  return { node, reads, v: node.versionInForce };
}

test('#5939 the fixture: the chain census counts bonds seating does not, and its read of the version in force stays behind the round census', () => {
  const view = chain();
  const c = chainEntries(view, TIP), r = roundEntries(view, TIP);
  assert.ok(c && r, 'both censuses derive');
  const facts = { chain: { entries: c.length, sat: String(sumOf(c)), version: versionOfCensus(c, NETWORK_ID_REGTEST) }, round: { entries: r.length, sat: String(sumOf(r)), version: versionOfCensus(r, NETWORK_ID_REGTEST) } };
  console.log(`  MEASURED #5939 at ${TIP}: ${JSON.stringify(facts)}`);
  assert.equal(sumOf(c), 3400000n, 'chain census: 4 x 600,000 + 200,000 + 8 x 100,000 (the 30,000 bond is under its floor)');
  assert.equal(sumOf(r), 2630000n, 'round census: 4 x 600,000 + 200,000 + 30,000 (no floor of its own; the eight nodes do not list the version it is read at)');
  assert.equal(facts.chain.version, 20, 'the old chain read: 42 is listed by 70.5 % of its capital, 39 by 76.4 %, only 20 passes');
  assert.equal(facts.round.version, 42, 'the round read: 42 is listed by 91.2 %');
  assert.equal(versionOfCensus(roundEntries(view, ROLL - 1), NETWORK_ID_REGTEST), 41, 'one block before the roll the round census reads 41');
  assert.equal(versionOfCensus(chainEntries(view, ROLL - 1), NETWORK_ID_REGTEST), 20);
  assert.equal(inForceCensusContract({ networkId: NETWORK_ID_REGTEST, height: TIP }).protocolVersion, IN_FORCE_READ_VERSION);
});

test('#5939 at every height the round door and the rules of no round read the same version in force', async () => {
  const s = await seat(chain());
  try {
    const rows = [];
    for (const h of HEIGHTS) {
      const door = s.v.ofRound(contract(41, h), h);
      const rule = await s.v.atHeight(h);
      await s.v.atTip({ networkId: NETWORK_ID_REGTEST }, h); await new Promise((r) => setTimeout(r, 5));   // the last answer stands while a new height is read
      const tip = await s.v.atTip({ networkId: NETWORK_ID_REGTEST }, h);
      rows.push({ h, door, rule, tip });
    }
    console.log(`  MEASURED #5939: ${JSON.stringify(rows)}`);
    for (const r of rows) {
      const want = r.h >= ROLL ? 42 : 41;
      assert.equal(r.door, want, `the round door at ${r.h}`);
      assert.equal(r.rule, r.door, `at ${r.h} a rule of no round reads ${r.rule}, the round door ${r.door}`);
      assert.equal(r.tip, r.door, `at ${r.h} the tip floor's read is ${r.tip}, the round door's ${r.door}`);
    }
    assert.deepEqual(s.reads.chain, [], 'the chain census with its own floor decides no version');
  } finally { await s.node.close(); }
});

test('#5939 the new-round tip floor follows the round read: a round written at 41 is refused once 42 is in force at the tip', async () => {
  const s = await seat(chain());
  try {
    // its census height is written back before the roll (41 in force there: the written-version floor takes it), the seat's tip is past it
    const backdated = contract(41, ROLL - 1);
    const t = await s.v.tipFloor(backdated);
    console.log(`  MEASURED #5939 tip floor at tip ${TIP}: ${JSON.stringify(t)}`);
    assert.ok(t, 'a v41 round passed the tip floor with 42 in force at the round census of the tip');
    assert.equal(t.status, 409);
    assert.match(t.why, new RegExp(`the version in force at this seat's chain tip \\(height ${TIP - 6}\\) is 42`));
    assert.equal(await s.v.tipFloor(contract(42, ROLL - 1)), null, 'a round at 42 is not refused');
    // and over the door itself
    const r = await fetch(`http://127.0.0.1:${s.node.port}/round`, { method: 'POST', body: (await import('../../arena-protocol/src/contracts.js')).encodeRoundContract(backdated) });
    const said = Buffer.from(await r.arrayBuffer()).toString('utf8').slice(0, 240);
    console.log(`  MEASURED #5939 POST /round v41 census ${ROLL - 1}: ${r.status} ${said}`);
    assert.equal(r.status, 409);
    assert.match(said, new RegExp(`the version in force at this seat's chain tip \\(height ${TIP - 6}\\) is 42`));
  } finally { await s.node.close(); }
  // and a seat whose tip floor still reads a height before the roll takes it
  const early = await seat(chain(), { tip: ROLL + 5 });
  try { assert.equal(await early.v.tipFloor(contract(41, ROLL - 2)), null, 'tip - 6 is before the roll: 41 is in force there'); } finally { await early.node.close(); }
});

test('#5939 protocol 42\'s gateway-seating rule switches at the height the round census has 42 in force', async () => {
  const s = await seat(chain());
  try {
    const before = await s.v.gatewayLnProofAt(ROLL - 1), from = await s.v.gatewayLnProofAt(ROLL), later = await s.v.gatewayLnProofAt(TIP);
    console.log(`  MEASURED #5939 Lightning-key proof required: ${ROLL - 1} ${before}, ${ROLL} ${from}, ${TIP} ${later}`);
    assert.equal(before, false, 'an epoch that begins before the roll: 41, no proof required');
    assert.equal(from, true, 'an epoch that begins where the round census has 42 in force requires the proof');
    assert.equal(later, true);
  } finally { await s.node.close(); }
});

test('#5939 the served-file slash is armed by the round read', async () => {
  assert.equal(SERVED_FILE_SLASH_VERSION, 42);
  const s = await seat(chain());
  try {
    const now = await s.v.servedFileNow(), slashes = await s.v.servedFileSlashesNow();
    console.log(`  MEASURED #5939 served file at tip ${TIP}: version ${now}, ${JSON.stringify(slashes)}`);
    assert.equal(now, 42, 'the version the served-file rule reads at the tip');
    assert.equal(slashes.slash, true);
  } finally { await s.node.close(); }
  const early = await seat(chain(), { tip: ROLL + 5 });
  try { assert.equal((await early.v.servedFileSlashesNow()).slash, false, 'before 42 is in force at the tip floor the offence is recorded, not slashed'); } finally { await early.node.close(); }
});

test('#5939 the ballot depth reads the version in force at a proposal\'s publication from the round census', async () => {
  const s = await seat(chain());
  try {
    const before = await s.v.ballotDepthAt(NET, ROLL - 1), at = await s.v.ballotDepthAt(NET, ROLL);
    console.log(`  MEASURED #5939 ballot depth version: ${ROLL - 1} ${before}, ${ROLL} ${at}`);
    assert.equal(before, 41);
    assert.equal(at, 42);
    assert.deepEqual(s.reads.chain, [], 'not from the chain census');
  } finally { await s.node.close(); }
});

test('#5939 a bond the round census does not count changes no read', async () => {
  const withSmall = await seat(chain({ small: true })), without = await seat(chain({ small: false }));
  try {
    for (const h of HEIGHTS) {
      const a = { door: withSmall.v.ofRound(contract(41, h), h), rule: await withSmall.v.atHeight(h), ballot: await withSmall.v.ballotDepthAt(NET, h), ln: await withSmall.v.gatewayLnProofAt(h) };
      const b = { door: without.v.ofRound(contract(41, h), h), rule: await without.v.atHeight(h), ballot: await without.v.ballotDepthAt(NET, h), ln: await without.v.gatewayLnProofAt(h) };
      assert.deepEqual(a, b, `at ${h} the eight small bonds moved a read: ${JSON.stringify(a)} with them, ${JSON.stringify(b)} without`);
      assert.equal(a.rule, h >= ROLL ? 42 : 41);
    }
  } finally { await withSmall.node.close(); await without.node.close(); }
});

test('#5939 a height is read once and kept; at the tip the last answer stands while the next height is read, a first read answers pending', async () => {
  const s = await seat(chain());
  try {
    for (let i = 0; i < 3; i++) { await s.v.atHeight(ROLL); await s.v.gatewayLnProofAt(ROLL); await s.v.ballotDepthAt(NET, ROLL + 1); }
    assert.deepEqual(s.reads.round, [ROLL, ROLL + 1], `each height read once: ${s.reads.round}`);
  } finally { await s.node.close(); }
  // the read itself, with a census that takes its time
  let release = null; const asked = [];
  const view = chain();
  const read = createInForceRead({ netHex: () => NET, pendingMs: 30,
    heightCensus: (_net, h) => { asked.push(h); return h === ROLL + 1 ? new Promise((r) => { release = () => r(roundEntries(view, h)); }) : roundEntries(view, h); } });
  assert.equal(await read.atTip({ networkId: NETWORK_ID_REGTEST }, ROLL - 1), 41);
  assert.equal(await read.atTip({ networkId: NETWORK_ID_REGTEST }, ROLL + 1), 41, 'while the next height is read the last answer stands');
  release(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(await read.atTip({ networkId: NETWORK_ID_REGTEST }, ROLL + 1), 42);
  assert.deepEqual(asked, [ROLL - 1, ROLL + 1], 'one read per height');
  const slow = createInForceRead({ netHex: () => NET, pendingMs: 30, heightCensus: () => new Promise(() => {}) });
  assert.deepEqual(await slow.atTip({ networkId: NETWORK_ID_REGTEST }, ROLL), { pending: true }, 'a first read not answered in time is pending, never a guess');
  assert.equal(await createInForceRead({ netHex: () => NET }).atHeight(ROLL), null, 'no chain census to read: not known');
  assert.equal(await createInForceRead({ netHex: () => NET, heightCensus: async () => null }).forBallot(NET, ROLL), undefined, 'a census that cannot be read yet is not a version');
});
