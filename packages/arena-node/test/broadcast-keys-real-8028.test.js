// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8028: broadcastKeysHash compared with the stake-lock tool's own hash of the keys it verified with (mode theft-verify).
// With ARENA_STAKE_LOCK_BIN the real tool answers; without it, its recorded answer to the same two made-up configs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { broadcastKeysHash, ownKeysRefusal } from '../src/broadcast-keys.js';
import { configKeys } from '../src/federation-endpoints.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

// two made-up client configs (consensus bytes, no module): the same four endpoints, and in OTHER the key of peer 2 replaced
const RECORDED = JSON.parse('{"genuine":{"config":"0400187773733a2f2f677561726469616e302e696e76616c69642f096d6164652d7570203001187773733a2f2f677561726469616e312e696e76616c69642f096d6164652d7570203102187773733a2f2f677561726469616e322e696e76616c69642f096d6164652d7570203203187773733a2f2f677561726469616e332e696e76616c69642f096d6164652d75702033010400031b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f01024d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d07660202531fe6068134503d2723133227c867ac8fa6c83c537e9a44c3c5bdbdcb1fe3370303462779ad4aad39514614751a71085f2f10e1c7a593e4e030efb5b8721ce55b0b02000000","federationId":"26f5c8bde3c22cfb0bf4d0a3a5565fec9aa8454d6d5330297ef0b631a725bfd8","keys":["031b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f","024d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766","02531fe6068134503d2723133227c867ac8fa6c83c537e9a44c3c5bdbdcb1fe337","03462779ad4aad39514614751a71085f2f10e1c7a593e4e030efb5b8721ce55b0b"],"name":"genuine","answer":{"broadcastKeysHash":"ceab712b063d562adeedf860c5e7c0b7552038189f36ba6fef2947332b126bef","bytes":0,"configHash":"1648f1a14d150e117d6d3926c92c2aa75a680ff4c81721071060e2ca4cfccf91","consensusBlockCount":0,"coversHeight":null,"cumulativeIssuedMsat":0,"cumulativeRedeemedMsat":0,"federation":"26f5c8bde3c22cfb0bf4d0a3a5565fec9aa8454d6d5330297ef0b631a725bfd8","federationMatches":true,"firstInflationSession":null,"firstSession":0,"inflationDenomination":null,"lastSession":null,"mode":"theft-verify","ms":0,"outpointCreatedAt":null,"sessions":0,"signedPegOutTxids":[],"spendNamedBySignedHistory":null,"unverified":[],"verified":0}},"other":{"config":"0400187773733a2f2f677561726469616e302e696e76616c69642f096d6164652d7570203001187773733a2f2f677561726469616e312e696e76616c69642f096d6164652d7570203102187773733a2f2f677561726469616e322e696e76616c69642f096d6164652d7570203203187773733a2f2f677561726469616e332e696e76616c69642f096d6164652d75702033010400031b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f01024d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766020256b328b30c8bf5839e24058747879408bdb36241dc9c2e7c619faa12b29209670303462779ad4aad39514614751a71085f2f10e1c7a593e4e030efb5b8721ce55b0b02000000","federationId":"26f5c8bde3c22cfb0bf4d0a3a5565fec9aa8454d6d5330297ef0b631a725bfd8","keys":["031b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f","024d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766","0256b328b30c8bf5839e24058747879408bdb36241dc9c2e7c619faa12b2920967","03462779ad4aad39514614751a71085f2f10e1c7a593e4e030efb5b8721ce55b0b"],"name":"other","answer":{"broadcastKeysHash":"56109e9c72f9c9f27158a2d8b0480c8f224a2488d1e95642deee71b34dc744a9","bytes":0,"configHash":"bbbfde0a567ab47820646aae8e961b24e6291afbc8f136c9864f15c61c83a6d1","consensusBlockCount":0,"coversHeight":null,"cumulativeIssuedMsat":0,"cumulativeRedeemedMsat":0,"federation":"26f5c8bde3c22cfb0bf4d0a3a5565fec9aa8454d6d5330297ef0b631a725bfd8","federationMatches":true,"firstInflationSession":null,"firstSession":0,"inflationDenomination":null,"lastSession":null,"mode":"theft-verify","ms":0,"outpointCreatedAt":null,"sessions":0,"signedPegOutTxids":[],"spendNamedBySignedHistory":null,"unverified":[],"verified":0}}}');

const bin = process.env.ARENA_STAKE_LOCK_BIN || null;
const answer = (c) => (bin
  ? JSON.parse(execFileSync(bin, ['--mode', 'theft-verify'], { input: JSON.stringify({ federationId: c.federationId, config: c.config, firstSession: 0, sessions: [] }), encoding: 'utf8' }).trim().split('\n').pop())
  : c.answer);
const keysOf = (c) => configKeys({ broadcast_public_keys: Object.fromEntries(c.keys.map((k, i) => [i, k])) }).map(fromHex);

test('the tool\'s hash of the config\'s broadcast keys is broadcastKeysHash of those keys', () => {
  const { genuine } = RECORDED, v = answer(genuine);
  assert.equal(v.federationMatches, true, v.why);
  assert.equal(v.broadcastKeysHash, broadcastKeysHash(keysOf(genuine)));
  assert.equal(ownKeysRefusal(v, keysOf(genuine)), null);
});

test('the same endpoints with one key replaced: the same federation id, another hash', () => {
  const { genuine, other } = RECORDED, v = answer(other);
  assert.equal(other.federationId, genuine.federationId);
  assert.equal(v.federationMatches, true, v.why);
  assert.equal(v.broadcastKeysHash, broadcastKeysHash(keysOf(other)));
  assert.notEqual(v.broadcastKeysHash, broadcastKeysHash(keysOf(genuine)));
  assert.match(ownKeysRefusal(v, keysOf(genuine)), /other keys/);
});
