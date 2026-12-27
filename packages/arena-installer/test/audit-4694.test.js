// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// LONG-RUNNING: <home>/tunnel.log (macOS launchd StandardOutPath, Windows redirect) is never rotated - node-services.js itself says "the
// log grows without end" and reviveDeadTunnel (#1120) reads only its last 256 KiB. quickTunnelUrl (the custody agent's followTunnelNow
// every minute, the workers keeper every 20 s, bitcoinarena status) still reads the WHOLE file as one utf8 string. Once the log is past
// V8's string limit (buffer.constants.MAX_STRING_LENGTH, ~512 MiB: cloudflared writes one ERR line per request a client aborts, so a
// stranger speeds it up), readFileSync(..., 'utf8') throws ERR_STRING_TOO_LONG, the catch turns it into '' and the newest tunnel name
// is never found: after the next tunnel restart (a reboot, or reviveDeadTunnel's own restart) the node keeps announcing the dead name.
//
// Safe behaviour: the newest name is read from the log's tail, as reviveDeadTunnel reads it, however long the log has grown.
//
// A 512 MiB file is not written here (the test machines are shared): node:fs readFileSync is wrapped so that reading tunnel.log WHOLE
// as utf8 throws the error Node throws for a file past MAX_STRING_LENGTH; any tail read (openSync/readSync, a stream) reads the real file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants } from 'node:buffer';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const realRead = fs.readFileSync;
fs.readFileSync = function (file, opts) {
  const enc = typeof opts === 'string' ? opts : opts && opts.encoding;
  if (String(file).endsWith('tunnel.log') && enc) {
    const e = new Error(`Cannot create a string longer than 0x${constants.MAX_STRING_LENGTH.toString(16)} characters`);
    e.code = 'ERR_STRING_TOO_LONG';
    throw e;
  }
  return realRead.apply(this, arguments);
};
syncBuiltinESMExports();

const { quickTunnelUrl } = await import('../src/reach.js');

const NAME = 'https://brave-lion-north-sea.trycloudflare.com';
const lines = [
  '2026-12-01T03:30:01Z INF Requesting new quick Tunnel on trycloudflare.com...',
  '2026-12-01T03:30:04Z INF |  https://old-tunnel-name-gone.trycloudflare.com  |',
  ...Array(200).fill('2026-12-05T10:00:00Z ERR  error="Incoming request ended abruptly: context canceled" connIndex=0 event=1 ingressRule=0 originService=http://127.0.0.1:8402'),
  '2026-12-11T22:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...',
  `2026-12-11T22:00:03Z INF |  ${NAME}  |`,
  '2026-12-11T22:00:04Z INF Registered tunnel connection connIndex=0 connection=6cecb162 event=0 ip=198.41.200.73 location=ams01 protocol=quic',
];

test('a quick tunnel log past V8\'s string limit still gives the newest tunnel name (read from its tail, as reviveDeadTunnel reads it)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wf20-tunnel-log-'));
  writeFileSync(join(home, 'tunnel.log'), lines.join('\n') + '\n');
  const url = await quickTunnelUrl({ home, platform: 'darwin', waitMs: 50 });
  assert.equal(url, NAME, 'the custody agent and the workers keeper must find the running tunnel\'s name; null leaves the node announcing a dead address after the next tunnel restart');
});

test('kanban #4694: the name is still found when more than the first tail of ERR lines follows it (bounded growing tails)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wf20-tunnel-log-'));
  const err = '2026-12-05T10:00:00Z ERR  error="Incoming request ended abruptly: context canceled" connIndex=0 event=1 ingressRule=0 originService=http://127.0.0.1:8402\n';
  writeFileSync(join(home, 'tunnel.log'), lines.join('\n') + '\n' + err.repeat(Math.ceil((3 << 20) / err.length)));
  assert.equal(await quickTunnelUrl({ home, platform: 'win32', waitMs: 50 }), NAME);
});

// kanban #6230: the node's tunnel name is read from cloudflared's banner line only
const OTHER = 'https://some-other-persons-tunnel.trycloudflare.com';
const asked = `2026-12-12T10:00:00Z ERR Request failed error="Incoming request ended abruptly: context canceled" connIndex=0 dest=${NAME}/identity?x=${OTHER} event=0 type=http`;
const framed = `2026-12-12T10:00:01Z ERR Request failed connIndex=0 dest=${NAME}/?x=|  ${OTHER}  | event=0 type=http`;
const nameOf = async (all, o = {}) => {
  const home = mkdtempSync(join(tmpdir(), 'wf20-tunnel-log-'));
  writeFileSync(join(home, 'tunnel.log'), all.join('\n') + '\n');
  return quickTunnelUrl({ home, platform: 'darwin', waitMs: 50, ...o });
};

test('#6230 the tunnel\'s name is taken from the banner line only', async () => {
  assert.equal(await nameOf([...lines, asked, framed, `${asked} dest=${OTHER}`]), NAME);
  assert.equal(await nameOf([...lines, asked], { sinceMs: Date.parse('2026-12-11T22:00:00Z') }), NAME);
  assert.equal(await nameOf([asked, framed]), null, 'no banner: no name');
  // and many of them after the banner do not end the tail's read before it
  assert.equal(await nameOf([...lines, ...Array(Math.ceil((3 << 20) / asked.length)).fill(asked)]), NAME);
  // a later start's banner is the name, journal form too (no time before INF)
  assert.equal(await nameOf([...lines, asked, 'INF |  https://fresh-name-after-restart.trycloudflare.com    |']), 'https://fresh-name-after-restart.trycloudflare.com');
});
