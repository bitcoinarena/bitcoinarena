// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SERVED_FOREIGN_FILE ON A SEAT (kanban #4894, spec ruling 14786): POST /served-file-proof judges a kept tuple itself (the release from the files
// that travel with it under this seat's own publisher list), keeps the proof, slashes from protocol 42 (recorded before; kanban #4895), lists the convicted
// keys; the proof judge reads it with no round; the release pays the submitter half the hold and the reserves' escrow the rest; a bond
// withdrawal waits 30 days after the node's last signed page file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
import { pageHashesText } from '../src/app-bundle.js';
import { servedFileHeader, servedFileStands, servedFileProofOf, decodeServedFileProof, NO_RELEASE, SERVED_FOREIGN_FILE } from '../../arena-protocol/src/served-file.js';
import { createProofJudge } from '../src/proof-judge.js';
import { createSlashStarter } from '../src/slash-start-run.js';
import { fraudProofHash } from '../../arena-protocol/src/slash.js';
import http from 'node:http';
import { servedFileWait, SERVED_FILE_WAIT_MS } from '../src/bond-withdraw.js';
import { joinedWithLock } from './lock-fixture.js';

const sha = (b) => createHash('sha256').update(b).digest();
const shaHex = (b) => sha(b).toString('hex');
const hex = (b) => Buffer.from(b).toString('hex');
const verify = (s, m, k) => schnorr.verify(s, m, k);
const BAD_SECRET = Uint8Array.from(Buffer.alloc(32, 31));
const BAD = hex(schnorr.getPublicKey(BAD_SECRET));
const STRANGER = new Uint8Array(32).fill(0x5e);
const DAY = 24 * 3600 * 1000;

function publisher() {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const entry = pubs.entryOf({ name: 'P4894 seat', genesis: { threshold: 2, keys: raw }, sources: [] });
  return { trust: { format: pubs.PUBLISHERS_FORMAT, follow: entry.id, auto_update: false, publishers: [entry] },
    sigs: (sums) => keys.slice(0, 2).map((k, i) => `${raw[i]} ${sign(null, sums, k.privateKey).toString('base64')}`).join('\n') + '\n' };
}
function release(P, files) {
  const pageHashes = Buffer.from(pageHashesText({ csp: "default-src 'none'", files }));
  const sums = Buffer.from(`${shaHex(pageHashes)}  PAGE-SHA256SUMS\n`);
  return { pageHashes, sums, sigs: P.sigs(sums), id: sha(sums), bundle: shaHex(pageHashes) };
}
function tupleOf({ path, body, releaseId, timeMs = Date.now() - 60000, secret = BAD_SECRET }) {
  const origin = 'https://bad.example';
  const h = servedFileHeader({ origin, path, bodyHash: sha(body), releaseId, timeMs, nodeKey: schnorr.getPublicKey(secret), sign: (d) => schnorr.sign(d, secret) });
  return servedFileStands(h, { origin, path, bodyHash: sha(body), verify }).tuple;
}

