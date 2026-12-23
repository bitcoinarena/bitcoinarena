#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE PROTOCOL BUMP GATE (kanban #5113, prevention after 2026-12-14: the network moved to 41 and Orange Pill Run v2/v3's rounds were written at
 * 41, which the clients their manifests pin cannot read). Run in the release checklist (tools/release/README.md, CI's release test job) and
 * before every seat roll: it enumerates every game version the seats host - the ARENA_APPS modules a seat is started with, and the packages in
 * its plugins dir - and for each one reads the version its rounds would be created at, max(its manifest's floor, min(the network's newest, the
 * most its pinned client reads)), and puts that to the client itself (src/client-reads.js, the seats' own check of #5110). It FAILS (exit 1) when
 *   - the newest version of a game cannot read the version its rounds would be created at (a bump left it without a readable version), or
 *   - the newest version's client is past a limit on its version lists (client-reads.js, kanban #6147), so no seat reads it, or
 *   - apps.lock.json's protocolMost for a version says another most than its pinned client reads (the hand-kept pin drifted).
 * An older version of a game is reported, not failed (the duty posts only a family's newest). A game with no hosted client, or one whose
 * client names no list, is said and passed.
 *
 *   node tools/client-reads-gate.mjs [--apps <module,module,...>] [--plugins <dir>] [--network <version>] [--json]
 *     --apps     the ARENA_APPS a seat runs with (default: $ARENA_APPS, else every packages/<app>/plugin/*.js of this tree that exports GAME)
 *     --plugins  a seat's installed packages (<db>.plugins), loaded and checked as the seat loads them
 *     --network  the newest version in force (default: this build's newest, max SUPPORTED_PROTOCOL_VERSIONS)
 */
import { readdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { clientRangeOf, clientReadsRound, rangeText } from '../src/client-reads.js';
import { protocolMostOf } from '../src/game-protocol-most.js';
import { SUPPORTED_PROTOCOL_VERSIONS, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const hex = (b) => (b instanceof Uint8Array ? Buffer.from(b).toString('hex') : String(b || ''));

/** Every packages/<app>/plugin/*.js of `root` (sorted), the modules a seat would be handed with ARENA_APPS. */
export function treeAppModules(root = ROOT) {
  const out = [];
  for (const p of readdirSync(join(root, 'packages'))) {
    const d = join(root, 'packages', p, 'plugin');
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).sort()) if (f.endsWith('.js')) out.push(join(d, f));
  }
  return out;
}

/** The game registrations of `modules` (each one's GAME; a module without one is skipped) and of `pluginsDir`. */
export async function registrationsOf({ modules = [], pluginsDir = null } = {}) {
  const regs = [], skipped = [];
  for (const at of modules) {
    let m; try { m = await import(pathToFileURL(resolve(at)).href); } catch (e) { skipped.push({ at, why: e.message }); continue; }
    if (m && m.GAME && m.GAME.manifest) regs.push({ ...m.GAME, from: at });
  }
  if (pluginsDir) {
    const { loadInstalled } = await import('../src/plugin-package.js');
    const { verifyEd25519 } = await import('../src/ed25519.js');
    const got = await loadInstalled(pluginsDir, { verify: verifyEd25519, load: false });
    for (const r of got.registrations) regs.push({ ...r, from: pluginsDir });
    for (const r of got.refused) skipped.push({ at: r.dir, why: r.why });
  }
  // one per game id: the first source wins, as a seat hosts them (main.js)
  const seen = new Set();
  return { regs: regs.filter((r) => { const k = hex(r.gameId) || `${r.manifest.gameName}@${r.manifest.version}`; if (seen.has(k)) return false; seen.add(k); return true; }), skipped };
}

/**
 * THE GATE over `regs` at network version `network`. -> { ok, rows: [{ game, version, newest, client, reads, most, pin, creation, ok, level, why }] }
 * level 'fail' (newest version unreadable, or the pin drifted), 'warn' (an older version unreadable), 'pass', 'skip'.
 */
export function gate(regs, { network = Math.max(...SUPPORTED_PROTOCOL_VERSIONS) } = {}) {
  const newest = new Map();
  for (const r of regs) { const k = `${r.manifest.gameName}|${hex(r.manifest.gameDevPubkey)}`; newest.set(k, Math.max(newest.get(k) ?? -1, Number(r.manifest.version))); }
  const rows = [];
  for (const r of regs) {
    const m = r.manifest, isNewest = newest.get(`${m.gameName}|${hex(m.gameDevPubkey)}`) === Number(m.version);
    const row = { game: m.gameName, version: Number(m.version), newest: isNewest };
    const range = clientRangeOf(r);
    const required = Math.max(Number(m.requiredProtocolVersion || 0));
    const pin = Number.isInteger(m.maxProtocolVersion) ? null : protocolMostOf(m);
    if (range.refused) {
      rows.push({ ...row, client: range.client.slice(0, 8), level: isNewest ? 'fail' : 'warn', ok: !isNewest, why: range.why });
      continue;
    }
    if (!range.known) {
      rows.push({ ...row, client: range.client, level: 'skip', ok: true, why: range.client ? range.why : 'no hosted client (its rounds below 40 are played in the frontend)' });
      continue;
    }
    const most = range.most;
    // A PIN BELOW WHAT THE CLIENT READS IS AN INTENDED CAP (spec ruling #5234 comment 15569 (a), kanban #5254): rounds are created at most at
    // the pin; only a pin ABOVE what the pinned client reads is a drift and fails
    const capped = Number.isInteger(pin) && pin < most ? pin : most;
    const creation = Math.max(required, Math.min(network, Number.isInteger(m.maxProtocolVersion) ? Math.min(m.maxProtocolVersion, capped) : capped));
    const reads = clientReadsRound(r, { protocolVersion: creation });
    Object.assign(row, { client: range.client.slice(0, 8), reads: rangeText(range.versions), most, pin, required, creation });
    if (creation < TWO_ZERO_VERSION) { rows.push({ ...row, level: 'skip', ok: true, why: `created at ${creation}: played in the frontend` }); continue; }
    if (Number.isInteger(pin) && pin > most) { rows.push({ ...row, level: 'fail', ok: false, why: `apps.lock.json protocolMost says ${pin}, the pinned client ${row.client} reads up to ${most}` }); continue; }
    if (!reads.ok) {
      rows.push({ ...row, level: isNewest ? 'fail' : 'warn', ok: !isNewest,
        why: `its rounds would be created at ${creation} (floor ${required}, network ${network}, client most ${most}) and ${reads.why}` });
      continue;
    }
    rows.push({ ...row, level: 'pass', ok: true, why: `created at ${creation}, client ${row.client} reads it` });
  }
  return { ok: rows.every((x) => x.ok), network, rows };
}

async function main(argv) {
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const apps = arg('--apps') || process.env.ARENA_APPS || '';
  const modules = apps ? apps.split(',').map((x) => x.trim()).filter(Boolean) : treeAppModules();
  const network = arg('--network') ? Number(arg('--network')) : undefined;
  const { regs, skipped } = await registrationsOf({ modules, pluginsDir: arg('--plugins') });
  const r = gate(regs, network === undefined ? {} : { network });
  if (argv.includes('--json')) console.log(JSON.stringify({ ...r, skipped }, null, 1));
  else {
    for (const x of r.rows) console.log(`#5113 ${x.level.toUpperCase().padEnd(4)} ${x.game}@${x.version}${x.newest ? '' : ' (older)'}: ${x.why}${x.reads ? ` [reads ${x.reads}]` : ''}`);
    for (const s of skipped) console.log(`#5113 NOTE ${s.at}: not loaded (${String(s.why).slice(0, 120)})`);
    console.log(`#5113 ${r.ok ? 'GATE PASS' : 'GATE FAIL'}: ${r.rows.length} game version(s) at network ${r.network}, ${r.rows.filter((x) => x.level === 'fail').length} failing`);
  }
  return r.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`#5113 gate error: ${e.stack || e.message}`); process.exit(2); });
