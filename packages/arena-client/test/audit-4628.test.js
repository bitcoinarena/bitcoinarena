// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf20 d0 collusion client 1: way around the #4312 fix. agreedChain's need is "a majority of the sources that ANSWERED"
// (need = max(least, 2, floor(good/2)+1)). headerSources picks 4 seats; "two must agree, two may be slow". When the two colluding
// seats are among the four and ONE honest seat of the four is silent (a restart the attacker times, an update, or a seat slowed
// by load), good = 3 and need = 2: the two colluders alone hold every block, the one honest answer counts as lag, and the agreed
// chain again ends in their free-mined headers (the round beacon theirs). Safe behaviour: a header only the two colluders hold
// never enters the agreed chain while an honest answering source stops below it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { agreedChain } from '../src/headers.js';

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

test('two colluding header sources of four, one honest seat silent: no free-mined header enters the agreed chain', async () => {
  let prev = blockHashOf(MAINNET[2]);
  const forged = [];
  for (let i = 0; i < 12; i++) {
    const { header } = blockOf(hash256, [new Uint8Array(32).fill(0xc0 + i)], { previous: prev, time: 0x5a390000 + i * 600 });
    forged.push(header); prev = blockHashOf(header);
  }
  const mk = (tag, headers) => { const p = async () => headers; p.tag = tag; return p; };
  const silent = (tag) => { const p = async () => { throw new Error('connection refused (restarting)'); }; p.tag = tag; return p; };
  const providers = [mk('https://seat-a', MAINNET), silent('https://seat-b'),
    mk('https://colluder-1', [...MAINNET, ...forged]), mk('https://colluder-2', [...MAINNET, ...forged])];
  const got = await agreedChain(providers, { anchor: blockHashOf(MAINNET[0]), timeoutMs: 2000 });
  const answered = got.ok ? got.headers.map((h) => toHex(blockHashOf(h))) : [];
  const fake = new Set(forged.map((h) => toHex(blockHashOf(h))));
  const taken = answered.filter((h) => fake.has(h)).length;
  assert.equal(taken, 0,
    `with one honest source silent, two colluders set the agreed tip again: ${answered.length} headers answered (agreed ${got.agreed}), `
    + `${taken} of them free-mined headers no honest source holds; honest tip ${toHex(blockHashOf(MAINNET[2]))}, answered tip ${answered[answered.length - 1]}`);
});

// kanban #4628: the same two colluders forking one block below the honest tip, and the cases that must keep working.
const forgedOn = (prevHeader, n, fill) => {
  let prev = blockHashOf(prevHeader); const out = [];
  for (let i = 0; i < n; i++) {
    const { header } = blockOf(hash256, [new Uint8Array(32).fill(fill + i)], { previous: prev, time: 0x5a390000 + i * 600 });
    out.push(header); prev = blockHashOf(header);
  }
  return out;
};
const src = (tag, headers) => { const p = async () => headers; p.tag = tag; return p; };
const off = (tag) => { const p = async () => { throw new Error('restarting'); }; p.tag = tag; return p; };
const ids = (hs) => hs.map((h) => toHex(blockHashOf(h)));

test('two colluders forking below the honest tip, one honest seat silent: the agreed chain is the honest prefix, no forged header', async () => {
  const forged = forgedOn(MAINNET[1], 12, 0x40);
  const got = await agreedChain([src('https://seat-a', MAINNET), off('https://seat-b'),
    src('https://colluder-1', [...MAINNET.slice(0, 2), ...forged]), src('https://colluder-2', [...MAINNET.slice(0, 2), ...forged])],
  { anchor: blockHashOf(MAINNET[0]), timeoutMs: 2000 });
  const fake = new Set(ids(forged));
  assert.equal(got.ok ? ids(got.headers).filter((h) => fake.has(h)).length : 0, 0);
});

test('two honest sources of four answering the same chain still give it (two must agree, two may be slow)', async () => {
  const got = await agreedChain([src('https://seat-a', MAINNET), off('https://seat-b'), src('https://seat-c', MAINNET), off('https://seat-d')],
    { anchor: blockHashOf(MAINNET[0]), timeoutMs: 2000 });
  assert.equal(got.ok, true, got.why);
  assert.deepEqual(ids(got.headers), ids(MAINNET));
});

test('three honest of four answering, one a block behind: the whole chain still stands', async () => {
  const got = await agreedChain([src('https://seat-a', MAINNET), off('https://seat-b'), src('https://seat-c', MAINNET), src('https://seat-d', MAINNET.slice(0, 2))],
    { anchor: blockHashOf(MAINNET[0]), timeoutMs: 2000 });
  assert.equal(got.ok, true, got.why);
  assert.deepEqual(ids(got.headers), ids(MAINNET));
});
