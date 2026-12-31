// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SECOND LOCK WITH THE SAME CONTRACT ID (kanban #7819). Every field of a player's lock is public, and a return is a signature over the contract id alone, so a
// lock anybody made with those fields (a twin) shares its return with the player's own. What the seats keep of a twin decides nothing: only a return that is
// begun shuts the locks with its id out, and only the key the lock goes back to can ask for one. A row is a player of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, openLockRound } from './lock-round-fixture.js';
import { feldmanGroup } from '../src/curve.js';
import { rand, b32, secretScalar, LOSER } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { at, heldBackPort, arenaFields, post, enter, handBack, keyPair, returnSig, askBack, keptId } from './refused-lock-fixture.js';
import { commitAsk, shareAsk } from './seat-ask.js';
import { encodeCommitments } from '../src/pool-wire.js';
import { verifyStakeLock } from '../src/stake-lock-signer-node.js';
import { pruneTranscripts, pruneUnusedRounds } from '../src/transcript-prune.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { MARKET } from './plugins/market/index.js';

const js = (f) => JSON.stringify(lockFieldsToJson(f)), STAKE = 0, FEE = 1;
const good = async (asked) => { const got = await asked; assert.equal(got[0], 201, got[1]); return got; };
const deal = async (w, preimage, key) => {
  const e = rand(32), dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed, curve: feldmanGroup });
  assert.equal(dealt.ok, true, dealt.why);
  return dealt.handout;
};

/** Two seats' open round R, which `turn.away(true)` closes to new entries only, and an older round O of the same seats they refuse while `turn.old`. */
async function seats(protocolVersion) {
  const { port, arenaLocks } = heldBackPort(), round = { protocolVersion }, turn = { old: false, away: false };
  let O = null;
  const R = await lockRound({ port, round, leadMs: 600000, serveOpts: { entryCloseGraceMs: 15000, refusedFor: (c) => (turn.old && O && toHex(roundId(c)) === toHex(O.rid) ? 'test: refused' : null) } });
  O = await openLockRound(R, { round, endMs: R.endMs - 8000 });
  for (const d of R.nodes) { const read = d.roster.publishedBelowBeacon.bind(d.roster);
    d.roster.publishedBelowBeacon = (id, c) => (turn.away && toHex(id) === toHex(R.rid) ? { ok: false, late: true, why: 'test: published after its beacon' } : read(id, c)); }
  skipTo(Math.max(Number(R.c.committeeTimeMs), Number(O.c.committeeTimeMs)) + 20);
  const arena = protocolVersion === 40, put = (o, f) => (arena ? arenaLocks.set(at(o), f) : port.put(o, f));
  /** A player who locked for R: its handout at both seats, no entry anywhere; `twin(which)` a stranger's lock with the very fields of one of its two. */
  const player = async () => {
    const { key, secret } = keyPair();
    const p = await lockAndPlay(R, { name: 'p', key, worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] }, { noMarks: true, unreached: [0, 1] });
    const fee = { ...p.fields, paymentImage: { kind: 'hash', bytes: sha256(p.entry.feePreimage) }, amountMsat: p.entry.feeMsat };
    p.secret = secret;
    p.locks = [[p.outpoint, p.fields], [p.feeOutpoint, fee]].map(([outpoint, f]) => ({ outpoint, fields: arena ? arenaFields(R, f) : f }));
    for (const l of p.locks) await put(l.outpoint, l.fields);
    p.twin = async (which) => { const l = { outpoint: { txid: rand(32), outIdx: 0n }, fields: p.locks[which].fields }; await put(l.outpoint, l.fields); return l; };
    for (const d of R.nodes) await good(post(d, '/handout', p.handoutBytes));
    return p;
  };
  const own = async (p) => { for (const d of R.nodes) { await good(enter(d, p.entry, p.session)); await good(post(d, `/lock-claim?entry=${toHex(p.eid)}`, schnorr.sign(lockClaimDigest(p.eid), p.preimage))); } };
  const give = (p, which, eid = p.eid, l = p.locks[which], to = R.nodes) => Promise.all(to.map((d) => post(d, `/${which === STAKE ? 'lock' : 'fee-lock'}?entry=${toHex(eid)}`, js(l.fields))));
  /** The player's two locks handed over: counted at every seat, or what the seats said. */
  const counted = async (p) => { const got = [...await give(p, STAKE), ...await give(p, FEE)]; return R.nodes.every((d) => d.round.stakeSeen(p.eid)) || got.map(([s, text]) => (s <= 201 ? s : `${s} ${text}`)); };
  /** Handed to the return door of both seats by whoever: the id it is kept under. */
  const note = async (w, l) => { const got = await Promise.all(w.nodes.map((d) => handBack(d, w, l.outpoint, l.fields))); assert.deepEqual(got.map(([s]) => s), w.nodes.map(() => 201), got.join('\n')); return keptId(got[0]); };
  /** A copy of the player's entry under a stranger's own session key and handout, its id the lower one: `over` names the twin. */
  const copy = async (p, over) => {
    const handout = await deal(R, p.preimage, p.entry.playerPubkey); let session, entry;
    do { session = ed25519.utils.randomSecretKey(); entry = { ...p.entry, vssSharesRef: handoutId(handout), sessionPubkey: ed25519.getPublicKey(session), ...over }; } while (toHex(entryId(entry)) >= toHex(p.eid));
    for (const d of R.nodes) { await good(post(d, '/handout', encodeHandout(handout))); await good(enter(d, entry, session)); }
    return entryId(entry);
  };
  return { R, O, turn, arena, put, player, own, give, counted, note, copy };
}
const begun = (w, l) => w.nodes.filter((d) => (d.round.lockFate(at(l.outpoint)) || {}).state === 'RETURNING').length;

