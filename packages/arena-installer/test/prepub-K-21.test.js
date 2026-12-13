// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21 (kanban #4877): mistyped seed words and the setup token were written to world-readable logs. The wizard logged each door's
// refusal as it was, and a restore with one mistyped word answers `word 5, "<the word>", is not in the wordlist` - the other 23 are right,
// so the log kept most of a seed. The installer printed its one-time link (?t=<token>) to a launcher's log made with the default umask
// (0644). Now: no refusal reaches the log with a typed word in it, and the setup logs are the owner's alone (0600).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync, chmodSync, openSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWizard, logSafe } from '../src/wizard.js';
import { nodeState } from '../src/state.js';
import { newSeed } from '../src/seed.js';
import { keepOutputPrivate } from '../src/private-output.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');

test('K-21 a restore with a mistyped word: the page is told which word, the log never sees it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'k21-'));
  const lines = [];
  const w = createWizard({ state: nodeState(home), release: ROOT, seatPort: 1, log: (l) => lines.push(String(l)) });
  const server = http.createServer((q, s) => w.handle(q, s));
  try {
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${server.address().port}`;
    const first = await fetch(`${base}/?t=${w.token}`, { redirect: 'manual', headers: { 'x-arena-wizard': '1' } });
    const cookie = String(first.headers.get('set-cookie') || '').split(';')[0];
    const words = newSeed().words.slice();
    words[4] = 'zebrafoxq';
    const r = await (await fetch(`${base}/api/start`, { method: 'POST', headers: { cookie, 'x-arena-wizard': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ control: 'words', action: 'restore', words: words.join(' ') }) })).json();
    assert.equal(r.ok, false);
    assert.match(r.why, /zebrafoxq/, 'the page still names the mistyped word to its owner');
    const all = lines.join('\n');
    assert.ok(lines.some((l) => /POST \/api\/start/.test(l)), 'the door is still logged');
    assert.ok(!all.includes('zebrafoxq'), `the mistyped word is not logged: ${all}`);
  } finally { server.close(); }
});

test('K-21 logSafe: quoted input, nsec keys and link tokens are dropped, the rest kept', () => {
  assert.equal(logSafe('word 5, "zebrafoxq", is not in the wordlist'), 'word 5, "…", is not in the wordlist');
  assert.ok(!logSafe('bad key nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq').includes('nsec1qq'));
  assert.ok(!logSafe('see http://127.0.0.1:7800/?t=AbC_dEf-123').includes('AbC_dEf-123'));
  assert.equal(logSafe('choose 24 words or Nostr'), 'choose 24 words or Nostr');
  assert.equal(logSafe(undefined), '');
});

test('K-21 the installer\'s output file is made the owner\'s alone before the link is printed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'k21o-'));
  const f = join(dir, 'installer.log');
  writeFileSync(f, ''); chmodSync(f, 0o644);
  const fd = openSync(f, 'a');
  try { assert.equal(keepOutputPrivate(fd), true); } finally { closeSync(fd); }
  assert.equal(statSync(f).mode & 0o777, 0o600);
  // a closed or unknown descriptor is left alone
  assert.equal(keepOutputPrivate(-1), false);
  const bin = readFileSync(join(ROOT, 'packages/arena-installer/bin/arena-install.mjs'), 'utf8');
  const at = bin.indexOf('keepOutputPrivate(1)'), link = bin.indexOf('?t=${wizard.token}');
  assert.ok(at > 0 && at < link, 'bin/arena-install.mjs makes its stdout file private before it prints the link');
});

test('K-21 the launchers make their setup logs 0600 before the installer writes the link into them', () => {
  for (const p of ['tools/release/pkg/linux/bitcoin-arena-node-setup', 'tools/release/pkg/macos/bitcoin-arena-app']) {
    const text = readFileSync(join(ROOT, p), 'utf8');
    const line = text.split('\n').find((l) => /: > "\$LOG"/.test(l));
    assert.ok(line, p);
    const dir = mkdtempSync(join(tmpdir(), 'k21l-'));
    const r = spawnSync('sh', ['-c', `umask 022; LOG="${dir}/setup.log"; ${line.trim()}; stat -c %a "$LOG" 2>/dev/null || stat -f %Lp "$LOG"`], { encoding: 'utf8' });
    assert.equal(r.stdout.trim(), '600', `${p}: ${line.trim()} ${r.stderr}`);
  }
});
