// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A LOCAL FALLBACK EGRESS, SET UP ON REQUEST (kanban #3934): a node that cannot connect to a peer directly reaches it through other census
// nodes by default, nothing installed (arena-node/src/peer-dial.js, egress-relay.js). A local SOCKS proxy is an optional extra, tried after
// them (arena.conf fallback_proxies). `bitcoinarena fallback` offers the two kinds:
//   warp  Cloudflare WARP in PROXY mode only - a SOCKS port on 127.0.0.1 that only what is pointed at it uses. Never the full-tunnel mode
//         (every connection of the machine through WARP): a WARP found in that mode is left as it is and nothing is changed.
//   tor   the node's own Tor (the release's, as for Lightning - its SOCKS port), or a Tor already answering on 9050 / 9150.
// Either way only the node's fallback dials go through it: the machine's normal routing is not touched.
import { execFile } from 'node:child_process';
import { socksAnswers, detectProxies } from '../../arena-node/src/peer-dial.js';
import { torBin, writeTorrc, torCommand, freeTorPorts, TOR_PORTS } from './tor.js';

const runWarp = (args) => new Promise((ok) => execFile('warp-cli', ['--accept-tos', ...args], { timeout: 15000 }, (e, out, err) => ok({ ok: !e, out: String(out || '') + String(err || ''), missing: !!(e && e.code === 'ENOENT') })));

/** WARP on this machine: { installed, registered, mode: 'proxy' | 'tunnel' | null, port, connected }. */
export async function warpState({ run = runWarp } = {}) {
  const s = await run(['settings']);
  if (s.missing) return { installed: false, registered: false, mode: null, port: null, connected: false };
  const st = await run(['status']);
  const m = /WarpProxy on port (\d{1,5})/i.exec(s.out);
  const mode = m ? 'proxy' : /Mode:\s*(Warp|WarpWithDnsOverHttps|DnsOverHttps|Tunnel)/i.test(s.out) ? 'tunnel' : null;
  return { installed: true, registered: !/Registration Missing|registration missing/i.test(s.out + st.out), mode, port: m ? Number(m[1]) : null, connected: /Connected/i.test(st.out) && !/Disconnected/i.test(st.out) };
}

/** What `fallback warp` does: { ok, commands: [[args]...] } or { ok: false, why } - never a full-tunnel mode. */
export function warpPlan(st, port = 40000) {
  if (!st.installed) return { ok: false, why: 'Cloudflare WARP is not installed. Linux: install the cloudflare-warp package from pkg.cloudflareclient.com; macOS / Windows: the "Cloudflare WARP" app (1.1.1.1). Then run this again - it switches WARP to proxy mode only, never the full tunnel.' };
  if (st.mode === 'tunnel' && st.connected) return { ok: false, why: 'WARP runs in full-tunnel mode on this machine (all its traffic goes through WARP). Bitcoin Arena does not change that: the node already leaves through WARP. Switch WARP to proxy mode yourself (warp-cli mode proxy) if you want it as a fallback only.' };
  const commands = [];
  if (!st.registered) commands.push(['registration', 'new']);
  if (st.mode !== 'proxy') { commands.push(['mode', 'proxy']); commands.push(['proxy', 'port', String(port)]); }
  if (!st.connected) commands.push(['connect']);
  return { ok: true, commands, port: st.port || port };
}

/** `fallback warp`: WARP in proxy mode, its SOCKS port answering -> 'warp://127.0.0.1:<port>'. */
export async function setUpWarp({ port = 40000, run = runWarp, answers = socksAnswers, waitMs = 15000, say = () => {} } = {}) {
  const plan = warpPlan(await warpState({ run }), port);
  if (!plan.ok) return plan;
  for (const c of plan.commands) { say(`warp-cli ${c.join(' ')}`); const r = await run(c); if (!r.ok) return { ok: false, why: `warp-cli ${c.join(' ')} failed: ${r.out.trim().slice(0, 300)}` }; }
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) { if (await answers('127.0.0.1', plan.port)) return { ok: true, proxy: `warp://127.0.0.1:${plan.port}` }; await new Promise((r) => setTimeout(r, 1000)); }
  return { ok: false, why: `WARP's proxy did not answer on 127.0.0.1:${plan.port} within ${waitMs / 1000} s` };
}

/** `fallback tor`: a Tor SOCKS port that answers (the node's own, set up here when there is none) -> 'tor://127.0.0.1:<port>'. */
export async function setUpTor({ home, state = {}, release = null, which = null, installProgram = null, answers = socksAnswers, waitMs = 60000, say = () => {} } = {}) {
  const own = state.tor && state.tor.ports && state.tor.ports.socks;
  for (const p of [own, TOR_PORTS.socks, 9050, 9150].filter(Boolean)) if (await answers('127.0.0.1', p)) return { ok: true, proxy: `tor://127.0.0.1:${p}` };
  const tor = release ? await torBin({ release, which }) : null;
  if (!tor) return { ok: false, why: 'no Tor: neither this release nor this system has one (Linux: sudo apt install tor; macOS: brew install tor), then run this again' };
  if (!installProgram) return { ok: false, why: 'Tor is not running and cannot be set up from here' };
  const ports = await freeTorPorts({ home }).catch(() => TOR_PORTS);
  say(`setting up Tor as a service (SOCKS 127.0.0.1:${ports.socks})`);
  const r = await installProgram({ id: 'tor', description: 'Bitcoin Arena: Tor', args: [...torCommand({ home, tor }), '-f', writeTorrc({ home, ports })], home, restart: 'always' });
  if (!r.ok) return { ok: false, why: `Tor could not be set up as a service: ${r.why}` };
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) { if (await answers('127.0.0.1', ports.socks)) return { ok: true, proxy: `tor://127.0.0.1:${ports.socks}`, ports }; await new Promise((x) => setTimeout(x, 1000)); }
  return { ok: false, why: `Tor did not answer on 127.0.0.1:${ports.socks} within ${waitMs / 1000} s (bitcoinarena logs tor)` };
}

/** `fallback` alone: what is set and what answers here. */
export async function fallbackStatus({ conf = {}, detect = detectProxies } = {}) {
  const set = conf.fallback_proxies || 'relay,auto';
  const found = await detect({ env: process.env }).catch(() => []);
  return { set, found: found.map((p) => p.id) };
}
