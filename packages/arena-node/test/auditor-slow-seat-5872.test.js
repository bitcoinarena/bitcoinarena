// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5872: a seat may send for as long as it keeps the minimum rate, and both drawn auditors waited for every seat before they counted: one
// slow, steady seat held a pass until its read's deadline (86 s), and honest rounds got no audit. Both passes on a real clock, seven seats.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { auditorNet, RoundAuditor } from '../src/round-auditor.js';
import { H2hAuditor, h2hAuditorNet } from '../src/h2h-auditor.js';
import { agreedRunsOf } from '../src/audit-seat.js';
import { runId } from '../src/verdict.js';
import { h2hResultsHash, decodeH2hAudit } from '../../arena-protocol/src/h2h-audit.js';
import { auditResultsHash, decodeAudit } from '../../arena-protocol/src/auditor.js';
import { encodePlayerResult, decodePlayerResult, splitSignedResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { DELIVERED, FAILED, VOID } from '../../arena-protocol/src/payout.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const MiB = 1048576, RATE = 1.1 * MiB;
const h = (...parts) => taggedHash('test/5872-slow', new TextEncoder().encode(parts.join(':')));
const range = (n) => Array.from({ length: n }, (_, i) => i);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SIGNERS = range(7).map((i) => { const secret = h('signer', i); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const committee = SIGNERS.map((s) => s.pubkey);
const URLS = range(7).map((i) => `http://seat${i}`);
const seatOf = (url) => URLS.findIndex((u) => url.startsWith(`${u}/`));

// every body still being sent is ended when the file is over, so a pass that was not stopped cannot hold the process
const sending = new Set();
after(() => { for (const end of sending) end(); });
/** `head`, then spaces up to `bytes` in all, from `firstMs` on at RATE; it errors when the read's signal aborts, as fetch does */
function paced(signal, { head = '', firstMs = 0, bytes = Infinity } = {}) {
  const space = Buffer.alloc(65536, ' '), start = performance.now() + firstMs;
  let sent = 0, first = Buffer.from(head), end;
  return new Response(new ReadableStream({
    start(ctl) {
      end = () => { sending.delete(end); try { ctl.error(signal?.reason ?? new Error('the test is over')); } catch { /* closed */ } };
      sending.add(end);
      signal?.addEventListener('abort', end, { once: true });
    },
    async pull(ctl) {
      const wait = start + (sent * 1000) / RATE - performance.now();
      if (wait > 0) await sleep(wait);
      if (!sending.has(end)) return;
      const piece = first.length ? first : space.subarray(0, Math.min(space.length, bytes - sent));
      first = Buffer.alloc(0);
      if (!piece.length) { sending.delete(end); return ctl.close(); }
      sent += piece.length; ctl.enqueue(piece);
    },
  }));
}
const whole = (signal, body, after) => paced(signal, { head: body, firstMs: after, bytes: Buffer.byteLength(body) });
// the three ways a seat is slow and steady
const SLOW = {
  'sends spaces steadily': () => ({}),
  'is silent for 5 s and then steady': () => ({ firstMs: 5000 }),
  'pads its honest answer to 30 MiB': (honest) => ({ head: honest, bytes: 30 * MiB }),
};

/** `work`'s end within `limitMs`, and how long it took */
async function within(limitMs, work) {
  const t0 = Date.now();
  let timer;
  const got = await Promise.race([work, new Promise((resolve) => { timer = setTimeout(() => resolve('still reading'), limitMs); })]);
  clearTimeout(timer);
  return { got, took: Date.now() - t0 };
}

// THE HEAD-TO-HEAD AUDITOR: two players, five signatures each
const played = (round, n, move, outcome, score) => {
  const player = h('player', round, n), id = toHex(player), salt = h('salt', round, n), roundId = h('h2h', round);
  const results = SIGNERS.slice(0, 5).map((s) => {
    const r = { roundId, playerPubkey: player, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...player, 0xff)), simCoreHash: h('core'), nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret)));
  });
  return { player, outcome, score, row: { id, entry: id, results }, reveal: { entry: id, move, salt: toHex(salt), receivedMs: 1500 },
    commit: headToHeadCommit({ roundId, entryKey: player, move, salt }) };
};
const h2hRound = (name) => {
  const two = [played(name, 1, 1, DELIVERED, 2), played(name, 2, 0, FAILED, 0)];
  return { id: h('h2h', name), two, run: { entries: two.map((e) => e.row) }, reveals: { reveals: two.map((e) => e.reveal) },
    truth: toHex(h2hResultsHash(two.map((e) => ({ entryId: e.player, outcome: e.outcome, score: e.score })))) };
};
const A = h2hRound('a'), B = h2hRound('b');
const decide = ([x, y]) => (x.move > y.move ? { [x.key]: VERDICT.WIN, [y.key]: VERDICT.LOSS } : { [x.key]: VERDICT.LOSS, [y.key]: VERDICT.WIN });

