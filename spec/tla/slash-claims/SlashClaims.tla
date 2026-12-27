---- MODULE SlashClaims ----
\* The seats' books of claims against a slashed hoster, one pocket ticket, and one signing round (kanban #6149, #6156). README.md: actions and code.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Seats,       \* the honest seats
  Versions,    \* 2..n: a version is (stamped time, payTo); lower is better; v \div 2 is its time, so two versions share a time
  Sends,       \* how many claims the claimant and the dishonest seats send
  Rounds,      \* how many signing rounds
  Rule,        \* "base": today. "literal": pass on every change, a holder signs only if it holds nothing the asker's list lacks.
               \* "settled": the same, but a holder requires only what it has held for the settle window
  Lists,       \* whose stamps a seat takes. "one": the census at the marker, the same at every seat. "differ": each by what it read last
  Round        \* the ticket's round. "all": every seat holds it. "lacking": one does not. "fetched": one does not and asks a signer

NONE == 100    \* no claim held: worse than every version

\* an odd version carries the stamp of a seat that left the census: by "differ" one seat still takes it, the others no longer
Odd == CHOOSE s \in Seats : TRUE
CanTake(s, v) ==
  /\ (Lists = "differ" /\ v % 2 = 1) => s = Odd
  /\ (Round = "lacking") => s # Odd

VARIABLES
  book,        \* seat -> the version it keeps
  settled,     \* seat -> the version it kept a full window ago
  mark,        \* seat -> the version it kept at the last tick
  old, new,    \* messages in flight <<to, version>>, sent before / since the last tick
  sends, rounds,
  req,         \* the open signing round: [asker, list, waiting] or NoReq
  refused,     \* an honest holder refused an honest asker's list
  meanwhile,   \* a claim arrived while a round was open
  signedMeanwhile

vars == <<book, settled, mark, old, new, sends, rounds, req, refused, meanwhile, signedMeanwhile>>
NoReq == [asker |-> "none", list |-> NONE, waiting |-> {}]

Better(a, b) == IF Rule = "base" THEN a # NONE /\ (b = NONE \/ (a \div 2) < (b \div 2)) ELSE a < b

Init ==
  /\ book = [s \in Seats |-> NONE] /\ settled = [s \in Seats |-> NONE] /\ mark = [s \in Seats |-> NONE]
  /\ old = {} /\ new = {} /\ sends = Sends /\ rounds = Rounds /\ req = NoReq
  /\ refused = FALSE /\ meanwhile = FALSE /\ signedMeanwhile = FALSE

\* takeSlashClaim at seat s. today: passed on only when the seat had none and the sender did not write `relayed`
Take(s, v, relayed) ==
  LET keep == CanTake(s, v) /\ Better(v, book[s])
      pass == IF Rule = "base" THEN CanTake(s, v) /\ book[s] = NONE /\ ~relayed ELSE keep
  IN /\ book' = IF keep THEN [book EXCEPT ![s] = v] ELSE book
     /\ new' = IF pass THEN new \cup {<<p, v>> : p \in Seats \ {s}} ELSE new

\* the claimant, or a dishonest seat with a stamp of its own, posts any version to any one seat
Send(s, v, relayed) ==
  /\ sends > 0 /\ sends' = sends - 1
  /\ Take(s, v, relayed)
  /\ meanwhile' = (meanwhile \/ req # NoReq)
  /\ UNCHANGED <<settled, mark, old, rounds, req, refused, signedMeanwhile>>

Deliver(m) ==
  /\ m \in old \cup new
  /\ LET s == m[1]
         v == m[2]
         keep == CanTake(s, v) /\ Better(v, book[s])
         more == IF keep /\ Rule # "base" THEN {<<p, v>> : p \in Seats \ {s}} ELSE {}
     IN /\ book' = IF keep THEN [book EXCEPT ![s] = v] ELSE book
        /\ old' = old \ {m}
        /\ new' = (new \ {m}) \cup more
  /\ UNCHANGED <<settled, mark, sends, rounds, req, refused, meanwhile, signedMeanwhile>>

\* a settle window passes: what was held at the last tick is settled. Its two promises: a pass-on arrives within the window
\* (old = {}), and a signing round is shorter than the window (no round open)
Tick ==
  /\ old = {} /\ req = NoReq /\ (settled # mark \/ mark # book \/ new # {})
  /\ settled' = mark /\ mark' = book /\ old' = new /\ new' = {}
  /\ UNCHANGED <<book, sends, rounds, req, refused, meanwhile, signedMeanwhile>>

\* served-file-payout-run.js pass(): a seat builds its list from its book and asks the others
Ask(s) ==
  /\ rounds > 0 /\ rounds' = rounds - 1 /\ req = NoReq /\ book[s] # NONE
  /\ req' = [asker |-> s, list |-> book[s], waiting |-> Seats \ {s}]
  /\ meanwhile' = FALSE
  /\ UNCHANGED <<book, settled, mark, old, new, sends, refused, signedMeanwhile>>

\* check(): what holder h builds. "settled": the asker's version unless the settled one is better; "literal": the better of the
\* asker's and its own; "base": its own book alone
Built(h) ==
  CASE Rule = "base" -> book[h]
    [] Rule = "literal" -> IF CanTake(h, req.list) /\ req.list < book[h] THEN req.list ELSE book[h]
    [] Rule = "settled" -> IF CanTake(h, req.list) /\ req.list <= settled[h] THEN req.list ELSE settled[h]

Check(h) ==
  /\ req # NoReq /\ h \in req.waiting
  /\ LET signs == Built(h) = req.list
         took == Rule # "base" /\ CanTake(h, req.list) /\ req.list < book[h]     \* the holder takes the asker's claim, and passes it on
     IN /\ refused' = (refused \/ ~signs)
        /\ signedMeanwhile' = (signedMeanwhile \/ (signs /\ meanwhile))
        /\ book' = IF took THEN [book EXCEPT ![h] = req.list] ELSE book
        /\ new' = IF took THEN new \cup {<<p, req.list>> : p \in Seats \ {h}}
                  ELSE IF ~signs /\ Rule # "base" THEN new \cup {<<p, book[h]>> : p \in Seats \ {h}} ELSE new
  /\ req' = IF req.waiting = {h} THEN NoReq ELSE [req EXCEPT !.waiting = @ \ {h}]
  /\ UNCHANGED <<settled, mark, old, sends, rounds, meanwhile>>

Next ==
  \/ \E s \in Seats, v \in 2..Versions, r \in BOOLEAN : Send(s, v, r)
  \/ \E m \in old \cup new : Deliver(m)
  \/ Tick
  \/ \E s \in Seats : Ask(s)
  \/ \E h \in Seats : Check(h)

Spec == Init /\ [][Next]_vars

\* finish line 1: nothing in flight, so every seat has exchanged what it holds
Converged == (old \cup new = {}) => \A a, b \in Seats : book[a] = book[b]
\* the assumption: no sender can make an honest holder refuse an honest asker
NeverRefused == ~refused
\* EMPTY CHECK: must fail, or no list was ever signed with a claim arriving in the middle of the round
ReachedSignedMeanwhile == ~signedMeanwhile
====
