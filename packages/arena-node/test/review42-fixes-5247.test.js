// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Cross-family review of the 42 review fixes (kanban #5246, #5247) at fff08e4ac6: each test is red at that head and names a finding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { slashClaimTimeDigest, slashClaimDigest, slashPayoutDue, SLASH_CLAIM_WINDOW_MS } from '../../arena-protocol/src/served-file.js';
import { pocketTicketRateLimit } from '../src/pocket-door.js';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const hex = b => Buffer.from(b).toString('hex');
const pk = k => hex(schnorr.getPublicKey(k));
const player = schnorr.utils.randomSecretKey(), witness = schnorr.utils.randomSecretKey();
const id = 'ab'.repeat(32), node = 'de'.repeat(32), payTo = '5120'+'ef'.repeat(32);
const now = Date.now(), slash = {id,node,offenceMs:now-60000,markerMs:now-30000,confirmedMs:now,slashMs:now,escrowMsat:5000n};
const claim = i => ({ticket:{id:i.repeat(64),hoster:node,round:'cd'.repeat(32),player:i.repeat(64),claimKey:pk(player),amountMsat:2000n,issuedMs:now-120000,expiryMs:now+3600000},payTo,atMs:now+1000,sig:hex(schnorr.sign(slashClaimDigest({slashId:id,payTo}),player))});
// the pocket tables as 08eae3c325 (before tickets carried an issue time) created them
const OLD_TABLES = [
  'CREATE TABLE IF NOT EXISTS pocket_tickets (hoster BLOB NOT NULL, round_id BLOB NOT NULL, player BLOB NOT NULL, claim_key BLOB NOT NULL, id BLOB NOT NULL, amount_msat TEXT NOT NULL, expiry_ms INTEGER NOT NULL, signed_ms INTEGER NOT NULL, PRIMARY KEY (hoster, id));',
  'CREATE TABLE IF NOT EXISTS pocket_tickets_heard (hoster BLOB NOT NULL, id BLOB NOT NULL, round_id BLOB NOT NULL, player BLOB NOT NULL, amount_msat TEXT NOT NULL, expiry_ms INTEGER NOT NULL, seats TEXT NOT NULL, heard_ms INTEGER NOT NULL, PRIMARY KEY (hoster, id));',
];
test('F6 a valid signed time remains identical on the receiving seat',async()=>{
 const c=claim('1'), seat=pk(witness);
 const s=await joinedWithLock({servedFileGiven:{peers:()=>[{node:seat}],slashOf:()=>slash,ticketStands:()=>c.ticket}});
 try {
 const atMs=Date.now()+10000;
 const stamp={seat,atMs,sig:hex(schnorr.sign(slashClaimTimeDigest({slashId:id,ticketId:c.ticket.id,atMs}),witness))};
 const r=await fetch('http://localhost:'+s.d.port+'/slash-claim',{method:'POST',body:JSON.stringify({slash:id,ticket:{id:c.ticket.id},payTo,sig:c.sig,stamp,relayed:true})});
 const body=await r.json(); assert.equal(r.status,201,body.why); assert.equal(body.atMs,stamp.atMs);
 }finally{await s.d.close()}
});
test('F6 same chain and same payout evaluation time agree across observation times',()=>{
 const due=seen=>slashPayoutDue({slash:{...slash,confirmedMs:seen},claims:[claim('1')],escrowMsat:1000n,nowMs:now+SLASH_CLAIM_WINDOW_MS+1000,verify:schnorr.verify}).due;
 assert.deepEqual(due(now),due(now+2000));
});
test('F1 a paid ticket must reserve its keys even when its claim body is absent locally',()=>{
 const x=claim('1'), y=claim('2');
 const due=(claims,paid)=>slashPayoutDue({slash,claims,paid,escrowMsat:5000n,nowMs:now+2000,verify:schnorr.verify}).due;
 const paid=due([x],[]).map(d=>d.ticket);assert.equal(paid.length,1);
 assert.deepEqual(due([y],paid),[]);
});
test('upgrade a pre-issue-time database without counting obsolete tickets',()=>{
 const file=join(mkdtempSync(join(tmpdir(),'pocket-upgrade-')),'upgrade.db'),db=new DatabaseSync(file);
 for(const sql of OLD_TABLES) db.exec(sql);
 const k=Buffer.alloc(32,3);
 db.prepare('INSERT INTO pocket_tickets (hoster,round_id,player,claim_key,id,amount_msat,expiry_ms,signed_ms) VALUES (?,?,?,?,?,?,?,?)').run(k,k,k,k,k,'2000',now+60000,now-30000);
 db.close();
 const round=new Round(openStore(file),()=>now);
 assert.equal(round.ownOpenPocketTickets(now)[0].issuedMs,0n);
 assert.equal(round.openPocketTickets(k,now).length,0);
});
test('F5 loopback proxy has a finite fallback budget',()=>{
 const limit=pocketTicketRateLimit(1),local=String.fromCharCode(58,58,49);
 assert.equal(limit.allow(local),true);assert.equal(limit.allow(local),false);
});
