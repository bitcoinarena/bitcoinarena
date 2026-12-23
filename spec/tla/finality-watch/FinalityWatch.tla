--------------------------- MODULE FinalityWatch ---------------------------
\* SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
\* Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
(***************************************************************************)
(* One closed round at one seat: its close (settleTheStakes) and its       *)
(* finality watch (watchFinality), cut at every await.  What the code runs *)
(* between two awaits is one step here.  Evidence may arrive at any await  *)
(* and between two passes.  README.md maps every action to its code.       *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  N,          \* runs of the round, 1..N in the order the watch takes them
  Rule,       \* the code version: "base", "r1", "r2", "r3", "r4", "r5", "merged", "guarded", "owned"
  Kinds,      \* what a run may be at the start: "posted", "short", "lateq", "objected"
  FirstKinds, \* the same for run 1: a large scenario is split by it
  StartAt,    \* phases of the clock in which the round's first close may run
  OwnUntil,   \* phase in which a watch that waits on a re-run's own window passes its end time
  Arrivals,   \* how many pieces of evidence may arrive, in any order
  ArriveAt,   \* where they may fall: awaits of the pass and the close, or "idle" between two passes
  HalfHours,  \* TRUE: 30 minutes may pass since the last close
  Throws,     \* TRUE: a close may throw, any number of times
  FirstThrows,\* TRUE: the round's first close may throw too
  Shutdowns,  \* TRUE: the server may be closed at any time
  StoreErrors \* TRUE: a read of the store may fail in the pass itself

Runs == 1..N
Awaits == {"idle", "breathe", "final", "ask", "asking", "gather", "settle"}
ASSUME Rule \in {"base", "r1", "r2", "r3", "r4", "r5", "merged", "guarded", "owned"} /\ ArriveAt \subseteq Awaits
Ver == CASE Rule = "base" -> 0 [] Rule = "r1" -> 1 [] Rule = "r2" -> 2 [] Rule = "r3" -> 3
         [] Rule = "r4" -> 4 [] Rule = "r5" -> 5 [] Rule = "merged" -> 6 [] Rule = "guarded" -> 7 [] Rule = "owned" -> 8

\* THE ROUND'S CLOCK (windowsOf): phase k begins at the k-th of these instants. W is the window's length.
Close == 1        \* end + W: the first objection window closes
FinalAfter == 2   \* + 5 s
RerunClose == 3   \* end + 2W
Deadline == 4     \* + 5 s
OwnClose == 5     \* end + 3W: the re-run's own window closes
OwnFinal == 6     \* + 5 s
GraceEnd == 7     \* + 60 s: a run without a quorum holds the round no longer
Last == 8         \* W later than anything above

VARIABLES
  t,        \* the clock's phase
  ev,       \* run -> the evidence this seat's store holds on it
  left,     \* arrivals still to come
  down,     \* shuttingDown
  pc, i,    \* the await the code stands at, and the run it is for
  first,    \* the round's first close is running: no watch yet
  until, past, turned, q,   \* the watch's: until, pastWindow, turned, ruledRuns
  asked,    \* runs whose peers are being asked now and hold an agreed re-run
  latest,   \* the last close's answer: [ok, rd], rd = how it read every run
  dueDone,  \* base to r3: windows whose end already ran a close
  old,      \* 30 minutes have passed since the last close
  done,     \* the table of the last settlement attempt
  owed, closed, peerOwed, bad,  \* for the properties only
  second, waits, armed, dead    \* a second close of the round beside its watch, see below; still in every scenario of Spec
world == <<t, ev, left>>
watch == <<until, past, turned, q, asked, latest, dueDone, old, done>>
ghost == <<owed, closed, peerOwed, bad>>
vars == <<world, down, pc, i, first, watch, ghost>>
beside == <<second, waits, armed, dead>>

\* ---- HOW A RUN READS NOW: resultFinality, computeFinality, noQuorumWindow (finality.js) ----
V(s, closes, holds, pub, rerun) == [s |-> s, closes |-> closes, passed |-> closes # 0 /\ t >= closes, holds |-> holds,
  pub |-> pub, rerun |-> rerun, pend |-> FALSE]
YesNo(b) == IF b THEN "yes" ELSE "no"
\* a run with no quorum in time, or one short of its postings, goes to the re-run window (noQuorumWindow)
NoQuorum(e) == ~e.obj /\ t >= FinalAfter /\ e.post # "intime"
NoQuorumView(e) ==
  LET pub == IF e.kind = "lateq" THEN "undefined" ELSE YesNo(e.post # "none")
      hold == t < GraceEnd
  IN CASE e.rr = "none" /\ t < Deadline -> V("SUSPENDED", RerunClose, TRUE, pub, TRUE)
       [] e.rr = "none" /\ t >= Deadline -> V("VOID", 0, hold, pub, TRUE)
       [] e.rr # "none" /\ e.obj2 -> V("VOID", OwnClose, FALSE, pub, TRUE)
       [] e.rr = "late" /\ ~e.obj2 -> V("PROVISIONAL", OwnClose, hold, YesNo(e.rpost # "none"), TRUE)
       [] e.rr = "intime" /\ ~e.obj2 ->
            IF t >= Deadline /\ e.rpost # "intime" THEN V("VOID", OwnClose, hold, "no", TRUE)
            ELSE V("PROVISIONAL", OwnClose, hold, YesNo(t >= OwnFinal \/ e.rpost # "none"), TRUE)
ObjectedView(e) ==
  CASE e.rr = "none" -> IF t < Deadline THEN V("SUSPENDED", RerunClose, FALSE, "undefined", TRUE)
                        ELSE V("VOID", 0, FALSE, "undefined", TRUE)
    [] e.rr # "none" /\ e.obj2 -> V("VOID", OwnClose, FALSE, "undefined", TRUE)
    [] e.rr # "none" /\ ~e.obj2 ->
         IF t < OwnFinal THEN V("PROVISIONAL", OwnClose, FALSE, "undefined", TRUE)   \* this answer has no `published`
         ELSE IF e.rpost = "none" THEN V("SUSPENDED", OwnClose, FALSE, "no", TRUE)
         ELSE V("PROVISIONAL", OwnClose, FALSE, "yes", TRUE)
Evidence(e) ==      \* computeFinality: what the evidence says, whatever is still being checked
  CASE e.fin -> V("FINAL", 0, FALSE, "yes", FALSE)
    [] e.wr -> V("DECIDED", 0, FALSE, "undefined", FALSE)       \* §13C's outcome is written (round.noQuorum)
    [] ~e.fin /\ ~e.wr /\ e.obj -> ObjectedView(e)
    [] ~e.fin /\ ~e.wr /\ NoQuorum(e) -> NoQuorumView(e)
    [] OTHER -> V("PROVISIONAL", Close, FALSE, YesNo(e.post # "none"), FALSE)
\* finalityStep: while an objection that came in time is being checked, a run that is FINAL or may be signed FINAL reads SUSPENDED
View(r) == LET e == ev[r] v == Evidence(e) IN
  IF e.chk /\ (e.fin \/ (v.s = "PROVISIONAL" /\ t >= (IF v.rerun THEN OwnFinal ELSE FinalAfter) /\ e.rr # "late"))
  THEN [V("SUSPENDED", IF e.fin THEN (IF e.rr = "none" THEN Close ELSE OwnClose) ELSE v.closes, v.holds, "yes", v.rerun) EXCEPT !.pend = TRUE]
  ELSE v
Open(v) == v.s \notin {"FINAL", "DECIDED"}
\* gatherFinal has a run to ask FINAL signatures for (`signable` or `askFinalOn`)
Askable(r) == LET e == ev[r] IN
  IF View(r).pend THEN ~e.fin /\ e.kind = "quorum" /\ NoQuorum(e)
  ELSE IF e.obj THEN t >= OwnFinal /\ View(r).s = "PROVISIONAL"
  ELSE t >= FinalAfter /\ (e.kind # "lateq" \/ e.rr = "late" \/ (t >= OwnFinal /\ View(r).s = "PROVISIONAL"))

\* ---- WHAT THE SETTLEMENT READS: settleWaitsOn, entriesOnRecord ----
Blocks(v) == (v.s = "PROVISIONAL" /\ ~v.rerun) \/ v.holds
Table == [r \in Runs |-> LET s == View(r).s IN
  IF s = "FINAL" THEN "final" ELSE IF s \in {"VOID", "DECIDED"} THEN "void" ELSE "out"]
\* settleWaitsOn lets a run through whose objection is being checked; the settlement itself refuses it
Refused == \E r \in Runs : View(r).pend
CanSettle == ~Refused /\ \A r \in Runs : ~Blocks(View(r))
\* the round can settle, and no attempt was made on the runs as they are
Missed == CanSettle /\ done # Table

\* ---- THE WATCH'S QUESTIONS (watchFinality) ----
Waiting == IF latest.ok THEN {r \in Runs : latest.rd[r].s = "PROVISIONAL"} ELSE {}
SuspendedShort == latest.ok /\ \E r \in Runs : latest.rd[r].s = "SUSPENDED"
Unposted == \E r \in Waiting : latest.rd[r].pub = "no"
NotFinalYet == \E r \in Runs : Open(View(r))
PostingShort == \E r \in Runs : LET v == View(r) IN
  Open(v) /\ v.pub # "yes" /\ (Ver >= 1 => v.s # "VOID")
DueNow == {<<r, latest.rd[r].closes>> : r \in {x \in Waiting : t >= latest.rd[x].closes}}
FinalSince == \E r \in Waiting : View(r).s = "FINAL"
RuledMoved == latest.ok /\ \E r \in Runs : latest.rd[r].s = "VOID" /\ View(r).s # "VOID"
\* openReading: r4 the state and whether its window has closed; r5 also which window; merged also holdsRound
Reading(v) == IF ~Open(v) THEN <<>>
  ELSE <<v.s, v.passed, IF Ver >= 5 THEN v.closes ELSE 0, Ver >= 6 /\ v.holds>>
Moved == ~latest.ok \/ \E r \in Runs : Reading(latest.rd[r]) # <<>> /\ Reading(View(r)) # Reading(latest.rd[r])
CloseDue(tu) ==
  \/ tu \/ Unposted \/ SuspendedShort \/ (past /\ PostingShort)
  \/ Ver <= 3 /\ (~(DueNow \subseteq dueDone) \/ FinalSince)
  \/ Ver = 3 /\ RuledMoved
  \/ Ver >= 4 /\ (Moved \/ old)

\* ---- STEPS THAT SEVERAL ACTIONS END IN ----
Min(S) == CHOOSE x \in S : \A y \in S : x <= y
After(r) == {x \in Runs : x > r /\ ~ev[x].wr}        \* decidedHere skips a run without an await
Unread == [ok |-> FALSE, rd |-> [r \in Runs |-> V("none", 0, FALSE, "undefined", FALSE)]]
Snapshot == [r \in Runs |-> View(r)]
\* nobody has a posting or a re-run left to make
Quiet == \A r \in Runs : LET v == View(r) e == ev[r] IN
  v.s # "SUSPENDED" /\ (v.s = "PROVISIONAL" => (IF v.rerun THEN e.rpost ELSE e.post) # "none")
\* an objected run on its re-run, before its own window's + 5 s: resultFinality answers without `published`
Unsaid == \E r \in Runs : LET v == View(r) IN v.s = "PROVISIONAL" /\ v.pub = "undefined"
Same == latest.ok /\ latest.rd = Snapshot /\ ~old

Stop == pc' = "ended" /\ UNCHANGED <<i, first, watch, owed, closed, peerOwed>>
EndPass(b) ==       \* setTimeout(tick, every)
  /\ pc' = "idle" /\ i' = 0
  /\ bad' = b \cup (IF owed /\ ~closed THEN {"no close"} ELSE {})
              \cup (IF \E r \in peerOwed : ev[r].peer /\ ev[r].rr = "none" THEN {"peer not asked"} ELSE {})
  /\ owed' = FALSE /\ closed' = FALSE /\ peerOwed' = {}
StartClose ==       \* settleTheStakes, up to its first await
  /\ pc' = "gather" /\ i' = 0 /\ closed' = TRUE /\ old' = FALSE
  /\ asked' = {r \in Runs : ev[r].peer /\ ev[r].rr = "none"}
  /\ dueDone' = (IF Ver <= 3 THEN dueDone \cup DueNow ELSE dueDone)
  /\ bad' = bad \cup (IF Same THEN {"close with nothing changed"} ELSE {})
                \cup (IF Same /\ Quiet THEN {"close on a quiet round"} ELSE {})
                \cup (IF Same /\ Quiet /\ ~Unsaid THEN {"close on a quiet round, postings known"} ELSE {})
  /\ UNCHANGED <<owed, peerOwed>>
\* after the last run's FINAL check: shuttingDown, then the close, the ruled runs' peers, or the end of the pass
\* "guarded": a close that threw is run again only when its turn has come. The turns have no clock here (close-turns.test.js has one), so every
\* pass after a throw may run it or leave it.
Threw == Ver >= 7 /\ ~latest.ok
\* for the witnesses: a throw before any run was settled on as FINAL, so that a settlement seen later came after it
Thrown == IF \E r \in Runs : done[r] = "final" THEN {} ELSE {"threw"}
AfterRuns(tu, qq) ==
  /\ turned' = tu
  /\ \/ CloseDue(tu) /\ StartClose /\ q' = {}
     \/ /\ (CloseDue(tu) => Threw)
        /\ IF qq # {} /\ Ver >= 2
           THEN pc' = "ask" /\ i' = Min(qq) /\ q' = qq \ {Min(qq)} /\ UNCHANGED <<asked, dueDone, old, ghost>>
           ELSE EndPass(bad) /\ q' = {} /\ UNCHANGED <<asked, dueDone, old>>
NextRun(tu, qq) ==
  IF After(i) # {} THEN pc' = "breathe" /\ i' = Min(After(i)) /\ turned' = tu /\ q' = qq /\ UNCHANGED <<asked, dueDone, old, ghost>>
  ELSE AfterRuns(tu, qq)

\* ---- THE PASS (ticked) ----
Tick ==
  /\ pc = "idle" /\ ~down
  /\ LET ends == {IF latest.rd[r].closes = Close THEN RerunClose ELSE OwnUntil : r \in Waiting}   \* stretch()
         u == IF \E x \in ends : x > until THEN CHOOSE x \in ends : \A y \in ends : x >= y ELSE until
         open == NotFinalYet \/ (Ver >= 4 /\ Moved)
     IN /\ until' = u
        /\ IF (Waiting = {} /\ ~SuspendedShort /\ ~open) \/ (t >= u /\ ~open)
           THEN pc' = "ended" /\ UNCHANGED <<i, past, turned, q, asked, dueDone, old, ghost>>
           ELSE /\ past' = (past \/ t >= u)
                /\ owed' = (Missed /\ ~Threw) /\ closed' = FALSE /\ UNCHANGED bad
                /\ peerOwed' = {r \in Runs : past' /\ ev[r].peer /\ ev[r].rr = "none" /\ View(r).s = "VOID"}
                /\ turned' = FALSE /\ q' = {} /\ UNCHANGED <<asked, dueDone, old>>
                /\ pc' = "breathe" /\ i' = (IF After(0) # {} THEN Min(After(0)) ELSE 0)   \* 0: no run left to ask, no await
  /\ UNCHANGED <<world, down, first, latest, done>>

Breathed ==         \* after breathe(): read the run, then ask for its FINAL signatures
  /\ pc = "breathe" /\ ~down
  /\ LET v == View(i)
         add == past /\ v.s = "VOID" /\ Ver >= 1 /\ (Ver <= 4 => v.pub # "yes")
         qq == IF add THEN q \cup {i} ELSE q
     IN IF i = 0 \/ ~Open(v) THEN NextRun(turned, q)
        ELSE \/ Askable(i) /\ pc' = "final" /\ q' = qq /\ UNCHANGED <<i, turned, asked, dueDone, old, ghost>>
             \/ IF Ver = 1 /\ add    \* nothing to ask, or asked a moment ago (gatherWait)
                THEN pc' = "asking" /\ asked' = (IF ev[i].peer /\ ev[i].rr = "none" THEN {i} ELSE {})
                     /\ q' = qq /\ UNCHANGED <<i, turned, dueDone, old, ghost>>
                ELSE NextRun(turned, qq)
  /\ UNCHANGED <<world, down, first, until, past, latest, done>>

FinalGathered ==    \* gatherFinal returned
  /\ pc = "final" /\ ~down
  /\ LET tu == turned \/ (Ver <= 3 /\ View(i).s = "FINAL")
     IN IF Ver = 1 /\ i \in q
        THEN pc' = "asking" /\ asked' = (IF ev[i].peer /\ ev[i].rr = "none" THEN {i} ELSE {})
             /\ turned' = tu /\ UNCHANGED <<i, q, dueDone, old, ghost>>
        ELSE NextRun(tu, q)
  /\ UNCHANGED <<world, down, first, until, past, latest, done>>

AskPeers ==         \* the ruled runs' loop: after breathe(), rerunAndFile
  /\ pc = "ask" /\ ~down /\ pc' = "asking"
  /\ asked' = (IF ev[i].peer /\ ev[i].rr = "none" THEN {i} ELSE {})
  /\ UNCHANGED <<world, down, i, first, until, past, turned, q, latest, dueDone, old, done, ghost>>

PeersAsked ==       \* rerunAndFile returned
  /\ pc = "asking" /\ ~down /\ asked = {}
  /\ LET tu == turned \/ (Ver = 2 /\ View(i).s # "VOID")
         due == CASE Ver = 2 -> tu [] Ver = 3 -> RuledMoved [] Threw -> FALSE [] OTHER -> Moved
     IN IF Ver = 1 THEN NextRun(turned, q \ {i})
        ELSE /\ turned' = tu
             /\ IF q # {} THEN pc' = "ask" /\ i' = Min(q) /\ q' = q \ {Min(q)} /\ UNCHANGED <<asked, dueDone, old, ghost>>
                ELSE /\ q' = {}
                     /\ IF due THEN StartClose ELSE EndPass(bad) /\ UNCHANGED <<asked, dueDone, old>>
  /\ UNCHANGED <<world, down, first, until, past, latest, done>>

PassThrows ==       \* decidedHere(), notFinalYet() or moved() throws: ticked rejects. Up to "merged" that is before it sets the next timer;
                    \* "guarded": tick sets it whatever ticked did, and the pass that failed owes nothing
  /\ StoreErrors /\ ~down /\ pc \in {"idle", "breathe", "final", "asking"} /\ asked = {}
  /\ IF Ver >= 7 THEN pc' = "idle" /\ i' = 0 /\ owed' = FALSE /\ closed' = FALSE /\ peerOwed' = {} /\ bad' = bad \cup Thrown
          /\ UNCHANGED <<first, watch>>
     ELSE Stop /\ UNCHANGED bad
  /\ UNCHANGED <<world, down>>

\* ---- THE CLOSE (settleTheStakes) ----
WatchStarts ==      \* watchFinality, called once the first close has returned; "guarded": or has thrown
  until' = (CASE t = 0 -> FinalAfter [] t = Close -> RerunClose [] t \in {FinalAfter, RerunClose} -> t + 2
              [] t = Deadline -> OwnFinal [] OTHER -> Last)
CloseReturns(b) ==
  /\ first' = FALSE /\ EndPass(b) /\ (IF first THEN WatchStarts ELSE UNCHANGED until)
CloseReads ==       \* the postings and re-runs are gathered: `read`, `waiting`, `suspended`, then settle()
  /\ pc = "gather" /\ ~down /\ asked = {}
  /\ latest' = [ok |-> TRUE, rd |-> Snapshot]
  /\ IF \A r \in Runs : ~Blocks(View(r))
     THEN done' = (IF Refused THEN done ELSE Table) /\ pc' = "settle" /\ UNCHANGED <<i, first, until, ghost>>
     ELSE CloseReturns(bad) /\ UNCHANGED done
  /\ UNCHANGED <<world, down, past, turned, q, asked, dueDone, old>>
CloseThrows ==
  /\ Throws /\ pc = "gather" /\ ~down /\ asked = {} /\ (first => FirstThrows)
  /\ latest' = Unread
  /\ IF Ver < 7 THEN IF first THEN pc' = "ended" /\ UNCHANGED <<i, first, until, ghost>> ELSE CloseReturns(bad)
     ELSE \/ CloseReturns(bad \cup Thrown)      \* settleTheStakes threw: the watch goes on, or starts, with no reading
          \/ /\ first /\ pc' = "again" /\ bad' = bad \cup Thrown      \* a step before it threw, or the watch's own start
             /\ UNCHANGED <<i, first, until, owed, closed, peerOwed>>
  /\ UNCHANGED <<world, down, past, turned, q, asked, dueDone, old, done>>
CloseAgain ==       \* its turn has come: the round's close from its start
  /\ pc = "again" /\ ~down /\ pc' = "gather"
  /\ UNCHANGED <<world, down, i, first, watch, ghost>>
SettleDone ==
  /\ pc = "settle" /\ ~down /\ CloseReturns(bad)
  /\ UNCHANGED <<world, down, past, turned, q, asked, latest, dueDone, old, done>>

\* ---- AFTER close(): what the step that was awaiting still does ----
Reject == bad' = bad \cup {"read after shutdown", "pass rejected"}
ReadsLate == bad' = bad \cup {"read after shutdown"}
AfterShutdown ==
  /\ down /\ pc \notin {"idle", "ended", "again"}
  /\ CASE Ver >= 7 /\ pc = "breathe" -> UNCHANGED bad     \* shuttingDown is read after every await
       [] Ver >= 7 /\ pc = "final" -> ReadsLate           \* gatherFinal's own read, inside a try
       [] Ver < 7 /\ pc \in {"breathe", "final"} ->      \* the next run's decidedHere() stands outside every try
            IF \E x \in Runs : x > i THEN Reject ELSE ReadsLate
       [] pc = "ask" -> IF Ver >= 3 THEN UNCHANGED bad ELSE Reject
       [] pc = "asking" -> IF Ver >= 3 \/ (Ver = 1 /\ i = N) THEN ReadsLate ELSE Reject
       [] pc = "gather" -> ReadsLate
       [] pc = "settle" -> IF first /\ Ver < 7 THEN ReadsLate ELSE UNCHANGED bad
  /\ Stop /\ UNCHANGED <<world, down>>

\* ---- WHAT ARRIVES, at any await or between two passes ----
Nothing == [kind |-> "quorum", post |-> "none", obj |-> FALSE, rr |-> "none", rpost |-> "none", obj2 |-> FALSE,
  chk |-> FALSE, fin |-> FALSE, wr |-> FALSE, peer |-> FALSE]
OnlyFinal(e) == [Nothing EXCEPT !.fin = TRUE, !.rr = IF e.rr = "late" THEN "late" ELSE "none"]
\* once a run is on a re-run, a late posting of the first run is read no more: held or not is one state
WithRerun(e, rr) == [e EXCEPT !.rr = rr, !.peer = FALSE, !.post = IF e.post = "none" /\ ~e.obj THEN "late" ELSE @]
Arrive(r, e) == ev' = [ev EXCEPT ![r] = e] /\ left' = left - 1
Now(r) == ~down /\ (pc \in ArriveAt \/ (pc \in {"ended", "again"} /\ "idle" \in ArriveAt)) /\ ~ev[r].wr
Can(r) == left > 0 /\ Now(r) /\ ~ev[r].fin
Rest == UNCHANGED <<t, down, pc, i, first, watch, ghost>>
FinalSigned(r) ==   \* the threshold of FINAL signatures is held: POST /final-sig, or a peer's answer
  /\ Can(r) /\ LET e == ev[r] IN
     (IF e.obj \/ e.kind = "lateq" THEN e.rr # "none" /\ ~e.obj2 /\ t >= OwnFinal ELSE t >= FinalAfter)
  /\ Arrive(r, IF ev[r].chk THEN [ev[r] EXCEPT !.fin = TRUE, !.peer = FALSE] ELSE OnlyFinal(ev[r])) /\ Rest
ObjectionComes(r) == \* POST /objection: its arrival is kept, then its check runs (withPendingObjection)
  /\ Can(r) /\ ~ev[r].chk /\ ~ev[r].obj2
  /\ IF ev[r].rr # "none" THEN t < OwnFinal ELSE t < FinalAfter /\ ~ev[r].obj /\ ev[r].kind # "lateq"
  /\ Arrive(r, [ev[r] EXCEPT !.chk = TRUE]) /\ Rest
\* its check answers, whenever that is: refused, or taken against the run (Objected) or the agreed re-run (ObjectedAgain)
Answers(r, e) == Now(r) /\ ev[r].chk /\ ev' = [ev EXCEPT ![r] = e] /\ left' = left /\ Rest
Refuse(r) == Answers(r, IF ev[r].fin THEN OnlyFinal(ev[r]) ELSE [ev[r] EXCEPT !.chk = FALSE])
Objected(r) == ev[r].rr = "none" /\ ~ev[r].obj /\ Answers(r, [Nothing EXCEPT !.obj = TRUE])
ObjectedAgain(r) ==
  ev[r].rr # "none" /\ Evidence(ev[r]).s = "PROVISIONAL" /\ Answers(r, [ev[r] EXCEPT !.obj2 = TRUE, !.chk = FALSE])
RerunAgreed(r) ==   \* taken by the re-run watch or a close, up to the end of the grace; later only by an ask (TakeRerun)
  /\ Can(r) /\ ev[r].rr = "none" /\ (IF ev[r].obj THEN t < Deadline ELSE NoQuorum(ev[r]) /\ t < GraceEnd)
  /\ Arrive(r, WithRerun(ev[r], IF t < Deadline THEN "intime" ELSE "late")) /\ Rest
OutcomeWritten(r) == \* putNoQuorum, by the re-run watch or by any read that decides (computeFinality): a no-quorum run only
                     \* inside its grace; a posted run short of FINAL at the deadline
  /\ Can(r) /\ t >= Deadline /\ ~ev[r].obj2
  /\ LET v == View(r) IN (v.s = "VOID" /\ (NoQuorum(ev[r]) => t < GraceEnd)) \/ (v.s = "PROVISIONAL" /\ ~v.rerun)
  /\ Arrive(r, [Nothing EXCEPT !.wr = TRUE]) /\ Rest
Posted(r) ==
  /\ Can(r)
  /\ \/ ev[r].kind = "quorum" /\ ~ev[r].obj /\ ev[r].post = "none" /\ \E p \in (IF t = 0 THEN {"intime", "late"} ELSE {"late"}) :
          Arrive(r, [ev[r] EXCEPT !.post = p])
     \/ ev[r].rr # "none" /\ ev[r].rpost = "none"
          /\ Arrive(r, [ev[r] EXCEPT !.rpost = IF t < Deadline THEN "intime" ELSE "late"])
  /\ Rest
PeerBack(r) ==      \* a peer that holds the agreed re-run answers from now on
  /\ Can(r) /\ ~ev[r].peer /\ ev[r].rr = "none" /\ t >= Deadline /\ NoQuorum(ev[r])
  /\ Arrive(r, [ev[r] EXCEPT !.peer = TRUE]) /\ Rest
TakeRerun(r) ==
  /\ pc \in {"asking", "gather"} /\ ~down /\ r \in asked /\ asked' = asked \ {r}
  /\ ev' = (IF ev[r].peer /\ ev[r].rr = "none" THEN [ev EXCEPT ![r] = WithRerun(ev[r], "late")] ELSE ev)
  /\ UNCHANGED <<t, left, down, pc, i, first, until, past, turned, q, latest, dueDone, old, done, ghost>>
ClockMoves == t < Last /\ ~down /\ t' = t + 1 /\ UNCHANGED <<ev, left, down, pc, i, first, watch, ghost>>
HalfHour ==         \* CLOSE_AGAIN_MS
  /\ HalfHours /\ Ver >= 4 /\ pc = "idle" /\ ~old /\ ~down /\ old' = TRUE
  /\ UNCHANGED <<world, down, pc, i, first, until, past, turned, q, asked, latest, dueDone, done, ghost>>
Shutdown == Shutdowns /\ ~down /\ (pc = "breathe" => i # 0) /\ down' = TRUE /\ UNCHANGED <<world, pc, i, first, watch, ghost>>

NewRun(k) == [Nothing EXCEPT !.kind = IF k = "lateq" THEN "lateq" ELSE "quorum", !.post = IF k = "posted" THEN "intime" ELSE "none",
  !.obj = k = "objected"]
Init ==
  /\ t \in StartAt /\ left = Arrivals /\ down = FALSE
  /\ \E k \in {x \in [Runs -> Kinds \cup FirstKinds] : \A r \in Runs : x[r] \in (IF r = 1 THEN FirstKinds ELSE Kinds)} : ((\E r \in Runs : k[r] = "lateq") => t >= FinalAfter) /\ ev = [r \in Runs |-> NewRun(k[r])]
  /\ pc = "gather" /\ i = 0 /\ first = TRUE /\ until = 0 /\ past = FALSE /\ turned = FALSE /\ q = {} /\ asked = {}
  /\ latest = Unread
  /\ dueDone = {} /\ old = FALSE /\ done = [r \in Runs |-> "none"]
  /\ owed = FALSE /\ closed = FALSE /\ peerOwed = {} /\ bad = {}
Next ==
  \/ Tick \/ Breathed \/ FinalGathered \/ AskPeers \/ PeersAsked \/ CloseReads \/ CloseThrows \/ CloseAgain \/ SettleDone \/ PassThrows
  \/ AfterShutdown \/ ClockMoves \/ HalfHour \/ Shutdown
  \/ \E r \in Runs : FinalSigned(r) \/ ObjectionComes(r) \/ Refuse(r) \/ Objected(r) \/ RerunAgreed(r) \/ ObjectedAgain(r) \/ OutcomeWritten(r)
                     \/ Posted(r) \/ PeerBack(r) \/ TakeRerun(r)
Still == second = "none" /\ waits = {} /\ armed = FALSE /\ dead = FALSE
Spec == Init /\ Still /\ [][Next /\ UNCHANGED beside]_<<vars, beside>>

\* ---- A SECOND CLOSE OF THE ROUND BESIDE ITS STANDING WATCH (Beside): the start's walk, a `close` on the socket ----
\* `waits`: the closes that threw and are to run again. "guarded" kept one entry for the round, whoever threw, and a timer beside it (`armed`);
\* "owned": each close has an entry of its own, and the one timer goes by the entries.
OfWatch == IF Ver >= 8 THEN "watch" ELSE "round"
OfSecond == IF Ver >= 8 THEN "second" ELSE "round"
WatchClosed(from) == pc \in from /\ pc' \in {"idle", "ended"} /\ ~down
WatchStep ==        \* a step of the watch, and what its close does to `waits`
  /\ Next /\ UNCHANGED <<second, armed, dead>>
  /\ waits' = IF WatchClosed({"gather", "settle"}) THEN (IF latest'.ok THEN waits \ {OfWatch} ELSE waits \cup {OfWatch}) ELSE waits
WatchLeft ==        \* every close of the round threw for a day
  /\ pc = "idle" /\ ~down /\ ~latest.ok /\ OfWatch \in waits /\ pc' = "ended" /\ waits' = waits \ {OfWatch}
  /\ UNCHANGED <<world, down, i, first, watch, ghost, second, armed, dead>>
SecondStep ==
  /\ UNCHANGED vars
  /\ \/ second = "none" /\ ~first /\ ~down /\ second' = "runs" /\ UNCHANGED <<waits, armed, dead>>
     \/ second = "runs" /\ second' = "over" /\ waits' = (IF down THEN waits ELSE waits \ {OfSecond}) /\ UNCHANGED <<armed, dead>>   \* it returns, or is left after a day
     \/ /\ second = "runs" /\ ~down /\ second' = "waits"             \* it throws before its watch
        /\ waits' = waits \cup {OfSecond} /\ armed' = TRUE /\ UNCHANGED dead
     \/ /\ armed /\ ~down /\ second = "waits"                         \* the timer
        /\ IF Ver >= 8 THEN OfSecond \in waits /\ second' = "runs" /\ armed' = FALSE /\ UNCHANGED <<waits, dead>>
           ELSE \/ second' = "runs" /\ armed' = FALSE /\ UNCHANGED <<waits, dead>>
                \/ OfSecond \notin waits /\ dead' = TRUE /\ UNCHANGED <<second, waits, armed>>    \* held by the hour's count: reads the entry for its next wait
Beside == Init /\ Still /\ [][~dead /\ (WatchStep \/ WatchLeft \/ SecondStep)]_<<vars, beside>>

\* ---- ORDERS OF EVENTS, for a scenario that repeats a report's (CONSTRAINT in its .cfg) ----
\* the review probes' set-up (a watch of 500 ms): everything arrives once the watch is past its end time
AllPastTheEnd == left < Arrivals => past
\* P3: no close finds two runs moved, so the throw comes before the other run's move
OneMoveAClose == pc = "gather" /\ latest.ok => Cardinality({r \in Runs : latest.rd[r] # View(r)}) <= 1
\* P7b: the second objection comes in the 5 s after the window of a run the last close listed waiting
SecondOnAWaitingRun == t < OwnFinal /\ \A r \in Runs : ev[r].obj2 => latest.rd[r].s = "PROVISIONAL" /\ latest.rd[r].passed
SecondPastTheEnd == \A r \in Runs : ev[r].obj2 => past
\* found at r5: the grace ends on a run that waits for its FINAL signatures
GraceOnAWaitingRun == t >= OwnFinal => \A r \in Runs : View(r).s = "PROVISIONAL"
\* #6059: the passes kept up with the clock, so the watch was stretched to its end time after the re-run's own window
Stretched == pc = "idle" /\ t >= OwnFinal => until = OwnUntil

\* ---- PROPERTIES ----
\* 1. No settlement is missed: a pass that starts while the round can settle on runs no attempt has seen runs the close.
\* "guarded": but for a pass after a close that threw, which may leave it to a later one.
P1_ClosedOnNextPass == "no close" \notin bad
\* ... and the watch never ends on such a round, nor on one that can still become one.
P1_WatchStays == pc = "ended" /\ ~down => ~Missed
\* ... and a pass past the watch's end time takes the agreed re-run a peer can hand it for a run read VOID.
P1_PeersAsked == "peer not asked" \notin bad
\* 2. A quiet round stays quiet: no close when nothing changed since the last one, but the 30-minute one.
P2_QuietStaysQuiet == "close on a quiet round" \notin bad
\* The same but for finding N1 (README.md): the rounds in which resultFinality says nothing about a posting.
P2_QuietButN1 == "close on a quiet round, postings known" \notin bad
\* The same without the word "quiet": a run that waits for a re-run or a posting closes on every pass by design.
P2_Literal == "close with nothing changed" \notin bad
\* 3. After a shutdown nothing reads the store; the weaker one: no read outside a try, which rejects the pass.
P3_NoReadAfterShutdown == "read after shutdown" \notin bad
P3_PassNotRejected == "pass rejected" \notin bad
\* #6059: the watch does not end on a run its last close listed SUSPENDED and that is FINAL now.
Q6059_SuspendedThenFinal == pc = "ended" /\ ~down /\ Missed /\ latest.ok
  => \A r \in Runs : View(r).s = "FINAL" => latest.rd[r].s # "SUSPENDED"
\* 4. (Beside) The timer never finds its entry gone, which ends the process ...
P4_ProcessLives == ~dead
\* ... a second close that threw is never forgotten ...
P4_SecondRunsAgain == second = "waits" /\ ~down => armed /\ OfSecond \in waits
\* ... and a watch whose own last close returned is not held by the other's throw.
P4_WatchNotHeld == pc = "idle" /\ latest.ok => OfWatch \notin waits
\* Witnesses, each expected to be violated: the state is reached. W_NeverPaidAndEnded runs with the constants of every merged scenario.
W_NeverSettledOnLateRerun == ~(pc = "idle" /\ \E r \in Runs : ev[r].rr = "late" /\ done[r] = "final")
W_NeverPaidAndEnded == ~(pc = "ended" /\ \E r \in Runs : done[r] = "final")
\* for "guarded": a settlement is attempted on a FINAL run after a close or a pass threw
W_NeverPaidAfterAThrow == ~(pc = "ended" /\ "threw" \in bad /\ \E r \in Runs : done[r] = "final")
\* for Beside: the second close runs again after the watch's close returned, or the watch was left, while it waited
W_NeverAgainAfterTheWatch == ~(second = "runs" /\ OfSecond \in waits /\ (pc = "ended" \/ latest.ok) /\ OfWatch \notin waits /\ "threw" \in bad)
W_NeverRefusedAgain == ~(pc = "idle" /\ latest.ok /\ \E r \in Runs : latest.rd[r].pend /\ View(r).s = "PROVISIONAL")
W_NeverQuiet == ~(pc = "asking" /\ Same /\ Quiet)
TypeOK == t \in 0..Last /\ pc \in Awaits \cup {"ended", "again"} /\ second \in {"none", "runs", "waits", "over"} /\ q \subseteq Runs /\ asked \subseteq Runs /\ left \in 0..Arrivals
=============================================================================
