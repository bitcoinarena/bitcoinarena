// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SERVED_FOREIGN_FILE ON A SEAT (kanban #4894, spec ruling 14786): POST /served-file-proof judges a kept tuple itself (the release from the files
// that travel with it under this seat's own publisher list), keeps the proof, slashes from version 40 (recorded before), lists the convicted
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
import { servedFileHeader, servedFileStands, servedFileProofOf, SERVED_FOREIGN_FILE } from '../../arena-protocol/src/served-file.js';
import { buildSlashPayoutTable, decodeSlashPayoutTable, encodeSlashPayoutTable } from '../../arena-protocol/src/slash.js';
import { createProofJudge } from '../src/proof-judge.js';
import { servedFileSubmitter } from '../src/slash-release-run.js';
import { servedFileWait, SERVED_FILE_WAIT_MS } from '../src/bond-withdraw.js';
import { joinedWithLock } from './lock-fixture.js';

const sha = (b) => createHash('sha256').update(b).digest();
const shaHex = (b) => sha(b).toString('hex');
const hex = (b) => Buffer.from(b).toString('hex');
const verify = (s, m, k) => schnorr.verify(s, m, k);
const BAD_SECRET = Uint8Array.from(Buffer.alloc(32, 31));
const BAD = hex(schnorr.getPublicKey(BAD_SECRET));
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

test('#4894 the seat judges a kept tuple: SERVED_FOREIGN_FILE slashed at version 40 and the key listed as barred; recorded only before 40; no offence, forged, too old, undecided refused', async () => {
  const P = publisher();
  const OLD = release(P, { 'a.js': 'x=1', 'index.html': '<p>i</p>' });
  const NEW = release(P, { 'a.js': 'x=2', 'index.html': '<p>i</p>' });
  const dir = mkdtempSync(join(tmpdir(), 'sff-4894-'));
  writeFileSync(join(dir, 'trust.json'), JSON.stringify(P.trust));
  const was = process.env.ARENA_PAGE_CHECK_PUBLISHERS;
  process.env.ARENA_PAGE_CHECK_PUBLISHERS = join(dir, 'trust.json');
  let version = 40, held = true;
  const BOND = { pubkey: Buffer.from(BAD, 'hex'), txid: Buffer.alloc(32, 0xb1), vout: 2, bondSats: 100_000_000n };
  const s = await joinedWithLock({ servedFileGiven: { censusEntryOf: (n) => (held && n === BAD ? BOND : null), versionNow: () => version } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (b) => { const r = await fetch(`${base}/served-file-proof`, { method: 'POST', body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
    const files = (R) => ({ sums: R.sums.toString(), sigs: R.sigs, pageHashes: R.pageHashes.toString() });
    // a file whose hash is not in its claimed release, version 40 in force, bond held: slashed
    const evil = tupleOf({ path: '/site/a.js', body: Buffer.from('steal()'), releaseId: NEW.id });
    const a = await post({ tuple: evil, ...files(NEW), payTo: '5120' + 'cc'.repeat(32) });
    assert.equal(a.status, 201, a.body.why); assert.equal(a.body.offence, SERVED_FOREIGN_FILE); assert.equal(a.body.slashed, true);
    assert.equal((await post({ tuple: evil, ...files(NEW), payTo: '5120' + 'cc'.repeat(32) })).status, 200, 'the same proof again: kept once');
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
    assert.equal(hex(r.bond.txid), hex(BOND.txid)); assert.equal(r.bond.vout, 2); assert.equal(hex(r.payTo), '5120' + 'cc'.repeat(32));
    assert.equal((await judge(held1[0].bytes)).verdict, true);
    // version 39: recorded and named, not slashed
    version = 39;
    const evil2 = tupleOf({ path: '/site/inject.js', body: Buffer.from('steal()'), releaseId: NEW.id });
    const b = await post({ tuple: evil2, ...files(NEW) });
    assert.equal(b.status, 201, b.body.why); assert.equal(b.body.slashed, false); assert.equal(b.body.recorded, true); assert.match(b.body.why, /recorded and named, not slashed/);
    assert.equal(s.d.round.servedFileProofs({ slashableOnly: true }).length, 1, 'a recorded proof is not filed for a slash');
    version = 40;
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
    // not a tuple
    assert.equal((await post({ tuple: { node: 'x' } })).status, 400);
  } finally {
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_PAGE_CHECK_PUBLISHERS'); else process.env.ARENA_PAGE_CHECK_PUBLISHERS = was;
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});

test('#4894 the slashed bond is split half/half: half the hold to the submitter\'s script, the rest (less the fee) to the reserves\' escrow', () => {
  const pay = Buffer.from('5120' + 'cc'.repeat(32), 'hex'), escrow = Buffer.from('5120' + 'ee'.repeat(32), 'hex'), filerScript = Buffer.from('5120' + 'ff'.repeat(32), 'hex');
  const hold = 100_000_001n;
  const submitter = servedFileSubmitter(pay, hold);
  assert.deepEqual(submitter, { script: pay, sats: 50_000_000n });
  const filer = { script: filerScript, sats: 700n };
  const t = buildSlashPayoutTable({ networkId: new Uint8Array(32), roundId: new Uint8Array(32), proofId: new Uint8Array(32).fill(7), bond: { txid: new Uint8Array(32).fill(1), vout: 0, value: hold },
    filer, submitter, feeSats: 300n, escrowScript: escrow });
  assert.equal(t.ok, true, t.why);
  assert.deepEqual(t.table.outputs.map((o) => [o.pays, o.value]), [['filer', 700n], ['filer', 50_000_000n], ['escrow', hold - 700n - 50_000_000n - 300n]]);
  assert.equal(hex(t.table.outputs[1].script), hex(pay));
  assert.deepEqual(decodeSlashPayoutTable(encodeSlashPayoutTable(t.table)).outputs.map((o) => o.value), t.table.outputs.map((o) => o.value), 'the table reads back');
  // no payout script, or a half under dust: nothing to the submitter, the whole to the reserves
  assert.equal(servedFileSubmitter(new Uint8Array(0), hold), null);
  assert.equal(servedFileSubmitter(pay, 500n), null);
  // without a submitter the table is byte for byte what it was
  const plain = buildSlashPayoutTable({ networkId: new Uint8Array(32), roundId: new Uint8Array(32), proofId: new Uint8Array(32).fill(7), bond: { txid: new Uint8Array(32).fill(1), vout: 0, value: hold }, filer, feeSats: 300n, escrowScript: escrow });
  assert.deepEqual(plain.table.outputs.map((o) => [o.pays, o.value]), [['filer', 700n], ['escrow', hold - 1000n]]);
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
