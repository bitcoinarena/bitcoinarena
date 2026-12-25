// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5827 (play test 2026-12-18 17:06Z, Up or Down paid, framed at its hoster's /play/): 252 "Refused to connect because it violates the
// document's Content Security Policy" - /book, /price-samples, /games, /bond at the bare origin of a public path front. The lobby handed each
// committee member as ARENA_PUBLIC_ENDPOINT(endpoint): a member the login page had not verified at a public origin kept its census address (a
// tailnet path, wss://seat-host.tail0000aa.ts.net/fed2-4) and went through the alt routes to the front with the path
// (https://front.example.org/fed2-4). The hosted clients read each member at the ORIGIN of its endpoint (hosted httpOf), so the path was lost:
// the front's root answers 404 and the hoster's CSP names no such origin. A non-Next-Block hosted client is now handed a member only at an
// origin of its own - its public route when that is an origin, else its own endpoint when that is an origin - and a member with neither is left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handoffMake, handoffCheck } from '../src/handoff.js';

const root = (p) => fileURLToPath(new URL('../../../' + p, import.meta.url));
const html = readFileSync(root('src/arena-ui/index.html'), 'utf8');
const line = html.split('\n').find((l) => /const handoffCommitteeHosted = \(ranks, publicOf\) =>/.test(l));
const hosted = line ? new Function('URL', `${line.trim()}; return handoffCommitteeHosted;`)(URL) : null;
const k = (n) => n.repeat(64).slice(0, 64);
// the page's alt routes: the tailnet paths go to one public front, the path kept (index.html viaAlt + ARENA_PUBLIC_ENDPOINT)
const publicOf = (e) => { const m = /^wss?:\/\/seat-host\.tail0000aa\.ts\.net(\/.*)?$/.exec(String(e)); return m ? 'wss://front.example.org' + (m[1] || '') : e; };
const ranks = [
  { node: k('2'), endpoint: 'https://seat2.example.org' },                       // verified by the login page: an origin of its own
  { node: k('4'), endpoint: 'wss://seat-host.tail0000aa.ts.net/fed2-4' },         // census address only: a tailnet path -> the front with the path
  { node: k('6'), endpoint: 'wss://seat6.example.org' },                          // its own direct origin (ws form)
  { node: k('8'), endpoint: 'wss://seat-host.tail0000aa.ts.net' },                // a tailnet origin whose public route is an origin
  { node: k('9'), endpoint: '' },                                                 // no address at all
];

test('#5827 the page defines the hosted committee rule', () => {
  assert.ok(hosted, 'index.html defines handoffCommitteeHosted');
});

test('#5827 a non-Next-Block hosted client is never handed an endpoint with a path', () => {
  const c = hosted(ranks, publicOf);
  for (const x of c) {
    const u = new URL(x.endpoint.replace(/^ws(s?):/i, 'http$1:'));
    assert.ok(u.pathname === '/' || u.pathname === '', `${x.endpoint} names no path`);
  }
  assert.deepEqual(c, [
    { node: k('2'), endpoint: 'https://seat2.example.org' },
    { node: k('6'), endpoint: 'wss://seat6.example.org' },
    { node: k('8'), endpoint: 'wss://front.example.org' },
  ], 'verified and direct origins kept in rank order, the path member and the member without an address left out');
});

test('#5827 the hoster stays in the handed committee (a hoster always has an origin of its own)', () => {
  const c = hosted(ranks, publicOf);
  const h = handoffMake({ roundId: 'ab'.repeat(32), entryId: 'cd'.repeat(32), gameId: 'cc'.repeat(32), clientHash: 'f3'.repeat(32), sessionKeyPkcs8: '00'.repeat(48),
    committee: c, name: 'p', hoster: { node: k('2'), rank: 1 }, expiresMs: Date.now() + 60000, back: 'https://seat2.example.org/site/' });
  assert.equal(handoffCheck(h).ok, true, 'a handoff a hosted client takes');
});

test('#5827 without a public-route function the endpoints are judged as they are', () => {
  assert.deepEqual(hosted(ranks, null).map((x) => x.node), [k('2'), k('6'), k('8')]);
});

test('#5827 the lobby hands non-Next-Block clients through handoffCommitteeHosted', () => {
  assert.match(html, /const handed = isNextBlock \? handoffCommitteeWithDoors\(hosters, o\.committee, 16\) : handoffCommitteeHosted\(hosters, window\.ARENA_PUBLIC_ENDPOINT \|\| null\);/);
});
