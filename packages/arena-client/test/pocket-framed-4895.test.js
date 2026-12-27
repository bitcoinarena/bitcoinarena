// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// FRAME-SIGNED ENTRIES AND THE SLASH CLAIM (kanban #4895, protocol 42; #4894 spec 14810 point 2): a paid entry's round key is made in the wallet
// frame from the seed, so what the round pays goes to a key only the frame holds; the ticket names the player's claim key at that hoster; the
// frame's pockets are kept across a reload; after a SERVED_FOREIGN_FILE slash the login page finds its tickets by claim key alone and claims them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { framedPlayer, pocketStands } from '../src/pocket-lobby.js';
import { claimPocketsAfterSlash, claimWords } from '../src/pocket-claims.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret, pocketLockedDigest, pocketLockedStands, pocketPayoutSecret, pocketPayoutScript, pocketTicketFromJson, pocketTicketId } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest } from '../../arena-protocol/src/served-file.js';
import { dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk, pocketTicketsOfClaim } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk), verify: (s, m, k) => schnorr.verify(s, m, k) };
const verify = curve.verify;
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const NOW = 1_800_000_000_000;
const SEAT1 = 'https://seat1.testnet.example';
const NODES = [{ node: SEATS[0].hex, endpoint: SEAT1 }];
const contractV = (v) => ({ ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: v, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) });
const contract = contractV(42), rid = roundId(contract), ridHex = toHex(rid), hexContract = toHex(encodeRoundContract(contract));
const SEED = new Uint8Array(32).fill(9);
const idSk = identitySecretFor(SEED), identity = { pubkey: curve.pointX(idSk), sign: (d) => curve.signSchnorr(d, idSk) };
const keys = {
  roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: curve.pointX(sk), sign: (d) => curve.signSchnorr(d, sk) }; },
  claimKey: (hoster) => ({ pubkey: curve.pointX(pocketClaimSecret(SEED, hoster)) }),
  consent: () => ({ identityPubkey: identity.pubkey, identitySig: curve.signSchnorr(new Uint8Array(32).fill(1), idSk) }),
};

function seatRounds(c = contract) {
  const rounds = new Map(), bytes = encodeRoundContract(c), id = toHex(roundId(c));
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    r.get = (x) => (toHex(x) === id ? { contract: bytes } : null);
    rounds.set(`https://door-${s.hex.slice(0, 8)}`, { r, s });
  }
  const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] };
  const fetcher = async (url, init) => {
    const base = String(url).replace(/\/pocket-ticket$/, '');
    const { r, s } = rounds.get(base);
    const got = pocketTicketAsk(JSON.parse(init.body), { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) });
    return { status: got.status, json: async () => got.body };
  };
  return { rounds, fetcher, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
function mainWallet(msat) {
  const w = { msat: BigInt(msat) };
  w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { w.msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); return JSON.stringify({ state: 'Success' }); };
  return w;
}
const frame = ({ s = seatRounds(), pockets, onPockets, collect } = {}) => walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet: mainWallet(3_000_000n), identity, verify, keys,
  collect, onPockets, pockets, committeeOf: async () => ({ ok: true, seats: s.list }), fetcher: s.fetcher, now: () => NOW });
const ask = (f, name, args = {}) => f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: name, args }, SEAT1);

test('#4895 frame-signed entries: the round key is the frame\'s (playerSecretFor of the seed), the ticket names it and the claim key at the hoster', async () => {
  const f = frame();
  assert.equal((await ask(f, 'hello')).framedKeys, true);
  const k = await ask(f, 'pocket.key', { contract: hexContract, order: 2 });
  assert.equal(k.ok, true, k.why);
  assert.equal(k.player, toHex(curve.pointX(playerSecretFor(SEED, rid, 2))), 'the key join.js playerFor makes for order 2');
  assert.notEqual(k.player, toHex(identity.pubkey), 'never the identity');
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 2 });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.player, k.player); assert.equal(got.ticket.player, k.player);
  assert.equal(got.ticket.claimKey, toHex(curve.pointX(pocketClaimSecret(SEED, SEATS[0].pk))), 'one claim key per seed and hoster');
  assert.equal(pocketStands(got, { player: toHex(identity.pubkey), session: 'ab'.repeat(32), verify, nowMs: NOW }).ok, true, 'the lobby takes it: ticket = the frame\'s round key, scope by the identity');
  const other = { ...got, player: SEATS[3].hex };   // the frame's answer names another round key than its ticket
  assert.match(pocketStands(other, { player: toHex(identity.pubkey), session: 'ab'.repeat(32), verify, nowMs: NOW }).why, /another player/);
  const fp = framedPlayer(k, rid);
  assert.equal(toHex(fp.pubkey), k.player); assert.equal(fp.framed, true); assert.equal(fp.order, 2);
  assert.throws(() => framedPlayer({ ok: false, why: 'nope' }, rid), /no key for this round: nope/);
});

