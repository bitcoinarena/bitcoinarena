// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEAT'S DOORS FOR RELEASE PUBLISHERS (kanban #3929, spec §27A.10): GET /release/running says what the node runs in its own word;
// GET /owner/publishers shows the list (a node from before it: Bitcoin Arena followed, the question open); POST /owner/publishers changes it,
// signed by the owner only, at once; the newest release offered on /owner/version is the followed publisher's, none when it follows nobody.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';

test('#3929 /release/running, /owner/publishers read and changed by the owner, /owner/version follows the list', async () => {
  const { ownerSecretFromSeed, signOwnerRequest } = await import('../src/owner.js');
  const pubs = await import('../../arena-installer/src/release-publishers.js');
  const home = mkdtempSync(join(tmpdir(), 'publishers-seat-'));
  writeFileSync(join(home, 'state.json'), JSON.stringify({ network: 'testnet4' }));
  const was = process.env.ARENA_HOME;
  process.env.ARENA_HOME = home;
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const ownerRec = { pubkey: Buffer.from(schnorr.getPublicKey(secret)).toString('hex'), claimedAtMs: 1 };
  const s = await joinedWithLock({ owner: { store: { read: () => ownerRec, write: (o) => Object.assign(ownerRec, o), writeCode: () => {} } } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const run = await (await fetch(`${base}/release/running`)).json();
    assert.ok('version' in run && 'publisher' in run && 'sums' in run && 'bundle' in run, 'version, publisher, sums hash, bundle');
    assert.equal(run.publisher, null, 'a tree no checked update installed names no publisher');
    // a node from before the list: Bitcoin Arena followed, asked once
    const v0 = await (await fetch(`${base}/owner/publishers`)).json();
    assert.equal(v0.ok, true); assert.equal(v0.ask, true); assert.equal(v0.follow, pubs.BITCOIN_ARENA_ID); assert.equal(v0.installsByItself, true);
    assert.equal(v0.publishers[0].short, pubs.BITCOIN_ARENA_ID.slice(0, 16));
    const node = (await (await fetch(`${base}/owner`)).json()).node;
    const req = (args, k = secret) => signOwnerRequest({ node, action: 'publishers', args, secret: k, sign: (m, x) => schnorr.sign(m, x), pubkeyOf: (x) => schnorr.getPublicKey(x) });
    const post = async (body) => { const r = await fetch(`${base}/owner/publishers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
    assert.equal((await post(req({ op: { answer: false } }, ownerSecretFromSeed(new Uint8Array(32).fill(9))))).status, 403, 'only the owner');
    assert.equal(existsSync(join(home, 'release-publishers.json')), false, 'nothing written for another key');
    const no = await post(req({ op: { answer: false } }));
    assert.equal(no.status, 200); assert.equal(no.body.ask, false); assert.equal(no.body.installsByItself, false); assert.equal(no.body.sentence, pubs.NO_PUBLISHER_SENTENCE);
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'release-publishers.json'), 'utf8')).publishers, []);
    const ver = await (await fetch(`${base}/owner/version`)).json();
    assert.equal(ver.latest.latest, null); assert.match(ver.latest.why, /follows no release publisher/);
    // the id of a string is shown before it is added; then added and followed
    const other = { name: 'Other', genesis: { threshold: 2, keys: ['11'.repeat(32), '22'.repeat(32)] }, sources: ['https://other.example/latest.json'] };
    const str = pubs.publisherString(other);
    const parsed = await (await fetch(`${base}/owner/publishers?parse=${encodeURIComponent(str)}`)).json();
    assert.equal(parsed.id, pubs.publisherId(other.genesis));
    assert.equal((await post(req({ op: { add: str } }))).body.publishers.length, 1);
    const fol = await post(req({ op: { follow: parsed.id } }));
    assert.equal(fol.body.follow, parsed.id); assert.equal(fol.body.installsByItself, false, 'auto_update still off');
    assert.equal((await post(req({ op: { auto_update: true } }))).body.installsByItself, true);
    assert.equal((await post(req({ op: { follow: 'ab'.repeat(32) } }))).status, 400, 'not in the list');
    const rem = await post(req({ op: { remove: parsed.id } }));
    assert.equal(rem.body.follow, null); assert.equal(rem.body.publishers.length, 0);
  } finally {
    process.env.ARENA_HOME = was ?? '';
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_HOME');
    await s.d.close(); rmSync(home, { recursive: true, force: true });
  }
});
