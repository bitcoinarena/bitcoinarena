---------------------------- MODULE BatchTurn ----------------------------
(***************************************************************************)
(* Who leads a batch, and when (#5843).  Seven seats serve two rounds at   *)
(* once: "ours" with two crossing orders waiting, and "other", a round     *)
(* that has something to batch all the time (another line or version of    *)
(* the window, a window just closed with an undecided batch).              *)
(*                                                                         *)
(* server.js:4563 orderBatchTick: at a cutoff a seat takes ONE batch       *)
(* number k, walks its rounds one after the other, awaits the whole lead   *)
(* of each (4590), and sets its timer again only when all are done (4594)  *)
(* - to the next cutoff.  Its next turn in a round is n batches later      *)
(* (order-batch.js:294).  One step = one interval of 0.5 s.                *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  N,          \* seats of a round
  Len,        \* how many cutoffs a lead with something in it spans (0.2 - 1.3 s measured on 12-20/22: 1 to 3; up to the limit of 2 s: 4; 3.0 - 3.8 s on 12-18: 7 or 8)
  Limit,      \* a lead begun this many cutoffs late signs nothing (order-batch.js:304, 4)
  Life,       \* a quick order lives 60 s: 120 cutoffs
  MaxDead,    \* seats that are dead from the start
  SameSeven,  \* TRUE: the other round has the same seven seats; FALSE: any draw, some seats of ours are in it and some are not
  OwnTimers   \* the change: every round has its own timer and its own number

Seats == 0..(N - 1)
VARIABLES t, seat2, first, busy, wait, down
vars == <<t, seat2, first, busy, wait, down>>
\* a seat's place in "ours" is its number, its place in "other" is seat2[s], or N: it is not in it. A round contract holds its seats SORTED
\* BY KEY (arena-protocol/src/contracts.js:218), and the leader is taken from that list (order-batch.js:294): two seats that sit in both rounds
\* stand in the same order in both, and the same seven seats have the same seven places
Places == IF SameSeven THEN {[s \in Seats |-> s]}
          ELSE {f \in [Seats -> 0..N] : \A a, b \in Seats : (a < b /\ f[a] < N /\ f[b] < N) => f[a] < f[b]}

Init == /\ t = 0 /\ seat2 \in Places /\ first \in {"ours", "other"}     \* the walk goes by round id: chance
        /\ busy = [s \in Seats |-> 0] /\ wait = 0
        /\ down \in {D \in SUBSET Seats : Cardinality(D) <= MaxDead}

Ours(s)  == t = s
Other(s) == t = seat2[s]
Free(s)  == s \notin down /\ (OwnTimers \/ busy[s] = 0)
\* ours is led in time: when it is not walked first, the other round's lead comes before it with the same k
Led == \E s \in Seats : Free(s) /\ Ours(s) /\ (OwnTimers \/ first = "ours" \/ ~Other(s) \/ Len < Limit)
\* the batch after a dead seat's own is skipped (order-batch.js:2098, ruling 15957)
AfterDead == ((t + N - 1) % N) \in down
Next ==
  /\ t' = (t + 1) % N
  /\ busy' = [s \in Seats |-> IF busy[s] > 0 THEN busy[s] - 1 ELSE IF s \notin down /\ (Other(s) \/ Ours(s)) THEN Len - 1 ELSE 0]
  /\ wait' = IF Led /\ ~AfterDead THEN 0 ELSE IF wait > Life THEN wait ELSE wait + 1
  /\ UNCHANGED <<seat2, first, down>>
Spec == Init /\ [][Next]_vars

\* two crossing orders of 60 s meet a batch before they expire
InTime  == wait < Life
\* the check written for v35: within 15 s
In15s   == wait < 30
In3s    == wait < 6
===========================================================================
