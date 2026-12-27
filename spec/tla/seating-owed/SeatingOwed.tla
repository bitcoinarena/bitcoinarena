---------------------------- MODULE SeatingOwed ----------------------------
(* Kanban #5530. A seat keeps a seating certificate, then writes its seated into the round: two writes, and a crash may come between them.  *)
(* A start repairs what is missing. The rules differ in how a start knows where to look.                                                     *)
EXTENDS Naturals

CONSTANTS
  Certs,        \* 1..n: the rounds, in the order a walk reads them
  Rule,         \* "full": every certificate, the code before #5530. "owed": seat_owed, written by the store's triggers.
                \* "incode": seat_owed written by the new version's code only. "early": the row ends before the write-in.
                \* "mark": every certificate after the highest one the last whole walk saw
  Versions,     \* a certificate is kept and then replaced in place, up to this version
  Crashes,      \* how often the seat dies at any moment
  Fails,        \* how often a write-in throws or changes nothing
  OldLives,     \* how many starts may be of the version before #5530
  Prunes,       \* how many rounds are pruned
  Before        \* TRUE: the store is from before seat_owed

VARIABLES
  cert,         \* the version of the certificate held, 0: none
  nodes,        \* the version whose seated are the round's signer nodes, 0: the draw's first 7
  held,         \* is the round in the store
  gone,         \* pruned
  owed, made,   \* seat_owed: its rows; does the table exist
  mark,         \* start_marks, for the rule "mark"
  life,         \* "down", "old", "new": what runs
  at,           \* the walk of this life has read the certificates up to here
  busy,         \* keepCert is one turn of the loop: <<certificate, step>>, or <<0, "idle">>
  crashes, fails, oldLives, prunes,
  byOld,        \* kept or replaced last by the older version, after seat_owed was made
  byWalk        \* what a walk of the new version has repaired: "none", "own", "old" (one of byOld)

vars == <<cert, nodes, held, gone, owed, made, mark, life, at, busy, crashes, fails, oldLives, prunes, byOld, byWalk>>
Idle == <<0, "idle">>
Last == CHOOSE n \in Certs : \A m \in Certs : m <= n
Rows == Rule \in {"owed", "incode", "early"}
Missing(c) == cert[c] # 0 /\ held[c] /\ nodes[c] # cert[c]

Init ==
  /\ cert \in [Certs -> IF Before THEN {0, 1} ELSE {0}]
  /\ held \in [Certs -> BOOLEAN]
  /\ nodes = [c \in Certs |-> 0]
  /\ gone = [c \in Certs |-> FALSE]
  /\ owed = [c \in Certs |-> FALSE] /\ made = FALSE /\ mark = 0
  /\ life = "down" /\ at = 0 /\ busy = Idle
  /\ crashes = Crashes /\ fails = Fails /\ oldLives = OldLives /\ prunes = Prunes
  /\ byOld = [c \in Certs |-> FALSE] /\ byWalk = "none"

\* seatingAgent(): the table, its triggers and a row for every certificate held, in one transaction
Start ==
  /\ life = "down" /\ at' = 0
  /\ \/ /\ life' = "new"
        /\ made' = (made \/ Rows)
        /\ owed' = IF Rows /\ ~made THEN [c \in Certs |-> cert[c] # 0] ELSE owed
        /\ UNCHANGED oldLives
     \/ /\ oldLives > 0 /\ oldLives' = oldLives - 1 /\ life' = "old" /\ UNCHANGED <<made, owed>>
  /\ UNCHANGED <<cert, nodes, held, gone, mark, busy, crashes, fails, prunes, byOld, byWalk>>

\* keepCertOnce, replaceCert: the certificate's transaction. The trigger's row is part of it, whichever version runs
Keep(c) ==
  /\ life # "down" /\ busy = Idle /\ cert[c] < Versions /\ ~gone[c]
  /\ cert' = [cert EXCEPT ![c] = @ + 1]
  /\ owed' = [owed EXCEPT ![c] = @ \/ (made /\ (Rule \in {"owed", "early"} \/ (Rule = "incode" /\ life = "new")))]
  /\ busy' = <<c, IF Rule = "early" /\ life = "new" THEN "end" ELSE "write">>
  /\ byOld' = [byOld EXCEPT ![c] = life = "old" /\ made]
  /\ UNCHANGED <<nodes, held, gone, made, mark, life, at, crashes, fails, oldLives, prunes, byWalk>>

\* writeIn: onSeated. It changes nothing for a round not held; it may throw or find nothing it can write
WriteIn ==
  LET c == busy[1] IN
  /\ busy[2] = "write"
  /\ \/ nodes' = [nodes EXCEPT ![c] = IF held[c] THEN cert[c] ELSE @] /\ UNCHANGED fails
     \/ fails > 0 /\ fails' = fails - 1 /\ UNCHANGED nodes
  /\ busy' = IF Rule = "early" \/ life = "old" THEN Idle ELSE <<c, "end">>
  /\ UNCHANGED <<cert, held, gone, owed, made, mark, life, at, crashes, oldLives, prunes, byOld, byWalk>>

\* writeIn: writtenIn, owedNoMore. The rule "early" does it before the write-in and does not look
EndRow ==
  LET c == busy[1] IN
  /\ busy[2] = "end"
  /\ owed' = [owed EXCEPT ![c] = @ /\ Rule # "early" /\ nodes[c] # cert[c]]
  /\ busy' = IF Rule = "early" THEN <<c, "write">> ELSE Idle
  /\ UNCHANGED <<cert, nodes, held, gone, made, mark, life, at, crashes, fails, oldLives, prunes, byOld, byWalk>>

Looks(c) == \/ life = "old" \/ Rule = "full"
            \/ Rows /\ owed[c]
            \/ Rule = "mark" /\ c > mark

\* settleOwed, one page: read, written in and ended in one turn. Between two pages the loop is let go, and anything else may run
Walk ==
  LET c == at + 1 IN
  /\ life # "down" /\ busy = Idle /\ at < Last
  /\ at' = c
  /\ IF Looks(c) /\ Missing(c)
       THEN \/ nodes' = [nodes EXCEPT ![c] = cert[c]] /\ byWalk' = (IF life = "old" THEN byWalk ELSE IF byOld[c] THEN "old" ELSE "own") /\ UNCHANGED fails
            \/ fails > 0 /\ fails' = fails - 1 /\ UNCHANGED <<nodes, byWalk>>
       ELSE UNCHANGED <<nodes, fails, byWalk>>
  /\ owed' = IF life = "new" /\ Rows /\ (cert[c] = 0 \/ (held[c] /\ nodes'[c] = cert[c])) THEN [owed EXCEPT ![c] = FALSE] ELSE owed
  /\ mark' = IF Rule = "mark" /\ life = "new" /\ c = Last
               THEN CHOOSE n \in {0} \cup Certs : (n = 0 \/ cert[n] # 0) /\ \A m \in Certs : cert[m] # 0 => m <= n
               ELSE mark
  /\ UNCHANGED <<cert, held, gone, made, life, busy, crashes, oldLives, prunes, byOld>>

\* a round written after its certificate: round.open, then assignSignerNodes, which takes the certificate's seated or, cut short, not yet
Arrive(c) ==
  /\ life # "down" /\ busy = Idle /\ ~held[c] /\ ~gone[c]
  /\ held' = [held EXCEPT ![c] = TRUE]
  /\ nodes' \in {nodes, [nodes EXCEPT ![c] = cert[c]]}
  /\ UNCHANGED <<cert, gone, owed, made, mark, life, at, busy, crashes, fails, oldLives, prunes, byOld, byWalk>>

\* transcript-prune.js: the round and its certificate go, the row of seat_owed stays
Prune(c) ==
  /\ prunes > 0 /\ life # "down" /\ busy = Idle /\ held[c] /\ prunes' = prunes - 1
  /\ gone' = [gone EXCEPT ![c] = TRUE] /\ held' = [held EXCEPT ![c] = FALSE]
  /\ cert' = [cert EXCEPT ![c] = 0] /\ nodes' = [nodes EXCEPT ![c] = 0]
  /\ UNCHANGED <<owed, made, mark, life, at, busy, crashes, fails, oldLives, byOld, byWalk>>

Crash ==
  /\ life # "down" /\ crashes > 0 /\ crashes' = crashes - 1
  /\ life' = "down" /\ busy' = Idle
  /\ UNCHANGED <<cert, nodes, held, gone, owed, made, mark, at, fails, oldLives, prunes, byOld, byWalk>>

\* there is always a next start: a walk is made once a life, so what it could not repair waits for one
Restart ==
  /\ life # "down" /\ busy = Idle /\ at = Last /\ \E c \in Certs : Missing(c)
  /\ life' = "down"
  /\ UNCHANGED <<cert, nodes, held, gone, owed, made, mark, at, busy, crashes, fails, oldLives, prunes, byOld, byWalk>>

Next == Start \/ WriteIn \/ EndRow \/ Walk \/ Crash \/ Restart \/ \E c \in Certs : Keep(c) \/ Arrive(c) \/ Prune(c)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

TypeOK ==
  /\ cert \in [Certs -> 0..Versions] /\ nodes \in [Certs -> 0..Versions] /\ held \in [Certs -> BOOLEAN] /\ gone \in [Certs -> BOOLEAN]
  /\ owed \in [Certs -> BOOLEAN] /\ made \in BOOLEAN /\ mark \in {0} \cup Certs /\ life \in {"down", "old", "new"} /\ at \in 0..Last

\* every kept certificate of a round held is written in at last
P1_WrittenInAtLast == <>[](\A c \in Certs : ~Missing(c))
\* a certificate that is not written in has its row, at every moment: a start that reads the rows alone misses none
P2_OwedWhileMissing == made => \A c \in Certs : (cert[c] # 0 /\ (~held[c] \/ nodes[c] # cert[c])) => owed[c]

\* witnesses: each must fail
W_WalkNeverRepairs == byWalk # "own"
W_NeverAfterAnOldLife == byWalk # "old"
=============================================================================
