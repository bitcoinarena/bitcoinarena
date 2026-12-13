// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4748 (audit wf20 d1-collusion-client 2): TWO census seats NOT in the wallet's set, who know the PIN, answer every probe with
// records of their own under the probed ids - a version 2 record (share masked by POPRF(pin) under their own OPRF keys, auth key from a
// K of theirs), its blob naming a seed THEY chose, owner-signed by that seed's owner key. signInPortableWallet took the first rev whose
// holders open a threshold (newest first; within a rev, server order) and handed the player the attackers' seed as his wallet: nothing
// compared that wallet with the records the honest holders keep.
// SAFE: a sign-in never hands the player a seed other than the one his wallet was created with - holders outside the opened wallet's set
// are read too, and when a threshold of them opens another wallet the sign-in fails closed. A lone outsider without the PIN changes nothing.
// (Step 1 of the card, the PIN oracle, is #4588: a server that answers no version 2 record gets no open signature - checked here too.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import * as W from '../../arena-client/src/sync-wallet.js';
import { createSyncService } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';
const NAME = 'alice';
const SEED = fill(32, 0x5a);
const ATTACKER_SEED = fill(32, 0xee);
let counter = 13;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

function network(n) {
  const now = { t: 1_800_000_000_000 };
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now.t, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    nodes.push({ svc, oprf, node, host: `s${i}.sync.example.org`, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  // the colluders: hosts, the PIN they know (or not), the rev they claim, open requests they were sent
  const evil = { hosts: [], pin: null, rev: 99n, records: new Map(), K: fill(32, 0x77), shares: null, opens: [] };
  const forged = (x, id) => {
    const k = `${x.host}|${toHex(id)}`;
    if (evil.records.has(k)) return evil.records.get(k);
    if (!evil.shares) evil.shares = S.shamirSplit(evil.K, 2, 2, rng);
    const idx = evil.hosts.indexOf(x.host);
    // without the PIN a colluder masks with a guess: its share then opens nothing
    const out = S.evaluateDirect(x.oprf.secretKey, id, evil.pin || '000000');
    const owner = S.ownerKeyOf(ATTACKER_SEED);
    const set = evil.hosts.map((h) => toHex(byHost.get(h).node.pubkey));
    const blob = S.sealBlob(evil.K, { seed: toHex(ATTACKER_SEED), set, created: now.t }, evil.rev);
    const p = blob.then((b) => S.encodeSyncRecord({ version: S.SYNC_RECORD_VERSION, id, rev: evil.rev, threshold: 2, count: 2, index: evil.shares[idx].x,
      authPub: S.recordAuthKeyOf(evil.K, id).pub, ownerPub: owner.pub, encShare: S.maskShare(out, id, evil.shares[idx].y), blob: b },
    { signer: S.SIGNER_OWNER, secret: owner.secret }));
    evil.records.set(k, p);
    return p;
  };
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    if (!x) throw new Error('fetch failed');
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (evil.hosts.includes(u.hostname)) {
      if (method === 'GET' && u.pathname === '/sync/record') r = { status: 200, body: { exists: true, rev: String(evil.rev), threshold: 2, count: 2, locked: false } };
      else if (method === 'POST' && u.pathname === '/sync/eval') {
        const out = S.evaluatePin(x.oprf.secretKey, fromHex(body.id), fromHex(body.blinded));
        r = { status: 200, body: { evaluated: toHex(out.evaluated), proof: toHex(out.proof), nonce: toHex(fill(16, 0x33)), tries_left: 9,
          record: toHex(await forged(x, fromHex(body.id))) } };
      } else if (method === 'POST' && u.pathname === '/sync/open') {
        evil.opens.push({ host: x.host, ...body });
        r = { status: 200, body: { record: toHex(await forged(x, fromHex(body.id))) } };
      } else r = { status: 404, body: { why: 'no door' } };
    } else if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') r = x.svc.put(body, '203.0.113.9');
    else r = { status: 404, body: { why: 'no door' } };
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: `op${x.i}`, bondSats: '100000',
    endpoint: `wss://${x.host}`, oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  const servers = rows.map((r) => W.serverOfRow(r));
  return { nodes, byHost, servers, fetcher, evil };
}

async function attempt(net, servers = net.servers) {
  try { return { got: await W.signInPortableWallet({ name: NAME, pin: PIN, servers, fetcher: net.fetcher }) }; } catch (e) { return { why: e.message }; }
}
const said = (r) => (r.got ? `seed ${toHex(r.got.seed).slice(0, 16)}... rev ${r.got.rev}` : `refused: ${r.why}`);

async function made() {
  const net = network(7);
  const c = await W.createPortableWallet({ name: NAME, pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const outside = net.nodes.filter((x) => !c.set.includes(toHex(x.node.pubkey))).slice(0, 2);
  return { net, c, outside };
}

test('audit-4748 a: two colluders outside the set who know the PIN do not hand the player their seed at a newer rev', async () => {
  const { net, outside } = await made();
  net.evil.hosts = outside.map((x) => x.host);
  net.evil.pin = PIN;
  const r = await attempt(net);
  console.log(`  MEASURED audit-4748 a: rev 99 by two outsiders with the PIN: ${said(r)}`);
  assert.ok(!r.got || toHex(r.got.seed) === toHex(SEED), `the sign-in handed the player the ATTACKERS' seed (${said(r)})`);
});

test('audit-4748 b: the same at the wallet\'s own rev 2, the colluders asked first', async () => {
  const { net, outside } = await made();
  net.evil.hosts = outside.map((x) => x.host);
  net.evil.pin = PIN;
  net.evil.rev = 2n;
  const first = net.servers.filter((s) => net.evil.hosts.includes(s.host));
  const r = await attempt(net, [...first, ...net.servers.filter((s) => !first.includes(s))]);
  console.log(`  MEASURED audit-4748 b: rev 2 by two outsiders with the PIN, asked first: ${said(r)}`);
  assert.ok(!r.got || toHex(r.got.seed) === toHex(SEED), `the sign-in handed the player the ATTACKERS' seed (${said(r)})`);
});

test('audit-4748 c: colluders without the PIN do not take the wallet and get no open signature (#4588)', async () => {
  const { net, outside } = await made();
  net.evil.hosts = outside.map((x) => x.host);
  const r = await attempt(net);
  console.log(`  MEASURED audit-4748 c: rev 99 by two outsiders without the PIN: ${said(r)}; opens sent to them: ${net.evil.opens.length}`);
  // (their unopenable rev 99 may still use up the sign-in's evaluations: a refusal, never another wallet)
  assert.ok(!r.got || toHex(r.got.seed) === toHex(SEED), `the sign-in handed the player another seed (${said(r)})`);
  assert.equal(net.evil.opens.length, 0, 'a colluder was sent an open signature');
});

test('audit-4748 d: an untouched wallet still signs in, and a lone outsider holding the PIN does not block it', async () => {
  const { net, outside } = await made();
  const r0 = await attempt(net);
  assert.ok(r0.got && toHex(r0.got.seed) === toHex(SEED), `plain sign-in failed (${said(r0)})`);
  net.evil.hosts = [outside[0].host];
  net.evil.pin = PIN;
  const r = await attempt(net);
  console.log(`  MEASURED audit-4748 d: plain ${said(r0)}; one outsider with the PIN: ${said(r)}`);
  assert.ok(r.got && toHex(r.got.seed) === toHex(SEED), `one outsider blocked the sign-in (${said(r)})`);
});
