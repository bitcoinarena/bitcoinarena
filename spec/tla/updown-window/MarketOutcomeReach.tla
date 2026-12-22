---- MODULE MarketOutcomeReach ----
\* The partners of MarketOutcome's configurations that hold: N_<configuration> has the same constants and one invariant, "the state we care about is never
\* reached, with every fault of the configuration used". It must FAIL; a partner that holds says that the green beside it is empty.
EXTENDS MarketOutcome
\* the money moved; where the last word is late, a seat took it in the last step before the deadline
NeverMoved == ~(/\ now = End /\ dead = MaxDead /\ restarts = MaxRestart /\ (LateWords => \E s \in Seats : took[s] = 1)
                /\ Num(IF Holes > 2 THEN "RETURN" ELSE "CLAIM") >= T)
====
