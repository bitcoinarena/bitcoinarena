---- MODULE SlashLocked ----
\* What a player locked in a round, as the seats that hold his claim on a slashed hoster read it (kanban #6149, rulings 19517, 19753 and 19760). README.md: actions and code.
\* The round has seven seats, two of them dishonest and not modelled as seats: they sign anything, or nothing. A lock that refunds to the player's key
\* is real or it is not, made by the player or by a stranger; each honest seat has verified it or has not. One claim, one amount: X is NOTHING (0) or ALL (what the lock holds).
EXTENDS Naturals, FiniteSets

CONSTANTS
  Honest,      \* the round's five honest seats
  InRound,     \* a holder of the claim that is one of them
  Outside,     \* the holders outside the round
  Rule,        \* "own": each holder reads its own entries (e88a699f4c). "stated": the statement the round's seats signed
  Requires,    \* what a holder asked to sign requires of its own. "newest": all it holds. "settled": what it held a settle window ago
  Late,        \* a seat may still verify the lock by itself after it signed (a late entry, a federation that did not answer)
  Shown,       \* a seat shown another seat's word and lock asks the federation itself
  Goes,        \* the lock may leave the federation (settled, refunded) before every seat has asked
  Counted,     \* the locks a seat signs. "any": every lock it verified. "signed": only one whose entry the player himself signed
  Counts       \* "same": a statement is five signatures over one X. "words": five words, the most that three of them name (not the ruling)

Holders == {InRound} \cup Outside
WAITS == 0
NOTHING == 1
ALL == 2
Max(a, b) == IF a > b THEN a ELSE b

VARIABLES
  verified,    \* the honest seats that verified the lock with the federation
  live,        \* the federation still holds it
  real,        \* there is such a lock
  by,          \* who made it: "player", who alone can sign its entry, or "stranger"
  signed,      \* X -> the honest seats that signed it
  x,           \* holder -> what it reads
  mark, settled,  \* holder -> what it read at the last tick, and a full window ago
  old, new,    \* statements passed on, <<to, X>>
  req, rounds, refused

vars == <<verified, live, real, by, signed, x, mark, settled, old, new, req, rounds, refused>>
NoReq == [asker |-> "none", x |-> WAITS, waiting |-> {}]

Init ==
  /\ real \in BOOLEAN /\ live = real /\ by \in (IF real THEN {"player", "stranger"} ELSE {"player"})
  /\ verified \in {v \in SUBSET Honest : real \/ v = {}}
  /\ signed = [v \in {NOTHING, ALL} |-> {}]
  /\ x = [h \in Holders |-> WAITS] /\ mark = x /\ settled = x
  /\ old = {} /\ new = {} /\ req = NoReq /\ rounds = 1 /\ refused = FALSE

Own(s) == IF s \in verified /\ (Counted = "any" \/ by = "player") THEN ALL ELSE NOTHING

\* after the entry close: what this seat verified and counts, and nothing else
Sign(s) ==
  /\ s \notin signed[Own(s)]
  /\ signed' = [signed EXCEPT ![Own(s)] = @ \cup {s}]
  /\ UNCHANGED <<verified, live, real, by, x, mark, settled, old, new, req, rounds, refused>>

CanVerify(s) == live /\ s \notin verified /\ (Late \/ (Shown /\ signed[ALL] # {}))
Verify(s) ==
  /\ CanVerify(s) /\ verified' = verified \cup {s}
  /\ UNCHANGED <<live, real, by, signed, x, mark, settled, old, new, req, rounds, refused>>

Leave ==
  /\ Goes /\ live /\ live' = FALSE
  /\ UNCHANGED <<verified, real, by, signed, x, mark, settled, old, new, req, rounds, refused>>

\* a statement somebody can put together with `liars` dishonest seats signing what he wants
Stands(v, liars) ==
  IF Counts = "same" THEN Cardinality(signed[v]) + liars >= 5
  ELSE /\ Cardinality(signed[NOTHING] \cup signed[ALL]) + liars >= 5
       /\ Cardinality(signed[v]) + liars >= 3

Reads(h, v) ==
  /\ x' = [x EXCEPT ![h] = Max(x[h], v)]
  /\ new' = IF v > x[h] THEN new \cup {<<p, v>> : p \in Holders \ {h}} ELSE new

\* a claim brings a statement, or the holder gathers it: whoever sends it, and to whom
Take(h, v) ==
  /\ Rule = "stated" /\ Stands(v, 2) /\ v > x[h]
  /\ Reads(h, v)
  /\ UNCHANGED <<verified, live, real, by, signed, mark, settled, old, req, rounds, refused>>

Deliver(m) ==
  /\ m \in old \cup new
  /\ x' = [x EXCEPT ![m[1]] = Max(@, m[2])]
  /\ old' = old \ {m}
  /\ new' = (new \ {m}) \cup (IF m[2] > x[m[1]] THEN {<<p, m[2]>> : p \in Holders \ {m[1]}} ELSE {})
  /\ UNCHANGED <<verified, live, real, by, signed, mark, settled, req, rounds, refused>>

\* server.js servedFileLockedMsat at e88a699f4c: a holder outside the round holds no entry of it and reads "nothing"
ReadOwn(h) ==
  /\ Rule = "own"
  /\ LET v == IF h = InRound THEN Own(h) ELSE NOTHING IN v # x[h] /\ x' = [x EXCEPT ![h] = v]
  /\ UNCHANGED <<verified, live, real, by, signed, mark, settled, old, new, req, rounds, refused>>

\* a settle window passes, with the promises SlashClaims.tla names
Tick ==
  /\ old = {} /\ req = NoReq /\ (settled # mark \/ mark # x \/ new # {})
  /\ settled' = mark /\ mark' = x /\ old' = new /\ new' = {}
  /\ UNCHANGED <<verified, live, real, by, signed, x, req, rounds, refused>>

Ask(h) ==
  /\ rounds > 0 /\ rounds' = rounds - 1 /\ req = NoReq
  /\ req' = [asker |-> h, x |-> x[h], waiting |-> Holders \ {h}]
  /\ UNCHANGED <<verified, live, real, by, signed, x, mark, settled, old, new, refused>>

Check(h) ==
  /\ req # NoReq /\ h \in req.waiting
  /\ LET mine == IF Rule = "own" \/ Requires = "newest" THEN x[h] ELSE settled[h]
         built == IF Rule = "own" THEN mine ELSE Max(req.x, mine)
     IN refused' = (refused \/ built # req.x)
  /\ IF Rule = "stated" THEN Reads(h, req.x) ELSE UNCHANGED <<x, new>>
  /\ req' = IF req.waiting = {h} THEN NoReq ELSE [req EXCEPT !.waiting = @ \ {h}]
  /\ UNCHANGED <<verified, live, real, by, signed, mark, settled, old, rounds>>

Next ==
  \/ \E s \in Honest : Sign(s) \/ Verify(s)
  \/ Leave
  \/ \E h \in Holders : ReadOwn(h) \/ Ask(h) \/ Check(h) \/ \E v \in {NOTHING, ALL} : Take(h, v)
  \/ \E m \in old \cup new : Deliver(m)
  \/ Tick

Spec == Init /\ [][Next]_vars

AllRead == Rule = "stated" \/ \A h \in Holders : x[h] = IF h = InRound THEN Own(h) ELSE NOTHING
\* with nothing in flight, every holder reads the same X
OneAmount == (old \cup new = {} /\ AllRead) => \A a, b \in Holders : x[a] = x[b]
\* THE ASSUMPTION: only a player whose own lock an honest seat verified loses money to X, whatever two dishonest seats sign and strangers lock
OnlyALock == Rule = "stated" => \A h \in Holders : x[h] = ALL => (real /\ by = "player" /\ verified # {})
\* nobody makes an honest holder refuse an honest asker by the statement he shows it, or holds back
NeverRefused == ~refused
\* every honest seat has said its word and none can still verify: then the five honest seats alone make a statement
AtRest == \A s \in Honest : s \in signed[Own(s)] /\ ~CanVerify(s)
NoneWaitsForGood == AtRest => (Stands(NOTHING, 0) \/ Stands(ALL, 0))
\* EMPTY CHECKS: must fail
NoTwoStatements == ~(Stands(NOTHING, 2) /\ Stands(ALL, 2) /\ \E h \in Holders : x[h] = ALL)
NoRest == ~(AtRest /\ real /\ by = "player" /\ verified = Honest /\ signed[NOTHING] # {})
NoSignedMeanwhile == ~(rounds = 0 /\ req = NoReq /\ \E h \in Holders : x[h] > settled[h])
====
