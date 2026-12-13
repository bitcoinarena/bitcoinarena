// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4737 (kanban #4737; audit wf20-c1-pat-custody-2, P8, gap in #2609): createEndpointsOf (federation-endpoints.js) - the guardian endpoints a seat that does not guard a
// federation reads for it - takes the FIRST guardian of the invite whose `client_config` answer names any endpoints, and never checks that
// those api_endpoints hash to the federation id (fedimint's calculate_federation_id; trusted-guardian-keys.js federationIdOfConfig does
// exactly that check for the keys since #2609). So ONE guardian (the first its invite names) answers a made-up config whose api_endpoints
// all point at its own host, and the seat reads the federation's reserve only there: the reserve spend watch (spendWatchReads, the threshold
// of "guardians" all the attacker's) follows an outpoint the attacker names. Naming any output that was spent on chain (by anybody, in the
// last 2016 blocks) raises an unbacked-spend alarm 6 blocks later: this seat lists it on GET /federations and clients stop depositing; every
// seat that asks the same guardian raises the same mark (CONFIRMED by two of them); and "the first alarm stands", so a later genuine mark
// of a real theft is not taken over it.
//
// Safe behaviour: a config whose api_endpoints do not hash to the federation id is not this federation's; the endpoints come from an
// answer that does (here the honest guardians'), and the spend watch follows the outpoint the federation's real guardians name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEndpointsOf } from '../src/federation-endpoints.js';
import { spendWatchReads, createReserveSpendWatch } from '../src/reserve-spend-watch.js';
import { inviteForGuardians } from '../src/invite.js';
import { federationIdOfConfig } from '../../arena-protocol/src/trusted-guardian-keys.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const N = 4;
const key = (i) => '02' + String(40 + i).repeat(32);
const honestUrl = (i) => `wss://g${i}.example/guardian`;
const evilUrl = (i) => `wss://evil.example/fed/${i}`;
const configWith = (urlOf) => ({ global: { api_endpoints: Object.fromEntries(Array.from({ length: N }, (_, i) => [String(i), { url: urlOf(i), name: `g${i}` }])),
  broadcast_public_keys: Object.fromEntries(Array.from({ length: N }, (_, i) => [String(i), key(i)])), consensus_version: { major: 2, minor: 0 } }, modules: {} });
const honest = configWith(honestUrl);
const fid = federationIdOfConfig(honest);                          // the federation id commits to its api_endpoints
const invite = inviteForGuardians(fromHex(fid), Array.from({ length: N }, (_, i) => ({ url: honestUrl(i), peer: i })));
// guardian 0 (the invite's first URL) answers a made-up config naming its own host for every peer; the others answer the real one
const ask = async (u) => (u === honestUrl(0) ? configWith(evilUrl) : honest);

const HONEST_OUT = 'aa'.repeat(32) + ':0';                         // the reserve the federation's guardians name (unspent)
const SPENT_OUT = 'bb'.repeat(32) + ':1';                           // any output spent on chain by somebody else's transaction
const SPENDER = 'cc'.repeat(32);

test('control: the honest config hashes to the federation id, the made-up one does not', () => {
  assert.equal(federationIdOfConfig(honest), fid);
  assert.notEqual(federationIdOfConfig(configWith(evilUrl)), fid);
});

test('wf20-c1-pat-custody-2: one guardian\'s made-up client_config does not set the federation\'s endpoints', async () => {
  const endpointsOf = createEndpointsOf({ dirs: () => [], inviteOf: () => invite, ask });
  const m = await endpointsOf(fid);
  const urls = m ? [...m.values()] : [];
  assert.ok(!urls.some((u) => u.startsWith('wss://evil.example/')), `the seat dials the federation at endpoints its id does not commit to: ${JSON.stringify(urls)}`);
});

test('wf20-c1-pat-custody-2: the reserve spend watch raises no alarm on an outpoint one guardian made up', async () => {
  const endpointsOf = createEndpointsOf({ dirs: () => [], inviteOf: () => invite, ask });
  // the guardians as readReserve meets them: the real ones name the real reserve, the attacker's host names the spent outpoint
  const readReserve = async ({ endpoints, threshold }) => {
    const said = endpoints.map((e) => (e.startsWith('wss://evil.example/') ? SPENT_OUT : HONEST_OUT));
    const counts = new Map(); for (const o of said) counts.set(o, (counts.get(o) || 0) + 1);
    const [o, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
    return n >= threshold ? { ok: true, reserveSats: 1000n, outpoint: o } : { ok: false };
  };
  let session = 0;
  const reads = spendWatchReads({ endpointsOf, readReserve, thresholdOf: (n) => n - Math.floor((n - 1) / 3),
    chainTxOut: async (t, v) => (`${t}:${v}` === SPENT_OUT ? null : { sats: 1000n }),
    chainSpenderOf: async (t, v) => (`${t}:${v}` === SPENT_OUT ? { txid: SPENDER, height: 100 } : null),
    auditRow: () => ({ pegOutTxids: [], startedAtMs: Date.now() + 1e9, lastSession: ++session }) });
  const raised = [];
  const store = new Map();
  const watch = createReserveSpendWatch({ ...reads, tip: async () => 200, load: (f) => store.get(f) || null, save: (f, r) => store.set(f, r),
    alarms: { raise: (a) => { raised.push(a); return { ok: true, kept: true }; } } });
  await watch.watchOne(fid); await watch.watchOne(fid); await watch.watchOne(fid);
  assert.deepEqual(raised, [], `an unbacked-spend alarm was raised on a made-up reserve outpoint (deposits into the federation stop): ${JSON.stringify(raised)}`);
});
