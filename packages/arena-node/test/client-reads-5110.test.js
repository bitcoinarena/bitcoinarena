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
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';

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
  assert.equal('refused' in kept[0], false, 'held for its version, not past a limit');
});

test('#6147 the gate keeps the refused mark of a client past a limit', () => {
  const gid = new Uint8Array(32).fill(3);
  const hosted = new Map([[Buffer.from(gid).toString('hex'), entry('hostile', 1, [`SUPPORTED_PROTOCOL_VERSIONS=Object.freeze([${'40,'.repeat(2000)}])`])]]);
  const gate = clientGate({ hosted, idOf: (c) => c.id, log: () => {} });
  gate.refusal({ id: '04a7a92e'.padEnd(64, '0'), gameId: gid, protocolVersion: 41 });
  assert.equal(gate.refusals()[0].refused, true);
});

test('#5110 every seat path goes through the gate: offerRefusal (list, entry, lock, POST /round) and the grid door', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(src, /const offerRefusal = \(contract, \{ held = false \} = \{\}\) => \(held \? null : clientRefusal\(contract\)\)/);
  assert.match(src, /if \(persist \|\| published\) \{ const why = clientRefusal\(seriesRound\(t, 0\)\);/);
  assert.match(src, /clientRefusals: clientGateOf\.refusals\(\)/);
  assert.equal((src.match(/gameMost = f\.ok \? gameMostOf\(f\.plugin\) : null/g) || []).length, 2, 'the version floor takes the client\'s own most');
});

// kanban #6147: the script is a game author's and is read on the seat's main thread. A new regex per listed name and an unbounded search for
// each list's "]" held it 21 s on a 256 KiB script; past a limit a list is now refused by name, and the round with it
const OPEN = 'SUPPORTED_PROTOCOL_VERSIONS=Object.freeze([';
const script = (s) => supportedOfScript(Buffer.from(s, 'latin1'));
const refusedFor = (s) => script(s)?.refused;

