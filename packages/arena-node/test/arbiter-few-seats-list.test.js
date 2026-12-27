// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6136: the arbitration service waits for an entry few seats list only where that entry could change the result, as a seat's table does,
// and for too few answers. Also which addresses it asks, whose answers count towards a majority, and how it reads a halt record.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { b32 } from './window-fixture.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeEntryContract, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { auditEligible } from '../../arena-protocol/src/auditor.js';
import { checkAddressAnnouncement, newerAnnouncement, endpointOf, dialEntryOf } from '../../arena-protocol/src/address-announcement.js';
import { peerEndpointRefusal } from '../src/address-book.js';
import { parseRoutes, routed } from '../src/fetch-routes.js';
import * as arbiter from '../src/arbiter.js';
import { TOOL, w, rows, players, listing, doubled, puppet, contract, honestRows, json, service, pooled, dishonest, honest, madeUp, fileMoreProofs } from './arbiter-seats-service.js';

before(fileMoreProofs);

test('an entry few seats list that could change the result is waited for, and the log says why it could', { concurrency: true, timeout: 120000 }, async (t) => {
  const side = [];   // side by side (kanban #7727): `pooled` holds them to six runs of the service at once
  const bare = { ...rows.C, results: [], finals: [] };
  const ask = (holds, lacks, handled) => pooled(() => service(Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i, { rows: () => (i < 2 ? holds : lacks) }])), { handled }));
  side.push(t.test('it has a run five signed', async () => {
    const run = { ...rows.A2, finals: [] };
    const got = await ask([...honestRows(), run], honestRows());
    assert.match(got.why || JSON.stringify(got), new RegExp(`entry ${run.id.slice(0, 16)}: 2 seats list it, 4 are needed.*; it could matter: it has a run`));
  }));
  side.push(t.test('the table is another one with it', async () => {
    const got = await ask([rows.A, rows.B, bare], [rows.A, rows.B]);
    assert.match(got.why || JSON.stringify(got), new RegExp(`entry ${bare.id.slice(0, 16)}: 2 seats list it.*; it could matter: the table is another one`));
  }));
  side.push(t.test('it has a run, after a slash of the round corrected the false run', async () => {
    const earlier = { round: toHex(w.rid), posted: 'ab'.repeat(32), done: true, settled: true, players: [], truth: [{ key: toHex(decodeEntryContract(fromHex(rows.C.entry)).playerPubkey), outcome: 'FAILED', score: 0 }] };
    const run = { ...rows.A2, finals: [] };
    const got = await ask([...honestRows(), run], honestRows(), { ['00'.repeat(32)]: earlier });
    assert.match(got.why || JSON.stringify(got), new RegExp(`entry ${run.id.slice(0, 16)}: 2 seats list it.*; it could matter: it has a run \\(${run.id.slice(0, 16)}\\)`));
  }));
  // the log names every entry the wait is for, not the one its first words are about
  const names = (why, reason, ids) => { const said = why.split('; it could matter: ')[1] || why; assert.ok(said.startsWith(reason), why); for (const id of ids) assert.ok(said.includes(id.slice(0, 16)), why); };
  side.push(t.test('two have a run', async () => {
    const two = [{ ...rows.A2, finals: [] }, { ...rows.D, finals: [] }];
    const got = await ask([...honestRows(), ...two], honestRows());
    names(got.why || JSON.stringify(got), 'it has a run', two.map((x) => x.id));
  }));
  side.push(t.test('the table is another one with two', async () => {
    const two = [bare, { ...madeUp(rows.C, 6), results: [] }];
    const got = await ask([rows.A, rows.B, ...two], [rows.A, rows.B]);
    names(got.why || JSON.stringify(got), 'the table is another one', two.map((x) => x.id));
  }));
  await Promise.all(side);
});

test('of a winner\'s two entries with a run, the payout names the one a seat\'s table names', { timeout: 120000 }, async () => {
  const got = await pooled(() => service(dishonest(7, { rows: (r) => [...r, rows.A2] })));
  const row = got.kept?.players.map((p) => JSON.parse(p)).find((p) => players[p.key] === 'A');
  assert.equal(row?.entry, rows.A.id, got.why || JSON.stringify(got));
});

test('a second entry of the winner that has no run changes nothing, although its id sorts first', { timeout: 120000 }, async () => {
  let second;
  for (let n = 1; !second || second.id > rows.C.id; n++) second = { ...madeUp(rows.C, n), results: [] };
  const want = await honest();
  const got = await pooled(() => service(dishonest(7, { rows: (r) => [...r, second] })));
  assert.deepEqual(got, want);
});

