// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6779: a reload while a paid entry was being posted (58 to 972 ms on a devnet, up to 15 s with a slow seat) left its lock with no page that knew the
// entry. The page keeps the entry's own bytes before the post and posts them again: the same id, so never a second entry or stake. The page's own statements
// run here over the client's real record of the lock, its real entry proof and its real hand-over to seven seats.
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import { stakeFor } from '../src/join.js';
import { submitPick } from '../src/market.js';
import { framedPlayer } from '../src/pocket-lobby.js';
import { pageCurve } from '../src/page-curve.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';
import { CLAIM } from '../../arena-node/test/lock-fixture.js';
import { roundId, entryId, encodeEntryContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest, pocketEntryDigest } from '../../arena-protocol/src/entry-proof.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { ed25519 } from '@noble/curves/ed25519.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
const b32 = (n) => new Uint8Array(32).fill(n), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEYS = [1, 2, 3, 4, 5, 6, 7].map((n) => pageCurve.pointX(b32(n))), NODES = KEYS.map((_, i) => `https://seat${i + 1}.example`);
const round = { ...contractFor(KEYS, 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 90000n }, rid = roundId(round), RID = toHex(rid);
const SESSION = b32(0x61), PKCS8 = `302e020100300506032b657004220420${toHex(SESSION)}`;
function shelf() { const m = new Map(); return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; }

/** A staked entry as the page has it right before the post, its lock kept in the browser. `player` its round key: this tab's, or one only the wallet frame holds. */
async function staked(player = pageCurve.pointX(b32(0x62)), extra = {}) {
  const store = shelf(), who = { roundId: rid, playerPubkey: player };
  const stake = await stakeFor({ ...round, id: rid }, { signerNodes: KEYS, curve: pageCurve, random: (n) => crypto.getRandomValues(new Uint8Array(n)), playerPubkey: player, needed: 5 });
  const fields = { amountMsat: 90000n, paymentImage: { kind: 'point', bytes: stake.stakePoint }, claimPk: CLAIM, refundPk: new Uint8Array([2, ...player]), expiration: 2000000000 };
  const lock = { outpoint: { txid: b32(0xaa), outIdx: 0n }, fields, feeLock: null };
  PL.saveLock(store, { ...who, stake, lock });
  const entry = { roundId: rid, playerPubkey: player, sessionPubkey: ed25519.getPublicKey(SESSION), stakeCommitment: stake.stakeCommitment, stakeMsat: 90000n, feeMsat: 0n, donationMsat: 0n, joinTick: 1801, worldSecret: b32(0), vssSharesRef: stake.vssSharesRef,
    stakePoint: stake.stakePoint, feePreimage: b32(0), stakeLockOutpoint: lock.outpoint, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0x9a), ...extra };
  return { store, who, entry, kept: { roundIdHex: RID, entryIdHex: toHex(entryId(entry)), nodes: NODES, sessionKeyPkcs8: PKCS8, posting: toHex(encodeEntryContract(entry)), seats: [KEYS.map((k, i) => ({ node: toHex(k), at: [NODES[i]] }))] } };
}
/** Seven seats: each keeps an entry once under its id (round.js INSERT OR IGNORE) and takes a lock only for an entry it has. `says(i, n)` an answer of its own to its n-th post. */
function seats(says = () => null, { nodes = NODES, lockMs = 0 } = {}) {
  const s = nodes.map(() => ({ entries: new Map(), locks: new Map(), claims: 0, posts: 0 })); let bodies = new Set();
  const fetcher = async (url, o = {}) => { const u = new URL(url), i = nodes.indexOf(u.origin), me = s[i], id = u.searchParams.get('entry') || u.searchParams.get('id');
    if (u.pathname === '/entry' && o.method === 'POST') { const body = new Uint8Array(o.body), eid = toHex(entryId(decodeEntryContract(body))); me.posts += 1; const own = says(i, me.posts); if (own) return own(); bodies.add(toHex(body));
      assert.ok(ed25519.verify(fromHex(o.headers['x-arena-entry-proof']), entryProofDigest(fromHex(eid)), decodeEntryContract(body).sessionPubkey), 'the entry proof'); if (!me.entries.has(eid)) me.entries.set(eid, 1); return new Response(fromHex(eid), { status: 201 }); }
    if (u.pathname === '/entry') return says(i, 0) === down ? down() : new Response('', { status: me.entries.has(id) ? 200 : 404 });
    if (u.pathname === '/lock-claim') { me.claims += 1; return new Response('', { status: 201 }); }
    if (u.pathname === '/lock') { me.lockAsks = (me.lockAsks || 0) + 1; if (lockMs) await sleep(lockMs); if (!me.entries.has(id)) return new Response('no such entry', { status: 404 }); me.locks.set(id, JSON.parse(o.body)); return new Response('', { status: 201 }); }
    return new Response('', { status: 404 }); };
  return { s, fetcher, get bodies() { return bodies.size; }, holding: (id) => s.filter((x) => x.entries.has(id) && x.locks.has(id)).length };
}
const down = () => { throw new TypeError('fetch failed'); }, refuses = () => new Response('error the round is closed', { status: 409 }), handout = () => new Response('error publish the handout first', { status: 400 });
function page({ store, fetcher }) {
  const window = { ARENA_CURVE: pageCurve }, C = { ...PL, toHex, fromHex, entryId, decodeEntryContract, submitPick, entryProofDigest };
  const src = `${cut('    window.ARENA_ENTRY_PROOF = async function', '    window.ARENA_ORDER_SESSION_KEY')}\n${cut('    window.ARENA_KEPT_LOCK = (roundIdHex', '    // A WALLET SIGNED IN TO AT THE LOGIN PAGE IS RECOVERED')}`;
  new Function('window', 'ARENACLIENT', 'vault', 'fetch', 'console', src)(window, C, () => store, fetcher, { log() {}, warn() {} }); return window;
}
const again = (x, net, ms = 6000) => page({ store: x.store, fetcher: net.fetcher }).ARENA_ENTRY_AGAIN(x.kept, 5, Date.now() + ms);
const one = (x, net) => { assert.ok(net.bodies <= 1, 'one entry only'); assert.ok(net.holding(x.kept.entryIdHex) >= 5); };

