// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SERVED_FOREIGN_FILE (§5A.3, kanban #4894, spec ruling 14786 points 3-4, PENALTY, VERSION): proven by the signed tuple and the public release
// lists alone; an older signed release's file is none; a forged signature is none; the window (bond held, else 30 days); the whole bond, half
// to the submitter and half to the reserves; slashing from protocol 42 (kanban #4895), recorded before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
import {
  servedFileHeader, servedFileStands, servedFileProofOf, decodeServedFileProof, encodeServedFileProof, isServedFileProof, releaseOfTuple, servedFileOffence,
  servedFileInWindow, servedFileSlashes, servedFileClaims, slashClaimDigest, SLASH_CLAIM_WINDOW_MS, servedFileBarred, listPathOf, SERVED_FOREIGN_FILE, SERVED_FILE_WINDOW_MS, NO_RELEASE,
} from '../src/served-file.js';
import { TYPE_SERVED_FILE_PROOF } from '../src/constants.js';

const sha = (b) => createHash('sha256').update(b).digest();
const shaHex = (b) => sha(b).toString('hex');
const hex = (b) => Buffer.from(b).toString('hex');
const verify = (s, m, k) => schnorr.verify(s, m, k);
const SECRET = Uint8Array.from(Buffer.alloc(32, 21));
const NODE = schnorr.getPublicKey(SECRET);
const DAY = 24 * 3600 * 1000;
const NOW = 1_900_000_000_000;

