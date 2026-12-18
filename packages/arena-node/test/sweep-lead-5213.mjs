// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Run from packages/arena-node/test: [SWEEP_BUILD=<name> SWEEP_REV=<git rev>] ARENA_TEST_APPS=0 node sweep-lead-5213.mjs [--wall] [mix,...|all|reserve] [start,...]
// > <name>.log, then node sweep-lead-5213.mjs --table <name>.log... (a build named parent is the one the others are compared with). Not a test
// file: the simulated grid takes a few minutes, --wall (the real clock) about 20.
//
// kanban #5213: lead(k) of the last eligible slot over a grid of start times (ms after cutoff(k)) and delay mixes. One set of seven seats; each case
// opens its own round on them, places O1 (before cutoff(k-1)) and O2 (after it), sets up k-1 as the mix says, leads k on k's leader from the start
// time, and prints one SWEEP line: when lead() was back against k's limit, and whether O1 and O2 are CERTIFIED at every seat 500 ms later.
// By default on the simulated clock (lead-sim-5213.js). --wall runs the same cases on the real clock and the seats' real doors, as a check that the
// simulation matches them.
// SWEEP_REV loads src/order-batch.js as it is at that revision (a load hook: the module keeps its URL, so its own imports are this tree's);
// SWEEP_PATCH, a JSON list of [from, to], replaces text in that source first.
// SWEEP_COST=1 adds what each simulated lead cost the leader: main-thread CPU and bytes allocated (the other seats' handlers taken out, the
// simulation's own work left in), the timers order-batch.js set and the ones that fired, its requests with their bytes, and the real ms from
// the call of lead() to its first request.
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';

const REV = process.env.SWEEP_REV || null;
if (REV) {
  let source = execFileSync('git', ['show', `${REV}:packages/arena-node/src/order-batch.js`], { encoding: 'utf8', maxBuffer: 1 << 26 });
  for (const [from, to] of JSON.parse(process.env.SWEEP_PATCH || '[]')) {
    if (!source.includes(from)) throw new Error(`SWEEP_PATCH: no ${from} in ${REV}`);
    source = source.replace(from, to);
  }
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
  held3: { signers: true, get: { slow: 650, s2: 650, s3: 650 } },
  refresh550: { signers: true, get: { slow: 700 }, void: { slow: 550, s2: 550, s3: 550 } },
  refresh650: { signers: true, get: { slow: 700 }, void: { slow: 650, s2: 650, s3: 650 } },
};
// THE 50 ms RESERVE (re-review w3v9, High 1): cells where the parent certifies O1 and O2 in time and the reserve before k's set certifies neither.
// Recorded, not judged: the reserve waits for the spec ruling (#spec 103906). `reserve` runs them; --table lists them apart from the grid.
const RESERVE_MIXES = { g600x3: { get: { slow: 600, s2: 600, s3: 600 } } };
const RESERVE = { g62x3: [1865, 1870, 1875, 1880], g600x3: [1325, 1330, 1335, 1340] };
const STARTS = [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1750, 1780, 1800, 1850, 1900, 1950, 1960, 1980];
const CONTROLS = [['gather', 'g480x3', 1100], ['late', 'g62x3', 1780], ['refresh', 'refresh', 100], ['expiry', 'expiry', 1960], ['held3', 'held3', 1000],
  ['held3', 'held3', 1100], ['r550', 'refresh550', 0], ['r550', 'refresh550', 100], ['r650', 'refresh650', 0], ['r650', 'refresh650', 100],
  ['g480x1', 'g480x1', 1600], ['refresh', 'refresh', 1950], ['decided', 'decided', 1950], ['decided', 'decided', 1960]];

const args = process.argv.slice(2);
const wall = args[0] === '--wall';
if (wall) args.shift();
if (args[0] === '--table') table(args.slice(1));
else if (args[0] === 'reserve') await sweep(Object.entries(RESERVE).flatMap(([m, starts]) => starts.map((s) => [m, s])));
else {
  const mixes = args[0] && args[0] !== 'all' ? args[0].split(',') : Object.keys(MIXES), starts = args[1] ? args[1].split(',').map(Number) : STARTS;
  await sweep(mixes.flatMap((m) => starts.map((s) => [m, s])));
}

