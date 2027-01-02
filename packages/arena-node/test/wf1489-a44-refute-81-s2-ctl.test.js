// kanban #1489 refute (skeptic 2) of #1787/#2179: the hand-on is one best-effort post, at the instant the seat takes it.
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SM-4 (MARKET_STATE): each seat decides OPEN -> ATTESTED or OPEN -> VOID on ITS OWN arrival time against the deadline D. The #1787
// fix posts a fresh attestation on to the settlement seats once, at the moment it is taken, 3 s bounded, never again: (1) a stranger
// who times his post to land at seat a just before D wins the race against the seat-to-seat link - the hand-on lands at b after D,
// b refuses it and is VOID; (2) a seat b that is restarting (unreachable) for the one moment a hands it on never gets it - the
// daemon's retry to a is "held already" (200, not handed on again), and the daemon reaches b after D. FINAL at a, VOID at b.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { LOSER } from './window-fixture.js';
import { skipTo, skipBy, testNow, holdClock, releaseClock } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const STAKE = 1_000_000n;
const TERMS = { nodeFeeBps: 50, donationBps: 50, question: 'Where does BTC/USD close?', resolveAfterCloseMs: 60000n, deadlineAfterResolveMs: 60000n, sourceRule: 'median of three test feeds' };
const player = (n) => ({ ...LOSER, name: `s${n}`, key: b32(0x58 + n), worldSecret: b32(0) });
// HOW LONG BEFORE THE DEADLINE THE POST TO SEAT A IS MADE in mode 'latency', on the shared clock: a control must not depend on the machine's
// speed, and with 20 ms of lead a loaded runner reached seat b only after the deadline (kanban #8251).
const LEAD_MS = 10000;

// a link from seat a to seat b: `mode` 'latency' lets `ms` of the shared clock pass in transit, 'down' drops the connection (b restarting)
function link(bPort, mode, ms = 0) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url.split('?')[0]}`);
    if (mode.now === 'down') { req.socket.destroy(); return; }
    const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', async () => {
      if (mode.now === 'latency' && req.method === 'POST' && req.url.startsWith('/outcome')) skipBy(ms);
      try {
        const r = await fetch(`http://127.0.0.1:${bPort}${req.url}`, { method: req.method, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks), headers: { 'content-type': req.headers['content-type'] || 'application/octet-stream' } });
        const body = Buffer.from(await r.arrayBuffer());
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/octet-stream' }); res.end(body);
      } catch { res.writeHead(502); res.end(); }
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => new Promise((d) => { srv.closeAllConnections?.(); srv.close(() => d()); }) })));
}