test('#4894 the seat judges a kept tuple: SERVED_FOREIGN_FILE slashed at protocol 42 and the key listed as barred; recorded only before 42; no offence, forged, too old, undecided refused', async () => {
  const P = publisher();
  const OLD = release(P, { 'a.js': 'x=1', 'index.html': '<p>i</p>' });
  const NEW = release(P, { 'a.js': 'x=2', 'index.html': '<p>i</p>' });
  const dir = mkdtempSync(join(tmpdir(), 'sff-4894-'));
  writeFileSync(join(dir, 'trust.json'), JSON.stringify(P.trust));
  const was = process.env.ARENA_PAGE_CHECK_PUBLISHERS;
  process.env.ARENA_PAGE_CHECK_PUBLISHERS = join(dir, 'trust.json');
  let version = 42, held = true;
  const BOND = { pubkey: Buffer.from(BAD, 'hex'), txid: Buffer.alloc(32, 0xb1), vout: 2, bondSats: 100_000_000n };
  const s = await joinedWithLock({ servedFileGiven: { censusEntryOf: (n) => (held && n === BAD ? BOND : null), versionNow: () => version } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (b) => { const r = await fetch(`${base}/served-file-proof`, { method: 'POST', body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
    const files = (R) => ({ sums: R.sums.toString(), sigs: R.sigs, pageHashes: R.pageHashes.toString() });
    // a file whose hash is not in its claimed release, protocol 42 in force, bond held: slashed
    const evil = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NEW.id });
    const a = await post({ tuple: evil, ...files(NEW) });
    assert.equal(a.status, 201, a.body.why); assert.equal(a.body.offence, SERVED_FOREIGN_FILE); assert.equal(a.body.slashed, true);
    assert.equal((await post({ tuple: evil, ...files(NEW) })).status, 200, 'the same proof again: kept once');
    const listed = await (await fetch(`${base}/served-file-proofs`)).json();
    assert.deepEqual(listed.barred, [BAD], 'the census key is barred');
    assert.equal(listed.proofs[0].slashed, true);
    const held1 = s.d.round.servedFileProofs({ slashableOnly: true });
    assert.equal(held1.length, 1, 'handed to the slash starter');
    // the proof judge reads it with no round, and the bond it names
    const judge = createProofJudge({ committeeOf: () => ({ ok: false }), censusOf: () => ({ ok: false }), coreOf: () => null, beaconOf: () => ({ ok: false }), replayRunOf: () => null,
      servedFile: async () => ({ verdict: true, why: 'held' }) });
    const r = judge.read(held1[0].bytes);
    assert.equal(r.ok, true); assert.equal(r.kind, 'served-file'); assert.equal(r.roundId, null); assert.equal(hex(r.nodePubkey), BAD);
    assert.equal(hex(r.bond.txid), hex(BOND.txid)); assert.equal(r.bond.vout, 2); assert.equal(r.payTo, undefined, 'no payout target in a proof');
    assert.equal((await judge(held1[0].bytes)).verdict, true);
    // protocol 41 (kanban #4895: 40 too): recorded and named, not slashed
    version = 41;
    const evil2 = tupleOf({ path: '/site/inject.js', body: Buffer.from('steal()'), releaseId: NEW.id });
    const b = await post({ tuple: evil2, ...files(NEW) });
    assert.equal(b.status, 201, b.body.why); assert.equal(b.body.slashed, false); assert.equal(b.body.recorded, true); assert.match(b.body.why, /recorded and named, not slashed/);
    assert.equal(s.d.round.servedFileProofs({ slashableOnly: true }).length, 1, 'a recorded proof is not filed for a slash');
    version = 42;
    // an older signed release's file, named as that release: no offence
    const mid = tupleOf({ path: '/site/a.js', body: Buffer.from('x=1'), releaseId: OLD.id });
    const c = await post({ tuple: mid, ...files(OLD) });
    assert.equal(c.status, 409); assert.match(c.body.why, /no offence/);
    // a forged signature
    const forged = { ...evil, timeMs: evil.timeMs + 1 };
    assert.equal((await post({ tuple: forged, ...files(NEW) })).status, 409);
    // a release this seat cannot resolve (nothing travels): undecided, not slashed
    const und = await post({ tuple: tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NEW.id }) });
    assert.equal(und.status, 503); assert.match(und.body.why, /undecided/);
    // a tuple 31 days old after the bond was released: refused
    held = false;
    const old = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NEW.id, timeMs: Date.now() - 31 * DAY });
    const d = await post({ tuple: old, ...files(NEW) });
    assert.equal(d.status, 409); assert.match(d.body.why, /more than 30 days/);
    // within 30 days, bond gone: recorded (nothing left to slash)
    const recent = tupleOf({ path: '/site/b.js', body: Buffer.from('steal()'), releaseId: NEW.id, timeMs: Date.now() - 2 * DAY });
    const e = await post({ tuple: recent, ...files(NEW) });
    assert.equal(e.status, 201, e.body.why); assert.equal(e.body.slashed, false);
    // a key that was never a node's (kanban #6683): refused, nothing stored - and the release files no checker reads are not kept
    const before = { relayed: s.d.round.relayedBytes(), proofs: s.d.round.servedFileProofs().length };
    const nobody = tupleOf({ path: '/site/a.js', body: Buffer.from('x'), releaseId: new Uint8Array(32), timeMs: Date.now() - DAY, secret: STRANGER });
    const f = await post({ tuple: nobody, sums: 'j'.repeat(100_000), sigs: 'j'.repeat(100_000), pageHashes: 'j'.repeat(100_000) });
    assert.equal(f.status, 409, f.body.why); assert.match(f.body.why, /no node is known/);
    assert.deepEqual({ relayed: s.d.round.relayedBytes(), proofs: s.d.round.servedFileProofs().length }, before);
    held = true;
    const g = await post({ tuple: tupleOf({ path: '/site/c.js', body: Buffer.from('steal()'), releaseId: new Uint8Array(32) }), sums: 'j'.repeat(100_000), sigs: 'j'.repeat(100_000), pageHashes: 'j'.repeat(100_000) });
    assert.equal(g.status, 201, g.body.why);
    assert.ok(s.d.round.servedFileProofById(Buffer.from(g.body.proof, 'hex')).bytes.length < 1000, 'the unread release files were dropped');
    // not a tuple
    assert.equal((await post({ tuple: { node: 'x' } })).status, 400);
  } finally {
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_PAGE_CHECK_PUBLISHERS'); else process.env.ARENA_PAGE_CHECK_PUBLISHERS = was;
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});

