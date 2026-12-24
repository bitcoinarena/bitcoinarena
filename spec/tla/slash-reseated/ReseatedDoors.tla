---- MODULE ReseatedDoors ----
\* A pocket ticket and a lock its player did not sign for, in a round whose table is seated again meanwhile (kanban #6149). README.md: actions and code.
\* Five of a seating's seven seats are needed for each. Two dishonest seats give both, so three honest ones of one seating are enough.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Seatings,  \* {"older"}, or {"older", "later"}: the table is seated again
  Cure       \* "none": built. "named": a ticket names its seating and a seat signs only its own row's. "signed": no lock without the player's signature

VARIABLES
  row,       \* honest seat -> the seating its own copy of the round names, or "none"
  ticket,    \* honest seat -> the seating named on the ticket it signed ("any" where none is named), or "none"
  knows,     \* the honest seats that know the ticket
  locked     \* the honest seats that took the unsigned lock

vars == <<row, ticket, knows, locked>>
Honest == {"left", "came", "a", "b", "c", "e"}
Seats(s) == {"a", "b", "c", "e"} \cup (IF s = "older" THEN {"left"} ELSE {"came"})
Sits(q) == row[q] # "none" /\ q \in Seats(row[q])

Init ==
  /\ row = [q \in Honest |-> IF q = "came" THEN "none" ELSE "older"]
  /\ ticket = [q \in Honest |-> "none"] /\ knows = {} /\ locked = {}

\* the ticket door signs for a round the seat sits on, and not beside a lock the player did not sign for
Sign(q) ==
  /\ Sits(q) /\ q \notin locked /\ ticket[q] = "none"
  /\ \E s \in (IF Cure = "named" THEN {row[q]} ELSE {"any"}) : ticket' = [ticket EXCEPT ![q] = s]
  /\ knows' = knows \cup {q}
  /\ UNCHANGED <<row, locked>>
\* the gossip of a signed ticket, whenever it comes
Hear(q) == /\ \E p \in Honest : ticket[p] # "none"
           /\ knows' = knows \cup {q} /\ UNCHANGED <<row, ticket, locked>>
\* the entry door takes an unsigned entry, and its lock, where the seat knows no ticket
Take(q) ==
  /\ Cure # "signed" /\ Sits(q) /\ q \notin knows
  /\ locked' = locked \cup {q} /\ UNCHANGED <<row, ticket, knows>>
\* the later certificate comes: the round is written in again while the seat has no entry of it
Reseat(q) ==
  /\ "later" \in Seatings /\ row[q] # "later" /\ q \notin locked
  /\ row' = [row EXCEPT ![q] = "later"] /\ UNCHANGED <<ticket, knows, locked>>
Next == \E q \in Honest : Sign(q) \/ Hear(q) \/ Take(q) \/ Reseat(q)
Spec == Init /\ [][Next]_vars

TicketStands == \E s \in Seatings : Cardinality({q \in Seats(s) : ticket[q] \in {"any", s}}) >= 3
LockStands == \E s \in Seatings : Cardinality(locked \cap Seats(s)) >= 3
\* else he plays with a stake no statement names and claims his whole ticket
NeverBoth == ~(TicketStands /\ LockStands)
\* EMPTY CHECKS: must fail
NoTicket == ~TicketStands
NoLock == ~LockStands
NoReseatedTicket == ~(TicketStands /\ \E q \in Honest : row[q] = "later" /\ ticket[q] # "none")
====
