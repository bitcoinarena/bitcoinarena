// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q93 collusion client 1: the #2761/#1908 fix ("need sources agree on every block", need = max(least, 2)) holds against ONE
// header source only. Two colluding seats among the four picked header sources (committee.js readChain -> headerSources, 4 of the
// round's seats at random) both answer the real chain plus the same free-mined headers (bits 0x207fffff: any hash meets them;
// chainWork checks no pow limit). Two sources now "hold every block", the honest answers count as lag, and agreedChain answers the
// colluders' forged tip - whose timestamps, hashes and merkle roots they chose (the beacon of a round whose committee time is past
// the honest tip, any depth for a block of theirs). Safe behaviour: no header only the two colluders hold is in the agreed chain
// while two other answering sources stop at the honest tip (a minority of the answering sources must not set the tip; or headers
// easier than the network's pow limit carry no work).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { agreedChain, headerSources } from '../src/headers.js';

const MAINNET = [
  '00000020c61dd21dd5f1c3d2e556d83f74ece599a256f658947434000000000000000000'
  + 'c11119defe5057e0b57a56e02ed4249746085414f4111daeeb7838a079aaf843bf09385a'
  + '45960018151b5421',
  '00000020ecf348128755dbeea5deb8eddf64566d9d4e59bc65d485000000000000000000'
  + '901f0d92a66ee7dcefd02fa282ca63ce85288bab628253da31ef259b24abe8a0470a385a'
  + '45960018e8d672f8',
  '000000201929eb850a74427d0440cf6b518308837566cd6d0662790000000000000000001f'
  + '6231ed3de07345b607ec2a39b2d01bec2fe10dfb7f516ba4958a42691c95316d0a385a45'
  + '9600185599fc5c',
].map(fromHex);

test('two colluding header sources of four cannot put free-mined headers on top of the agreed chain', async () => {
  // the colluders' tip: 12 blocks whose merkle roots and hashes they choose, each mined in a few tries at bits 0x207fffff
  let prev = blockHashOf(MAINNET[2]);
  const forged = [];
  for (let i = 0; i < 12; i++) {
    const { header } = blockOf(hash256, [new Uint8Array(32).fill(0xa0 + i)], { previous: prev, time: 0x5a390000 + i * 600 });
    forged.push(header); prev = blockHashOf(header);
  }
  const mk = (tag, headers) => { const p = async () => headers; p.tag = tag; return p; };
  // the four sources headerSources picks (HEADER_SOURCES_ASKED = 4): two honest seats, two colluding seats of the round's seven
  const providers = [mk('https://seat-a', MAINNET), mk('https://seat-b', MAINNET),
    mk('https://colluder-1', [...MAINNET, ...forged]), mk('https://colluder-2', [...MAINNET, ...forged])];
  const got = await agreedChain(providers, { anchor: blockHashOf(MAINNET[0]) });
  const answered = got.ok ? got.headers.map((h) => toHex(blockHashOf(h))) : [];
  const fake = forged.map((h) => toHex(blockHashOf(h)));
  const taken = fake.filter((h) => answered.includes(h)).length;
  assert.equal(taken, 0,
    `two colluding sources of four set the agreed tip: ${answered.length} headers answered (agreed: ${got.agreed}, from provider ${got.from}), `
    + `${taken} of them free-mined headers no honest source holds; honest tip ${toHex(blockHashOf(MAINNET[2]))}, answered tip ${answered[answered.length - 1]}`);
});

test('how often two colluding seats of seven are both among the four header sources picked', () => {
  // committee.js readChain asks headerSources(nodes) - 4 distinct seats at random. Shown, not asserted: P = (4/7)*(3/6) = 2/7
  const nodes = Array.from({ length: 7 }, (_, i) => `https://seat-${i}.test`);
  let both = 0; const runs = 7000;
  let seed = 1; const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let r = 0; r < runs; r++) { const p = headerSources(nodes, { random }); if (p.includes(nodes[5]) && p.includes(nodes[6])) both++; }
  console.log(`both colluders picked in ${both} of ${runs} reads (${(100 * both / runs).toFixed(1)} %)`);
  assert.ok(both > 0);
});

test('the round beacon the page reads off that agreed chain is a header only the two colluders hold', async () => {
  const { beaconFromChain } = await import('../../arena-protocol/src/beacon.js');
  let prev = blockHashOf(MAINNET[2]);
  const forged = [];
  for (let i = 0; i < 12; i++) {
    const { header } = blockOf(hash256, [new Uint8Array(32).fill(0xb0 + i)], { previous: prev, time: 0x5a390000 + i * 600 });
    forged.push(header); prev = blockHashOf(header);
  }
  const mk = (tag, headers) => { const p = async () => headers; p.tag = tag; return p; };
  const providers = [mk('https://seat-a', MAINNET), mk('https://colluder-1', [...MAINNET, ...forged]),
    mk('https://seat-b', MAINNET), mk('https://colluder-2', [...MAINNET, ...forged])];
  const got = await agreedChain(providers, { anchor: blockHashOf(MAINNET[0]) });
  assert.ok(got.ok, got.why);
  // a round whose committee time lies past the honest tip (its beacon not mined yet): the colluders' 3rd own header's time
  const contract = { committeeTimeMs: BigInt(0x5a390000 + 2 * 600) * 1000n, censusConfirmations: 1 };
  const b = beaconFromChain(contract, { headers: got.headers, firstHeight: 0 });
  const fake = new Set(forged.map((h) => toHex(blockHashOf(h))));
  assert.ok(!(b.ok && fake.has(toHex(b.hash))),
    `the page's beacon is height ${b.height}, hash ${b.ok ? toHex(b.hash) : '-'} - a header only the two colluding seats hold (honest tip height 2)`);
});
