// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7110 (#6135): one node's malformed answer is left out, the others count.
// a22 g6s1x0-update-gossip-1: ONE SEAT'S GET /network ENDS EVERY AUTOMATIC UPDATE SWEEP.
// autoUpdateSweep reads each source's GET /network and, when the package names another federation, logs String(federationId). A JSON
// object { "toString": null } there makes String() throw, outside every try: the sweep ends, no later source is asked and the family
// loop (the game updates) after it is never reached. #2307 closed this for takeGame only.
// SAFE: one source's malformed network answer costs that source only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { inviteForGuardians } from '../src/invite.js';
import { HOSTED } from './plugins/hosted.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';

const seat = async (network) => {
  const asked = { games: 0, network: 0 };
  const s = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/games') { asked.games++; res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"games":[]}'); }
    if (u.pathname === '/network') { asked.network++; res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(network)); }
    res.writeHead(404); res.end();
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return { s, asked, url: `http://127.0.0.1:${s.address().port}` };
};

for (const [name, badManifest] of [
  ['control: a plain other federation', { federationId: 'bb'.repeat(32) }],
  ['attack: a federation id without a text form', { federationId: { toString: null } }],
]) {
  test(`g6s1x0 update-gossip-1 (${name}): the source after it is still asked`, async () => {
    const invite = inviteForGuardians(TEST_FEDERATION_ID, [{ url: 'ws://127.0.0.1:1/', peer: 0 }]);
    const net = toHex(NETWORK_ID_REGTEST);
    const a1 = await serve(openStore(), { plugins: HOSTED, port: 0, chain: 'bitcoin-regtest', federationInvite: invite, donationSets: [TEST_DONATION_SET_REGTEST] });
    const honest = await (await fetch(`http://127.0.0.1:${a1.port}/network?network=${net}`)).json();
    const x = await seat({ format: 'arena-network/v1', manifest: badManifest });
    const y = await seat(honest);
    const dir = mkdtempSync(join(tmpdir(), 'a22-g6s1x0-1-'));
    const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
    const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
    process.env.ARENA_AUTO_UPDATE_MS = '300';
    const b = await serve(openStore(), { plugins: HOSTED, port: 0, pluginsDir: dir, chain: 'bitcoin-regtest', donationSets: [TEST_DONATION_SET_REGTEST],
      owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
    delete process.env.ARENA_AUTO_UPDATE_MS;
    const errors = [], was = console.error;
    console.error = (...a) => { errors.push(a.join(' ')); };
    try {
      const B = `http://127.0.0.1:${b.port}`;
      const node = (await (await fetch(`${B}/owner`)).json()).node;
      const post = async (path, action, args) => { const r = await fetch(B + path, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) })) }); return [r.status, await r.json()]; };
      let [st, j] = await post('/owner/network/install', 'network-install', { network: net, from: `http://127.0.0.1:${a1.port}` });
      assert.equal(st, 200, j.why);
      [st, j] = await post('/owner/settings', 'settings', { autoUpdate: true, sources: [x.url, y.url] });
      assert.equal(st, 200, JSON.stringify(j));
      for (let i = 0; i < 60 && x.asked.network < 4; i++) await new Promise((ok) => setTimeout(ok, 100));
      await new Promise((ok) => setTimeout(ok, 300));
      const said = errors.filter((l) => l.includes('automatic update'));
      console.log('  FACTS:', JSON.stringify({ x: x.asked, y: y.asked, sweepsEnded: said.length, line: said[0] || null }));
      assert.ok(x.asked.network >= 4, 'the first source was asked in several sweeps');
      assert.ok(y.asked.games > 0, `in ${x.asked.network} sweeps the source after the malformed one was never asked (${said[0]})`);
      assert.equal(said.length, 0, `one source's answer ended ${said.length} sweeps: ${said[0]}`);
    } finally { console.error = was; await a1.close(); await b.close(); x.s.close(); y.s.close(); }
  });
}