test('#4894 the offence travels between seats: pushed at once to the other census seats (never the accused), again to one that dropped it, and taken from a seat as { proof }', async () => {
  const P = publisher();
  const NEW = release(P, { 'a.js': 'x=2' });
  const dir = mkdtempSync(join(tmpdir(), 'sff-g-4894-'));
  writeFileSync(join(dir, 'trust.json'), JSON.stringify(P.trust));
  const was = process.env.ARENA_PAGE_CHECK_PUBLISHERS, wasG = process.env.ARENA_SERVED_FILE_GOSSIP_MS;
  process.env.ARENA_PAGE_CHECK_PUBLISHERS = join(dir, 'trust.json'); process.env.ARENA_SERVED_FILE_GOSSIP_MS = '300';
  // three peers: one that drops the first two pushes, one that takes them, and the accused itself
  const got = { drop: [], take: [], accused: [] }; let drops = 2;
  const peer = (name) => new Promise((ok) => { const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    got[name].push(JSON.parse(b)); if (name === 'drop' && drops-- > 0) { res.writeHead(503); return res.end('{}'); } res.writeHead(201, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }); });
    srv.listen(0, '127.0.0.1', () => ok({ srv, base: `http://127.0.0.1:${srv.address().port}` })); });
  const peers = { drop: await peer('drop'), take: await peer('take'), accused: await peer('accused') };
  const BOND = { pubkey: Buffer.from(BAD, 'hex'), txid: Buffer.alloc(32, 0xb1), vout: 2, bondSats: 100_000_000n };
  const given = { censusEntryOf: (n) => (n === BAD ? BOND : null), versionNow: () => 42,
    peers: () => [{ node: 'aa'.repeat(32), base: peers.drop.base }, { node: 'bb'.repeat(32), base: peers.take.base }, { node: BAD, base: peers.accused.base }] };
  const s = await joinedWithLock({ servedFileGiven: given });
  const s2 = await joinedWithLock({ servedFileGiven: { ...given, peers: () => [] } });
  try {
    const t0 = Date.now();
    const evil = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NEW.id });
    const r = await fetch(`http://127.0.0.1:${s.d.port}/served-file-proof`, { method: 'POST', body: JSON.stringify({ tuple: evil, sums: NEW.sums.toString(), sigs: NEW.sigs, pageHashes: NEW.pageHashes.toString() }) });
    assert.equal(r.status, 201);
    const until = async (f, ms = 5000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) return false; await new Promise((x) => setTimeout(x, 50)); } return true; };
    assert.ok(await until(() => got.take.length >= 1), 'pushed at once');
    console.log(`#4894 measured: report taken at seat 1 -> held at a peer ${Date.now() - t0} ms`);
    assert.ok(await until(() => got.drop.length >= 3), 'a seat that dropped it is pushed again until it takes it');
    console.log(`#4894 measured: the dropping peer took it on push ${got.drop.length} after ${Date.now() - t0} ms (gossip pass 300 ms here, 10 min live)`);
    assert.equal(got.accused.length, 0, 'never pushed to the accused');
    const n = got.take.length; await new Promise((x) => setTimeout(x, 800));
    assert.equal(got.take.length, n, 'a seat that confirmed is not pushed again');
    // a seat takes the gossiped bytes themselves and judges them on its own: filed for the slash with no player online
    const t1 = Date.now();
    const g = await fetch(`http://127.0.0.1:${s2.d.port}/served-file-proof`, { method: 'POST', body: JSON.stringify(got.take[0]) });
    const gb = await g.json();
    assert.equal(g.status, 201, gb.why); assert.equal(gb.slashed, true);
    assert.equal(s2.d.round.servedFileProofs({ slashableOnly: true }).length, 1);
    console.log(`#4894 measured: a gossiped proof judged and filed at seat 2 in ${Date.now() - t1} ms`);
    // gossip of other bytes is judged, not trusted
    const forged = Buffer.from(got.take[0].proof, 'hex'); forged[forged.length - 1] ^= 1;
    assert.notEqual((await fetch(`http://127.0.0.1:${s2.d.port}/served-file-proof`, { method: 'POST', body: JSON.stringify({ proof: forged.toString('hex') }) })).status, 201);
  } finally {
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_PAGE_CHECK_PUBLISHERS'); else process.env.ARENA_PAGE_CHECK_PUBLISHERS = was;
    if (wasG === undefined) Reflect.deleteProperty(process.env, 'ARENA_SERVED_FILE_GOSSIP_MS'); else process.env.ARENA_SERVED_FILE_GOSSIP_MS = wasG;
    await s.d.close(); await s2.d.close(); for (const p of Object.values(peers)) p.srv.close(); rmSync(dir, { recursive: true, force: true });
  }
});

