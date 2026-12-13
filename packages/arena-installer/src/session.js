// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHERE THE INSTALLER RUNS (2026-10-19: "When executed on Linux with no display (the installer), it shouldn't show a
// gui but do the initial setup text based and show a browser url, already tunnels if nescesary. Same on macOS", "ie when executed remotely").
// A remote session - an ssh login, or a Linux machine without a display - has no screen of its own to open the setup page on, and the
// page's 127.0.0.1 link opens nowhere else.
// Prepub K-19 (kanban #4875): the setup page shows the seed words, and a Cloudflare quick tunnel ends its TLS at Cloudflare - so a remote
// session no longer opens the tunnel by itself. It keeps the 127.0.0.1 link and prints the `ssh -L` port forward that reaches it from the
// operator's own machine; `--tunnel` still asks for the temporary Cloudflare link (anywhere), `--local` the 127.0.0.1 link.
import os from 'node:os';

/** { remote, why }: remote when this is an ssh session, or Linux with no display. */
export function remoteSession({ env = process.env, platform = process.platform } = {}) {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return { remote: true, why: 'this is a remote (ssh) session' };
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return { remote: true, why: 'this machine has no display' };
  return { remote: false, why: null };
}

/** How the setup page is reached: { tunnel, remote, why } - the flags first, then the session. A remote session without a flag keeps the
 *  127.0.0.1 link (remote: true - say how to forward it); the quick tunnel only with --tunnel (kanban #4875). */
export function setupLinkMode(args, opts = {}) {
  if (args.includes('--local')) return { tunnel: false, remote: false, why: '--local' };
  if (args.includes('--tunnel')) return { tunnel: true, remote: false, why: '--tunnel' };
  const s = remoteSession(opts);
  return { tunnel: false, remote: s.remote, why: s.why };
}

/** The `ssh -L` command that brings the setup port to the operator's own machine: the server address and port the ssh session reached
 *  (SSH_CONNECTION), else this machine's name; the user this installer runs as. */
export function sshForwardHint({ port, env = process.env, user = null, host = null } = {}) {
  const p = Number(port) | 0;
  const conn = String(env.SSH_CONNECTION || '').trim().split(/\s+/);
  const serverHost = host || (conn.length === 4 && /^[0-9A-Fa-f.:%]{2,64}$/.test(conn[2]) ? conn[2] : null) || safeHostname();
  const serverPort = conn.length === 4 && /^\d{1,5}$/.test(conn[3]) && conn[3] !== '22' ? conn[3] : null;
  let who = user || env.USER || env.LOGNAME || '';
  if (!who) { try { who = os.userInfo().username; } catch { who = ''; } }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(who)) who = 'you';
  return `ssh -N ${serverPort ? `-p ${serverPort} ` : ''}-L ${p}:127.0.0.1:${p} ${who}@${serverHost}`;
}

function safeHostname() {
  try { const h = os.hostname(); return /^[A-Za-z0-9.-]{1,253}$/.test(h) ? h : 'this-machine'; } catch { return 'this-machine'; }
}
