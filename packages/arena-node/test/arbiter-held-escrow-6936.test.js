// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: a slash for an offence that pays no player takes the bond at once, and a player owed from the same bond by a proof that still waits is paid
// from its escrow all the same. The service is run whole, each run a process of its own over one chain, one state file and one payout tool: what a player
// has is read off the tool's ledger, never off the service's own account of it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { movingBitcoind } from './stub-bitcoind.js';
import { seatDoors, falseRound } from './arbiter-seats-fixture.js';
import { b32 } from './window-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { arbitrationCommitmentIn } from '../../arena-protocol/src/arbitration-tx.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { SLASH_HOLD_S, arbitrationMembers, serveArbiter } from '../src/arbiter.js';

// ARBITER_TOOL: the same cases against another copy of the service (the base of the change)
const TOOL = process.env.ARBITER_TOOL || fileURLToPath(new URL('../tools/arbiter.mjs', import.meta.url));
const RESERVES = toHex(refundKeyOf(schnorr.getPublicKey(b32(0x55))));
const BOND_SATS = 1_000_000n;

// THE PAYOUT TOOL: a deposit is worth its sats, and a key pays once. `<data-dir>/stop.json` { mode, when } ends the service that called it, once
const STAKE_LOCK = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const a = process.argv.slice(2), at = (k) => a[a.indexOf(k) + 1];
const dir = at('--data-dir'), mode = at('--mode'), file = path.join(dir, 'ledger.json'), stopFile = path.join(dir, 'stop.json');
const ledger = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { addresses: 0, deposits: {}, pays: {} };
const stop = (when) => {
  const s = fs.existsSync(stopFile) ? JSON.parse(fs.readFileSync(stopFile, 'utf8')) : null;
  if (!s || s.mode !== mode || s.when !== when) return;
  fs.renameSync(stopFile, stopFile + '.used'); process.kill(process.ppid, 'SIGKILL'); process.exit(1);
};
stop('before');
let out;
if (mode === 'pegin-address') out = { address: crypto.createHash('sha256').update('address ' + ledger.addresses++).digest('hex') };
else if (mode === 'balance') out = { msat: 0 };
else if (mode === 'pegin-claim') { ledger.deposits[at('--outpoint')] = Number(at('--sats')) * 1000; out = { mode, outpoint: at('--outpoint'), claimed_msat: ledger.deposits[at('--outpoint')] }; }
else if (mode === 'pay') {
  const key = at('--key');
  ledger.pays[key] ||= { txid: crypto.createHash('sha256').update(key).digest('hex'), payouts: at('--payouts').split(',').map((x, i) => ({ refund_pk: x.split(':')[0], out_idx: i, contract_id: 'cc'.repeat(32), amount_msat: Number(x.split(':')[1]) })) };
  out = ledger.pays[key];
} else if (mode === 'pay-sent') out = { mode, found: !!ledger.pays[at('--key')], ...ledger.pays[at('--key')] };
else out = { error: 'no such mode ' + mode };
fs.writeFileSync(file, JSON.stringify(ledger));
stop('after');
console.log(JSON.stringify(out));
`;

let round, w, fid, keyA, dir, bin, stages = 0;
// proofs of the signers with a false result, by signer: `pays` the holder's proof (A is owed), `double` its two results (nobody is), one id below and one above
let accused;

before(async () => {
  round = await falseRound();
  ({ w } = round);
  fid = toHex(round.contract.federationId);
  keyA = toHex(refundKeyOf(new Uint8Array(Buffer.from(Object.entries(round.players).find(([, name]) => name === 'A')[0], 'hex'))));
  accused = round.allListed.map(({ proof: pays, node }) => {
    const secret = w.others.find((s) => toHex(schnorr.getPublicKey(s)) === node);
    return { node, pays, secret, below: round.doubleOf(secret, (id) => id < pays), above: round.doubleOf(secret, (id) => id > pays) };
  });
  dir = mkdtempSync(join(tmpdir(), 'arbiter-6936-'));
  writeFileSync(join(dir, 'cookie'), 'u:p');
  bin = join(dir, 'stake-lock.cjs'); writeFileSync(bin, STAKE_LOCK); chmodSync(bin, 0o755);
});
after(async () => { await w.close(); rmSync(dir, { recursive: true, force: true }); });

const json = (value) => [200, JSON.stringify(value)];
// each run is a process of its own: six side by side
let running = 0; const queue = [];
const pooled = async (run) => {
  while (running >= 6) await new Promise((r) => queue.push(r));
  running++;
  try { return await run(); } finally { running--; queue.shift()?.(); }
};

/**
 * One chain, one state file, one payout tool and seven seats, over any number of runs. `listed` are the [proof, node] every seat lists, `silent` how many
 * seats give no answer about the round; both may change between runs. With `mineOnSend` a transaction is in a block as soon as it is sent.
 */
async function stage(t, { listed, silent = 0, mineOnSend = true }) {
  const at = join(dir, `stage-${stages++}`), state = join(at, 'state.json'), client = join(at, 'client');
  mkdirSync(client, { recursive: true });
  const chain = await movingBitcoind(round.view, Math.floor(Number(round.contract.committeeTimeMs) / 1000), { bondSats: BOND_SATS, mineOnSend });
  const s = { chain, listed, silent, client,
    state: () => JSON.parse(readFileSync(state, 'utf8')),
    keepCopy: () => copyFileSync(state, `${state}.old`),
    putBackCopy: () => copyFileSync(`${state}.old`, state),
    loseState: () => renameSync(state, `${state}.lost`) };
  const doors = await seatDoors(w, async (i, path, announcements) => {
    if (path === '/slashes') return json({ slashes: s.listed.map(([proof, node]) => ({ proof, node })) });
    if (path.startsWith('/slash/') && round.proofs.has(path.slice(7))) return [200, Buffer.from(round.proofs.get(path.slice(7)))];
    if (path === '/address-announcements') return json({ announcements });
    if (path.startsWith('/audit-run')) return i < s.silent ? [503, ''] : json({ entries: [round.rows.A, round.rows.B, round.rows.C] });
    if (path === '/federations') return json({ federations: [{ federation: fid, status: 'OPEN', reserveSats: 0, exposureCapSats: 1_000_000_000 }] });
    if (path === '/reserves') return json({ federations: [{ federationId: fid, reserveKey: RESERVES }] });
    return [404, ''];
  });
  t.after(async () => { await chain.close(); await doors.close(); });
  /** one run of the service; `stop(method, params, when)` true ends it with that call unanswered, `stopTool` { mode, when } with the payout tool in that mode */
  s.run = ({ stop = null, stopTool = null } = {}) => pooled(async () => {
    if (stopTool) writeFileSync(join(client, 'stop.json'), JSON.stringify(stopTool));
    let child;
    const ended = new Promise((done) => {
      child = execFile(process.execPath, [TOOL, '--once'], { timeout: 60000, env: { ...process.env, ARENA_ARBITER_NETWORK: 'regtest', ARENA_ARBITER_SEATS: doors.bases.join(','),
        ARENA_BITCOIND_URL: chain.url, ARENA_BITCOIND_COOKIE: join(dir, 'cookie'), ARENA_ARBITER_PORT: '0', ARENA_ARBITER_STATE: state, ARENA_ARBITER_LOOKBACK: '20',
        ARENA_STAKE_LOCK_BIN: bin, ARENA_ARBITER_CLIENT_DIR: client, ARENA_APPS: new URL('../../nextblock/plugin/nextblock.js', import.meta.url).href } },
      (err, out, errOut) => done({ err, out: `${out}\n${errOut}` }));
    });
    let stopped = false;
    chain.watch = (...call) => { if (stopped || !stop?.(...call)) return stopped; stopped = true; child.kill('SIGKILL'); return true; };
    const { err, out } = await ended;
    chain.watch = () => false;
    if (stop || stopTool) assert.ok(err && (stopped || existsSync(join(client, 'stop.json.used'))), `the run was not stopped where it should be:\n${out}`);
    else assert.equal(err, null, out);
    s.out = out;
    return out;
  });
  s.held = () => s.out.split('\n').filter((l) => l.includes('"escrowHeld"')).map((l) => JSON.parse(l.slice(l.indexOf('{'))).escrowHeld);
  /** what the payout tool paid: to A, to the reserves, and to anybody else */
  s.paid = () => {
    const file = join(client, 'ledger.json'), pays = existsSync(file) ? Object.values(JSON.parse(readFileSync(file, 'utf8')).pays) : [];
    const sum = { A: 0, reserves: 0, others: 0 };
    for (const p of pays.flatMap((x) => x.payouts)) sum[p.refund_pk === keyA ? 'A' : p.refund_pk === RESERVES ? 'reserves' : 'others'] += p.amount_msat;
    return sum;
  };
  s.slashes = () => chain.sent.map((raw) => arbitrationCommitmentIn(parseTransaction(raw).outputs)).filter(Boolean).map((c) => toHex(c.proofId));
  return s;
}
const of = (a, ...names) => names.map((name) => [a[name], a.node]);

let paying;
/** What the paying proof alone pays: the amounts every case with the same bond is held against. */
const reference = () => (paying ||= (async () => {
  const closing = [], s = await stage({ after: (f) => closing.push(f) }, { listed: of(accused[0], 'pays') });
  try {
    await s.run();
    const want = s.paid();
    assert.equal(want.A, 190000, s.out);
    assert.ok(want.reserves > 0, s.out);
    assert.equal(want.others, 0);
    return want;
  } finally { for (const f of closing) await f(); }
})());

test('a player owed from a bond that an offence paying nobody took first has what the paying slash would have paid, once', { concurrency: true, timeout: 110000 }, async (t) => {
  for (const order of ['below', 'above']) {
    await Promise.all([
      t.test(`the proof waits for the round, and is read ${order === 'below' ? 'after' : 'before'} the other`, async (t2) => {
        const want = await reference(), a = accused[0];
        const s = await stage(t2, { listed: of(a, 'pays', order), silent: 4, mineOnSend: false });
        await s.run();
        assert.deepEqual(s.slashes(), [a[order]], 'the slash is posted at once');
        s.chain.mine();
        await s.run();
        const [held] = s.held();
        assert.deepEqual([held?.slash, held?.waitsFor, held?.sats], [a[order], [a.pays], '998000'], s.out);
        assert.equal(Date.parse(held.until) / 1000, Math.floor(Number(round.contract.committeeTimeMs) / 1000) + SLASH_HOLD_S);
        assert.deepEqual(s.paid(), { A: 0, reserves: 0, others: 0 });
        s.silent = 0;
        await s.run();
        assert.deepEqual(s.paid(), want, s.out);
        assert.equal(s.state().handled[a.pays].paidFrom, a[order]);
        s.chain.mine();
        await s.run();
        assert.deepEqual([s.paid(), s.slashes().length], [want, 1], 'a further run pays nothing more');
      }),
      t.test(`every seat answers, and the paying proof's id is ${order === 'below' ? 'above' : 'below'} the other`, async (t2) => {
        const want = await reference(), s = await stage(t2, { listed: of(accused[0], 'pays', order) });
        await s.run(); await s.run();
        assert.deepEqual([s.paid(), s.slashes().length], [want, 1], s.out);
      }),
    ]);
  }
});