test('a round every node answers with no entry is said by name and waits as with one seat\'s empty list; one silent node, and it is too few', { concurrency: true, timeout: 120000 }, async (t) => {
  const none = dishonest(7, { rows: () => [] });
  await t.test('all seven answer and none lists an entry', async () => {
    const got = await pooled(() => service(none));
    assert.match(got.why || JSON.stringify(got), /every node drawn for the round answers and none lists an entry: that proof names a player the round has no entry for/);
  });
  await t.test('six answer so and one is silent', async () => {
    const got = await pooled(() => service({ ...none, 6: { audit: [503, ''] } }));
    assert.match(got.why || JSON.stringify(got), /0 of the round's seats answer with its entries, 4 are needed/);
  });
});

test('a proof whose bond is spent already is closed with no node answering', { timeout: 120000 }, async () => {
  const got = await pooled(() => service(dishonest(7, { audit: [503, ''] }), { spent: true }));
  assert.equal(got.closed, 'the bond is spent already');
});

test('too few seats answer: the service waits and says how many are missing', { concurrency: true, timeout: 120000 }, async (t) => {
  const side = [];   // side by side (kanban #7727): `pooled` holds them to six runs of the service at once
  const silent = (f) => dishonest(f, { audit: [503, ''] });
  side.push(t.test('three of seven answer', async () => {
    const got = await pooled(() => service(silent(4)));
    assert.match(got.why || JSON.stringify(got), /3 of the round's seats answer with its entries, 4 are needed/);
  }));
  side.push(t.test('nobody answers', async () => {
    const got = await pooled(() => service(silent(7)));
    assert.match(got.why || JSON.stringify(got), /0 of the round's seats answer with its entries, 4 are needed/);
  }));
  side.push(t.test('three answer, one of them listed at three more addresses', async () => {
    const aliases = ([first]) => ['localhost', '127.1', '[::ffff:127.0.0.1]'].map((host) => first.replace('127.0.0.1', host));
    const got = await pooled(() => service(silent(4), { aliases }));
    assert.match(got.why || JSON.stringify(got), /3 of the round's seats answer with its entries, 4 are needed/);
  }));
  side.push(t.test('nobody is announced: only the node whose census address answers is heard', async () => {
    const got = await pooled(() => service(dishonest(7, { announcements: json({ announcements: [] }) })));
    assert.match(got.why || JSON.stringify(got), /1 of the round's seats answer with its entries, 4 are needed/);
  }));
  side.push(t.test('one seat answers, with entries it made up', async () => {
    const got = await pooled(() => service({ ...silent(7), 0: { rows: (r) => [...r, madeUp(rows.A, 2)] } }));
    assert.match(got.why || JSON.stringify(got), /1 of the round's seats answer with its entries, 4 are needed/);
  }));
  await Promise.all(side);
});

test('an offence that pays no player does not wait for an entry few seats list, until an earlier correction of the round makes it pay', { concurrency: true, timeout: 120000 }, async (t) => {
  const lie = { rows: (r) => [...r, madeUp(rows.A, 2)] };
  const ask = (handled) => pooled(() => service({ 0: lie }, { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled, handled }));
  await t.test('no node answers how the round settled: it is posted all the same', async () => {
    const got = await pooled(() => service(dishonest(7, { audit: [503, ''] }), { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled }));
    assert.deepEqual([got.paid, got.kept?.offence], [{}, 'TWO_RESULTS'], got.why);
  });
  await t.test('two results of one signer: its bond goes to the reserves', async () => {
    const got = await ask({});
    assert.deepEqual([got.paid, got.kept?.offence], [{}, 'TWO_RESULTS'], got.why);
  });
  await t.test('the same, its entry listed as an object by the seat heard first', async () => {
    const got = await pooled(() => service({ 0: { slashes: json({ doubleSlashes: [{ ...listing, proof: doubled, entry: { toString: 1, valueOf: 1 } }] }) } },
      { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled }));
    assert.deepEqual([got.paid, got.kept?.offence, got.kept?.entry], [{}, 'TWO_RESULTS', null], got.why);
  });
  const corrected = () => ({ ['00'.repeat(32)]: { round: toHex(w.rid), posted: 'ab'.repeat(32), done: true, settled: true, players: [], truth: [{ key: toHex(decodeEntryContract(fromHex(rows.B.entry)).playerPubkey), outcome: 'DELIVERED', score: contract.minScore + 2000 }] } });
  await t.test('after a correction it pays, and the made-up entry changes nothing', async () => {
    const [got, want] = [await ask(corrected()), await pooled(() => service({}, { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled, handled: corrected() }))];
    assert.ok(want.paid?.B > 0, JSON.stringify(want));
    assert.deepEqual(got.paid, want.paid, got.why);
  });
  await t.test('after a correction an entry with a run is waited for, and no table takes it in', async () => {
    const run = { ...rows.A2, finals: [] };
    const got = await pooled(() => service({ 0: { rows: (r) => [...r, run] } }, { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled, handled: corrected() }));
    assert.match(got.why || JSON.stringify(got), /1 seats list it, 4 are needed.*; it could matter: it has a run/);
  });
});

test('an offence that pays no player is posted although its node made a proof for a puppet player, which waits', { concurrency: true, timeout: 120000 }, async (t) => {
  const waiting = { ...listing, proof: puppet }, pair = { ...listing, proof: doubled };
  await t.test('the puppet proof is judged and waits', async () => {
    const got = await pooled(() => service({}, { slashes: { slashes: [waiting] }, name: puppet }));
    assert.match(got.why || JSON.stringify(got), /names a player the round has no entry for/);
  });
  await t.test('one seat lists it beside the two results', async () => {
    const lie = { slashes: json({ slashes: [waiting], doubleSlashes: [pair] }) };
    const got = await pooled(() => service({ 0: lie }, { slashes: { doubleSlashes: [pair] }, name: doubled }));
    assert.deepEqual([got.paid, got.kept?.offence], [{}, 'TWO_RESULTS'], got.why);
  });
});

// THE READING ALONE, cut from the service, for a draw the seven-node census cannot make: nine drawn, seven seated. An AUDIT's proof, whose
// round is read before the judge
const source = readFileSync(TOOL, 'utf8');
const reading = source.slice(source.indexOf('async function announcedFor('), source.indexOf('// WHERE A SLASH\'S RESERVES MAY GO'));
/** `handle` over nine drawn nodes, the last two reserves with no entry; `answers(i)` node i's /audit-run entries, null none. */
async function judged(kind, answers, { endpoint = (i) => `ws://node${i}`, accused = 0, over = {} } = {}) {
  const secrets = Array.from({ length: 9 }, (_, i) => b32(0x40 + i)), keys = secrets.map((s) => schnorr.getPublicKey(s));
  const census = keys.map((pubkey, i) => ({ pubkey, nodeSigned: false, roles: ['audit'], bondSats: 100000n, operatorId: `o${i}`, txid: b32(i), vout: 0, advert: { endpoint: endpoint(i) } }));
  const { rid } = w, asked = [];
  let eligible = null;
  const env = { ...arbiter, toHex, fromHex, decodeFraudProof: () => ({ evidence: null, contract: null, entry: new Uint8Array(0), bundle: null }), fraudProofHash: () => b32(1),
    readEvidence: () => ({ kind, proof: { nodePubkey: keys[accused], roundId: rid, entryId: b32(2), playerPubkey: b32(3) } }), decodeRoundContract: () => ({ ...contract, censusRoot: b32(4) }), roundIdOf: () => rid,
    decodeEntryContract, entryIdOf: entryId, seats: ['http://configured'], network: 'regtest', verifySig: () => false, checkAddressAnnouncement, newerAnnouncement, endpointOf, dialEntryOf, peerEndpointRefusal,
    get: async (url) => {
      if (url.endsWith('/address-announcements')) return { announcements: [] };
      if (url.includes('/slash/')) return new Uint8Array(1);
      throw new Error(`nothing at ${url}`);
    },
    auditRunFetch: () => async (url) => {
      asked.push(url.split('?')[0]);
      const entries = answers(Number(/node(\d)/.exec(url)[1]));
      if (!entries) throw new Error('no answer');
      return { ok: true, json: async () => ({ entries }) };
    },
    parseRoutes, routed, contractCheck: { check: async () => ({ ok: true }) }, env: {}, fetch: null, state: { handled: {} }, keep: () => {},
    censusAt: async () => ({ ok: true, root: b32(4), entries: census, tip: 10, view: { blocks: [], firstHeight: 0 } }), blocksOver: async () => ({ blocks: [], firstHeight: 0 }), headersFrom: async () => ({ headers: [], firstHeight: 0 }), MAX_HEADERS: 1, rpc: async () => ({ value: 0.001, scriptPubKey: { hex: '00' } }), LOOKBACK: 1, cache: null,
    beaconFromChain: () => ({ ok: true, hash: b32(5) }), committeeSeedFromBeacon: () => ({ ok: true, seed: b32(5) }), drawCommittee: () => census, slotsForRole: () => 7,
    coreForRound: () => null, hostedPlugins: () => [], hostedApps: async () => [], windowsOf: () => ({ finalAfterMs: 0 }), auditEligible, auditVrf: null,
    judgeProof: async () => ({ slashed: false, why: 'judged' }),
    judgeAuditProof: async (x) => { eligible = x.eligible; return { slashed: false, why: 'judged' }; }, ...over };
  const handle = new Function(...Object.keys(env), `${reading}\nreturn handle;`)(...Object.values(env));
  const got = await handle(toHex(b32(1)), new Map([['http://configured', { entry: '' }]])).catch((e) => ({ why: e.message }));
  return { why: got.why, asked: asked.sort(), eligible: eligible && [...eligible.keys()], keys: keys.map(toHex) };
}
const audited = () => [rows.A, rows.B, rows.C];

test('reserves are asked and hold nothing: a majority is of the seven seated, not the nine drawn', async () => {
  const some = (i) => (i >= 7 ? [] : i >= 4 ? null : audited());
  const got = await judged('audit', some);
  assert.equal(got.asked.length, 9);
  assert.doesNotMatch(got.why, /are needed/);
});

test('an address is asked as the census writes it, less a guardian path; one with a deeper path is not asked', async () => {
  const got = await judged('audit', () => null, { endpoint: (i) => (i === 0 ? 'wss://node0/guardian' : i === 1 ? 'ws://node1/a/b' : `ws://node${i}/`) });
  assert.deepEqual(got.asked, ['https://node0/audit-run', ...[2, 3, 4, 5, 6, 7, 8].map((i) => `http://node${i}/audit-run`)].sort());
});

test('an entry one seat makes up for the accused auditor does not take it out of the eligible set', async () => {
  const accused = 8, keyOf = schnorr.getPublicKey(b32(0x40 + accused));
  const own = { ...decodeEntryContract(fromHex(rows.A.entry)), playerPubkey: keyOf };
  const made = { id: toHex(entryId(own)), entry: toHex(encodeEntryContract(own)), results: [], reruns: [], finals: [] };
  const got = await judged('audit', (i) => (i >= 7 ? [] : i === 0 ? [...audited(), made] : audited()), { accused });
  assert.equal(got.why, 'not slashed: judged');
  assert.ok(got.eligible.includes(toHex(keyOf)));
});

test('an empty list from every node after an earlier correction of the round is waited on: no slash is built', async () => {
  let built = false;
  const earlier = { round: toHex(w.rid), posted: 'ab'.repeat(32), players: [], truth: [{ key: '11'.repeat(32), outcome: 'FAILED', score: 0 }] };
  // a false table, the offence that needs no entry: with none listed its slash would pay nobody
  const got = await judged('result', () => [], { over: { state: { handled: { earlier } }, judgeProof: async () => ({ slashed: true, offence: 'TABLE_IS_NOT_F' }),
    payoutRuleOfRound: () => ({ ok: true }), set: {}, PATH_B_FEE_SATS: 1n, buildSlash: () => { built = true; return { ok: false, why: 'built' }; } } });
  assert.deepEqual([built, /an earlier proof of the round corrected one/.test(got.why)], [false, true], got.why);
});

test('a halt record is read with guardian keys whose invite is held to its signers', async () => {
  const source = readFileSync(TOOL, 'utf8'), from = source.indexOf('async function verifyHalt('), body = source.slice(from, source.indexOf('\n}\n', from) + 2);
  const asked = [], signs = /^const (verifySig) = .*$/m.exec(source)[0];
  const env = { splitSignedRecord: () => ({ record: { height: 7 } }), recordInviteSource: (bytes, verify) => ({ bytes, verify }), guardianKeysFor: async (_fid, sources) => { asked.push(...sources); return null; }, schnorr };
  const verifyHalt = new Function(...Object.keys(env), `${signs}\n${body}\nreturn verifyHalt;`)(...Object.values(env));
  assert.match((await verifyHalt('ab', new Uint8Array(1))).why, /holds no guardian keys/);
  assert.equal(asked[0].verify(new Uint8Array(64), new Uint8Array(32), new Uint8Array(32)), false);
});

test('the games are checked once, and again while one could not be loaded (kanban #7727)', async () => {
  const source = readFileSync(TOOL, 'utf8'), from = source.indexOf('async function hostedApps('), body = source.slice(from, source.indexOf('\n}\n', from) + 2);
  let checks = 0;
  const answers = [() => { throw new Error('no game loaded'); }, () => ({ refused: ['one game'] }), () => ({ refused: [] })];
  const env = { loadApps: async () => [], hostedPlugins: () => answers[Math.min(checks++, 2)]() };
  const hostedApps = new Function(...Object.keys(env), `let hosted = null;\n${body}\nreturn hostedApps;`)(...Object.values(env));
  await assert.rejects(hostedApps(), /no game loaded/);
  assert.deepEqual((await hostedApps()).refused, ['one game']);
  const clean = await hostedApps();
  assert.deepEqual(clean.refused, []);
  assert.equal(await hostedApps(), clean);
  assert.equal(checks, 3);
});