/** Everybody who is not the player asks for the return of lock `l` kept under `id`: at a seat, and as a dishonest seat would, at each door between the seats. */
async function strangersAsk(w, id, l, kind = 'stake') {
  const point = Uint8Array.from([2, ...keyPair().key]), list = Buffer.from(encodeCommitments([1, 2].map((n) => ({ id: n, hiding: point, binding: point }))));
  const junk = 'ab'.repeat(64), other = returnSig(w, id, l, secretScalar()), said = [];
  for (const sig of [null, junk, other]) for (const d of w.nodes) {
    said.push((await askBack(d, w, id, sig, kind))[0]);
    const q = `round=${toHex(w.rid)}&entry=${id}${kind === 'fee' ? '&lock=fee' : ''}${sig ? `&sig=${sig}` : ''}`;
    // the player's own signature is asked for whether a seat asks or nobody the seat knows
    const eid = Uint8Array.from(Buffer.from(id, 'hex')), c = commitAsk(w.nodes[0], w.rid, eid, kind);
    for (const [more, headers] of [['', undefined], [c.more, c.headers]]) said.push((await post(d, `/forfeit-commit?${q}${more}`, undefined, headers))[0]);
    for (const headers of [undefined, shareAsk(w.nodes[0], w.rid, eid, list)]) said.push((await post(d, `/forfeit-share?${q}`, list, headers))[0]);
  }
  assert.deepEqual([...new Set(said)], [403], 'a stranger\'s ask is answered');
  assert.equal(begun(w, l), 0, 'a stranger\'s ask began a return');
}

