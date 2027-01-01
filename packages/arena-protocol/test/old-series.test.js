// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Series 3cfbe516 of testnet4's id before genesis_series_start was taken by a ruling of 2026-09-30 (its 24 h lead is enough, no grid). Its contract has
// the form of before 2.0, and a contract of another form is read as bytes that do not parse (contracts.js custodyOrRefuse): no seat of 2.0 opens it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeRoundContract } from '../src/contracts.js';
import { isOldTestnet4Id, NETWORK_ID_TESTNET4_BEFORE_SERIES_GENESIS } from '../src/old-series.js';
import { fromHex } from '../src/hash.js';

// THE SERIES AS PUBLISHED (3029fc6f, block 154237): its template
const PUBLISHED = fromHex([
  '01000126b9162e72a397a4433f3cae8ea213a9a3fc2094bc04c1789a91b691edc9f62fbbae68dc11e6e25f3dbb4d225cd52f2d4b32095a61a3bd1d8ced655eed82a5f1d15c39bb83b7cb63ce2b232a7b62b0078d78d9944013ce',
  '42799c80a29bf005ef000001a0eeb96e88000001a0eeb96e8800000000000927c001337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e0000009000000014007b128a1b6d1711fa320b7d1f2fe4ba',
  'd8720218ac95b4a2d0cb81628ca4ca31b200025a5e00000006726a0b8785d1bcdb00e2e3fe423691ee8b456c3d78f4345cda8053a7b1064eaf000001a0e99312880012626974636f696e2d626c6f636b2d686173680007001668',
  '7474703a2f2f3132372e302e302e313a33313232310016687474703a2f2f3132372e302e302e313a33313233310016687474703a2f2f3132372e302e302e313a33313234310016687474703a2f2f3132372e302e302e313a3331',
  '3235310016687474703a2f2f3132372e302e302e313a33313236310016687474703a2f2f3132372e302e302e313a33313237310016687474703a2f2f3132372e302e302e313a3331323831070700000000009896800000000000',
  '00c3502a30000003e800000028000000140000001e00000096000186a0030400072fca10904ca38498e45f073f7d7d8bbcfe8d75ba797fdf381cd6ca9b49e0c528438af56fb35ea4b0509ebd24359c647762cb263f2e99adf6af',
  'd3b65e1a1eb0fa5549ca259d4cc2cfa758d37ac422195b722b99d6e18f038274c2b0824e410618a63a3cd4fdfcd4766aafac59051c789081735f6dfc93e9dca7b0a46fb751a510ba8f85d114b78e907e72f9379b49af8b841771',
  '723d849eccc33b7a0f40cf3827f4bfe620527f1b8da832e9ec2ef8cafa2bee6742a6e1189559c7f8db0bcbe17cfefa194553c5ccbd851be273a407bfd2d9d11655539f1c2c6d10c88e960be391',
].join(''));

test('series 3cfbe516, published in the form of before 2.0, is no contract any more', () => {
  assert.equal(isOldTestnet4Id(NETWORK_ID_TESTNET4_BEFORE_SERIES_GENESIS), true);
  assert.throws(() => decodeRoundContract(PUBLISHED), /is not a custody of this network/);
});
