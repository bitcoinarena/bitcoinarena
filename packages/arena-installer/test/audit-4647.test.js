// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4647 (wf1489 run #4535 c0-pat-custody-1) (P1 self-declared input / P8 one source decides): the custody agent computes its gateway claim's
// outsideInboundSats by leaving out every channel whose peer is the Lightning key some ring member's gateway claim NAMES. That key is the
// claim's own word (checkGatewayClaim only checks its shape; nothing proves the node holds that LND key). One seated guardian of the
// federation whose gateway claim names the HUB's key (LIGHTNING_HUBS, the one outside node every gateway opens to) - or any honest
// gateway's outside peer, public in the Lightning graph - turns every honest gateway's outside inbound into "inside": their next
// claim states 0 outside inbound and ineligibleWhy unseats them; the attacker's own gateway is left to hold the seats.
// SAFE: a channel to a peer outside the federation keeps counting as outside inbound, whatever key another node's claim names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createCustodyAgent } from '../src/custody-agent.js';
import { nodeState } from '../src/state.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { ineligibleWhy, GATEWAY_MINIMUMS } from '../../arena-protocol/src/gateway-seats.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

async function claimWith(members, { outsidePeer = null, initiator } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'wf20-custody-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const nodeSecret = new Uint8Array(32).fill(6);
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(nodeSecret); db.close();
  const fid = 'ee'.repeat(32);
  const dir = join(home, 'node.db.guardian'); mkdirSync(dir);
  writeFileSync(join(dir, 'invite-code'), `"${inviteForGuardians(fromHex(fid), [{ url: 'wss://node.example.com/guardian', peer: 2 }])}"\n`);
  writeFileSync(join(dir, 'local.json'), JSON.stringify({ identity: 2 }));
  writeFileSync(join(dir, 'consensus.json'), JSON.stringify({ broadcast_public_keys: { 2: '03' + 'cd'.repeat(32) } }));
  const myLn = '02' + '99'.repeat(32);
  // custody already set up up to the claim: guardian_of published, the gateway joined, the peg-in sent
  state.save({ roles: ['verify', 'custody'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 },
    custody: { pegInSats: 50000, guardianOf: { federationId: fid, txid: '88'.repeat(32) }, pegIn: { federationId: fid, sats: 50000, txid: '99'.repeat(32) } },
    gateway: { apiUrl: 'http://127.0.0.1:8476', passwordFile: join(home, 'pw'), federations: [{ federationId: fid }], publicUrl: 'https://node.example.com/gateway/' },
    lightning: { pubkey: myLn } });
  const hub = '02' + '44'.repeat(32);
  // the gateway's one outside channel, to the hub, after payouts: 150,000 sat of inbound from outside the federation
  const open = [{ peer: outsidePeer || hub, initiator, capacitySats: 100000 + 150000, public: true, active: true, remoteSats: 150000 }];
  const me = toHex(schnorr.getPublicKey(nodeSecret));
  const agent = createCustodyAgent({ state, release: home, nowMs: () => 1_800_000_000_000, hubs: [`${hub}@hubhubhub.onion:9735`],
    chainKit: { coinsOf: async () => ({ tip: 157000, coins: [] }), broadcast: async () => null, seen: async () => null },
    gw: { joinFederation: async () => ({ ok: true }), testGateway: async () => ({ ok: true, federations: [{ federationId: fid }] }), depositAddress: async () => ({ ok: false, why: 'n/a' }) },
    federationLoad: async () => ({ reserveSats: 1n, exposureCapSats: 1000n, network: 'testnet4', load: 0 }),
    channels: async () => ({ ok: true, open, pending: [], publicCapacitySats: 250000, inboundSats: 150000, outboundSats: 100000 }),
    lndInfo: async () => ({ ok: true, uris: [`${myLn}@203.0.113.9:9735`] }),
    ringMembers: async () => [...members(hub), { node: me, lightningPubkey: myLn, lightningAddr: '203.0.113.9:9735' }],
    lnd: { funds: async () => ({ ok: false, why: 'n/a' }), peers: async () => ({ ok: true, peers: [] }), connect: async () => ({ ok: true }), close: async () => ({ ok: true }), openTo: async () => ({ ok: false }) } });
  const r = await agent.tick();
  assert.equal(r.did, 'gateway-claim', JSON.stringify(r));
  return JSON.parse(readFileSync(join(home, 'gateway-claim.json'), 'utf8'));
}

test('c0-pat-custody-1: one guardian\'s gateway claim naming the hub\'s Lightning key does not erase an honest gateway\'s outside inbound', async () => {
  // control: an honest ring member with its own key - the hub channel is outside inbound
  const honest = await claimWith(() => [{ node: '00'.repeat(32), lightningPubkey: '03' + '22'.repeat(32), lightningAddr: '' }]);
  assert.equal(honest.outsideInboundSats, '150000', 'control: the hub channel counts');
  // the attack: one seated guardian's own signed gateway claim names lightningPubkey = the hub's key (a self-declared field)
  const hit = await claimWith((hub) => [{ node: '00'.repeat(32), lightningPubkey: hub, lightningAddr: '' }]);
  const why = ineligibleWhy({ seatedGuardian: true, registered: true, outsideInboundSats: BigInt(hit.outsideInboundSats), inboundSats: 150000n, outboundSats: 100000n,
    pegInSats: 50000n, availabilityPct: 100, bondSats: 10n ** 9n }, { minimums: GATEWAY_MINIMUMS.testnet4, bondMinGuardian: 1n });
  assert.equal(hit.outsideInboundSats, '150000', `the honest gateway's hub channel is still outside inbound - got ${hit.outsideInboundSats}; the seating then says: ${why}`);
});

test('kanban #4647: a claim naming the outside peer this gateway opened to (read off the public graph) does not make it inside', async () => {
  const other = '03' + '55'.repeat(32);
  const hit = await claimWith(() => [{ node: '00'.repeat(32), lightningPubkey: other, lightningAddr: '' }], { outsidePeer: other, initiator: true });
  assert.equal(hit.outsideInboundSats, '150000', 'a channel this node opened itself is inside only when it is its ring channel');
});
