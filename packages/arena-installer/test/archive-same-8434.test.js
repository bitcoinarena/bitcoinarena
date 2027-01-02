// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8434: whoever builds a release from its commit gets the same checksums, so that each key holder can compare before signing.
// Measured on three machines: the caller's umask, its time zone (a .zip stores local time) and the rights of symbolic links (macOS
// 0755, Linux 0777) reached the archive. The case runs build-release.sh's own first lines and its own archive step (5.) on a made-up
// folder with a link, once as each of two callers; the folder is made between the two, as the script makes its stage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const sh = readFileSync(join(repo, 'tools/release/build-release.sh'), 'utf8');
const cut = (from, to) => {
  const a = from ? sh.indexOf(from) : 0; const b = to ? sh.indexOf(to) : sh.length;
  assert.ok(a >= 0 && b > a, `build-release.sh: ${from || 'start'} .. ${to || 'end'}`);
  return sh.slice(a, b);
};
const SETUP = cut('', '\nVER="$1"');
const STEP5 = cut('\n# 5. the asset and its checksum', '');
const STAGE = `
NAME=made-up; STAGE="$OUT/$NAME"
mkdir -p "$STAGE/packages/a" "$STAGE/packages/b"
echo one > "$STAGE/packages/a/one.js"
printf '#!/bin/sh\\n' > "$STAGE/run"; chmod 0755 "$STAGE/run"
ln -s ../a "$STAGE/packages/b/a"
# a link of other rights, where the system knows rights of links (macOS): the caller that left them must not show
if [ -n "\${LINK_RIGHTS:-}" ] && [ "$(uname -s)" = Darwin ]; then /bin/chmod -h "$LINK_RIGHTS" "$STAGE/packages/b/a"; fi
`;
// macOS: bash 4, GNU tar and touch, which the script needs there, ahead of the system's
const gnu = (process.platform === 'darwin' ? ['/opt/homebrew', '/usr/local'] : []).flatMap((p) => ['opt/gnu-tar/libexec/gnubin', 'opt/coreutils/libexec/gnubin', 'bin'].map((d) => join(p, d))).filter((d) => existsSync(d));
const PATH = [...gnu, process.env.PATH].join(delimiter);

function build(os, { umask, TZ, LANG, LINK_RIGHTS = '' }) {
  const dir = mkdtempSync(join(tmpdir(), 'arena-same-8434-'));
  writeFileSync(join(dir, 'build.sh'), `${SETUP}\nOUT="$1"; ROOT="$2"; REF=HEAD; OS=${os}\n${STAGE}${STEP5}`);
  execFileSync('bash', ['-c', `umask ${umask}; exec bash "$0" "$@"`, join(dir, 'build.sh'), dir, repo],
    { env: { ...process.env, PATH, TZ, LANG, LC_ALL: LANG, LINK_RIGHTS }, stdio: ['ignore', 'pipe', 'pipe'] });
  const asset = os === 'windows' ? 'made-up.zip' : 'made-up.tar.gz';
  const sum = createHash('sha256').update(readFileSync(join(dir, asset))).digest('hex');
  assert.equal(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'), `${sum}  ${asset}\n`);
  return sum;
}
const BERLIN = { umask: '002', TZ: 'Europe/Berlin', LANG: 'en_US.UTF-8', LINK_RIGHTS: '700' };
const RUNNER = { umask: '022', TZ: 'UTC', LANG: 'C' };

for (const [os, what] of [['linux', 'tar.gz'], ['windows', 'zip']]) {
  test(`the ${what} of one commit is the same whatever the caller's umask, time zone and rights of links are`, () => {
    assert.equal(build(os, BERLIN), build(os, RUNNER));
  });
}

// page-bundle.mjs writes <out>/app, which the archive step copies with its rights: its command line sets the umask itself. Run without
// arguments (it stops at its usage line, nothing is built) and read the umask the process ends with.
test('page-bundle.mjs writes the page files with the same rights whatever the caller\'s umask is', () => {
  const probe = 'data:text/javascript,process.on("exit",()=>process.stdout.write("umask="+process.umask().toString(8)))';
  const r = spawnSync('bash', ['-c', 'umask 077; exec "$0" "$@"', process.execPath, '--import', probe, join(repo, 'tools/release/page-bundle.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stdout, 'umask=22');
});