for (const [form, protocol] of [['stock', 39], ['Arena', 40]]) for (const [what, which] of [['stake', STAKE], ['fee', FEE]])
  test(`${form} ${what} lock: a twin of it, whatever a stranger does with it, leaves the player's own lock taken`, { timeout: 120000 }, async () => {
    const { R, O, turn, arena, player, own, give, counted, note, copy } = await seats(protocol), said = {};
    try {
      const row = async (name, steps) => { const p = await player(); await steps(p); turn.away = turn.old = false; said[name] = await counted(p); return p; };
      const kept = async (p) => { const l = await p.twin(which); turn.away = true; const id = await note(R, l); return { l, id }; };
      const ask = (p, l, id, d = R.a) => askBack(d, R, id, returnSig(R, id, l, p.secret));

      await row('0 no twin', own);
      await row('1 the entry held, then the twin', async (p) => { await own(p); await kept(p); });
      await row('2 the twin, then the entry', async (p) => { await kept(p); turn.away = false; await own(p); });
      await row('3 as 1, and strangers ask for it', async (p) => { await own(p); const { l, id } = await kept(p); await strangersAsk(R, id, l); });
      if (!arena) await row('4 the twin at another round the seats refuse', async (p) => {   // an Arena lock names its round
        await own(p); const l = await p.twin(which), h = await deal(O, p.preimage, p.entry.playerPubkey);
        for (const d of O.nodes) await good(post(d, '/handout', encodeHandout(h)));
        turn.old = true; await strangersAsk(O, await note(O, l), l); });
      {
        const p = await player(), { l, id } = await kept(p); turn.away = false; await own(p);
        said['5 as 2, then the player asks for the twin'] = await counted(p);
        turn.away = true; const [status, text] = await ask(p, l, id); turn.away = false;
        assert.equal(status, 409, `a counted lock is signed back through its twin: ${text}`); assert.match(text, /contract id stakes an entry/);
        assert.equal(begun(R, l), 0);
      }
      await row('6 strangers ask for it, then the entry', async (p) => { const { l, id } = await kept(p); await strangersAsk(R, id, l); turn.away = false; await own(p); });
      {
        // THE PLAYER'S OWN ASK FIRST: the return is honoured, and none of the locks with that id stakes an entry any more
        const p = await player(), l = p.locks[which]; turn.away = true; const id = await note(R, l), [status, text] = await ask(p, l, id); turn.away = false;
        assert.equal(status, 200, text); assert.match(JSON.parse(text).signature, /^[0-9a-f]{128}$/);
        await own(p); const got = await counted(p);
        assert.match(String(got), /signed a forfeit of (that lock|it) back to its player/, 'a lock whose return is out was counted');
        said['7 the player asked for it himself, then enters: refused, the return stands'] = true;
      }
      {
        const p = await player(), l = p.locks[which]; await own(p); turn.away = true; const id = await note(R, l); turn.away = false;
        said['8 the player\'s own lock handed in first by a stranger, then his entry\'s'] = await counted(p);
        turn.away = true; const [status, text] = await ask(p, l, id); turn.away = false;
        assert.equal(status, 409, text); assert.match(text, /that lock stakes an entry/);
      }
      if (which === FEE) {
        const lone = async (p, l) => { const eid = await copy(p, { stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: l.outpoint }); await give(p, FEE, eid, l); assert.ok(R.nodes.every((d) => d.round.feeLock(eid)), 'setup: the copy holds its fee lock'); return eid; };
        await row('9 a copied entry with only the twin, then the player\'s', async (p) => { const l = await p.twin(FEE); await lone(p, l); await own(p); });
        await row('10 the player\'s entry, then a copied one with only the twin', async (p) => { const l = await p.twin(FEE); await own(p); await lone(p, l); });
        for (const when of ['before', 'after', 'between']) await row(`10c a copied entry with only the player's own fee lock, ${when} his`, async (p) => {
          if (when !== 'before') await own(p); if (when === 'between') await give(p, STAKE); const eid = await copy(p, { stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: p.feeOutpoint }); await give(p, FEE, eid); if (when === 'before') { assert.ok(R.nodes.every((d) => d.round.feeLock(eid)), 'setup: the copy holds his fee lock'); await own(p); } });
        await row('10b the twin between the player\'s stake and his fee', async (p) => { const l = await p.twin(FEE); await own(p); await give(p, STAKE); await lone(p, l); });
      }
      if (which === FEE && !arena) await row('a to e: the twin beside a small stake of the stranger\'s, at an older round', async (p) => {
        const mine = secretScalar(), h = await deal(O, mine, p.entry.playerPubkey), l = await p.twin(FEE);
        const small = { outpoint: { txid: l.outpoint.txid, outIdx: 1n }, fields: { ...p.locks[STAKE].fields, amountMsat: 1000n, paymentImage: { kind: 'point', bytes: h.commitments[0] } } };
        await R.port.put(small.outpoint, small.fields);
        for (const d of O.nodes) await good(post(d, '/handout', encodeHandout(h)));
        turn.old = true; await note(O, small); await strangersAsk(O, await note(O, l), l); turn.old = false; await own(p); });
      assert.deepEqual(Object.entries(said).filter(([, x]) => x !== true), []);
    } finally { await R.close(); }
  });