async function run(tag, mode, ms, { cross = false } = {}) {
  let crossed = false;
  const M = testAttestedGame({ name: `btc-close-s2-${tag}`, outcomes: ['above 100k', 'between', 'below 90k'], marketTerms: TERMS });
  const ROUND = { gameId: M.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 60000n };
  const [A0, , A2] = M.attestors;
  const w = await lockRound({ stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000, stakeExpiryFor: (c) => marketExpiryBlocks(c, TERMS).blocks,
    serveOpts: { plugins: [NEXTBLOCK, M.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const state = { now: 'pass' };
  const l = await link(w.b.port, state, ms);
  try {
    const played = [];
    for (const [i, pick] of [0, 1].entries()) played.push(await lockAndPlay(w, player(i), { noMarks: true, pick }));
    await closeRound(w, { window: false });
    const deadlineMs = Number(w.c.entryCloseMs) + 120000;
    const body = { roundId: w.rid, outcome: 0, observedAtMs: w.c.entryCloseMs + 60000n };
    const bytes = encodeAttestation({ ...body, signatures: [A0, A2].map((a) => attestorSign(a, body)) });
    const post = (d) => fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(w.rid)}`, { method: 'POST', body: bytes }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 90)}`);
    // seat a reaches seat b through the link (the seat-to-seat path; the attestor and the stranger reach b directly)
    // (seat b's own signed address announcement, as a seat behind a tunnel or a new host posts it: a reaches b at the link)
    const ann = signAddressAnnouncement({ node: toHex(w.b.round.pubkey), endpoint: l.url, atMs: Date.now() }, (d) => schnorr.sign(d, w.b.round.identity.secret));
    const took = await fetch(`http://127.0.0.1:${w.a.port}/address-announcement`, { method: 'POST', body: JSON.stringify(ann) }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 80)}`);
    const keep = w.a.dkg.peers; w.a.dkg.peers = [l.url];
    state.now = mode;
    let atA, atA2 = null, atB = null;
    if (mode === 'latency') {
      // THE STRANGER times his post to land at seat a just before D; in this control the seat-to-seat link adds no time
      if (cross) {
        // kanban #7977: the clock passes D at seat b between its check that the attestation is timely and the time it files it at
        skipTo(deadlineMs - 1000); holdClock(); skipTo(deadlineMs - 5);
        const was = w.b.round.marketState.bind(w.b.round);
        w.b.round.marketState = (rid) => { if (!crossed && l.seen.some((s) => s.startsWith('POST /outcome'))) { crossed = true; skipBy(10); } return was(rid); };
        atA = await post(w.a); releaseClock();
        assert.ok(crossed, 'the clock passed the deadline inside seat b\'s taking');
      } else { skipTo(deadlineMs - LEAD_MS); atA = await post(w.a); }
    } else {
      // THE DAEMON reaches seat a a second before D, while seat b is restarting; a's one hand-on is lost
      skipTo(deadlineMs - 1000);
      atA = await post(w.a);
      state.now = 'pass';
      // b is back; the daemon tries a again (held already, 200: not handed on again), then reaches b after D
      atA2 = await post(w.a);
      skipTo(deadlineMs + 1000);
      atB = await post(w.b);
    }
    w.a.dkg.peers = keep; state.now = 'pass';
    skipTo(deadlineMs + 600000 + 1000);
    const stateOf = async (d) => { const o = await (await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(w.rid)}`)).json(); return o.market || o.state; };
    const states = [await stateOf(w.a), await stateOf(w.b)];
    const settled = await w.a.settlements.settle(w.rid);
    console.log(`  #1489 a44-refute-81-s2-1 ${tag}:`, JSON.stringify({ took, atA, atA2, atB, link: l.seen, states, settle: [settled.state, String(settled.why || '').slice(0, 120)] }));
    assert.match(atA, /^20[01]/, 'seat a took the attestation before the deadline');
    assert.ok(l.seen.some((s) => s.startsWith('POST /outcome')), 'seat a handed it on to seat b through the link');
    assert.equal(states[0], states[1], `the two seats of one market decide it differently: seat a ${states[0]}, seat b ${states[1]}`);
    if (cross) assert.deepEqual(states, ['FINAL', 'FINAL'], 'taken before the deadline at both');
  } finally { await l.close(); await w.close(); }
}

test('#1489 a44-refute-81-s2-CONTROL zero latency: a stranger times his post to land at seat a just before the deadline; the hand-on reaches seat b after it - FINAL at a, VOID at b', { timeout: 170000 }, () => run('ctl', 'latency', 0));

// kanban #7977: one moment judges an outcome and files it - the deadline passing between the two decided the market differently
test('kanban #7977: the deadline passes while seat b takes the hand-on - filed at the moment it was judged, FINAL at both', { timeout: 170000 }, () => run('cross', 'latency', 0, { cross: true }));

