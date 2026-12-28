// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RELEASE TOOLS OF REVIEW 1214 (10_installer-release), each run as a publisher runs it:
//   kanban #5039  build-release.sh refuses an out dir without the page (it only warned, so a release without app/ was built and signed);
//                 SHA256SUMS is sorted by name whatever order the assets were built in (its hash is the release id)
//   kanban #5046  custody-build.sh (the fund-holding binaries): set -e, no default fork, out/ holds only this run's binaries - an earlier
//                 run's file was listed in SHA256SUMS.custody
//   kanban #5047  the Daily's keeper (it could publish an old page over the live testnet site) is retired and refuses to run
//   kanban #5048  latest.json's network and repository and unlisted.mjs's site are the publisher's (testnet4 was written unconditionally)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), `rel1214-${p}-`));
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts, env: { ...process.env, ...(opts.env || {}) } });

// the Mac's own bash is 3.2, which the script refuses (kanban #7750)
const oldBash = Number(run('bash', ['-c', 'echo ${BASH_VERSINFO[0]}']).stdout) < 4;
test('#5039 build-release.sh refuses an out dir without the page before it builds anything; ARENA_RELEASE_NO_PAGE=1 is the explicit way past', { skip: oldBash && 'build-release.sh needs bash 4 or newer' }, () => {
  const out = tmp('nopage');
  const r = run('bash', [join(repo, 'tools/release/build-release.sh'), '2026.9.9', 'linux', 'x64', out], { cwd: out, env: { ARENA_RELEASE_NO_PAGE: '' } });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /page-bundle\.mjs .* first/);
  assert.deepEqual(readdirSync(out), [], 'nothing staged');
  const past = run('bash', [join(repo, 'tools/release/build-release.sh'), '2026.9.9', 'linux', 'x64', out], { cwd: out, env: { ARENA_RELEASE_NO_PAGE: '1' } });
  assert.doesNotMatch(past.stderr, /page-bundle\.mjs .* first/, 'with ARENA_RELEASE_NO_PAGE=1 the page check lets it on (it stops later here: no git tree)');
});

test('#5039 SHA256SUMS is sorted by file name whatever order the assets were built in', () => {
  const sh = readFileSync(join(repo, 'tools/release/build-release.sh'), 'utf8');
  const line = sh.split('\n').find((l) => l.includes('sha256sum "$ASSET"'));
  assert.ok(line, 'the line that adds an asset to SHA256SUMS');
  const out = tmp('sums');
  for (const [name, body] of [['bitcoin-arena-node-1-windows-x64.zip', 'w'], ['PAGE-SHA256SUMS', 'p'], ['bitcoin-arena-node-1-darwin-arm64.tar.gz', 'd']]) writeFileSync(join(out, name), body);
  writeFileSync(join(out, 'SHA256SUMS'), execFileSync('sha256sum', ['PAGE-SHA256SUMS'], { cwd: out, encoding: 'utf8' }));
  for (const asset of ['bitcoin-arena-node-1-windows-x64.zip', 'bitcoin-arena-node-1-darwin-arm64.tar.gz']) {
    const r = run('bash', ['-c', `set -euo pipefail; ${line}`], { env: { OUT: out, ASSET: asset, LC_ALL: 'C' } });
    assert.equal(r.status, 0, r.stderr);
  }
  const names = readFileSync(join(out, 'SHA256SUMS'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/)[1]);
  assert.deepEqual(names, ['PAGE-SHA256SUMS', 'bitcoin-arena-node-1-darwin-arm64.tar.gz', 'bitcoin-arena-node-1-windows-x64.zip']);
});

// custody-build.sh against stub tools: $HOME/.cargo/bin is first on the PATH it sets, so a stub cargo there "builds" a file, nothing real runs
function custodyBench() {
  const home = tmp('custody');
  const bin = join(home, '.cargo/bin'); mkdirSync(bin, { recursive: true });
  const stub = (name, body) => { writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  stub('rustup', 'exit 0');
  stub('rustc', 'echo "rustc 0.0.0-stub"');
  // cargo [zigbuild] --release --target <t> -p <pkg> [--bin <b>]: writes $CARGO_TARGET_DIR/<t without .2.31>/release/<bin>
  stub('cargo', 't=""; b=""; p=""; while [ $# -gt 0 ]; do case "$1" in --target) t="${2%.2.31}"; shift;; --bin) b="$2"; shift;; -p) p="$2"; shift;; esac; shift; done\n' +
    '[ -n "$b" ] || b="$p"; mkdir -p "$CARGO_TARGET_DIR/$t/release"; echo "built $b for $t" > "$CARGO_TARGET_DIR/$t/release/$b"');
  const fedwin = join(home, 'fedwin'), src = join(fedwin, 'src');
  mkdirSync(src, { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: src, encoding: 'utf8' }).trim();
  git('init', '-q'); writeFileSync(join(src, 'f'), 'x'); git('add', 'f'); git('commit', '-q', '-m', 'fork');
  const fork = git('rev-parse', 'HEAD');
  mkdirSync(join(fedwin, 'out'));
  writeFileSync(join(fedwin, 'out', 'gatewayd-darwin-x64'), 'an earlier run\'s binary');
  return { home, fedwin, fork };
}
const custody = (b, env) => run('bash', [join(repo, 'tools/release/custody-build.sh')], { env: { HOME: b.home, FEDWIN: b.fedwin, ONLY: 'linux-x64', BINS: 'gatewayd', ...env } });

test('#5046 #5040 custody-build.sh names no fork by default and refuses a checkout at another commit', () => {
  const b = custodyBench();
  const none = custody(b, { FORK_HASH: '' });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /FORK_HASH/);
  const other = custody(b, { FORK_HASH: 'f'.repeat(40) });
  assert.notEqual(other.status, 0);
  assert.match(other.stderr, /not FORK_HASH/);
  assert.equal(readFileSync(join(b.fedwin, 'out', 'gatewayd-darwin-x64'), 'utf8'), 'an earlier run\'s binary', 'nothing built, nothing moved');
});

