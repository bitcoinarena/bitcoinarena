-------------------------- MODULE MarketOutcome --------------------------
(***************************************************************************)
(* The result of one Up or Down window at its seven seats, and the money   *)
(* after it: seven drawn attestors sign one word each, five over one body  *)
(* make the attestation, every seat ends FINAL or VOID for good, and five  *)
(* seats of one mind move the locks.                                       *)
(* "da" packages/arena-node/src/drawn-attestor.js, "gm" game-market.js,    *)
(* "sv" server.js, "at" packages/arena-protocol/src/attested.js.           *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Seats, T,        \* the round's seats (a symmetry set) and the threshold, 7 and 5
  Proofs,          \* peers that must say they took it in time: n - T + 1       (sv:1386)
  Holes,           \* attestors that signed nothing or another body (a hole in their readings, a near tie)
  LateWords,       \* TRUE: the fifth word may come at any time up to the deadline
  Margin,          \* 0 live; 1: a seat takes a first attestation no later than one step before the deadline, a hand-on up to it
  MaxDead, MaxRestart

\* steps: 0 the window ended, 1 the last moment before the deadline, 2 the 30 s after it (hand-on grace), 3 after the grace, 4 after the cut's 60 s: FINAL
\* (Up or Down: the deadline and the common cut of the objection window are the same instant, 10 min after the close)
D == 2
End == 5
None == 9
VARIABLES now, up, dead, restarts, made, took, st, fate
vars == <<now, up, dead, restarts, made, took, st, fate>>
Sym == Permutations(Seats)

Init == /\ now = 0 /\ up = [s \in Seats |-> TRUE] /\ dead = 0 /\ restarts = 0 /\ made = FALSE
        /\ took = [s \in Seats |-> None] /\ st = [s \in Seats |-> "OPEN"] /\ fate = [s \in Seats |-> "N"]
\* da: five of the seven over one body, in time (at:259)
Make == /\ ~made /\ 7 - Holes >= 5 /\ now < D - Margin /\ (LateWords \/ now = 0)
        /\ made' = TRUE /\ UNCHANGED <<now, up, dead, restarts, took, st, fate>>
\* the combined one posted by an attestor's seat to every seat (sv:5452 hold), or handed on by one that has it (sv:1420 handOutcomeOn)
\* with the Margin only a hand-on of a living seat that has it counts in the last step
TakeOk(s) == /\ made /\ up[s] /\ took[s] = None /\ st[s] = "OPEN" /\ now < D
             /\ (Margin = 1 /\ now = 1) => \E p \in Seats : up[p] /\ took[p] # None
Take(s) == /\ TakeOk(s) /\ took' = [took EXCEPT ![s] = now] /\ UNCHANGED <<now, up, dead, restarts, made, st, fate>>
\* across the deadline: only on the word of Proofs peers that took it before (sv:1377 outcomeTakenByPeer), and only inside the grace
LateOk(s) == /\ made /\ up[s] /\ took[s] = None /\ st[s] = "OPEN" /\ now = D
             /\ Cardinality({p \in Seats \ {s} : up[p] /\ took[p] # None}) >= Proofs
TakeLate(s) == /\ LateOk(s) /\ took' = [took EXCEPT ![s] = 1] /\ UNCHANGED <<now, up, dead, restarts, made, st, fate>>
\* gm:140 marketStateOf: VOID once the grace is over, FINAL 60 s after the cut; both for good
DecideOk(s) == up[s] /\ st[s] = "OPEN" /\ ((took[s] = None /\ now > D) \/ (took[s] # None /\ now >= D + 2))
Decide(s) == /\ DecideOk(s) /\ st' = [st EXCEPT ![s] = IF took[s] = None THEN "VOID" ELSE "FINAL"]
             /\ UNCHANGED <<now, up, dead, restarts, made, took, fate>>
\* settlement.js:2456 and forfeit.js:458: a seat signs one way out of a lock
MoveOk(s) == up[s] /\ fate[s] = "N" /\ st[s] # "OPEN"
Move(s) == /\ MoveOk(s) /\ fate' = [fate EXCEPT ![s] = IF st[s] = "FINAL" THEN "CLAIM" ELSE "RETURN"]
           /\ UNCHANGED <<now, up, dead, restarts, made, took, st>>
Die(s) == /\ up[s] /\ dead < MaxDead /\ up' = [up EXCEPT ![s] = FALSE] /\ dead' = dead + 1 /\ UNCHANGED <<now, restarts, made, took, st, fate>>
Back(s) == /\ ~up[s] /\ restarts < MaxRestart /\ up' = [up EXCEPT ![s] = TRUE] /\ restarts' = restarts + 1 /\ UNCHANGED <<now, dead, made, took, st, fate>>
Tick == /\ now < End
        \* posts are repeated every 2 s; only the crossing of the deadline can cut them - and, with the Margin, the crossing of that
        /\ (now # 1 /\ ~(now = 0 /\ Margin = 1 /\ LateWords)) => ~\E s \in Seats : TakeOk(s) \/ LateOk(s)
        /\ (now = 1 /\ Margin = 1) => ~\E s \in Seats : TakeOk(s)
        /\ ~\E s \in Seats : DecideOk(s)
        /\ now + 1 = End => ~\E s \in Seats : MoveOk(s)
        /\ now' = now + 1 /\ UNCHANGED <<up, dead, restarts, made, took, st, fate>>
Next == Tick \/ Make \/ \E s \in Seats : Take(s) \/ TakeLate(s) \/ Decide(s) \/ Move(s) \/ Die(s) \/ Back(s)
Spec == Init /\ [][Next]_vars

Num(f) == Cardinality({s \in Seats : fate[s] = f})
\* never both ways
OneWay == ~(Num("CLAIM") >= T /\ Num("RETURN") >= T)
\* without its threshold of attestors everybody is refunded
NoWordsRefunded == (now = End /\ ~made /\ dead - restarts <= Cardinality(Seats) - T) => Num("RETURN") >= T
\* with it the round is paid
MadeIsPaid == (now = End /\ made /\ dead - restarts <= Cardinality(Seats) - T) => Num("CLAIM") >= T
\* and in every case the money moves: five seats agree, no lock waits a day for its own expiry
MoneyMoves == (now = End /\ dead - restarts <= Cardinality(Seats) - T) => Num("CLAIM") >= T \/ Num("RETURN") >= T
CanPay  == Num("CLAIM") < T
CanVoid == Num("RETURN") < T
===========================================================================
