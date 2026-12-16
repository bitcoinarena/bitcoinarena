// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4739 (audit wf20 c1-seat-custody 1): ONE SEATED GUARDIAN's signed gateway claim names an honest custody node's own Lightning key (lightningPubkey is
// self-stated, never proven, never checked unique). The honest node's ring (custody-agent step 6) finds "itself" at the attacker's
// place in node-key order, so its "next" member is its own entry: it opens its ring channel to its own Lightning key, which LND refuses
// on every tick - the honest gateway never gets its ring channel (no inbound for deposits, no outbound for payouts).
// SAFE: a node never takes another member's claim of its Lightning key as its own place, and never opens a ring channel to itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createCustodyAgent } from '../src/custody-agent.js';
import { nodeState } from '../src/state.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

test('one guardian claiming an honest node\'s Lightning key does not turn that node\'s ring channel onto itself', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wf20-ring-'));
  const state = nodeState(home);
  // this node's own node key (the ring finds this node by it)
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const fid = 'ee'.repeat(32);
  const dir = join(home, 'node.db.guardian'); mkdirSync(dir);
  writeFileSync(join(dir, 'invite-code'), `"${inviteForGuardians(fromHex(fid), [{ url: 'wss://node.example.com/guardian', peer: 2 }])}"\n`);
  writeFileSync(join(dir, 'local.json'), JSON.stringify({ identity: 2 }));
  writeFileSync(join(dir, 'consensus.json'), JSON.stringify({ broadcast_public_keys: { 2: '03' + 'cd'.repeat(32) } }));
  const myLn = '02' + '99'.repeat(32);
  const clock = 1_800_000_000_000;
  // custody set up up to the ring: guardian_of published, the gateway joined, the peg-in sent, the claim fresh
  state.save({ roles: ['verify', 'custody'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 },
    custody: { pegInSats: 50000, guardianOf: { federationId: fid, txid: '01'.repeat(32) }, pegIn: { federationId: fid, sats: 50000, txid: '02'.repeat(32) }, claimAtMs: clock },
    gateway: { apiUrl: 'http://127.0.0.1:8476', passwordFile: join(home, 'pw'), federations: [{ federationId: fid }] },
    lightning: { pubkey: myLn } });
  const myNode = toHex(schnorr.getPublicKey(new Uint8Array(32).fill(6)));
  const honestNext = { node: 'ff'.repeat(32), lightningPubkey: '03' + '22'.repeat(32), lightningAddr: '192.0.2.7:9735' };
  // the attacker: a seated guardian whose node key sorts before the victim; its signed claim names the VICTIM's Lightning key
  const attacker = { node: '00'.repeat(32), lightningPubkey: myLn, lightningAddr: '198.51.100.66:9735' };
  assert.ok(attacker.node < myNode && myNode < honestNext.node);
  const lndCalls = [];
  const agent = createCustodyAgent({ state, release: home, nowMs: () => clock, hubs: [],
    gw: { joinFederation: async () => ({ ok: true }), testGateway: async () => ({ ok: true, federations: [{ federationId: fid }] }), depositAddress: async () => ({ ok: false }) },
    channels: async () => ({ ok: true, open: [], pending: [], publicCapacitySats: 0, inboundSats: 0, outboundSats: 0 }),
    lndInfo: async () => ({ ok: true, uris: [`${myLn}@203.0.113.9:9735`] }),
    ringMembers: async () => [attacker, { node: myNode, lightningPubkey: myLn, lightningAddr: '203.0.113.9:9735' }, honestNext],
    lnd: { funds: async () => ({ ok: true, address: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', onchainSats: 160000 }),
      peers: async () => ({ ok: true, peers: [] }),
      connect: async (_c, o) => { lndCalls.push(['connect', o.pubkey, o.host]); return { ok: true }; },
      close: async () => ({ ok: true }),
      openTo: async (_c, o) => { lndCalls.push(['open', o.pubkey, o.sats]); return o.pubkey === myLn ? { ok: false, why: 'cannot open channel to self' } : { ok: true, fundingTxid: 'ab'.repeat(32) }; } } });
  const r = await agent.tick();
  const opens = lndCalls.filter((c) => c[0] === 'open');
  assert.ok(!opens.some((c) => c[1] === myLn), `the ring opened (or tried to open) a channel to this node's own Lightning key: ${JSON.stringify(lndCalls)} -> ${JSON.stringify(r)}`);
  assert.deepEqual(opens, [['open', honestNext.lightningPubkey, 150000]], 'the ring channel goes to the honest next member');
});
