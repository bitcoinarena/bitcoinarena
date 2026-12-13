#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HUB'S RETURN-CHANNEL WATCHER (hub-return.js): every minute, a channel back to each new gateway that opened one to this LND.
//
//     hub-return-watch --rest https://127.0.0.1:8182 --lnddir /srv/arena/lnd-testnet4-c --state <file.json> [--gateways <keys.json>]
//
// kanban #4564: a return channel whose peer no longer holds a channel to the hub is closed again (cooperatively, else alone);
// --gateways (a JSON array of gateway node keys, read each minute) admits only those; unreadable: nobody (fail closed).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { lndChannels, lndFunds, lndOpenTo, lndClose } from '../src/lnd.js';
import { hubReturnTick } from '../src/hub-return.js';
const a = process.argv.slice(2); const opt = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const lnddir = opt('--lnddir'), file = opt('--state'), gwFile = opt('--gateways');
const cfg = { restUrl: opt('--rest'), tlsCert: join(lnddir, 'tls.cert'), macaroon: join(lnddir, 'data/chain/bitcoin/testnet4/admin.macaroon') };
const log = (l) => console.log(`${new Date().toISOString()} ${l}`);
let last = '';
const run = async () => {
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  let gws = null; if (gwFile) { try { gws = new Set(JSON.parse(readFileSync(gwFile, 'utf8')).map((k) => String(k).toLowerCase())); } catch { gws = new Set(); } }
  const close = async (c) => { const r = await lndClose(cfg, c); return r.ok ? r : lndClose(cfg, { ...c, force: true }); };
  let r; try { r = await hubReturnTick({ channels: () => lndChannels(cfg), funds: () => lndFunds(cfg), openTo: (o) => lndOpenTo(cfg, o), close,
    isGateway: gws ? (pk) => gws.has(String(pk).toLowerCase()) : null, state, log }); } catch (e) { r = { why: e.message }; }
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
  if (r.why !== last) { log(r.why); last = r.why; }
};
await run();
setInterval(run, 60000);
