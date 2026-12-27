#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LIQUIDITY PROVIDER SERVICE (liquidity-provider.js, spec §23A.10): every minute its claim, the others' claims and
// the nodes' gateway claims, the assignment, and its channels. Its claim is served at --listen (GET /liquidity-claim) and written to
// --claim-file (a seat serves that file as GET /liquidity-claim, ARENA_LIQUIDITY_CLAIM_FILE).
//
//     liquidity-provider --rest https://127.0.0.1:8182 --lnddir <lnd dir> --key <node key hex file> --state <file> [--listen 8477]
//                        [--claim-file <file>] [--peers https://a,https://b] [--seeds https://testnet.bitcoinarena.io/daily.json]
//
// HOW A NEW NODE IS FOUND (2026-10-18: "How do new nodes communicate with the lnd liquidity providers?"): it does not call a
// provider. It is bonded (so in the census, with its endpoint in its advertisement) and its seat serves its signed gateway claim (its
// LND key and address). A provider reads the census from any node that answers (GET /roles: every census node and its endpoint) and
// asks each endpoint for its gateway claim and its liquidity claim. FULLY DYNAMIC (2026-10-18: "The node discovery must be fully
// dynamic never in just a daily.json. For a seed node daily.json is ok"): daily.json only seeds the first nodes to ask; every node the
// census names is kept (in the state file) and asked next time, so the provider finds the network without it.
import http from 'node:http';
import { readFileSync, writeFileSync, existsSync, renameSync, chmodSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lndChannels, lndFunds, lndConnect, lndOpenTo, lndCoins, lndSignWithAddr, testLnd } from '../src/lnd.js';
import { createLiquidityProvider } from '../src/liquidity-provider.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
const a = process.argv.slice(2); const opt = (k, d = null) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
// its log level: ARENA_LOG_LEVEL, read at its start (kanban #693; log-level.js) - it names no node home, so not arena.conf's
const { serviceLog } = await import('../../arena-node/src/log-level.js');
serviceLog({});
const lnddir = opt('--lnddir'), net = opt('--network', 'testnet4');
setTagNetwork(net);   // whose BLWP/v1 -> ARENA/v1 point its claims and coin proofs follow (tag-switch.js, kanban #525)
const cfg = { restUrl: opt('--rest'), tlsCert: join(lnddir, 'tls.cert'), macaroon: join(lnddir, `data/chain/bitcoin/${net}/admin.macaroon`) };
const secret = Uint8Array.from(Buffer.from(readFileSync(opt('--key'), 'utf8').trim(), 'hex'));
const node = Buffer.from(schnorr.getPublicKey(secret)).toString('hex');
const stateFile = opt('--state'); const claimFile = opt('--claim-file');
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
const peers = String(opt('--peers', '')).split(',').filter(Boolean);
const seedsUrl = opt('--seeds', 'https://testnet.bitcoinarena.io/daily.json');
const toHttp = (u) => String(u || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '');
let seats = [], seatsAt = 0, current = null;
// one node's census: every census node with its endpoint (GET /roles: { endpoint, node }), or null when it does not answer. The node key
// goes with the endpoint (kanban #4615): a gateway claim counts only when signed by the census node behind the endpoint serving it
const rolesOf = async (n) => { try { const r = await fetch(`${toHttp(n)}/roles`, { signal: AbortSignal.timeout(10000) }); if (r.status !== 200) return null;
  const d = await r.json(); const seen = new Set(), e = [];
  for (const x of (Array.isArray(d.nodes) ? d.nodes : []).slice(0, 5000)) {
    const endpoint = toHttp(x && x.endpoint), node = String((x && x.node) || '').toLowerCase();
    if (!/^https?:\/\//.test(endpoint) || !/^[0-9a-f]{64}$/.test(node) || seen.has(`${node} ${endpoint}`)) continue;
    seen.add(`${node} ${endpoint}`); e.push({ endpoint, node });
  }
  return e.length ? e : null; } catch { return null; } };
// TWO ANSWERS AGREE (kanban #4615): one node's /roles alone set the whole list, so the first node asked could name made-up nodes behind
// its own endpoints. With a second answer, only the (node, endpoint) pairs both name are kept; a lone answer stands only when no other node answers
const agreed = (x, y) => { if (!y) return x; const k = new Set(y.map((v) => `${v.node} ${v.endpoint}`)); const both = x.filter((v) => k.has(`${v.node} ${v.endpoint}`)); return both.length ? both : null; };
const endpoints = async () => {
  if (Date.now() - seatsAt > 600000) {          // a new node is found within 10 minutes of its bond
    // the nodes to ask: every node learned before, then the seed list (daily.json) only if none of those answers
    const askOrder = [...(state.known || [])].map((x) => (x && typeof x === 'object' ? x.endpoint : x)).filter(Boolean).slice(0, 50);
    const answers = [];
    for (const n of askOrder) { const c = await rolesOf(n); if (c) answers.push(c); if (answers.length >= 2) break; }
    if (answers.length < 2) {
      let seeds = [];
      try { const d = await (await fetch(seedsUrl, { signal: AbortSignal.timeout(15000) })).json(); seeds = [...new Set(JSON.stringify(d).match(/https:\/\/[a-z0-9.-]+\/[a-z0-9-]+(?=")/g) || [])]; } catch { seeds = []; }
      for (const n of seeds.filter((u) => !askOrder.includes(u)).slice(0, 50)) { const c = await rolesOf(n); if (c) answers.push(c); if (answers.length >= 2) break; }
    }
    const census = answers.length ? agreed(answers[0], answers[1]) : null;
    if (census) { seats = census; state.known = census.map((x) => x.endpoint); seatsAt = Date.now(); }
  }
  return [...peers, ...seats];
};
const log = (l) => console.log(`${new Date().toISOString()} ${l}`);
const p = createLiquidityProvider({ node, sign: (h) => schnorr.sign(h, secret), verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } },
  lnd: { channels: () => lndChannels(cfg), funds: () => lndFunds(cfg), info: () => testLnd(cfg), connect: (o) => lndConnect(cfg, o), openTo: (o) => lndOpenTo(cfg, o),
    coins: () => lndCoins(cfg), signWithAddr: (o) => lndSignWithAddr(cfg, o) },
  endpoints, network: net, state, log,
  // THE CLAIM IS WRITTEN BESIDE THE SERVED FILE AND RENAMED ONTO IT (kanban #6988): a seat that reads at that moment gets the claim before, never half of one. The file
  // keeps the mode its operator gave it
  writeClaim: async (c) => { current = c; if (claimFile) { const beside = `${claimFile}.tmp`; writeFileSync(beside, JSON.stringify(c, null, 2) + '\n'); if (existsSync(claimFile)) chmodSync(beside, statSync(claimFile).mode & 0o777); renameSync(beside, claimFile); } } });
const port = Number(opt('--listen', 0));
// its local port (127.0.0.1 only): GET /liquidity-claim, and POST /new-address - the seat's owner page asks it (ARENA_LIQUIDITY_PROVIDER_URL)
if (port) http.createServer(async (q, s) => {
  const send = (code, o) => { s.writeHead(code, { 'content-type': 'application/json' }); s.end(JSON.stringify(o)); };
  if (q.method === 'POST' && q.url === '/new-address') { const r = await p.newAddress().catch((e) => ({ ok: false, why: e.message })); writeFileSync(stateFile, JSON.stringify(state) + '\n'); if (r.ok) log(`new top-up address ${r.address}`); return send(r.ok ? 200 : 502, r); }
  const ok = q.url === '/liquidity-claim' && current; send(ok ? 200 : 404, ok ? current : { ok: false });
}).listen(port, '127.0.0.1');
let last = '';
const run = async () => { let r; try { r = await p.tick(); } catch (e) { r = { why: e.message }; } writeFileSync(stateFile, JSON.stringify(state) + '\n'); if (r.why !== last) { log(r.why); last = r.why; } };
log(`liquidity provider ${node.slice(0, 16)}… on ${net}`);
await run();
setInterval(run, 60000);
