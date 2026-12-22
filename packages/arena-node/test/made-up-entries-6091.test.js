// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6091: the drawn auditor's reading of a round (auditorNet.entriesFor) with up to two dishonest seats of seven listed first. The rule: a run
// counts for an entry when four of the round's seats name it and five signed it; an entry at most two seats list and four answer without is not of
// the round; anything else is not decided and waits. A reading is the honest one or none, never another.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { auditorNet, RoundAuditor } from '../src/round-auditor.js';
import { agreedRunsOf } from '../src/audit-seat.js';
import { runId } from '../src/verdict.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, decodePlayerResult, splitSignedResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { DELIVERED } from '../../arena-protocol/src/payout.js';
import { AUDIT_LEAD_MS } from '../../arena-protocol/src/auditor.js';
import { auditRunMaxBytes } from '../../arena-protocol/src/audit-answers.js';

const h = (...parts) => taggedHash('test/made-up-6091', new TextEncoder().encode(parts.join(':')));
const RID = h('round'), CONTRACT = { gameVerifySlots: 7, protocolVersion: 39 };
const range = (n) => Array.from({ length: n }, (_, i) => i);
const SIGNERS = range(7).map((i) => { const secret = h('signer', i); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const URLS = range(7).map((i) => `http://seat${i}`);

const players = new Map();   // entry hex -> player
const scores = new Map();
const entry = (name, player = name, score = players.size + 1) => { const id = toHex(h('entry', name)); players.set(id, h('player', player)); scores.set(id, score); return id; };
const resultOf = (e, i, score = scores.get(e)) => ({ roundId: RID, playerPubkey: players.get(e), outcome: DELIVERED, score, transcriptHash: h('t', score), simCoreHash: h('core'), nodePubkey: SIGNERS[i].pubkey });
const memo = new Map();
const signed = (e, i, score = scores.get(e)) => {
  const k = `${e}:${i}:${score}`;
  if (!memo.has(k)) { const r = resultOf(e, i, score); memo.set(k, toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SIGNERS[i].secret)))); }
  return memo.get(k);
};
const WRONG_SIGNATURE = schnorr.sign(h('another message'), SIGNERS[0].secret);
const forged = (e, i) => toHex(joinSignedResult(encodePlayerResult(resultOf(e, i)), WRONG_SIGNATURE));
const all = (e) => range(7).map((i) => signed(e, i));
const row = (e, results = all(e)) => ({ id: e, entry: e, results });

const A = entry('A'), A2 = entry('A2', 'A'), B = entry('B'), C = entry('C', 'A');
const ROUND = [A, A2, B];   // A and A2 are one player's two entries; C is not of the round and names that player
const truth = (ids) => ids.map((e) => [e, toHex(runId(resultOf(e, 0)))]).sort();
const honest = () => ROUND.map((e) => row(e));

const netOf = (answer, extra = {}) => {
  const seen = { checked: [], log: [] };
  const net = auditorNet({
    seatsFor: () => URLS, committeeFor: () => SIGNERS.map((s) => s.pubkey), contractOf: () => CONTRACT,
    decodeEntry: (b) => ({ roundId: RID, playerPubkey: players.get(toHex(b)), id: b }), entryIdOf: (e) => e.id,
    agreedRunsOf: (a) => { seen.checked.push(...a.entries.flatMap((x) => x.results.map((r) => `${toHex(x.entryId)}:${toHex(r)}`))); return agreedRunsOf(a); },
    decodeResult: (b) => { const r = decodePlayerResult(splitSignedResult(b).body); return { result: r, runId: runId(r) }; },
    fetcher: async (url, init) => {
      const body = answer(URLS.findIndex((u) => url.startsWith(`${u}/`)), new URL(url).pathname);
      if (typeof body === 'function') return body(init);
      return body === null ? new Response('', { status: 503 }) : new Response(typeof body === 'string' ? body : JSON.stringify({ entries: body }));
    },
    log: (m) => seen.log.push(m), ...extra,
  });
  return { net, seen };
};
/** seats 0..f-1 answer `bad(i)`, the last `down` seats do not answer, the rest `good(i)` */
const table = (f, down, bad, good = honest) => (i) => (i < f ? bad(i) : i >= 7 - down ? null : good(i));
const read = async (answer) => {
  const got = await netOf(answer).net.entriesFor(RID);
  return got && got.map((r) => [toHex(r.entryId), toHex(r.runId)]).sort();
};

const madeUp = (seat, kind) => range(4096).map((k) => {
  const e = entry(`made-up-${seat}-${k}`);
  return row(e, kind === 'forged' ? range(7).map((i) => forged(e, i)) : []);
});

for (const f of [1, 2]) for (const kind of ['empty', 'forged', 'same']) {
  test(`${f} dishonest seat(s) listed first, 4,096 made-up entries each (${kind}): the honest round is read and none of them is checked`, async () => {
    const answers = range(f).map((s) => JSON.stringify({ entries: [...madeUp(kind === 'same' ? 'both' : s, kind), ...(kind === 'same' ? [] : honest())] }));
    const { net, seen } = netOf(table(f, 0, (i) => answers[i]));
    const got = await net.entriesFor(RID);
    assert.deepEqual(got && got.map((r) => [toHex(r.entryId), toHex(r.runId)]).sort(), truth(ROUND));
    assert.equal(new Set(seen.checked.map((c) => c.split(':')[0])).size, ROUND.length, 'only the round\'s entries were checked');
    assert.equal(seen.log.filter((m) => m.includes('left out')).length, 1, 'one line, not one an entry');
  });
}