test('#4895 the day consent: the frame signs only the digest it makes from the entry id, by the round key', async () => {
  const f = frame();
  const eid = new Uint8Array(32).fill(5);
  const r = await ask(f, 'pocket.dayconsent', { contract: hexContract, order: 0, entryId: toHex(eid) });
  assert.equal(r.ok, true, r.why);
  assert.equal(verify(fromHex(r.sig), dayEntryPlayerDigest(eid), curve.pointX(playerSecretFor(SEED, rid, 0))), true);
  assert.match((await ask(f, 'pocket.dayconsent', { contract: hexContract, order: 0, entryId: 'zz' })).why, /32 bytes hex/);
});

test('#4895 below protocol 42 the frame funds nothing and says so (every seat refused for the version)', async () => {
  const c41 = contractV(41), s = seatRounds(c41), f = frame({ s });
  const got = await ask(f, 'pocket.fund', { contract: toHex(encodeRoundContract(c41)), needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  assert.equal(got.ok, false); assert.equal(got.belowVersion, true); assert.match(got.why, /below protocol 42/);
});

test('#4895 state machine: a reload keeps the funded pocket (no second pocket of the round), a retried fund is refused, collect marks it', async () => {
  let kept = null;
  const s = seatRounds();
  const f1 = frame({ s, onPockets: (m) => { kept = JSON.stringify([...m.values()].map((p) => ({ ...p, amountMsat: String(p.amountMsat), paidMsat: String(p.paidMsat) }))); } });
  assert.equal((await ask(f1, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 })).ok, true);
  assert.match((await ask(f1, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 })).why, /already funded/, 'a retry (another tab, a double tap) funds nothing more');
  assert.ok(kept, 'saved on fund');
  // the frame reloads: its pockets come back from what was kept
  const back = new Map(JSON.parse(kept).map((p) => [p.round, { ...p, amountMsat: BigInt(p.amountMsat), paidMsat: BigInt(p.paidMsat) }]));
  let asked = null;
  const f2 = frame({ s, pockets: back, collect: async (o) => { asked = o; return { collected: true, creditedMsat: 190_000n }; } });
  assert.match((await ask(f2, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 })).why, /already funded/, 'after a reload too');
  const p = (await ask(f2, 'pockets')).pockets.find((x) => x.round === ridHex);
  assert.equal(p.state, 'funded'); assert.equal(p.amountMsat, '120000');
  const c = await ask(f2, 'collect', { contract: hexContract, order: 0 });
  assert.equal(c.ok, true); assert.equal(c.collected, true); assert.equal(c.creditedMsat, '190000');
  assert.equal(toHex(asked.roundId), ridHex); assert.equal(asked.order, 0);
  assert.equal(f2.pockets.get(ridHex).collected, true);
  const none = frame({ s });
  assert.match((await ask(none, 'collect', { contract: hexContract, order: 0 })).why, /collects nothing/);
});

