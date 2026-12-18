// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Run from packages/arena-node/test: [SWEEP_BUILD=<name> SWEEP_REV=<git rev>] ARENA_TEST_APPS=0 node sweep-lead-5213.mjs [mix,...|all] [start,...] > <name>.log,
// then node sweep-lead-5213.mjs --table <name>.log... (a build named parent is the one the others are compared with). Not a test file: ~14 min a grid.
//
// kanban #5213: lead(k) of the last eligible slot over a grid of start times (ms after cutoff(k)) and delay mixes. One set of seven seats; each case
// opens its own round on them, places O1 (before cutoff(k-1)) and O2 (after it), sets up k-1 as the mix says, leads k on k's leader from the start
// time, and prints one SWEEP line: when lead() was back against k's limit, and whether O1 and O2 are CERTIFIED at every seat 500 ms later.
// SWEEP_REV loads src/order-batch.js as it is at that revision (a load hook: the module keeps its URL, so its own imports are this tree's).
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const REV = process.env.SWEEP_REV || null;
if (REV) {
  const source = execFileSync('git', ['show', `${REV}:packages/arena-node/src/order-batch.js`], { encoding: 'utf8', maxBuffer: 1 << 26 });
  registerHooks({ load(url, context, next) { return url.endsWith('/arena-node/src/order-batch.js') ? { format: 'module', source, shortCircuit: true } : next(url, context); } });
}

// who signed k-1 {O1} before k's lead, and the delays k's leader meets on its own requests. Roles: Lp (k-1's leader), L2 (k-2's), Lk, s1 (a fourth
// signer), slow, s2, s3 (the three others). get, void, cert: { role: ms or (n: that seat's earlier asks of the kind) => ms } before a proposal GET, a
// void ask, k-1's certificate; down: the seat's requests fail after ms. reach: the seats that can hold k 500 ms after the lead (default 7).
const MIXES = {
  g62x3: { get: { slow: 62, s2: 62, s3: 62 } },
  g480x3: { get: { slow: 480, s2: 480, s3: 480 } },
  g480x1: { get: { slow: 480 } },
  decided: { decided: true },
  pend: { signers: true },
  void340: { signers: true, void: { slow: 340, s2: 340, s3: 340 } },
  refresh: { signers: true, get: { slow: 900 }, void: { slow: 340, s2: 340, s3: 340 } },
  expiry: { signers: true, get: { Lp: 300 } },
  slowcert: { signers: true, get: { Lp: (n) => (n === 0 ? 950 : 10) }, cert: { Lp: 965 } },
  certs3: { signers: true, get: { Lp: (n) => (n === 0 ? 950 : 10) }, cert: { slow: 965, s2: 965, s3: 965 } },
  prevdown: { down: { Lp: 700 }, reach: 6 },
  prevdownp: { signers: true, down: { Lp: 700 }, reach: 6 },
};
const STARTS = [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1750, 1780, 1800, 1850, 1900, 1950, 1960, 1980];
// the review cases this grid must show (re-review of w3v7): a loss or overrun on f03f09130c, and expiry an overrun on the parent a5d6a25e21
const CONTROLS = [['gather', 'g480x3', 1100], ['late', 'g62x3', 1780], ['refresh', 'refresh', 100], ['expiry', 'expiry', 1960]];

if (process.argv[2] === '--table') table(process.argv.slice(3));
else await sweep(process.argv[2] && process.argv[2] !== 'all' ? process.argv[2].split(',') : Object.keys(MIXES), process.argv[3] ? process.argv[3].split(',').map(Number) : STARTS);

