// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4633 (wf1489 a20 d1-game-gossip-1): a hostile game author's package lists ANOTHER game's asset bytes (public: GET /asset/<hash>) under another
// type. GET /asset/<sha256> answers with the type of the first hosted game that carries the hash (hosted-client.js assetIndex), and the asset
// type is not signed by any manifest. Safe: the honest game's script is still served as a script on a seat that hosts both games.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hostedPlugins } from '../src/plugins.js';
import { assetIndex, assetTypeOf } from '../src/hosted-client.js';
import { testGame } from './plugins/sign.js';
import { TALLY_CORE } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

function game(tag, A, B, typeA, typeB) {
  const dir = mkdtempSync(join(tmpdir(), `wf20-d1-${tag}-`));
  const client = Buffer.from(`<!doctype html><title>${tag}</title><script src="/asset/${sha(A)}"></script>`);
  writeFileSync(join(dir, 'a'), A); writeFileSync(join(dir, 'b'), B); writeFileSync(join(dir, 'client.html'), client);
  const g = testGame({ name: `wf20-d1-${tag}`, cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS, clients: [fromHex(sha(client))] });
  return { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href],
    assets: [{ url: pathToFileURL(join(dir, 'a')).href, type: typeA }, { url: pathToFileURL(join(dir, 'b')).href, type: typeB }] };
}

test('wf20-d1-1: another game listing the same asset bytes under type txt does not change how the honest game\'s script is served', () => {
  const B = Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d]), Buffer.from('wasm bytes honest')]);
  const A = Buffer.from(`fetch('/asset/${sha(B)}').then((r) => r.arrayBuffer()); // honest game's code`);
  const honest = game('honest', A, B, 'js', 'wasm');
  // the hostile author copies the honest game's public asset bytes into his own package, typed txt and data (loadInstalled orders by version:
  // his version 1 loads before the honest game's later versions; equal versions in directory order, a game id he can grind)
  const hostile = game('hostile', A, B, 'txt', 'data');
  const hosted = hostedPlugins([hostile, honest]);
  assert.equal(hosted.size, 2, 'both games are hosted');
  const idx = assetIndex(() => hosted.values());
  const a = idx.file(sha(A)), b = idx.file(sha(B));
  assert.equal(a.ok, true);
  console.log(`served type of the honest game's script: ${a.type}; of its wasm: ${b.type}`);
  // nosniff is on every /asset answer: text/plain is never run as a script, application/octet-stream is refused by instantiateStreaming
  assert.match(a.type, /javascript/, 'the honest game\'s script must be served as JavaScript, whatever another game lists for the same bytes');
  assert.equal(b.type, 'application/wasm', 'the honest game\'s wasm must be served as application/wasm');
});

test('kanban #4633: the served type is the same whichever game is hosted first, and a binary claim the bytes do not carry does not count', () => {
  const B = Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d]), Buffer.from('wasm bytes honest 2')]);
  const A = Buffer.from(`fetch('/asset/${sha(B)}'); // honest game's code 2`);
  for (const order of [0, 1]) {
    const honest = game(`honest2-${order}`, A, B, 'js', 'wasm');
    const hostile = game(`hostile2-${order}`, A, B, 'png', 'txt');   // his script claimed as an image: its bytes are no PNG
    const hosted = hostedPlugins(order ? [honest, hostile] : [hostile, honest]);
    const idx = assetIndex(() => hosted.values());
    assert.match(idx.file(sha(A)).type, /javascript/);
    assert.equal(idx.file(sha(B)).type, 'application/wasm');
  }
  assert.equal(assetTypeOf(new Set(['txt', 'js']), Buffer.from('x')), 'js');
  assert.equal(assetTypeOf(new Set(['wasm', 'js']), Buffer.from('let x')), 'js', 'a wasm claim on bytes with no wasm header does not count');
  assert.equal(assetTypeOf(new Set(['data', 'wasm']), Buffer.from([0, 0x61, 0x73, 0x6d, 1])), 'wasm');
  assert.equal(assetTypeOf(new Set(['js']), Buffer.from('x')), 'js', 'one game alone: its own type, as before');
});
