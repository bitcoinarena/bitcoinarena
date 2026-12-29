// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4823 - wf20 f0-game-gossip-1 (audit, game-author angle): a seat fetches a game it does not host only to judge a proof (judgeGameOf, kanban #1326)
// from whatever seat lists it, installs it under <plugins>-judge and keeps it in judgeGames for good - no bound, no eviction. The game id
// comes from the proof's own contract, and a slash-start ask (slash-start-run.js check: public presig, any fee input) reaches the judge
// for a 'client' or 'table' proof of any contract. A game author who signs N games of their own and lists them on one seat makes every
// holder install, load and keep all N.
// SAFE: the games kept only to judge are bounded (here: at most 8 of 24 distinct games asked about).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { testGame } from './plugins/sign.js';
import { TALLY_CORE } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { clearHeldGames } from '../../arena-protocol/src/game-registry.js';
import { heldGames, holdManifest } from '../../arena-protocol/src/game-registry.js';
import { closeEach } from './close-each.js';

const N = 24, BOUND = 8;

test('wf20-f0-game-gossip-1: games fetched only to judge are kept without bound', { timeout: 300000 }, async () => {
  const games = Array.from({ length: N }, (_, i) => testGame({ name: `author-game-${i}`, dev: 'hostile-author', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS }));
  const a = await serve(openStore(), { plugins: games, port: 0 });
  const A = `http://127.0.0.1:${a.port}`;
  const dir = mkdtempSync(join(tmpdir(), 'wf20-judge-'));
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: dir, peers: [A] });
  try {
    let fetched = 0;
    for (const g of games) { const got = await b.judge.gameOf({ gameId: g.gameId }); if (got) fetched++; }
    let onDisk = 0; try { onDisk = readdirSync(`${dir}-judge`).filter((x) => /^[0-9a-f]{64}$/.test(x)).length; } catch { onDisk = 0; }
    const held = b.judge.held().length;
    console.log('  MEASURED wf20-f0-game-gossip-1:', JSON.stringify({ asked: N, fetched, judgeHeld: held, onDisk }));
    assert.ok(held <= BOUND, `the seat keeps ${held} games fetched only to judge (of ${N} a hostile author listed): no bound`);
    assert.ok(onDisk <= BOUND, `the seat keeps ${onDisk} judged packages on disk: no bound`);
    // kanban #4823: every game was still judged, and one evicted is fetched again when a proof names it later
    assert.equal(fetched, N, 'each game asked about was fetched to judge');
    assert.ok(await b.judge.gameOf({ gameId: games[0].gameId }), 'an evicted game is fetched again when asked');
  } finally { await new Promise((r) => b.http.close(r)); await new Promise((r) => a.http.close(r)); }
});

// kanban #7342: A GAME FETCHED ONLY TO JUDGE LEAVES NO CLIENT FILE AND NO MANIFEST BEHIND.
{
const N = 20, BOUND = 8, CLIENT_BYTES = 65536;

async function judged(run) {
  const src = mkdtempSync(join(tmpdir(), 'a22-g6s7-src-'));
  const games = Array.from({ length: N }, (_, i) => {
    const html = Buffer.from(`<!doctype html><title>${i}</title>${String(i % 10).repeat(CLIENT_BYTES)}`), file = join(src, `client-${i}.html`);
    writeFileSync(file, html);
    const g = testGame({ name: `author-game-${i}`, dev: 'hostile-author', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS,
      clients: [createHash('sha256').update(html).digest()] });
    return { ...g, clientUrls: [pathToFileURL(file).href] };
  });
  const open = [];
  let failed = false;
  try {
    const a = await serve(openStore(), { plugins: games, port: 0 }); open.push(a);
    const dir = mkdtempSync(join(tmpdir(), 'a22-g6s7-plugins-'));
    const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: dir, peers: [`http://127.0.0.1:${a.port}`] }); open.push(b);
    clearHeldGames();   // the serving seat is in this process too: what it holds is not counted, only what judging adds
    let fetched = 0;
    for (const g of games) if (await b.judge.gameOf({ gameId: g.gameId })) fetched++;
    assert.equal(fetched, N, 'fixture: every game asked about was fetched to judge');
    assert.ok(b.judge.held().length <= BOUND, 'control: the #4823 bound on the entries holds');
    const at = `${dir}-judge`;
    assert.ok(readdirSync(at).filter((x) => /^[0-9a-f]{64}$/.test(x)).length <= BOUND, 'control: the #4823 bound on the game directories holds');
    run({ at });
  } catch (e) { failed = true; throw e; } finally { await closeEach(open.map((s) => () => s.close()), failed); }
}

