// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 collusion-client #3 (#3880 under collusion): index.html ARENA_GAME.market.cancel takes a cancel as done when two HOSTS answered
// 2xx (Math.min(2, hosts.size)). Two colluding seats of a seven-seat round, each on its own host, answer 200 and keep nothing while the five
// honest book seats are busy (503) - #3880's own setting. x.order.cancelled is written into the kept pick, the Cancel button is gone, nothing
// asks again, and the order rests and fills in every honest book: the player pays for a position they believe withdrawn.
// Safe: the cancel stands only when enough of the round's seats took it that the honest book holds it (more than two seats of seven).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const html = readFileSync(join(root, 'src/arena-ui/index.html'), 'utf8');

function block(src, head) {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `found ${head}`);
  let i = src.indexOf('{', at + head.length - 1), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(at, j + 1); }
  }
  throw new Error('unbalanced');
}

test('wf1489-q92-collusion-client-3: two colluding seats\' 200s to POST /cancel (the five book seats 503) do not mark the order cancelled', async () => {
  const src = block(html, 'cancel: async (entryIdHex) => {').replace(/^cancel: /, '');
  const ENTRY = 'ab'.repeat(32), ROUND = 'cd'.repeat(32);
  const nodes = ['http://liar-a.test', 'http://liar-b.test', 'http://seat1.test', 'http://seat2.test', 'http://seat3.test', 'http://seat4.test', 'http://seat5.test'];
  const pick = { entryIdHex: ENTRY, roundIdHex: ROUND, nodes, order: { limitPrice: 48000 } };
  const fetchStub = async (url) => (url.startsWith('http://liar')
    ? { ok: true, status: 200, text: async () => '' }
    : { ok: false, status: 503, text: async () => 'busy, try again' });
  const ARENACLIENT = { fromHex: (h) => Uint8Array.from(Buffer.from(h, 'hex')), orderCancelId: () => new Uint8Array(32) };
  const cryptoStub = { subtle: { importKey: async () => ({}), sign: async () => new ArrayBuffer(64) } };
  const cancel = new Function('readPicks', 'orderKeyOf', 'crypto', 'ARENACLIENT', 'fetch', 'rememberPick', 'AbortSignal', `return (${src});`)(
    () => [pick], async () => '00', cryptoStub, ARENACLIENT, fetchStub, () => {}, { timeout: () => undefined });
  const got = await cancel(ENTRY);
  console.log(`FACTS: ok=${got.ok} cancelled=${pick.order.cancelled} statuses=${JSON.stringify(got.seats.map((s) => s.status))}`);
  assert.equal(pick.order.cancelled, undefined, 'two seats of seven (each its own host) marked the order cancelled for good while the five book seats did not take the cancel: it rests and fills');
  assert.equal(got.ok, false, 'the cancel is not reported done on two colluding seats\' word');
});
