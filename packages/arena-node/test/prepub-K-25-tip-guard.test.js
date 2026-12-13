// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21..K-27 (kanban #4877), "invalidateblock runs on one API's word": tools/public-tip-guard.sh invalidated our node's tip when
// mempool.space alone named another block at that height. Now two APIs must answer and agree. The script is sourced with curl and the
// node's cli faked; `guard` runs once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../tools/public-tip-guard.sh', import.meta.url));
const OURS = 'a'.repeat(64), PUB = 'b'.repeat(64), OTHER = 'c'.repeat(64);

// answers: { [api]: { tip, at } } - an api missing from the map does not answer
function run(answers) {
  const dir = mkdtempSync(join(tmpdir(), 'k25-'));
  const log = join(dir, 'guard.log');
  const curl = Object.entries(answers).map(([api, a]) => `    *${api}*/blocks/tip/height) echo ${a.tip} ;;\n    *${api}*/block-height/*) echo ${a.at} ;;`).join('\n');
  const script = `
curl() { local u="\${@: -1}"; case "$u" in
${curl}
    *) return 7 ;;
  esac; }
fake() { case "$1" in getblockcount) echo 100 ;; getbestblockhash) echo ${OURS} ;; invalidateblock) echo "invalidated $2" >> "${dir}/did" ;; esac; }
GUARD_LOG="${log}" GUARD_APIS="https://one.example/api https://two.example/api"
export GUARD_LOG GUARD_APIS
source "${SCRIPT}"
guard t fake`;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 10000 });
  return { r, did: existsSync(join(dir, 'did')) ? readFileSync(join(dir, 'did'), 'utf8') : '' };
}

test('K-25 one API alone naming another block does not invalidate our tip', () => {
  const { r, did } = run({ one: { tip: 110, at: PUB } });
  assert.equal(r.error, undefined, 'the guard ran once and returned');
  assert.equal(did, '', 'nothing invalidated on one API\'s word');
});

test('K-25 two APIs that disagree do not invalidate', () => {
  const { did } = run({ one: { tip: 110, at: PUB }, two: { tip: 110, at: OTHER } });
  assert.equal(did, '');
});

test('K-25 two APIs that agree on another block do invalidate ours', () => {
  const { r, did } = run({ one: { tip: 110, at: PUB }, two: { tip: 109, at: PUB } });
  assert.equal(did.trim(), `invalidated ${OURS}`, r.stderr);
});

test('K-25 two APIs that name our block leave it', () => {
  assert.equal(run({ one: { tip: 110, at: OURS }, two: { tip: 110, at: OURS } }).did, '');
});