test('#5046 SHA256SUMS.custody lists only this run\'s binaries (an earlier run\'s out/ is moved aside), and BUILT-FROM.custody names the fork', () => {
  const b = custodyBench();
  const r = custody(b, { FORK_HASH: b.fork });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const sums = readFileSync(join(b.fedwin, 'out', 'SHA256SUMS.custody'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/)[1]);
  assert.deepEqual(sums, ['gatewayd-linux-x64']);
  assert.match(readFileSync(join(b.fedwin, 'out', 'BUILT-FROM.custody'), 'utf8'), new RegExp(`^fork ${b.fork}$`, 'm'));
  const aside = readdirSync(b.fedwin).filter((n) => n.startsWith('out.before-'));
  assert.equal(aside.length, 1, 'the earlier out/ is kept beside, not removed');
  assert.ok(existsSync(join(b.fedwin, aside[0], 'gatewayd-darwin-x64')));
});

test('#5046 a failed build stops custody-build.sh with no SHA256SUMS.custody', () => {
  const b = custodyBench();
  writeFileSync(join(b.home, '.cargo/bin/cargo'), '#!/usr/bin/env bash\necho "error: stub failure"; exit 101\n');
  const r = custody(b, { FORK_HASH: b.fork });
  assert.equal(r.status, 1);
  assert.ok(!existsSync(join(b.fedwin, 'out', 'SHA256SUMS.custody')));
});

test('#5047 the Daily\'s keeper and the Unity-era deploy are retired: not at their old paths, and the keeper refuses to run', () => {
  for (const p of ['deploy.sh', 'monitoring', 'deploy/daily', 'tools/rename', 'apps-patches', 'tools/release/build-linux.sh']) assert.ok(!existsSync(join(repo, p)), p);
  const r = run('bash', [join(repo, 'attic/deploy/daily/keeper.sh')], { env: { HOME: tmp('keeper') } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /retired/);
});

test('#5048 latest.json names the publisher\'s network and repository (testnet4 and bitcoinarena/bitcoinarena by default)', () => {
  const dir = tmp('latest');
  writeFileSync(join(dir, 'SHA256SUMS'), `${'a'.repeat(64)}  bitcoin-arena-node-1-linux-x64.tar.gz\n`);
  const latest = (env) => {
    const out = tmp('latest-out');
    const r = run(process.execPath, [join(repo, 'tools/release/latest.mjs'), '2027.0.1', 'c'.repeat(40), dir, out], { env });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'));
  };
  const main = latest({ ARENA_RELEASE_NETWORK: 'mainnet', ARENA_RELEASE_REPO: 'someone/arena-releases' });
  assert.equal(main.network, 'mainnet');
  assert.equal(main.release, 'https://github.com/someone/arena-releases/releases/tag/v2027.0.1');
  const def = latest({ ARENA_RELEASE_NETWORK: '', ARENA_RELEASE_REPO: '' });
  assert.equal(def.network, 'testnet4');
  assert.equal(def.release, 'https://github.com/bitcoinarena/bitcoinarena/releases/tag/v2027.0.1');
});

test('#5048 unlisted.mjs writes the publisher\'s site into download.json (the testnet site by default)', () => {
  const dir = tmp('unl');
  writeFileSync(join(dir, 'a.tar.gz'), 'asset');
  writeFileSync(join(dir, 'SHA256SUMS'), `${'a'.repeat(64)}  a.tar.gz\n`);
  for (const f of ['SHA256SUMS.sig', 'SHA256SUMS.sigs']) writeFileSync(join(dir, f), 'sig');
  const download = (env) => {
    const page = tmp('unl-page'), outFile = join(page, 'download.json');
    const r = run(process.execPath, [join(repo, 'tools/release/unlisted.mjs'), '2027.0.1', dir, page, 'folder-1234', outFile], { env });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(readFileSync(outFile, 'utf8'));
  };
  assert.equal(download({ ARENA_RELEASE_SITE: 'https://releases.example.org/' }).base, 'https://releases.example.org/release/u/folder-1234/v2027.0.1/');
  assert.equal(download({ ARENA_RELEASE_SITE: '' }).base, 'https://testnet.bitcoinarena.io/release/u/folder-1234/v2027.0.1/');
});
