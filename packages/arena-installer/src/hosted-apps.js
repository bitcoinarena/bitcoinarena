// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER PAGE'S HOSTED SWITCH PER APP (kanban #3935, the owner 2026-11-28: "Sicherstellen das alle nodes alle games im installer anzeigen"):
// every app of the release the node runs, hosted or not, and the switch that takes one out or puts it back. A node hosts every app unless its
// operator took it out (apps.js chosenApps, state.appsOff); the switch writes that choice and arena.conf's apps= (the seat loads it at its next
// start - the owner page restarts the seat), and the advertisement names the new games at the next games check (auto-update.js refreshGamesNow).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appsIn, chosenApps, optedOutApps, appsEnvValue } from './apps.js';
import { nodeState } from './state.js';
import { setInConf } from '../../arena-node/src/arena-conf.js';

/** Every app of `release` with whether this node hosts it: [{ id, title, short, versions, hosted }]. */
export function hostedAppsView(s, release) {
  const apps = appsIn(release);
  const on = chosenApps(s, apps);
  return apps.map((a) => ({ id: a.id, title: a.title, short: a.short, versions: a.registrations.length, hosted: on.includes(a.id) }));
}

/**
 * Host app `app` or take it out. The last hosted app is never taken out (a seat hosts at least one). Writes state.apps / state.appsOff and
 * arena.conf's apps= (when the file is there). Answers { ok, changed, apps: hostedAppsView } or { ok: false, why }.
 */
export function setAppHosted({ home, release, app, hosted, state = null }) {
  const st = state || nodeState(home);
  const apps = appsIn(release);
  if (!apps.some((a) => a.id === app)) return { ok: false, why: `no app ${app} in this release` };
  const s = st.read();
  const offNow = optedOutApps(s).filter((id) => apps.some((a) => a.id === id));
  const off = hosted ? offNow.filter((id) => id !== app) : [...new Set([...offNow, app])];
  const on = apps.map((a) => a.id).filter((id) => !off.includes(id));
  if (!on.length) return { ok: false, why: 'a node hosts at least one app: put another one back first' };
  // kanban #4075 (state audit sm1-node-3): state.json and arena.conf are two records, saved one after the other. A failed arena.conf write
  // after state.json was saved (a full disk, a file the seat cannot write, the seat killed between the two) left "changed" false at every
  // retry - computed from state.json alone - so arena.conf kept the app the owner took out and the seat hosted it for good (its start only
  // adds apps). Every call now brings arena.conf's apps= to the hosted set when it differs, whatever state.json says, and "changed" is true
  // when either record changed.
  let changed = JSON.stringify([...offNow].sort()) !== JSON.stringify([...off].sort());
  if (changed) st.save({ apps: on, appsOff: off });
  const conf = join(home, 'arena.conf');
  if (existsSync(conf)) {
    const text = readFileSync(conf, 'utf8');
    const next = setInConf(text, 'apps', appsEnvValue(release, on, apps));
    if (next !== text) { writeFileSync(conf, next, { mode: 0o600 }); changed = true; }
  }
  return { ok: true, changed, apps: hostedAppsView(st.read(), release) };
}
