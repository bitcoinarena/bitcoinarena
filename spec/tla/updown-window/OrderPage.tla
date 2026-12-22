---------------------------- MODULE OrderPage ----------------------------
(***************************************************************************)
(* One tap on Buy, from the lock to what the player is told, and what he   *)
(* does next: his order goes from HIS TAB to the seven seats; no seat      *)
(* hands an order's locks to another (server.js:9901 plainPickRound).      *)
(* "mk" packages/arena-client/src/market.js submitPick, "ix"               *)
(* src/arena-ui/index.html (both of the page line at eaedd79329), "pl"     *)
(* packages/arena-client/src/page-lock.js.  The page before v35:           *)
(* PlacedAt = 1, CancelOnNo = FALSE; from v35: 3 and TRUE.                 *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  N, T,          \* seven seats, five make a batch, a return, a settlement
  Reach,         \* seats the tab's line reaches at all
  SlowFed,       \* TRUE: the federation may take the lock after the page's 60 s                 (mk:195, 280)
  TabCloses,     \* "no"; "asked": the player stays while the tab asks before it closes (ix:9655); "any": closed, reloaded or killed at any time
  MaxDead,
  CancelOnNo,    \* a page that says "not placed" takes the order back and takes no new one until then      (ix:8442 takeBack, 8592)
  BackKept,      \* the change: a reloaded page goes on taking it back                            (live: `back` and ARENA_ORDER_MADE are the tab's memory)
  PlacedAt,      \* seats that must hold the locks before the page says "placed": f + 1 = 3 from v35, 1 before      (mk:150, 6560 of ix)
  SeatsHandOn    \* the change: a seat that verified an order's locks hands entry and locks on

VARIABLES
  tab,           \* "open", "closed", "fresh" (loaded again: it remembers nothing of the join), "back" (after the window)
  fed,           \* "deciding", "holds": the federation and the stake lock of the first order
  said,          \* what the page says of it: "placing", "placed", "not placed"
  flying,        \* posts of its locks still at the seats when the page gave up
  h1, h2,        \* living seats that hold the locks of the first order, and of a second one
  bought,        \* the first order bought shares: a batch took it before its cancel
  told,          \* the page has said so                                                        (ix:8424 wentIn)
  alive, dead, cancelled, over
vars == <<tab, fed, said, flying, h1, h2, bought, told, alive, dead, cancelled, over>>

Init == /\ tab = "open" /\ fed = "deciding" /\ said = "placing" /\ flying = TRUE /\ bought = FALSE /\ told = FALSE
        /\ h1 = 0 /\ h2 = 0 /\ alive = N /\ dead = 0 /\ cancelled = FALSE /\ over = FALSE

Trades(h) == h >= T
Heard     == IF alive < Reach THEN alive ELSE Reach
Majority  == N \div 2 + 1                                        \* seats that must take a cancel (ix:8522)
\* ix:8462 - 8478: the cancel is with the seats and their books show it, or they show that he bought; that the books are read long enough is given
Settled   == (cancelled /\ ~bought) \/ told
\* ix:9655, 8605: an order going in, until five seats hold it (two minutes at most), or one that is being taken back
Asks      == PlacedAt > 1 /\ (said = "placing" \/ (said = "placed" /\ h1 < T /\ h1 < Heard) \/ (said = "not placed" /\ ~Settled))

Accept == /\ fed = "deciding" /\ (said = "placing" \/ SlowFed)
          /\ fed' = "holds" /\ UNCHANGED <<tab, said, flying, h1, h2, bought, told, alive, dead, cancelled, over>>
\* mk:203 handTo: each seat asks the federation itself and answers 201; the page posts again every 1.5 s while it waits, later in the background
SeatTakes == /\ ~over /\ fed = "holds" /\ h1 < alive
             /\ \/ (tab = "open" /\ said # "not placed" /\ h1 < Heard)
                \/ (flying /\ said = "not placed" /\ h1 < Heard)
                \/ (SeatsHandOn /\ h1 > 0)
             /\ h1' = h1 + 1 /\ UNCHANGED <<tab, fed, said, flying, h2, bought, told, alive, dead, cancelled, over>>
SayPlaced == /\ tab = "open" /\ said = "placing" /\ h1 >= PlacedAt
             /\ said' = "placed" /\ UNCHANGED <<tab, fed, flying, h1, h2, bought, told, alive, dead, cancelled, over>>
\* no word of the federation in 60 s, or too few seats after 180 s (ix:8586)
SayNot == /\ tab = "open" /\ said = "placing" /\ h1 < PlacedAt /\ (SlowFed \/ (Heard < PlacedAt /\ h1 = Heard))
          /\ said' = "not placed"
          /\ UNCHANGED <<tab, fed, flying, h1, h2, bought, told, alive, dead, cancelled, over>>
Landed == /\ flying /\ said = "not placed" /\ flying' = FALSE
          /\ UNCHANGED <<tab, fed, said, h1, h2, bought, told, alive, dead, cancelled, over>>
\* a crossing order rests: five seats hold ours, none of them its cancel
Buys == /\ ~over /\ Trades(h1) /\ ~cancelled /\ ~bought /\ bought' = TRUE
        /\ UNCHANGED <<tab, fed, said, flying, h1, h2, told, alive, dead, cancelled, over>>
Working == tab = "open" \/ (tab = "fresh" /\ BackKept)
TakeBack == /\ CancelOnNo /\ ~over /\ Working /\ said = "not placed"
            /\ \/ (~cancelled /\ Heard >= Majority /\ cancelled' = TRUE /\ UNCHANGED told)
               \/ (bought /\ ~told /\ told' = TRUE /\ UNCHANGED cancelled)
            /\ UNCHANGED <<tab, fed, said, flying, h1, h2, bought, alive, dead, over>>
\* he wants his bet: he orders again, once, under the next order number
Again == /\ ~over /\ said = "not placed" /\ h2 = 0 /\ tab \in {"open", "fresh"}
         /\ (CancelOnNo /\ Working) => Settled
         /\ h2' = alive /\ UNCHANGED <<tab, fed, said, flying, h1, bought, told, alive, dead, cancelled, over>>
Close == /\ tab = "open" /\ ~over /\ (TabCloses = "any" \/ (TabCloses = "asked" /\ ~Asks)) /\ tab' \in {"closed", "fresh"}
         /\ UNCHANGED <<fed, said, flying, h1, h2, bought, told, alive, dead, cancelled, over>>
Die == /\ dead < MaxDead /\ dead' = dead + 1 /\ alive' = alive - 1
       /\ h1' \in (IF h1 = 0 THEN {0} ELSE IF h1 = alive THEN {h1 - 1} ELSE {h1 - 1, h1}) /\ h2' = (IF h2 = 0 THEN 0 ELSE h2 - 1)
       /\ UNCHANGED <<tab, fed, said, flying, bought, told, cancelled, over>>
\* the window ends; an open tab has had its time to hand the locks to every seat it reaches (mk:260), and so have seats that hand on.  Opened
\* later, the page has the tab's own record, but no order takes locks any more
End == /\ ~over /\ (said # "placing" \/ tab # "open")
       /\ (tab = "open" /\ said = "placed") => h1 >= Heard
       /\ (SeatsHandOn /\ h1 > 0) => h1 = alive
       /\ over' = TRUE /\ tab' = "back" /\ UNCHANGED <<fed, said, flying, h1, h2, bought, told, alive, dead, cancelled>>
Next == Accept \/ SeatTakes \/ SayPlaced \/ SayNot \/ Landed \/ Buys \/ TakeBack \/ Again \/ Close \/ Die \/ End
Spec == Init /\ [][Next]_vars

\* one tap, one bet: an order the page called "not placed", and never took that word back, has not bought beside the one he placed for it
NoTwoBets == ~(said = "not placed" /\ bought /\ ~told /\ Trades(h2))
\* an order called placed is one the seats can match
PlacedCanTrade == (over /\ said = "placed") => Trades(h1)
\* his stake is not locked until the lock's own expiry: five seats hold the lock and settle or return it (forfeit.js:554), or none names it and all
\* take it as a refused one (pl:5020, server.js:18384); named by one to four seats it waits (pl:4976)
StakeNotStuck == (over /\ fed = "holds") => h1 = 0 \/ h1 >= T
CanTrade == ~(over /\ Trades(h1))
\* he is told that an order called "not placed" did go in
CanBeTold == ~told
===========================================================================
