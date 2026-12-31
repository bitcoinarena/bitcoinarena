// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8110: the address of a round that was sent out already: never with the hand-over
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAgainUrl } from '../src/open-again.js';

const RID = 'ab'.repeat(32);

test('#8110 the address of a round opened again: /play/<round>, no fragment, no query', () => {
  const u = openAgainUrl('https://n1.example', RID);
  assert.equal(u, `https://n1.example/play/${RID}`);
  const p = new URL(u); assert.equal(p.hash, ''); assert.equal(p.search, ''); assert.ok(!u.includes('#') && !u.includes('?'));
  assert.equal(openAgainUrl('https://n1.example/', RID), u, 'a trailing slash makes no double one');
  assert.equal(openAgainUrl('https://n1.example:8443', RID), `https://n1.example:8443/play/${RID}`);
});
test('#8110 an origin of this device may be http', () => {
  for (const o of ['http://localhost:8080', 'http://127.0.0.1:9000', 'http://[::1]:7000', 'http://seat.localhost:5000']) assert.equal(openAgainUrl(o, RID), `${o}/play/${RID}`);
});
test('#8110 a round that is not 64 lower-case hex is refused', () => {
  for (const r of ['', 'ab'.repeat(31), 'ab'.repeat(33), 'AB'.repeat(32), 'zz'.repeat(32), `${RID}#x`, `${RID}?a=1`, `${RID}\n`, null, undefined, [RID]]) assert.throws(() => openAgainUrl('https://n1.example', r), `round ${JSON.stringify(r)}`);
});
test('#8110 an origin that is not https, or more than an origin, is refused', () => {
  for (const o of ['http://n1.example', 'http://localhost.example', 'http://127.0.0.1.example', 'ftp://n1.example', 'n1.example', '', null, undefined,
    'https://n1.example/site', 'https://n1.example/#arena-handoff=x', 'https://n1.example#', 'https://n1.example/?a=1', 'https://n1.example?', 'https://user@n1.example', 'javascript:alert(1)']) assert.throws(() => openAgainUrl(o, RID), `origin ${JSON.stringify(o)}`);
});