test('#4894 a bond withdrawal waits 30 days after the node\'s last signed page file', () => {
  const now = 1_900_000_000_000;
  assert.equal(SERVED_FILE_WAIT_MS, 30 * DAY);
  assert.equal(servedFileWait(null, now).ok, true);
  const w = servedFileWait(now - 29 * DAY, now);
  assert.equal(w.ok, false); assert.equal(w.untilMs, now + DAY); assert.match(w.why, /30 days after its last one/);
  assert.equal(servedFileWait(now - 30 * DAY, now).ok, true);
});

// kept for the proof format's own test (arena-protocol): a proof built from a tuple names the bond it was given
test('#4894 a proof names the bond the census gives the accused', () => {
  const t = tupleOf({ path: '/site/a.js', body: Buffer.from('x'), releaseId: Buffer.alloc(32, 1) });
  const b = servedFileProofOf({ tuple: t, bondTxid: Buffer.alloc(32, 9), bondVout: 3 });
  assert.equal(b[0], 0x5a);
});

test('#4894 the claim door: a pocket ticket of the slashed hoster, signed by its claim (player) key, kept once; paid in the signed list right after the slash confirms; another hoster or key refused', async () => {
  const { slashClaimDigest, slashPayoutDigest } = await import('../../arena-protocol/src/served-file.js');
  const T0 = Date.now() - 60000;
  const PROOF = 'ab'.repeat(32);
  const keyOf = (i) => Uint8Array.from(Buffer.alloc(32, 70 + i));
  const tickets = new Map();
  const idOf = (i) => String(i).padStart(64, '0');
  const ticketOf = (i, o = {}) => { const t = { id: idOf(i), hoster: BAD, round: 'cd'.repeat(32), player: hex(schnorr.getPublicKey(keyOf(i))), claimKey: hex(schnorr.getPublicKey(keyOf(i + 50))),   /* ruling 16257/16263: the player key claims */ amountMsat: 2_000_000n * BigInt(i), issuedMs: T0 - 7200e3, expiryMs: T0 + 3600e3, ...o }; tickets.set(t.id, t); return { id: t.id }; };
  const s = await joinedWithLock({ servedFileGiven: { peers: () => [],
    slashOf: (p) => (p === PROOF ? { id: PROOF, node: BAD, offenceMs: T0 - 3600e3, slashMs: T0, confirmedMs: T0, escrowMsat: 5_000_000n } : null),
    ticketStands: (json) => tickets.get(json.id) || null } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const claim = async (i, t, secret = keyOf(i)) => { const payTo = '5120' + hex(Buffer.alloc(32, i)); const r = await fetch(`${base}/slash-claim`, { method: 'POST',
      body: JSON.stringify({ slash: PROOF, ticket: t, sigs: [], payTo, sig: hex(schnorr.sign(slashClaimDigest({ slashId: PROOF, payTo }), secret)) }) }); return { status: r.status, body: await r.json() }; };
    const a = await claim(1, ticketOf(1));
    assert.equal(a.status, 201, a.body.why); assert.equal(a.body.stakeMsat, '2000000'); assert.equal(a.body.rule, 'in-order');
    assert.equal((await claim(1, { id: idOf(1) })).status, 200, 'one claim per ticket');
    assert.equal((await claim(2, ticketOf(2))).status, 201);
    assert.equal((await claim(3, ticketOf(3, { hoster: 'ef'.repeat(32) }))).status, 409, 'a ticket of another hoster');
    assert.equal((await claim(4, ticketOf(4), keyOf(9))).status, 409, 'signed by another key');
    assert.equal((await claim(6, ticketOf(6), keyOf(56))).status, 409, 'signed by the key in the ticket\'s claimKey field, not its player key (ruling 16257 on kanban #5092)');
    assert.equal((await fetch(`${base}/slash-claim`, { method: 'POST', body: JSON.stringify({ slash: 'cc'.repeat(32), ticket: ticketOf(5), payTo: '5120' + 'aa'.repeat(32), sig: '00'.repeat(64) }) })).status, 409, 'no such slash');
    const list = await (await fetch(`${base}/slash-payout?proof=${PROOF}`)).json();
    // spec ruling #5239 R3: paid at once in claim order while the escrow covers each claim in full - t1 (2 M of 5 M); t2 (4 M) does not fit
    // what is left (3 M) and waits for the window's end, where only such an overshoot is shared pro rata
    assert.equal(list.rule, 'in-order');
    assert.deepEqual(list.due.map((d) => [d.ticket, d.msat]), [[idOf(1), '2000000']], 'the first claim in full at once; the one past the escrow waits');
    assert.equal(list.reservesMsat, null, 'the reserves wait for the window end');
    const digest = slashPayoutDigest({ slashId: PROOF, due: list.due.map((d) => ({ ...d, msat: BigInt(d.msat) })), reservesMsat: 0n });
    assert.equal(schnorr.verify(Buffer.from(list.sig, 'hex'), digest, Buffer.from(list.signer, 'hex')), true, 'the list is signed by the seat');
  } finally { await s.d.close(); }
});

// ---- WHAT THE ACCUSED DID NOT SIGN DECIDES NOTHING (kanban #7082, #6282): the bond a proof names and the release files with it ----
const BOND3 = { pubkey: Uint8Array.from(Buffer.from(BAD, 'hex')), txid: Uint8Array.from(Buffer.alloc(32, 0xb7)), vout: 1, bondSats: 100_000_000n, hold: null, advert: { bondScriptTemplateVersion: 3, endpoint: 'https://bad.example' } };
const seatWith = async (given = {}) => {
  const s = await joinedWithLock({ servedFileGiven: { censusEntryOf: (n) => (n === BAD ? BOND3 : null), versionNow: () => 42, peers: () => [], ...given } });
  const base = `http://127.0.0.1:${s.d.port}`;
  return { base, round: s.d.round, close: () => s.d.close(), post: async (b) => { const r = await fetch(`${base}/served-file-proof`, { method: 'POST', body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; } };
};
/** The bonds the seat's own slash starter gets to with what the seat holds (stopped at the hold: nothing is signed or sent). */
const bondsReached = async (seat) => {
  const reached = [];
  const judge = createProofJudge({ committeeOf: () => ({ ok: false }), censusOf: () => ({ ok: false }), servedFile: async () => ({ verdict: true, why: 'stands' }) });
  const starter = createSlashStarter({ key: seat.round.pubkey, network: 'testnet4', db: seat.round.db, store: { held: () => null }, thresholdOf: () => 1, tipHeight: async () => 1000, entriesAtTip: async () => [BOND3],
    bytesOf: (id) => seat.round.relayGet(Buffer.from(id)), judge, holdsFor: (e) => { reached.push(`${hex(e.txid)}:${e.vout}`); return { holds: [], why: 'stopped by the test' }; },
    heldProofs: async () => seat.round.servedFileProofs({ slashableOnly: true }).map((p) => ({ proofId: p.proofId, bytes: seat.round.relayGet(Buffer.from(p.proofId)), seenMs: 0 })),
    feeCoin: async () => ({ ok: false, why: 'no wallet' }), send: async () => { throw new Error('nothing is sent'); }, urlsOf: () => [], stepMs: 0 });
  await starter.pass();
  return reached;
};
const REAL = [`${hex(BOND3.txid)}:1`];

test('#7082 a proof that names another bond than the accused holds is kept with the real one, at the seat that took it and the ones it is pushed to', async () => {
  const B = await seatWith(), A = await seatWith({ peers: () => [{ base: B.base, node: 'cd'.repeat(32) }] });
  try {
    const tuple = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NO_RELEASE });
    const own = await A.post({ proof: hex(servedFileProofOf({ tuple, bondTxid: new Uint8Array(32).fill(0xee), bondVout: 9 })) });
    assert.equal(own.status, 201, own.body.why); assert.equal(own.body.slashed, true);
    for (const end = Date.now() + 8000; !B.round.servedFileProofs().length && Date.now() < end;) await new Promise((ok) => setTimeout(ok, 30));
    for (const seat of [A, B]) {
      const r = await seat.post({ tuple });
      assert.equal(r.status, 200); assert.equal(r.body.slashed, true); assert.equal(r.body.proof, own.body.proof);
      assert.deepEqual(await bondsReached(seat), REAL);
    }
  } finally { await A.close(); await B.close(); }
});

test('#7082 a tuple first kept while the accused\'s bond was not known here is slashed once a proof with the bond it holds arrives', async () => {
  let read = false;
  const pushed = [];
  const peer = await new Promise((ok) => { const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { pushed.push(JSON.parse(b).proof); res.writeHead(201); res.end('{"ok":true}'); }); }); srv.listen(0, '127.0.0.1', () => ok(srv)); });
  const A = await seatWith({ censusEntryOf: (n) => (read && n === BAD ? BOND3 : null), peers: () => [{ base: `http://127.0.0.1:${peer.address().port}`, node: 'cd'.repeat(32) }] });
  // a node this seat knows from a round, whose bond it cannot read now (kanban #6683: about a key it does not know nothing is kept)
  A.round.db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(new Uint8Array(32).fill(0x4d), Buffer.from(BAD, 'hex'));
  try {
    const tuple = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NO_RELEASE });
    const first = await A.post({ tuple });
    assert.equal(first.status, 201); assert.equal(first.body.slashed, false, 'recorded: no bond to take is known');
    assert.deepEqual(await bondsReached(A), []);
    read = true;
    const again = await A.post({ tuple });
    assert.equal(again.status, 200); assert.equal(again.body.slashed, true); assert.notEqual(again.body.proof, first.body.proof);
    assert.deepEqual(await bondsReached(A), REAL);
    for (const end = Date.now() + 8000; pushed.length < 2 && Date.now() < end;) await new Promise((ok) => setTimeout(ok, 30));
    assert.equal(pushed.length, 2); assert.equal(hex(fraudProofHash(Uint8Array.from(Buffer.from(pushed[1], 'hex')))), again.body.proof, 'the one that can start the slash is pushed to the other seats too');
    // the same tuple with a bond nobody holds does not move it back
    await A.post({ proof: hex(servedFileProofOf({ tuple, bondTxid: new Uint8Array(32).fill(0xee), bondVout: 9 })) });
    read = false;
    await A.post({ proof: hex(servedFileProofOf({ tuple, bondTxid: new Uint8Array(32).fill(0xef), bondVout: 9 })) });
    assert.deepEqual(await bondsReached(A), REAL);
  } finally { await A.close(); peer.close(); }
});

