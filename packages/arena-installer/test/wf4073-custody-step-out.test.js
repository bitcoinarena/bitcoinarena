// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4073 (kanban #1489 sm1-node-2, state audit, node lifecycle): a custody node its owner stepped out (setServing false, #3932) whose guardian is
// founded afterwards (or founds the next federation after a retire, kanban #577): the custody agent's next tick publishes guardian_of[] in an
// advertisement update built by hand from advertFor (custody-agent.js step 1), which never carries serving = false. The newest update decides
// the census, so the node is back in it - drawn while its owner stepped it out - and state.json still says serving = false (the owner page
// shows "stepped out"; setServing(false) answers unchanged).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCustodyAgent } from '../src/custody-agent.js';
import { nodeState } from '../src/state.js';
import { setServing } from '../src/change-roles.js';
import { readAdvertUpdate } from '../../arena-protocol/src/advert-update.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

test('sm1-node-2: the custody agent\'s guardian_of update keeps a stepped-out node stepped out', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wf1489-sm1-node-2-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  state.save({ roles: ['verify', 'custody'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 }, custody: {} });
  const sent = [];
  let n = 0;
  const chainKit = { coinsOf: async () => ({ tip: 157000, coins: [{ txid: (++n).toString(16).padStart(2, '0').repeat(32), vout: 1, sats: 57000 }] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); }, seen: async () => true };
  // the owner steps the node out (the red banner's button)
  const out = await setServing({ home, release: home, state, chainKit, serving: false, post: true });
  assert.equal(out.ok, true, out.why);
  assert.equal(state.read().serving, false);
  // then its guardian is founded: fedimintd wrote the invite
  const fid = 'ee'.repeat(32);
  const dir = join(home, 'node.db.guardian'); mkdirSync(dir);
  writeFileSync(join(dir, 'invite-code'), `"${inviteForGuardians(fromHex(fid), [{ url: 'wss://node.example.com/guardian', peer: 2 }])}"\n`);
  writeFileSync(join(dir, 'local.json'), JSON.stringify({ identity: 2 }));
  writeFileSync(join(dir, 'consensus.json'), JSON.stringify({ broadcast_public_keys: { 2: '03' + 'cd'.repeat(32) } }));
  const agent = createCustodyAgent({ state, release: home, chainKit, nowMs: () => 1_800_000_000_000 });
  const before = sent.length;
  const t = await agent.tick();
  assert.equal(t.did, 'guardian_of', JSON.stringify(t));
  const read = readAdvertUpdate(fromHex(sent[before + 1]), { network: 'testnet4' });
  assert.equal(toHex(read.advert.guardianOf[0].federationId), fid);
  assert.equal(read.advert.serving, false, `the guardian_of update advertises serving = ${read.advert.serving} while state.json says serving = ${state.read().serving}: the stepped-out node is back in the census`);
});