test('a paying proof that comes late', { concurrency: true, timeout: 110000 }, async (t) => {
  const a = () => accused[1];
  await Promise.all([
    t.test('after the slash was posted: its players are paid from the escrow', async (t2) => {
      const want = await reference(), s = await stage(t2, { listed: of(a(), 'below'), mineOnSend: false });
      await s.run();
      s.listed = of(a(), 'below', 'pays'); s.chain.mine();
      await s.run();
      assert.deepEqual(s.paid(), want, s.out);
    }),
    t.test('after the escrow was paid out: it is closed, and the reason says so', async (t2) => {
      const s = await stage(t2, { listed: of(a(), 'below') });
      await s.run();
      assert.ok(s.paid().reserves > 0, s.out);
      const before = s.paid();
      s.listed = of(a(), 'below', 'pays');
      await s.run();
      assert.match(s.state().handled[a().pays].why, /paid out before this proof was complete/);
      assert.deepEqual([s.paid(), s.slashes().length], [before, 1]);
    }),
    t.test('after the slash itself was lost by the network: the proof takes the bond as its own', async (t2) => {
      const want = await reference(), s = await stage(t2, { listed: of(a(), 'pays', 'below'), silent: 4, mineOnSend: false });
      await s.run();
      s.chain.forget(); s.silent = 0;
      await s.run();
      assert.deepEqual(s.slashes(), [a().below, a().pays], s.out);
      s.chain.mine();
      await s.run();
      assert.deepEqual(s.paid(), want, s.out);
    }),
  ]);
});

