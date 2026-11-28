#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3967: WHAT THE PAGE LISTS AGAINST WHAT THE CENSUS LISTS, on a live network, read-only. The page's own code: the census of a
// round as the page checks it (committee.js clientCommittee, against the chain headers), then GET /games of the census nodes
// (games.js fetchGames). Prints each game with the page's `listed` and the census rule's verdict on the same checked census.
//
//   NODES=<url,url,...> [ROUND=<id>] node packages/arena-client/tools/listing-measure-3967.mjs
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { clientCommittee, newestCheckedCensus } from '../src/committee.js';
import { fetchGames } from '../src/games.js';
import { pageCurve } from '../src/page-curve.js';
import { censusListing } from '../../arena-protocol/src/game-listing.js';

const nodes = String(process.env.NODES || '').split(',').map((s) => s.trim()).filter(Boolean);
if (!nodes.length) { console.error('NODES is needed'); process.exit(2); }
let roundId = process.env.ROUND;
if (!roundId) {
  const got = await (await fetch(`${nodes[0]}/rounds`)).json();
  const list = Array.isArray(got) ? got : got.rounds;
  roundId = typeof list[0] === 'string' ? list[0] : list[0].id || list[0].roundId;
}
const round = { ...decodeRoundContract(new Uint8Array(await (await fetch(`${nodes[0]}/round?id=${roundId}`)).arrayBuffer())), id: fromHex(roundId) };
const committee = await clientCommittee(roundId, round, nodes, { curve: pageCurve, compare: false });
const census = newestCheckedCensus();
console.log(JSON.stringify({ round: roundId.slice(0, 16), committeeOk: committee.ok, why: committee.ok ? null : committee.why, censusHeight: census && census.height, censusNodes: census && census.nodes, rows: census && census.entries.length }));
if (!census) process.exit(1);
const rule = censusListing(census.entries);
const got = await fetchGames({ nodes });
let differ = 0;
for (const g of got.games) {
  const r = rule.get(g.id) || { listed: false, nodes: 0, bps: 0 };
  if (r.listed !== g.listed) differ++;
  console.log(JSON.stringify({ game: `${g.name} v${g.manifest.version}`, id: g.id.slice(0, 8), pageListed: g.listed, censusListed: r.listed, nodes: r.nodes, bps: r.bps }));
}
const notServed = [...rule.entries()].filter(([id, r]) => r.listed && !got.games.some((g) => g.id === id)).map(([id]) => id.slice(0, 8));
console.log(JSON.stringify({ games: got.games.length, listedByPage: got.games.filter((g) => g.listed).length, listedByCensus: [...rule.values()].filter((r) => r.listed).length, differ, listedButNotServed: notServed, refused: got.refused.length }));
