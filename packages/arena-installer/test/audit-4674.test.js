// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4674 (wf1489 run #4535 c0-pat-custody-3) (P1 self-declared input): the channel ring moves this node's ring channel to a newly joined member X
// "only after the newcomer opened its own channel" - but what it reads is X's own gateway claim's outboundSats, a number X states. A
// seated guardian that joins between this node A and its next B states outboundSats = 150,000 without opening anything: A closes its
// ring channel to B (B loses its ring inbound, A pays the close) and opens its 150,000 sat to X instead.
// SAFE: X's stated outbound alone (no channel from X to B in A's view of the graph) does not move A's ring channel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createCustodyAgent } from '../src/custody-agent.js';
import { lndNodeChannels } from '../src/lnd.js';
import { nodeState } from '../src/state.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

test('c0-pat-custody-3: a joiner\'s stated outbound alone does not close this node\'s ring channel to its old next', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wf20-ring-'));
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
  const myLn = '02' + '99'.repeat(32), hub = '02' + '44'.repeat(32), bLn = '03' + '22'.repeat(32), xLn = '02' + '33'.repeat(32);
  const me = toHex(schnorr.getPublicKey(nodeSecret));
  const clock = 1_800_000_000_000;
  // custody set up, the claim fresh, the outside channel open, the ring channel to B open
  state.save({ roles: ['verify', 'custody'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 },
    custody: { pegInSats: 50000, guardianOf: { federationId: fid, txid: '88'.repeat(32) }, pegIn: { federationId: fid, sats: 50000, txid: '99'.repeat(32) }, claimAtMs: clock,
      ring: { next: 'ff'.repeat(32), lightningPubkey: bLn, sats: 150000, fundingTxid: 'ab'.repeat(32), atMs: clock } },
    gateway: { apiUrl: 'http://127.0.0.1:8476', passwordFile: join(home, 'pw'), federations: [{ federationId: fid }], publicUrl: 'https://node.example.com/gateway/' },
    lightning: { pubkey: myLn } });
  const open = [{ peer: hub, capacitySats: 100000, public: true, active: true, remoteSats: 0 },
    { peer: bLn, capacitySats: 150000, public: true, active: true, remoteSats: 0, channelPoint: 'ab'.repeat(32) + ':0' }];
  const did = [];
  // X: a seated guardian that joined between this node and B; its claim states 150,000 sat outbound, and it opened nothing
  const x = { node: 'fe'.repeat(32), lightningPubkey: xLn, lightningAddr: '192.0.2.9:9735', outboundSats: 150000 };
  assert.ok(me < x.node && x.node < 'ff'.repeat(32));
  const agent = createCustodyAgent({ state, release: home, nowMs: () => clock, hubs: [`${hub}@hubhubhub.onion:9735`],
    chainKit: { coinsOf: async () => ({ tip: 157000, coins: [] }), broadcast: async () => null, seen: async () => null },
    gw: { joinFederation: async () => ({ ok: true }), testGateway: async () => ({ ok: true, federations: [{ federationId: fid }] }), depositAddress: async () => ({ ok: false, why: 'n/a' }) },
    federationLoad: async () => ({ reserveSats: 1n, exposureCapSats: 1000n, network: 'testnet4', load: 0 }),
    channels: async () => ({ ok: true, open, pending: [], publicCapacitySats: 250000, inboundSats: 0, outboundSats: 250000 }),
    lndInfo: async () => ({ ok: true, uris: [`${myLn}@203.0.113.9:9735`] }),
    ringMembers: async () => [{ node: '00'.repeat(32), lightningPubkey: '02' + '11'.repeat(32), lightningAddr: '' }, { node: me, lightningPubkey: myLn, lightningAddr: '' }, x,
      { node: 'ff'.repeat(32), lightningPubkey: bLn, lightningAddr: '' }],
    lnd: { funds: async () => ({ ok: true, address: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', onchainSats: 0 }), peers: async () => ({ ok: true, peers: [] }),
      connect: async () => ({ ok: true }), close: async (_c, o) => { did.push(['close', o.channelPoint]); return { ok: true }; }, openTo: async (_c, o) => { did.push(['open', o.pubkey]); return { ok: true, fundingTxid: 'cd'.repeat(32) }; } } });
  const r = await agent.tick();
  assert.deepEqual(did, [], `on X's word alone this node did: ${JSON.stringify(did)} (tick: ${r.did || r.idle || r.why}) - B lost its ring inbound`);
});

test('kanban #4674: lndNodeChannels reads a node\'s channels from this LND\'s graph, with the side of that node enabled or not', async () => {
  const x = '02' + '33'.repeat(32), b = '03' + '22'.repeat(32), y = '03' + '55'.repeat(32);
  const paths = [];
  const rest = async (o) => { paths.push(o.path); return { status: 200, json: { channels: [
    { node1_pub: x, node2_pub: b, capacity: '150000', node1_policy: { disabled: false }, node2_policy: { disabled: false } },
    { node1_pub: y, node2_pub: x, capacity: '200000', node1_policy: { disabled: false }, node2_policy: { disabled: true } }] } }; };
  const r = await lndNodeChannels({ restUrl: 'https://127.0.0.1:1', tlsCertPem: 'x', macaroonHex: '00' }, x, { rest });
  assert.deepEqual(r, { ok: true, channels: [{ peer: b, capacitySats: 150000, enabled: true }, { peer: y, capacitySats: 200000, enabled: false }] });
  assert.deepEqual(paths, [`/v1/graph/node/${x}?include_channels=true`]);
  assert.equal((await lndNodeChannels({}, 'nope/../x', { rest })).ok, false, 'no path from a bad key');
});