/** An honest seat's answer; `how` changes it: `short` one entry, `late` reveal times, `two` results only, `slow` (SLOW), `wide` ms to the first byte, `after` ms to a whole answer */
const h2hSeat = (how = {}) => (round, path, signal) => {
  let run = round.run, reveals = round.reveals;
  if (how.short) run = { entries: run.entries.slice(0, 1) };
  if (how.two || Date.now() < how.agreedAt) run = { entries: run.entries.map((e) => ({ ...e, results: e.results.slice(0, 2) })) };
  if (how.late) reveals = { reveals: reveals.reveals.map((x) => ({ ...x, receivedMs: 999_999 })) };
  if (path === '/reveals') return Response.json(reveals);
  if (how.slow) return paced(signal, SLOW[how.slow](JSON.stringify(run)));
  if (how.wide) return paced(signal, { head: JSON.stringify(run), firstMs: how.wide, bytes: 4 * MiB });
  if (how.after) return whole(signal, JSON.stringify(run), how.after);
  return Response.json(run);
};

function h2hNetOf(rounds, seats, decoded = () => {}, n = 7, asked = n) {
  const of = (rid) => rounds.find((r) => toHex(r.id) === toHex(rid)), all = rounds.flatMap((r) => r.two);
  return h2hAuditorNet({
    seatsFor: () => URLS.slice(0, asked), committeeFor: () => committee.slice(0, n), contractOf: () => ({ gameVerifySlots: n === 7 ? 7 : 3, entryCloseMs: 1000n }),
    // an id no round's player holds is a made-up entry of the first player
    decodeEntry: (b) => { decoded(); const e = all.find((x) => toHex(x.player) === toHex(b)) || all[0]; return { sessionPubkey: e.player, commit: e.commit }; },
    entryIdOf: (_entry, bytes) => bytes, decideFor: () => ({ decide, config: null, moveCount: 3, players: 2 }), revealWindowOf: () => 10_000n,
    fetcher: async (url, init) => {
      const u = new URL(url);
      if (u.pathname === '/lock-set') return new Response('', { status: 404 });
      const round = of(Uint8Array.from(Buffer.from(u.searchParams.get('round'), 'hex')));
      return seats[seatOf(url)](round, u.pathname, init.signal);
    },
  });
}
function h2hAuditorOf(rounds, seats, n = 7, asked = n) {
  const posts = new Map(), self = h('auditor'), closeMs = Date.now() + 60_000, net = h2hNetOf(rounds, seats, undefined, n, asked);
  const auditor = new H2hAuditor({ selfKey: self, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(32), sign: () => new Uint8Array(64),
    due: () => rounds.map((r) => ({ roundId: r.id, closeMs, leadMs: 10_000 })), eligibleFor: () => ({ eligible: new Map([[toHex(self), 1n]]), total: 1n }),
    dataFor: net.dataFor, post: async (bytes, _signature, rid) => { posts.set(toHex(rid), toHex(decodeH2hAudit(bytes).resultsHash)); return 7; } });
  // one pass, and how each round stands after it
  return async () => {
    await auditor.pass();
    return rounds.map((r) => {
      const id = toHex(r.id), hash = posts.get(id);
      return `${auditor.done.get(id) || 'not yet'}, ${!hash ? 'nothing posted' : hash === r.truth ? 'the honest hash' : 'A WRONG HASH'}`;
    });
  };
}
const AUDITED = 'audited, the honest hash';
const honest = h2hSeat();
const seven = (...first) => [...first, ...range(7 - first.length).map(() => honest)];
async function assertPass(pass, want, limitMs = 7000) {
  const { got, took } = await within(limitMs + 1500, pass());
  console.log('  MEASURED:', JSON.stringify({ got, took, limitMs }));
  assert.deepEqual(got, want);
  assert.ok(took <= limitMs, `the pass took ${took} ms`);
}

