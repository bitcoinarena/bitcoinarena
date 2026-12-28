// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SEVEN REAL SEATS, THREE OF THEM OUT OVER A MARKET'S DEADLINE (kanban #7117): `late7` plays a two-pick market to 40 s past its deadline. The outcome is
// attested in time at seats 0..3; nothing reaches seats 4..6 until `back()`. `denies` holds the
// ports of seats that answer they never held it (true or not), `down` those that answer nothing at all. `attested: false`: no outcome was ever attested.
import { schnorr } from '@noble/curves/secp256k1.js';
import { outcomeNotHeldId } from '../../arena-protocol/src/outcome-held.js';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { DEADLINE_VOID_GRACE_MS } from '../src/game-market.js';
const HELD_WORD_HEADER = 'x-arena-outcome-held';   // late-outcome.js; written out, so this runs on a tree before it too
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { lockRound, lockAndPlay, closeRound, proposerOf } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';

process.env.ARENA_ATTESTED_SWEEP_MS = '1000';
process.env.ARENA_LATE_OUTCOME_SWEEP_MS = '200';

const b32 = (n) => new Uint8Array(32).fill(n);
const TERMS = { nodeFeeBps: 50, donationBps: 50, question: 'Is BTC/USD up?', resolveAfterCloseMs: 60000n, deadlineAfterResolveMs: 900000n, sourceRule: 'median of three test feeds' };
const MARKET = testAttestedGame({ name: 'btc-updown-7117', outcomes: ['Up', 'Down'], marketTerms: TERMS });
const [A0, A1] = MARKET.attestors;
const ROUND = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 60000n };

export const untilTrue = async (ok, ms) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(100)) if (await ok()) return true; return false; };

export async function late7({ askerOut = false, attested = true, holders = 4, mute = 0, asked = true, dies = false } = {}) {
  // past every seat's turn to combine (the round's beacon is at 899998, a turn each 2 blocks): the first asker may be the one seat that stays VOID
  const port = lockPort({ height: 900100 });
  const opened = await lockRound({ n: 7, port, stakeMsat: 1_000_000n, round: ROUND, endMs: testNow() + 900000, stakeExpiryFor: (c) => marketExpiryBlocks(c, TERMS).blocks,
    serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], chainTip: async () => port.height } });
  // `askerOut`: the seat whose turn it is first to combine the settlement is the last of the three that are out (the draw is random otherwise)
  const first = proposerOf(opened), nodes = askerOut ? [...opened.nodes.filter((d) => d !== first), first] : opened.nodes;
  const w = { ...opened, nodes, a: nodes[0], b: nodes[1] };
  const realFetch = globalThis.fetch;
  const closeSeats = w.close;
  const out = new Set(), denies = new Set(), down = new Set(), answers = new Map();
  let away = true;
  globalThis.fetch = async (u, o = {}) => {
    const { port: p, pathname } = new URL(String(u));
    if (down.has(p)) throw new Error('connect ECONNREFUSED');
    if (!asked && pathname === '/outcome-held' && testNow() < deadlineOf()) throw new Error('connect ECONNREFUSED');
    if (away && ((out.has(p) && pathname === '/outcome') || (pathname === '/outcome-held' && testNow() >= deadlineOf()))) throw new Error('connect ECONNREFUSED');
    if (pathname === '/outcome-held' && answers.has(p)) return Response.json(answers.get(p));
    const sent = o.headers && o.headers[HELD_WORD_HEADER];
    if (sent && w.nodes.some((d) => denies.has(String(d.port)) && toHex(d.round.pubkey) === JSON.parse(sent).key)) { o = { ...o, headers: { ...o.headers } }; delete o.headers[HELD_WORD_HEADER]; }
    if (pathname === '/outcome-held' && denies.has(p)) {
      const d = w.nodes.find((x) => String(x.port) === p), saidMs = testNow();
      return Response.json({ round: toHex(w.rid), deadlineMs: String(deadlineOf()), held: null, against: [], none: { saidMs, key: toHex(d.round.pubkey),
        sig: toHex(schnorr.sign(outcomeNotHeldId({ roundId: w.rid, deadlineMs: BigInt(deadlineOf()), saidMs: BigInt(saidMs) }), d.round.identity.secret)) } });
    }
    return realFetch(u, o);
  };
  const deadlineOf = () => Number(w.c.entryCloseMs) + 960000;
  const close = async () => { globalThis.fetch = realFetch; await closeSeats(); };
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    const played = [];
    for (const [i, pick] of [0, 1].entries()) played.push(await lockAndPlay(w, { ...LOSER, name: `l7117-${i}`, key: b32(0x61 + i), worldSecret: b32(0) }, { noMarks: true, pick }));
    await closeRound(w, { window: false });
    for (const d of w.nodes.slice(holders)) out.add(String(d.port));
    for (const d of w.nodes.slice(0, mute)) denies.add(String(d.port));
    const observedAtMs = w.c.entryCloseMs + 60000n, deadlineMs = deadlineOf();
    skipTo(Number(observedAtMs) + 2000);
    const body = { roundId: w.rid, outcome: 0, observedAtMs };
    const bytes = encodeAttestation({ ...body, signatures: [A0, A1].map((a) => attestorSign(a, body)) });
    let dead = null;
    if (attested) for (const d of w.nodes.slice(0, holders)) {
      const r = await realFetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(w.rid)}`, { method: 'POST', body: bytes });
      if (r.status !== 200 && r.status !== 201) throw new Error(`the outcome was not taken in time: ${r.status} ${await r.text()}`);
      if (dies && !dead) { dead = d; down.add(String(d.port)); await d.close(); }
    }
    if (dead) w.nodes.splice(w.nodes.indexOf(dead), 1);
    const left = holders - (dead ? 1 : 0), words = (i) => holders - mute - (i < mute ? 0 : 1);   // each has the word of every other holder that gives one
    // the holders have each other's words before the deadline (kanban #6118); a tree before that never does and the wait runs out
    if (attested) await untilTrue(async () => (await Promise.all(w.nodes.slice(0, left).map(async (d) => (await (await realFetch(`http://127.0.0.1:${d.port}/outcome-held?round=${toHex(w.rid)}`)).json()).carried)))
      .every((x, i) => x && x.words.length === words(i)), 8000);
    skipTo(deadlineMs + DEADLINE_VOID_GRACE_MS + 10000);
    const markets = () => Promise.all(w.nodes.map(async (d) => (await (await realFetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(w.rid)}`)).json()).market));
    return { ...w, played, denies, down, answers, bytes, deadlineMs, markets, fetch: realFetch, back: () => { away = false; }, close };
  } catch (e) { await close(); throw e; }
}
