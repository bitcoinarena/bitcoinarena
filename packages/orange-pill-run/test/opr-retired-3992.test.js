// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3992 (#3926 step 7, spec §25A.8): THE ORANGE PILL RUN ROUND SERVICE ENDS on the 2.0 line - /api/opr with its invoices and payouts, and
// the login page's ARENA_OPR.pay / signHttpAuth bridge. The site and stage Workers answer 410 on /api/opr/* (whatever their secrets say), the
// login page carries no bridge, no in-frame start, no tile fed by the service and no link to its admin page, and the service's process does
// not start from this tree. The game is played as a game of the network (#3991: its hosted client; part 1: the login page's day entry).
// (The Workers' old forwarding tests are in test/retired-3992/.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');

test('#3992 the site and stage Workers answer 410 on /api/opr/*, with the reason, and pass nothing on', async () => {
  const realFetch = globalThis.fetch, seen = [];
  globalThis.fetch = async (u) => { seen.push(String(u && u.url ? u.url : u)); return new Response('{"ok":true}', { status: 200 }); };
  try {
    const env = { OPR_ORIGIN: 'http://opr.internal', OPR_WORKER_KEY: 'wk' };
    for (const [file, host] of [['src/website/worker.js', 'https://bitcoinarena.io'], ['src/website-stage/worker.js', 'https://testnet-stage.bitcoinarena.io']]) {
      const worker = (await import(new URL(file, ROOT).href)).default;
      for (const [method, path] of [['GET', '/api/opr/round'], ['POST', '/api/opr/attempt'], ['OPTIONS', '/api/opr/submit'], ['GET', '/api/opr/admin/lists?round=x'], ['GET', '/api/opr']]) {
        const r = await worker.fetch(new Request(host + path, { method, ...(method === 'POST' ? { body: '{}' } : {}), headers: { origin: 'https://testnet.bitcoinarena.io' } }), env, null);
        assert.equal(r.status, 410, `${file} ${method} ${path}`);
        const j = await r.json();
        assert.equal(j.ok, false); assert.match(j.why, /game of the network/);
        assert.equal(r.headers.get('access-control-allow-origin'), null, 'no page of ours calls it');
      }
    }
    assert.deepEqual(seen.filter((u) => /opr/.test(u)), [], 'nothing is passed on to the service');
    // the stage's short address still opens the page on the game (now the network's)
    const stage = (await import(new URL('src/website-stage/worker.js', ROOT).href)).default;
    const go = await stage.fetch(new Request('https://testnet-stage.bitcoinarena.io/orange-pill-run'), env, null);
    assert.equal(go.status, 302); assert.equal(go.headers.get('location'), 'https://testnet-stage.bitcoinarena.io/?game=orange-pill-run');
  } finally { globalThis.fetch = realFetch; }
});

test('#3992 the login page has no bridge to the service: no ARENA_OPR (pay, signHttpAuth), no in-frame start, no service tile, no admin link', () => {
  const html = read('src/arena-ui/index.html');
  for (const gone of ['window.ARENA_OPR = {', 'signHttpAuth', 'ARENA_OPR_START', 'ARENA_OPR_PAGE', 'ARENA_OPR_BASE', '/api/opr', 'legacy/games/orange-pill-run',
    'Orange Pill Run admin', 'games/orange-pill-run/admin.html', "'opr-identity'", 'data-game="orange-pill-run"'])
    assert.equal(html.includes(gone), false, `the page still carries ${gone}`);
  assert.match(html, /THE ORANGE PILL RUN IS A GAME OF THE NETWORK \(kanban #3992/);
});

test('#3992 the service\'s process does not start from a 2.0 tree', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('packages/orange-pill-run/server/opr-server.mjs', ROOT))],
    { env: { ...process.env, OPR_DB: '/nonexistent/opr-3992.db', OPR_PORT: '9' }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /retired on the 2\.0 line \(kanban #3992\)/);
});
