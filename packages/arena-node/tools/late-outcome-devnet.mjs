#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THREE SEATS DOWN OVER A MARKET'S DEADLINE, ON A DEVNET (kanban #7117, ruling 19718): the devnet of tools/devnet.mjs, an Up or Down round both sides of which are
// already bought and filled. This script
//   1. waits for the window's end and ends each of the three seats (its process group, by its pid file) the moment it has served its signed word on the
//      outcome - so five of seven sign, and the three never see the attestation;
//   2. combines the seven words and hands the attestation to the four seats that are up, in time;
//   3. starts the three again 40 s after the deadline;
//   4. prints every seat's market state and settlement until all is settled, or 15 min.
// Run once with the seats on the tree before (`devnet.mjs move <n> <tree> <fed>`) and once on the new one. Before: the three stay VOID and the round is never settled.
// After: "taken after the deadline" in the three seats' logs, FINAL at seven, ACCEPTED, and the winner's wallet has grown.
//   DEVNET_DIR=... DEVNET_BASE_PORT=... node tools/late-outcome-devnet.mjs <round id> [5,6,7]      exit 0: settled, 1: not, 2: the case did not come about
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { devnetPorts } from './devnet-plan.mjs';
import { combine, wordFromJson } from '../../arena-attestor/src/attestor.js';
import { marketDeadlineOf } from '../src/game-market.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const rid = String(process.argv[2] || '').toLowerCase(), D = process.env.DEVNET_DIR;
const away = (process.argv[3] || '5,6,7').split(',').map(Number);
const PLAN = devnetPorts(Number(process.env.DEVNET_BASE_PORT || 24000));
if (!/^[0-9a-f]{64}$/.test(rid) || !D || away.length !== 3 || away.some((n) => !PLAN.nodes[n - 1])) { console.error('usage: DEVNET_DIR=<dir> late-outcome-devnet.mjs <round id> [three seats, 5,6,7]'); process.exit(2); }
const base = (n) => `http://127.0.0.1:${PLAN.nodes[n - 1]}`, all = PLAN.nodes.map((_, k) => k + 1), up = all.filter((n) => !away.includes(n));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (step, o = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), step, ...o }));
const ask = async (n, path, o = {}) => { try { return await fetch(base(n) + path, { signal: AbortSignal.timeout(5000), ...o }); } catch { return null; } };
const json = async (n, path) => { const r = await ask(n, path); try { return r && r.ok ? await r.json() : null; } catch { return null; } };
const stop = (code, why) => { say(code ? 'stopped' : 'done', { why }); process.exit(code); };

const got = await ask(up[0], `/round?id=${rid}`);
if (!got || !got.ok) stop(2, `seat ${up[0]} holds no such round`);
const c = decodeRoundContract(new Uint8Array(await got.arrayBuffer()));
let manifest = null;
for (const f of JSON.parse(readFileSync(join(D, 'games.json'), 'utf8'))) { const { GAME } = await import(pathToFileURL(f).href); if (toHex(GAME.gameId) === toHex(c.gameId)) manifest = GAME.manifest; }
if (!manifest) stop(2, 'the round\'s game is not in games.json');
const deadlineMs = Number(marketDeadlineOf(manifest, c)), endMs = Number(c.entryCloseMs);
const keys = []; for (const n of all) keys.push(new Uint8Array(await (await ask(n, '/identity')).arrayBuffer()));
say('round', { rid, entryClose: new Date(endMs).toISOString(), deadline: new Date(deadlineMs).toISOString(), away });

while (Date.now() < endMs) await wait(Math.min(5000, Math.max(1, endMs - Date.now())));
const words = new Map(), left = new Set(away);
const readWord = async (n) => { const j = await json(n, `/attestation-word?round=${rid}`); const w = j && j.body ? wordFromJson(j) : null; if (w) words.set(n, w); return w; };
await Promise.all(away.map(async (n) => {
  while (left.has(n) && Date.now() < deadlineMs) {
    if (await readWord(n)) {
      const p = JSON.parse(readFileSync(join(D, 'pids', `node-${n}.pid`), 'utf8'));
      process.kill(-p.pgid, 'SIGKILL');
      left.delete(n); say('seat ended', { seat: n, pid: p.pid, outcome: words.get(n).body.outcome });
    } else await wait(100);
  }
}));
if (left.size) stop(2, `seats ${[...left]} gave no word before the deadline`);
let att = null;
while (!att && Date.now() < deadlineMs - 5000) {
  for (const n of up) if (!words.has(n)) await readWord(n);
  att = combine([...words.values()], { attestors: keys, threshold: 5, verify: (s, m, k) => schnorr.verify(s, m, k) });
  if (!att) await wait(1000);
}
if (!att) stop(2, `only ${words.size} words, or not five over one outcome`);
const posted = {};
for (const n of up) { const r = await ask(n, `/outcome?round=${rid}`, { method: 'POST', body: att.bytes }); posted[n] = r && r.status; }
const states = async () => Object.fromEntries(await Promise.all(all.map(async (n) => [n, ((await json(n, `/outcome?round=${rid}`)) || {}).market || 'down'])));
const held = await states();
say('attested', { signers: att.signers, outcome: att.body.outcome, posted, held });
if (up.some((n) => held[n] !== 'ATTESTED')) stop(2, 'the four seats do not all hold the outcome');

while (Date.now() < deadlineMs + 40000) await wait(1000);
for (const n of away) { execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'devnet.mjs'), 'restart', String(n)], { stdio: 'inherit', env: process.env }); }
for (const end = Date.now() + 15 * 60000; Date.now() < end; await wait(10000)) {
  const s = Object.fromEntries(await Promise.all(all.map(async (n) => [n, ((await json(n, `/lock-settlement?round=${rid}`)) || {}).state || null])));
  say('after', { markets: await states(), settlement: s });
  if (Object.values(s).includes('ACCEPTED')) {
    for (const n of away) { let line = null; try { line = readFileSync(join(D, 'logs', `node-${n}.log`), 'utf8').split('\n').find((l) => l.includes(rid.slice(0, 16)) && l.includes('taken after the deadline')); } catch { /* none */ } say('seat log', { seat: n, line: line || null }); }
    stop(0, 'settled');
  }
}
stop(1, 'not settled in 15 min');