test('#6282 a slash stands at a seat that kept another copy of the proof than the start names; not for a copy whose signed fields differ', async () => {
  const B = await seatWith();
  try {
    const tuple = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NO_RELEASE });
    const copy = (over = {}, t = tuple) => { const bytes = servedFileProofOf({ tuple: t, bondTxid: BOND3.txid, bondVout: 1, ...over }); return { bytes, id: fraudProofHash(bytes) }; };
    // the copy this seat holds, as a seat before this change could keep it: other release files
    const kept = copy({ sums: 'other' }), named = copy(), moved = copy({}, { ...tuple, path: '/site/b.js' }), otherBond = copy({ bondVout: 7 });
    assert.equal(B.round.keepServedFileProof({ tupleSig: tuple.sig, nodePubkey: Buffer.from(BAD, 'hex'), proofId: kept.id, bytes: kept.bytes, signedMs: tuple.timeMs, slashable: true }).fresh, true);
    B.round.db.exec('CREATE TABLE IF NOT EXISTS slash_holds (start TEXT PRIMARY KEY, height INTEGER NOT NULL, round_id TEXT, proof_id TEXT, node TEXT NOT NULL, bond TEXT NOT NULL, seen_ms INTEGER NOT NULL, census_key TEXT, rate INTEGER, hold_value INTEGER, hold_script BLOB, slash_height INTEGER)');
    const stands = async (x, n) => {
      // the start's proof as the release run leaves it: its bytes in the relay, its hold read
      B.round.relayPut(Buffer.from(x.id), x.bytes);
      B.round.db.prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms, census_key, hold_value) VALUES (?, 100, NULL, ?, ?, ?, ?, ?, 50000)').run(n.repeat(32), hex(x.id), BAD, REAL[0], Date.now(), '22'.repeat(32));
      return (await fetch(`${B.base}/slash-payout?proof=${hex(x.id)}`)).status;
    };
    assert.equal(await stands(kept, '11'), 200, 'control: the copy kept here');
    assert.equal(await stands(named, '12'), 200, 'the copy the start names');
    assert.equal(await stands(moved, '13'), 404); assert.equal(await stands(otherBond, '14'), 404);
    // the relay lets a copy go after days: the slash still stands
    B.round.db.prepare('UPDATE relayed SET hash = zeroblob(32) WHERE hash = ?').run(Buffer.from(named.id));
    assert.equal((await fetch(`${B.base}/slash-payout?proof=${hex(named.id)}`)).status, 200);
  } finally { await B.close(); }
});

