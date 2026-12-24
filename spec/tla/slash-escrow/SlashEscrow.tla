---------------------------- MODULE SlashEscrow ----------------------------
\* The arbitration service takes a bond at once by a proof that pays nobody (N), holds that bond's escrow for 30 days, and pays a player (A)
\* from it when a proof that does (P) is complete by then (kanban #6936). Q is another signer's proof about the same loss, on a second bond. README.md says what is left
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
  Loss,        \* once: "never", "lost" (the state file), "copy" (an older copy is put back), or the state file while the escrow of bond 1 is unspent, and no seat lists
               \* the proof of its slash any more: "unlisted" (N, for good), "payer" (P, and it may be listed again at any time) or "back" (P, and it is within the day)
  LateLoss     \* a slash over 30 days old is older than the 35 days of blocks the service reads after a loss, too

VARIABLES
  came,
  pool, blk,   \* [bond -> the slash that spends it in our mempool, in a block]
  peers,       \* slashes our mempool dropped
  aged,        \* bonds whose slash is over 30 days old: the hold is over
  spent,       \* [bond -> the escrow of its slash is spent]
  ledger,      \* [bond -> whom the deposits from its escrow paid]
  st,          \* the state file
  copy,        \* an older copy of it
  pc, mem, cur,\* the service: where it is, what it holds in memory, the proof in hand
  due,         \* a proof that owes A is listed: Q, or P within 30 days of the slash that took its bond
  stops, fails, drops, losses

outside == <<came, pool, blk, peers, aged, spent, ledger>>
inside == <<st, copy, pc, mem, cur, stops, fails, losses>>             \* no step of the outside changes these
kept == <<came, due, blk, peers, aged, copy, stops, drops, losses>>    \* no step of the service changes these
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
\* gone: its escrow was spent and the state does not say for whom. unl: taken up with its proof not read. stage: the escrow's spend
NoRow == [k |-> "none", n |-> 0, pays |-> FALSE, claim |-> FALSE, gone |-> FALSE, unl |-> FALSE, stage |-> "none"]
NoInt == [n |-> 0, pays |-> FALSE]
Empty == [row |-> [p \in All |-> NoRow], int |-> [p \in All |-> NoInt], day |-> "no"]
Fresh == [chain |-> [b \in Bonds |-> NoTx], compared |-> FALSE, unset |-> [p \in All |-> "no"], rest |-> {}, absent |-> FALSE, queue |-> <<>>]
NoCur == [taken |-> "-", own |-> FALSE, spent |-> FALSE, n |-> 0, pays |-> FALSE]

Init ==
  /\ came = {} /\ pool = [b \in Bonds |-> NoTx] /\ blk = [b \in Bonds |-> NoTx] /\ peers = {} /\ aged = {}
  /\ spent = [b \in Bonds |-> FALSE] /\ ledger = [b \in Bonds |-> {}]
  /\ st = Empty /\ copy = Empty /\ pc = "idle" /\ mem = Fresh /\ cur = NoCur /\ due = FALSE
  /\ stops = 0 /\ fails = 0 /\ drops = 0 /\ losses = 0

Paid == \E b \in Bonds : "A" \in ledger[b]
Gone == \E p \in All : st.row[p].gone
GoneUnread == \E p \in All : st.row[p].gone /\ ~st.row[p].claim /\ ~st.row[p].pays     \* and no proof read yet says for whom

\* ---- what the service sees of the chain
Scan == [b \in Bonds |-> IF LateLoss /\ b \in aged THEN NoTx ELSE blk[b]]
InBlock(b) == blk[b] # NoTx
Free(b) == blk[b] = NoTx /\ pool[b] = NoTx
Landed(t) == LET b == Bond(t.p) IN pool[b] = t \/ blk[b] = t
EscrowSeen(p, n) == Landed(Tx(p, n)) /\ ~spent[Bond(p)]

\* ---- the outside
Away == IF Loss = "unlisted" THEN "N" ELSE "P"
Unlisted == Loss \in {"unlisted", "payer", "back"} /\ losses = 1
Come(p) == /\ p \in All \ came /\ ~(Unlisted /\ Loss = "unlisted" /\ p = "N") /\ came' = came \cup {p}
           /\ due' = (due \/ p = "Q" \/ (p = "P" /\ ~Puppet /\ 1 \notin aged))
           /\ UNCHANGED <<inside, pool, blk, peers, aged, spent, ledger, drops>>
Mine(b) == /\ pool[b] # NoTx /\ blk' = [blk EXCEPT ![b] = pool[b]] /\ pool' = [pool EXCEPT ![b] = NoTx]
           /\ UNCHANGED <<inside, came, due, peers, aged, spent, ledger, drops>>
Drop(b) == /\ pool[b].p \in Drops /\ drops < MaxDrops /\ drops' = drops + 1
           /\ peers' = peers \cup {pool[b]} /\ pool' = [pool EXCEPT ![b] = NoTx]
           /\ UNCHANGED <<inside, came, due, blk, aged, spent, ledger>>
PeersMine(t) == /\ Peers /\ ~InBlock(Bond(t.p)) /\ peers' = peers \ {t}
                /\ blk' = [blk EXCEPT ![Bond(t.p)] = t] /\ pool' = [pool EXCEPT ![Bond(t.p)] = NoTx]
                /\ UNCHANGED <<inside, came, due, aged, spent, ledger, drops>>
\* 30 days pass: longer than the few passes a listed proof needs, but for a bond whose slash nobody lists: that waits for just this
Age(b) == /\ InBlock(b) /\ b \notin aged /\ (due => Paid \/ Gone \/ Unlisted)
          /\ aged' = aged \cup {b} /\ UNCHANGED <<inside, came, due, pool, blk, peers, spent, ledger, drops>>
\* a day passes since the first pass that did not find the proof listed. The state keeps when that was, and the chain's clock does the rest
Day == /\ st.day = "open" /\ ~(Loss = "back" /\ "P" \notin came)
       /\ st' = [st EXCEPT !.day = "over"] /\ UNCHANGED <<outside, copy, pc, mem, cur, due, bounds>>

\* ---- a stop, and what may happen to the state file while the service is down
Down == pc' = "idle" /\ mem' = Fresh /\ cur' = NoCur /\ UNCHANGED <<pool, blk, peers, aged, spent, ledger, due, fails, drops>>
Stop == stops < Stops /\ stops' = stops + 1 /\ Down /\ UNCHANGED <<came, st, copy, losses>>
Keep == Loss = "copy" /\ losses = 0 /\ copy = Empty /\ st # Empty /\ copy' = st /\ UNCHANGED <<outside, st, pc, mem, cur, due, bounds>>
Reload(s) == /\ losses = 0 /\ losses' = 1
             /\ st' = s /\ copy' = Empty /\ Down /\ UNCHANGED stops
Lose == \/ Loss = "lost" /\ st # Empty /\ Reload(Empty) /\ UNCHANGED came
        \/ Loss \in {"unlisted", "payer", "back"} /\ blk[1].p = Away /\ ~spent[1] /\ Reload(Empty) /\ came' = came \ {Away}
        \/ Loss = "copy" /\ copy # Empty /\ Reload(copy) /\ UNCHANGED came

\* ---- the service: one action is at most one write of the state file or one transaction sent
Quiet == UNCHANGED <<pool, spent, ledger, fails>>
Head1 == Head(mem.queue).p
Pop(m) == [m EXCEPT !.queue = Tail(@)]
Popped == Pop(mem)
MayFail(p) == fails < Fails /\ p \in Failing

\* checkPosted: the rows the chain does not bear out; the first time after a start also the escrows spent with no stage kept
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
Marked(s, ch) == [s EXCEPT !.row = [p \in All |->
  LET r == s.row[p]
  IN IF Rule # "nomark" /\ r.k = "posted" /\ ~r.gone /\ r.stage = "none" /\ ~EscrowSeen(p, r.n) /\ ch[Bond(p)] = Tx(p, r.n) THEN [r EXCEPT !.gone = TRUE] ELSE r]]
Begin ==
  /\ UNCHANGED kept
  /\ pc = "idle"
  /\ LET recorded == {p \in All : st.int[p].n # 0}
     IN mem' = [mem EXCEPT !.chain = Scan, !.rest = {}, !.queue = IF Rule = "inturn" THEN <<>> ELSE Queue(recorded)]
  /\ pc' = "resume" /\ UNCHANGED <<st, cur>> /\ Quiet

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
        /\ st' = [st EXCEPT !.row[p] = [NoRow EXCEPT !.k = "posted", !.n = i.n, !.pays = i.pays], !.int[p] = NoInt]
        /\ mem' = [Popped EXCEPT !.unset[p] = "no"]
  /\ UNCHANGED <<pc, cur>> /\ Quiet
ResumeSend ==
  /\ UNCHANGED kept
  /\ Resuming
  /\ LET p == Head1  b == Bond(p) IN Free(b) /\ pool' = [pool EXCEPT ![b] = Tx(p, st.int[p].n)]
  /\ UNCHANGED <<st, mem, pc, cur, spent, ledger, fails>>
ResumeRefused ==   \* no answer: sent again next pass; or refused: given up, and built anew in its proof's turn
  /\ UNCHANGED kept
  /\ Resuming
  /\ LET p == Head1 IN
       /\ Free(Bond(p)) /\ MayFail(p) /\ fails' = fails + 1
       /\ \/ /\ mem' = [Popped EXCEPT !.unset[p] = IF st.int[p].pays THEN "open" ELSE "no", !.rest = @ \cup {p}] /\ UNCHANGED st
          \/ /\ mem' = After([mem EXCEPT !.unset[p] = "no"]) /\ st' = [st EXCEPT !.int[p] = NoInt]
  /\ UNCHANGED <<pc, cur, pool, spent, ledger>>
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

List ==
  /\ UNCHANGED kept
  /\ pc = "resume" /\ mem.queue = <<>>
  /\ LET checked == Checked(st, mem.chain)
         known == IF mem.compared THEN checked ELSE Marked(checked, mem.chain)
         \* one taken up is listed again, its escrow neither claimed nor being spent: it is read after all
         again(p) == Rule # "final" /\ p \in came /\ known.row[p].unl /\ ~known.row[p].claim /\ known.row[p].stage = "none"
         s == [known EXCEPT !.row = [p \in All |-> IF again(p) THEN NoRow ELSE known.row[p]]]
         found == {p \in came : s.row[p].k = "none"} \ mem.rest
         lost == {p \in found : mem.chain[Bond(p)].p = p}
     IN st' = s /\ mem' = [mem EXCEPT !.compared = TRUE, !.absent = Unlisted /\ Away \notin came, !.queue = Queue(lost) \o Queue(found \ lost)]
  /\ pc' = "queue" /\ UNCHANGED cur /\ Quiet

\* handle, up to the bond: looked at again after the others, closed, not yet, or read on
Closed(p, s) == [s EXCEPT !.row[p] = [NoRow EXCEPT !.k = "closed"], !.int[p] = NoInt]
Settled(p) == [Popped EXCEPT !.unset[p] = "no"]
\* a slash of the round whose payment this state does not count yet. One found on the chain with its escrow unspent waits for the spent and the recorded ones alone
Uncounted(m, p, own) == \E q \in All \ {p} :
  m.unset[q] = "spent" \/ (m.unset[q] = "open" /\ (~own \/ (Rule # "norecord" /\ st.int[q].n # 0)))
Look ==
  /\ UNCHANGED kept
  /\ pc = "queue" /\ mem.queue # <<>> /\ ~Resuming
  /\ LET p == Head1  b == Bond(p) IN \E taken \in SlashOn(b) :
       LET scan == IF Rule # "oldscan" /\ taken = "-" /\ InBlock(b) /\ mem.chain[b] = NoTx THEN Scan ELSE mem.chain
           seen == IF taken # "-" \/ ~InBlock(b) THEN NoTx ELSE scan[b]
           own == seen.p = p
           unread == seen # NoTx /\ ~own /\ st.row[seen.p].k = "none"
           m == [mem EXCEPT !.chain = scan, !.unset[p] = IF own THEN IF spent[b] THEN "spent" ELSE "open" ELSE @]
           later == /\ Rule # "nolater" /\ ~Head(mem.queue).last /\ ~(own /\ spent[b]) /\ ~(taken # "-" /\ st.row[taken].gone)
                    /\ (own /\ Rule # "ownfirst") \/ unread \/ Uncounted(m, p, own) \/ GoneUnread
           close == st' = Closed(p, st) /\ mem' = [Pop(m) EXCEPT !.unset[p] = "no"] /\ UNCHANGED <<pc, cur>>
           notyet == mem' = Pop(m) /\ UNCHANGED <<st, pc, cur>>
       IN CASE later -> mem' = [Pop(m) EXCEPT !.queue = Append(@, [p |-> p, last |-> TRUE])] /\ UNCHANGED <<st, pc, cur>>
            [] ~later /\ unread -> notyet
            [] ~later /\ taken = "-" /\ ~own /\ ~unread /\ InBlock(b) -> close
            [] ~later /\ taken # "-" /\ st.row[taken].claim -> close
            [] ~later /\ taken # "-" /\ ~st.row[taken].claim /\ st.row[taken].stage = "pending" -> notyet
            [] ~later /\ taken # "-" /\ ~st.row[taken].claim /\ st.row[taken].stage \notin {"none", "pending"} -> close
            [] OTHER -> /\ cur' = [NoCur EXCEPT !.taken = taken, !.own = own, !.spent = own /\ spent[b]]
                        /\ mem' = m /\ pc' = "act" /\ UNCHANGED st
  /\ Quiet

\* the seats do not answer about the round, or no seat hands the proof out. N asks for the round only to follow a correction
ActFails ==
  /\ UNCHANGED kept
  /\ pc = "act" /\ UNCHANGED <<st, pool, spent, ledger>>
  /\ LET p == Head1 IN
       \/ p = "P" /\ Puppet /\ UNCHANGED fails
       \/ ~(p = "P" /\ Puppet) /\ MayFail(p) /\ (p = "N" => \E q \in All : st.row[q].pays) /\ fails' = fails + 1
  /\ mem' = Popped /\ pc' = "queue" /\ cur' = NoCur
Act ==
  /\ UNCHANGED kept
  /\ pc = "act" /\ ~(Head1 = "P" /\ Puppet) /\ UNCHANGED <<pool, spent, ledger, fails>>
  /\ LET p == Head1  b == Bond(p)  t == cur.taken
         owes == Pays(p) /\ ~\E q \in All : st.row[q].pays
         gone == t # "-" /\ st.row[t].gone
         guarded == owes /\ ~gone /\ ~cur.spent /\ (Rule = "noguard" => t = "-") /\ (Rule = "ownfirst" => ~cur.own)
         held == Rule = "holdslash" /\ p = "N" /\ "P" \in came /\ st.row["P"].k = "none"
         waits == held \/ (guarded /\ Uncounted(mem, p, cur.own)) \/ (~cur.own /\ ~gone /\ t # "-" /\ owes /\ ~EscrowSeen(t, st.row[t].n))
         done(new) == st' = new /\ mem' = Settled(p) /\ pc' = "queue" /\ cur' = NoCur
     IN      CASE waits -> UNCHANGED st /\ mem' = Popped /\ pc' = "queue" /\ cur' = NoCur
             [] ~waits /\ cur.own -> done([Closed(p, st) EXCEPT !.row[p] = [NoRow EXCEPT !.k = "posted", !.n = blk[b].n, !.pays = owes, !.gone = cur.spent]])
             [] ~waits /\ gone -> done([Closed(p, st) EXCEPT !.row[p].pays = owes, !.row[t].claim = owes])
             [] ~waits /\ t # "-" /\ ~gone /\ ~owes -> done(Closed(p, st))
             [] ~waits /\ t # "-" /\ ~gone /\ owes /\ Rule = "twowrites" -> st' = Closed(p, st) /\ pc' = "claim" /\ UNCHANGED <<mem, cur>>
             [] ~waits /\ t # "-" /\ ~gone /\ owes /\ Rule # "twowrites" -> done([Closed(p, st) EXCEPT !.row[t].pays = TRUE, !.row[t].claim = TRUE])
             [] OTHER -> \E n \in IF Tx(p, 1) \in peers \/ Landed(Tx(p, 1)) THEN {1, 2} ELSE {1} :
                  /\ st' = [st EXCEPT !.int[p] = [n |-> n, pays |-> owes]]
                  /\ mem' = IF owes THEN [mem EXCEPT !.unset[p] = "open"] ELSE mem
                  /\ cur' = [cur EXCEPT !.n = n, !.pays = owes] /\ pc' = "send"
SecondWrite ==     \* Rule "twowrites": the claim is kept after P's own row
  /\ UNCHANGED kept
  /\ pc = "claim" /\ st' = [st EXCEPT !.row[cur.taken].pays = TRUE, !.row[cur.taken].claim = TRUE]
  /\ mem' = Settled(Head1) /\ pc' = "queue" /\ cur' = NoCur /\ Quiet
Send ==            \* taken; refused, and the record dropped with it; or no answer, and the record kept for the next pass
  /\ UNCHANGED kept
  /\ pc = "send" /\ UNCHANGED <<spent, ledger>>
  /\ LET p == Head1  b == Bond(p)  t == Tx(p, cur.n)  takes == Free(b) \/ pool[b] = t IN
       \/ takes /\ pool' = [pool EXCEPT ![b] = t] /\ pc' = "sent" /\ UNCHANGED <<st, mem, cur, fails>>
       \/ /\ \/ ~takes /\ UNCHANGED fails
             \/ Free(b) /\ MayFail(p) /\ fails' = fails + 1
          /\ st' = [st EXCEPT !.int[p] = NoInt] /\ mem' = Settled(p) /\ pc' = "queue" /\ cur' = NoCur /\ UNCHANGED pool
       \/ /\ takes /\ MayFail(p) /\ fails' = fails + 1 /\ pool' \in {pool, [pool EXCEPT ![b] = t]}
          /\ mem' = Popped /\ pc' = "queue" /\ cur' = NoCur /\ UNCHANGED st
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
Held(p) == /\ ~st.row[p].pays
           /\ Rule = "onlywaiting" => p = "N" /\ "P" \in came /\ st.row["P"].k = "none"
           /\ Rule = "noend" \/ ~(blk[Bond(p)] = Tx(p, st.row[p].n) /\ Bond(p) \in aged)
Pay ==
  /\ UNCHANGED kept
  /\ pc = "pay" /\ mem.queue # <<>> /\ UNCHANGED <<pool, fails, pc, cur>>
  /\ LET p == Head1  b == Bond(p)  r == st.row[p]
         stage(to) == st' = [st EXCEPT !.row[p].stage = to]
         whom == IF r.pays THEN "A" ELSE "reserves"
     IN CASE r.stage = "none" /\ (Held(p) \/ blk[b] # Tx(p, r.n) \/ spent[b]) -> mem' = Popped /\ UNCHANGED <<st, spent, ledger>>
          [] r.stage = "none" -> stage("pending") /\ UNCHANGED <<mem, spent, ledger>>
          [] r.stage = "pending" /\ ~spent[b] -> spent' = [spent EXCEPT ![b] = TRUE] /\ UNCHANGED <<st, mem, ledger>>
          [] r.stage = "pending" -> stage("sent") /\ UNCHANGED <<mem, spent, ledger>>
          [] whom \notin ledger[b] -> ledger' = [ledger EXCEPT ![b] = @ \cup {whom}] /\ UNCHANGED <<st, mem, spent>>
          [] OTHER -> stage("done") /\ mem' = Popped /\ UNCHANGED <<spent, ledger>>
\* unreadEscrow: a slash on the chain that this state does not hold, its hold over, its proof listed by no seat in this pass. Taken up after a day of such passes, as
\* one that paid nobody
Absent == /\ Rule # "nottakenup" /\ mem.absent /\ mem.chain[1].p = Away /\ st.row[Away].k = "none" /\ 1 \in aged /\ ~spent[1]
EndPass ==
  /\ UNCHANGED kept
  /\ pc = "pay" /\ mem.queue = <<>> /\ pc' = "idle"
  /\ LET up == Absent /\ (Rule = "onepass" \/ st.day = "over")
     IN /\ st' = IF up THEN [st EXCEPT !.row[Away] = [NoRow EXCEPT !.k = "posted", !.n = mem.chain[1].n, !.unl = TRUE], !.day = "no"]
                 ELSE [st EXCEPT !.day = IF ~Absent THEN "no" ELSE IF st.day = "no" THEN "open" ELSE st.day]
        /\ mem' = [mem EXCEPT !.chain = Fresh.chain, !.rest = {}, !.absent = FALSE, !.unset[Away] = IF up THEN "no" ELSE @]
  /\ UNCHANGED cur /\ Quiet

Works == \/ Begin \/ ResumeLanded \/ ResumeSend \/ ResumeRefused \/ ResumeLost \/ List \/ Look \/ ActFails \/ Act \/ SecondWrite
         \/ Send \/ Sent \/ ToPay \/ Pay \/ EndPass
Next == \/ Works \/ Stop \/ Keep \/ Lose
        \/ \E p \in All : Come(p)
        \/ \E b \in Bonds : Mine(b) \/ Drop(b) \/ Age(b)
        \/ \E t \in peers : PeersMine(t)
        \/ Day
Spec == /\ Init /\ [][Next]_vars /\ WF_vars(Works) /\ WF_vars(Day) /\ WF_vars(Loss = "back" /\ Unlisted /\ Come("P"))
        /\ \A b \in Bonds : WF_vars(Mine(b)) /\ WF_vars(Age(b))

\* ---- properties
P1_LossOnce == ~("A" \in ledger[1] /\ "A" \in ledger[2])
P2_EscrowOnce == \A b \in Bonds : Cardinality(ledger[b]) <= 1
P3_NoSlashWaits == ("N" \in came ~> InBlock(1)) /\ ("Q" \in came ~> InBlock(2))
P4_HoldEnds == \A b \in Bonds : InBlock(b) ~> spent[b]
P5_CompletePaid == due ~> Paid
P6_PaidOrSaid == due ~> (Paid \/ Gone)
P7_ReadAfterAll == (Unlisted /\ pc = "idle" /\ "P" \in came /\ ~spent[1] /\ st.row["P"].stage = "none") ~> (Paid \/ Gone)

\* ---- witnesses: each must be violated, or a scenario that holds shows nothing
W_NeverPaidFromHeld == ~(stops = Stops /\ st.row["N"].claim /\ "A" \in ledger[1])
W_NeverHeldUnasked == ~("P" \notin came /\ stops = Stops /\ pc = "pay" /\ st.row["N"].k = "posted" /\ InBlock(1) /\ Held("N"))
W_NeverHeldToTheEnd == ~(1 \in aged /\ "P" \in came /\ ledger[1] = {"reserves"} /\ "A" \in ledger[2])
W_NeverMinedByAPeer == ~(drops = MaxDrops /\ peers = {} /\ st.row["N"].claim /\ "A" \in ledger[1])
W_NeverReadAgain == ~(losses = 1 /\ Gone /\ Paid /\ st.row["P"].k # "none" /\ st.row["Q"].stage = "done")
W_NeverGivenUpAndMined == ~(fails = Fails /\ blk[1].p = "P" /\ st.row["P"].k = "posted" /\ ~st.row["P"].pays /\ "A" \in ledger[2])
W_NeverBackInTheDay == ~(Unlisted /\ st.day = "open" /\ "P" \in came)
W_NeverBackAfterTakenUp == ~(st.row["P"].unl /\ "P" \in came /\ ~spent[1])
W_NeverPaidUnlisted == ~(Unlisted /\ 1 \in aged /\ st.row["N"].claim /\ "A" \in ledger[1])
=============================================================================
