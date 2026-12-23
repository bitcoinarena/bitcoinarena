---------------------------- MODULE SlashEscrow ----------------------------
\* The arbitration service takes a bond at once by a proof that pays nobody (N), and pays a player (A) from that bond's escrow when a proof
\* that does (P) is complete (kanban #6936). Q is another signer's proof about the same loss, on a second bond. README.md says what is left
\* out and which code each action is.
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Order,       \* their ids ascending: "NPQ", "PNQ", "QNP" or "QPN"
  Rule,        \* "code", or the code with one guard taken away (README.md)
  Puppet,      \* P is the accused's own proof for a player no seat lists: never complete
  Failing,     \* proofs whose reading, or whose slash's sending, may fail; together at most Fails times
  Fails,
  Stops,       \* how often the service is stopped, at any step
  Drops,       \* proofs whose slash the mempool may drop; together at most MaxDrops times
  MaxDrops,
  Peers,       \* a dropped slash may still be mined, by a peer that kept it
  Loss,        \* "never", "lost" (the state file) or "copy" (an older copy is put back): once
  LateLoss     \* a slash may be older than the blocks the service reads while the state does not hold it

VARIABLES
  came,
  pool, blk,   \* [bond -> the slash that spends it in our mempool, in a block]
  peers,       \* slashes our mempool dropped
  aged,        \* bonds whose slash is over 30 days old: the hold is over, and it is not in the blocks the service reads
  spent,       \* [bond -> the escrow of its slash is spent]
  ledger,      \* [bond -> whom the deposits from its escrow paid]
  st,          \* the state file
  copy,        \* an older copy of it
  pc, mem, cur,\* the service: where it is, what it holds in memory, the proof in hand
  due,         \* a proof that owes A was read complete while its escrow was there
  stops, fails, drops, losses

outside == <<came, pool, blk, peers, aged, spent, ledger>>
inside == <<st, copy, pc, mem, cur, due, stops, fails, losses>>   \* no step of the outside changes these
kept == <<came, blk, peers, aged, copy, stops, drops, losses>>    \* no step of the service changes these
bounds == <<stops, fails, drops, losses>>
vars == <<outside, st, copy, pc, mem, cur, due, bounds>>

All == {"N", "P", "Q"}
Bonds == {1, 2}
Bond(p) == IF p = "Q" THEN 2 ELSE 1
Pays(p) == p # "N"
Ids == CASE Order = "NPQ" -> <<"N", "P", "Q">> [] Order = "PNQ" -> <<"P", "N", "Q">>
         [] Order = "QNP" -> <<"Q", "N", "P">> [] Order = "QPN" -> <<"Q", "P", "N">>
Queue(S) == LET in(p) == p \in S
                s == SelectSeq(Ids, in)
            IN [i \in 1..Len(s) |-> [p |-> s[i], last |-> FALSE]]

\* a slash: its proof and which of the proof's transactions (built anew at another tip it has another txid)
NoTx == [p |-> "-", n |-> 0]
Tx(p, n) == [p |-> p, n |-> n]

\* k: "none", "posted" (its slash took the bond) or "closed". pays: players are counted under it. claim: P's players are paid from it.
\* gone: its escrow was spent and the state does not say for whom. stage: the escrow's spend
NoRow == [k |-> "none", n |-> 0, pays |-> FALSE, claim |-> FALSE, gone |-> FALSE, stage |-> "none"]
NoInt == [n |-> 0, pays |-> FALSE]
Empty == [row |-> [p \in All |-> NoRow], int |-> [p \in All |-> NoInt], wait |-> FALSE]   \* wait: P is in state.waiting
Fresh == [chain |-> [b \in Bonds |-> NoTx], marked |-> FALSE, unset |-> [p \in All |-> "no"], unread |-> FALSE, rest |-> {}, queue |-> <<>>]
NoCur == [taken |-> "-", own |-> FALSE, spent |-> FALSE, n |-> 0, pays |-> FALSE]

Init ==
  /\ came = {} /\ pool = [b \in Bonds |-> NoTx] /\ blk = [b \in Bonds |-> NoTx] /\ peers = {} /\ aged = {}
  /\ spent = [b \in Bonds |-> FALSE] /\ ledger = [b \in Bonds |-> {}]
  /\ st = Empty /\ copy = Empty /\ pc = "idle" /\ mem = Fresh /\ cur = NoCur /\ due = FALSE
  /\ stops = 0 /\ fails = 0 /\ drops = 0 /\ losses = 0

Paid == \E b \in Bonds : "A" \in ledger[b]
Gone == \E p \in All : st.row[p].gone

\* ---- what the service sees of the chain
Scan == [b \in Bonds |-> IF b \in aged THEN NoTx ELSE blk[b]]
InBlock(b) == blk[b] # NoTx
Free(b) == blk[b] = NoTx /\ pool[b] = NoTx
Landed(t) == LET b == Bond(t.p) IN pool[b] = t \/ blk[b] = t
EscrowSeen(p, n) == Landed(Tx(p, n)) /\ ~spent[Bond(p)]
\* the state holds what the chain shows of this bond's slash
Knows(s, b) == LET t == blk[b] IN t # NoTx /\ s.row[t.p].k = "posted" /\ s.row[t.p].n = t.n

\* ---- the outside
Come(p) == /\ p \in All \ came /\ came' = came \cup {p}
           /\ UNCHANGED <<inside, pool, blk, peers, aged, spent, ledger, drops>>
Mine(b) == /\ pool[b] # NoTx /\ blk' = [blk EXCEPT ![b] = pool[b]] /\ pool' = [pool EXCEPT ![b] = NoTx]
           /\ UNCHANGED <<inside, came, peers, aged, spent, ledger, drops>>
Drop(b) == /\ pool[b].p \in Drops /\ drops < MaxDrops /\ drops' = drops + 1
           /\ peers' = peers \cup {pool[b]} /\ pool' = [pool EXCEPT ![b] = NoTx]
           /\ UNCHANGED <<inside, came, blk, aged, spent, ledger>>
PeersMine(t) == /\ Peers /\ ~InBlock(Bond(t.p)) /\ peers' = peers \ {t}
                /\ blk' = [blk EXCEPT ![Bond(t.p)] = t] /\ pool' = [pool EXCEPT ![Bond(t.p)] = NoTx]
                /\ UNCHANGED <<inside, came, aged, spent, ledger, drops>>
\* 30 days pass: longer than the few passes a complete proof needs, and (but for LateLoss) than the state needs to hold what the chain shows
Age(b) == /\ InBlock(b) /\ b \notin aged /\ (due => Paid \/ Gone) /\ (LateLoss \/ Knows(st, b))
          /\ aged' = aged \cup {b} /\ UNCHANGED <<inside, came, pool, blk, peers, spent, ledger, drops>>

\* ---- a stop, and what may happen to the state file while the service is down
Down == pc' = "idle" /\ mem' = Fresh /\ cur' = NoCur /\ UNCHANGED <<outside, due, fails, drops>>
Stop == stops < Stops /\ stops' = stops + 1 /\ Down /\ UNCHANGED <<st, copy, losses>>
Keep == Loss = "copy" /\ losses = 0 /\ copy = Empty /\ st # Empty /\ copy' = st /\ UNCHANGED <<outside, st, pc, mem, cur, due, bounds>>
Reload(s) == /\ losses = 0 /\ losses' = 1 /\ (LateLoss \/ \A b \in aged : Knows(s, b))
             /\ st' = s /\ copy' = Empty /\ Down /\ UNCHANGED stops
Lose == \/ Loss = "lost" /\ st # Empty /\ Reload(Empty)
        \/ Loss = "copy" /\ copy # Empty /\ Reload(copy)

\* ---- the service: one action is at most one write of the state file or one transaction sent
Quiet == UNCHANGED <<pool, spent, ledger, due, fails>>
Head1 == Head(mem.queue).p
Popped == [mem EXCEPT !.queue = Tail(@)]
MayFail(p) == fails < Fails /\ p \in Failing

\* checkPosted: the rows the chain does not bear out
Checked(s, ch) ==
  LET open(p) == s.row[p].k = "posted" /\ ~s.row[p].gone /\ s.row[p].stage = "none"
      seen(p) == ch[Bond(p)]
      adopted(p) == open(p) /\ seen(p).p = p /\ seen(p).n # s.row[p].n
      lost(p) == (~s.row[p].pays \/ s.row[p].claim) /\ ~EscrowSeen(p, s.row[p].n) /\ Free(Bond(p))
      back(p) == open(p) /\ seen(p).p # p /\ (seen(p) # NoTx \/ lost(p))
  IN IF Rule = "nocheck" THEN s
     ELSE [s EXCEPT !.row = [p \in All |->
       IF back(p) \/ (p = "P" /\ s.row["N"].claim /\ back("N")) THEN NoRow
       ELSE IF adopted(p) THEN [s.row[p] EXCEPT !.n = seen(p).n] ELSE s.row[p]]]
Begin ==
  /\ UNCHANGED kept
  /\ pc = "idle"
  /\ LET s == Checked(st, Scan)
         recorded == {p \in All : s.int[p].n # 0}
     IN st' = s /\ mem' = [mem EXCEPT !.chain = Scan, !.rest = {}, !.queue = IF Rule = "inturn" THEN <<>> ELSE Queue(recorded)]
  /\ pc' = "resume" /\ UNCHANGED cur /\ Quiet

\* the slash the state holds that took this bond and paid nobody of its own
SlashOn(b) == LET rows == {p \in All : Bond(p) = b /\ st.row[p].k = "posted"}
              IN {IF st.row[p].pays /\ ~st.row[p].claim THEN "-" ELSE p : p \in rows} \cup (IF rows = {} THEN {"-"} ELSE {})

\* resumeKept: a slash recorded before it was sent
Resuming == mem.queue # <<>> /\ (pc = "resume" \/ (Rule = "inturn" /\ pc = "queue" /\ st.int[Head1].n # 0))
After(m) == IF pc = "resume" THEN [m EXCEPT !.queue = Tail(@)] ELSE m     \* read in its turn, it is handled next
ResumeLanded ==
  /\ UNCHANGED kept
  /\ Resuming
  /\ LET p == Head1  i == st.int[p]
     IN /\ Landed(Tx(p, i.n))
        /\ st' = [st EXCEPT !.row[p] = [NoRow EXCEPT !.k = "posted", !.n = i.n, !.pays = i.pays], !.int[p] = NoInt, !.wait = @ /\ p # "P"]
        /\ mem' = [Popped EXCEPT !.unset[p] = "no"]
  /\ UNCHANGED <<pc, cur>> /\ Quiet
ResumeSend ==
  /\ UNCHANGED kept
  /\ Resuming
  /\ LET p == Head1  b == Bond(p) IN Free(b) /\ pool' = [pool EXCEPT ![b] = Tx(p, st.int[p].n)]
  /\ UNCHANGED <<st, mem, pc, cur, spent, ledger, due, fails>>
ResumeRefused ==   \* sent again next pass, or given up after six blocks and built anew
  /\ UNCHANGED kept
  /\ Resuming
  /\ LET p == Head1 IN
       /\ Free(Bond(p)) /\ MayFail(p) /\ fails' = fails + 1
       /\ \/ /\ mem' = [Popped EXCEPT !.unset[p] = IF st.int[p].pays THEN "open" ELSE "no", !.rest = @ \cup {p}] /\ UNCHANGED st
          \/ /\ mem' = After([mem EXCEPT !.unset[p] = "no"]) /\ st' = [st EXCEPT !.int[p] = NoInt]
  /\ UNCHANGED <<pc, cur, pool, spent, ledger, due>>
ResumeLost ==      \* another transaction took the bond
  /\ UNCHANGED kept
  /\ Resuming
  /\ LET p == Head1  b == Bond(p) IN
       /\ ~Free(b) /\ ~Landed(Tx(p, st.int[p].n))
       /\ \E x \in SlashOn(b) :
            IF x # "-" \/ mem.chain[b].p = p
            THEN mem' = After([mem EXCEPT !.unset[p] = "no"]) /\ st' = [st EXCEPT !.int[p] = NoInt]
            ELSE mem' = [Popped EXCEPT !.unset[p] = "no", !.rest = @ \cup {p}] /\ UNCHANGED st
  /\ UNCHANGED <<pc, cur>> /\ Quiet

\* markGone, once after a start: an escrow spent with no stage kept
Marked(s, ch) == [s EXCEPT !.row = [p \in All |->
  LET r == s.row[p]
      mined == InBlock(Bond(p)) /\ (IF ch[Bond(p)] = NoTx THEN Rule # "lookback" ELSE ch[Bond(p)] = Tx(p, r.n))
  IN IF Rule # "nomark" /\ r.k = "posted" /\ ~r.gone /\ r.stage = "none" /\ ~EscrowSeen(p, r.n) /\ mined THEN [r EXCEPT !.gone = TRUE] ELSE r]]
List ==
  /\ UNCHANGED kept
  /\ pc = "resume" /\ mem.queue = <<>>
  /\ LET found == {p \in came : st.row[p].k = "none"}
         lost == {p \in found : Scan[Bond(p)].p = p}
     IN /\ st' = IF mem.marked THEN st ELSE Marked(st, Scan)
        /\ mem' = [mem EXCEPT !.chain = Scan, !.marked = TRUE, !.unread = FALSE,
                              !.queue = Queue(lost \ mem.rest) \o Queue(found \ (lost \cup mem.rest))]
  /\ pc' = "queue" /\ UNCHANGED cur /\ Quiet

\* handle, up to the bond: closed, not yet, or read on
Closed(p, s) == [s EXCEPT !.row[p] = [NoRow EXCEPT !.k = "closed"], !.int[p] = NoInt, !.wait = @ /\ p # "P"]
Settled(p) == [Popped EXCEPT !.unset[p] = "no"]
NotYet(p, wait) == [Popped EXCEPT !.unread = @ \/ (p = "P" /\ ~wait)]
Look ==
  /\ UNCHANGED kept
  /\ pc = "queue" /\ mem.queue # <<>> /\ ~Resuming
  /\ LET p == Head1  b == Bond(p) IN \E x \in SlashOn(b) :
       LET taken == IF x # "-" /\ Free(b) THEN "-" ELSE x
           scan == IF Rule # "oldscan" /\ taken = "-" /\ InBlock(b) /\ mem.chain[b] = NoTx THEN Scan ELSE mem.chain
           seen == IF taken # "-" \/ ~InBlock(b) THEN NoTx ELSE scan[b]
           own == seen.p = p
           m == [mem EXCEPT !.chain = scan]
       IN CASE seen # NoTx /\ ~own /\ st.row[seen.p].k = "none" -> mem' = [NotYet(p, st.wait) EXCEPT !.chain = scan] /\ UNCHANGED <<st, pc, cur>>
            [] taken = "-" /\ ~own /\ InBlock(b) -> st' = Closed(p, st) /\ mem' = [Settled(p) EXCEPT !.chain = scan] /\ UNCHANGED <<pc, cur>>
            [] taken # "-" /\ st.row[taken].claim -> st' = Closed(p, st) /\ mem' = Settled(p) /\ UNCHANGED <<pc, cur>>
            [] taken # "-" /\ st.row[taken].stage = "pending" -> mem' = NotYet(p, st.wait) /\ UNCHANGED <<st, pc, cur>>
            [] taken # "-" /\ st.row[taken].stage # "none" -> st' = Closed(p, st) /\ mem' = Settled(p) /\ UNCHANGED <<pc, cur>>
            [] OTHER -> /\ cur' = [NoCur EXCEPT !.taken = taken, !.own = own, !.spent = own /\ spent[b]]
                        /\ mem' = IF own THEN [m EXCEPT !.unset[p] = IF spent[b] THEN "spent" ELSE "open"] ELSE m
                        /\ pc' = "act" /\ UNCHANGED st
  /\ Quiet

\* the seats do not answer about the round (P then waits in the state), or no seat hands the proof out. N asks for the round only to follow a correction
ActFails ==
  /\ UNCHANGED kept
  /\ pc = "act" /\ UNCHANGED <<pool, spent, ledger, due>>
  /\ LET p == Head1 IN
       /\ \/ p = "P" /\ Puppet /\ UNCHANGED fails
          \/ ~(p = "P" /\ Puppet) /\ MayFail(p) /\ (p = "N" => \E q \in All : st.row[q].pays) /\ fails' = fails + 1
       /\ \E judged \in BOOLEAN : LET wait == st.wait \/ (judged /\ p = "P" /\ ~cur.own)
                                  IN st' = [st EXCEPT !.wait = wait] /\ mem' = NotYet(p, wait)
  /\ pc' = "queue" /\ cur' = NoCur
Act ==
  /\ UNCHANGED kept
  /\ pc = "act" /\ ~(Head1 = "P" /\ Puppet) /\ UNCHANGED <<pool, spent, ledger, fails>>
  /\ LET p == Head1  b == Bond(p)  t == cur.taken
         owes == Pays(p) /\ ~\E q \in All : st.row[q].pays
         gone == t # "-" /\ st.row[t].gone
         guarded == owes /\ ~gone /\ ~cur.spent /\ (Rule = "noguard" => t = "-") /\ (Rule = "ownfirst" => ~cur.own)
         open(q) == q # p /\ (mem.unset[q] = "spent" \/ (mem.unset[q] = "open" /\ ~cur.own))
         s == [st EXCEPT !.wait = @ \/ (p = "P" /\ ~cur.own)]
         done(new) == st' = new /\ mem' = Settled(p) /\ pc' = "queue" /\ cur' = NoCur
         later(m) == st' = s /\ mem' = m /\ pc' = "queue" /\ cur' = NoCur
     IN /\ due' = (due \/ (owes /\ ~cur.spent /\ (p = "P" => ~spent[1])))
        /\ CASE Rule = "holdslash" /\ p = "N" /\ "P" \in came /\ st.row["P"].k = "none" -> later(NotYet(p, FALSE))
             [] guarded /\ ~Head(mem.queue).last /\ Rule # "nolater" /\ (cur.own \/ Gone) ->
                  later([Popped EXCEPT !.queue = Append(@, [p |-> p, last |-> TRUE])])
             [] guarded /\ (\E q \in All : open(q)) -> later(NotYet(p, s.wait))
             [] cur.own -> done([Closed(p, s) EXCEPT !.row[p] = [NoRow EXCEPT !.k = "posted", !.n = blk[b].n, !.pays = owes, !.gone = cur.spent]])
             [] gone -> done([Closed(p, s) EXCEPT !.row[p].pays = owes, !.row[t].claim = owes])
             [] t # "-" /\ ~owes -> done(Closed(p, s))
             [] t # "-" /\ ~EscrowSeen(t, st.row[t].n) -> later(NotYet(p, s.wait))
             [] t # "-" /\ Rule = "twowrites" -> st' = Closed(p, s) /\ pc' = "claim" /\ UNCHANGED <<mem, cur>>
             [] t # "-" -> done([Closed(p, s) EXCEPT !.row[t].pays = TRUE, !.row[t].claim = TRUE])
             [] OTHER -> \E n \in IF Tx(p, 1) \in peers \/ Landed(Tx(p, 1)) THEN {1, 2} ELSE {1} :
                  /\ st' = [s EXCEPT !.int[p] = [n |-> n, pays |-> owes]]
                  /\ mem' = IF owes THEN [mem EXCEPT !.unset[p] = "open"] ELSE mem
                  /\ cur' = [cur EXCEPT !.n = n, !.pays = owes] /\ pc' = "send"
SecondWrite ==     \* Rule "twowrites": the claim is kept after P's own row
  /\ UNCHANGED kept
  /\ pc = "claim" /\ st' = [st EXCEPT !.row[cur.taken].pays = TRUE, !.row[cur.taken].claim = TRUE]
  /\ mem' = Settled(Head1) /\ pc' = "queue" /\ cur' = NoCur /\ Quiet
Send ==
  /\ UNCHANGED kept
  /\ pc = "send" /\ UNCHANGED <<st, spent, ledger, due>>
  /\ LET p == Head1  b == Bond(p)  t == Tx(p, cur.n) IN
       \/ (Free(b) \/ pool[b] = t) /\ pool' = [pool EXCEPT ![b] = t] /\ pc' = "sent" /\ UNCHANGED <<mem, cur, fails>>
       \/ /\ \/ ~(Free(b) \/ pool[b] = t) /\ UNCHANGED fails
             \/ Free(b) /\ MayFail(p) /\ fails' = fails + 1
          /\ mem' = NotYet(p, st.wait) /\ pc' = "queue" /\ cur' = NoCur /\ UNCHANGED pool
Sent ==
  /\ UNCHANGED kept
  /\ pc = "sent"
  /\ LET p == Head1 IN
       /\ st' = [Closed(p, st) EXCEPT !.row[p] = [NoRow EXCEPT !.k = "posted", !.n = cur.n, !.pays = cur.pays]]
       /\ mem' = Settled(p)
  /\ pc' = "queue" /\ cur' = NoCur /\ Quiet

\* the pay-out of every slash held: holdOf, then payOutSlash
ToPay ==
  /\ UNCHANGED kept
  /\ pc = "queue" /\ mem.queue = <<>>
  /\ mem' = [mem EXCEPT !.queue = Queue({p \in All : st.row[p].k = "posted" /\ ~st.row[p].gone /\ st.row[p].stage # "done"})]
  /\ pc' = "pay" /\ UNCHANGED <<st, cur>> /\ Quiet
Held(p) == /\ p = "N" /\ ~st.row[p].pays
           /\ \/ st.row["P"].k = "none" /\ (st.wait \/ mem.unread)
              \/ st.row["P"].k = "posted" /\ Rule # "norival"           \* one of the two slashes is not on the chain
           /\ Rule = "noend" \/ ~(blk[1] = Tx(p, st.row[p].n) /\ 1 \in aged)
Pay ==
  /\ UNCHANGED kept
  /\ pc = "pay" /\ mem.queue # <<>> /\ UNCHANGED <<pool, due, fails, pc, cur>>
  /\ LET p == Head1  b == Bond(p)  r == st.row[p]
         stage(to) == st' = [st EXCEPT !.row[p].stage = to]
         whom == IF r.pays THEN "A" ELSE "reserves"
     IN CASE r.stage = "none" /\ (Held(p) \/ blk[b] # Tx(p, r.n) \/ spent[b]) -> mem' = Popped /\ UNCHANGED <<st, spent, ledger>>
          [] r.stage = "none" -> stage("pending") /\ UNCHANGED <<mem, spent, ledger>>
          [] r.stage = "pending" /\ ~spent[b] -> spent' = [spent EXCEPT ![b] = TRUE] /\ UNCHANGED <<st, mem, ledger>>
          [] r.stage = "pending" -> stage("sent") /\ UNCHANGED <<mem, spent, ledger>>
          [] whom \notin ledger[b] -> ledger' = [ledger EXCEPT ![b] = @ \cup {whom}] /\ UNCHANGED <<st, mem, spent>>
          [] OTHER -> stage("done") /\ mem' = Popped /\ UNCHANGED <<spent, ledger>>
EndPass ==
  /\ UNCHANGED kept
  /\ pc = "pay" /\ mem.queue = <<>> /\ pc' = "idle"
  /\ mem' = [mem EXCEPT !.chain = Fresh.chain, !.rest = {}, !.unread = FALSE] /\ UNCHANGED <<st, cur>> /\ Quiet

Works == \/ Begin \/ ResumeLanded \/ ResumeSend \/ ResumeRefused \/ ResumeLost \/ List \/ Look \/ ActFails \/ Act \/ SecondWrite
         \/ Send \/ Sent \/ ToPay \/ Pay \/ EndPass
Next == \/ Works \/ Stop \/ Keep \/ Lose
        \/ \E p \in All : Come(p)
        \/ \E b \in Bonds : Mine(b) \/ Drop(b) \/ Age(b)
        \/ \E t \in peers : PeersMine(t)
Spec == /\ Init /\ [][Next]_vars /\ WF_vars(Works)
        /\ \A b \in Bonds : WF_vars(Mine(b)) /\ WF_vars(Age(b))

\* ---- properties
P1_LossOnce == ~("A" \in ledger[1] /\ "A" \in ledger[2])
P2_EscrowOnce == \A b \in Bonds : Cardinality(ledger[b]) <= 1
P3_NoSlashWaits == ("N" \in came ~> InBlock(1)) /\ ("Q" \in came ~> InBlock(2))
P4_HoldEnds == \A b \in Bonds : InBlock(b) ~> spent[b]
P5_CompletePaid == due ~> Paid
P6_PaidOrSaid == due ~> (Paid \/ Gone)

\* ---- witnesses: each must be violated, or a scenario that holds shows nothing
W_NeverPaidFromHeld == ~(stops = Stops /\ st.row["N"].claim /\ "A" \in ledger[1])
W_NeverHeldToTheEnd == ~(1 \in aged /\ st.wait /\ ledger[1] = {"reserves"} /\ "A" \in ledger[2])
W_NeverMinedByAPeer == ~(drops = MaxDrops /\ peers = {} /\ st.row["N"].claim /\ "A" \in ledger[1])
W_NeverReadAgain == ~(losses = 1 /\ Gone /\ Paid /\ st.row["P"].k # "none" /\ st.row["Q"].stage = "done")
=============================================================================