// two seats of one market, entries closed, and how to post an outcome to one of them and read its state and rows
async function market(tag, terms, extra = {}) {
  const M = testAttestedGame({ name: `btc-close-7977-${tag}`, outcomes: ['above 100k', 'between', 'below 90k'], marketTerms: terms });
  const ROUND = { gameId: M.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 60000n, ...extra };
  const [A0, , A2] = M.attestors;
  // a round of 40 locks to an Arena lock: the fixture's federation answers the module version a threshold of guardians would
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const w = await lockRound({ port, stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000, stakeExpiryFor: (c) => marketExpiryBlocks(c, terms).blocks,
    serveOpts: { plugins: [NEXTBLOCK, M.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  // (a round of 40 takes Arena-lock stakes only; the outcome is judged without any, so none are placed there)
  if (!extra.protocolVersion) for (const [i, pick] of [0, 1].entries()) await lockAndPlay(w, player(i), { noMarks: true, pick });
  await closeRound(w, { window: false });
  const post = (d, outcome) => {
    const body = { roundId: w.rid, outcome, observedAtMs: w.c.entryCloseMs + 60000n };
    return fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(w.rid)}`, { method: 'POST', body: encodeAttestation({ ...body, signatures: [A0, A2].map((a) => attestorSign(a, body)) }) })
      .then(async (r) => `${r.status} ${(await r.text()).slice(0, 120)}`);
  };
  const stateOf = async (d) => { const o = await (await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(w.rid)}`)).json(); return o.market || o.state; };
  return { w, post, stateOf };
}

// kanban #7977: the common cut is read at the door and the outcome filed by holdOutcome - one moment for both
test('kanban #7977: a contradicting outcome crosses the common cut between seat a\'s door and its filing - VOID at both seats', { timeout: 170000 }, async () => {
  const { w, post, stateOf } = await market('cut', { ...TERMS, deadlineAfterResolveMs: 3600000n }, { protocolVersion: 40, marketKind: 'pool' });
  try {
    assert.equal(w.c.protocolVersion, 40, 'the round has a common cut (from protocol 40)');
    const resolveMs = Number(w.c.entryCloseMs) + 60000, cutMs = resolveMs + Number(w.c.objectionWindowMs);
    skipTo(resolveMs + 30000);
    assert.match(await post(w.a, 0), /^20[01]/);
    await post(w.b, 0);
    assert.deepEqual([await stateOf(w.a), await stateOf(w.b)], ['ATTESTED', 'ATTESTED']);
    skipTo(cutMs - 1000); holdClock(); skipTo(cutMs - 5);
    // seat a: the clock passes the cut right after the door's own reading. Named by its line: on a busy machine a reading of the seat's other
    // work came first, and the outcome then reached a door already past the cut, which is another case
    const line = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8').split('\n').findIndex((l) => l.trim() === 'atMs = round.now();') + 1;
    assert.ok(line > 0, 'the door reads the clock in one place');
    const now = w.a.round.now.bind(w.a.round);
    let crossed = false, sent = false;
    w.a.round.now = () => { const t = now(); if (sent && !crossed && new Error().stack.includes(`/src/server.js:${line}:`)) { crossed = true; skipBy(10); } return t; };
    sent = true;
    const atB = await post(w.b, 1);                  // seat b takes it before the cut and hands it on to seat a
    releaseClock();
    assert.match(atB, /^20[01]/, 'seat b took the contradiction before the cut');
    assert.ok(crossed, 'the clock passed the cut inside seat a\'s taking');
    assert.equal(w.a.round.outcomeAttestations(w.rid).length, 2, 'seat b handed it on to seat a');
    // past the deadline and its hand-on grace: every seat has its last word (from 40 the attestors that signed both count toward neither)
    skipTo(resolveMs + 3600000 + 600000);
    assert.deepEqual([await stateOf(w.a), await stateOf(w.b)], ['VOID', 'VOID'], 'the two seats of one market decide the contradiction the same');
  } finally { releaseClock(); await w.close(); }
});

// kanban #7977, the control: the last millisecond before the deadline is in time, the deadline itself is late
test('kanban #7977: at the deadline an outcome is late, one millisecond before it is taken and filed at that moment', { timeout: 170000 }, async () => {
  const { w, post } = await market('edge', TERMS);
  try {
    const deadlineMs = Number(w.c.entryCloseMs) + 120000;
    skipTo(deadlineMs - 1000); holdClock(); skipTo(deadlineMs);
    assert.match(await post(w.b, 0), /^409 .*deadline/);
    assert.equal(w.b.round.outcomeAttestations(w.rid).length, 0, 'nothing filed');
    releaseClock();
  } finally { releaseClock(); await w.close(); }
  const early = await market('edge1', TERMS);
  try {
    const deadlineMs = Number(early.w.c.entryCloseMs) + 120000;
    skipTo(deadlineMs - 1000); holdClock(); skipTo(deadlineMs - 1);
    assert.match(await early.post(early.w.b, 0), /^20[01]/);
    const [row] = early.w.b.round.outcomeAttestations(early.w.rid);
    assert.deepEqual([Number(row.received_ms) - deadlineMs, Number(row.taken_ms) - deadlineMs], [-1, -1]);
    releaseClock();
  } finally { releaseClock(); await early.w.close(); }
});