test('a proof the accused made for a puppet player holds the reserves\' part 30 days, no slash and no other bond', { timeout: 110000 }, async (t) => {
  const [a, other] = accused, puppet = await round.puppetOf(a.secret);
  const s = await stage(t, { listed: [[puppet, a.node], ...of(a, 'below'), ...of(other, 'pays')] });
  await s.run(); await s.run();
  const want = await reference();
  assert.deepEqual(s.slashes().sort(), [a.below, other.pays].sort(), s.out);
  assert.deepEqual(s.paid(), want, 'the other bond pays its player and the reserves meanwhile');
  assert.deepEqual(s.held().map((h) => [h.slash, h.waitsFor]), [[a.below, [puppet]]], s.out);
  s.chain.mine(1, { afterS: SLASH_HOLD_S - 1 });
  await s.run();
  assert.equal(s.held().length, 1, 'a second before the end it is held');
  s.chain.mine(1, { afterS: 1 });
  await s.run();
  assert.equal(s.held().length, 0, s.out);
  const now = s.paid();
  assert.deepEqual([now.A, now.others], [want.A, 0]);
  assert.ok(now.reserves > want.reserves * 1.9, `the whole escrow went to the reserves: ${JSON.stringify(now)}`);
});

test('five false signers, each with a proof of its own that pays nobody: five bonds taken, the loss paid once over all of them', { timeout: 110000 }, async (t) => {
  const s = await stage(t, { listed: accused.flatMap((a, i) => of(a, 'pays', i % 2 ? 'above' : 'below')), silent: 4 });
  await s.run();
  assert.equal(s.slashes().length, 5, s.out);
  assert.equal(s.held().length, 5, s.out);
  s.silent = 0;
  await s.run(); await s.run();
  assert.equal(s.held().length, 0, s.out);
  const got = s.paid();
  assert.deepEqual([got.A, got.others, s.slashes().length], [190000, 0, 5], s.out);
  assert.ok(got.reserves > (await reference()).reserves * 4.9, JSON.stringify(got));
});

