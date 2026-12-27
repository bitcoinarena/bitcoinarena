----------------------------- MODULE SlashClose -----------------------------
\* Two bonds of one round are slashed: who may be paid when, and what a signer signs (kanban #6134). README.md says
\* what each action stands for, what is left out, and which rule each constant switches.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Honest,          \* the honest signers; one more signer is dishonest: it signs anything, says so to nobody, and may use its signature later
  Need,            \* signatures a spend needs
  Start2,          \* the clock step bond 2 starts at; bond 1 starts at 0
  NoJudge1, NoJudge2,    \* honest signers for whom that bond's offence does not stand, or that are down for it
  NoTable,         \* bonds whose losses cannot be read before D (any other wait): no table, only the hold-all
  OwnerLeaves,     \* TRUE: an owner may leave its bond in the hold for ever. FALSE: it takes it back as soon as it can
  \* the round's entries: "a" the winner, "b" the next one, "c" an entry that raises a's loss unless "u" is there, "u" a player with a loss of its own, "m" made up
  Real,
  Listed,          \* enough seats list them for every signer
  Tip, TipFrom,    \* one honest listing short: they count for a signer that is shown the dishonest seat's answer, from that step
  Few,             \* fewer list them: unsure for every signer
  LateSeat,        \* only one honest seat lists them, and its answer comes at the cap (step 1): nobody has heard of them before
  AllIn,           \* TRUE: every signer holds the signed answers of all seven seats before the cap
  Fake,            \* made-up ones the dishonest seat may show to any signer
  Final, FinalFrom,      \* entries whose five FINALs only the dishonest seat holds, and the step from which it can show them
  Held, HeldFrom,        \* entries whose proof an honest seat or the player hands to every signer, and at which step
  Third,           \* entries whose signed answers can be shown: four that list an entry prove it, with its run or without one
  NoRun,           \* entries four seats list without a run, though a run with five signatures may be shown there (as its "proof")
  Three,           \* entries at which a run with three signatures is shown; the dishonest seat may hold back the others (Final)
  Hung,            \* entries that were never played, at which the dishonest seat may show the run of the player's other entry
  Wakes,           \* before this step no honest signer can sign for bond 1
  Cut,             \* signers that do not get, in the 6 blocks after the close, what the others held at the close
  CannotRead,      \* signers whose federation client never says that the round's locks are gone (Flag)
  Flag,            \* the round's loss depends on whether its locks are gone
  NewSeats,        \* signers that hold no row of what was spent before they came
  Prompt,          \* TRUE: what honest signers can do is done before the clock moves on. FALSE: every order
  Last,
  \* the rules
  Payer,           \* "chain": the design. "seen": wait for a paying spend I know to be complete; "unspent": for every other hold and escrow;
                   \* "holds": the design, but a table never waits for an escrow; "earlier": the design, but a closing waits for earlier bonds only;
                   \* "escrows": the design, but a closing does not wait for the escrows of earlier bonds
  HoldBlocks,      \* "return6": a hold blocks until it is spent or 6 blocks past its return height; "spent": until it is spent
  AtCap,           \* "smaller": each player gets the smaller of two readings, the counted entries and those plus the proven ones the table names.
                   \* "lacking": the same, but a signer does not mind a proof that is missing; "heard": the second reading takes unproven ones too;
                   \* "counted": a proven entry counts at once; "listed": it is not looked at
  RunDecides,      \* TRUE: a run with five signatures decides against four answers without a run
  AtThree,         \* TRUE: a table also takes the reading with a run that has three signatures
  Tied,            \* TRUE: a run counts only at the entry its transcript names
  Reads,           \* a hold-all's closing reads "proven" entries only, or the "tables" of the round too
  Early,           \* a table before the cap: "all" only with all seven answers, no difference between them and no unsure entry;
                   \* "counted": a difference does not matter if no entry is unsure; "some": with no unsure entry, also on fewer answers
  SignUntil,       \* "return": no hold-all is signed from the return height on; "spent": as long as the hold is unspent
  KeepsTable,      \* TRUE: no hold-all is signed by a signer that knows a complete table for that hold
  OneReading,      \* TRUE: the round's first closing fixes the entries for every later closing and table
  Votes,           \* TRUE: answers are signed and handed on
  LaterTable,      \* a later bond's table counts the signer's "own" entries, or those of the round's "first" table
  Pull,            \* held in time is "others": what any of them held at the close, handed on in the 6 blocks after it; "own": what the signer itself
                   \* held at the close; "door": all it holds 6 blocks later, also what came from outside after the close
  Extra,           \* "exact": a closing carries just the proofs held in time; "oneSided": one valid proof more is no reason to refuse
  Again,           \* a later closing of one escrow: "grow" only one with every proof of those signed before; "once" none; "any"
  Settled,         \* a closing takes that from the signer's "own" client, or from the "table"
  PaidFrom         \* what the round has paid is read from "outputs" still unspent, or from the "chain"

\* A rule only the A6 scenarios change (TableRead <- OwnTables). Which confirmed tables honest signers can read. "signed": those one of them signed: it kept the bytes and
\* shows them to the others. "own": only those honest signatures complete, so that an honest signer sent it (seat code before the third round of step 1)
TableRead == "signed"
OwnTables == "own"

\* ---- LATER BONDS (the H scenarios). As TableRead: each is a definition with the design's value, and a scenario puts another in its place
Bonds == {1, 2}
\* the offence each bond is slashed for. 1 and 2 cost different players different sums over the same entries (Read, Read2)
OffenceOf == [b \in Bonds |-> 1]
TwoOffences == [b \in Bonds |-> b]
\* what a bond holds
Money == [b \in Bonds |-> 99]
LittleFirst == [b \in Bonds |-> IF b = 1 THEN 2 ELSE 99]
\* what a later spend takes off a player's loss: what the chain "paid" them, or all an earlier closing "named"; "same": only what was paid for its own offence
TakesOff == "paid"
TakesOffNamed == "named"
TakesOffSame == "same"
\* a later closing for another offence works out its "own" losses over the entries the first one fixed, or reads the losses of the "first" one (ruling 19724)
LossesOf == "own"
LossesOfFirst == "first"
\* two bonds that started at one height have "one" order for all; or each one's signers put their own bond "first", or "second"
Order == "one"
OwnFirst == "first"
OwnSecond == "second"
\* entries of the first closing whose contract and result not every signer holds; how many honest ones do; whether the dishonest seat may show them
Lacked == {}
LacksB == {"b"}
LacksU == {"u"}
BytesAt == 0
AtOne == 1
ShowsBytes == FALSE
MayShowBytes == TRUE
\* which later closings need those bytes: one for "another" offence, or "every" one
NeedsBytes == "another"
EveryNeeds == "every"
\* a closing that names an entry as missing is signed by a signer that lacks it and has "asked" the others; by one that lacks it, "atOnce"; by "any"; "never"
SignsMissing == "asked"
MissingAtOnce == "atOnce"
MissingByAny == "any"
MissingNever == "never"
\* a signer that signed a closing with a missing entry signs the full one once it holds the bytes
Swaps == TRUE
NoSwap == FALSE

VARIABLES
  clock,
  hold,     \* [bond -> "open", "table", "all" (the hold-all), "returned"]
  tab,      \* [bond -> the confirmed table, or NoSpend]
  first,    \* the round's first confirmed table, and its first confirmed closing
  esc,      \* [bond -> "none", "open", "closed"]
  paid,     \* [player -> what the chain has paid it]
  know,     \* [signer -> items <<"vote" | "seen" | "proof", entry>> it was shown]
  inTime,   \* [bond -> [signer -> entries it could prove at that bond's close]]
  pulled,   \* what counts as held in time, 6 blocks later, when closings are built
  gone,     \* [signer -> its client says the round's locks are gone]
  lost,     \* bonds whose confirmed table no honest signer can read: its senders show it to nobody
  signed    \* pairs <<signer, spend>>: a signature given cannot be taken back

vars == <<clock, hold, tab, first, esc, paid, know, inTime, pulled, gone, lost, signed>>

Players == {"a", "b", "u", "m"}
Entries == Real \cup Fake \cup Hung
Start(b) == IF b = 1 THEN 0 ELSE Start2
\* the heights of a bond, in their order (mainnet: start + 72, 360, 432, 438, 30 days, and 6 blocks after that)
Cap(b) == Start(b) + 1
D(b) == Start(b) + 2
Ret(b) == Start(b) + 3
Ret6(b) == Start(b) + 4
Close(b) == Start(b) + 5
Build(b) == Start(b) + 6
Started(b) == clock >= Start(b)
Other(b) == 3 - b
Earlier(b) == CASE Start2 = 0 /\ Order = "first" -> {} [] Start2 = 0 /\ Order = "second" -> {Other(b)} [] OTHER -> IF b = 2 THEN {1} ELSE {}

\* ---- the loss, read over a set of entries; `s` whether the round's locks are gone
Read(S, s) == [p \in Players |->
  CASE p = "a" -> IF "a" \in S THEN 1 + (IF "c" \in S /\ "u" \notin S THEN 2 ELSE 0) + (IF s THEN 0 ELSE 1) ELSE 0
    [] p = "b" -> IF "a" \notin S /\ "b" \in S THEN 1 ELSE 0
    [] p = "u" -> IF "u" \in S THEN 2 ELSE 0
    [] p = "m" -> IF "m" \in S THEN 1 ELSE 0]
\* the second offence costs a more, and b something, over the same entries
Read2(S) == [p \in Players |->
  CASE p = "a" -> IF "a" \in S THEN 2 ELSE 0
    [] p = "b" -> IF "b" \in S THEN 1 ELSE 0
    [] p = "u" -> 0
    [] p = "m" -> IF "m" \in S THEN 1 ELSE 0]
ReadFor(b, S, s) == IF OffenceOf[b] = 1 THEN Read(S, s) ELSE Read2(S)
\* over all offences of the round an entry is owed the largest loss one of them caused there
Largest(S, s) == [p \in Players |-> LET x == ReadFor(1, S, s)[p]  y == ReadFor(2, S, s)[p] IN IF x > y THEN x ELSE y]
NoSpend == [bond |-> 0, kind |-> "none", set |-> {}, proofs |-> {}, held |-> FALSE, settled |-> TRUE, missing |-> {}, owes |-> [p \in Players |-> 0], pays |-> [p \in Players |-> 0]]
LossBond(b) == IF LossesOf = "first" /\ first.close # NoSpend THEN first.close.bond ELSE b
Off(b, p) == CASE TakesOff = "named" /\ first.close # NoSpend /\ first.close.owes[p] > paid[p] -> first.close.owes[p]
               [] TakesOff = "same" /\ OffenceOf[1] # OffenceOf[2] /\ first.close # NoSpend /\ first.close.bond # b -> 0
               [] OTHER -> paid[p]
Due(b, S, s) == [p \in Players |-> LET r == ReadFor(LossBond(b), S, s)[p] IN IF r > Off(b, p) THEN r - Off(b, p) ELSE 0]
Most == Largest(Real, ~Flag)      \* an unsettled lock counts as gone back to its player, which is the larger loss
Least == Largest(Real, TRUE)

\* what a spend names is what is owed; what it pays follows from the money there is, by one fixed rule (here: in one order of the players)
Ahead(o, p) == CASE p = "a" -> 0 [] p = "b" -> o["a"] [] p = "u" -> o["a"] + o["b"] [] p = "m" -> o["a"] + o["b"] + o["u"]
Part(o, have) == [p \in Players |-> IF have <= Ahead(o, p) THEN 0 ELSE IF have - Ahead(o, p) < o[p] THEN have - Ahead(o, p) ELSE o[p]]
Total(o) == Ahead(o, "m") + o["m"]

\* ---- what a signer knows
Shown(s, kind) == {e \in Entries : <<kind, e>> \in know[s]}
Counted(s) == Listed \cup Shown(s, "vote") \cup (IF AtCap = "counted" THEN Shown(s, "proof") ELSE {})
Proven(s) == Shown(s, "proof") \cup (IF Tied THEN {} ELSE Shown(s, "hung")) \cup (Third \cap (Listed \cup Shown(s, "vote")))
Used(S) == IF RunDecides THEN S ELSE S \ NoRun
Heard(s) == Listed \cup Tip \cup Few \cup (IF clock >= 1 THEN LateSeat ELSE {}) \cup Shown(s, "seen") \cup Proven(s)

\* `set` the entries it reads (a closing: with the proven ones), `proofs` what a table names beside them, `held` whether the rest stays in the escrow,
\* `missing` the entries a closing names as lost, `owes` what it names for each player, `pays` what the money there is gives them
Spend(b, k, S, P, h, s, M, owe) == [bond |-> b, kind |-> k, set |-> S, proofs |-> P, held |-> h, settled |-> s, missing |-> M, owes |-> owe,
  pays |-> Part(owe, Money[b] - (IF k = "close" THEN Total(tab[b].pays) ELSE 0))]
Pays(x) == \E p \in Players : x.pays[p] > 0
By(x) == {s \in Honest : <<s, x>> \in signed}
Spends == {q[2] : q \in signed}
Whole(x) == Cardinality(By(x)) + 1 >= Need      \* with the dishonest signature, which the honest ones may never see
Public(x) == Cardinality(By(x)) >= Need
Unspent(x) == IF x.kind = "close" THEN esc[x.bond] = "open" ELSE hold[x.bond] = "open"

\* ---- one payer at a time
HoldWaits(b) == Started(b) /\ hold[b] = "open" /\ (HoldBlocks = "return6" => clock < Ret6(b))
MayPayTable(b) ==
  CASE Payer = "seen" -> ~\E x \in Spends : x.bond # b /\ Pays(x) /\ Public(x) /\ Unspent(x)
    [] Payer = "unspent" -> ~(Started(Other(b)) /\ hold[Other(b)] = "open" /\ Other(b) \in Earlier(b)) /\ esc[Other(b)] # "open"
    [] Payer = "holds" -> \A o \in Earlier(b) : ~HoldWaits(o)
    [] OTHER -> \A o \in Earlier(b) : ~HoldWaits(o) /\ (esc[o] = "open" => Start(b) <= Close(o))
MayPayClose(b) ==
  CASE Payer = "seen" -> ~\E x \in Spends : x.bond # b /\ Pays(x) /\ Public(x) /\ Unspent(x)
    [] Payer = "unspent" -> ~(Started(Other(b)) /\ hold[Other(b)] = "open") /\ \A o \in Earlier(b) : esc[o] # "open"
    [] Payer = "earlier" -> \A o \in Earlier(b) : ~HoldWaits(o) /\ esc[o] # "open"
    [] Payer = "escrows" -> ~(Start(Other(b)) <= Close(b) /\ HoldWaits(Other(b)))
    [] OTHER -> ~(Start(Other(b)) <= Close(b) /\ HoldWaits(Other(b))) /\ \A o \in Earlier(b) : esc[o] # "open"

\* a table or closing of the round that this signer cannot read (any more)
Unread(s) == lost # {} \/ (PaidFrom = "outputs" /\ s \in NewSeats /\ \E b \in Bonds : hold[b] = "table" \/ esc[b] = "closed")

\* ---- what a signer signs
\* once the round's first closing is on the chain, what it read is what the round reads: nothing is unsure any more
Fixed == OneReading /\ first.close # NoSpend
Follows == LaterTable = "first" /\ first.table # NoSpend
Count(s) == IF Fixed THEN first.close.set ELSE IF Follows THEN first.table.set ELSE Counted(s)
Unsure(s) == IF Fixed THEN {} ELSE (Heard(s) \cup Counted(s)) \ Count(s)
Judges(b) == IF b = 2 THEN Honest \ NoJudge2 ELSE IF clock < Wakes THEN {} ELSE Honest \ NoJudge1

\* the rest is held as soon as the signer has heard of an entry that does not count; it also signs a table that holds the rest for a reason it does not know
Holds(s) == {h \in {FALSE} \cup (IF \E t \in Honest : Unsure(t) # {} THEN {TRUE} ELSE {}) : Unsure(s) # {} => h}
\* the proofs a table names: all the signer holds. A proposal with one more is Show, then the signer's own table
Carried(s) == IF Fixed THEN {} ELSE Used(Proven(s)) \ Count(s)
Carries(s) == IF AtCap = "lacking" THEN SUBSET Carried(s) ELSE {Carried(s)}
\* what a table pays: the smallest of its readings
Owed(b, s, S, P, f) ==
  LET more == CASE AtCap = "heard" -> S \cup Heard(s) [] AtCap \in {"smaller", "lacking"} -> S \cup P [] OTHER -> S
      one == Due(b, S, f)
      two == Due(b, more, f)
      three == IF AtThree /\ ~Fixed THEN Due(b, more \cup Three, f) ELSE two
      Min(x, y) == IF x < y THEN x ELSE y
  IN [p \in Players |-> Min(one[p], Min(two[p], three[p]))]
TableFlag(s) == IF Fixed THEN first.close.settled ELSE IF Follows THEN first.table.settled ELSE Flag => gone[s]
\* before the cap answers may still come and agree: a table goes out only when all are in, they do not differ (an entry in `Tip` is listed by some only)
\* and nothing is unsure. It then holds nothing back
MayPayNow(s, b) == clock >= Cap(b) \/ (Unsure(s) = {} /\ (Early # "some" => AllIn) /\ (Early = "all" => Shown(s, "vote") = {}))
Rests(s, b) == IF clock < Cap(b) THEN {FALSE} ELSE Holds(s)
Tables(s, b) ==
  IF s \in Judges(b) /\ Started(b) /\ MayPayNow(s, b) /\ clock < D(b) /\ hold[b] = "open" /\ b \notin NoTable /\ MayPayTable(b) /\ ~Unread(s)
  THEN {Spend(b, "table", Count(s), P, h, TableFlag(s), {}, Owed(b, s, Count(s), P, TableFlag(s))) : P \in Carries(s), h \in Rests(s, b)} ELSE {}
\* comment 18648: no signature for a hold past its return height
HoldAlls(s, b) ==
  IF s \in Judges(b) /\ Started(b) /\ clock >= D(b) /\ (SignUntil = "return" => clock < Ret(b)) /\ hold[b] = "open"
  THEN {Spend(b, "all", {}, {}, TRUE, TRUE, {}, [p \in Players |-> 0])} ELSE {}

\* the round's first closing builds on its table, or after a hold-all on the round's first one: what that counted, and the proofs it named
Base(b) == IF hold[b] = "table" THEN tab[b].set \cup tab[b].proofs ELSE IF Reads = "tables" THEN first.table.set \cup first.table.proofs ELSE {}
CloseFlag(s, b) == IF ~Flag THEN TRUE ELSE IF Settled = "own" THEN gone[s] ELSE IF hold[b] = "table" THEN tab[b].settled ELSE TRUE
AgainOk(s, b, S) == \A y \in Spends : (y.bond = b /\ y.kind = "close" /\ s \in By(y)) =>
  CASE Again = "once" -> y.set = S [] Again = "grow" -> y.set \subseteq S [] Again = "any" -> TRUE
\* A LATER CLOSING FOR ANOTHER OFFENCE reads the bytes of the entries the first one fixed. A signer asks the others for what it lacks; what nobody hands it is
\* named as missing, and then no player is paid
Lacks(s) == IF Fixed /\ (NeedsBytes = "every" \/ OffenceOf[1] # OffenceOf[2]) THEN {e \in Lacked \cap first.close.set : <<"bytes", e>> \notin know[s]} ELSE {}
Asked(s) == \A t \in Honest : {i \in know[t] : i[1] = "bytes"} \subseteq know[s]
Missing(s) ==
  IF SignsMissing = "any" /\ Fixed /\ OffenceOf[1] # OffenceOf[2] THEN {Lacks(s), Lacked \cap first.close.set}
  ELSE IF Lacks(s) = {} THEN {{}}
  ELSE IF SignsMissing = "never" \/ (SignsMissing = "asked" /\ ~Asked(s)) THEN {}
  ELSE {Lacks(s)}
SwapOk(s, b, M) == Swaps \/ \A y \in Spends : (y.bond = b /\ y.kind = "close" /\ s \in By(y)) => y.missing = M
Closes(s, b) ==
  IF esc[b] = "open" /\ clock >= Build(b) /\ MayPayClose(b) /\ ~Unread(s)
  THEN LET must == IF Fixed THEN first.close.set ELSE Base(b) \cup Used(pulled[b][s])
           more == IF Fixed \/ Extra = "exact" THEN {} ELSE Used(Proven(s)) \ must
           flag == IF Fixed THEN first.close.settled ELSE CloseFlag(s, b)
       IN {Spend(b, "close", must \cup E, {}, FALSE, flag, M, IF M = {} THEN Due(b, must \cup E, flag) ELSE [p \in Players |-> 0]) :
            E \in {E \in SUBSET more : AgainOk(s, b, must \cup E)}, M \in {M \in Missing(s) : SwapOk(s, b, M)}}
  ELSE {}
Signable(s) == UNION {Tables(s, b) \cup HoldAlls(s, b) \cup Closes(s, b) : b \in Bonds}
\* a complete table for all to see is not overtaken by a hold-all
Overtakes(x) == KeepsTable /\ x.kind = "all" /\ \E y \in Spends : y.bond = x.bond /\ y.kind = "table" /\ Public(y)
New(s) == {x \in Signable(s) : <<s, x>> \notin signed /\ ~Overtakes(x)}

\* ---- steps
Sign(s, x) == x \in New(s) /\ signed' = signed \cup {<<s, x>>} /\ UNCHANGED <<clock, hold, tab, first, esc, paid, know, inTime, pulled, gone, lost>>

\* a complete spend is taken by the chain: at once, or when the one who kept a signature back wants it
CanConfirm(x) == Whole(x) /\ Unspent(x)
Confirm(x) ==
  /\ CanConfirm(x)
  /\ paid' = [p \in Players |-> paid[p] + x.pays[p]]
  /\ first' = [table |-> IF x.kind = "table" /\ first.table = NoSpend THEN x ELSE first.table,
               close |-> IF x.kind = "close" /\ first.close = NoSpend THEN x ELSE first.close]
  /\ IF x.kind = "close" THEN esc' = [esc EXCEPT ![x.bond] = "closed"] /\ UNCHANGED <<hold, tab>>
     ELSE /\ hold' = [hold EXCEPT ![x.bond] = x.kind]
          /\ tab' = [tab EXCEPT ![x.bond] = x]
          /\ esc' = [esc EXCEPT ![x.bond] = IF x.held THEN "open" ELSE "none"]
  /\ signed' = {q \in signed : q[2].bond # x.bond \/ (q[2].kind = "close") # (x.kind = "close")}      \* what spends the same output is dead
  /\ lost' = IF x.kind = "table" /\ ~(IF TableRead = "own" THEN Public(x) ELSE By(x) # {}) THEN lost \cup {x.bond} ELSE lost
  /\ UNCHANGED <<clock, know, inTime, pulled, gone>>
Return(b) == Started(b) /\ clock >= Ret(b) /\ hold[b] = "open" /\ hold' = [hold EXCEPT ![b] = "returned"]
  /\ signed' = {q \in signed : q[2].bond # b \/ q[2].kind = "close"} /\ UNCHANGED <<clock, tab, first, esc, paid, know, inTime, pulled, gone, lost>>

\* the dishonest seat shows one signer its answer, a made-up entry, a run at the wrong entry, or a proof. After the close a proof comes only as one more in a proposal: the signer
\* checks it and may sign it, but it does not count as held in time (Tick: `pulled`)
Shows == (IF clock >= TipFrom THEN {<<"vote", e>> : e \in Tip} ELSE {}) \cup {<<"seen", e>> : e \in Fake} \cup {<<"hung", e>> : e \in Hung} \cup (IF clock >= FinalFrom THEN {<<"proof", e>> : e \in Final} ELSE {})
  \cup (IF ShowsBytes THEN {<<"bytes", e>> : e \in Lacked} ELSE {})
Show(s, i) == i \notin know[s] /\ know' = [know EXCEPT ![s] = @ \cup {i}] /\ UNCHANGED <<clock, hold, tab, first, esc, paid, inTime, pulled, gone, lost, signed>>
\* honest signers hand on what others can check: proofs, and signed answers. The bytes of an entry are asked for when the later closing needs them
Handed(s) == {i \in know[s] : (i[1] = "proof" \/ Votes) /\ (i[1] = "bytes" => clock >= Build(2))}
CanHandOn(s) == \E t \in Honest : ~(Handed(s) \subseteq know[t])
HandOn(s) == CanHandOn(s) /\ know' = [t \in Honest |-> know[t] \cup Handed(s)] /\ UNCHANGED <<clock, hold, tab, first, esc, paid, inTime, pulled, gone, lost, signed>>
LocksGone(s) == Flag /\ s \notin CannotRead /\ ~gone[s] /\ gone' = [gone EXCEPT ![s] = TRUE] /\ UNCHANGED <<clock, hold, tab, first, esc, paid, know, inTime, pulled, lost, signed>>

\* the clock: with Prompt, honest work comes first; only a proof shown right before a close, or right before the closings are built, may still be on its
\* way. What an honest signer held at the close has reached the others 6 blocks later
Busy ==
  \/ \E s \in Honest : New(s) # {}
  \/ \E x \in Spends : Public(x) /\ Unspent(x)
  \/ \E s \in Honest : CanHandOn(s) /\ \A b \in Bonds : clock + 1 \notin {Close(b), Build(b)}
  \/ Pull = "door" /\ \E s, t \in Honest, b \in Bonds : clock + 1 = Build(b) /\ ~(inTime[b][s] \subseteq Proven(t)) /\ CanHandOn(s)
  \/ \E s \in Honest : Flag /\ s \notin CannotRead /\ ~gone[s] /\ clock + 1 >= D(1)
  \/ ~OwnerLeaves /\ \E b \in Bonds : Started(b) /\ clock >= Ret(b) /\ hold[b] = "open"
Tick ==
  /\ clock < Last /\ (Prompt => ~Busy) /\ clock' = clock + 1
  /\ inTime' = [b \in Bonds |-> IF clock' = Close(b) THEN [s \in Honest |-> Proven(s)] ELSE inTime[b]]
  /\ pulled' = [b \in Bonds |-> IF clock' # Build(b) THEN pulled[b] ELSE [s \in Honest |->
       CASE Pull = "door" -> Proven(s) [] Pull = "own" \/ s \in Cut -> inTime[b][s] [] OTHER -> UNION {inTime[b][t] : t \in Honest \ Cut}]]
  /\ know' = IF clock' = HeldFrom THEN [s \in Honest |-> know[s] \cup {<<"proof", e>> : e \in Held}] ELSE know
  /\ UNCHANGED <<hold, tab, first, esc, paid, gone, lost, signed>>

Init ==
  /\ clock = 0 /\ hold = [b \in Bonds |-> "open"] /\ tab = [b \in Bonds |-> NoSpend] /\ first = [table |-> NoSpend, close |-> NoSpend] /\ esc = [b \in Bonds |-> "none"]
  /\ paid = [p \in Players |-> 0] /\ know = [s \in Honest |-> IF s \in (CHOOSE H \in SUBSET Honest : Cardinality(H) = BytesAt) THEN {<<"bytes", e>> : e \in Lacked} ELSE {}] /\ inTime = [b \in Bonds |-> [s \in Honest |-> {}]]
  /\ pulled = [b \in Bonds |-> [s \in Honest |-> {}]]
  /\ gone = [s \in Honest |-> FALSE] /\ lost = {} /\ signed = {}
Next ==
  \/ \E s \in Honest : (\E x \in New(s) : Sign(s, x)) \/ HandOn(s) \/ LocksGone(s)
  \/ \E s \in Honest, i \in Shows : Show(s, i)
  \/ \E x \in Spends : Confirm(x)
  \/ \E b \in Bonds : Return(b)
  \/ Tick
Spec == Init /\ [][Next]_vars

\* ---- properties; README.md says whom each one harms
P1_NotMoreThanTheLoss == \A p \in Players : Most[p] > 0 => paid[p] <= Most[p]
P2_NoLossNoPay == \A p \in Players : Most[p] = 0 => paid[p] = 0
P3_PaidInTheEnd == clock = Last => \A p \in Players : paid[p] >= Least[p]
P3_InTimeIsPaid == clock = Last /\ (\E s \in Honest : "u" \in inTime[1][s]) => paid["u"] >= Least["u"]
P3_CountedAtTheCap == clock >= D(1) => \A p \in Players : paid[p] >= ReadFor(1, Listed, TRUE)[p]
P3_TableAtTheCap == \A b \in Bonds \ NoTable : clock >= D(b) => hold[b] = "table"
P3_TableAtTheCap1 == clock >= D(1) => hold[1] = "table"
P4_BondNotBack == \A b \in Bonds : Cardinality(Judges(b)) >= Need => hold[b] # "returned"
P5_EveryEscrowEnds == clock = Last => \A b \in Bonds : esc[b] # "open"
Closings(s, b) == {y \in Spends : y.bond = b /\ y.kind = "close" /\ s \in By(y)}
P6_ClosingsOnlyGrow == \A s \in Honest, b \in Bonds : \A x, y \in Closings(s, b) : x.set \subseteq y.set \/ y.set \subseteq x.set
P7_InnocentBond == \A b \in Bonds : Cardinality(Judges(b)) + 1 < Need => hold[b] \in {"open", "returned"}
P8_NoHoldAllAgainstATable == \A x, y \in Spends : ~(x.bond = y.bond /\ x.kind = "table" /\ y.kind = "all" /\ Public(x) /\ Public(y))
P9_OneReading == \E S \in SUBSET Entries, f \in BOOLEAN : \A p \in Players : paid[p] <= Largest(S, f)[p]
P10_SameInTime == \A b \in Bonds : \A s, t \in Honest \ Cut : pulled[b][s] = pulled[b][t]
P11_RunDecides == (\E s \in Honest : "a" \in inTime[1][s]) => paid["b"] = 0
P12_NoEarlyTableOnADifference == clock < Cap(1) /\ Tip # {} => hold[1] # "table"
P13_MissingPaysNobody == \A x \in Spends : x.missing # {} => ~Pays(x)

\* ---- the partners: "this never happens", for the state a scenario is about
R_NoSecondTable == ~(hold[1] = "table" /\ hold[2] = "table")
R_NoBothClosed == ~(esc[1] = "closed" /\ esc[2] = "closed")
R_NoClosing == esc[1] # "closed"
R_NoPaidClosing == ~(esc[1] = "closed" /\ (paid["u"] > 0 \/ (hold[1] = "all" /\ hold[2] # "table" /\ paid["a"] > 0)))
R_NoSplitProof == \A s, t \in Honest : pulled[1][s] = pulled[1][t]
R_NoSplitAtClose == \A s, t \in Honest : inTime[1][s] = inTime[1][t]
R_NoHeldBack == ~\E x \in Spends : Pays(x) /\ Whole(x) /\ ~Public(x) /\ Unspent(x)
R_NoClosingPastAHold == ~(esc[1] = "closed" /\ Started(2) /\ hold[2] = "open")
R_NoSecondPayerLater == ~(esc[1] = "closed" /\ paid["a"] > 0 /\ hold[2] = "table")
R_NoLoneProof == ~(hold[1] = "table" /\ "c" \in tab[1].proofs /\ "u" \notin tab[1].proofs)
R_NoSplitOfRound == ~(esc[1] = "closed" /\ hold[2] = "table" /\ Pays(tab[2]))
R_NoVoteInATable == ~(hold[1] = "table" /\ "u" \in tab[1].set)
R_NoReturn == hold[1] # "returned"
R_NoMadeUpHeard == ~(hold[1] = "table" /\ \E s \in Honest : Shown(s, "seen") # {})
R_NoPaidEscrow == ~(esc[1] = "closed" /\ paid["a"] > 0)
R_NoEarlyTable == ~(clock < Cap(1) /\ hold[1] = "table")
R_NoTableWaitingAtD == ~(clock >= D(1) /\ \E x \in Spends : x.bond = 1 /\ x.kind = "table" /\ Public(x))
R_NoSplitLate == clock >= Build(1) => \A s, t \in Honest : Shown(s, "proof") = Shown(t, "proof")
R_NoLateProof == \A s \in Honest : clock >= Build(1) => Proven(s) \subseteq pulled[1][s]
R_NoClosingPastHold1 == ~(esc[2] = "closed" /\ paid["a"] > 0 /\ hold[1] = "open")
R_NoProofAfterTheFirst == ~(first.close # NoSpend /\ "u" \notin first.close.set /\ \E s \in Honest : "u" \in Proven(s))
R_NoHungShown == ~(hold[1] = "table" /\ \E s \in Honest : Shown(s, "hung") # {})
R_NoPaidB == ~(esc[1] = "closed" /\ paid["b"] > 0)
R_NoTableShownToNobody == [][\A x \in Spends : Confirm(x) /\ x.kind = "table" => Public(x)]_vars
R_NoBothPaid == ~(esc[1] = "closed" /\ esc[2] = "closed" /\ paid["u"] > 0)
R_NoShortFirst == ~(first.close # NoSpend /\ first.close.pays # first.close.owes)
R_NoLargerLater == ~(first.close # NoSpend /\ paid["a"] > first.close.pays["a"])
R_NoTwoDue == ~(\A b \in Bonds : esc[b] = "open" /\ clock >= Build(b))
R_NoMissingClosed == [][\A x \in Spends : Confirm(x) => x.missing = {}]_vars
R_NoLack == \A s \in Honest : clock >= Build(2) => Lacks(s) = {}
R_NoSwap == ~\E x, y \in Spends : x.bond = y.bond /\ x.missing # {} /\ y.kind = "close" /\ y.missing = {} /\ x # y
=============================================================================
