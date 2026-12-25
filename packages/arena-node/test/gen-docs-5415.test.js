// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO RESPONSE IS DROPPED FROM THE API REFERENCE (kanban #5415): gen-docs.py kept only the first endpoints.json response of each
// status, so a route that answers one status for several reasons or in several media types lost the later ones in openapi.json
// (their descriptions, and a second content type such as the JSON 409 of POST /price-cert-sign). Every response entry of
// endpoints.json must appear under its status in the committed openapi.json: its description and its content type.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const docs = new URL('../../../src/website/docs/', import.meta.url);
const E = JSON.parse(readFileSync(new URL('endpoints.json', docs), 'utf8'));
const spec = JSON.parse(readFileSync(new URL('www/api/openapi.json', docs), 'utf8'));

test('every endpoints.json response is under its status in openapi.json (description and content type)', () => {
  const seen = new Set();
  const dropped = [];
  let checked = 0;
  for (const e of E) {
    if (e.skipOpenapi) continue;
    const p = e.openapiPath || e.path;
    let m = e.method.toLowerCase();
    if (m === 'any' || m === '*') m = 'get';
    if (!['get', 'post', 'put', 'delete', 'patch', 'head'].includes(m)) continue;
    if (seen.has(p + ' ' + m)) continue; // gen-docs.py documents the first entry of a path and method
    seen.add(p + ' ' + m);
    const op = spec.paths[p]?.[m];
    assert.ok(op, `${m.toUpperCase()} ${p} is in openapi.json`);
    for (const r of e.responses || []) {
      checked++;
      const st = String(r.status ?? '200');
      const o = op.responses[st];
      const okDesc = !!o && (!r.description || o.description.includes(r.description));
      const okCt = !!o && (!r.contentType || !!(o.content && r.contentType in o.content));
      if (!okDesc || !okCt) dropped.push(`${m.toUpperCase()} ${p} ${st}${okDesc ? '' : ' description'}${okCt ? '' : ' ' + r.contentType}`);
    }
  }
  assert.ok(checked > 100, `the scan finds the responses (${checked})`);
  assert.deepEqual(dropped, [], `${dropped.length} response entries dropped from openapi.json`);
});
