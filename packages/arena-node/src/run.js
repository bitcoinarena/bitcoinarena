// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE INSTALLED NODE'S START: node src/run.js <home>/arena.conf - the one argument its service names. The file's settings
// become the seat's (arena-conf.js confToRun), then the seat starts as `main.js <port> <database>` would. A file that does not read
// stops the start with the line that is wrong.
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConf, confToRun, unknownKeys } from './arena-conf.js';

const file = resolve(process.argv[2] || 'arena.conf');
let text;
try { text = readFileSync(file, 'utf8'); } catch (e) { console.error(`[arena.conf] cannot read ${file}: ${e.code || e.message}`); process.exit(2); }
const { values, errors } = parseConf(text);
if (errors.length) { console.error(`[arena.conf] ${file}:\n  ${errors.join('\n  ')}`); process.exit(2); }
const run = confToRun(values, { home: dirname(file) });
for (const [k, v] of Object.entries(run.env)) process.env[k] = v;
// the node's home: what the owner area's service overview (arena-installer node-services.js, instance.js) reads this node from
process.env.ARENA_HOME = dirname(file);
// a node moved to this release by an older updater has no stake_lock_bin (kanban #824)
{
  const { stakeLockDefaults } = await import('./stake-lock-port.js');
  if (stakeLockDefaults(process.env, { release: fileURLToPath(new URL('../../../', import.meta.url)), home: dirname(file) })) console.log(`[arena.conf] stake locks: the release's own tool, ${process.env.ARENA_STAKE_LOCK_BIN}`);
}
const other = unknownKeys(values);
console.log(`[arena.conf] ${file}: ${Object.keys(values).length} settings, seat on port ${run.port}${other.length ? `; not listed by this release (passed on): ${other.join(', ')}` : ''}`);
// AT log_level verbose OR debug (kanban #693): which variable each setting became - its name only, never its value
if (['verbose', 'debug'].includes(String(values.log_level || process.env.ARENA_LOG_LEVEL || '').toLowerCase())) {
  console.log(`[arena.conf] the seat's variables from it: ${Object.keys(run.env).sort().join(', ') || 'none'}`);
}
// THE APPS, before the seat loads them (kanban #575): a release carries only their pins; one missing here - a node moved to this release
// by an older updater, which does not fetch them - is downloaded and checked now (app-fetch.js). Without them the seat does not start.
{
  const { ensureApps } = await import('./app-fetch.js');
  const apps = await ensureApps({ release: fileURLToPath(new URL('../../../', import.meta.url)), home: dirname(file), log: (l) => console.log(`[apps] ${l}`) });
  if (!apps.ok) { console.error(`[apps] the apps could not be fetched: ${apps.why}`); process.exit(3); }
}
// THE RELEASE'S NEW VERSIONS OF THE APPS THIS NODE RUNS, AT EVERY START (kanban #1415, measured in the release gate's VM 2026-11-10: a node
// updated from 2026.1.9.26 by ITS OWN updater kept apps= at nextblock v1-v6 - the 1.9.27 updater's withNewAppVersions never ran for it - so
// Tick Tock v7 was on disk and never loaded): every registration this release holds for an app whose folder ARENA_APPS already names is
// added after the ones listed. An app the owner left out stays out; nothing listed is taken away; arena.conf itself is not written.
if (process.env.ARENA_APPS) {
  try {
    const { withReleaseAppVersions } = await import('./app-fetch.js');
    const { appsIn, chosenApps } = await import('../../arena-installer/src/apps.js');
    const relApps = appsIn(fileURLToPath(new URL('../../../', import.meta.url)));
    // kanban #3935: and every app the installer state hosts (all of the release's apps but the ones the operator took out)
    let hosted = null;
    try { const st = JSON.parse(readFileSync(join(dirname(file), 'state.json'), 'utf8')); if (relApps.length) hosted = chosenApps(st, relApps); } catch { hosted = null; }
    const r = withReleaseAppVersions(process.env.ARENA_APPS, relApps, { hosted });
    if (r.added.length) { process.env.ARENA_APPS = r.value; console.log(`[apps] this release's newer versions of the apps this node runs, added: ${r.added.map((f) => f.split(/[\\/]/).pop()).join(', ')}`); }
  } catch (e) { console.log(`[apps] the release's app versions were not read (${e.message}): apps= as written`); }
}
process.argv = [process.argv[0], fileURLToPath(new URL('./main.js', import.meta.url)), String(run.port), run.database];
await import('./main.js');
