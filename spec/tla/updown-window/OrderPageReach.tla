---- MODULE OrderPageReach ----
\* The partners of OrderPage's configurations that hold: N_<configuration> has the same constants and one invariant, "the state we care about is never
\* reached, with every fault of the configuration used". It must FAIL; a partner that holds says that the green beside it is empty.
EXTENDS OrderPage
\* the window is over and the order called placed is one the seats can match
NeverTraded == ~(over /\ dead = MaxDead /\ said = "placed" /\ fed = "holds" /\ Trades(h1))
\* an order called "not placed" did reach a seat, and he has placed another one
NeverAgain == ~(dead = MaxDead /\ said = "not placed" /\ h1 > 0 /\ Trades(h2) /\ (TabCloses = "any" => tab = "fresh"))
====