function table(logs) {
  const builds = new Map(), reserved = new Map();
  for (const f of logs) for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (!l.startsWith('SWEEP {')) continue;
    const d = JSON.parse(l.slice(6)), into = RESERVE[d.mix]?.includes(d.start) ? reserved : builds;
    if (!into.has(d.build)) into.set(d.build, new Map());
    into.get(d.build).set(`${d.mix}@${d.start}`, d);
  }
  const kept = (d, o) => d[o] >= (MIXES[d.mix]?.reach ?? 7);
  const late = (d) => d.end >= d.limit;
  const stray = (d) => !d.ok && /[^A]/.test(d.kAt + d.kAfter);
  const cell = (d) => (!d ? ' ' : d.error ? '?' : `${kept(d, 'O1') && kept(d, 'O2') ? '+' : kept(d, 'O2') ? 'o' : '-'}${late(d) ? '!' : ''}${stray(d) ? '#' : ''}`);
  const mixes = [...new Set([...builds.values()].flatMap((b) => [...b.values()].map((d) => d.mix)))];
  const starts = [...new Set([...builds.values()].flatMap((b) => [...b.values()].map((d) => d.start)))].sort((a, b) => a - b);
  for (const [name, b] of builds) {
    const all = [...b.values()], ran = all.filter((d) => !d.error);
    console.log(`\n${name}: + O1 and O2 kept, o O2 kept, - O2 lost, ! back at or past the limit, # k held after a refusal, ? inconclusive`);
    console.log('start       ' + starts.map((s) => String(s).padStart(5)).join(''));
    for (const m of mixes) console.log(m.padEnd(12) + starts.map((s) => cell(b.get(`${m}@${s}`)).padStart(5)).join(''));
    console.log(`  cases ${all.length}, inconclusive ${all.length - ran.length}, late ${ran.filter(late).length}, k held after a refusal ${ran.filter(stray).length}, `
      + `O2 lost ${ran.filter((d) => !kept(d, 'O2')).length}, O1 lost ${ran.filter((d) => !kept(d, 'O1')).length}`);
    const r = [...(reserved.get(name) || new Map()).values()];
    if (r.length) console.log(`  the 50 ms reserve, waiting for the spec ruling (#spec 103906), not judged: ${r.map((d) => `${d.mix}@${d.start} ${cell(d)} (back +${d.end ?? '?'}, O1 ${d.O1}, O2 ${d.O2})`).join('; ')}`);
    console.log('  controls: ' + CONTROLS.map(([c, m, s]) => { const d = b.get(`${m}@${s}`); return `${c} ${s} ${d ? `${cell(d)} (back +${d.end ?? '?'}, O1 ${d.O1}, O2 ${d.O2})` : 'not run'}`; }).join('; '));
  }
  const parent = builds.get('parent');
  if (!parent) return;
  for (const [name, b] of builds) {
    if (name === 'parent') continue;
    const worse = [...b].filter(([key, d]) => !d.error && parent.get(key) && !parent.get(key).error && ['O1', 'O2'].some((o) => kept(parent.get(key), o) && !kept(d, o)));
    const inTime = worse.filter(([key]) => !late(parent.get(key)));
    console.log(`\n${name} keeps less than the parent (an order the parent certified at every seat it can reach): ${worse.length}, ${inTime.length} of them with the parent back in time`);
    for (const [key, d] of worse) {
      const p = parent.get(key);
      console.log(`  ${key.padEnd(16)} ${name}: O1 ${d.O1} O2 ${d.O2} back +${d.end} ${d.why || (d.empty ? 'empty' : '')} | parent: O1 ${p.O1} O2 ${p.O2} back +${p.end}${late(p) ? ' (past its limit)' : ''}`);
    }
  }
}