test('the service stopped at any step pays the same, once', { concurrency: true, timeout: 110000 }, async (t) => {
  // the nth call of `method` in the run; a slash is the first transaction sent, the escrow's spend the second
  const nth = (n, method, when, match = () => true) => (s) => { let seen = 0; return { stop: (m, params, at) => m === method && at === when && match(params, s.chain) && ++seen === n }; };
  const tool = (mode, when) => () => ({ stopTool: { mode, when } });
  // the slash's escrow is asked for with the mempool before the claim is kept, and without it by the pay-out right after
  const escrow = (mempool) => ([txid, , withMempool], chain) => chain.isSent(txid) && withMempool === mempool;
  const STEPS = {
    'the slash recorded, not sent': nth(1, 'sendrawtransaction', 'before'),
    'the slash sent, no answer': nth(1, 'sendrawtransaction', 'after'),
    'the slash kept, the claim not': nth(1, 'gettxout', 'before', escrow(true)),
    'the claim kept, the escrow not spent': nth(1, 'gettxout', 'before', escrow(false)),
    'the escrow\'s spend recorded, not sent': nth(2, 'sendrawtransaction', 'before'),
    'the escrow\'s spend sent, no answer': nth(2, 'sendrawtransaction', 'after'),
    'before the peg-in is claimed': tool('pegin-claim', 'before'),
    'the peg-in claimed, no answer': tool('pegin-claim', 'after'),
    'before the payout': tool('pay', 'before'),
    'paid, no answer': tool('pay', 'after'),
  };
  await Promise.all(Object.entries(STEPS).map(([step, how]) => t.test(step, async (t2) => {
    const want = await reference(), s = await stage(t2, { listed: of(accused[2], 'pays', 'below') });
    await s.run(how(s));
    await s.run(); await s.run();
    assert.deepEqual([s.paid(), s.slashes().length], [want, 1], s.out);
  })));
});

