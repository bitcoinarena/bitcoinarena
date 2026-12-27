// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S CHECKED CERTIFICATES OUTLAST A 24 H WINDOW (kanban #7768): the window of a live seat came to hold more seating certificates than
// the book kept checked; the oldest went first, and every read of the window checked all of them again. Here a day of 20,400 certificates is
// read three times, 10 min apart, and the signature checks of each read are counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { presenceBook } from '../src/presence-book.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';


const HOUR=3600000n,T=1_800_000_000_000n;
const drawn=Array.from({length:7},(_,i)=>toHex(taggedHash('D',Uint8Array.of(i)))).sort();
const keys=drawn.map(fromHex),sig=new Uint8Array(64).fill(3);
async function reads(N) {
const ROUNDS=N/2,db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, contract BLOB, state INTEGER, opened_ms INTEGER)');
const closes=new Map();const count={n:0};
const b=presenceBook({round:{db,pubkey:keys[0],get:()=>null,now:()=>Number(T)},roster:{committeeFor:()=>({ok:true,drawn:keys.map(k=>({pubkey:k}))})},
 verify:()=>{count.n++;return true},closeOfRound:(rid)=>closes.get(toHex(rid))??null,slotsOfRound:()=>7});
const put=db.prepare('INSERT INTO rounds VALUES (?,?,0,?)'),cert=db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?,?,?)');
db.exec('BEGIN');
for(let i=0;i<ROUNDS;i++){const rid=taggedHash('R',Uint8Array.of(i>>8,i&255)),c=T-HOUR*2n-BigInt(Math.floor((ROUNDS-i)*(21*3600000/ROUNDS)));closes.set(toHex(rid),c);put.run(rid,new Uint8Array(1),Number(c)-3600000);
 for(const role of ['game','settlement'])cert.run(rid,role,encodeSeatingCertificate({roundId:rid,role,seated:keys,signatures:keys.map(k=>({nodePubkey:k,signature:sig})),seen:[{present:drawn,leftOut:[],signatures:keys.map(k=>({nodePubkey:k,signature:sig}))}]}));}
db.exec('COMMIT');
const checks=[];
for(let k=0;k<3;k++){const before=count.n;const to=T+BigInt(k)*600000n;const r=await b.readWindow({fromMs:to-24n*HOUR,toMs:to});assert.equal(r.seatings.size,N);checks.push(count.n-before);}
return checks;
}

test('#7768 a 24 h window over 20,000 certificates: each is checked once, not again at every read', async () => {
  const checks = await reads(20400);
  assert.ok(checks[0] > 0, 'the first read checks them');
  assert.deepEqual(checks.slice(1), [0, 0], `later reads check nothing again (signature checks per read: ${checks.join(', ')})`);
});