test('a refused stake and its fee come back at once on the player\'s signature, and on no other round\'s, lock\'s or id\'s', { timeout: 120000 }, async () => {
  for (const protocol of [39, 40]) {
    const { R, O, turn, player, note } = await seats(protocol);
    try {
      const p = await player(), q = await player(); turn.away = true;
      for (const which of [STAKE, FEE]) {
        const l = p.locks[which], id = await note(R, l), theirs = await note(R, q.locks[which]);
        const wrong = { 'another round': returnSig(O, id, l, p.secret), 'another id': returnSig(R, theirs, l, p.secret), 'another outpoint': returnSig(R, id, { ...l, outpoint: { ...l.outpoint, outIdx: 9n } }, p.secret),
          'another network': returnSig({ ...R, c: { ...R.c, networkId: rand(32) } }, id, l, p.secret), 'the other kind': returnSig(R, id, { ...l, fields: p.locks[1 - which].fields }, p.secret), 'another player': returnSig(R, id, l, q.secret) };
        for (const [name, sig] of Object.entries(wrong)) assert.equal((await askBack(R.a, R, id, sig))[0], 403, name);
        assert.equal(begun(R, l), 0);
        const sig = returnSig(R, id, l, p.secret), [status, text] = await askBack(R.b, R, id, sig);
        assert.equal(status, 200, text);
        assert.equal(begun(R, l), 2);
        // WHAT A REPLAY CAN DO: only this lock's return, again; the other player's lock is not touched by it
        assert.equal((await askBack(R.a, R, id, sig))[0], 200); assert.equal((await askBack(R.a, R, theirs, sig))[0], 403); assert.equal(begun(R, q.locks[which]), 0);
      }
    } finally { await R.close(); }
  }
});

test('an unsigned ask does not join a signed one that runs', { timeout: 120000 }, async () => {
  const { R, turn, player, note } = await seats(39);
  try {
    const p = await player(), l = p.locks[STAKE]; turn.away = true;
    const id = await note(R, l), read = R.port.contractId.bind(R.port); let go, came;
    const opened = new Promise((ok) => { go = ok; }), asked = new Promise((ok) => { came = ok; });
    R.port.contractId = async (f) => { came(); await opened; return read(f); };
    const signed = askBack(R.a, R, id, returnSig(R, id, l, p.secret)); await asked;
    const [status] = await askBack(R.a, R, id); go();
    assert.equal(status, 403); assert.equal((await signed)[0], 200);
  } finally { await R.close(); }
});

