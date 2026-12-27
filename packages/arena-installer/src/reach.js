// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOW THE WORLD REACHES THE NODE (ruling 7, 2026-10-18: "the other is direct connection, the installer automatically
// detects if outside connections are possible and if firewalls block it. If it succeeds that is the default option. Make up a default
// port for remote node connections. Other option is permanent tunnel with wrangler / cloud flare with installation help ... Anonymous
// temporary tunnel is the third option, permanent tunnel is the default option if no outside options are available. At the end that
// tunnel option is kept and the user is advised how to reach his node.").
//
//   direct      the node listens on DEFAULT_NODE_PORT (all interfaces); two Arena seats are asked to connect back (POST /reach-check,
//               arena-node/src/reach-check.js) before the node starts - a one-time responder answers their GET /reach-nonce
//   permanent   a named Cloudflare tunnel on the user's own account and domain: cloudflared installed if missing, `tunnel login`
//               (the user signs up / logs in in the browser; the installer waits for the certificate), the tunnel created, its DNS
//               name routed, a user service runs it; tested from outside (through Cloudflare's edge) before it is saved
//   quick       an anonymous trycloudflare.com tunnel as a user service: no account, but a new name at every restart
import { port, named } from './instance.js';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { existsSync, writeFileSync, readdirSync, rmSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { quickTunnelName } from './tunnel.js';

/** The node's port for connections from outside (ruling 7: "make up a default port"). */
export const DEFAULT_NODE_PORT = port(8470);   // + ARENA_PORT_OFFSET (instance.js)
export const REACH_MODES = Object.freeze(['permanent', 'tailscale', 'workers', 'quick', 'direct']);
/** The modes that run a cloudflared tunnel as a service of the node (Tailscale Funnel is kept by tailscaled itself; workers.dev forwards
 * to a quick tunnel). */
export const tunnelMode = (mode) => mode === 'permanent' || mode === 'quick' || mode === 'workers';

/** The seats asked to connect back: the testnet4 seats the Arena site lists (daily.json testnet.node), these when it cannot be read. */
export const REACH_SEATS = Object.freeze(['https://tn4.bitcoin-arena.io/guardian-1', 'https://tn4.bitcoin-arena.io/guardian-2',
  'https://tn4.bitcoin-arena.io/fed2-1', 'https://tn4.bitcoin-arena.io/guardian-3']);
export async function reachSeats({ fetcher = fetch, url = 'https://testnet.bitcoinarena.io/daily.json' } = {}) {
  try {
    const d = await (await fetcher(url, { signal: AbortSignal.timeout(8000) })).json();
    const list = d && d.testnet && Array.isArray(d.testnet.node) ? d.testnet.node.filter((u) => /^https:\/\//.test(u)) : [];
    if (list.length >= 2) return list;
  } catch { /* the built-in list */ }
  return [...REACH_SEATS];
}

/** This machine's own addresses, v4 and v6, not loopback. */
export const localAddresses = (ifaces = os.networkInterfaces()) => Object.values(ifaces).flat()
  .filter((a) => a && !a.internal).map((a) => a.address.replace(/%.*$/, ''));

/**
 * IS THE PORT REACHABLE FROM OUTSIDE? Listen on it (all interfaces) with a one-time nonce, ask seats to connect back, and say what
 * blocks it when none could. Answers { ok, reached, address, port, askedSeats, answers, diagnosis: { cause, advice } }.
 * `home`: an installed node's home - when that node holds the port, it serves the nonce (GET /reach-nonce from <home>/reach-nonce).
 */
export async function checkDirect({ port = DEFAULT_NODE_PORT, seats, fetcher = fetch, ifaces = os.networkInterfaces(), want = 2, sh = run, home = null } = {}) {
  const nonce = randomBytes(18).toString('base64url');
  // A PORT ANOTHER PROGRAM HOLDS ON 127.0.0.1 IS BUSY TOO: macOS lets the wildcard listen below succeed beside it (measured on the test host,
  // the installer suite: "unknown", not "port-busy"), so a local connection is tried first - whatever answers there holds the port
  const held = await new Promise((ok) => { const c = net.connect({ port, host: '127.0.0.1' }); c.setTimeout(1500, () => { c.destroy(); ok(false); });
    c.once('connect', () => { c.destroy(); ok(true); }); c.once('error', () => ok(false)); });
  // THIS NODE ON ITS OWN PORT (kanban #734, measured 2026-10-29: an installed node run through the installer again - its own seat held the
  // port, and the check said "port-busy" every time, so direct could never be chosen): the nonce left in the node's home, and the node
  // answers it at GET /reach-nonce; a program on the port that does not answer it is another program, busy as before
  const nonceFile = home ? join(home, 'reach-nonce') : null;
  let own = false;
  if (held && nonceFile) {
    try {
      writeFileSync(nonceFile, nonce, { mode: 0o600 });
      const r = await fetcher(`http://127.0.0.1:${port}/reach-nonce`, { signal: AbortSignal.timeout(5000) });
      own = r.status === 200 && (await r.text()).trim() === nonce;
    } catch { own = false; }
    if (!own) rmSync(nonceFile, { force: true });
  }
  if (held && !own) return { ok: false, reached: false, port, diagnosis: { cause: 'port-busy', advice: `port ${port} is in use on this machine: choose another port, or stop what uses it` } };
  if (own) {
    try { return await askSeats({ port, nonce, seats, fetcher, ifaces, want, sh }); } finally { rmSync(nonceFile, { force: true }); }
  }
  const server = http.createServer((q, s) => { s.writeHead(q.url === '/reach-nonce' ? 200 : 404, { 'content-type': 'text/plain' }); s.end(q.url === '/reach-nonce' ? nonce : ''); });
  const listening = await new Promise((ok) => { server.once('error', (e) => ok(e)); server.listen({ port, host: '::', ipv6Only: false }, () => ok(null)); });
  if (listening) return { ok: false, reached: false, port, diagnosis: { cause: 'port-busy', advice: listening.code === 'EADDRINUSE' ? `port ${port} is in use on this machine: choose another port, or stop what uses it` : `cannot listen on port ${port}: ${listening.message}` } };
  try { return await askSeats({ port, nonce, seats, fetcher, ifaces, want, sh }); } finally { await new Promise((ok) => server.close(ok)); }
}

/** The seats asked to connect back to `port` for `nonce`; what they saw, and what blocks the port when none reached it. */
async function askSeats({ port, nonce, seats, fetcher, ifaces, want, sh }) {
  const answers = [];
  for (const seat of seats || await reachSeats({ fetcher })) {
    if (answers.filter((a) => a.ok).length >= want) break;
    try {
      const r = await fetcher(`${seat}/reach-check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ port, nonce }), signal: AbortSignal.timeout(15000) });
      const j = await r.json().catch(() => ({}));
      // only an IP address is kept from a seat (kanban #4874, prepub K-18): it becomes the node's URL and so a line of arena.conf, and
      // "1.2.3.4\nbitcoind_url=..." wrote a setting of the seat's choosing
      const address = typeof j.address === 'string' && net.isIP(j.address) ? j.address : null;
      answers.push({ seat, ok: r.status === 200 && j.ok === true, reached: Boolean(j.reached), address, status: r.status, why: typeof j.why === 'string' ? j.why.slice(0, 300) : null });
    } catch (e) { answers.push({ seat, ok: false, reached: false, why: e.message }); }
  }
  const asked = answers.filter((a) => a.ok);
  // NO ONE SEAT NAMES THE NODE'S ADDRESS (kanban #4826): the reached address becomes the node's direct URL and LND's externalip, and the
  // first seat that answered used to name it alone - a hostile seat said reached with its own IP and sat in the middle of every player and
  // channel peer. Reached now means at least two seats reached this machine and all of them saw the same address (v4-mapped v6 as v4)
  const canon = (a) => (a ? a.toLowerCase().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1') : null);
  const seen = new Set(asked.map((a) => canon(a.address)));
  const agreed = asked.length >= 2 && seen.size === 1 && !seen.has(null) ? [...seen][0] : null;
  const reached = agreed !== null && asked.every((a) => a.reached);
  const address = agreed || (seen.size > 1 ? null : (asked[0] && asked[0].address) || (answers.find((a) => a.address) || {}).address || null);
  return { ok: true, reached, address, port, answers, diagnosis: reached ? { cause: 'reachable', advice: `reachable from outside at ${address}:${port}` }
    : seen.size > 1 ? { cause: 'seats-disagree', advice: `the Arena seats saw this machine at different addresses (${[...seen].map(String).join(', ')}): direct connection is not trusted. Test again, or use a tunnel.` }
    : await diagnose({ address, port, asked: asked.length, ifaces, answers, sh }) };
}

/** What blocks the port: no seat answered, the host's own firewall (the public address is this machine's), or NAT (it is not). */
export async function diagnose({ address, port, asked, ifaces, answers = [], sh = run }) {
  if (!asked) {
    const v4private = answers.find((a) => a.status === 400 && a.address);
    if (v4private) return { cause: 'no-public-address', advice: `the seats see this machine as ${v4private.address}, which is not a public address (a carrier NAT or a VPN): nothing outside can connect to it. Use a tunnel.` };
    return { cause: 'unknown', advice: 'no Arena seat could be asked (no internet, or the seats are down): the check could not run. Try again, or use a tunnel.' };
  }
  const mine = address && localAddresses(ifaces).includes(address);
  if (mine) {
    const fw = await firewallTool(sh);
    return { cause: 'host-firewall', advice: `this machine holds the public address ${address} itself, so its own firewall drops port ${port}.`
      + (fw ? ` Open it with: ${fw.replace('PORT', port)}` : ` Open TCP ${port} in its firewall (and in your hosting provider's firewall, if it has one).`) };
  }
  const lan = localAddresses(ifaces).find((a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a));
  return { cause: 'nat', advice: `this machine is behind a router (public address ${address}${lan ? `, this machine ${lan}` : ''}): forward TCP ${port} on the router to ${lan || 'this machine'}:${port}, then test again - or use a tunnel.` };
}

const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 20000 }, (e, out, err) => resolve({ ok: !e, code: e && e.code, out: String(out), err: String(err) })));
async function firewallTool(sh) {
  if ((await sh('which', ['ufw'])).ok) return 'sudo ufw allow PORT/tcp';
  if ((await sh('which', ['firewall-cmd'])).ok) return 'sudo firewall-cmd --permanent --add-port=PORT/tcp && sudo firewall-cmd --reload';
  if ((await sh('which', ['nft'])).ok) return 'sudo nft add rule inet filter input tcp dport PORT accept';
  return null;
}

/** The default way (kanban #3891, after #3887): never "direct" (http://<ip>:<port> cannot be advertised on public networks, because
 * browsers on the https Arena page block mixed content). Tailscale Funnel on a machine that is on a tailnet (kanban #734), else the
 * permanent Cloudflare tunnel. */
export const defaultReach = (direct) => (direct && direct.tailnet ? 'tailscale' : 'permanent');

/** This machine's tailnet name when Tailscale runs and is logged in, else null (asks nothing of the tailnet, opens nothing). */
export async function tailnetName({ bin = 'tailscale', sh = run } = {}) {
  let s = null;
  try { s = JSON.parse((await sh(bin, ['status', '--json'])).out); } catch { s = null; }
  const dns = String((s && s.BackendState === 'Running' && s.Self && s.Self.DNSName) || '').replace(/\.$/, '');
  return dns || null;
}

/** What a direct check that did not reach this machine means, and the way that works instead (kanban #734: a machine behind a router
 * with no forward - or reached only over the tailnet, whose 100.x address the seats refuse as not public - is not reachable directly;
 * the installer opens no port on the router and says so). */
export const notReachedText = (d) => `not reachable directly from the internet (port ${d.port}${d.address ? ` at ${d.address}` : ''})${d.tailnet
  ? `. This machine is on your tailnet as ${d.tailnet}: choose Tailscale Funnel, which needs no port opened on your router`
  : ': open the port as the check says and test again, or choose a tunnel'}`;

// ---- the permanent tunnel: a named Cloudflare tunnel on the user's account ----

/** Where cloudflared keeps its login certificate and tunnel credentials. */
export const cloudflaredDir = (home = os.homedir()) => join(home, '.cloudflared');

/**
 * Step 1, login: `cloudflared tunnel login` prints a dash.cloudflare.com link; the user opens it, signs up or logs in, and picks the
 * domain the node's name goes under. Answers { ok, url, wait() -> { ok, why } } - wait() resolves when cert.pem is written.
 */
export function cloudflareLogin({ bin = 'cloudflared', dir = cloudflaredDir(), spawner = spawn, waitMs = 15 * 60000 }) {
  if (existsSync(join(dir, 'cert.pem'))) return Promise.resolve({ ok: true, url: null, wait: async () => ({ ok: true, why: 'already logged in' }) });
  return new Promise((resolve) => {
    let child;
    try { child = spawner(bin, ['tunnel', 'login'], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ ok: false, why: e.message }); return; }
    let log = '', sent = false;
    const done = new Promise((ok) => {
      const timer = setTimeout(() => { child.kill('SIGTERM'); ok({ ok: false, why: `no login within ${waitMs / 60000} min` }); }, waitMs);
      child.on('exit', (code) => { clearTimeout(timer); ok(existsSync(join(dir, 'cert.pem')) ? { ok: true } : { ok: false, why: `cloudflared login ended (${code}) without a certificate: ${log.trim().split('\n').pop()}` }); });
    });
    const read = (d) => { log += d; const m = /https:\/\/dash\.cloudflare\.com\/argotunnel\S+/.exec(log); if (m && !sent) { sent = true; resolve({ ok: true, url: m[0], wait: () => done }); } };
    child.stdout.on('data', read); child.stderr.on('data', read);
    child.on('error', (e) => { if (!sent) resolve({ ok: false, why: e.code === 'ENOENT' ? `${bin} is not installed` : e.message }); });
    setTimeout(() => { if (!sent) { sent = true; resolve({ ok: false, why: `cloudflared printed no login link: ${log.trim().split('\n').pop() || 'nothing'}` }); } }, 30000);
  });
}

/**
 * Step 2: the tunnel and its name. Creates (or reuses) tunnel `name`, routes `hostname` (under a domain of that account) to it, and
 * writes its config for the node's port. Answers { ok, id, config, why }.
 */
export async function cloudflareTunnel({ bin = 'cloudflared', name, hostname, port, home, dir = cloudflaredDir(), sh = run }) {
  let id = null;
  const list = await sh(bin, ['tunnel', 'list', '--output', 'json', '--name', name]);
  try { const l = JSON.parse(list.out || '[]'); if (l.length) id = l[0].id; } catch { /* none */ }
  if (!id) {
    const c = await sh(bin, ['tunnel', 'create', name]);
    const m = /with id ([0-9a-f-]{36})/.exec(c.out + c.err);
    if (!m) return { ok: false, why: `cloudflared tunnel create failed: ${(c.err || c.out).trim().slice(0, 300)}` };
    id = m[1];
  }
  const route = await sh(bin, ['tunnel', 'route', 'dns', '--overwrite-dns', id, hostname]);
  if (!route.ok) return { ok: false, why: `the name ${hostname} could not be routed (is its domain on this Cloudflare account?): ${(route.err || route.out).trim().slice(0, 300)}` };
  const creds = join(dir, `${id}.json`);
  if (!existsSync(creds)) return { ok: false, why: `no credentials for tunnel ${id} in ${dir} (${readdirSync(dir).join(', ')})` };
  const config = join(home, 'cloudflared.yml');
  writeFileSync(config, `# the node's permanent tunnel, written by the installer\ntunnel: ${id}\ncredentials-file: ${creds}\ningress:\n  - hostname: ${hostname}\n    service: http://127.0.0.1:${port}\n  - service: http_status:404\n`, { mode: 0o600 });
  return { ok: true, id, config };
}

// ---- a permanent name through Tailscale Funnel (2026-10-18: "add Tailscale funnel support so permanent tunnel with Tailscale") ----
// The machine is on the user's tailnet already (tailscale up). `tailscale funnel --bg` keeps the route in tailscaled's own config, across
// restarts, so the node needs no tunnel service: https://<machine>.<tailnet>.ts.net (or :8443 / :10000 - the ports Funnel allows) goes
// to the node's port on 127.0.0.1. A Funnel port this machine already serves for something else is left alone (memory: a plain `serve`
// once turned a whole :443 tailnet-only), the next free one is used; a port already pointing at this node is kept.
export const FUNNEL_PORTS = Object.freeze([443, 8443, 10000]);
export async function tailscaleFunnel({ bin = 'tailscale', port, sh = run }) {
  const st = await sh(bin, ['status', '--json']);
  let s = null;
  try { s = JSON.parse(st.out); } catch { s = null; }
  if (!s) return { ok: false, why: st.code === 'ENOENT' || /not found|ENOENT|not recognized/i.test(st.err || '') ? 'Tailscale is not installed: install it from tailscale.com and run "tailscale up"' : `tailscale status failed: ${(st.err || st.out || '').trim().slice(0, 200)}` };
  if (s.BackendState !== 'Running') return { ok: false, why: `Tailscale is ${s.BackendState || 'not running'}: run "tailscale up" and log in` };
  const dns = String((s.Self && s.Self.DNSName) || '').replace(/\.$/, '');
  if (!dns) return { ok: false, why: 'this machine has no tailnet name: turn on MagicDNS and HTTPS certificates in the Tailscale admin console' };
  const target = `http://127.0.0.1:${port}`;
  let web = {};
  try { web = (JSON.parse((await sh(bin, ['funnel', 'status', '--json'])).out || '{}').Web) || {}; } catch { web = {}; }
  const proxyOf = (p) => { const h = web[`${dns}:${p}`]; return h && h.Handlers ? Object.values(h.Handlers).map((x) => x.Proxy).filter(Boolean) : null; };
  const mine = FUNNEL_PORTS.find((p) => (proxyOf(p) || []).includes(target));
  const httpsPort = mine || FUNNEL_PORTS.find((p) => !proxyOf(p));
  if (!httpsPort) return { ok: false, why: `every Funnel port (${FUNNEL_PORTS.join(', ')}) of ${dns} serves something else already` };
  if (!mine) {
    const f = await sh(bin, ['funnel', '--bg', `--https=${httpsPort}`, target]);
    if (!f.ok) return { ok: false, why: `tailscale funnel failed (Funnel must be allowed for this machine in the tailnet's access controls): ${(f.err || f.out || '').trim().slice(0, 300)}` };
  }
  return { ok: true, url: `https://${dns}${httpsPort === 443 ? '' : `:${httpsPort}`}`, httpsPort, host: dns };
}

/** The tunnel's command: the permanent one by its config, the quick one by the node's port. */
export const tunnelArgsOf = ({ bin, mode, config, port }) => (mode === 'permanent'
  ? [bin, 'tunnel', '--no-autoupdate', '--config', config, 'run'] : [bin, 'tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`]);

/** The tunnel's systemd unit (its name is read from the journal for a quick tunnel). */
export function tunnelUnit({ bin, mode, config, port }) {
  const exec = tunnelArgsOf({ bin, mode, config, port }).join(' ');
  return `# The Arena node's ${mode} Cloudflare tunnel, written by the installer.
[Unit]
Description=Bitcoin Arena ${mode} tunnel
After=network-online.target arena-node.service
Wants=network-online.target

[Service]
ExecStart=${exec}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;
}

/** Read a quick tunnel's current name from its unit's journal. */
// ON macOS AND WINDOWS THE TUNNEL'S SERVICE WRITES TO <home>/tunnel.log (launchd's StandardOutPath, the task's redirect), not to a journal
// (measured on the test host 2026-10-18, rc.4: "the node runs, but not at its public address: the quick tunnel gave no name" while the log
// held it); the newest name there is the running tunnel's - the file keeps every start's.
// `sinceMs`: only a name cloudflared logged at or after that time (its lines carry their own UTC time) - after a restart the journal and
// the log still hold the previous run's name, which is gone (measured in the Linux VM 2026-10-18, rc.6: the reinstall tested the old
// name, HTTP 530, while the new one was logged 5 s after the restart).
export const tunnelNameSince = (text, sinceMs = null) => {
  const lines = String(text).split('\n').filter((l) => /\.trycloudflare\.com/.test(l));
  const fresh = sinceMs === null ? lines : lines.filter((l) => { const m = /(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)/.exec(l); return m && Date.parse(m[1]) >= Math.floor(sinceMs / 1000) * 1000; });
  return quickTunnelName(fresh.join('\n'));
};
// THE LOG'S TAIL, NOT THE WHOLE LOG (kanban #4694): <home>/tunnel.log is never rotated, and a stranger grows it at will (one ERR line per
// request he aborts); read whole, it cost memory and CPU every 20-60 s and past V8's string limit (~512 MiB) the read threw, the catch
// gave '', and the node never followed its new tunnel name again. Read backwards from the end in growing tails (1, 8, 64 MiB) until a
// tunnel name is in it (quickTunnelName: any other line naming the domain is no reason to stop, kanban #6230) - bounded, and the newest name
// is the one wanted; a cut first line is dropped (a half name is no name).
export const tunnelLogTail = (file, tails = [1 << 20, 8 << 20, 64 << 20]) => {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    let text = '';
    for (const bytes of tails) {
      const n = Math.min(size, bytes), buf = Buffer.alloc(n);
      readSync(fd, buf, 0, n, size - n);
      text = buf.toString('utf8');
      if (n < size) text = text.slice(text.indexOf('\n') + 1);
      if (n >= size || quickTunnelName(text)) break;
    }
    return text;
  } finally { closeSync(fd); }
};
// THIS NODE'S TUNNEL UNIT BY DEFAULT (measured on the test host 2026-10-19, 2026.1.0 installed as a second node, instance t471: the wizard's
// service step said "the quick tunnel gave no name" while arena-tunnel--t471.service had logged its trycloudflare name - the default read
// arena-tunnel.service, the first node's unit, which the test host does not have)
export async function quickTunnelUrl({ unit = `${named('arena-tunnel')}.service`, sh = run, waitMs = 45000, home = null, platform = process.platform, readLog = tunnelLogTail, sinceMs = null }) {
  const until = Date.now() + waitMs;
  do {   // it looks once however short the wait (kanban #7692)
    let text = '';
    if (platform === 'linux') text = (await sh('journalctl', ['--user', '-u', unit, '-o', 'cat', '--no-pager', '-n', '200'])).out;
    else if (home) { try { text = readLog(join(home, 'tunnel.log')); } catch { text = ''; } }
    const url = tunnelNameSince(text, sinceMs);
    if (url) return url;
    await new Promise((ok) => setTimeout(ok, 1500));
  } while (Date.now() < until);
  return null;
}

/**
 * Is the node reachable at a public https URL? Asked from here, through Cloudflare's edge and back: GET <url>/identity must be this
 * node's key. Answers { ok, ms, why }.
 */
// A NEW QUICK TUNNEL'S NAME TAKES LONGER THAN 30 s TO RESOLVE everywhere (measured 2026-10-18 in the Linux VM, rc.6: ENOTFOUND for all 10
// tries 3 s apart, then HTTP 200 a few minutes later): about 2 minutes of tries before the install step says it failed.
// NOT ENOUGH (measured on the test host 2026-10-19, 2026.1.0 fresh install: the tunnel registered 11:34:54Z, its name had no record even
// at 1.1.1.1 until 11:39:39Z, 4 min 45 s; the wizard's service step had failed with ENOTFOUND at ~2 min): 120 tries, about 8 minutes.
export async function testPublicUrl({ url, identity, fetcher = fetch, tries = 120, waitMs = 4000 }) {
  let why = 'not tried';
  for (let i = 0; i < tries; i++) {
    const t0 = Date.now();
    try {
      const r = await fetcher(`${url}/identity`, { signal: AbortSignal.timeout(10000) });
      const b = Buffer.from(await r.arrayBuffer()).toString('hex');
      if (r.status === 200 && b === identity) return { ok: true, ms: Date.now() - t0 };
      why = r.status === 200 ? 'another node answers there' : `HTTP ${r.status}`;
    } catch (e) { why = e.cause ? e.cause.code || e.message : e.message; }
    if (i < tries - 1) await new Promise((ok) => setTimeout(ok, waitMs));
  }
  return { ok: false, why: `${url} does not answer as this node: ${why}` };
}

// A QUICK TUNNEL THAT NEVER ANSWERS IS STARTED AGAIN (kanban #704, the owner's 2026.1.9.8 install 2026-10-26: "Testing its public address"
// past 322 s, through only after the install was started again - which starts a new tunnel): a new name answered after 4 min 45 s at worst
// (2026-10-19), so 3 min on the first name, then a new tunnel (`newTunnel` restarts it, follows its name into the node's files and
// restarts the node on it, answering the name) and 4 min on that, twice. Answers { reachTest, url } - url the name tested last.
export async function testWithNewTunnels({ url, identity, fetcher = fetch, newTunnel, test = testPublicUrl, log = () => {}, firstTries = 45, laterTries = 60, tunnels = 3, waitMs = 4000 }) {
  let reachTest = null;
  for (let k = 0; k < tunnels; k++) {
    reachTest = await test({ url, identity, fetcher, tries: k === 0 ? firstTries : laterTries, waitMs });
    if (reachTest.ok || k === tunnels - 1) break;
    log(`[service] ${reachTest.why}; starting a new quick tunnel`);
    const next = await newTunnel();
    if (next) url = next;
    log(`[service] the new tunnel: ${url}`);
  }
  return { reachTest, url };
}

/**
 * ANSWERED FROM OUTSIDE, NOT ONLY FROM HERE (kanban #3932, the owner 2026-11-28: an outside node installed on a Tailscale Funnel name passed
 * the install - this machine resolves its own *.ts.net name inside the tailnet - and timed out for everyone else, so it was never drawn).
 * After testPublicUrl, live seats (`seats`, the site's list: reachSeats) are asked GET /reach-probe?node=<identity>&url=<url>
 * (arena-node address-check.js outsideCheck): each dials the address itself. Tried `tries` times `waitMs` apart (a new name can take minutes
 * to resolve everywhere). Answers { ok, why?, fix?, check } - not ok when a seat could not reach it and none could; ok with `unchecked` when
 * no seat could check at all (seats down or too old to take an address), so a seat outage does not stop every install.
 */
export async function outsideReachTest({ url, identity, mode = null, seats = null, fetcher = fetch, tries = 6, waitMs = 30000, log = () => {} }) {
  const { outsideCheck, fixSteps } = await import('../../arena-node/src/address-check.js');
  const list = (seats || await reachSeats({ fetcher })).map((u) => [Math.random(), u]).sort((a, b) => a[0] - b[0]).map((x) => x[1]).slice(0, 3);
  // kanban #4536: one seat answering "not reached" must not fail an honest install the other seats reached (a single hostile or badly
  // routed seat of the three drawn failed about 3 of 7 installs, with the wrong "fix your tunnel" advice). Reached by `need` seats and by
  // more seats than said no: ok, the dissent logged and kept in check.why. A majority that cannot reach it still fails the install.
  const need = Math.min(2, list.length);
  const passes = (x) => x && x.reached >= need && x.reached > 0 && x.reached > x.failed;
  let c = null;
  for (let i = 0; i < tries; i++) {
    c = await outsideCheck({ url, node: identity, seats: list, fetchFn: fetcher, need });
    if (c.ok) return { ok: true, check: c };
    if (passes(c)) { log(`[service] outside check: reached by ${c.reached} of ${c.asked} seats; ${c.why}`); return { ok: true, check: c, dissent: c.why }; }
    if (c.why && !c.asked) break;   // an address no node may have: no seat is asked, no use trying again
    log(`[service] outside check ${i + 1} of ${tries}: ${c.why}`);
    if (i < tries - 1) await new Promise((ok) => setTimeout(ok, waitMs));
  }
  if (c && c.asked && !c.failed && !c.reached) return { ok: true, unchecked: true, why: c.why, check: c };
  if (c && c.reached > 0 && !c.failed) return { ok: true, check: c };
  const fix = fixSteps({ url, mode });
  return { ok: false, check: c, fix, why: `${(c && c.why) || `${url} was not reached from outside`}. Fix (${fix.title}): ${fix.steps.join(' ')} Then run the installer again.` };
}
