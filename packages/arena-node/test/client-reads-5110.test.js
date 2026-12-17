// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// CAN THE GAME'S PINNED CLIENT READ THE ROUND (kanban #5110, prevention after 2026-12-14): Orange Pill Run v2/v3 rounds were written at protocol 41
// while the client their manifests pin reads up to 40; every seat took and listed them. A seat now reads the range off the pinned client's own
// scripts (their SUPPORTED_PROTOCOL_VERSIONS lists) and refuses, by name and with one "[client-reads] REFUSED" line, a round the client cannot read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { supportedOfScript, clientRangeOf, clientReadsRound, gameMostOf, clientGate, rangeText } from '../src/client-reads.js';
import { buildPackage, registrationOf } from '../../../tools/hosted-games/client.mjs';
import { fromHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const LOCK = JSON.parse(readFileSync(new URL('../../../apps.lock.json', import.meta.url), 'utf8'));

// a game entry as a seat holds it: its manifest names the client by hash, its client loads the scripts by hash
function entry(name, version, scripts, { inline = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'client-reads-5110-'));
  const assets = scripts.map((s, i) => { const b = Buffer.from(s); writeFileSync(join(dir, `a${i}.js`), b); return { url: pathToFileURL(join(dir, `a${i}.js`)).href, type: 'js', hash: sha(b) }; });
  const html = Buffer.from(`<!doctype html><title>${name}</title>${assets.map((a) => `<script src="/asset/${a.hash}"></script>`).join('')}${inline}`);
  writeFileSync(join(dir, 'client.html'), html);
  return { manifest: { gameName: name, version, clients: [fromHex(sha(html))] }, clientUrls: [pathToFileURL(join(dir, 'client.html')).href], assets };
}
const lib = (list) => `const PROTOCOL_VERSION = 1;\nconst SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([${list.join(', ')}]);\n`;
const UP_TO_40 = ['PROTOCOL_VERSION', 2, 3, 38, 40], UP_TO_41 = ['PROTOCOL_VERSION', 2, 3, 38, 40, 41];
const opr = (dir, version) => ({ manifest: { gameName: 'orange-pill-run', version, clients: [fromHex(JSON.parse(readFileSync(new URL(`../../orange-pill-run/${dir}/hosted.json`, import.meta.url), 'utf8')).client)] },
  ...registrationOf(new URL(`../../orange-pill-run/${dir}/`, import.meta.url).pathname) });

test('#5110 a script\'s list: names resolved from its own consts, several copies intersected, none -> null', () => {
  assert.deepEqual([...supportedOfScript(Buffer.from(lib(UP_TO_40)))].sort((a, b) => a - b), [1, 2, 3, 38, 40]);
  assert.deepEqual([...supportedOfScript(Buffer.from(lib(UP_TO_41) + lib(UP_TO_40)))].sort((a, b) => a - b), [1, 2, 3, 38, 40], 'two copies in one bundle: both must read it');
  assert.equal(supportedOfScript(Buffer.from('console.log(1)')), null);
  assert.equal(rangeText([1, 2, 3, 38, 40, 41]), '1..3, 38, 40..41');
});

test('#5110 the measured case: Orange Pill Run v1 and v2\'s pinned clients (lib 74049eb0 + game script) read 40 and not 41', () => {
  for (const [dir, v] of [['hosted', 1], ['hosted-v2', 2]]) {
    const e = opr(dir, v);
    const r = clientRangeOf(e);
    console.log(`  OPR v${v} client ${r.client.slice(0, 8)}: reads ${rangeText(r.versions)} (scripts: ${r.from.map((x) => `${x.asset.slice(0, 8)}->${x.most}`).join(', ')})`);
    assert.equal(r.known, true);
    assert.equal(r.most, 40, 'the client library\'s list ends at 40; the game script\'s 41 does not lift it');
    const no = clientReadsRound(e, { protocolVersion: 41 });
    assert.equal(no.ok, false);
    assert.match(no.why, new RegExp(`orange-pill-run@${v}'s pinned client ${r.client.slice(0, 8)} cannot read protocol 41 \\(it reads .*40\\)`));
    assert.equal(clientReadsRound(e, { protocolVersion: 40 }).ok, true);
    assert.equal(clientReadsRound(e, { protocolVersion: 39 }).ok, true, 'below 40: played in the frontend, not by this client');
    assert.equal(gameMostOf(e), 40);
  }
});