test('a lost or an old state file pays nobody twice and forgets nobody the chain still shows', { concurrency: true, timeout: 110000 }, async (t) => {
  const [a, other] = [3, 4];
  await Promise.all([
    t.test('lost while the escrow is held: the player is paid', async (t2) => {
      const want = await reference(), s = await stage(t2, { listed: of(accused[a], 'pays', 'below'), silent: 4 });
      await s.run();
      s.loseState(); s.silent = 0;
      await s.run(); await s.run();
      assert.deepEqual([s.paid(), s.slashes().length], [want, 1], s.out);
    }),
    ...['below', null].map((first) => t.test(`lost after the player was paid ${first ? 'from the held escrow' : 'by the paying slash'}: another signer's bond does not pay the loss again`, async (t2) => {
      const mine = of(accused[a], 'pays', ...(first ? [first] : [])), s = await stage(t2, { listed: mine });
      await s.run(); await s.run();
      assert.equal(s.paid().A, 190000, s.out);
      s.loseState();
      s.listed = [...mine, ...of(accused[other], 'pays')];
      await s.run();
      assert.match(s.out, /"alert":"its escrow is spent and this state does not say for whom/);
      await s.run();
      assert.deepEqual([s.paid().A, s.slashes().length], [190000, 2], s.out);
    })),
    t.test('an old copy, from while the escrow was held, put back after the player was paid', async (t2) => {
      const s = await stage(t2, { listed: of(accused[a], 'pays', 'below'), silent: 4 });
      await s.run();
      s.keepCopy(); s.silent = 0;
      await s.run(); await s.run();
      assert.equal(s.paid().A, 190000, s.out);
      s.putBackCopy();
      s.listed = [...s.listed, ...of(accused[other], 'pays')];
      await s.run(); await s.run();
      assert.deepEqual([s.paid().A, s.slashes().length], [190000, 2], s.out);
    }),
  ]);
});

test('GET /status lists the escrows held', async () => {
  const held = [{ slash: 'ab'.repeat(32), sats: '998000', proofs: 1, waitsFor: ['cd'.repeat(32)], until: '2026-01-31T00:00:00.000Z' }];
  const doors = await serveArbiter({ set: arbitrationMembers('regtest'), allow: () => ({ ok: true }), escrowsHeld: () => held });
  try { assert.deepEqual((await (await fetch(`http://127.0.0.1:${doors.port}/status`)).json()).escrowsHeld, held); } finally { await doors.close(); }
});