// a cell: '+' O1 and O2 certified at every seat that can hold them, 'o' O2 only, '-' O2 not; '!' lead() back at or past its limit; '?' the case
// could not run (a setup guard, no fitting interval): inconclusive, never a pass
function table(logs) {
  const builds = new Map();
  for (const f of logs) for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (!l.startsWith('SWEEP {')) continue;
    const d = JSON.parse(l.slice(6));
    if (!builds.has(d.build)) builds.set(d.build, new Map());
    builds.get(d.build).set(`${d.mix}@${d.start}`, d);
  }
  const kept = (d, o) => d[o] >= (MIXES[d.mix]?.reach ?? 7);
  const late = (d) => d.end >= d.limit;
  const cell = (d) => (!d ? ' ' : d.error ? '?' : `${kept(d, 'O1') && kept(d, 'O2') ? '+' : kept(d, 'O2') ? 'o' : '-'}${late(d) ? '!' : ''}`);
  const mixes = [...new Set([...builds.values()].flatMap((b) => [...b.values()].map((d) => d.mix)))];
  const starts = [...new Set([...builds.values()].flatMap((b) => [...b.values()].map((d) => d.start)))].sort((a, b) => a - b);
  for (const [name, b] of builds) {
    const all = [...b.values()];
    console.log(`\n${name}: + O1 and O2 kept, o O2 kept, - O2 lost, ! back at or past the limit, ? inconclusive`);
    console.log('start     ' + starts.map((s) => String(s).padStart(5)).join(''));
    for (const m of mixes) console.log(m.padEnd(10) + starts.map((s) => cell(b.get(`${m}@${s}`)).padStart(5)).join(''));
    console.log(`  cases ${all.length}, inconclusive ${all.filter((d) => d.error).length}, late ${all.filter((d) => !d.error && late(d)).length}, `
      + `O2 lost ${all.filter((d) => !d.error && !kept(d, 'O2')).length}, O1 lost ${all.filter((d) => !d.error && !kept(d, 'O1')).length}`);
    console.log('  controls: ' + CONTROLS.map(([c, m, s]) => { const d = b.get(`${m}@${s}`); return `${c} ${d ? `${cell(d)} (back +${d.end ?? '?'}, O1 ${d.O1}, O2 ${d.O2})` : 'not run'}`; }).join('; '));
  }
  const parent = builds.get('parent');
  if (!parent) return;
  for (const [name, b] of builds) {
    if (name === 'parent') continue;
    const worse = [...b].filter(([key, d]) => !d.error && parent.get(key) && !parent.get(key).error && ['O1', 'O2'].some((o) => kept(parent.get(key), o) && !kept(d, o)));
    console.log(`\n${name} keeps less than the parent (an order the parent certified at every seat it can reach): ${worse.length}`);
    for (const [key, d] of worse) {
      const p = parent.get(key);
      console.log(`  ${key.padEnd(15)} ${name}: O1 ${d.O1} O2 ${d.O2} back +${d.end} ${d.why || (d.empty ? 'empty' : '')} | parent: O1 ${p.O1} O2 ${p.O2} back +${p.end}${late(p) ? ' (past its limit)' : ''}`);
    }
  }
}

