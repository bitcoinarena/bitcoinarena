#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3971: THE SOURCE LISTS MEASURED WITH THE FIRST SOURCE OF EACH DOWN, read-only.
//
//   NODES=<dead url>,<node url>,... [ROUND=<id>] [CHAIN=<dead rpc>,<rpc>] [COOKIE=<file>] node packages/arena-attestor/tools/source-lists-measure-3971.mjs
//
// 1. attestor seats: the round's contract from the first node that serves it, its committee built as the daemon builds it
//    (seat-discovery.js pageCommitteeOf), and each drawn seat asked whether it holds the round (GET /round?id=).
// 2. release channel: the production latest.json behind a dead first source, then other nodes' GET /release/latest.json (more()).
// 3. chain: CHAIN's sources through chain-rpc.js (its first down): getblockcount, and a refused call that must not fall through.
import { seatDiscovery, pageCommitteeOf } from '../src/seat-discovery.js';
import { latestReleaseReader } from '../../arena-node/src/release-latest.js';
import { bitcoindRpc } from '../../arena-node/src/chain-rpc.js';

const out = (o) => console.log(JSON.stringify(o));
const nodes = String(process.env.NODES || '').split(',').map((s) => s.trim()).filter(Boolean);
if (nodes.length) {
  let roundId = process.env.ROUND, bytes = null, from = null;
  for (const n of nodes) {
    try {
      if (!roundId) {
        const j = await (await fetch(`${n}/rounds?next=16`, { signal: AbortSignal.timeout(8000) })).json();
        const r = (Array.isArray(j) ? j : j.rounds || []).find((x) => /updown/.test(String(x.game && x.game.name)));
        if (r) roundId = r.id;
      }
      const x = await fetch(`${n}/round?id=${roundId}`, { signal: AbortSignal.timeout(8000) });
      if (x.ok) { bytes = new Uint8Array(await x.arrayBuffer()); from = n; break; }
    } catch (e) { out({ step: 'node down', node: n, why: e.message }); }
  }
  if (!bytes) { out({ step: 'no contract' }); process.exit(1); }
  const t0 = Date.now();
  const d = seatDiscovery({ start: nodes, committeeOf: pageCommitteeOf, log: (o) => out({ step: 'discovery', ...o, seats: o.seats }) });
  const seats = await d.learnRound(roundId, bytes);
  out({ step: 'seats', round: roundId.slice(0, 16), contractFrom: from, ms: Date.now() - t0, seats, nodesKnown: d.nodes().length });
  let holds = 0;
  for (const s of seats || []) {
    let st = 0; try { st = (await fetch(`${s}/round?id=${roundId}`, { signal: AbortSignal.timeout(8000) })).status; } catch { st = 0; }
    if (st === 200) holds++;
    out({ step: 'drawn seat', seat: s, holdsRound: st });
  }
  out({ step: 'drawn seats holding the round', holds, of: (seats || []).length });
  // 2. the release channel
  const { sumsSigned } = await import('../../arena-installer/src/release-verify.js');
  const pubs = await import('../../arena-installer/src/release-publishers.js');
  const f = pubs.followed(pubs.legacyTrust(null));
  const verify = (b, sg) => sumsSigned(b, sg, null, pubs.offerKeyset(f));
  const dead = `${nodes[0].replace(/\/+$/, '')}/latest.json`;
  const a = await latestReleaseReader({ url: dead, urls: ['https://testnet.bitcoinarena.io/release/latest.json'], verify }).read('2026.1.9');
  out({ step: 'release: first source down, the site second', version: a.latest && a.latest.version, from: a.from || null, why: a.why });
  const b = await latestReleaseReader({ url: dead, more: async () => d.nodes().slice(1).map((n) => `${n}/release/latest.json`), verify }).read('2026.1.9');
  out({ step: 'release: first source down, other nodes after it', version: b.latest && b.latest.version, from: b.from || null, why: b.why });
}
// 3. the chain
if (process.env.CHAIN) {
  const call = bitcoindRpc({ url: process.env.CHAIN, cookiePath: process.env.COOKIE });
  const t0 = Date.now();
  out({ step: 'chain: getblockcount', answer: await call('getblockcount'), ms: Date.now() - t0, sources: call.sources });
  try { await call('getblockheader', ['00'.repeat(32)]); out({ step: 'chain: refused call answered?!' }); }
  catch (e) { out({ step: 'chain: the chain\'s refusal stands, no fall-through', why: e.message.slice(0, 160) }); }
}