test('#6282 release files sent with a tuple that do not stand are not kept: a seat that runs that release puts its own, and a seat that does not can judge the copy', async () => {
  const P = publisher(), NEW = release(P, { 'a.js': 'x=2' }), dir = mkdtempSync(join(tmpdir(), 'sff-6282-'));
  writeFileSync(join(dir, 'trust.json'), JSON.stringify(P.trust));
  for (const [name, b] of [['a.js', 'x=2'], ['PAGE-SHA256SUMS', NEW.pageHashes], ['SHA256SUMS', NEW.sums], ['SHA256SUMS.sigs', NEW.sigs]]) writeFileSync(join(dir, name), b);
  const names = ['ARENA_PAGE_CHECK_PUBLISHERS', 'ARENA_APP_DIR'], was = names.map((k) => process.env[k]);
  process.env.ARENA_PAGE_CHECK_PUBLISHERS = join(dir, 'trust.json');
  const other = await seatWith();
  process.env.ARENA_APP_DIR = dir;
  const runs = await seatWith();
  try {
    const tuple = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NEW.id });
    assert.equal((await other.post({ tuple, sums: 'x', sigs: 'y', pageHashes: 'z' })).status, 503, 'control: undecided where the release is not known');
    const a = await runs.post({ tuple, sums: 'x', sigs: 'y', pageHashes: 'z' });
    assert.equal(a.status, 201, a.body.why); assert.equal(a.body.slashed, true);
    const bytes = runs.round.servedFileProofs()[0].bytes;
    assert.equal(hex(decodeServedFileProof(bytes).sums), hex(NEW.sums));
    const b = await other.post({ proof: hex(bytes) });
    assert.equal(b.status, 201, b.body.why); assert.equal(b.body.slashed, true); assert.equal(b.body.proof, a.body.proof);
  } finally { names.forEach((k, i) => { process.env[k] = was[i] ?? ''; }); await other.close(); await runs.close(); }
});