// THE ROUND AUDITOR: two rounds of three entries of two players
const [RID, RID2] = [h('round'), h('round', 2)];
const entries = new Map();   // entry hex -> { roundId, playerPubkey, score }
const entry = (name, player = name, roundId = RID) => { const id = toHex(h('entry', name)); entries.set(id, { roundId, playerPubkey: h('round-player', player), score: entries.size + 1 }); return id; };
const resultOf = (e, i, score = entries.get(e).score) => {
  const { roundId, playerPubkey } = entries.get(e);
  return { roundId, playerPubkey, outcome: DELIVERED, score, transcriptHash: h('t', score), simCoreHash: h('core'), nodePubkey: SIGNERS[i].pubkey };
};
const signed = (e, i, score) => { const r = resultOf(e, i, score); return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SIGNERS[i].secret))); };
const [E1, E2, E3, MADE_UP] = [entry('e1'), entry('e2', 'e1'), entry('e3'), entry('made-up', 'e1')];
const row = (e, results = range(5).map((i) => signed(e, i))) => ({ id: e, entry: e, results });
const [ROUND, NEXT] = [[E1, E2, E3], [entry('f1', 'f1', RID2), entry('f2', 'f1', RID2), entry('f3', 'f3', RID2)]].map((ids) => ids.map((e) => row(e)));
const truthOf = (rows) => toHex(auditResultsHash(rows.map(({ id }) => ({ entryId: Buffer.from(id, 'hex'), resultDigest: runId(resultOf(id, 0)) }))
  .sort((a, b) => Buffer.compare(a.entryId, b.entryId))));
const TRUTHS = new Map([[toHex(RID), truthOf(ROUND)], [toHex(RID2), truthOf(NEXT)]]);
const roundSeat = (how = {}) => (signal, rid) => {
  let rows = rid === toHex(RID2) ? NEXT : how.rows || ROUND;
  if (how.two || Date.now() < how.agreedAt) rows = rows.map((x) => ({ ...x, results: x.results.slice(0, 2) }));
  const body = JSON.stringify({ entries: rows });
  if (how.slow) return paced(signal, SLOW[how.slow](body));
  if (how.wide) return paced(signal, { head: body, firstMs: how.wide, bytes: 4 * MiB });
  if (how.after) return whole(signal, body, how.after);
  return new Response(body);
};
const roundHonest = roundSeat();
const sevenRound = (...first) => [...first, ...range(7 - first.length).map(() => roundHonest)];

/** `rounds` due for one drawn round auditor: one pass, and how each stands after it */
function roundAuditorOf(seats, rounds = [RID], n = 7, decoded = () => {}) {
  const posted = new Map(), objected = [], self = h('auditor'), closeMs = Date.now() + 600_000;
  const due = rounds.map((roundId) => ({ roundId, closeMs }));
  const net = auditorNet({
    seatsFor: () => URLS.slice(0, n), committeeFor: () => committee.slice(0, n), contractOf: () => ({ gameVerifySlots: n === 7 ? 7 : 3, protocolVersion: 39 }),
    decodeEntry: (b) => { decoded(); return { ...entries.get(toHex(b)), id: b }; }, entryIdOf: (e) => e.id, agreedRunsOf,
    decodeResult: (b) => { const r = decodePlayerResult(splitSignedResult(b).body); return { result: r, runId: runId(r) }; },
    buildBundle: async () => ({ bundle: new Uint8Array(1) }), check: async (_r, _e, _b, signedRunId) => ({ replayedRunId: toHex(signedRunId), replayed: {} }),
    fetcher: async (url, init) => {
      const u = new URL(url);
      return u.pathname === '/audit-run' ? seats[seatOf(url)](init.signal, u.searchParams.get('round')) : new Response('');
    },
  });
  const auditor = new RoundAuditor({ selfKey: self, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(64), sign: () => new Uint8Array(64),
    due: () => due, eligibleFor: () => ({ eligible: new Map([[toHex(self), 1n]]), total: 1n }), ...net,
    object: async (...a) => { objected.push(a); return true; }, post: async (bytes, _signature, rid) => { posted.set(toHex(rid), toHex(decodeAudit(bytes).resultsHash)); return 7; } });
  return async () => {
    await auditor.pass();
    return { rounds: rounds.map((r) => {
      const id = toHex(r), hash = posted.get(id);
      return `${auditor.done.get(id) || 'not yet'}, ${!hash ? 'nothing posted' : hash === TRUTHS.get(id) ? 'the honest hash' : 'A WRONG HASH'}`;
    }), objected: objected.length };
  };
}
const audited = (n = 1) => ({ rounds: range(n).map(() => AUDITED), objected: 0 });