test('a22 longrun-hosting-1a: the client files of games fetched only to judge a proof do not pile up on disk', { timeout: 120000 }, async () => {
  await judged(({ at }) => {
    const store = join(at, 'clients');
    let files = []; try { files = readdirSync(store); } catch { files = []; }
    const bytes = files.reduce((t, f) => t + statSync(join(store, f)).size, 0);
    console.log('  FACTS 1a:', JSON.stringify({ judged: N, clientFilesLeft: files.length, bytes }));
    assert.ok(files.length <= BOUND, `${files.length} client files (${bytes} bytes) of ${N} judged games are left on disk, for the ${BOUND} games kept`);
  });
});

test('a22 longrun-hosting-1b: the manifests of games fetched only to judge a proof do not pile up in memory', { timeout: 120000 }, async () => {
  await judged(() => {
    const held = heldGames().length;
    console.log('  FACTS 1b:', JSON.stringify({ judged: N, manifestsHeld: held }));
    assert.ok(held <= BOUND, `${held} manifests of ${N} judged games are held for the life of the process, for the ${BOUND} games kept`);
  });
});

// WHAT MUST STAY: the game the seat hosts itself is never touched, also when a proof of it is judged; a manifest the seat held before judging
// stays held; and what a judge is handed is still the game's core and manifest
test('judging never releases a game the seat hosts, nor a manifest it held before; a judged game still has its core and manifest', { timeout: 120000 }, async () => {
  const src = mkdtempSync(join(tmpdir(), 'a22-g6s7-keep-'));
  const games = Array.from({ length: N }, (_, i) => {
    const html = Buffer.from(`<!doctype html><title>${i}</title>`), file = join(src, `client-${i}.html`);
    writeFileSync(file, html);
    return { ...testGame({ name: `kept-game-${i}`, dev: 'hostile-author', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS,
      clients: [createHash('sha256').update(html).digest()] }), clientUrls: [pathToFileURL(file).href] };
  });
  const open = [];
  let failed = false;
  try {
    const a = await serve(openStore(), { plugins: games, port: 0 }); open.push(a);
    clearHeldGames();
    const dir = mkdtempSync(join(tmpdir(), 'a22-g6s7-keep-plugins-'));
    const b = await serve(openStore(), { plugins: [games[0]], port: 0, pluginsDir: dir, peers: [`http://127.0.0.1:${a.port}`] }); open.push(b);
    holdManifest(games[1].manifest);
    const hex = (g) => Buffer.from(g.gameId).toString('hex');
    for (const g of [...games, ...games]) {
      const got = await b.judge.gameOf({ gameId: g.gameId });
      const entry = got.get(hex(g));
      assert.equal(entry.cores.size, 1); assert.equal(entry.manifest.gameName, g.manifest.gameName);
    }
    const held = new Set(heldGames().map((e) => e.id));
    assert.ok(held.has(hex(games[0])), 'the hosted game\'s manifest stays held');
    assert.ok(held.has(hex(games[1])), 'a manifest held before judging stays held');
    for (const id of b.judge.held()) assert.ok(held.has(id), 'a kept game\'s manifest is held while it is kept');
    assert.ok(held.size <= BOUND + 2, `${held.size} held`);
    assert.ok(!b.judge.held().includes(hex(games[0])), 'a hosted game is not one of the judged');
    assert.ok(!readdirSync(`${dir}-judge`).includes('clients'), 'no client file is written for a judged game');
  } catch (e) { failed = true; throw e; } finally { await closeEach(open.map((s) => () => s.close()), failed); }
});
}