test('#4895 the seats keep a ticket once: the same ticket asked again counts once, and GET by claim key returns it signed again', async () => {
  const s = seatRounds();
  const f = frame({ s });
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  const { r, s: seat } = s.rounds.get(s.list[2].endpoint);
  const claimHex = got.ticket.claimKey;
  const got2 = pocketTicketsOfClaim(claimHex, { round: r, sign: (d) => schnorr.sign(d, seat.sk) });
  assert.equal(got2.status, 200); const rows = got2.body.tickets;
  assert.equal(rows.length, 1);
  assert.equal(pocketTicketsOfClaim('zz', { round: r, sign: () => null }).status, 400);
  const tk = pocketTicketFromJson(rows[0].ticket);
  assert.equal(verify(fromHex(rows[0].sig), pocketTicketId(tk), seat.pk), true);
  assert.equal(r.openPocketTickets(SEATS[0].pk, NOW).length, 1);
});

test('#4895 after a slash the login page finds its open tickets by claim key and claims them with their player key, paid to its own payout key; nothing without a slash', async () => {
  const s = seatRounds();
  const f = frame({ s });
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  const SLASH = 'cd'.repeat(32), hoster = SEATS[0].hex;
  const posted = [];
  const seats = s.list.map((x) => ({ base: x.endpoint, pubkey: x.pubkey }));
  const fetcherOf = (slashed) => async (url, init) => {
    const u = new URL(url), base = `${u.protocol}//${u.host}`;
    const { r, s: seat } = s.rounds.get(base);
    if (u.pathname === '/served-file-proofs') return { ok: true, status: 200, json: async () => ({ proofs: slashed ? [{ node: hoster, proof: SLASH, slashed: true }] : [] }) };
    if (u.pathname === '/pocket-tickets') return { ok: true, status: 200, json: async () => pocketTicketsOfClaim(u.searchParams.get('claim'), { round: r, sign: (d) => schnorr.sign(d, seat.sk) }).body };
    if (u.pathname === '/slash-claim') { posted.push(JSON.parse(init.body)); return { status: 201, json: async () => ({ ok: true }) }; }
    return { status: 404, json: async () => ({}) };
  };
  assert.deepEqual(await claimPocketsAfterSlash({ seed: SEED, curve, seats, fetcher: fetcherOf(false) }), { slashes: 0, claims: [] });
  const r = await claimPocketsAfterSlash({ seed: SEED, curve, seats, fetcher: fetcherOf(true) });
  assert.equal(r.slashes, 1);
  assert.equal(r.claims.length, 1); assert.equal(r.claims[0].status, 201, r.claims[0].why);
  const payTo = toHex(pocketPayoutScript(curve.pointX(pocketPayoutSecret(SEED))));
  assert.equal(r.payTo, payTo);
  const c = posted[0];
  assert.equal(c.slash, SLASH); assert.equal(c.payTo, payTo);
  assert.equal(c.ticket.claimKey, got.ticket.claimKey);
  // ruling 16257/16263 (#5092): the claim key IS the ticket's player key - the entry's round key the frame made; the claimKey field only finds the tickets
  assert.equal(verify(fromHex(c.sig), slashClaimDigest({ slashId: SLASH, payTo }), fromHex(got.ticket.player)), true, 'signed by the ticket\'s player key (the claim key)');
  assert.ok(c.sigs.length >= 5, 'a threshold of seat signatures');
  assert.ok(!c.sigs.some((x) => x.seat === hoster), 'never the slashed hoster\'s word');
  await assert.rejects(claimPocketsAfterSlash({ seed: new Uint8Array(3), curve, seats, fetcher: fetcherOf(true) }), /own seed/);
});

