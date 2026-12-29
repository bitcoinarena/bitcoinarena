// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 round 4 (hosting): loadInstalled (main.js, every start) runs the whole plugin trial again on every installed
// package, one after another in directory order (game id hex). The trial has ONE wall-clock deadline (TRIAL_MS, 1.5 s) and,
// since #1880/#1913, refuses at once with `retry` ("an earlier trial's core thread is still ending") while an earlier trial's
// thread lingers in an uninterruptible builtin. autoUpdate treats `retry` as "no verdict yet"; loadInstalled treats it as a
// refusal: the game is left out of the seat for the whole process, nothing tries it again. So one installed game whose trial
// thread lingers at start - an adapter tuned to finish its trial in ~1.2 s on an idle seat (it is installed) and to miss the
// 1.5 s deadline inside one long sort under start-up load (its developer grinds its game id to sort first) - takes every
// installed game after it off the seat at each restart: their rounds refused, their head-to-head closes unsigned.
// Safe behaviour: an honest installed package is hosted, at the start or a little later (kanban #7586), whatever the trial of the package
// before it did.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadInstalled, installPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { lingeringCores } from '../src/core-sandbox.js';
import { testHeadToHeadGame, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
function pkgOf(src, { name, moveCount = 3 }) {
  const core = { name, hash: sha(Buffer.from(src)), configs: new Map([['11'.repeat(32), {}]]) };
  const game = testHeadToHeadGame({ name, core, moveCount });
  const pkg = { format: 'arena-plugin/v1', name, manifest: toHex(encodeManifest(game.manifest)),
    donationSet: testDonationSet(name).map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: [{ hash: core.hash, name, configs: ['11'.repeat(32)], source: Buffer.from(src).toString('base64') }], clients: [] };
  return { pkg, id: toHex(game.gameId) };
}

const LCG = `let s = 12345; const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0);`;
// the attacker's adapter: its first decide runs ONE long default sort (not interrupted by terminate()) - here sized past the
// trial's deadline, as a sort sized near it misses the deadline on a busy seat
const SORT = `${LCG} const a = new Array(6e6); for (let i = 0; i < a.length; i++) a[i] = rnd(); a.sort();`;
const LINGER = (tag) => `let done = 0;\nexport const DECIDE = { name: "${tag}", decide(moves) { if (!done) { done = 1; ${SORT} }\nconst out = {}; for (const m of moves) out[m.key] = "DRAW"; return out; } };`;
const HONEST = `export const DECIDE = { name: "honest", decide(moves) { const out = {}; for (const m of moves) out[m.key] = moves[0].move === moves[1].move ? "DRAW" : "WIN"; if (moves[0].move !== moves[1].move) out[moves[1].key] = "LOSS"; return out; } };`;

test('an honest installed game is hosted when the trial thread of the game before it outlives the start\'s three waits', { timeout: 115000 }, async () => {
  const honest = pkgOf(HONEST, { name: 'honest-installed' });
  // the attacker grinds a game id that sorts before the honest one (readdir order)
  let bad = null;
  for (let i = 0; i < 400 && !bad; i++) { const p = pkgOf(LINGER(`g${i}`), { name: `grind-${i}` }); if (p.id < honest.id) bad = p; }
  assert.ok(bad, 'found an id that sorts first');
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-r4-hosting-7-'));
  installPackage(dir, bad.pkg, bad.id);
  installPackage(dir, honest.pkg, honest.id);
  // the clock is the test's: every 10 ms count as 5 s once the start waits, so the three waits of 15 s end while the sort still runs
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  const leap = setInterval(() => { if (lingeringCores()) ahead += 5000; }, 10);
  let got;
  try { got = await loadInstalled(dir, { verify: verifyEd25519 }); } finally { clearInterval(leap); Date.now = real; }
  assert.ok(ahead >= 45000, `${ahead} ms: the thread outlived the three waits`);
  assert.deepEqual(got.registrations, []);
  const why = got.refused.find((r) => r.id === honest.id || r.dir.endsWith(honest.id));
  assert.equal(why.late, true, `the honest installed game was left out at start: ${why.why}`);
  const { lateGames, askAgain } = await import('../src/late-games.js');
  const hosted = new Map();
  await askAgain(lateGames({ hosted, installed: [why], verify: verifyEd25519 }), { wait: async () => true, log: (l) => console.log(l) });
  assert.deepEqual([...hosted.keys()], [honest.id]);
  for (let t = Date.now(); lingeringCores() && Date.now() - t < 60000;) await new Promise((r) => setTimeout(r, 50));
});

// kanban #7586: the trial and the clock are the test's own
const HELD = 'an earlier trial\'s core thread is still ending: tried again later';
const SLOW = 'the trial did not finish within 1500 ms';
const WRONG = 'it answers [0,0] differently twice';
const tagged = (tag) => pkgOf(HONEST.replace('name: "honest"', `name: "${tag}"`), { name: `late-${tag}` });
// `answers`: tag -> the verdicts its trials get in turn, the last one for good; null passes
function givenTrial(answers) {
  const asked = [];
  const trial = (source) => {
    const tag = Object.keys(answers).find((t) => String(source).includes(`name: "${t}"`));
    asked.push(tag);
    const why = answers[tag].length > 1 ? answers[tag].shift() : answers[tag][0];
    // as trial marks its own verdicts: the text decides nothing
    return why ? { ok: false, retry: why === HELD, outOfTime: why === HELD || why === SLOW, lingering: why === HELD, cases: 0, why } : { ok: true, cases: 9 };
  };
  return { trial, times: (tag) => asked.filter((t) => t === tag).length };
}
// the late check run here, with the test's trial, instead of in its thread
const lateHere = async (trial) => {
  const { checkLate } = await import('../src/late-games.js');
  return (job) => checkLate(job, { trial });
};

test('#7586: a game a start refused only for time is asked again while the node runs; one refused for what it is stays refused', async () => {
  const { lateGames, askAgain, LATE_PAUSES_MS, LATE_GAP_MS } = await import('../src/late-games.js');
  const held = tagged('held'), never = tagged('never'), turns = tagged('turns'), wrong = tagged('wrong');
  const dir = mkdtempSync(join(tmpdir(), 'w7586-'));
  for (const g of [held, never, turns, wrong]) installPackage(dir, g.pkg, g.id);
  // the start asks a held-back game four times (kanban #2711), any other once
  const { trial, times } = givenTrial({ held: [HELD, HELD, HELD, HELD, null], never: [SLOW], turns: [SLOW, WRONG], wrong: [WRONG] });
  const { registrations, refused } = await loadInstalled(dir, { verify: verifyEd25519, trial });
  assert.equal(registrations.length, 0);
  assert.deepEqual(refused.filter((r) => r.late).map((r) => r.id).sort(), [held.id, never.id, turns.id].sort());
  const hosted = new Map(), taken = [], waits = [], logs = [];
  // the node closes at the eighth wait
  await askAgain(lateGames({ hosted, installed: refused.filter((r) => r.late), verify: verifyEd25519, check: await lateHere(trial), onHosted: (g) => taken.push(toHex(g.gameId)) }),
    { wait: async (ms) => { waits.push(ms); return waits.length < 8; }, log: (l) => logs.push(l), advertised: () => new Set([never.id, held.id]) });
  assert.deepEqual([...hosted.keys()], [held.id]);
  assert.deepEqual(taken, [held.id]);
  assert.equal(times('never'), 2 + LATE_PAUSES_MS.length, 'asked past the four pauses: the reason is still time');
  assert.equal(times('turns'), 2, 'refused for what it is when asked again: not asked after that');
  assert.equal(times('wrong'), 1, 'refused for what it is at the start: never asked again');
  const [p1, p2, p3, p4] = LATE_PAUSES_MS;
  assert.deepEqual(waits, [p1, LATE_GAP_MS, LATE_GAP_MS, p2, p3, p4, p4, p4], 'one at a time, with a gap, after growing pauses, then at the last one');
  assert.match(logs[0], /off for time only: .*asked again in \d+ s, ask 1 of 4/);
  assert.ok(!logs[0].includes('late-wrong'), logs[0]);
  assert.match(logs.at(-1), /every 3600 s until it is for something else; this node's advertisement names late-never [0-9a-f]{16}, which it does not host$/);
  assert.ok(logs.some((l) => /late-wrong|late-turns .*refused, not asked again/.test(l)), logs.join('\n'));
});

test('#7586: the automatic update asks a version refused only for time again after four growing pauses, then after a day, any other after a day', async () => {
  const { updateRefusals, LATE_PAUSES_MS } = await import('../src/late-games.js');
  const DAY = 24 * 3600000;
  let now = 1000;
  const refusals = updateRefusals({ keepMs: DAY, max: 3, now: () => now });
  const waited = (id) => { const from = now; while (refusals.waits(id)) now += 1000; return now - from; };
  assert.equal(refusals.waits('new'), false);
  const asks = [];
  for (let n = 0; n < LATE_PAUSES_MS.length + 2; n++) { refusals.refused('slow', { outOfTime: true }); asks.push(waited('slow')); }
  assert.deepEqual(asks, [60000, 300000, 900000, 3600000, DAY, DAY]);
  refusals.refused('slow', { outOfTime: false, why: SLOW });
  assert.equal(waited('slow'), DAY, 'the words of a refusal decide nothing');
  refusals.refused('slow', { outOfTime: true });
  assert.equal(waited('slow'), LATE_PAUSES_MS[0], 'counted anew after a refusal for something else');
  for (const id of ['a', 'b', 'c', 'd']) refusals.refused(id);
  assert.deepEqual(['a', 'b', 'c', 'd'].map(refusals.waits), [false, true, true, true], 'the oldest goes');
});

test('#7586: only the node\'s own deadline makes a refusal one for time: a core\'s message, a game\'s name and a bad signature do not', async () => {
  const words = 'did not stop within 1 ms';
  const spins = pkgOf('export const DECIDE = { name: "spins", decide(moves) { while (moves.length) {} } };', { name: 'spins' });
  const says = pkgOf(`export const DECIDE = { name: "says", decide() { throw new Error("${words}, an earlier trial's core thread is still ending"); } };`, { name: 'says' });
  const forged = pkgOf(HONEST, { name: words });
  forged.pkg.manifest = forged.pkg.manifest.slice(0, -2) + (forged.pkg.manifest.endsWith('00') ? '01' : '00');
  const dir = mkdtempSync(join(tmpdir(), 'w7586-words-'));
  for (const g of [spins, says, forged]) installPackage(dir, g.pkg, g.id);
  const { refused } = await loadInstalled(dir, { verify: verifyEd25519 });
  const by = new Map(refused.map((r) => [r.id, r]));
  for (const g of [says, forged]) {
    assert.match(by.get(g.id).why, /did not stop within 1 ms/, 'the words reached the refusal');
    assert.deepEqual([by.get(g.id).late, by.get(g.id).lingering], [false, false], by.get(g.id).why);
  }
  assert.deepEqual([by.get(spins.id).late, by.get(spins.id).lingering], [true, false], by.get(spins.id).why);
});

test('#7586: the one another game\'s thread held back is asked first; a closing node, a removed game and a hosted one run no trial', async () => {
  const { lateGames, askAgain } = await import('../src/late-games.js');
  const order = [];
  const game = (name, why, lingering) => ({ id: name.repeat(64), name, why, lingering, ask: async () => { order.push(name); return { ok: true }; } });
  const two = [game('a', SLOW), game('b', HELD, true)];
  const said = [];
  await askAgain(two, { wait: async () => true, log: (l) => said.push(l) });
  assert.deepEqual(order, ['b', 'a']);
  assert.equal(said.at(-1), '[games] all asked: none is waiting');
  let waited = 0;
  await askAgain(two, { wait: async () => { waited++; return false; }, log: () => {} });
  assert.deepEqual([waited, order.length], [1, 2], 'the node is closing: nothing more is asked');

  const removed = tagged('removed'), taken = tagged('taken'), during = tagged('during');
  const dir = mkdtempSync(join(tmpdir(), 'w7586-gone-'));
  const at = installPackage(dir, removed.pkg, removed.id);
  installPackage(dir, taken.pkg, taken.id);
  installPackage(dir, during.pkg, during.id);
  const { trial } = givenTrial({ removed: [SLOW], taken: [SLOW], during: [SLOW] });
  const { refused } = await loadInstalled(dir, { verify: verifyEd25519, trial });
  const hosted = new Map(), logs = [], checked = [];
  // the operator removes `during` while its check runs, and the check still passes
  const check = async (job) => { checked.push(job.id); renameSync(job.dir, `${job.dir}.removed-meanwhile`); return { ok: true }; };
  const games = lateGames({ hosted, installed: refused, verify: verifyEd25519, check });
  renameSync(at, `${at}.removed-by-the-operator`);
  hosted.set(taken.id, {});   // an update or the owner took it meanwhile
  await askAgain(games, { wait: async () => true, log: (l) => logs.push(l) });
  assert.deepEqual(checked, [during.id], 'neither the removed game nor the hosted one is checked');
  assert.equal(logs.filter((l) => l.includes('removed from this seat meanwhile')).length, 2, logs.join('\n'));
  assert.deepEqual([...hosted.keys()], [taken.id]);
});

async function refusedForTime(tag) {
  const game = tagged(tag);
  const dir = mkdtempSync(join(tmpdir(), 'w7586-seat-'));
  const at = installPackage(dir, game.pkg, game.id);
  const { refused } = await loadInstalled(dir, { verify: verifyEd25519, trial: givenTrial({ [tag]: [SLOW] }).trial });
  return { game, dir, at, refused };
}

test('#7586: two late checks run at once and hold no part of the node\'s thread: its event loop turns while they run', async () => {
  const { checkApart } = await import('../src/late-games.js');
  const { game, at } = await refusedForTime('apart'), other = await refusedForTime('beside');
  let turns = 0, on = true;
  const turn = () => { turns++; if (on) setImmediate(turn); };
  setImmediate(turn);
  const jobs = [{ dir: at, id: game.id, parents: [] }, { dir: other.at, id: other.game.id, parents: [] }];
  const got = await Promise.all(jobs.map((job) => checkApart(job)));
  on = false;
  // one refused only for time is asked again, as the node asks it again (kanban #7794)
  for (const [i, job] of jobs.entries()) for (let n = 0; n < 5 && got[i].outOfTime; n++) got[i] = await checkApart(job);
  assert.deepEqual(got, [{ ok: true }, { ok: true }]);
  // a check on this thread waits with Atomics.wait and answers in microtasks: not one turn
  assert.ok(turns > 100, `${turns} turns of the loop during the check`);
});

test('#7586: a checking thread that ends before it answers is no verdict: the game is asked again, and a later check passes', async () => {
  const { checkApart, askAgain, LATE_PAUSES_MS } = await import('../src/late-games.js');
  const { Worker } = await import('node:worker_threads');
  const { game, at } = await refusedForTime('cut');
  const job = { dir: at, id: game.id, parents: [] };
  // the real checking thread, ended as soon as it runs
  const cut = (j) => { const w = new Worker(new URL('../src/late-games.js', import.meta.url), { workerData: { arenaLateGame: j } }); w.once('online', () => w.terminate()); return w; };
  const ended = await checkApart(job, { spawn: cut });
  assert.deepEqual([ended.ok, ended.again], [false, true], ended.why);
  assert.deepEqual(await checkApart(job), { ok: true });
  const threw = await checkApart(job, { spawn: () => new Worker('throw new Error("out of memory")', { eval: true }) });
  assert.deepEqual([threw.again, /out of memory/.test(threw.why)], [true, true], threw.why);
  let asked = 0;
  const dies = { id: 'd'.repeat(64), name: 'dies', why: SLOW, ask: () => { asked++; return checkApart(job, { spawn: () => new Worker('process.exit(1)', { eval: true }) }); } };
  let left = LATE_PAUSES_MS.length + 1;
  await askAgain([dies], { wait: async () => left-- > 0, log: () => {} });
  assert.equal(asked, LATE_PAUSES_MS.length + 1);
});

test('#7586: a seat starts though its advertisement names a game off for time, and lists it at GET /games once it passes', async () => {
  const { openStore } = await import('../src/store.js');
  const { serve } = await import('../src/server.js');
  const { contractFor, b32 } = await import('./window-fixture.js');
  const { encodeRoundContract, encodeEntryContract, roundId: roundIdOf } = await import('../../arena-protocol/src/contracts.js');
  const { game, dir, refused } = await refusedForTime('wired');
  const contract = { ...contractFor([]), gameId: Buffer.from(game.id, 'hex') };
  const entry = { roundId: roundIdOf(contract), playerPubkey: b32(0x55), sessionPubkey: b32(0x57), stakeCommitment: b32(0x58), stakeMsat: 0n, feeMsat: 0n,
    donationMsat: 0n, joinTick: 0, worldSecret: b32(0x56), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  const post = async (node, path, body) => (await (await fetch(`http://127.0.0.1:${node.port}${path}`, { method: 'POST', body })).text()).trim();
  const serveWith = (hostedGames, lateWait) => serve(openStore(':memory:'), { port: 0, chain: 'bitcoin-regtest', plugins: [], pluginsDir: dir,
    lateInstalled: refused, lateWait, ownAdvert: { hostedGames } });
  // closed should it start after all, so the run ends
  await assert.rejects(async () => (await serveWith([new Uint8Array(32)], () => new Promise(() => {}))).close(), /it does not host/);
  let open;
  const gate = new Promise((ok) => { open = ok; });
  const node = await serveWith([Buffer.from(game.id, 'hex')], () => gate);
  try {
    const listed = async () => (await (await fetch(`http://127.0.0.1:${node.port}/games`)).json()).games.map((g) => g.id);
    assert.deepEqual(await listed(), []);
    assert.match(await post(node, '/round', encodeRoundContract(contract)), /^this node does not host game /);
    assert.match(await post(node, '/entry', encodeEntryContract(entry)), /does not host game/);
    open(true);
    let now = [];
    for (let i = 0; i < 300 && !now.length; i++) { await new Promise((ok) => setTimeout(ok, 100)); now = await listed(); }
    assert.deepEqual(now, [game.id]);
    const after = await post(node, '/entry', encodeEntryContract(entry));
    assert.ok(after && !after.includes('does not host'), `the refusal outlived the hosting: ${after}`);
  } finally { await node.close(); }
});
