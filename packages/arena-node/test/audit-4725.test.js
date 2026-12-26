// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4725 (wf1489 a20 d1-seat-gossip-3): THE CENSUS KEY RUN READS A PEER'S GET /census-dkg WHOLE (census-key-run.js peerJson: a bare r.json(), bounded
// only by the 20 s timeout; server.js passes no fetchFn, so the plain global fetch, which caps no body). One census node that answers its
// GET /census-dkg?run= with a huge body is buffered whole by every honest node that gathers from it, on every pass of the run.
// Safe behaviour: a peer's GET /census-dkg answer is read no further than a fixed cap (here: 8 MiB, the PEER_ANSWER_BYTES every capped
// peer read in this package uses).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { CensusKeyStore } from '../src/census-key-store.js';
import { createCensusKeyScan } from '../src/census-key-chain.js';
import { createCensusKeyRun } from '../src/census-key-run.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { CENSUS_KEY_BOND_MIN } from '../../arena-protocol/src/genesis.js';
import { BOND_MATURITY_OFFSET } from '../../arena-protocol/src/bond-script.js';
import { clocksFor } from '../../arena-protocol/src/federation-slash.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const NETWORK = 'regtest', E = BOND_MATURITY_OFFSET.regtest, WINDOW = clocksFor(NETWORK).clocks.foundingWindow, CONF = 1;
const NET = new Uint8Array(32).fill(9), EPOCH = 3, START = EPOCH * E, FIRST = START;
const BOND = CENSUS_KEY_BOND_MIN.regtest;
const hashOf = (h) => `a${String(h).padStart(63, '0')}`;
const blockOf = (txs) => { const parts = [new Uint8Array(80), Uint8Array.of(txs.length), ...txs]; const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const COINBASE = fromHex('0200000001' + '00'.repeat(36) + '00ffffffff' + '01' + '0000000000000000' + '00' + '00000000');
const person = (i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, key: schnorr.getPublicKey(secret) }; };
const verify = (s, d, k) => { try { return schnorr.verify(s, d, k); } catch { return false; } };

const TOTAL = 64 * 1024 * 1024, CHUNK = 64 * 1024, CAP = 8 * 1024 * 1024;
function hugeAnswer(counter) {
  const head = new TextEncoder().encode('{"pad":"'), pad = new TextEncoder().encode('a'.repeat(CHUNK)), tail = new TextEncoder().encode('"}');
  let step = 0;
  return new Response(new ReadableStream({
    pull(c) {
      if (step === 0) { step = 1; counter.n += head.length; c.enqueue(head); return; }
      if (counter.n + CHUNK < TOTAL) { counter.n += CHUNK; c.enqueue(pad); return; }
      counter.n += tail.length; c.enqueue(tail); c.close();
    },
  }), { status: 200 });
}

test('one census node\'s GET /census-dkg answer is not buffered whole by an honest node gathering the run', async () => {
  const tip = START;
  const nodes = [0, 1, 2, 3, 4].map((i) => ({ ...person(i), bond: BigInt(1 + (i % 3)) * BOND, url: `http://n${i}` }));
  const list = nodes.map((n, i) => ({ pubkey: n.key, bondSats: n.bond, txid: new Uint8Array(32).fill(i + 1), vout: 0, advert: { endpoint: n.url } }));
  const counter = { n: 0 };
  const asked = [];
  // node 0 is honest; every peer is down except n4, the malicious one, which answers GET /census-dkg padded to 64 MiB
  const fetchFn = async (url, opts = {}) => {
    const u = new URL(url);
    asked.push(`${opts.method || 'GET'} ${u.host}${u.pathname}`);
    if (u.host === 'n4' && (opts.method || 'GET') === 'GET' && u.pathname === '/census-dkg') return hugeAnswer(counter);
    throw new Error('down');
  };
  const db = openStore(':memory:'), store = new CensusKeyStore(db);
  const scan = createCensusKeyScan({ store, network: NETWORK, networkId: NET, firstHeight: FIRST, foundingWindow: WINDOW, censusConfirmations: CONF, tipHeight: () => tip,
    blockHashAt: (h) => (h <= tip ? hashOf(h) : null), blockAt: () => blockOf([COINBASE]), censusEntriesAt: () => list, censusNamedAt: () => ({}), verify });
  const run = createCensusKeyRun({ store, network: NETWORK, networkId: NET, key: nodes[0].key, secret: nodes[0].secret, firstHeight: FIRST, foundingWindow: WINDOW,
    censusConfirmations: CONF, tipHeight: () => tip, blockHashAt: (h) => (h <= tip ? hashOf(h) : null), censusEntriesAt: () => list, standing: scan.standing,
    scannedTo: scan.scannedTo, plan: scan.planAt, reshareList: scan.reshareList, generationOf: scan.generationOf, fetchFn, work: censusKeyWork, post: async () => ({ ok: false, why: 'no coins' }) });
  for (let i = 0; i < 3; i++) { await scan.pass(); await run.pass(); }
  assert.ok(asked.some((x) => x === 'GET n4/census-dkg'), `node 0 gathered from n4 (asked: ${asked.slice(0, 8).join(', ')})`);
  assert.ok(counter.n <= CAP + 2 * CHUNK, `an honest node buffered ${(counter.n / 1048576).toFixed(1)} MiB of one census node's GET /census-dkg answer`);
});