test('#6149 the claim goes to the seats of the slash\'s census: a seat that joined later refuses, and a seat the page only learns from GET /slash-seats takes it', async () => {
  const s = seatRounds();
  const f = frame({ s });
  await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  const SLASH = 'cd'.repeat(32), hoster = SEATS[0].hex;
  const own = s.list.map((x) => ({ base: x.endpoint, pubkey: x.pubkey }));
  // nine seats only the census names: none takes it but the last two, so the page has to go past its first seven
  const others = Array.from({ length: 9 }, (_, i) => ({ node: toHex(new Uint8Array(32).fill(0x40 + i)), base: `https://census${i}.testnet.example` }));
  const run = async ({ census, takes }) => {
    const posted = [];
    const fetcher = async (url, init) => {
      const u = new URL(url), base = `${u.protocol}//${u.host}`, at = s.rounds.get(base);
      const json = (status, body) => ({ ok: status === 200, status, json: async () => body });
      if (u.pathname === '/served-file-proofs') return json(200, { proofs: at ? [{ node: hoster, proof: SLASH, slashed: true }] : [] });
      if (u.pathname === '/pocket-tickets') return json(200, pocketTicketsOfClaim(u.searchParams.get('claim'), { round: at.r, sign: (d) => schnorr.sign(d, at.s.sk) }).body);
      if (u.pathname === '/slash-seats') return census && at ? json(200, { ok: true, seats: [...census, { node: hoster, base: 'https://slashed.testnet.example' }] }) : json(404, {});
      if (u.pathname !== '/slash-claim') return json(404, {});
      posted.push(base);
      return takes(base) ? json(201, { ok: true }) : json(409, { why: 'this node is not in the census of this slash - ask another seat' });
    };
    const r = await claimPocketsAfterSlash({ seed: SEED, curve, seats: own, fetcher });
    return { r, posted };
  };
  const late = await run({ census: others, takes: (base) => /census[78]\./.test(base) });
  assert.equal(late.r.claims[0].status, 201, late.r.claims[0].why);
  assert.deepEqual(late.posted.filter((b) => b.includes('census')), others.map((x) => x.base), 'every census seat until two took it');
  assert.ok(!late.posted.includes('https://slashed.testnet.example'), 'never the slashed node');
  const quick = await run({ census: others, takes: (base) => base.includes('census') });
  assert.equal(quick.posted.length, 7, 'the first seven census seats took it: no more asked');
  const none = await run({ census: null, takes: () => true });
  assert.deepEqual(none.posted.slice().sort(), own.map((x) => x.base).sort(), 'no census named: every seat the page knows, as before');
});

test('#6149 the claim carries what the round\'s seats sign as locked: the largest amount a threshold signs, and without one it is filed and its row says it waits', async () => {
  const s = seatRounds(), f = frame({ s });
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  const SLASH = 'cd'.repeat(32), hoster = SEATS[0].hex, seats = s.list.map((x) => ({ base: x.endpoint, pubkey: x.pubkey }));
  const run = async (amounts) => {
    const posted = [], asked = [];
    const fetcher = async (url, init) => {
      const u = new URL(url), base = `${u.protocol}//${u.host}`, { r, s: seat } = s.rounds.get(base);
      const json = (status, body) => ({ ok: status === 200, status, json: async () => body });
      if (u.pathname === '/served-file-proofs') return json(200, { proofs: [{ node: hoster, proof: SLASH, slashed: true }] });
      if (u.pathname === '/pocket-tickets') return json(200, pocketTicketsOfClaim(u.searchParams.get('claim'), { round: r, sign: (d) => schnorr.sign(d, seat.sk) }).body);
      if (u.pathname === '/pocket-locked') {
        asked.push(JSON.parse(init.body));
        const amountMsat = amounts[seats.findIndex((x) => x.base === base)];
        if (amountMsat === null) throw new Error('connect ECONNREFUSED');
        const { round, player } = asked.at(-1);
        return json(200, { ok: true, seat: seat.hex, amountMsat, sig: toHex(schnorr.sign(pocketLockedDigest({ networkId: contractV(42).networkId, round, player, amountMsat }), seat.sk)) });
      }
      if (u.pathname !== '/slash-claim') return json(404, {});
      const body = JSON.parse(init.body);
      posted.push(body);
      return json(201, { ok: true, ...(!body.locked && { waits: 'this claim waits' }) });
    };
    return { ...(await claimPocketsAfterSlash({ seed: SEED, curve, seats, fetcher })), locked: posted[0].locked, asked };
  };
  const all = await run(Array(7).fill('100000'));
  assert.deepEqual(all.asked[0], { round: ridHex, player: got.ticket.player });
  assert.equal(all.locked.amountMsat, '100000');
  assert.equal(all.claims[0].state, 'listed');
  const stands = pocketLockedStands(all.locked, { networkId: contractV(42).networkId, round: ridHex, player: got.ticket.player, hoster, seats: SEATS.map((x) => x.pk), need: 5, verify });
  assert.equal(stands.ok, true, stands.why);
  const split = await run(['0', '0', '0', '0', '100000', '100000', '100000']);
  assert.equal(split.locked, undefined, 'no amount has a threshold: the seats gather it');
  assert.deepEqual([split.claims[0].status, split.claims[0].state], [201, 'waiting']);
  assert.match(claimWords(split), /^1 claim waits and is not paid yet/);
  assert.equal((await run(Array(7).fill(null))).claims[0].status, 201, 'silent seats do not stop the filing');
});

