#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PORTABLE WALLET ON A DEVNET (kanban #3995, #3930 step 3, spec §24C.1): the client wallet (arena-client sync-wallet.js) against the
// seats' real sync doors. Reads the sync servers from GET /sync-servers at the first seats, creates a wallet under a fresh name + PIN
// (2 of 3, drawn by bond over different operators and hosts), signs in from the servers another seat lists, spends a wrong PIN, and -
// with DOWN=<node root> (a node stopped before this step) - signs in with one server gone and re-shares to a full set.
//   SEATS=http://127.0.0.1:13100,http://127.0.0.1:13110 [EACH_NODE_OPERATOR=1] [STEP=create|signin|reshare] [NAME=..] [PIN=..] [STATE=file] node tools/portable-wallet-devnet.mjs
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import * as W from '../../arena-client/src/sync-wallet.js';

const env = process.env;
const seats = String(env.SEATS || '').split(',').filter(Boolean);
const STATE = env.STATE || 'portable-wallet-devnet.json';
const say = (o) => console.log(JSON.stringify({ at: new Date().toISOString(), ...o }, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)));
const kept = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
const name = env.NAME || kept.name || `dev.${Date.now() % 1000000}`;
const pin = env.PIN || kept.pin || '482913';
const step = env.STEP || 'create';
const t0 = Date.now();
// the devnet's bonds all name one operator (round-2of2.mjs: operator_id "2of2"), and the draw takes one server per operator: EACH_NODE_OPERATOR=1
// counts each node as its own operator here (a real census names its operators; tests/sync-wallet-3995 hold the rule)
const servers = (await W.syncServersFrom({ seats, localOk: true })).map((s) => (env.EACH_NODE_OPERATOR === '1' ? { ...s, operatorId: `devnet-${s.node.slice(0, 8)}` } : s));
say({ step: 'servers', from: seats, count: servers.length, servers: servers.map((s) => ({ node: s.node.slice(0, 12), op: s.operatorId.slice(0, 12), bond: s.bondSats, root: s.root })) });
if (step === 'create') {
  const seed = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const c = await W.createPortableWallet({ name, pin, seed, servers, onStep: (s) => say({ create: s }) });
  writeFileSync(STATE, JSON.stringify({ name, pin, seed: Buffer.from(seed).toString('hex'), set: c.set }));
  say({ step: 'created', ms: Date.now() - t0, name, rev: c.rev, set: c.set.map((n) => n.slice(0, 12)) });
} else if (step === 'signin' || step === 'reshare') {
  try { await W.signInPortableWallet({ name, pin: pin + '0', servers }); say({ step: 'wrong PIN', result: 'OPENED - BAD' }); }
  catch (e) { say({ step: 'wrong PIN', refused: e.message }); }
  const t1 = Date.now();
  const got = await W.signInPortableWallet({ name, pin, servers, onStep: (s) => say({ signin: s }) });
  say({ step: 'signed in', ms: Date.now() - t1, rev: got.rev, seedMatches: Buffer.from(got.seed).toString('hex') === kept.seed, set: got.set.map((n) => n.slice(0, 12)),
    opened: [...got.opened.keys()].map((n) => n.slice(0, 12)), missing: got.missing.map((n) => n.slice(0, 12)), needsReshare: got.needsReshare });
  if (step === 'reshare' && got.needsReshare) {
    const r = await W.resharePortableWallet({ name, pin, signedIn: got, servers, onStep: (s) => say({ reshare: s }) });
    say({ step: 're-shared', rev: r.rev, set: r.set.map((n) => n.slice(0, 12)), failed: r.failed });
    const again = await W.signInPortableWallet({ name, pin, servers });
    say({ step: 'signed in after the re-share', rev: again.rev, seedMatches: Buffer.from(again.seed).toString('hex') === kept.seed, needsReshare: again.needsReshare,
      set: again.set.map((n) => n.slice(0, 12)) });
    writeFileSync(STATE, JSON.stringify({ ...kept, set: again.set }));
  }
}