test('notes a seat kept before this rule decide nothing, at the lock doors and for a certified batch; and no prune takes a note or a begun return away', { timeout: 120000 }, async () => {
  const { R, turn, player, own, counted, note } = await seats(39);
  try {
    // rows as a seat of before kept them: the stake under its bare handout id, the fee under an id of its own
    const noted = (p) => { for (const d of R.nodes) for (const [i, l] of p.locks.entries())
      d.round.db.prepare('INSERT INTO refused_locks (handout_id, round_id, outpoint, fields, contract_id, kept_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(i === STAKE ? Buffer.from(p.entry.vssSharesRef) : Buffer.from(rand(32)), Buffer.from(R.rid), at(l.outpoint), js(l.fields), `${i}${toHex(rand(32)).slice(1)}`, 1); };
    const p = await player(); noted(p); await own(p); assert.equal(await counted(p), true);
    const q = await player(); noted(q); await own(q);
    for (const d of R.nodes) { const got = await verifyStakeLock({ round: d.round, port: R.port, entryIdBytes: q.eid, fields: q.locks[STAKE].fields, claimPk: R.claimPk, certified: true }); assert.equal(got.ok, true, got.why); }
    const back = await player(); turn.away = true; const id = await note(R, back.locks[STAKE]); assert.equal((await askBack(R.a, R, id, returnSig(R, id, back.locks[STAKE], back.secret)))[0], 200);
    for (const d of R.nodes) {
      const { db } = d.round, rows = () => ['refused_locks', 'lock_fates'].map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n), before = rows(), nowMs = testNow() + 400 * 86400000;
      pruneTranscripts({ db, nowMs }); pruneUnusedRounds({ db, nowMs });
      assert.deepEqual([rows(), before[0] >= 5, before[1] >= 1], [before, true, true]);
    }
  } finally { await R.close(); }
});

// kanban #7819: X's fee alone keeps nobody out, so Y of another round is counted on a second fee lock with its contract id; X's stake comes last
test('two entries on one fee contract id: the one whose stake comes last is not counted, and its fee goes back only on the signature', { timeout: 120000 }, async () => {
  const { R, O, player, own, give } = await seats(39);
  try {
    const x = await player(), fee = x.locks[FEE]; await own(x); await give(x, FEE);
    const y = await lockAndPlay(O, { name: 'y', key: x.entry.playerPubkey, worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] }, { noMarks: true, unreached: [0, 1] });
    const entry = { ...y.entry, feePreimage: x.entry.feePreimage, feeLockOutpoint: (await x.twin(FEE)).outpoint }, eid = entryId(entry);
    for (const d of O.nodes) { await good(post(d, '/handout', y.handoutBytes)); await good(enter(d, entry, y.session)); await good(post(d, `/lock?entry=${toHex(eid)}`, js(y.fields))); await good(post(d, `/fee-lock?entry=${toHex(eid)}`, js(fee.fields))); }
    assert.ok(O.nodes.every((d) => d.round.stakeSeen(eid)), 'setup: Y is counted');
    const said = await give(x, STAKE);
    assert.ok(R.nodes.every((d) => !d.round.stakeSeen(x.eid)), `both count on one fee contract id: ${said.join('\n')}`);
    for (const [, text] of said) assert.match(text, /the fee lock of that entry is not counted here: a lock with its contract id already stakes another entry/);
    assert.equal((await askBack(R.a, R, x.eid, null, 'fee'))[0], 403); assert.notEqual((await askBack(R.a, R, x.eid, returnSig(R, x.eid, fee, x.secret), 'fee'))[0], 200);
    assert.equal(begun(R, fee), 0);
  } finally { await R.close(); }
});

