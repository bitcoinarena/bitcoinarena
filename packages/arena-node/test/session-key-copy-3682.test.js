// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #3682 (a bypass of #1479 "one entry per session key", as #1597/#3825 left it): A COPIED PLAYER KEY AND SESSION KEY SHUT AN HONEST FREE-ROUND
// ENTRY OUT. In a free round an earlier entry held a session key when it named the same player key. Neither key is signed inside an entry, and GET /entry
// hands both to anyone: a copier read the honest entry at seat 0 and posted an entry of their own with the SAME player key and session key (their own
// preimage and handout, so another entry id) to seat 1 before the honest page got there. Seat 1 then refused the honest entry, every resend and the
// relay's copy for good; held by fewer seats than the threshold, it was no member (§17). Safe behaviour: an earlier entry holds the key only once the key
// has signed something for it at this seat (a batch, a mark, a payout address) - the copy can never sign, so it shuts no one out - and a second entry of
// a key that HAS signed for its first entry is still refused (#1479).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, say, bedFrom, GENESIS_HASH } from './window-fixture.js';
import { signedBatchOf } from '../../arena-protocol/src/batch.js';
import { skipTo, testNow } from './test-clock.js';
import { encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const mk = (n, ticks = 0) => ({ name: `p${n}`, key: b32(0x70 + n), worldSecret: new Uint8Array(32), ticks, words: () => [0, 0, 0, 0, 0], session: ed25519.utils.randomSecretKey() });
const free = { noMarks: true, only: [], feeLock: false };
const said = (e) => String(e.message).split('\n')[0].slice(0, 200);

// THE RELAY'S OWN 700-1200 ms (entry-relay.js): seat-to-seat posts (x-arena-relayed) are held until the test lets them go, as the relay's wait does live
let hold = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const h = init && init.headers ? (init.headers['x-arena-relayed'] || (typeof init.headers.get === 'function' && init.headers.get('x-arena-relayed'))) : null;
  if (h && hold) await hold.p;
  return realFetch(url, init);
};
const holdRelay = () => { let r; hold = { p: new Promise((x) => { r = x; }), release: () => { const q = hold; hold = null; r(); return q; } }; };

test('#3682 a copy with the honest player key AND session key, posted first at seat 1, does not shut the honest free entry out there', async () => {
  holdRelay();
  const w = await lockRound({ stakeMsat: 0n, minScore: 2, endMs: testNow() + 60000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const [s0, s1] = w.nodes.map((d) => `http://127.0.0.1:${d.port}`);
    const honestPlayer = mk(1);
    // the honest page's entry has reached seat 0; its post to seat 1 is still on its way
    const honest = await lockAndPlay(w, honestPlayer, { ...free, session: honestPlayer.session, unreached: [1] });
    assert.equal((await fetch(`${s0}/entry?id=${toHex(honest.eid)}`)).status, 200);
    // the copier: the honest PLAYER key and the honest SESSION key (both public), their own preimage and handout - to seat 1 only. Only the public
    // session key reaches the door; with noMarks and no address the fixture signs nothing with it.
    let copy;
    try { copy = await lockAndPlay(w, { ...honestPlayer }, { ...free, session: honest.session, unreached: [0] }); }
    catch (e) { copy = said(e); }
    assert.equal(typeof copy, 'object', `the copy was not taken (the denial needs it): ${copy}`);
    assert.notEqual(toHex(copy.eid), toHex(honest.eid), 'the copy is another entry');
    // the honest page's post lands at seat 1: its handout, its entry - and its resend
    const hb = new Uint8Array(await (await fetch(`${s0}/handout?id=${toHex(honest.entry.vssSharesRef)}`)).arrayBuffer());
    const ph = await fetch(`${s1}/handout`, { method: 'POST', body: hb });
    const answers = [];
    for (let i = 0; i < 2; i++) { const r = await fetch(`${s1}/entry`, { method: 'POST', body: encodeEntryContract(honest.entry) }); answers.push(`${r.status} ${(await r.text()).slice(0, 120)}`); }
    hold.release();
    await new Promise((r) => setTimeout(r, 1500));   // the relay's copy of the honest entry arrives too
    const held = w.nodes.map((d) => !!d.round.entry(honest.eid));
    console.log('  FACTS (#3682):', JSON.stringify({ handout: ph.status, answers, held }));
    assert.ok(answers.every((a) => a.startsWith('201')), `seat 1 refused the honest free entry after a copy of its player and session key: ${JSON.stringify(answers)}`);
    assert.deepEqual(held, [true, true], 'the honest entry is held at both seats');
  } finally { hold = null; await w.close(); }
});

test('#3682 keeps #1479: once the session key has signed a run for its entry, a second entry of that player and key is refused', async () => {
  const w = await lockRound({ stakeMsat: 0n, minScore: 2 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const one = mk(2);
    const first = await lockAndPlay(w, one, { ...free, session: one.session });
    // the run's first batch, signed by the session key, sent over the play socket to both seats (as the page does)
    const batch = { roundId: w.rid, entryId: first.eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: Array.from({ length: 30 }, () => [0, 0, 0, 0, 0]), liquidations: [], loads: bedFrom(0) };
    const signed = signedBatchOf(batch, (id) => ed25519.sign(id, one.session));
    const played = [];
    for (const d of w.nodes) played.push(String(await say(d.port, signed)));
    assert.deepEqual(played, ['30', '30'], `the first entry's signed batch was not taken: ${JSON.stringify(played)}`);
    let second;
    try { await lockAndPlay(w, one, { ...free, session: one.session }); second = 'taken'; } catch (e) { second = said(e); }
    console.log('  FACTS (#3682 signed run):', JSON.stringify({ second }));
    assert.match(second, /one entry per session key/, `a second entry of a key that signed a run was taken: ${second}`);
  } finally { await w.close(); }
});

test('#3682 keeps #1479: a payout address the session key signed holds the key too', async () => {
  const w = await lockRound({ stakeMsat: 0n, minScore: 2 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const one = mk(3);
    await lockAndPlay(w, one, { ...free, session: one.session, address: true });
    let second;
    try { await lockAndPlay(w, one, { ...free, session: one.session }); second = 'taken'; } catch (e) { second = said(e); }
    console.log('  FACTS (#3682 signed address):', JSON.stringify({ second }));
    assert.match(second, /one entry per session key/, `a second entry of a key that signed an address was taken: ${second}`);
  } finally { await w.close(); }
});