// the entries each way to lie puts in a dishonest seat's answer
const LIES = {
  'a made-up entry with a player\'s genuine results': () => [...honest(), row(C, all(A))],
  'the same made-up entry without results': () => [...honest(), row(C, [])],
  'the same player\'s other entry\'s results': () => [row(A, range(7).map((i) => signed(A, i, scores.get(A2)))), row(A2), row(B)],
  'every entry left out': () => [],
};
// per dishonest seats 0..3: down seats 0..3; R = the honest round, . = not decided
const EXPECTED = {
  'a made-up entry with a player\'s genuine results': ['RRRR', 'RRR.', 'RR..', '....'],
  'the same made-up entry without results': ['RRRR', 'RRR.', 'RR..', '....'],
  'the same player\'s other entry\'s results': ['RRRR', 'RRR.', 'RR..', 'R...'],
  'every entry left out': ['RRRR', 'RRR.', 'RR..', 'R...'],
};

for (const [name, lie] of Object.entries(LIES)) {
  test(`0 to 3 dishonest and 0 to 3 silent seats, ${name}: the honest round or no decision`, async () => {
    const got = [];
    for (const f of range(4)) {
      let cells = '';
      for (const down of range(4)) {
        const r = await read(table(f, down, lie));
        if (r) assert.deepEqual(r, truth(ROUND), `${f} dishonest, ${down} silent: another set or another run`);
        cells += r ? 'R' : '.';
      }
      got.push(cells);
    }
    assert.deepEqual(got, EXPECTED[name]);
  });
}

// the honest rows from a seat that gives no answer: too large by its own word, first sent after the first-byte allowance (kanban #5872), or with
// one of them twice
const CUT = {
  'is too large': () => new Response(JSON.stringify({ entries: honest() }), { headers: { 'content-length': String(auditRunMaxBytes(SIGNERS.length) + 1) } }),
  'is too slow': ({ signal }) => new Promise((resolve, reject) => {
    const late = setTimeout(() => resolve(Response.json({ entries: honest() })), 10_000);
    signal.addEventListener('abort', () => { clearTimeout(late); reject(signal.reason); }, { once: true });
  }),
  'names an entry twice': () => Response.json({ entries: [...honest(), honest()[0]] }),
};
for (const [how, cut] of Object.entries(CUT)) {
  test(`a seat whose answer ${how} is a silent seat for the majority`, { timeout: 30_000 }, async () => {
    for (const name of ['a made-up entry with a player\'s genuine results', 'every entry left out']) {
      const got = await Promise.all(range(4).map(async (f) => (await Promise.all(range(4).map(async (n) => {
        const r = await read((i) => (i < f ? LIES[name]() : i >= 7 - n ? cut : honest()));
        if (r) assert.deepEqual(r, truth(ROUND), `${f} dishonest, ${n} cut: another set or another run`);
        return r ? 'R' : '.';
      }))).join('')));
      assert.deepEqual(got, EXPECTED[name], `${name}: not the table of as many silent seats`);
    }
  });
}

test('another player\'s or another round\'s genuine results count for no entry, however many seats hand them', async () => {
  const elsewhere = range(7).map((i) => { const r = { ...resultOf(A, i), roundId: h('another round') };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SIGNERS[i].secret))); });
  for (const [whose, results] of [['another player\'s', all(B)], ['another round\'s', elsewhere]])
    assert.equal(await read(() => [row(A, results), row(A2), row(B)]), null, `${whose} results gave the entry a run`);
});

test('seeded rounds: with three seats at most dishonest or silent the honest round is read, past that it is read or waits', async () => {
  let x = 6091;
  const rnd = (n) => (x = (x * 48271) % 2147483647) % n;
  const without = (list) => { const drop = [rnd(7), rnd(7)]; return list.filter((_, i) => !drop.includes(i)); };
  const lie = (e) => [[row(e)], [], [row(e, [])], [row(e, range(7).map((i) => forged(e, i)))], [row(e, range(7).map((i) => signed(e, i, 900)))]][rnd(5)];
  let readCount = 0, waited = 0;
  for (let t = 0; t < 120; t++) {
    const f = rnd(3), down = rnd(5);
    const order = range(7).sort(() => rnd(2) - 0.5);
    const answers = order.map((_, k) => (k < f ? [...ROUND.flatMap(lie), ...(rnd(2) ? [row(C, [])] : [])] : k >= 7 - down ? null : ROUND.map((e) => row(e, without(all(e))))));
    const r = await read((i) => answers[order.indexOf(i)]);
    if (f + down <= 3) assert.ok(r, `round ${t}: ${f} dishonest, ${down} silent: not read`);
    if (r) { assert.deepEqual(r, truth(ROUND), `round ${t}: ${f} dishonest, ${down} silent`); readCount++; } else waited++;
  }
  assert.ok(readCount > 60 && waited > 5, `${readCount} read, ${waited} waited`);
});

