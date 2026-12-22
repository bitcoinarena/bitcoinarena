---- MODULE OrderBatchCountedReach ----
\* The partners of OrderBatch's configurations that hold: N_<configuration> has the same constants and one invariant, "the state we care about is never
\* reached, with every fault of the configuration used". It must FAIL; a partner that holds says that the green beside it is empty.
EXTENDS OrderBatchCounted
\* two seats have the locks of an order at different times
Slow == \E o \in Orders, s, p \in Seats : up[p] /\ lock[s][o] # None /\ lock[p][o] # lock[s][o]
Used == /\ dead = MaxDead /\ restarts = MaxRestart /\ (LateLocks > 0 => Slow) /\ (LateProps > 0 => \E k \in Ks : rec[k].x # {})
        /\ (WithCancel => \E s \in Seats : can[s] # None)
\* the day is over and the book is settled (or, VOID, both stakes went back)
NeverSettled == ~(now = End /\ Used /\ IF Outcome = "VOID" THEN Returned("A") /\ Returned("B") ELSE Claimed)
\* the other way out: nothing filled, both stakes back
NeverSentBack == ~(now = End /\ Used /\ ~Claimed /\ Returned("A") /\ Returned("B"))
\* a set with an order, signed by a living seat, came to its lapse
NeverLapsed == ~(now <= Fin /\ Used /\ \E k \in Ks : Made(k) /\ rec[k].o # {} /\ Lapsed(k) /\ Asked(k))
====
