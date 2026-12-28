----------------------------- MODULE OwnTable -----------------------------
(* A holder asked for its signature under a fallback answers from the table its own pass built last (kanban #7530). README.md: the code. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Holders,     \* the holders of the census key
          Silent,      \* those that answer nobody
          Filer,       \* the holder whose turn it is to file: it asks the others in each of its passes, right after its own build
          Threshold,   \* how many must sign
          MaxWorld,    \* how often what a table is built from changes: the losses, what was paid before, the carriers
          Slips,       \* how many passes in all end with a build that failed or waits, or do not come to the bond
          Rule         \* "code", or "code" with one fault

VARIABLES world,       \* what a table is built from now. Every holder reads the same
          own,         \* holder -> the table its pass built last (the world it was built from), or None
          age,         \* holder -> the passes it has begun since: 0 this pass, 1 the one before, 2 older
          in,          \* holder -> TRUE while its pass is on the way to the bond or builds for it
          last,        \* holder -> how its last pass ended for the bond: the table, or None where the build failed, waits or was not come to
          clean,       \* holder -> since the last change it has built, and no pass of it has slipped
          slips,       \* the slips so far
          signed,      \* the table the filer has the threshold for, or None
          bad,         \* why a yes was wrong: "failed" after a build that failed, "old" for a table older than the pass before
          missed       \* the filer asked, every holder that answers was clean, and the threshold was not met

vars == <<world, own, age, in, last, clean, slips, signed, bad, missed>>
None == MaxWorld + 1
Answering == Holders \ Silent
\* the door: no build, no reading. Its own table, of this pass or the one before, is the one asked for
Yes(h, x) == own[h] = x /\ (age[h] <= 1 \/ Rule = "no_stamp")

Init == /\ world = 0 /\ own = [h \in Holders |-> None] /\ age = [h \in Holders |-> 0] /\ in = [h \in Holders |-> FALSE]
        /\ last = [h \in Holders |-> None] /\ clean = [h \in Holders |-> FALSE] /\ slips = 0 /\ signed = None /\ bad = "" /\ missed = FALSE

Changes == /\ signed = None /\ world < MaxWorld /\ world' = world + 1 /\ clean' = [h \in Holders |-> FALSE]
           /\ UNCHANGED <<own, age, in, last, slips, signed, bad, missed>>
\* a pass begins. The table of the pass before stays at the door while this one builds
Begins(h) == /\ signed = None /\ ~in[h] /\ in' = [in EXCEPT ![h] = TRUE] /\ age' = [age EXCEPT ![h] = IF @ < 2 THEN @ + 1 ELSE @]
             /\ own' = IF Rule = "clears_first" THEN [own EXCEPT ![h] = None] ELSE own
             /\ UNCHANGED <<world, last, clean, slips, signed, bad, missed>>
\* its build ends whole. The filer then asks every other holder at once, at whatever moment of their passes this is
Builds(h) ==
  /\ signed = None /\ in[h]
  /\ in' = [in EXCEPT ![h] = FALSE] /\ own' = [own EXCEPT ![h] = world] /\ age' = [age EXCEPT ![h] = 0]
  /\ last' = [last EXCEPT ![h] = world] /\ clean' = [clean EXCEPT ![h] = TRUE]
  /\ IF h # Filer THEN UNCHANGED <<signed, bad, missed>>
     ELSE LET yes == {g \in Answering \ {h} : Yes(g, world)}
          IN /\ signed' = IF Cardinality(yes) + 1 >= Threshold THEN world ELSE None
             /\ bad' = IF \E g \in yes : last[g] # world THEN "failed" ELSE IF \E g \in yes : age[g] > 1 THEN "old" ELSE bad
             /\ missed' = (missed \/ (Cardinality(yes) + 1 < Threshold /\ \A g \in Answering \ {h} : clean[g]))
  /\ UNCHANGED <<world, slips>>
\* its build fails or waits: there is no own table until a pass builds one
Fails(h) == /\ signed = None /\ in[h] /\ slips < Slips /\ slips' = slips + 1 /\ in' = [in EXCEPT ![h] = FALSE]
            /\ own' = IF Rule = "keeps_failed" THEN own ELSE [own EXCEPT ![h] = None]
            /\ last' = [last EXCEPT ![h] = None] /\ clean' = [clean EXCEPT ![h] = FALSE]
            /\ UNCHANGED <<world, age, signed, bad, missed>>
\* the pass does not come to the bond (it cannot judge the proof now, it reads no census): the table of the pass before ages
Skips(h) == /\ signed = None /\ in[h] /\ slips < Slips /\ slips' = slips + 1 /\ in' = [in EXCEPT ![h] = FALSE]
            /\ clean' = [clean EXCEPT ![h] = FALSE]
            /\ UNCHANGED <<world, own, age, last, signed, bad, missed>>

Next == Changes \/ \E h \in Answering : Begins(h) \/ Builds(h) \/ Fails(h) \/ Skips(h)
Spec == Init /\ [][Next]_vars /\ \A h \in Answering : WF_vars(Begins(h)) /\ WF_vars(Builds(h))

\* a yes is for the table the holder's last pass built whole: none after a build that failed
P1_YesIsItsLastBuild == bad # "failed"
\* and that pass is this one or the one before
P2_YesIsTwoPassesOld == bad # "old"
\* the threshold is only met for a table that every holder that read then would have built: one the door that builds at the ask gives too
P3_BaseCouldGive == signed = None \/ signed <= world
\* once every holder that answers has built since the last change, with no slip, the filer's next ask meets the threshold
P4_NextAskSigns == ~missed
P5_Signed == <>(signed # None)

R_NeverOutOfStep == ~(\E g \in Answering \ {Filer} : in[g] /\ own[g] = world /\ age[g] = 1 /\ in[Filer])
R_NeverRefused == ~(signed = None /\ \E h \in Answering : last[h] # None /\ last[h] # world)
=============================================================================