// kanban #5132: the clients this tree builds are Rock Paper Scissors v19 and Up or Down v31, on the library with #5124's rule (reads up to 41);
// each version's rounds stay where its previous version's were (RPS 40, Up or Down 41), so a pin is at most what the client reads
test('#5110 the hosted clients built from this tree read what apps.lock protocolMost pins them at (RPS v19 40, Up or Down v31 41)', () => {
  for (const [game, pins] of [['rock-paper-scissors', ['rock-paper-scissors@19']], ['btc-updown-15m', ['btc-updown-15m@31']]]) {
    const out = mkdtempSync(join(tmpdir(), `client-reads-5110-${game}-`));
    const p = buildPackage(game, out);
    const e = { manifest: { gameName: game, version: 0, clients: [fromHex(p.client)] }, ...registrationOf(out) };
    const r = clientRangeOf(e);
    console.log(`  ${game} client ${p.client.slice(0, 8)}: reads up to ${r.most}; apps.lock ${pins.map((k) => `${k}=${LOCK.protocolMost[k]}`).join(' ')}`);
    for (const k of pins) assert.ok(Number.isInteger(LOCK.protocolMost[k]) && r.most >= LOCK.protocolMost[k], `${k}: the pinned client reads up to ${r.most}, apps.lock says ${LOCK.protocolMost[k]}`);
  }
});

test('#5110 a client that names no list is unknown and not refused; a client whose every script reads 41 takes 41', () => {
  const none = entry('plain', 1, ['console.log("no list")']);
  const u = clientReadsRound(none, { protocolVersion: 41 });
  assert.equal(u.ok, true); assert.equal(u.unknown, true);
  const both = entry('both', 1, [lib(UP_TO_41), lib(UP_TO_41)]);
  assert.equal(clientReadsRound(both, { protocolVersion: 41 }).ok, true);
  const mixed = entry('mixed', 1, [lib(UP_TO_41), lib(UP_TO_40)]);
  assert.equal(clientReadsRound(mixed, { protocolVersion: 41 }).ok, false, 'one script that cannot read it is enough');
  const inline = entry('inline', 1, [lib(UP_TO_41)], { inline: `<script>${lib(UP_TO_40)}</script>` });
  assert.equal(clientReadsRound(inline, { protocolVersion: 41 }).ok, false, 'the client file\'s own inline script counts too');
  assert.equal(clientReadsRound(null, { protocolVersion: 41 }).ok, true, 'a game this seat does not host: nothing to say here');
});

test('#5110 the seat\'s gate: refused by name, one REFUSED line per round, kept for GET /duty', () => {
  const e = entry('orange-pill-run', 3, [lib(UP_TO_40)]);
  const gid = new Uint8Array(32).fill(3);
  const hosted = new Map([[Buffer.from(gid).toString('hex'), e]]);
  const lines = [];
  const gate = clientGate({ hosted, idOf: (c) => c.id, log: (l) => lines.push(l), now: () => 1797206400000 });
  const c41 = { id: '04a7a92e'.padEnd(64, '0'), gameId: gid, protocolVersion: 41 };
  const c40 = { id: 'cc04af9e'.padEnd(64, '0'), gameId: gid, protocolVersion: 40 };
  assert.match(String(gate.refusal(c41)), /orange-pill-run@3's pinned client [0-9a-f]{8} cannot read protocol 41/);
  assert.match(String(gate.refusal(c41)), /cannot read protocol 41/, 'asked again: refused again');
  assert.equal(gate.refusal(c40), null);
  assert.equal(gate.refusal({ ...c41, gameId: new Uint8Array(32).fill(4) }), null, 'another game, not hosted: not this gate\'s');
  assert.equal(lines.length, 1, 'said once per round');
  assert.match(lines[0], /^\[client-reads\] REFUSED round 04a7a92e00000000: /);
  const kept = gate.refusals();
  assert.equal(kept.length, 1);
  assert.deepEqual({ round: kept[0].round, game: kept[0].game, protocol: kept[0].protocol, most: kept[0].most }, { round: c41.id, game: 'orange-pill-run@3', protocol: 41, most: 40 });
});

test('#5110 every seat path goes through the gate: offerRefusal (list, entry, lock, POST /round) and the grid door', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(src, /const offerRefusal = \(contract, \{ held = false \} = \{\}\) => \(held \? null : clientRefusal\(contract\)\)/);
  assert.match(src, /if \(persist \|\| published\) \{ const why = clientRefusal\(seriesRound\(t, 0\)\);/);
  assert.match(src, /clientRefusals: clientGateOf\.refusals\(\)/);
  assert.equal((src.match(/gameMost = f\.ok \? gameMostOf\(f\.plugin\) : null/g) || []).length, 2, 'the version floor takes the client\'s own most');
});