async function sweep(mixes, starts) {
  const assert = (await import('node:assert/strict')).default;
  const { schnorr } = await import('@noble/curves/secp256k1.js');
  const { lockRound, lockAndPlay, openLockRound } = await import('./lock-round-fixture.js');
  const { LOSER, wait } = await import('./window-fixture.js');
  const { skipTo, testNow } = await import('./test-clock.js');
  const { NEXTBLOCK } = await import('../../nextblock/plugin/nextblock.js');
  const { testAttestedGame } = await import('./plugins/sign.js');
  const { TEST_DONATION_SET_KEYS_REGTEST } = await import('../../arena-protocol/src/test-donation-set-keys-regtest.js');
  const { donationSetId } = await import('../../arena-protocol/src/donation.js');
  const { UP_DOWN_OUTCOMES } = await import('../../arena-protocol/src/up-down.js');
  const { bookBatchId, YES, NO } = await import('../../arena-protocol/src/order-book.js');
  const { toHex } = await import('../../arena-protocol/src/hash.js');
  const { Roster } = await import('../src/roster.js');
  // a seat reads at most 8 censuses a minute of rounds it does not hold: the sweep opens one round per case on the same seats
  Roster.FOREIGN_DERIVE_MAX = 1e6;
  const build = process.env.SWEEP_BUILD || REV || 'work';
  const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5213f', outcomes: [...UP_DOWN_OUTCOMES] });
  const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: new Uint8Array(32), configHash: new Uint8Array(32), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n };
  let players = 0, first = null;
  const player = () => { const n = ++players, key = new Uint8Array(32).fill(0x5a); key[0] = n >> 8; key[1] = n & 255; return { ...LOSER, name: `sw5213${n}`, key, worldSecret: new Uint8Array(32) }; };
  const setOf = (rid, k, L, orders) => {
    const ids = orders.map((o) => toHex(o.eid)).sort();
    const id = bookBatchId({ roundId: rid, k: BigInt(k), orderIds: ids });
    return { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)) };
  };
  const round = async () => {
    const opts = () => ({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000 });
    let w = null;
    // a seat may not have read a new round's census yet ("ask again shortly"): the round is drafted again a moment later
    for (let tries = 0; !w; tries++) {
      try {
        w = first ? await openLockRound(first, opts())
          : (first = await lockRound({ ...opts(), serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } }));
      } catch (e) { if (tries >= 40 || !/ask again shortly/.test(e.message)) throw e; await wait(250); }
    }
    skipTo(Number(w.c.committeeTimeMs) + 100);
    return w;
  };
  const oneCase = async (mixName, start) => {
    const mix = MIXES[mixName];
    const w = await round();
    const close = Number(w.c.entryCloseMs);
    let B = null;
    for (let b = 500; b <= 540; b++) if (close % b >= 0.4 * b) { B = b; break; }
    assert.ok(B, 'setup: no interval of 500-540 ms fits the close');
    for (const d of w.nodes) d.orderBook.intervalMs = B;
    const k = Math.floor(close / B);
    const leaderOf = (kk) => w.nodes.find((d) => d.orderBook.leads(w.rid, kk));
    const Lk = leaderOf(k), Lp = leaderOf(k - 1), L2 = leaderOf(k - 2);
    assert.ok(Lk.orderBook.cutoffOf(k + 1) > close + B && Lk.orderBook.cutoffOf(k) <= close + B, 'setup: k is the last slot');
    const order = (pick, price) => lockAndPlay(w, player(), { noMarks: true, pick, order: { price } });
    const O1 = await order(YES, 52000n), O2 = await order(NO, 50000n);
    const recv = (o) => w.nodes.map((d) => d.round.db.prepare('SELECT received_ms FROM market_orders WHERE order_id = ?').get(toHex(o.eid))).filter(Boolean).map((r) => Number(r.received_ms));
    assert.ok(Math.max(...recv(O2)) < k * B, 'setup: both orders placed before cutoff(k-1)');
    for (const d of w.nodes) d.round.db.prepare('UPDATE market_orders SET received_ms = ? WHERE order_id = ?').run(k * B + 20, toHex(O2.eid));
    const [s1, s2, slow, s3] = w.nodes.filter((d) => ![Lk, Lp, L2].includes(d));
    const role = { Lp, L2, Lk, s1, s2, slow, s3 };
    skipTo(k * B + 30);
    const prev = setOf(w.rid, k - 1, Lp, [O1]);
    const sign = (d) => { const x = d.orderBook.accept(w.rid, prev); assert.ok(x.ok, x.why); return { seat: x.seat, signature: x.signature }; };
    if (mix.signers) for (const d of [Lp, s1, L2, Lk]) sign(d);
    if (mix.decided) {
      const sigs = [Lp, s1, L2, Lk, s2].map(sign);
      for (const d of w.nodes) { const x = d.orderBook.certify(w.rid, { record: prev, sigs }); assert.ok(x.ok, x.why); }
    }
    const states = (kk) => w.nodes.map((d) => d.orderBook.batchState(w.rid, kk));
    // the seats where O is in a batch they hold CERTIFIED
    const keptAt = (o) => w.nodes.filter((d) => { const r = d.round.db.prepare('SELECT batch FROM market_orders WHERE order_id = ?').get(toHex(o.eid)); return r && r.batch !== null && d.orderBook.batchState(w.rid, Number(r.batch)) === 'CERTIFIED'; }).length;
    const offset = () => testNow() - Lk.orderBook.cutoffOf(k);
    const calls = new Map(), trace = [];
    const pick = (table, url) => {
      for (const [r, ms] of Object.entries(table || {})) {
        if (!url.includes(`:${role[r].port}/`)) continue;
        const key = r + url.split('?')[0], n = calls.get(key) || 0;
        calls.set(key, n + 1);
        return typeof ms === 'function' ? ms(n) : ms;
      }
      return 0;
    };
    const orig = Lk.orderBook.fetcher;
    Lk.orderBook.fetcher = async (u, o) => {
      const url = String(u);
      const down = pick(mix.down, url);
      if (down) { await wait(down); throw new Error('unreachable (sweep)'); }
      // a certificate delay holds k-1's certificate only (the seat behind it signs k only once it holds k-1 decided)
      const prevCert = url.includes('/batch-certificate') && JSON.parse(o.body).record.k === String(k - 1);
      const ms = url.includes('/batch-proposal') ? pick(mix.get, url) : url.includes('/batch-void-ask') ? pick(mix.void, url) : prevCert ? pick(mix.cert, url) : 0;
      if (url.includes('/batch-void-ask')) trace.push(['ask', offset()]);
      if (url.includes('/batch?')) trace.push(['post', offset()]);
      if (ms) await wait(ms);
      return orig(u, o);
    };
    skipTo(Lk.orderBook.cutoffOf(k) + start);
    let got;
    try { got = await Lk.orderBook.lead(w.rid, k); } catch (e) { got = { ok: false, why: `threw: ${e.message}` }; }
    const end = offset(), atReturn = states(k);
    await wait(500);
    const line = { build, mix: mixName, start, B, end, limit: Math.min(Lk.orderBook.maxLagMs, 7 * B), ok: got.ok, state: got.state, empty: got.empty,
      certified: got.certified, heldBy: got.heldBy, why: got.why && String(got.why).slice(0, 90),
      kAt: atReturn.map((x) => x[0]).join(''), kAfter: states(k).map((x) => x[0]).join(''), prevAfter: states(k - 1).map((x) => x[0]).join(''),
      O1: keptAt(O1), O2: keptAt(O2), ask: trace.find((t) => t[0] === 'ask')?.[1] ?? null, post: trace.find((t) => t[0] === 'post')?.[1] ?? null };
    Lk.orderBook.fetcher = orig;
    console.log('SWEEP ' + JSON.stringify(line));
    await wait(200);   // the next round's clock starts after this one's posts settle
  };
  const t = Date.now();
  try {
    for (const mix of mixes) for (const s of starts) {
      try { await oneCase(mix, s); } catch (e) { console.log('SWEEP ' + JSON.stringify({ build, mix, start: s, error: String(e.message).slice(0, 200) })); }
    }
  } finally {
    console.log(`SWEEPDONE ${build} ${mixes.length}x${starts.length} in ${Math.round((Date.now() - t) / 1000)} s`);
    if (first) await first.close();
    process.exit(0);
  }
}
