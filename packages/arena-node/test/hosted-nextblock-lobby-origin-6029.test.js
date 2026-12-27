// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6029: the Next Block shell asks the lobby's seat first for its start files (the lobby fetched them there on the tile tap): which origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
function shell() {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8'), { window: W, URL, btoa, globalThis: W });
  return W.NB_HOSTED;
}
const HERE = 'https://seat4.example.io/play/' + 'ab'.repeat(32);

test('#6029 framed in the lobby tab: the parent seat; on its own page: the referrer; never this origin, never plain http, else null', () => {
  const { lobbyOriginOf } = shell();
  assert.equal(lobbyOriginOf({ here: HERE, ancestors: ['https://seat2.example.io'], referrer: 'https://seat6.example.io/site/' }), 'https://seat2.example.io');
  assert.equal(lobbyOriginOf({ here: HERE, ancestors: [], referrer: 'https://seat6.example.io/site/?x=1' }), 'https://seat6.example.io');
  assert.equal(lobbyOriginOf({ here: HERE, referrer: 'https://seat4.example.io/site/' }), null, 'the hoster itself: nothing to gain');
  assert.equal(lobbyOriginOf({ here: HERE, referrer: 'http://seat6.example.io/' }), null);
  assert.equal(lobbyOriginOf({ here: HERE, referrer: 'https://u:p@seat6.example.io/' }), null);
  assert.equal(lobbyOriginOf({ here: HERE, referrer: 'not a url' }), null);
  assert.equal(lobbyOriginOf({ here: HERE }), null);
  assert.equal(lobbyOriginOf({ here: HERE, ancestors: ['null'], referrer: '' }), null);
});

test('#6029 lobbyFirst: the lobby`s pinned bytes are used; a miss, a refusal, a failure or wrong bytes give null (the hoster then)', async () => {
  const { lobbyFirst } = shell();
  const { createHash } = await import('node:crypto');
  const good = new TextEncoder().encode('the pinned start file'), bad = new TextEncoder().encode('something else');
  const hex = (b) => createHash('sha256').update(Buffer.from(b)).digest('hex');
  const sha = (b) => Promise.resolve(hex(b));
  const H = hex(good), P = '/asset/' + H, L = 'https://seat2.example.io';
  const asked = [];
  const answer = (body, status = 200) => async (url, init) => { asked.push([url, init]); return new Response(body, { status, headers: { 'content-type': 'application/octet-stream' } }); };
  const got = await lobbyFirst(L, P, H, answer(good), sha);
  assert.equal(Buffer.from(got.b).toString(), 'the pinned start file');
  assert.equal(JSON.stringify(asked[0]), JSON.stringify([L + P, { mode: 'cors', cache: 'force-cache', credentials: 'omit' }]));
  assert.equal(await lobbyFirst(L, P, H, answer(bad), sha), null, 'wrong bytes: the hoster');
  assert.equal(await lobbyFirst(L, P, H, answer('no', 404), sha), null, 'a miss: the hoster');
  assert.equal(await lobbyFirst(L, P, H, async () => { throw new TypeError('Failed to fetch'); }, sha), null, 'CORS refused / offline: the hoster');
  assert.equal(await lobbyFirst(null, P, H, answer(good), sha), null, 'no lobby known: the hoster');
});

test('#6029 the seat the lobby names in the address goes before the page it came from; anything but another https origin is ignored', () => {
  const { lobbyOriginOf } = shell();
  const at = (q) => lobbyOriginOf({ here: `https://seat5.example/play/ab${q}`, referrer: 'https://seat3.example/' });
  assert.equal(at('?files=https%3A%2F%2Fseat6.example'), 'https://seat6.example');
  assert.equal(at(''), 'https://seat3.example');
  assert.equal(at('?files=http%3A%2F%2Fseat6.example'), 'https://seat3.example');
  assert.equal(at('?files=https%3A%2F%2Fseat5.example'), 'https://seat3.example');
  assert.equal(at('?files=%00'), 'https://seat3.example');
});
