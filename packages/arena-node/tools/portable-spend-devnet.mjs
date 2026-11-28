#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE WALLET AT TWO ORIGINS, SPENT AT ONCE, ON A REAL FEDERATION (kanban #3995, #3930 step 3, spec §24C.1 "two devices at once spend a note
// once"). The page's own wasm lock client (WASM_PKG) and the page's own wallet code (arena-client page-lock.js openPlayerWallet, with its
// freshWallet guard), two storages standing for two origins - the login page at its main place and an IPFS copy - under ONE seed:
//   origin A joins and receives ECASH_FILE (the federation's own notes, a fedimint-cli client's);
//   origin B is a new origin of the same seed: marked as a brought seed, it RECOVERS the wallet from the federation (what a sign-in does);
//   both lock SPEND_MSAT at the same moment from the same notes. The federation spends each note once; the losing origin is refused,
//   recovers from the federation and spends from what is left. Printed: each answer, the balances, the federation's sum.
//   INVITE_FILE=… WASM_PKG=… ECASH_FILE=… [SPEND_MSAT=300000] node tools/portable-spend-devnet.mjs
import { readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPlayerWallet, markSeedRecover } from '../../arena-client/src/page-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';

const env = process.env;
for (const k of ['INVITE_FILE', 'WASM_PKG', 'ECASH_FILE']) if (!env[k]) { console.error(`${k} is needed`); process.exit(2); }
const SPEND = String(env.SPEND_MSAT || 300000);
const say = (o) => console.log(JSON.stringify({ at: new Date().toISOString(), ...o }));
const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: no answer within ${ms} ms`)), ms))]);
const invite = readFileSync(env.INVITE_FILE, 'utf8').replace(/["\s]/g, '');
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
const esm = join(tmpdir(), `arena-lock-client-3995-${process.pid}.mjs`);
copyFileSync(`${env.WASM_PKG}/blwp_lock_client.js`, esm);
const wasm = await import(esm);
await wasm.default({ module_or_path: readFileSync(`${env.WASM_PKG}/blwp_lock_client_bg.wasm`) });
const LockClient = wasm.LockClient;
const federationId = fromHex(LockClient.federationIdOf(invite));
const storage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
  key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const seed = globalThis.crypto.getRandomValues(new Uint8Array(32));
const A = storage(), B = storage();
const steps = { A: [], B: [], C: [] };
const open = (S, who) => openPlayerWallet({ federationId, invite, seed, LockClient, storage: S, onStep: (s) => { steps[who].push(s); say({ origin: who, step: s }); }, joinWaitMs: 600000 });

const wa = await open(A, 'A');
const got = JSON.parse(await within(wa.receiveEcash(readFileSync(env.ECASH_FILE, 'utf8').trim()), 180000, 'the notes'));
// the notes reissued and nothing still being issued: what each origin holds is settled before the race
const settled = async (w, who) => {
  for (let i = 0; i < 240; i++) {
    const bal = BigInt(await w.balanceMsat()), issuing = JSON.parse(await w.issuingDetail());
    if (bal > 0n && !issuing.length) return bal;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`origin ${who}: the notes did not settle in 120 s`);
};
say({ origin: 'A', funded: got, balanceMsat: String(await settled(wa, 'A')) });
markSeedRecover(B, toHex(seed));   // origin B: the seed brought by a sign-in - its first open recovers from the federation
const t0 = Date.now();
const wb = await open(B, 'B');
say({ origin: 'B', recoveredMs: Date.now() - t0, balanceMsat: String(await settled(wb, 'B')) });

// THE SPEND: a stake lock (a federation transaction whose inputs the guardians check - the spend a round makes), to fresh keys; its refund key
// is printed, so the lock can be refunded after its expiry. (An e-cash send can hand out notes without a transaction - mintv2's exact-change
// path - and a double spend of those shows at the receiver's reissue instead: ecash-transfer.js's Rejected.)
const key = () => { const sk = secp256k1.utils.randomSecretKey(); return { sk: toHex(sk), pk: toHex(secp256k1.getPublicKey(sk, true)) }; };
const send = async (w, who) => {
  const t = Date.now(), point = key(), claim = key(), refund = key();
  try {
    const r = await w.lock(point.pk, SPEND, claim.pk, refund.pk, 20);
    writeFileSync(`${env.ECASH_FILE}.lock-${who.toLowerCase()}`, JSON.stringify({ r, refundSk: refund.sk }));
    return { who, ok: true, ms: Date.now() - t };
  } catch (e) { return { who, ok: false, ms: Date.now() - t, why: String((e && e.message) || e) }; }
};
const [ra, rb] = await Promise.all([send(wa, 'A'), send(wb, 'B')]);
say({ step: 'spent at once', A: ra, B: rb });
const balA = await wa.balanceMsat(), balB = await wb.balanceMsat();
say({ step: 'after', balanceA: balA, balanceB: balB, fundedMsat: got.msat, spentOk: [ra, rb].filter((r) => r.ok).length, recoveredB: steps.B.filter((s) => /another page or device/.test(s)).length });
// a third origin opened now, by the seed alone: what a recovery from the federation finds after the race
const C = storage(); markSeedRecover(C, toHex(seed));
const wc = await open(C, 'C');
say({ step: 'a third origin recovered after the race', balanceC: await wc.balanceMsat(), storeRowsB: [...Array(B.length).keys()].map((i) => B.key(i)).filter((k) => k.startsWith('arena.walletdb.')).length });
process.exit(0);