test('#6147 the two hostile scripts of the card are refused at once, and so is the round', () => {
  let names = OPEN;
  for (let i = 0; names.length < 131072; i++) names += `a${i},`;
  for (const [what, text, why] of [['unresolved names', `${names}])`, /list is longer than 4096 bytes/], ['unclosed lists', OPEN.repeat(6000), /list is longer than 4096 bytes/]]) {
    const e = entry('hostile', 1, [lib(UP_TO_40), text]);
    const t = performance.now();
    const r = clientReadsRound(e, { protocolVersion: 40 });
    const ms = performance.now() - t;
    assert.equal(r.ok, false, `${what}: a version the library reads is refused too`);
    assert.equal(r.refused, true);
    assert.match(r.why, /^hostile@1's pinned client is not read: script [0-9a-f]{8} of client [0-9a-f]{8}: /);
    assert.match(r.why, why);
    assert.ok(ms < 1000, `${what}: ${ms.toFixed(0)} ms`);
    assert.equal(clientReadsRound(e, { protocolVersion: 39 }).ok, true, 'below 40: played in the frontend');
  }
});

test('#6147 the limit of one list\'s length: 4096 bytes through its ")", a byte more is refused; a short unclosed one is no list', () => {
  const list = (bytes) => `${OPEN}${'40,'.padEnd(bytes - 2, ' ')}])`;
  assert.deepEqual([...script(list(4096))], [40]);
  assert.match(refusedFor(list(4097)), /longer than 4096 bytes/);
  assert.match(refusedFor(`${OPEN}40]${' '.repeat(5000)})`), /longer than 4096 bytes/, 'the ")" counts');
  assert.equal(script(`${OPEN}40,41`), null);
  assert.equal(script(`${OPEN}40]; ${'x'.repeat(5000)}`), null, 'closed, but no ")": not a list');
  assert.deepEqual([...script(`${OPEN}40]; ${OPEN}41])`)], [41]);
});

test('#6147 the limits of one script\'s lists: 16 of them, 8 constants', () => {
  assert.deepEqual([...script(`${OPEN}40])\n`.repeat(16))], [40]);
  assert.match(refusedFor(`${OPEN}40])\n`.repeat(17)), /more than 16 SUPPORTED_PROTOCOL_VERSIONS lists/);
  const named = (n) => Array.from({ length: n }, (_, i) => `const V${i} = ${i};`).join('') + `${OPEN}${Array.from({ length: n }, (_, i) => `V${i}`)}])`;
  assert.equal(script(named(8)).size, 8);
  assert.match(refusedFor(named(9)), /name more than 8 constants/);
});

test('#6147 names are resolved as before: the first declaration wins, "$" names, one name the start of another, an undeclared one left out', () => {
  const text = `var $a = 7;let V=40; const V_2 = 41, x = 0; const V = 99; const $$ = 3;${OPEN}V_2, V, $a, $$, nowhere, 2])`;
  assert.deepEqual([...script(text)].sort((a, b) => a - b), [2, 3, 7, 40, 41]);
});

test('#6147 an honest client with room to grow: a list of 500 versions in a script of 8 MiB is read', () => {
  const versions = Array.from({ length: 500 }, (_, i) => i + 1);
  assert.equal(script(lib(['PROTOCOL_VERSION', ...versions.slice(1)]) + ' '.repeat(8 * 1048576)).size, 500);
});

test('#6147 the byte limit is per client: every script that names the list counts, together at most 12 MiB', () => {
  const big = (tag, text) => `${text}//${tag}${' '.repeat(7 * 1048576)}`;
  const one = entry('big', 1, [big('a', lib(UP_TO_40))]);
  assert.equal(clientReadsRound(one, { protocolVersion: 40 }).ok, true);
  for (const second of [lib(UP_TO_40), '// SUPPORTED_PROTOCOL_VERSIONS, no list here']) {
    const two = entry('big', 2, [big('a', lib(UP_TO_40)), big('b', second)]);
    assert.match(clientReadsRound(two, { protocolVersion: 40 }).why, /are more than 12582912 bytes together/);
  }
  const unnamed = entry('art', 1, [big('a', lib(UP_TO_40)), big('b', 'x'), big('c', 'y')]);
  assert.equal(clientReadsRound(unnamed, { protocolVersion: 40 }).ok, true, 'files that do not name the list do not count');
});

test('#6147 an asset is queued once: 40 scripts that each name all before them are 40 entries, and each list still binds', () => {
  const scripts = [lib(UP_TO_40)];
  for (let i = 1; i < 40; i++) scripts.push(`${scripts.map((s) => `"/asset/${sha(Buffer.from(s))}"`).join()};\n${lib(UP_TO_41)}`);
  const r = clientRangeOf(entry('mesh', 1, scripts.reverse()));
  assert.equal(r.queued, 40);
  assert.equal(r.from.length, 40);
  assert.equal(r.most, 40, 'the one script that reads to 40 is reached');
});

// kanban #7142: A SCRIPT WITH A VERY LONG VERSION LIST is read once, refused, and nothing throws.
{
const sha = (b) => createHash('sha256').update(b).digest('hex');
const GID = new Uint8Array(32).fill(7);
// a game entry as a seat holds it (as client-reads-5110.test.js builds one); `reads` counts how often its client is read for a range
function entry(name, list) {
  const dir = mkdtempSync(join(tmpdir(), 'a22-g6s1x0-1-'));
  const js = Buffer.from(`const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([${list.join(',')}]);\n`);
  writeFileSync(join(dir, 'a.js'), js);
  const html = Buffer.from(`<!doctype html><title>${name}</title><script src="/asset/${sha(js)}"></script>`);
  writeFileSync(join(dir, 'client.html'), html);
  const count = { reads: 0 }, urls = [pathToFileURL(join(dir, 'client.html')).href];
  const e = { manifest: { gameName: name, version: 1, clients: [fromHex(sha(html))] }, assets: [{ url: pathToFileURL(join(dir, 'a.js')).href, type: 'js', hash: sha(js) }],
    get clientUrls() { count.reads++; return urls; } };
  return { e, count, bytes: js.length };
}
const upTo40 = Array.from({ length: 40 }, (_, i) => i + 1);
const many = (n) => [...upTo40, ...Array.from({ length: n }, (_, i) => 1000000 + i)];
const gateOf = (e) => clientGate({ hosted: new Map([[Buffer.from(GID).toString('hex'), e]]), idOf: (c) => c.id, log: () => {} });
const round = (i, v) => ({ id: i.toString(16).padStart(64, '0'), gameId: GID, protocolVersion: v });

test('control: a client reading 1..40 is read once for 20 rounds, and a round of 41 is refused', () => {
  const { e, count } = entry('honest', upTo40), gate = gateOf(e);
  for (let i = 0; i < 20; i++) assert.match(String(gate.refusal(round(i, 41))), /cannot read protocol 41/);
  assert.equal(count.reads, 1);
  assert.equal(gameMostOf(e), 40);
});

test('a client with a very long version list is read once too, not at every ask', () => {
  const { e, count, bytes } = entry('hostile', many(400000)), gate = gateOf(e);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) gate.refusal(round(i, 41));
  const ms = performance.now() - t0;
  console.log(`  [measured] ${bytes} bytes of script: 20 asks read the client ${count.reads} times, ${Math.round(ms)} ms on the calling thread`);
  assert.equal(count.reads, 1, `the seat read and scanned the client ${count.reads} times for 20 asks (${Math.round(ms)} ms of its thread)`);
});

test('a round of a version that long list does not name is refused (#5110)', () => {
  const { e } = entry('hostile', many(400000));
  // such a list is past MAX_LIST_BYTES (kanban #6147), so the refusal names that
  assert.match(String(gateOf(e).refusal(round(1, 41))), /pinned client is not read: .*list is longer than 4096 bytes/, 'the gate let a round pass that its game\'s client cannot read');
});

test('gameMostOf (the version floor of POST /round and of the grid door) does not throw on it', () => {
  const { e } = entry('hostile', many(400000));
  assert.doesNotThrow(() => gameMostOf(e));
});

test('only versions this build knows are kept, the highest of them found: a round of one the client names is read as before', () => {
  const { e } = entry('newer', [...upTo40, 41, 42, 44, 500]), gate = gateOf(e);
  assert.equal(gate.refusal(round(1, 41)), null);
  assert.equal(gate.refusal(round(2, 42)), null);
  assert.equal(gameMostOf(e), 42);
  const r = clientRangeOf(e);
  assert.deepEqual([r.known, r.most, r.from[0].most, r.versions.includes(44), r.versions.includes(500)], [true, 42, 42, false, false]);
  assert.deepEqual(r.versions.filter((v) => v <= 40), SUPPORTED_PROTOCOL_VERSIONS.filter((v) => v <= 40));
});

test('a client that cannot be read is { known: false }, kept like any other answer, and nothing throws', () => {
  const { e, count } = entry('broken', upTo40);
  Object.defineProperty(e, 'assets', { get() { throw new Error('the assets do not read'); } });
  const gate = gateOf(e);
  for (let i = 0; i < 20; i++) assert.equal(gate.refusal(round(i, 41)), null);
  assert.doesNotThrow(() => gameMostOf(e));
  assert.equal(count.reads, 1);
  assert.deepEqual([clientRangeOf(e).known, /could not be read: the assets do not read/.test(clientRangeOf(e).why)], [false, true]);
});
}
