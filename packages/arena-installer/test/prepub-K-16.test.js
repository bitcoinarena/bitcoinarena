// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Prepub K-16 (kanban #4872): a release key holder no longer signs whatever CI drafted - sign-part.mjs signs a SHA256SUMS only
// against his own rebuild (--rebuilt <dir>), every archive line equal; with a threshold of 2 keys every release has 2 independent
// rebuilds. And the nightly compatibility job that holds the products' secrets cannot write to the repository: the results are
// published from a separate job that holds no secret. The keys here are made by the test (never a real release key).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SIGN = join(ROOT, 'tools/release/sign-part.mjs');
const H = (c) => c.repeat(64);
const A1 = 'bitcoin-arena-node-1.0.0-linux-x64.tar.gz', A2 = 'bitcoin-arena-node-1.0.0-windows-x64.zip';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'arena-k16-'));
  const ci = join(dir, 'ci'), mine = join(dir, 'mine');
  mkdirSync(ci); mkdirSync(mine);
  const { privateKey } = generateKeyPairSync('ed25519');
  const pem = join(dir, 'k.pem'); writeFileSync(pem, privateKey.export({ format: 'pem', type: 'pkcs8' })); chmodSync(pem, 0o600);
  return { dir, ci, mine, pem };
}
const run = (...a) => spawnSync(process.execPath, [SIGN, ...a], { encoding: 'utf8' });
const partsIn = (d) => readdirSync(d).filter((f) => f.startsWith('SHA256SUMS.sig-'));

test('SHA256SUMS is not signed without the holder\'s own rebuild', () => {
  const s = setup();
  try {
    writeFileSync(join(s.ci, 'SHA256SUMS'), `${H('a')}  ${A1}\n`);
    const r = run(join(s.ci, 'SHA256SUMS'), s.pem);
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, /rebuil/i);
    assert.deepEqual(partsIn(s.ci), []);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('a rebuild that differs from what CI drafted refuses the signature', () => {
  const s = setup();
  try {
    writeFileSync(join(s.ci, 'SHA256SUMS'), `${H('a')}  ${A1}\n${H('b')}  ${A2}\n`);
    writeFileSync(join(s.mine, 'SHA256SUMS'), `${H('a')}  ${A1}\n${H('c')}  ${A2}\n`);
    const r = run(join(s.ci, 'SHA256SUMS'), s.pem, '--rebuilt', s.mine);
    assert.notEqual(r.status, 0); assert.match(r.stderr, new RegExp(A2.replace(/\./g, '\\.')));
    assert.deepEqual(partsIn(s.ci), []);
    // an archive CI lists but the holder did not rebuild
    writeFileSync(join(s.mine, 'SHA256SUMS'), `${H('a')}  ${A1}\n`);
    assert.notEqual(run(join(s.ci, 'SHA256SUMS'), s.pem, '--rebuilt', s.mine).status, 0);
    // CI's own directory is not a rebuild
    assert.notEqual(run(join(s.ci, 'SHA256SUMS'), s.pem, '--rebuilt', s.ci).status, 0);
    assert.deepEqual(partsIn(s.ci), []);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('an equal rebuild signs; packaging lines (not reproducible) are named, not trusted silently', () => {
  const s = setup();
  try {
    writeFileSync(join(s.ci, 'SHA256SUMS'), `${H('a')}  ${A1}\n${H('b')}  ${A2}\n${H('d')}  ArenaNodeSetup-1.0.0.exe\n`);
    writeFileSync(join(s.mine, 'SHA256SUMS'), `${H('b')}  ${A2}\n${H('a')}  ${A1}\n`);
    const r = run(join(s.ci, 'SHA256SUMS'), s.pem, '--rebuilt', s.mine);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(partsIn(s.ci).length, 1);
    assert.match(r.stdout + r.stderr, /ArenaNodeSetup-1\.0\.0\.exe/);
    // latest.json is an offer only: signed as before
    writeFileSync(join(s.ci, 'latest.json'), '{}');
    assert.equal(run(join(s.ci, 'latest.json'), s.pem).status, 0);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

// the nightly compatibility workflow, read as text: per job, its permissions and whether it names a secret
function jobs(file) {
  const lines = readFileSync(join(ROOT, '.github/workflows', file), 'utf8').split('\n');
  const start = lines.findIndex((l) => /^jobs:/.test(l));
  const out = []; let cur = null;
  for (const l of lines.slice(start + 1)) {
    const m = l.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (m) { cur = { name: m[1], text: '' }; out.push(cur); continue; }
    if (cur) cur.text += l.replace(/#.*$/, '') + '\n';
  }
  return out;
}

test('compatibility.yml: no job both holds a secret and may write to the repository', () => {
  const js = jobs('compatibility.yml');
  assert.ok(js.length >= 1);
  for (const j of js) {
    const secret = /\$\{\{\s*secrets\./.test(j.text);
    const write = /:\s*write\b/.test(j.text) || /write-all/.test(j.text);
    assert.ok(!(secret && write), `job ${j.name} holds secrets and write permission`);
  }
  assert.ok(js.some((j) => /compat-results\.mjs publish/.test(j.text) && !/\$\{\{\s*secrets\./.test(j.text)), 'the results are published from a job without secrets');
});
