---- MODULE BatchTurnReach ----
\* The partners of BatchTurn's configurations that hold: N_<configuration> has the same constants and one invariant, "the state we care about is never
\* reached, with every fault of the configuration used". It must FAIL; a partner that holds says that the green beside it is empty.
EXTENDS BatchTurn
\* ours is led while a living seat leads the other round at the same cutoff; with dead seats, after a wait
NeverLed == ~(Led /\ Cardinality(down) = MaxDead /\ (\E s \in Seats \ down : Other(s)) /\ (MaxDead > 0 => wait > 0))
====
