// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20-d1-collusion-client-1 (kanban #1489, run #4535; angle: TWO colluding seats, far below 5 of 7).
//
// The portable wallet's sign-in (arena-client sync-wallet.js signInPortableWallet) asks EVERY census sync server for the name's lookup id,
// takes the newest rev any server CLAIMS first, and "stops after two refusals with nothing opened". Two census seats that hold no share of
// the wallet (never drawn into its set) claim a record under every id at a rev above the real one, evaluate the PIN honestly under their
// announced OPRF keys (the proof passes) and answer the open 400. Two refusals, nothing opened: the sign-in throws "wrong sign-in name or
// PIN" before a single honest holder of the real rev is asked - for every portable wallet of the network, with the right PIN.
//
// SAFE BEHAVIOUR: servers that only claim a newer rev and refuse to open it do not stop the sign-in from opening the wallet its honest
// holders keep (and are not reported to the player as a wrong PIN).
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
let counter = 11;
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
  const evil = new Set();
  const asked = [];
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    if (!x) throw new Error('fetch failed');
    const body = init.body ? JSON.parse(init.body) : null;
    asked.push(`${method} ${u.hostname}${u.pathname}`);
    let r;
    if (evil.has(u.hostname)) {
      // A COLLUDING SEAT: holds nothing of this wallet, claims a newer rev under every id, evaluates honestly, refuses the open
      if (method === 'GET' && u.pathname === '/sync/record') r = { status: 200, body: { exists: true, rev: '99', threshold: 2, count: 3, locked: false } };
      else if (method === 'POST' && u.pathname === '/sync/eval') {
        const out = S.evaluatePin(x.oprf.secretKey, fromHex(body.id), fromHex(body.blinded));
        r = { status: 200, body: { evaluated: toHex(out.evaluated), proof: toHex(out.proof), nonce: toHex(fill(16, 0x22)), tries_left: 9 } };
      } else if (method === 'POST' && u.pathname === '/sync/open') r = { status: 400, body: { why: 'the signature does not open this record' } };
      else r = { status: 404, body: { why: 'no door' } };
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
  return { nodes, servers, fetcher, evil, asked };
}

test('audit-4768: two seats outside the set that claim a newer rev do not lock the player out with "wrong PIN"', async () => {
  const net = network(7);
  const c = await W.createPortableWallet({ name: NAME, pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  // the control: with every seat honest the sign-in opens
  const ok = await W.signInPortableWallet({ name: NAME, pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(ok.seed, SEED, 'control: the honest network opens the wallet');
  // two seats of seven, neither holding a share of this wallet, collude
  const outside = net.nodes.filter((x) => !c.set.includes(toHex(x.node.pubkey))).slice(0, 2);
  for (const x of outside) net.evil.add(x.host);
  net.asked.length = 0;
  let got = null, err = null;
  try { got = await W.signInPortableWallet({ name: NAME, pin: PIN, servers: net.servers, fetcher: net.fetcher }); } catch (e) { err = e; }
  const honestOpens = net.asked.filter((a) => a.endsWith('/sync/open') && !outside.some((x) => a.includes(x.host))).length;
  console.log(`  MEASURED wf20-d1-collusion-client-1: set ${c.set.map((k) => k.slice(0, 8)).join(',')} (rev ${c.rev}); two colluders outside it claim rev 99;`
    + ` sign-in with the RIGHT PIN: ${err ? 'THREW "' + err.message + '"' : 'opened'}; opens asked of honest holders: ${honestOpens}`);
  assert.equal(err, null, `two colluding seats holding nothing made the sign-in say "${err && err.message}" with the right PIN`);
  assert.deepEqual(got.seed, SEED);
});