function publisher() {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const entry = pubs.entryOf({ name: 'P4894', genesis: { threshold: 2, keys: raw }, sources: [] });
  const trust = { format: pubs.PUBLISHERS_FORMAT, follow: entry.id, auto_update: false, publishers: [entry] };
  const sigs = (sums, n = 2) => keys.slice(0, n).map((k, i) => `${raw[i]} ${sign(null, sums, k.privateKey).toString('base64')}`).join('\n') + '\n';
  return { sigs, isSigned: ({ sums, sigs: s }) => { try { return pubs.verifyRelease({ sums: Buffer.from(sums), sigs: Buffer.from(s || '').toString(), trust }).ok === true; } catch { return false; } } };
}
function release(P, files) {
  const pageHashes = Buffer.from(['arena-page-hashes/1', "csp default-src 'none'", ...Object.entries(files).map(([p, b]) => `${shaHex(b)}  ${b.length}  ${p}`)].join('\n') + '\n');
  const bundle = shaHex(pageHashes);
  const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n`);
  return { pageHashes, bundle, sums, sigs: Buffer.from(P.sigs(sums)), id: sha(sums) };
}
function tupleOf({ path, body, releaseId, timeMs = NOW - DAY, origin = 'https://seat9.example', secret = SECRET }) {
  const h = servedFileHeader({ origin, path, bodyHash: sha(body), releaseId, timeMs, nodeKey: schnorr.getPublicKey(secret), sign: (d) => schnorr.sign(d, secret) });
  const st = servedFileStands(h, { origin, path, bodyHash: sha(body), verify });
  assert.equal(st.ok, true, st.why);
  return st.tuple;
}
const BOND = { bondTxid: Buffer.alloc(32, 0xb0), bondVout: 1 };
function judge(P, proofBytes, { known = () => null } = {}) {
  const proof = decodeServedFileProof(proofBytes);
  const rel = releaseOfTuple({ releaseId: proof.releaseId, attached: { sums: proof.sums, sigs: proof.sigs, pageHashes: proof.pageHashes }, isSigned: P.isSigned, known, sha256: sha });
  return servedFileOffence({ proof, release: rel, verify, sha256: sha });
}

test('#4894 the proof reads back byte for byte under its own type byte 0x5a', () => {
  const P = publisher();
  const R = release(P, { 'index.html': Buffer.from('<p>i</p>') });
  const t = tupleOf({ path: '/site/index.html', body: Buffer.from('evil'), releaseId: R.id });
  const bytes = servedFileProofOf({ tuple: t, ...BOND, sums: R.sums, sigs: R.sigs, pageHashes: R.pageHashes });
  assert.equal(TYPE_SERVED_FILE_PROOF, 0x5a); assert.equal(bytes[0], 0x5a); assert.ok(isServedFileProof(bytes));
  const p = decodeServedFileProof(bytes);
  assert.equal(hex(p.nodePubkey), hex(NODE)); assert.equal(p.path, '/site/index.html'); assert.equal(p.origin, 'https://seat9.example');
  assert.equal(p.timeMs, t.timeMs); assert.equal(p.payTo, undefined, 'no payout target: reporting earns nothing'); assert.equal(Buffer.from(p.sums).toString(), R.sums.toString());
  assert.deepEqual(encodeServedFileProof(p), bytes);
  assert.throws(() => decodeServedFileProof(Buffer.concat([bytes, Buffer.from([0])])));
  assert.equal(SERVED_FOREIGN_FILE, 'SERVED_FOREIGN_FILE');
});

test('#4894 a seat serving a file whose hash is not in its claimed release: the arbiter accepts SERVED_FOREIGN_FILE on the tuple and the release lists alone', () => {
  const P = publisher();
  const R = release(P, { 'index.html': Buffer.from('<p>i</p>'), 'a.js': Buffer.from('x=1') });
  // other bytes at a listed path, under /site/ and under /app/<bundle>/
  for (const path of ['/site/a.js', `/app/${R.bundle}/a.js`]) {
    const t = tupleOf({ path, body: Buffer.from('steal()'), releaseId: R.id });
    const j = judge(P, servedFileProofOf({ tuple: t, ...BOND, sums: R.sums, sigs: R.sigs, pageHashes: R.pageHashes }));
    assert.equal(j.offence, true, `${path}: ${j.why}`); assert.match(j.why, /its release lists/);
  }
  // a path the list does not hold
  const t2 = tupleOf({ path: '/site/inject.js', body: Buffer.from('steal()'), releaseId: R.id });
  assert.equal(judge(P, servedFileProofOf({ tuple: t2, ...BOND, sums: R.sums, sigs: R.sigs, pageHashes: R.pageHashes })).offence, true);
  // an /app/ path under another bundle is no path of that release
  const t3 = tupleOf({ path: `/app/${'cd'.repeat(32)}/a.js`, body: Buffer.from('x=1'), releaseId: R.id });
  assert.equal(judge(P, servedFileProofOf({ tuple: t3, ...BOND, sums: R.sums, sigs: R.sigs, pageHashes: R.pageHashes })).offence, true);
  // a node signing under no release (32 zero bytes): unsigned by construction
  const t4 = tupleOf({ path: '/site/a.js', body: Buffer.from('x=1'), releaseId: NO_RELEASE });
  const j4 = judge(P, servedFileProofOf({ tuple: t4, ...BOND }));
  assert.equal(j4.offence, true); assert.match(j4.why, /no release/);
  // the release files need not travel when the checker holds the release itself
  const t5 = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: R.id });
  const known = (id) => (id === hex(R.id) ? { sums: R.sums, pageHashes: R.pageHashes } : null);
  assert.equal(judge(P, servedFileProofOf({ tuple: t5, ...BOND }), { known }).offence, true);
});

test('#4894 no offence: the listed file, an older signed release\'s file, a forged signature; a release nobody can resolve is undecided', () => {
  const P = publisher();
  const OLD = release(P, { 'a.js': Buffer.from('x=1') });
  const NEW = release(P, { 'a.js': Buffer.from('x=2') });
  // the listed file under the release it names
  const ok = tupleOf({ path: '/site/a.js', body: Buffer.from('x=2'), releaseId: NEW.id });
  assert.equal(judge(P, servedFileProofOf({ tuple: ok, ...BOND, sums: NEW.sums, sigs: NEW.sigs, pageHashes: NEW.pageHashes })).offence, false);
  // a node mid-roll: the OLDER signed release's file, named as that release - no offence, though NEW lists other bytes
  const mid = tupleOf({ path: '/site/a.js', body: Buffer.from('x=1'), releaseId: OLD.id });
  const j = judge(P, servedFileProofOf({ tuple: mid, ...BOND, sums: OLD.sums, sigs: OLD.sigs, pageHashes: OLD.pageHashes }));
  assert.equal(j.offence, false, j.why); assert.match(j.why, /older signed release is none/);
  // a forged signature: no offence, whatever the bytes
  const evil = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NEW.id });
  const forged = { ...evil, sig: evil.sig.slice(0, -2) + (evil.sig.endsWith('00') ? '01' : '00') };
  const jf = judge(P, servedFileProofOf({ tuple: forged, ...BOND, sums: NEW.sums, sigs: NEW.sigs, pageHashes: NEW.pageHashes }));
  assert.equal(jf.offence, false); assert.match(jf.why, /not the accused node's/);
  // another key signed it (the tuple names NODE): no offence
  const other = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NEW.id, secret: Uint8Array.from(Buffer.alloc(32, 22)) });
  assert.equal(judge(P, servedFileProofOf({ tuple: { ...other, node: hex(NODE) }, ...BOND, sums: NEW.sums, sigs: NEW.sigs, pageHashes: NEW.pageHashes })).offence, false);
  // the release's sums without its signatures (a submitter leaving them out) is never "unsigned": undecided
  const ju = judge(P, servedFileProofOf({ tuple: evil, ...BOND, sums: NEW.sums, sigs: Buffer.alloc(0), pageHashes: NEW.pageHashes }));
  assert.equal(ju.offence, undefined); assert.match(ju.why, /undecided/);
  // nothing travels and the checker does not know the release: undecided
  assert.equal(judge(P, servedFileProofOf({ tuple: evil, ...BOND })).offence, undefined);
  assert.equal(listPathOf('/site/', 'x'), 'index.html');
});

test('#4894 the evidence window: while the bond is held, else 30 days after the signed time; a tuple 31 days old after the bond\'s release is refused', () => {
  assert.equal(SERVED_FILE_WINDOW_MS, 30 * DAY);
  assert.equal(servedFileInWindow({ timeMs: NOW - 31 * DAY, nowMs: NOW, bondHeld: false }).ok, false);
  assert.match(servedFileInWindow({ timeMs: NOW - 31 * DAY, nowMs: NOW, bondHeld: false }).why, /more than 30 days/);
  assert.equal(servedFileInWindow({ timeMs: NOW - 31 * DAY, nowMs: NOW, bondHeld: true }).ok, true, 'held: any age');
  assert.equal(servedFileInWindow({ timeMs: NOW - 29 * DAY, nowMs: NOW, bondHeld: false }).ok, true, 'released, within 30 days');
  assert.equal(servedFileInWindow({ timeMs: NOW + 10 * 60000, nowMs: NOW, bondHeld: true }).ok, false, 'a time ahead of the clock is no tuple');
});

test('#4894 the penalty: slashed from protocol 42 (kanban #4895; recorded before, also at 40 and 41); the key barred', () => {
  for (const v of [39, 40, 41]) { assert.equal(servedFileSlashes(v).slash, false, `${v}`); assert.match(servedFileSlashes(v).why, /recorded and named, not slashed/); }
  assert.equal(servedFileSlashes(42).slash, true); assert.equal(servedFileSlashes(43).slash, true); assert.equal(servedFileSlashes(null).slash, false);
  const barred = servedFileBarred([{ nodePubkey: NODE, slashed: true }, { nodePubkey: 'AB'.repeat(32), slashed: false }]);
  assert.deepEqual([...barred], [hex(NODE)]);
});

// OWNER DECISION 2026-12-14 (spec 14810): the slashed bond pays back affected players' stakes, proven by pocket tickets; no reward; rest to reserves
const claimKeyOf = (i) => Uint8Array.from(Buffer.alloc(32, 40 + i));
const SLASH = { id: 'ab'.repeat(32), node: hex(NODE), offenceMs: NOW - DAY, slashMs: NOW + DAY, confirmedMs: NOW + DAY + 3600e3 };
function ticket(i, o = {}) {
  return { id: `t${i}`, hoster: hex(NODE), round: 'cd'.repeat(32), amountMsat: 1_000_000n * BigInt(i + 1), issuedMs: NOW - 2 * DAY, expiryMs: NOW + 3600e3, claimKey: hex(schnorr.getPublicKey(claimKeyOf(i))), ...o };
}
function claim(i, t = ticket(i), { secret = claimKeyOf(i), atMs = NOW + 2 * DAY } = {}) {
  const payTo = '5120' + hex(Buffer.alloc(32, i));
  return { ticket: t, payTo, atMs, sig: hex(schnorr.sign(slashClaimDigest({ slashId: SLASH.id, payTo }), secret)) };
}

test('#4894 a slashed hoster with three live tickets: the three players are paid their ticket less their lock, the rest to the reserves; the reporter gets nothing', () => {
  const locked = (t) => (t.id === 't1' ? 500_000n : 0n);
  const r = servedFileClaims({ slash: SLASH, claims: [claim(0), claim(1), claim(2)], escrowMsat: 100_000_000n, lockedMsat: locked, verify });
  assert.equal(r.proRata, false);
  assert.deepEqual(r.paid.map((p) => [p.ticket, p.msat]), [['t0', 1_000_000n], ['t1', 1_500_000n], ['t2', 3_000_000n]]);
  assert.equal(r.reservesMsat, 100_000_000n - 5_500_000n);
  assert.equal(r.paid.length, 3, 'only ticket holders are paid - no reporter, no submitter output');
});

test('#4894 claims above the escrow are paid pro rata; another hoster, expired, a foreign key, late or a second claim are refused', () => {
  const pr = servedFileClaims({ slash: SLASH, claims: [claim(0), claim(1), claim(2)], escrowMsat: 3_000_000n, verify });
  assert.equal(pr.proRata, true);
  assert.deepEqual(pr.paid.map((p) => p.msat), [500_000n, 1_000_000n, 1_500_000n]);
  assert.equal(pr.reservesMsat, 0n);
  const bad = servedFileClaims({ slash: SLASH, escrowMsat: 10_000_000n, verify, claims: [
    claim(3, ticket(3, { hoster: 'ef'.repeat(32) })),
    claim(4, ticket(4, { issuedMs: NOW - 60 * DAY, expiryMs: NOW - 40 * DAY })),
    claim(5, ticket(5), { secret: claimKeyOf(9) }),
    claim(6, ticket(6), { atMs: SLASH.confirmedMs + SLASH_CLAIM_WINDOW_MS + 1 }),
    claim(7), claim(7),
  ] });
  assert.deepEqual(bad.paid.map((p) => p.ticket), ['t7']);
  assert.deepEqual(bad.refused.map((x) => x.why.split(' ').slice(0, 3).join(' ')), ['that ticket\'s hoster', 'that ticket was', 'the claim is', 'the claims window', 'one claim per']);
});

test('#4895 a claim is signed by the ticket\'s claim key only: a ticket without one, or a claim signed by the ticket\'s player key, is refused', () => {
  const playerSk = Uint8Array.from(Buffer.alloc(32, 77));
  const t = ticket(8, { player: hex(schnorr.getPublicKey(playerSk)) });
  const noKey = { ...t }; delete noKey.claimKey;
  const r = servedFileClaims({ slash: SLASH, escrowMsat: 10_000_000n, verify, claims: [claim(8, noKey, { secret: playerSk })] });
  assert.equal(r.paid.length, 0); assert.match(r.refused[0].why, /names no claim key/);
  const byPlayer = servedFileClaims({ slash: SLASH, escrowMsat: 10_000_000n, verify, claims: [claim(8, t, { secret: playerSk })] });
  assert.equal(byPlayer.paid.length, 0, 'the player key (the node page could have held a session key) does not claim');
  assert.equal(servedFileClaims({ slash: SLASH, escrowMsat: 10_000_000n, verify, claims: [claim(8, t)] }).paid.length, 1);
});