test('#6149 the page says how each claim stands, read from the seats, also when it is opened again: a claim that waits or was left out is never called paid', async () => {
  const s = seatRounds(), f = frame({ s });
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  const id = toHex(pocketTicketId(pocketTicketFromJson(got.ticket)));
  const SLASH = 'cd'.repeat(32), hoster = SEATS[0].hex, seats = s.list.map((x) => ({ base: x.endpoint, pubkey: x.pubkey }));
  /** A fresh page: `says(i)` the state seat i names, null where it holds no claim; `files` what its claim door answers. */
  const open = async (says, { file = false, files = [201, { ok: true }] } = {}) => {
    let posted = 0;
    const fetcher = async (url) => {
      const u = new URL(url), base = `${u.protocol}//${u.host}`, { r, s: seat } = s.rounds.get(base), i = seats.findIndex((x) => x.base === base);
      const json = (status, body) => ({ ok: status === 200, status, json: async () => body });
      if (u.pathname === '/served-file-proofs') return json(200, { proofs: [{ node: hoster, proof: SLASH, slashed: true }] });
      if (u.pathname === '/pocket-tickets') return json(200, pocketTicketsOfClaim(u.searchParams.get('claim'), { round: r, sign: (d) => schnorr.sign(d, seat.sk) }).body);
      if (u.pathname === '/slash-payout') { assert.deepEqual([u.searchParams.get('proof'), u.searchParams.get('ticket')], [SLASH, id]); return says(i) === undefined ? json(503, {}) : json(200, { claims: says(i) ? [{ ticket: id, state: says(i) }] : [] }); }
      if (u.pathname === '/slash-claim') { posted++; return json(...files); }
      return json(404, {});
    };
    const r = await claimPocketsAfterSlash({ seed: SEED, curve, seats, fetcher, file });
    return { words: claimWords(r), state: r.claims[0].state, posted };
  };
  const waits = await open(() => 'waiting');
  assert.equal(waits.posted, 0, 'opening the page files nothing');
  assert.equal(waits.words, '1 claim waits and is not paid yet: too few seats have confirmed your ticket or what you locked with it. The seats keep asking; look here again later.');
  assert.match((await open(() => 'left out')).words, /^1 claim was left out of the payout and not paid: too few seats had confirmed your ticket/);
  assert.match((await open(() => 'listed')).words, /^1 claim is accepted and waiting: sent on chain together with others to your wallet's payout key\.$/);
  assert.match((await open(() => null)).words, /^1 ticket\(s\) of yours at a slashed node are not claimed yet\.$/);
  assert.equal((await open((i) => (i < 3 ? 'listed' : 'waiting'))).state, 'waiting', 'what most seats say, never the slashed node\'s word');
  assert.equal((await open((i) => (i === 1 ? 'listed' : i === 2 ? 'left out' : undefined))).state, 'left out', 'the worse of two that are even');
  const late = await open(() => 'left out', { file: true, files: [409, { ok: false, why: 'the claims window has ended' }] });
  assert.match(late.words, /^1 claim was left out of the payout and not paid/, 'filed again after the close: the door\'s refusal is not what the player reads');
  for (const r of [waits, late]) assert.doesNotMatch(r.words, /taken|paid on chain/);
  assert.equal(claimWords({ slashes: 0, claims: [] }), 'No node is slashed for a foreign file.');
  assert.equal(claimWords({ slashes: 1, claims: [] }), 'No open ticket of yours at a slashed node.');
  assert.equal(claimWords({ slashes: 1, claims: [{ status: 409, why: 'that ticket does not stand' }] }), '1 claim was not taken: that ticket does not stand');
});