// Every case has its own seats, clocks and auditor, and nearly all its time is waiting: they run side by side. The two after this block time the
// event loop itself, so each of them runs alone
describe('cases that wait on their own clocks', { concurrency: true }, () => {
  describe('a slow seat does not cost an audit', { concurrency: true }, () => {
    for (const how of Object.keys(SLOW)) {
      for (const count of [1, 2]) {
        const seats = range(count).map(() => ({ slow: how }));
        test(`head-to-head: ${count} of seven ${how}: audited once the allowance is over`, { timeout: 40_000 }, async () => {
          await assertPass(h2hAuditorOf([A], seven(...seats.map(h2hSeat))), [AUDITED]);
        });
        test(`round auditor: ${count} of seven ${how}: audited once the allowance is over`, { timeout: 40_000 }, async () => {
          await assertPass(roundAuditorOf(sevenRound(...seats.map(roundSeat))), audited(), 9000);
        });
      }
    }

    test('head-to-head: a slow seat and honest seats that agree a second later: the next pass audits', { timeout: 40_000 }, async () => {
      const agreedAt = Date.now() + 1000;
      const pass = h2hAuditorOf([A], [h2hSeat({ slow: 'sends spaces steadily' }), ...range(6).map(() => h2hSeat({ agreedAt }))]);
      await assertPass(pass, ['not yet, nothing posted']);
      await assertPass(pass, [AUDITED]);
    });

    test('head-to-head: a first seat with false reveal times and a slow one: the slow one is not waited for twice', { timeout: 40_000 }, async () => {
      await assertPass(h2hAuditorOf([A], seven(h2hSeat({ late: true }), h2hSeat({ slow: 'sends spaces steadily' }))), [AUDITED]);
    });

    test('head-to-head: one seat slow and with false reveal times', { timeout: 40_000 }, async () => {
      await assertPass(h2hAuditorOf([A], seven(h2hSeat({ slow: 'pads its honest answer to 30 MiB', late: true }))), [AUDITED]);
    });

    test('head-to-head: a slow seat in one round does not cost the round after it', { timeout: 40_000 }, async () => {
      const slow = h2hSeat({ slow: 'sends spaces steadily' });
      const first = (round, path, signal) => (round === A ? slow : honest)(round, path, signal);
      await assertPass(h2hAuditorOf([A, B], seven(first)), [AUDITED, AUDITED]);
    });

    test('round auditor: two rounds due, a slow seat in each: both audited', { timeout: 60_000 }, async () => {
      await assertPass(roundAuditorOf(sevenRound(roundSeat({ slow: 'is silent for 5 s and then steady' })), [RID, RID2]), audited(2), 17_000);
    });
  });

  describe('an honest wide round whose seats all take longer than the allowance', { concurrency: true }, () => {
    test('head-to-head: audited', { timeout: 40_000 }, async () => {
      await assertPass(h2hAuditorOf([A], range(7).map((i) => h2hSeat({ wide: 4500 + 200 * i }))), [AUDITED], 12_000);
    });
    test('round auditor: audited', { timeout: 40_000 }, async () => {
      await assertPass(roundAuditorOf(range(7).map((i) => roundSeat({ wide: 6500 + 200 * i }))), audited(), 14_000);
    });
  });

  describe('two seats that work together, one wrong at once and one slow', { concurrency: true }, () => {
    const H2H_WRONG = { 'lists a short round': { short: true }, 'gives false reveal times': { late: true }, 'has two results an entry': { two: true } };
    const ROUND_WRONG = {
      'lists a short round': ROUND.slice(0, 1),
      'adds a made-up entry with a player\'s genuine results': [...ROUND, row(MADE_UP, ROUND[0].results)],
      'has two results of another run': [row(E1, range(2).map((i) => signed(E1, i, 900))), ...ROUND.slice(1)],
    };
    const slow = 'is silent for 5 s and then steady';
    for (const [how, bad] of Object.entries(H2H_WRONG)) {
      test(`head-to-head: one ${how}: audited as fast as with honest seats only`, { timeout: 40_000 }, async () => {
        await assertPass(h2hAuditorOf([A], seven(h2hSeat(bad), h2hSeat({ slow }))), [AUDITED]);
      });
      test(`head-to-head: one ${how}, the honest round wide: audited`, { timeout: 40_000 }, async () => {
        const wide = range(5).map((i) => h2hSeat({ wide: 4500 + 200 * i }));
        // false reveal times of the first seat make it read a second time
        await assertPass(h2hAuditorOf([A], [h2hSeat(bad), h2hSeat({ slow }), ...wide]), [AUDITED], bad.late ? 19_000 : 12_000);
      });
    }
    for (const [how, rows] of Object.entries(ROUND_WRONG)) {
      test(`round auditor: one ${how}: audited, no objection`, { timeout: 40_000 }, async () => {
        await assertPass(roundAuditorOf(sevenRound(roundSeat({ rows }), roundSeat({ slow }))), audited(), 9000);
      });
      test(`round auditor: one ${how}, the honest round wide: audited, no objection`, { timeout: 40_000 }, async () => {
        const wide = range(5).map((i) => roundSeat({ wide: 6500 + 200 * i }));
        await assertPass(roundAuditorOf([roundSeat({ rows }), roundSeat({ slow }), ...wide]), audited(), 14_000);
      });
    }
  });

  // AN UNDECIDED ROUND IS ORDINARY, THE NEXT PASS READS IT AGAIN: no slow seat is waited for to decide it
  describe('the count after the stop is the pass\'s answer', { concurrency: true }, () => {
    const slow = 'is silent for 5 s and then steady';

    test('round auditor: two slow seats and an entry one honest seat alone lists: left out, audited', { timeout: 40_000 }, async () => {
      const lone = roundSeat({ rows: [...ROUND, row(MADE_UP, [])] });
      await assertPass(roundAuditorOf(sevenRound(roundSeat({ slow }), roundSeat({ slow }), lone)), audited(), 9000);
    });

    test('round auditor: a slow seat, and the six others have all signed only 9 s on: the second pass audits', { timeout: 60_000 }, async () => {
      const agreedAt = Date.now() + 9000;
      const pass = roundAuditorOf([roundSeat({ slow }), ...range(6).map(() => roundSeat({ agreedAt }))]);
      await assertPass(pass, { rounds: ['not yet, nothing posted'], objected: 0 }, 9000);
      await sleep(Math.max(0, agreedAt + 500 - Date.now()));
      await assertPass(pass, audited(), 9000);
    });

    // five answer at once with two results an entry, the two that hand the rest end just before the allowance: they are waited for
    test('head-to-head: the full allowance is waited before a stop', { timeout: 40_000 }, async () => {
      const two = h2hSeat({ two: true }), late = h2hSeat({ after: 5000 });
      await assertPass(h2hAuditorOf([A], [two, two, two, two, two, late, late]), [AUDITED]);
    });
    test('round auditor: the full allowance is waited before a stop', { timeout: 40_000 }, async () => {
      const two = roundSeat({ two: true }), late = roundSeat({ after: 7000 });
      await assertPass(roundAuditorOf([two, two, two, two, two, late, late]), audited(), 9000);
    });

    test('head-to-head: six addresses of seven seats, two of them slow: audited once the allowance is over', { timeout: 40_000 }, async () => {
      const s = h2hSeat({ slow: 'sends spaces steadily' });
      await assertPass(h2hAuditorOf([A], [s, s, honest, honest, honest, honest], 7, 6), [AUDITED]);
    });
  });

  // kanban #4645: one seat's lone word at any size, so one slow seat of three is not waited for either
  describe('a round of three seats, one slow', { concurrency: true }, () => {
    const slow = 'sends spaces steadily';
    test('head-to-head: audited once the allowance is over', { timeout: 40_000 }, async () => {
      await assertPass(h2hAuditorOf([A], [h2hSeat({ slow }), honest, honest], 3), [AUDITED]);
    });
    test('round auditor: audited once the allowance is over', { timeout: 40_000 }, async () => {
      await assertPass(roundAuditorOf([roundSeat({ slow }), roundHonest, roundHonest], [RID], 3), audited(), 9000);
    });
  });

  // THE SEATS STILL SENDING MAY BE THE ONES THAT HOLD WHAT MATTERS: four of seven answer at once without it, three honest ones are slow. Three is
  // more than can be dishonest, so no read is stopped while all three still send
  describe('what only three slow honest seats of seven hold', { concurrency: true }, () => {
    // a third entry the committee agreed VOID: no reveal, no certificate
    const voided = played('a', 3, 0, VOID, 0);
    const THREE = { ...A, two: [...A.two, voided], run: { entries: [...A.run.entries, voided.row] },
      truth: toHex(h2hResultsHash([...A.two, voided].map((e) => ({ entryId: e.player, outcome: e.outcome, score: e.score })))) };
    const four = (seat) => [seat, seat, seat, seat];
    const slowHonest = [0, 1, 2].map(() => h2hSeat({ wide: 4500 }));

    test('head-to-head: an agreed VOID entry: its hash is the honest one', { timeout: 40_000 }, async () => {
      const lacks = (_round, path) => (path === '/reveals' ? Response.json(A.reveals) : Response.json(A.run));
      await assertPass(h2hAuditorOf([THREE], [...four(lacks), ...slowHonest]), [AUDITED], 12_000);
    });
    test('head-to-head: the correct reveal times: not found to differ', { timeout: 60_000 }, async () => {
      // each of the four first seats' reveals differ, and the next is read after each: the slow ones are read five times
      await assertPass(h2hAuditorOf([A], [...four(h2hSeat({ late: true })), ...slowHonest]), [AUDITED], 45_000);
    });
    // KNOWN LIMIT, as on 2.0: the stop comes with the first of the three, so its lone entry is left out; the seats refuse that hash
    test('round auditor: an entry: left out as a lone one, the other four\'s hash posted, no objection', { timeout: 40_000 }, async () => {
      const lacks = roundSeat({ rows: ROUND.slice(0, 2) });
      await assertPass(roundAuditorOf([...four(lacks), ...[0, 1, 2].map(() => roundSeat({ wide: 6500 }))]), { rounds: ['audited, A WRONG HASH'], objected: 0 }, 14_000);
    });
  });

  describe('one slow seat and one that lists a made-up entry', { concurrency: true }, () => {
    const slow = 'sends spaces steadily';
    test('head-to-head: audited once the allowance is over', { timeout: 40_000 }, async () => {
      const made = toHex(h('made-up', 'h2h'));
      const lister = h2hSeat();
      const adds = (round, path, signal) => (path === '/reveals' ? lister(round, path, signal)
        : Response.json({ entries: [...round.run.entries, { id: made, entry: made, results: round.two[0].row.results.slice(0, 2) }] }));
      await assertPass(h2hAuditorOf([A], seven(adds, h2hSeat({ slow }))), [AUDITED]);
    });
    test('round auditor: audited once the allowance is over', { timeout: 40_000 }, async () => {
      await assertPass(roundAuditorOf(sevenRound(roundSeat({ rows: [...ROUND, row(MADE_UP, ROUND[0].results)] }), roundSeat({ slow }))), audited(), 9000);
    });
  });
});