test('a signer\'s second genuine result, two seats down that never signed: the run four other signers and it signed is read', async () => {
  const five = (e) => range(5).map((i) => signed(e, i));
  const good = () => ROUND.map((e) => row(e, five(e)));
  assert.deepEqual(await read(table(1, 2, () => [row(A, [signed(A, 0, 900), ...five(A)]), ...good().slice(1)], good)), truth(ROUND));
});

test('three made-up entry listers are not a majority and not few: nothing is decided', async () => {
  assert.equal(await read(table(3, 0, LIES['a made-up entry with a player\'s genuine results'])), null);
});

test('an entry three seats list with four results waits, although four answer without it', async () => {
  const pending = () => [...honest(), row(C, range(4).map((i) => signed(C, i)))];
  const { net, seen } = netOf((i) => (i < 3 ? pending() : honest()));
  assert.equal(await net.entriesFor(RID), null);
  assert.deepEqual(seen.log, [`[audit] ${toHex(RID).slice(0, 16)}: not decided: entry ${C.slice(0, 16)} has no run that 4 of the round's seats name and the committee signed`
    + ' - lacking it or its run: http://seat3, http://seat4, http://seat5, http://seat6']);
  assert.deepEqual(await read((i) => (i < 2 ? pending() : honest())), truth(ROUND), 'two that list it are as many as can be dishonest');
});

test('three seats silent and one dishonest: not decided, said once with the silent seats', async () => {
  const { net, seen } = netOf(table(1, 3, () => []));
  assert.equal(await net.entriesFor(RID), null);
  assert.equal(await net.entriesFor(RID), null);
  assert.equal(seen.log.length, 1, seen.log.join('\n'));
  assert.match(seen.log[0], /not decided: entry [0-9a-f]{16} .* - lacking it or its run: http:\/\/seat0 - no answer from http:\/\/seat4, http:\/\/seat5, http:\/\/seat6$/);
  assert.doesNotMatch(seen.log[0], /wrong/);
});

test('a forged record under a real entry is not checked when a majority\'s records give the run', async () => {
  const bad = () => ROUND.map((e) => row(e, range(7).map((i) => forged(e, i))));
  const { net, seen } = netOf(table(2, 0, bad));
  assert.ok(await net.entriesFor(RID));
  assert.equal(seen.checked.filter((c) => c.endsWith(toHex(WRONG_SIGNATURE))).length, 0);
  assert.equal(seen.checked.length, ROUND.length * 7);
});

test('a largest lock-set round of 256 entries is read as the seats hold it', async () => {
  const many = range(256).map((k) => entry(`many-${k}`));
  assert.deepEqual(await read(() => many.map((e) => row(e, range(5).map((i) => signed(e, i))))), truth(many));
});

test('the pass lets the loop turn between the rows of a long answer', async () => {
  const rows = madeUp('slow', 'empty').slice(0, 200);
  let turned = false, decoded = 0, turnedBeforeLast = false;
  const { net } = netOf(() => rows, { seatsFor: () => URLS.slice(0, 1), decodeEntry: (b) => {
    if (decoded++ === 0) setImmediate(() => { turned = true; });
    for (const end = performance.now() + 1; performance.now() < end;);
    if (decoded === rows.length) turnedBeforeLast = turned;
    return { roundId: RID, playerPubkey: players.get(toHex(b)), id: b };
  } });
  await net.entriesFor(RID);
  assert.equal(decoded, rows.length);
  assert.equal(turnedBeforeLast, true, '200 rows of 1 ms were read in one piece');
});

test('four silent seats that come back one minute before the close: the AUDIT goes out before the auditor\'s lead; back after it, nothing', async () => {
  const closeMs = 10_000_000, self = h('auditor');
  const run = async (backAt) => {
    let t = closeMs - 600_000;
    const posted = [];
    const { net } = netOf((i, path) => (path === '/audit' ? '' : i >= 3 && t < backAt ? null : honest()), {
      now: () => t, buildBundle: async () => ({ bundle: new Uint8Array(1) }), check: async (_r, _e, _b, signedRunId) => ({ replayedRunId: toHex(signedRunId), replayed: {} }),
    });
    const auditor = new RoundAuditor({ selfKey: self, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(64), sign: () => new Uint8Array(64),
      due: () => [{ roundId: RID, closeMs }], eligibleFor: () => ({ eligible: new Map([[toHex(self), 1n]]), total: 1n }), ...net,
      post: async (...a) => { posted.push(t); return net.post(...a); }, now: () => t });
    for (; t < closeMs; t += 10_000) await auditor.pass();
    return posted;
  };
  assert.deepEqual(await run(closeMs - 60_000), [closeMs - 60_000]);
  assert.ok(closeMs - 60_000 <= closeMs - AUDIT_LEAD_MS);
  assert.deepEqual(await run(closeMs - AUDIT_LEAD_MS + 1000), []);
});