async function sweep(cases) {
  const assert = (await import('node:assert/strict')).default;
  const { schnorr } = await import('@noble/curves/secp256k1.js');
  const { lockRound, lockAndPlay, openLockRound } = await import('./lock-round-fixture.js');
  const { LOSER, wait } = await import('./window-fixture.js');
  const { skipTo, testNow } = await import('./test-clock.js');
  const { Simulation, network, MEASURED: SIM } = await import('./lead-sim-5213.js');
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
  const B = 500;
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
    const seatTurnMs = 7 * B;
    const opts = () => ({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000, alignCloseMs: seatTurnMs, closeResidueMs: seatTurnMs / 2 });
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
  const calibrate = process.env.SWEEP_CALIBRATE ? new Map() : null;
  const meter = (L, seats) => {
    const m = { timers: 0, fired: 0, requests: 0, outKB: 0, inKB: 0 };
    let seatUs = 0, seatBytes = 0;
    const allocated = () => getHeapStatistics().total_allocated_bytes;
    const simSet = globalThis.setTimeout, fetcher = L.orderBook.fetcher, handlers = [];
    globalThis.setTimeout = function setTimeout(fn, ms, ...a) {
      if (!(new Error().stack.split('\n')[2] || '').includes('/src/order-batch.js')) return simSet(fn, ms, ...a);
      m.timers++;
      return simSet((...x) => { m.fired++; fn(...x); }, ms, ...a);
    };
    L.orderBook.fetcher = async (u, o) => {
      if (m.firstAskMs === undefined) m.firstAskMs = +(performance.now() - t0).toFixed(2);
      m.requests++;
      m.outKB += (String(u).length + (o && o.body ? Buffer.byteLength(o.body) : 0)) / 1024;
      const r = await fetcher(u, o);
      m.inKB += (await r.clone().arrayBuffer()).byteLength / 1024;
      return r;
    };
    for (const d of seats) for (const name of ['proposal', 'acceptSynced', 'certify', 'applyVoid', 'voidAsk']) {
      const f = d.orderBook[name];
      d.orderBook[name] = (...a) => {
        const c = process.threadCpuUsage(), b = allocated();
        try { return f.apply(d.orderBook, a); } finally { const e = process.threadCpuUsage(c); seatUs += e.user + e.system; seatBytes += allocated() - b; }
      };
      handlers.push([d, name]);
    }
    const c0 = process.threadCpuUsage(), b0 = allocated(), t0 = performance.now();
    return () => {
      const e = process.threadCpuUsage(c0), bytes = allocated() - b0;
      globalThis.setTimeout = simSet;
      L.orderBook.fetcher = fetcher;
      for (const [d, name] of handlers) delete d.orderBook[name];
      return { ...m, outKB: +m.outKB.toFixed(1), inKB: +m.inKB.toFixed(1), cpuMs: +((e.user + e.system - seatUs) / 1000).toFixed(2), allocKB: Math.round((bytes - seatBytes) / 1024) };
    };
  };
  const oneCase = async (mixName, start) => {
    const mix = MIXES[mixName] || RESERVE_MIXES[mixName];
    const w = await round();
    const close = Number(w.c.entryCloseMs);
    assert.equal(close % (7 * B), 3.5 * B, 'setup: the close is on its grid');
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
    const cutoff = Lk.orderBook.cutoffOf(k);
    const calls = new Map(), trace = [];
    const pick = (tab, to, path) => {
      const r = Object.keys(role).find((x) => role[x] === to);
      if (!tab || tab[r] === undefined) return 0;
      const key = r + path, n = calls.get(key) || 0;
      calls.set(key, n + 1);
      return typeof tab[r] === 'function' ? tab[r](n) : tab[r];
    };
    const delayOf = (to, path, body, at) => {
      if (path === '/batch-void-ask') trace.push(['ask', at]);
      if (path === '/batch') trace.push(['post', at]);
      // a certificate delay holds k-1's certificate only (the seat behind it signs k only once it holds k-1 decided)
      const prevCert = path === '/batch-certificate' && JSON.parse(body).record.k === String(k - 1);
      return path === '/batch-proposal' ? pick(mix.get, to, path) : path === '/batch-void-ask' ? pick(mix.void, to, path) : prevCert ? pick(mix.cert, to, path) : 0;
    };
    const downOf = (to) => pick(mix.down, to, 'down');
    let got, end, atReturn, sim = null, net = null, cost = null, threw = null;
    if (wall) {
      const orig = Lk.orderBook.fetcher;
      Lk.orderBook.fetcher = async (u, o) => {
        const url = new URL(String(u)), to = w.nodes.find((d) => String(d.port) === url.port);
        const down = downOf(to);
        if (down) { await wait(down); throw new Error('unreachable (sweep)'); }
        const ms = delayOf(to, url.pathname, o && o.body, testNow() - cutoff);
        if (ms) await wait(ms);
        return orig(u, o);
      };
      skipTo(cutoff + start);
      try { got = await Lk.orderBook.lead(w.rid, k); } catch (e) { threw = e; got = {}; }
      end = testNow() - cutoff;
      atReturn = states(k);
      await wait(500);
      Lk.orderBook.fetcher = orig;
    } else {
      sim = new Simulation(cutoff + start).start();
      const serviceMs = calibrate ? {} : SIM.serviceMs;
      net = network(sim, w.nodes, { latencyMs: SIM.latencyMs, serviceMs,
        delay: (from, to, url, o) => (from === Lk ? delayOf(to, url.pathname, o && o.body, sim.t - cutoff) : 0),
        down: (from, to) => (from === Lk ? downOf(to) : 0) });
      if (calibrate) for (const d of w.nodes) for (const m of ['proposal', 'acceptSynced', 'certify', 'applyVoid', 'voidAsk']) {
        const f = d.orderBook[m].bind(d.orderBook);
        d.orderBook[m] = (...a) => { const t = performance.now(), r = f(...a); const add = () => { const l = calibrate.get(m) || []; l.push(performance.now() - t); calibrate.set(m, l); }; if (r && typeof r.then === 'function') r.then(add); else add(); return r; };
      }
      const metered = process.env.SWEEP_COST ? meter(Lk, w.nodes.filter((d) => d !== Lk)) : null;
      try { got = await sim.until(Lk.orderBook.lead(w.rid, k)); } catch (e) { threw = e; got = {}; }
      if (metered) cost = metered();
      end = sim.t - cutoff;
      atReturn = states(k);
      await sim.advance(500);
    }
    // a lead that threw ran no case: its row is inconclusive (?), whatever the seats hold after it
    const line = threw ? { build, mode: wall ? 'wall' : 'sim', mix: mixName, start, error: `threw: ${String(threw.message).slice(0, 200)}` } : { build, mode: wall ? 'wall' : 'sim', mix: mixName, start, B, end, limit: Math.min(Lk.orderBook.maxLagMs, 7 * B), ok: got.ok, state: got.state, empty: got.empty,
      certified: got.certified, heldBy: got.heldBy, why: got.why && String(got.why).slice(0, 90),
      kAt: atReturn.map((x) => x[0]).join(''), kAfter: states(k).map((x) => x[0]).join(''), prevAfter: states(k - 1).map((x) => x[0]).join(''),
      O1: keptAt(O1), O2: keptAt(O2), ask: trace.find((t) => t[0] === 'ask')?.[1] ?? null, post: trace.find((t) => t[0] === 'post')?.[1] ?? null, ...(cost ? { cost } : {}) };
    if (sim) {
      await sim.stop();
      net.restore();
      if (calibrate) for (const d of w.nodes) for (const m of ['proposal', 'acceptSynced', 'certify', 'applyVoid', 'voidAsk']) delete d.orderBook[m];
      skipTo(sim.t + 1);
    }
    console.log('SWEEP ' + JSON.stringify(line));
    await wait(200);   // the next round's clock starts after this one's posts settle
  };
  const t = Date.now();
  try {
    for (const [mix, s] of cases) {
      try { await oneCase(mix, s); } catch (e) { console.log('SWEEP ' + JSON.stringify({ build, mode: wall ? 'wall' : 'sim', mix, start: s, error: String(e.message).slice(0, 200) })); }
    }
  } finally {
    if (calibrate) for (const [m, l] of calibrate) { l.sort((a, b) => a - b); console.log(`CALIBRATE ${m} n ${l.length} median ${l[l.length >> 1].toFixed(2)} ms p90 ${l[Math.floor(l.length * 0.9)].toFixed(2)} ms`); }
    console.log(`SWEEPDONE ${build} ${wall ? 'wall' : 'sim'} ${cases.length} cases in ${Math.round((Date.now() - t) / 1000)} s`);
    if (first) await first.close();
    process.exit(0);
  }
}
