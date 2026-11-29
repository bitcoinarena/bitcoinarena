// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /play/<round_id> THROUGH A SEAT'S OWN ROSTER (kanban #3975, spec §25B.3): a round of protocol 40 on a bonded chain whose census draws this
// seat - the seat serves the game's client with its signature and a policy naming the round's committee endpoints.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { servedStands, SERVED_HEADER, SERVED_KIND } from '../../arena-protocol/src/served-sig.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('#3975 a seat serves /play for a protocol-40 round its roster draws it for', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hosted-e2e-3975-'));
  const client = Buffer.from('<!doctype html><title>hosted e2e</title><script>1</script>');
  writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: 'hosted-e2e-3975', core, clients: [fromHex(sha(client))], revealWindowMs: 3600000n });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] };
  const slot = bondedChainSlot();
  const d = await serve(openStore(':memory:'), { plugins: [...HOSTED, reg], port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  try {
    const other = new Uint8Array(32).fill(0x44), otherPk = schnorr.getPublicKey(other);
    const drafted = { ...contractFor([d.round.pubkey, otherPk], 1000n, [`http://127.0.0.1:${d.port}`]), gameId: g.gameId, protocolVersion: 40,
      simCoreHash: fromHex(core.hash), configHash: fromHex([...core.configs.keys()][0]), minScore: 2 };
    const versions = Array.from({ length: 40 }, (_, i) => i + 1);
    const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [`ws://127.0.0.1:${d.port}`, 'https://other-node.example'],
      hostedGames: [g.gameId], protocolVersions: versions, signers: [d.round.identity.secret, other] }).censusRoot };
    const rid = roundId(c);
    d.round.open(c);
    const r = await fetch(`http://127.0.0.1:${d.port}/play/${toHex(rid)}`);
    const body = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200, body.toString());
    assert.deepEqual(body, client);
    assert.match(r.headers.get('content-security-policy'), new RegExp(`connect-src http://127\\.0\\.0\\.1:${d.port} ws://127\\.0\\.0\\.1:${d.port} .*https://other-node\\.example`));
    assert.match(r.headers.get('content-security-policy'), new RegExp(`script-src http://127\\.0\\.0\\.1:${d.port}/asset/ 'sha256-[A-Za-z0-9+/]{43}=' 'wasm-unsafe-eval'`), 'its one inline script by hash (kanban #3975 ruling)');
    const s = servedStands(r.headers.get(SERVED_HEADER), { kind: SERVED_KIND.PLAY, subject: rid, bodyHash: fromHex(sha(body)), node: d.round.pubkey,
      verify: (sig, m, k) => schnorr.verify(sig, m, k) });
    assert.equal(s.ok, true, s.why);
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/play/${toHex(rid)}`, { method: 'HEAD' })).status, 200);
  } finally { await d.close(); }
});
