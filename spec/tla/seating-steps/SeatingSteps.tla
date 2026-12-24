---------------------------- MODULE SeatingSteps ----------------------------
\* Two complete seatings of one round, E and L, and members of both that signed again bound to a step from one to the other (kanban #6477).
\* Which of the two each seat names, and how a seat gets the signatures it lacks. README.md says what is left out and which code each action is.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Seats,          \* the drawn seats, all honest
  Members,        \* the members both seatings seat
  ToE, ToL,       \* the members that signed a step to E, to L
  Undecided,      \* the seating that stands where the steps decide nothing: by the draw's order, or the lower list hash
  Gives,          \* how many copies are handed to seats by anyone, at any time
  Far,            \* the seats out of reach until Back
  Confirmed,      \* the model starts with L held and confirmed at every seat
  Rule            \* "code"; "copies" (before the ruling: the two certificates at hand decide by which has more steps);
                  \* "stops" (as "code", but a seat stops reading once most name its seating);
                  \* "drops" (as "code", but a step counts as nothing while the seating it leaves is not held);
                  \* "loose" (as "code", but seat 1 also counts a step of member 3 to E that is in no certificate, so nobody is ever handed it)

VARIABLES
  cur,            \* [seat -> the seating it names]
  has,            \* [seat -> the seatings it was shown a certificate of]
  st,             \* [seat -> the steps <<member, to>> in what it holds]
  shown,          \* [seat -> the steps in every copy it was ever shown]
  conf,           \* [seat -> it reads no more]
  told,           \* <<s, t>>: s handed t all it holds now
  up, gives

vars == <<cur, has, st, shown, conf, told, up, gives>>

Other(x) == IF x = "E" THEN "L" ELSE "E"
Signed == (ToE \X {"E"}) \cup (ToL \X {"L"})
StepsTo(x, of) == {p \in of : p[2] = x}
\* a certificate: the seating it is of and the steps to it that its signatures carry
Copies(x) == {[to |-> x, st |-> of] : of \in SUBSET StepsTo(x, Signed)}
AllCopies == Copies("E") \cup Copies("L")

Most(x, of) == LET n == Cardinality(StepsTo(x, of)) IN n > 1 /\ 2 * n > Cardinality(Members)
Ruled(of) == IF Most("E", of) /\ ~Most("L", of) THEN "E" ELSE IF Most("L", of) /\ ~Most("E", of) THEN "L" ELSE Undecided
Counted(of) ==
  LET e == Cardinality(StepsTo("E", of))
      l == Cardinality(StepsTo("L", of))
  IN IF e > l THEN "E" ELSE IF l > e THEN "L" ELSE Undecided

Shown(s) == [to |-> cur[s], st |-> StepsTo(cur[s], st[s])]
Both(s) == has[s] = {"E", "L"}
Asks(s, t) == s # t /\ s \in up /\ t \in up

Init ==
  /\ \E first \in [Seats -> IF Confirmed THEN {[to |-> "L", st |-> {}]} ELSE AllCopies] :
       /\ cur = [s \in Seats |-> first[s].to]
       /\ has = [s \in Seats |-> {first[s].to}]
       /\ st = [s \in Seats |-> first[s].st]
       /\ shown = st
  /\ conf = [s \in Seats |-> Confirmed]
  /\ told = {}
  /\ up = Seats \ Far
  /\ gives = 0

Loose(s) == IF Rule = "loose" /\ s = 1 THEN {<<3, "E">>} ELSE {}

\* seat s takes in `seatings` and `steps`: nothing changes unless they bring a seating or a step. With one seating held there is nothing to read again
Takes(s, seatings, steps) ==
  LET h == has[s] \cup seatings
      brings == h # has[s] \/ (~(steps \subseteq st[s]) /\ (Rule = "drops" => Both(s)))
      all == st[s] \cup steps
  IN /\ shown' = [shown EXCEPT ![s] = @ \cup steps]
     /\ IF ~brings THEN UNCHANGED <<cur, has, st, conf, told>>
        ELSE
          /\ has' = [has EXCEPT ![s] = h]
          /\ st' = [st EXCEPT ![s] = all]
          /\ cur' = [cur EXCEPT ![s] = IF h = {"E", "L"} THEN Ruled(all \cup Loose(s)) ELSE @]
          /\ conf' = [conf EXCEPT ![s] = @ /\ h # {"E", "L"}]
          /\ told' = {p \in told : p[1] # s}

\* before the ruling a seat held one certificate and compared the other with it; a copy of the seating it holds said nothing
TakesCopy(s, c) ==
  /\ has' = [has EXCEPT ![s] = @ \cup {c.to}]
  /\ shown' = [shown EXCEPT ![s] = @ \cup c.st]
  /\ IF c.to # cur[s] /\ Counted(st[s] \cup c.st) = c.to
     THEN cur' = [cur EXCEPT ![s] = c.to] /\ st' = [st EXCEPT ![s] = c.st]
     ELSE UNCHANGED <<cur, st>>
  /\ UNCHANGED <<conf, told>>

Take(s, c) == IF Rule = "copies" THEN TakesCopy(s, c) ELSE Takes(s, {c.to}, c.st)

\* anyone hands a seat any copy that can be made
Give(s) == /\ gives < Gives /\ s \in up /\ \E c \in AllCopies : Take(s, c)
           /\ gives' = gives + 1 /\ UNCHANGED up
\* a seat not confirmed reads another's certificate
Read(s, t) == Asks(s, t) /\ ~conf[s] /\ Take(s, Shown(t)) /\ UNCHANGED <<up, gives>>
\* a seat that holds both seatings hands another all it holds, once
Hand(s, t) ==
  /\ Rule # "copies" /\ Asks(s, t) /\ ~conf[s] /\ Both(s) /\ <<s, t>> \notin told
  /\ Takes(t, has[s], st[s])
  /\ UNCHANGED <<up, gives>>
HandTold(s, t) ==
  /\ Rule # "copies" /\ Asks(s, t) /\ ~conf[s] /\ Both(s) /\ <<s, t>> \notin told
  /\ has[s] \subseteq has[t] /\ st[s] \subseteq st[t]
  /\ told' = told \cup {<<s, t>>}
  /\ UNCHANGED <<cur, has, st, shown, conf, up, gives>>
Confirm(s) ==
  /\ s \in up /\ ~conf[s]
  /\ 2 * Cardinality({t \in up : cur[t] = cur[s]}) > Cardinality(Seats)
  /\ Rule # "stops" /\ Both(s) => \A t \in Seats \ {s} : <<s, t>> \in told
  /\ conf' = [conf EXCEPT ![s] = TRUE]
  /\ UNCHANGED <<cur, has, st, shown, told, up, gives>>
Back == up # Seats /\ up' = Seats /\ UNCHANGED <<cur, has, st, shown, conf, told, gives>>

Next == Back \/ \E s \in Seats : Give(s) \/ Confirm(s) \/ \E t \in Seats : Read(s, t) \/ Hand(s, t) \/ HandTold(s, t)
Fair == /\ WF_vars(Back)
        /\ \A s \in Seats : WF_vars(Confirm(s)) /\ \A t \in Seats : WF_vars(Read(s, t)) /\ WF_vars(Hand(s, t)) /\ WF_vars(HandTold(s, t))
Spec == Init /\ [][Next]_vars /\ Fair

P1_OneSeating == <>[](\A s, t \in Seats : cur[s] = cur[t])
P2_LoneMovesNobody ==
  Cardinality(ToE) < 2 /\ Cardinality(ToL) < 2 => \A s \in Seats : Both(s) => cur[s] = Undecided
\* what a seat was shown counts, whatever came first
P3_SameShownSameSeating == \A s, t \in Seats : Both(s) /\ Both(t) /\ shown[s] = shown[t] => cur[s] = cur[t]
P4_Settles == <>[](\A s \in Seats : conf[s])

W_NoStepMajority == \A s \in Seats : Both(s) => cur[s] = Undecided
W_NoneApart == \A s, t \in Seats : Both(s) /\ Both(t) => cur[s] = cur[t]
=============================================================================