test('#6779 reloaded before the post reached anyone: the same bytes go in with their lock, and the record names the entry', async () => {
  const x = await staked(), net = seats(); assert.deepEqual(await again(x, net), { ok: true, locked: true }); await sleep(50); one(x, net);
  assert.ok(net.s.every((s) => s.entries.size === 1)); assert.ok(net.s.filter((s) => s.claims).length >= 5, 'the claim on the lock goes with it');
  assert.equal(PL.savedLock(x.store, x.who).committedTo, x.kept.entryIdHex);
});
test('#6779 reloaded after some seats took it: they answer as before, no seat has two', async () => {
  const x = await staked(), net = seats(); net.s[0].entries.set(x.kept.entryIdHex, 1); net.s[3].entries.set(x.kept.entryIdHex, 1); PL.bindLockEntry(x.store, { ...x.who, entryId: fromHex(x.kept.entryIdHex) });
  assert.equal((await again(x, net)).ok, true); one(x, net); assert.ok(net.s.every((s) => s.entries.size <= 1));
});
test('#6779 with the pocket on: the round key is one only the wallet frame holds, and the frame is not asked', async () => {
  const frameKey = pageCurve.pointX(b32(0x77)), fp = framedPlayer({ ok: true, player: toHex(frameKey), order: 0, identityPubkey: toHex(b32(5)), identitySig: '66'.repeat(64) }, rid); assert.equal(fp.framed, true);
  const x = await staked(fp.pubkey, { identityPubkey: b32(5), identitySig: new Uint8Array(64).fill(0x66) }), net = seats(); assert.equal((await again(x, net)).ok, true); one(x, net);
  const e = decodeEntryContract(fromHex(x.kept.posting)); assert.equal(toHex(e.playerPubkey), toHex(frameKey)); assert.equal(toHex(e.identitySig), '66'.repeat(64), 'the consent the frame gave travels in the bytes');
  assert.equal(PL.savedLock(x.store, x.who).committedTo, x.kept.entryIdHex);
});
test('#6779 two seats down, or all of them at first, or the handout still on its way: it goes in all the same', async () => {
  for (const says of [(i) => (i < 2 ? down : null), (i, n) => (n === 1 ? down : null), (i, n) => (n === 1 ? handout : null)]) { const x = await staked(), net = seats(says); assert.equal((await again(x, net)).ok, true); one(x, net); }
});
test('#6779 every seat refuses it: said at once, nothing handed on', async () => {
  const x = await staked(), net = seats(() => refuses), t0 = Date.now(), got = await again(x, net); assert.equal(got.ok, false); assert.match(got.why, /the round is closed/); assert.ok(Date.now() - t0 < 1000); assert.equal(net.holding(x.kept.entryIdHex), 0);
});
test('#6779 too late to post: nothing goes out, only an entry the seats have goes on', async () => {
  const x = await staked(), none = seats(); assert.equal((await again(x, none, -1)).ok, false); assert.equal(none.s.reduce((n, s) => n + s.posts + s.locks.size, 0), 0);
  const net = seats(); net.s[2].entries.set(x.kept.entryIdHex, 1); assert.equal((await again(x, net, -1)).ok, true); assert.equal(net.s.reduce((n, s) => n + s.posts, 0), 0);
  assert.equal((await again(x, seats(() => down), -1)).ok, true, 'no seat reached: not said to be out');
});
test('#6779 a post that runs into the last moment sends nothing after it', async () => {
  const x = await staked(), net = seats(() => down), end = Date.now() + 700; await again(x, net, 700); const n = net.s.reduce((t, s) => t + s.posts, 0); await sleep(2500); assert.equal(net.s.reduce((t, s) => t + s.posts, 0), n); assert.ok(Date.now() > end);
});
test('#6779 two reloads: the first had handed the entry and its lock over, the second reaches no seat at first', async () => {
  const x = await staked(), first = seats(); assert.equal((await again(x, first)).ok, true); const t0 = Date.now(); let net = seats(() => (Date.now() - t0 < 1500 ? down : null)); net.s.forEach((s) => { s.entries.set(x.kept.entryIdHex, 1); s.locks.set(x.kept.entryIdHex, {}); });
  assert.equal((await again(x, net)).ok, true); one(x, net); net = seats(() => down); assert.deepEqual(await again(x, net, 300), { ok: true, locked: false, unsure: true }, 'no seat reached until the margin: not said to be out, nor to be in');
});
test('#6779 two reloads: one seat took the entry before the second one and is silent now, the others say "no such entry": not said to be out', async () => {
  const x = await staked(), open = () => new Promise(() => {}), first = seats((i) => (i ? open : null)), w = page({ store: x.store, fetcher: first.fetcher }); let tab = JSON.stringify(x.kept);
  w.ARENA_HOSTER_KEEP = (o) => { tab = JSON.stringify(o); }; w.ARENA_ENTRY_AGAIN(JSON.parse(tab), 5, Date.now() + 6000); await sleep(300); assert.equal(first.holding(x.kept.entryIdHex), 1, 'one seat has the entry and its lock');
  const net = seats((i) => (i ? refuses : down)), kept = JSON.parse(tab); assert.deepEqual(await page({ store: x.store, fetcher: net.fetcher }).ARENA_ENTRY_AGAIN(kept, 5, Date.now() + 6000), { ok: true, locked: false }); assert.ok(net.s[1].posts >= 1, 'and it is sent to the others again');
});
test('#6779 an answer after the last moment, or once the page is done with the bytes, writes the record no more', async () => {
  for (const done of [false, true]) { const x = await staked(), net = seats(() => () => new Promise((go) => setTimeout(() => go(new Response('', { status: 201 })), 500))), w = page({ store: x.store, fetcher: net.fetcher }); let kept = 0;
    w.ARENA_HOSTER_KEEP = () => { kept += 1; }; const r = w.ARENA_ENTRY_AGAIN(x.kept, 5, Date.now() + (done ? 900 : 300)); if (done) x.kept.posting = null; const now = Date.now;
    try { await sleep(700); assert.equal(kept, 0); await r; } finally { Date.now = () => now() + 3600000; await sleep(1500); Date.now = now; } }   // the client offers the lock on for minutes: its time is up here, so the file ends
});
test('#6779 fourteen addresses, seven of them no seat of the round: they say nothing about the entry', async () => {
  const nodes = [...NODES, ...NODES.map((n) => n.replace('seat', 'other'))], none = () => new Response('no such round', { status: 404 }), run = async (silent, has) => { const x = await staked(); x.kept.nodes = nodes; const net = seats((i) => (i > 6 ? none : i < silent ? down : refuses), { nodes });
    if (has) net.s[6].entries.set(x.kept.entryIdHex, 1); return again(x, net, 300); };
  assert.equal((await run(2, false)).ok, false); assert.deepEqual(await run(3, false), { ok: true, locked: false, unsure: true }, 'three silent: it may be in'); assert.deepEqual(await run(2, true), { ok: true, locked: false }); assert.equal((await run(0, false)).ok, false);
  const x = await staked(); x.kept.nodes = nodes; const net = seats((i) => (i > 6 ? none : null), { nodes }); assert.equal((await again(x, net)).locked, true); one(x, net);
});
test('#6889 the round\'s seats are counted by key: dead addresses of other nodes make no entry "in", a seat with two addresses is one, and not known is said', async () => {
  const none = () => new Response('no such entry', { status: 404 }), others = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => `https://other-${n}.example`), nodes = [...NODES, ...others];
  const run = async (dead, change = () => {}) => { const x = await staked(); x.kept.nodes = [...nodes]; change(x.kept); const all = [...new Set([...x.kept.nodes, ...(x.kept.seats || []).flatMap((c) => c.flatMap((s) => s.at))])]; return again(x, seats((i) => (dead.includes(all[i]) ? down : none), { nodes: all }), -1); };
  assert.equal((await run(others.slice(0, 3))).ok, false, 'three dead addresses, none of the round: every seat says it has no such entry'); assert.equal((await run(others)).ok, false);
  assert.deepEqual(await run(NODES.slice(0, 3)), { ok: true, locked: false, unsure: true }, 'three of the seven silent: not known');
  assert.equal((await run(['https://old1.example', 'https://old2.example', 'https://old3.example'], (k) => { for (const i of [0, 1, 2]) { k.seats[0][i].at.push(`https://old${i + 1}.example`); k.nodes.push(`https://old${i + 1}.example`); } })).ok, false, 'a second address of a seat that answered');
  assert.equal((await run(NODES.slice(0, 3), (k) => { k.nodes = others; })).unsure, true, 'seats the list does not name are asked, and are silent');
  assert.equal((await run(NODES.slice(0, 3), (k) => { k.seats.push(k.seats[0].map((s, i) => (i < 3 ? { node: `${i}`.repeat(64), at: [others[i]] } : s))); })).unsure, true, 'two committees: one that may hold it is enough');
  assert.equal((await run([others[0]], (k) => { k.seats = null; })).unsure, true, 'seats not known and an address silent'); assert.equal((await run([], (k) => { k.seats = null; })).ok, false, 'every address says no');
});
test('#6889 the seats kept with the entry: every address this page knows a key by', () => {
  const store = shelf(), A = 'a1'.repeat(32), B = 'b2'.repeat(32); store.setItem('arena.nodes.testnet.2', JSON.stringify([{ node: A.toUpperCase(), endpoint: 'https://a.example/' }, 'https://plain.example']));
  const window = { ARENA_VIA_ALT: (u) => (u === 'https://net.example/a' ? 'https://a2.example' : u), ARENA_ANNOUNCED: 1 }, C = { toHex, checkedCensusFor: () => 'census', seatEndpointsOf: (c, [k], { announced }) => (k === A ? [announced ? 'https://a3.example' : 'https://net.example/a'] : []) };
  new Function('window', 'ARENACLIENT', 'vault', 'location', cut('    window.ARENA_ENTRY_SEATS = ', '    // THE SAME ENTRY AGAIN'))(window, C, () => store, { hostname: 'x' });
  assert.deepEqual(window.ARENA_ENTRY_SEATS({}, [[fromHex(A), B], null, []]), [[{ node: A, at: ['https://a.example', 'https://a3.example', 'https://net.example/a', 'https://a2.example'] }, { node: B, at: [] }]]);
  assert.equal(window.ARENA_ENTRY_SEATS({}, [null, []]), null); C.checkedCensusFor = () => { throw new Error('none'); }; assert.equal(window.ARENA_ENTRY_SEATS({}, [[A]]), null);
  assert.match(PAGE, /seats: window\.ARENA_ENTRY_SEATS \? window\.ARENA_ENTRY_SEATS\(round, \[seated, /);
});
test('#6779 every seat answers 409 while it holds the entry: that is no refusal', async () => {
  const x = await staked(), net = seats((i, n) => (n ? () => new Response('this signer node has no port of that federation', { status: 409 }) : null)); net.s.forEach((s) => s.entries.set(x.kept.entryIdHex, 1));
  assert.deepEqual(await again(x, net), { ok: true, locked: false });
});
test('#6779 a lock check of 3 s begun just before the margin: nothing new goes out after it, and the entry is in', async () => {
  const x = await staked(), net = seats(() => null, { lockMs: 3000 }), t0 = Date.now(), got = await again(x, net, 500); assert.equal(got.ok, true); assert.ok(Date.now() - t0 < 1500); const n = () => net.s.reduce((t, s) => t + s.posts + (s.lockAsks || 0), 0), was = n(); assert.equal(was, 14);
  await sleep(4500); assert.equal(n(), was); assert.equal(net.holding(x.kept.entryIdHex), 7);
});
test('#6779 at the margin nobody is waited for: the first seat that has the entry is enough, a silent address costs 3 s at most, and after a 201 nobody is asked', async () => {
  const never = () => new Promise(() => {}), hang = (net, i) => ({ s: net.s, fetcher: (u, o = {}) => (new URL(u).origin === NODES[i] && !o.method ? never() : net.fetcher(u, o)) }), timed = async (x, net, ms) => { const t0 = Date.now(), got = await again(x, net, ms); return [got, Date.now() - t0]; };
  const x = await staked(), one1 = seats(); one1.s[4].entries.set(x.kept.entryIdHex, 1); one1.s[4].locks.set(x.kept.entryIdHex, {}); const [a, ta] = await timed(x, hang(one1, 0), -1); assert.deepEqual(a, { ok: true, locked: false }); assert.ok(ta < 300, `${ta} ms`);
  const [b, tb] = await timed(x, hang(seats(), 0), -1); assert.equal(b.ok, false); assert.ok(tb < 3300, `${tb} ms`); console.log(`  one seat has it: ${ta} ms; nobody has it and one address is silent: ${tb} ms`);
  let asked = 0; const slow = seats(() => null, { lockMs: 2000 }), [c, tc] = await timed(await staked(), { s: slow.s, fetcher: (u, o = {}) => { if (new URL(u).pathname === '/entry' && !o.method) { asked += 1; return never(); } return slow.fetcher(u, o); } }, 400); assert.deepEqual(c, { ok: true, locked: false }); assert.ok(tc < 700, `${tc} ms`); assert.equal(asked, 0);
});
test('#6779 a duplicated tab posts the same entry: one entry, one stake', async () => {
  const x = await staked(), net = seats(); const got = await Promise.all([again(x, net), again(x, net)]); assert.ok(got.every((g) => g.ok)); one(x, net); assert.ok(net.s.every((s) => s.entries.size === 1));
});
test('#6779 bytes that are not the kept entry, or a lock another entry has: nothing is posted', async () => {
  const x = await staked(), net = seats(); assert.equal((await again({ ...x, kept: { ...x.kept, entryIdHex: 'ab'.repeat(32) } }, net)).ok, false);
  PL.bindLockEntry(x.store, { ...x.who, entryId: b32(9) }); const other = await again(x, net); assert.equal(other.ok, false); assert.match(other.why, /one lock is one entry/); assert.equal((await again({ ...x, store: shelf() }, net)).ok, false); assert.equal(net.bodies, 0);
});
test('#6779 the page keeps the bytes before the post, for a paid entry only, and drops them when no seat can have the entry', () => {
  const go = PAGE.slice(PAGE.indexOf('window.ARENA_HOSTED_GO = async')), at = (s) => { const i = go.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at('if (paidEntry && client.stakeLock && clients.length) keep(posting = { ...goingOf(entry), order: framedOrder, draw: draw - 1, version: Number(round.protocolVersion), posting: ') < at('try { await client.join(entry); } catch'));
  // dropped only when no seat can have it: every one refused, or nothing went out; a paid one is never made again: its lock is named in it once (kanban #7964, #7814)
  assert.match(go, /\n\s+const gone = !!\(\(e && e\.nowhere\) \|\| !client\.entryOut\);\n\s+if \(paidEntry && \(anew \|\| gone\)\) keep\(null\);/);
  assert.match(go, /\n\s+const anew = \(stale \|\| clock\) && !paidEntry;\n/);
});
/** Seats that take the entry only with its player's signature behind the session key's as they do for a ticket's entry. */
const signedOnly = (net, frameKey) => ({ s: net.s, fetcher: async (u, o = {}) => {
  if (new URL(u).pathname === '/entry' && o.method === 'POST') { const p = String(o.headers['x-arena-entry-proof']), body = new Uint8Array(o.body);
    if (p.length !== 256 || !pageCurve.verify(fromHex(p.slice(128)), pocketEntryDigest(entryId(decodeEntryContract(body))), frameKey)) return new Response('error the entry carries no signature of its player', { status: 403 });
    return net.fetcher(u, { ...o, headers: { ...o.headers, 'x-arena-entry-proof': p.slice(0, 128) } }); }
  return net.fetcher(u, o); } });
test('#7845 a run whose first post carried the player\'s signature carries it again after a reload, kept or made once more by the same wallet frame', async () => {
  const secret = b32(0x77), key = pageCurve.pointX(secret), sigOf = (x) => toHex(pageCurve.signSchnorr(pocketEntryDigest(fromHex(x.kept.entryIdHex)), secret));
  // kept with the entry: the frame is not asked, it may not be connected yet
  const x = await staked(key), a = signedOnly(seats(), key); x.kept.playerSig = sigOf(x); assert.deepEqual(await again(x, a), { ok: true, locked: true });
  // reloaded before the signature was kept: the frame is asked for the same bytes, with the order and the draw the entry was made with
  const y = await staked(key), b = signedOnly(seats(), key), asked = []; y.kept.order = 2; y.kept.draw = 3;
  const w = page({ store: y.store, fetcher: b.fetcher }); w.ARENA_POCKET_ENTRIES = { sign: async (...q) => { asked.push(q); return sigOf(y); } };
  assert.equal((await w.ARENA_ENTRY_AGAIN(y.kept, 5, Date.now() + 6000)).ok, true); assert.equal(asked.length, 1);
  assert.deepEqual([asked[0][0], asked[0][1], toHex(asked[0][2]), asked[0][3].choice, asked[0][3].keep], [RID, 2, y.kept.posting, 'run', { draw: 3 }]);
  // the first post needed none (no ticket, a round of 42): posted as it was, without the frame
  const n = await staked(key), d = seats(), u = page({ store: n.store, fetcher: d.fetcher }); n.kept.playerSig = ''; u.ARENA_POCKET_ENTRIES = { sign: async () => assert.fail('asked') };
  assert.equal((await u.ARENA_ENTRY_AGAIN(n.kept, 5, Date.now() + 6000)).ok, true);
  // the frame says no: nothing is posted, and its words are told; it never answers: not waited for past the margin
  const z = await staked(key), c = signedOnly(seats(), key), v = page({ store: z.store, fetcher: c.fetcher }); v.ARENA_POCKET_ENTRIES = { sign: async () => { throw new Error('your wallet did not sign this entry'); } };
  const no = await v.ARENA_ENTRY_AGAIN(z.kept, 5, Date.now() + 6000); assert.equal(no.ok, false); assert.match(no.why, /did not sign this entry/); assert.equal(c.s.reduce((n, s) => n + s.posts, 0), 0);
  v.ARENA_POCKET_ENTRIES = { sign: () => new Promise(() => {}) }; const t0 = Date.now(); assert.equal((await v.ARENA_ENTRY_AGAIN(z.kept, 5, Date.now() + 500)).ok, false); assert.ok(Date.now() - t0 < 2000);
});
test('#7845 the page keeps the signature with the bytes, before the entry is out', async () => {
  const src = cut('      const keepSigned = ', '      const makeKey = async'), kept = [];
  const got = new Function('ARENACLIENT', 'kept', `let posting = null; ${src}; return { set: (p) => { posting = p; }, keepSigned };`)({ toHex, fromHex }, kept);
  assert.equal(got.keepSigned('', (r) => kept.push(r)), null); assert.equal(kept.length, 0);
  got.set({ entryIdHex: 'ab', posting: 'cd' }); assert.equal(got.keepSigned('', (r) => kept.push(r)), null); assert.equal(kept.pop().playerSig, '', 'none needed is kept too'); assert.equal(toHex(got.keepSigned('66'.repeat(64), (r) => kept.push(r))), '66'.repeat(64)); assert.deepEqual(kept, [{ entryIdHex: 'ab', posting: 'cd', playerSig: '66'.repeat(64) }]);
  assert.match(PAGE, /keep\(posting = \{ \.\.\.goingOf\(entry\), order: \w+, draw: draw - 1, version: Number\(round\.protocolVersion\), posting: /);
  assert.match(PAGE, /\.\.\.\(!window\.ARENA_POCKET_ENTRIES \|\| window\.ARENA_POCKET_ENTRIES\.unsigned\(roundIdHex, framedOrder, Number\(round\.protocolVersion\)\) \? \{ playerSig: '' \}/, 'a round of 42 without a ticket waits for no wallet after a reload');
});
