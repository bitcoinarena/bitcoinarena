// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN HANDED OUT AND TAKEN (kanban #7771): its core runs from core.js, which no package could say. The entry is read off the hashed tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { GAME as OPR1 } from '../../orange-pill-run/plugin/orange-pill-run-v1.js';
import { GAME as OPR2 } from '../../orange-pill-run/plugin/orange-pill-run-v2.js';
import { GAME as OPR } from '../../orange-pill-run/plugin/orange-pill-run-v3.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { packageOf } from '../src/plugin-package.js';
import * as check from '../src/plugin-check.js';

const b64 = (s) => Buffer.from(s).toString('base64');
const tree = (entry, ...paths) => ({ entry, files: paths.map((path) => ({ path, body: b64('export const CORE = {};\n') })) });

test('#7771 a seat that does not host Orange Pill Run takes its real package from one that does, and runs core.js', async () => {
  const id = toHex(OPR.gameId), a = await serve(openStore(), { plugins: [OPR1, OPR2, OPR], port: 0 }), A = `http://127.0.0.1:${a.port}`;
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'opr-7771-')), peers: [A] });
  try {
    const r = await fetch(`${A}/plugin?game=${id}`);
    assert.equal(r.status, 200, await r.clone().text().then((t) => t.slice(0, 200)));
    const pkg = await r.json();
    assert.deepEqual(pkg.cores.map((c) => c.entry), ['core.js']);
    assert.equal(pkg.ancestors.length, 2, 'its earlier versions travel with it');
    const got = await b.judge.gameOf({ gameId: OPR.gameId });
    assert.ok(got && got.get(id), 'the judge took it');
    const [core] = [...got.get(id).cores.values()];
    assert.match(String(core.url), /\/core\.js$/);
    assert.equal((await (await fetch(`http://127.0.0.1:${b.port}/games`)).json()).games.length, 0, 'judged, not hosted');
  } finally { await b.close(); await a.close(); }
});

test('#7771 the entry a sender names is taken only when the tree itself names it', () => {
  const why = (c) => { const r = check.treeFilesOf(c); return r.ok ? null : r.why; };
  assert.equal(why(tree('core.js', 'core.js', 'level.js')), null);
  assert.equal(why(tree('adapter.js', 'adapter.js', 'level.js')), null);
  assert.match(why(tree('level.js', 'core.js', 'level.js')), /runs from its core\.js/);
  assert.match(why(tree('core.js', 'adapter.js', 'core.js')), /exactly one/);
  assert.match(why(tree('adapter.js', 'adapter.js', 'core.js')), /exactly one/);
  assert.match(why(tree('lib/core.js', 'lib/core.js', 'main.js')), /exactly one/);
  for (const bad of ['../core.js', '/core.js', './core.js']) assert.ok(why(tree(bad, 'core.js', bad)), bad);
});

test('#7771 a hosting seat whose core runs from another file hands no package out', () => {
  const [[hash, core]] = [...OPR.cores];
  assert.equal(packageOf({ ...OPR, cores: new Map([[hash, { ...core, url: new URL('index.js', core.root).href }]]) }), null);
});
