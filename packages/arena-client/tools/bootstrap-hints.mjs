#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HINTS COMPILED INTO THE BUNDLE (spec §25A.3 item 3): read from the census at build time - stale is fine, a hint is
// trusted for nothing. `node tools/bootstrap-hints.mjs <node url>...` asks each named node's GET /bootstrap (a 1.9 seat: GET /roles),
// takes every census row it names, and writes src/bootstrap-hints-compiled.js. The spec wants at least 16 endpoints of at least 5
// operators: fewer is said, and written all the same (a build is not stopped by a small network).
import { writeFileSync } from 'node:fs';
// only public names go into the page: a tailnet (*.ts.net) or quick-tunnel (*.trycloudflare.com) address cannot be reached from a public page
const PUBLIC = (u) => { try { const h = new URL(u).hostname; return !/\.ts\.net$|\.trycloudflare\.com$/i.test(h); } catch { return false; } };
import { hintsOfAnswer, operatorKeyOf } from '../src/bootstrap.js';

const OUT = new URL('../src/bootstrap-hints-compiled.js', import.meta.url).pathname;
const MIN_ENDPOINTS = 16, MIN_OPERATORS = 5;
const from = process.argv.slice(2);
if (!from.length) { console.error('name at least one node: node tools/bootstrap-hints.mjs https://<node>'); process.exit(2); }

const hints = [];
for (const n of from) {
  for (const path of ['/bootstrap', '/roles']) {
    try {
      const r = await fetch(n.replace(/\/+$/, '') + path, { signal: AbortSignal.timeout(20000) });
      if (r.status === 404) continue;
      if (!r.ok) { console.error(`${n}${path}: ${r.status}`); break; }
      const body = await r.json();
      for (const h of hintsOfAnswer({ nodes: (body.nodes || []) }, {})) if (PUBLIC(h.endpoint) && !hints.some((x) => x.endpoint === h.endpoint)) hints.push(h);
      console.error(`${n}${path}: ${(body.nodes || []).length} census rows${body.censusHeight ? ` at ${body.censusHeight}` : ''}`);
      break;
    } catch (e) { console.error(`${n}${path}: ${e.message}`); break; }
  }
}
const operators = new Set(hints.map(operatorKeyOf)).size;
if (hints.length < MIN_ENDPOINTS || operators < MIN_OPERATORS) console.error(`below the spec's floor: ${hints.length} endpoints of ${operators} operators (wanted ${MIN_ENDPOINTS} of ${MIN_OPERATORS})`);
const at = new Date().toISOString().slice(0, 10);
writeFileSync(OUT, `// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WRITTEN BY tools/bootstrap-hints.mjs (spec §25A.3 item 3) on ${at} from the census of ${from.length} node(s): ${hints.length} endpoints,
// ${operators} operators. Hints only - trusted for nothing; the page checks every census itself.
export const BOOTSTRAP_HINTS_AT = '${at}';
export const BOOTSTRAP_HINTS = Object.freeze(${JSON.stringify(hints.map((h) => ({ endpoint: h.endpoint, node: h.node, operator: h.operator })), null, 1)});
`);
console.error(`wrote ${OUT}: ${hints.length} endpoints, ${operators} operators`);
