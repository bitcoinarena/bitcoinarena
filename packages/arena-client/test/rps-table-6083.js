// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROCK PAPER SCISSORS TABLE OF SEVEN STAND-IN SEATS FOR THE TESTS OF KANBAN #6083: they hold the round, both entries and a lock-set certificate signed by six of them,
// take a reveal as a seat does (signed, and only from 5 s to 10 s after the close: lock-set-book.js setFinal, the round's end), and any of them can be dead in one of the three ways a dead seat is seen.
import { createHash, createPrivateKey, createPublicKey, verify as edVerify } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { lockSetOf, lockSetId, lockSetSignatureId, encodeLockSetCertificate } from '../../arena-protocol/src/lock-set.js';
import { revealProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { moveCommitment, revealSignerOfPkcs8 } from '../src/head-to-head.js';
import { handoffMake } from '../src/handoff.js';
import { identityAtDigest } from '../../arena-protocol/src/identity-proof.js';

export const WAYS = ['5xx', 'refused', 'silent'];
const b32 = (n) => new Uint8Array(32).fill(n);
const SESSION_OF_ALL = '302e020100300506032b657004220420' + '5a'.repeat(32);
const secrets = Array.from({ length: 7 }, (_, i) => b32(0x31 + i)), keys = secrets.map((s) => schnorr.getPublicKey(s));
const edPub = (hex) => createPublicKey(createPrivateKey({ key: Buffer.from(hex, 'hex'), format: 'der', type: 'pkcs8' }));
export const saltOf = (roundHex, SESSION = SESSION_OF_ALL) => new Uint8Array(createHash('sha256').update('ARENA/v1/HostedRpsSalt').update(Buffer.from(SESSION.slice(32), 'hex')).update(Buffer.from(roundHex, 'hex')).digest());

export async function rpsTable({ dead = {}, lie = {}, move = 2, theirs = 1, closeInMs = -100, certifyMs = 200, opensMs = 5000, foreignSalt = false, inSet = true, certifies = true, required = true, seed = 1, stakeMsat = 100000n, sessionOf = null } = {}) {
  const closeMs = Date.now() + closeInMs, close = BigInt(closeMs), certAt = closeMs + certifyMs;
  const ROUND = { protocolVersion: 40, networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x67), simCoreHash: b32(seed),
    startTimeMs: close, entryCloseMs: close, objectionWindowMs: 60000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0), censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: close - 120000n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat, bondMinSats: 100000n, blockTicks: 301, startDeadlineTicks: 150, exposureReference: 1000, corridorHalfWidth: 40,
    spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: keys };
  const contract = encodeRoundContract(ROUND), rid = roundId(ROUND), round = toHex(rid);
  const SESSION = sessionOf ? await sessionOf(round) : SESSION_OF_ALL;   // sessionOf(round): the round's own session key (kanban #6120)
  const pub = new Uint8Array(edPub(SESSION).export({ type: 'spki', format: 'der' }).subarray(-32));
  const entryOf = (sessionPubkey, player, commit) => ({ roundId: rid, playerPubkey: b32(player), sessionPubkey, stakeCommitment: b32(0x34), stakeMsat: 100000n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: new Uint8Array(32),
    vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33).fill(2), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    claimKeyAttestationRef: new Uint8Array(32), commit });
  const salt = foreignSalt ? b32(9) : saltOf(round, SESSION);
  const mineE = entryOf(pub, 0x32, moveCommitment({ roundId: rid, sessionPubkey: pub, move, salt })), theirsE = entryOf(b32(0x77), 0x33, moveCommitment({ roundId: rid, sessionPubkey: b32(0x77), move: theirs, salt: b32(8) }));
  const entries = new Map([mineE, theirsE].map((e) => [toHex(entryId(e)), encodeEntryContract(e)])), [mine, opp] = [...entries.keys()];
  const set = lockSetOf({ roundId: rid, entries: inSet ? [mine, opp] : [opp] });
  const certOf = (by, at) => toHex(encodeLockSetCertificate({ set, sigs: by.map((sk) => ({ key: schnorr.getPublicKey(sk), atMs: at, sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs: at }), sk) })).sort((a, b) => (toHex(a.key) < toHex(b.key) ? -1 : 1)) }));
  const certificate = certOf(secrets.slice(0, 6), close + 100n), forged = { otherKeys: certOf([1, 2, 3, 4, 5, 6].map((i) => b32(0x60 + i)), close + 100n), beforeClose: certOf(secrets, close - 1n), tooFew: certOf(secrets.slice(0, 4), close + 100n) };
  // an entry anybody can make with the player's public key, with another commitment or none
  const fakes = Object.fromEntries([['fake', b32(5)], ['fakeNoMove', undefined], ['copy', mineE.commit]].map(([k, commit]) => { const e = entryOf(pub, 0x35, commit); if (!commit) delete e.commit; const id = toHex(entryId(e)); entries.set(id, encodeEntryContract(e)); return [k, id]; }));
  // another entry of the player's own, with a move that opens, that never got its lock
  const secondE = entryOf(pub, 0x36, moveCommitment({ roundId: rid, sessionPubkey: pub, move: (move + 1) % 3, salt })), second = toHex(entryId(secondE)); entries.set(second, encodeEntryContract(secondE));
  const seats = keys.map((_, i) => `https://seat${i + 1}.example`), revealed = new Map(), asked = [], bodies = [], sent = [], locks = []; let shut = false;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const table = { round: ROUND, closeMs, seats, mine, opp, second, player: mineE.playerPubkey, session: toHex(pub), oppSession: '77'.repeat(32), move, theirs, salt, dead, locks, accepted: () => true, lost: null, forged, revealed, asked, bodies, sent, verify: (s, m, k) => schnorr.verify(s, m, k), close: () => { shut = true; }, isShut: () => shut };
  table.handoff = handoffMake({ roundId: round, entryId: null, gameId: '67'.repeat(32), clientHash: 'ef'.repeat(32), sessionKeyPkcs8: SESSION, committee: keys.map((k, i) => ({ node: toHex(k), endpoint: seats[i] })), name: 'p',
    hoster: { node: toHex(keys[0]), rank: 1 }, expiresMs: closeMs + 600000, back: 'https://login.example/index.html' });
  table.revealArgs = () => ({ roundIdHex: round, entryIdHex: mine, move, salt, nodes: seats, entryCloseMs: close, verify: table.verify, fetcher: table.fetch, committee: keys.map(toHex), sign: revealSignerOfPkcs8(SESSION) });
  table.fetch = async (url, init = {}) => {
    const u = new URL(String(url)), i = seats.indexOf(u.origin); asked.push(`${i + 1} ${u.pathname}`);
    const sig = init.signal; sent.push(`${init.method || 'GET'} ${u.href} ${JSON.stringify(init.headers || {})} ${init.body || ''}`); if (u.pathname === '/reveal') bodies.push({ seat: i, body: init.body, atMs: Date.now() });
    const lostNow = table.lost && Date.now() >= closeMs + table.lost[0] && Date.now() < closeMs + table.lost[1];
    if (shut && u.pathname === '/reveal') return new Response('over', { status: 409 });
    if (dead[i] === 'refused') throw new TypeError('Failed to fetch');
    if (dead[i] === 'silent' || lostNow) return new Promise((_, no) => { const keep = setTimeout(() => {}, 12000); const end = () => { clearTimeout(keep); no(sig.reason || new Error('aborted')); }; if (sig) { if (sig.aborted) end(); else sig.addEventListener('abort', end); } });
    if (dead[i] === '5xx') return new Response('Bad Gateway', { status: 502 });
    // GET /identity: the seat's time, signed by its node key over the asker's nonce and the address asked (server.js, kanban #5212)
    if (u.pathname === '/identity') { const nonce = u.searchParams.get('nonce'), at = u.searchParams.get('url'), time = Math.floor(Date.now() / 1000); return json(200, { node: toHex(keys[i]), url: at, time, urlSig: toHex(schnorr.sign(identityAtDigest(fromHex(nonce), at, time), secrets[i])) }); }
    if (u.pathname === '/round') return new Response(lie[i] === 'earlyClose' ? encodeRoundContract({ ...ROUND, startTimeMs: close - 60000n, entryCloseMs: close - 60000n }) : contract, { status: 200 });
    if (u.pathname === '/lock-set') {
      if (!required) return json(200, { round, required: false });
      if (lie[i] === 'theirs') return json(200, { required: true, entries: [opp] });
      if (lie[i] === 'notNeeded') return json(200, { round, required: false });
      if (forged[lie[i]]) return json(200, { required: true, views: [], signatures: [], certificate: forged[lie[i]], entries: [mine, opp] });
      if (fakes[lie[i]]) return json(200, { required: true, entries: [fakes[lie[i]]] });
      if (lie[i] === 'junk') return json(200, { required: true, entries: ['00'.repeat(32), 7, null] });
      const now = Date.now(), ok = certifies && now >= certAt; if (!certifies && now >= closeMs + 5000) return json(200, { required: true, views: [], signatures: [], certificate: null, entries: null, void: true });
      if (ok && !table.certReadAt) table.certReadAt = Date.now();
      return json(200, { required: true, views: now >= closeMs ? [{ entries: [mine, opp] }] : [], signatures: [], certificate: ok ? certificate : null, entries: ok ? [mine, opp] : null });
    }
    if (u.pathname === '/entry') { const id = u.searchParams.get('id'); if (lie[i] === 'junk') return new Response(entries.get(opp), { status: 200 }); return entries.has(id) ? new Response(entries.get(id), { status: 200 }) : new Response('no such entry', { status: 404 }); }
    if (u.pathname === '/lock' || u.pathname === '/fee-lock') { locks.push({ seat: i, door: u.pathname, entry: u.searchParams.get('entry'), body: init.body, atMs: Date.now() }); return table.accepted() ? new Response('', { status: 201 }) : new Response('the federation holds no such lock yet', { status: 409 }); }
    if (u.pathname === '/lock-claim') return new Response('', { status: 201 });
    if (u.pathname === '/reveal') {
      if (!certifies || Date.now() < certAt) return new Response('that round\'s lock set is not certified yet - ask again shortly', { status: 409 });
      if (Date.now() <= closeMs + opensMs) return new Response('not yet: the table\'s set is not final (kanban #4224) - ask again shortly', { status: 409 });
      if (Date.now() > closeMs + 10015) return new Response('the reveal window is over', { status: 409 });
      const b = JSON.parse(init.body), eid = u.searchParams.get('entry');
      const proofOk = !!b.proof && edVerify(null, revealProofDigest({ roundId: rid, entryId: fromHex(eid), move: b.move, salt: fromHex(b.salt) }), edPub(SESSION), Buffer.from(b.proof, 'hex'));
      if (!proofOk) return new Response('unsigned', { status: 403 });
      const fresh = !revealed.has(i); if (fresh) revealed.set(i, { entry: eid, move: b.move, proofOk, atMs: Date.now() });
      return json(fresh ? 201 : 200, { held: true, fresh });
    }
    if (u.pathname === '/reveals') return json(200, { reveals: [...(revealed.has(i) || shut ? [{ entry: mine, move }] : []), { entry: opp, move: theirs }] });
    return new Response('no', { status: 404 });
  };
  return table;
}
