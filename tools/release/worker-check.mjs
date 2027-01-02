#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8616: asks the site's Worker every path of deploy/testnet-site/paths.json before and after a deploy. GET only.
//   node tools/release/worker-check.mjs <live address> [<second address: deployed or local>]
// One line per path; exit 1 when an answer differs from the list (so two sites that both pass are alike on every path), 2 on wrong use.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';

const USE = 'use: node tools/release/worker-check.mjs <live address> [<second address>]';
const sites = process.argv.slice(2);
if (sites.length < 1 || sites.length > 2 || !sites.every((s) => /^https?:\/\//.test(s))) { console.error(USE); process.exit(2); }
const LIST = JSON.parse(readFileSync(new URL('../../deploy/testnet-site/paths.json', import.meta.url), 'utf8'));

// the status and, for a redirect, its target without the search part (a target on the asked site as its path alone)
const ask = (site, row) => new Promise((done) => {
  const url = new URL(row.path, site);
  // plain headers: fetch() does not send an upgrade
  const headers = row.upgrade ? { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64') } : {};
  const req = (url.protocol === 'https:' ? https : http).request(url, { headers, agent: false });
  const answer = (res, socket) => {
    let location;
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      const to = new URL(res.headers.location, url);
      location = to.origin === url.origin ? to.pathname : to.origin + to.pathname;
    }
    done({ status: res.statusCode, location });
    socket.destroy();
  };
  req.on('response', (res) => answer(res, res.socket));
  req.on('upgrade', (res, socket) => answer(res, socket));
  req.on('error', (err) => done({ status: `no answer (${err.code || err.message})` }));
  req.setTimeout(15000, () => req.destroy(new Error('15 s')));
  req.end();
});
const say = (a) => a.location ? `${a.status} -> ${a.location}` : `${a.status}`;

let different = 0;
for (const row of LIST) {
  const got = await Promise.all(sites.map((s) => ask(s, row)));
  const ok = got.every((a) => a.status === row.status && a.location === row.location);
  if (!ok) different++;
  console.log(`${ok ? 'ok  ' : 'DIFF'} ${row.path.padEnd(22)} ${ok ? say(row) : `list: ${say(row)} | ${sites.map((s, i) => `${s}: ${say(got[i])}`).join(' | ')}`}`);
}
console.log(different ? `${different} of ${LIST.length} paths differ from the list` : `all ${LIST.length} paths as the list says`);
process.exit(different ? 1 : 0);