// kanban #7819, in a market: a copier can cancel his own entry, and a cancelled order's locks go back at once
test('stock fee lock in a market: a copied order with only the fee twin, cancelled by its copier, keeps nobody out; and a counted fee does not come back through one', { timeout: 120000 }, async () => {
  const { port } = heldBackPort(), set = TEST_DONATION_SET_KEYS_REGTEST;
  const w = await lockRound({ port, stakeMsat: 1_000_000n, endMs: testNow() + 1800000, serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [set] },
    round: { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(set.recipients), entryCloseMs: 600000n } });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    const all = (path, body, h) => Promise.all(w.nodes.map((d) => post(d, path, body, h))), taken = (got) => assert.deepEqual(got.map(([s]) => s <= 201), w.nodes.map(() => true), got.join('\n'));
    for (const first of ['copy', 'player']) {
      const { key, secret } = keyPair(), p = await lockAndPlay(w, { ...LOSER, name: first, key, worldSecret: b32(0) }, { noMarks: true, pick: 1, unreached: w.nodes.map((_, i) => i) });
      const fee = { ...p.fields, paymentImage: { kind: 'hash', bytes: sha256(p.entry.feePreimage) }, amountMsat: p.entry.feeMsat }, twin = { outpoint: { txid: rand(32), outIdx: 0n }, fields: fee };
      await port.put(twin.outpoint, fee); taken(await all('/handout', p.handoutBytes));
      let session, copied; do { session = ed25519.utils.randomSecretKey(); copied = { ...p.entry, sessionPubkey: ed25519.getPublicKey(session), stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: twin.outpoint }; } while (toHex(entryId(copied)) >= toHex(p.eid));
      const eid = entryId(copied), theirs = async () => { taken(await Promise.all(w.nodes.map((d) => enter(d, copied, session)))); taken(await all(`/fee-lock?entry=${toHex(eid)}`, js(fee)));
        taken(await all(`/cancel?entry=${toHex(eid)}`, ed25519.sign(cancelId({ roundId: w.rid, entryId: eid }), session))); await strangersAsk(w, toHex(eid), twin, 'fee'); };
      if (first === 'copy') await theirs();
      taken(await Promise.all(w.nodes.map((d) => enter(d, p.entry, p.session)))); taken(await all(`/lock-claim?entry=${toHex(p.eid)}`, schnorr.sign(lockClaimDigest(p.eid), p.preimage)));
      taken(await all(`/lock?entry=${toHex(p.eid)}`, js(p.fields)));
      if (first === 'player') await theirs();
      taken(await all(`/fee-lock?entry=${toHex(p.eid)}`, js(fee)));
      assert.ok(w.nodes.every((d) => d.round.stakeSeen(p.eid)), 'the player\'s order is not counted');
      // his own signature gets the counted fee back through no twin, his own or a stranger's
      const [status, text] = await askBack(w.a, w, eid, returnSig(w, eid, twin, secret), 'fee');
      assert.equal(status, 409, text); assert.match(text, /contract id stakes an entry/); assert.equal(begun(w, twin), 0);
      // nor without a signature, where a seat of before this rule still holds a stake lock beside that cancelled order's fee
      for (const d of w.nodes) d.round.putStakeLock({ entryId: eid, roundId: w.rid, outpoint: copied.stakeLockOutpoint, fields: lockFieldsToJson(p.fields), contractId: 'ab'.repeat(32), atMs: testNow() });
      assert.equal((await askBack(w.a, w, eid, null, 'fee'))[0], 403);
      const [old, words] = await askBack(w.a, w, eid, returnSig(w, eid, twin, secret), 'fee'); assert.equal(old, 409, words); assert.match(words, /contract id stakes an entry/); assert.equal(begun(w, twin), 0);
    }
    // the player's own lone fee lock of an order he cancelled goes back on his signature
    const { key, secret } = keyPair(), p = await lockAndPlay(w, { ...LOSER, name: 'lone', key, worldSecret: b32(0) }, { noMarks: true, pick: 1, unreached: w.nodes.map((_, i) => i) });
    const l = { outpoint: p.feeOutpoint, fields: { ...p.fields, paymentImage: { kind: 'hash', bytes: sha256(p.entry.feePreimage) }, amountMsat: p.entry.feeMsat } };
    taken(await all('/handout', p.handoutBytes)); taken(await Promise.all(w.nodes.map((d) => enter(d, p.entry, p.session)))); taken(await all(`/fee-lock?entry=${toHex(p.eid)}`, js(l.fields)));
    taken(await all(`/cancel?entry=${toHex(p.eid)}`, ed25519.sign(cancelId({ roundId: w.rid, entryId: p.eid }), p.session)));
    const [status, text] = await askBack(w.a, w, p.eid, returnSig(w, p.eid, l, secret), 'fee');
    assert.equal(status, 200, text);
    // and his stake is not counted beside a fee that went back
    const late = await all(`/lock?entry=${toHex(p.eid)}`, js(p.fields));
    assert.ok(w.nodes.every((d) => !d.round.stakeSeen(p.eid)), late.join('\n'));
    // one contract id stakes one entry also where no return of it has begun: the second seat holds a stake lock with that id for another entry
    const q = await lockAndPlay(w, { ...LOSER, name: 'two', key: keyPair().key, worldSecret: b32(0) }, { noMarks: true, pick: 1, unreached: w.nodes.map((_, i) => i) });
    taken(await all('/handout', q.handoutBytes)); taken(await Promise.all(w.nodes.map((d) => enter(d, q.entry, q.session))));
    const [first, second] = w.nodes, lock = (d) => post(d, `/lock?entry=${toHex(q.eid)}`, js(q.fields));
    await good(lock(first));
    second.round.putStakeLock({ entryId: rand(32), roundId: w.rid, outpoint: { txid: rand(32), outIdx: 0n }, fields: lockFieldsToJson(q.fields), contractId: first.round.stakeLock(q.eid).contractId, atMs: testNow() });
    const [no, why] = await lock(second); assert.equal(no, 409, why); assert.match(why, /a lock with that contract id already stakes another entry/); assert.equal(second.round.stakeLock(q.eid), null);
  } finally { await w.close(); }
});