test('round auditor: a long answer still being read at the stop is left there', { timeout: 40_000 }, async () => {
  // 3,000 rows at 2 ms each, whole 7.5 s in: 6 s of reading, the allowance over after half a second of it
  const many = roundSeat({ rows: [...ROUND, ...range(3000).map((i) => row(entry(`many${i}`, 'e1'), []))], after: 7500 });
  const slowly = () => { const until = performance.now() + 2; while (performance.now() < until); };
  await assertPass(roundAuditorOf(sevenRound(many), [RID], 7, slowly), audited(), 9000);
});

test('head-to-head: a seat\'s 6,000 made-up rows are read in short pieces', async () => {
  const made = range(6000).map((i) => { const id = toHex(h('made-up', i)); return { id, entry: id, results: A.two[0].row.results }; });
  const body = JSON.stringify({ entries: [...A.run.entries, ...made] });
  const liar = (round, path) => (path === '/reveals' ? Response.json(round.reveals) : new Response(body));
  let decoded = 0, last = performance.now(), longest = 0, reading = true;
  const net = h2hNetOf([A], seven(liar), () => decoded++);
  const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (reading) setImmediate(tick); };
  setImmediate(tick);
  const data = await net.dataFor(A.id);
  await new Promise((resolve) => setImmediate(resolve));
  reading = false;
  console.log('  MEASURED:', JSON.stringify({ decoded, longestMs: Math.round(longest) }));
  assert.ok(data && decoded > made.length, `${decoded} rows read`);
  assert.ok(longest < 350, `the loop was held ${Math.round(longest)} ms in one piece`);
});
