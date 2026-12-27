------------------------------ MODULE LateGame ------------------------------
(* Kanban #7586. An installed game was refused at the start for time only. It is asked again beside the running seat; meanwhile the          *)
(* automatic update, the owner's install and the owner's removal may touch the same version. One game version, one life of the seat, and     *)
(* the next start.                                                                                                                          *)
EXTENDS Naturals

CONSTANTS
  Good,         \* TRUE: the version passes a check that has the time. FALSE: such a check refuses it for what it is
  Recheck,      \* the disk is looked at again after the check, beside the hosting
  AdoptTakesUp, \* adoptPackage runs the take-up for a version that was off for time
  KeepLate,     \* a load that ran out of time leaves the directory of a version that is being asked again
  SweepSkips,   \* the automatic update leaves a version alone while it is asked again
  TextDecides,  \* fault: the refusal's text, which a game writes, says "only for time"
  Slow,         \* how often a check or a load runs out of time
  Acts          \* how often the owner installs or removes it by hand

VARIABLES
  disk,         \* its directory is there
  hosted,       \* it is in the map the seat serves from
  took,         \* the take-up ran since it is hosted: what was decided without the game was forgotten
  asked,        \* lateAsked: it is still asked again
  ask,          \* the ask: "idle", "checking" (the thread runs), "passed" (its answer is here, registrationFromPackage is awaited)
  adopt,        \* adoptPackage: "idle", "loading" (written to disk, its registration awaited)
  slow, acts,
  removed,      \* the owner removed it, and nothing installed it since
  tries,        \* asks begun after a refusal for what it is
  verdict,      \* a check that had the time refused it
  viaAdopt      \* history: it came in by adoptPackage while it was asked again

vars == <<disk, hosted, took, asked, ask, adopt, slow, acts, removed, tries, verdict, viaAdopt>>

Init ==
  /\ disk = TRUE /\ hosted = FALSE /\ took = FALSE /\ asked = TRUE
  /\ ask = "idle" /\ adopt = "idle" /\ slow = Slow /\ acts = Acts
  /\ removed = FALSE /\ tries = 0 /\ verdict = FALSE /\ viaAdopt = FALSE

\* askAgain, fromDisk.ask: hosted meanwhile or gone from the disk ends the asking; else the check thread starts
Ask ==
  /\ asked /\ ask = "idle"
  /\ IF hosted \/ ~disk
       THEN asked' = FALSE /\ UNCHANGED <<ask, tries>>
       ELSE ask' = "checking" /\ tries' = (IF verdict /\ tries < 2 THEN tries + 1 ELSE tries) /\ UNCHANGED asked
  /\ UNCHANGED <<disk, hosted, took, adopt, slow, acts, removed, verdict, viaAdopt>>

\* checkLate in its thread, and its answer
Answer ==
  /\ ask = "checking"
  /\ \/ slow > 0 /\ slow' = slow - 1 /\ ask' = "idle" /\ UNCHANGED <<asked, verdict>>       \* out of time: asked again
     \/ /\ UNCHANGED slow
        /\ IF ~disk THEN ask' = "idle" /\ asked' = FALSE /\ UNCHANGED verdict               \* its files are gone: refused
           ELSE IF Good THEN ask' = "passed" /\ UNCHANGED <<asked, verdict>>
           ELSE ask' = "idle" /\ verdict' = TRUE /\ asked' = TextDecides
  /\ UNCHANGED <<disk, hosted, took, adopt, acts, removed, tries, viaAdopt>>

\* fromDisk.ask after its awaits: removed(), then host() and onHosted in one step
Host ==
  /\ ask = "passed" /\ ask' = "idle"
  /\ IF Recheck /\ ~disk THEN asked' = FALSE /\ UNCHANGED <<hosted, took>>
     ELSE hosted' = TRUE /\ took' = TRUE /\ asked' = FALSE
  /\ UNCHANGED <<disk, adopt, slow, acts, removed, tries, verdict, viaAdopt>>

\* adoptPackage up to its await: the trial on this thread passed and the package is written. `by`: the sweep or the owner's hand
Adopt(by) ==
  /\ adopt = "idle" /\ ~hosted /\ Good
  /\ \/ by = "sweep" /\ ~(SweepSkips /\ asked) /\ UNCHANGED acts
     \/ by = "owner" /\ acts > 0 /\ acts' = acts - 1
  /\ adopt' = "loading" /\ disk' = TRUE /\ removed' = FALSE
  /\ UNCHANGED <<hosted, took, asked, ask, slow, tries, verdict, viaAdopt>>

\* adoptPackage after its await: hosted, or the load ran out of time and the directory is moved aside
Adopted ==
  /\ adopt = "loading" /\ adopt' = "idle"
  /\ \/ /\ disk
        /\ hosted' = TRUE /\ viaAdopt' = asked
        /\ took' = (took \/ (AdoptTakesUp /\ asked))
        /\ asked' = (asked /\ ~AdoptTakesUp)
        /\ UNCHANGED <<disk, slow>>
     \/ /\ slow > 0 /\ slow' = slow - 1
        /\ disk' = (disk /\ KeepLate /\ asked)
        /\ UNCHANGED <<hosted, took, asked, viaAdopt>>
     \/ /\ ~disk /\ UNCHANGED <<disk, slow, hosted, took, asked, viaAdopt>>
  /\ UNCHANGED <<ask, acts, removed, tries, verdict>>

\* removeGame, by the owner's hand
Remove ==
  /\ acts > 0 /\ disk /\ acts' = acts - 1
  /\ disk' = FALSE /\ hosted' = FALSE /\ took' = FALSE /\ removed' = TRUE
  /\ UNCHANGED <<asked, ask, adopt, slow, tries, verdict, viaAdopt>>

Next == Ask \/ Answer \/ Host \/ Adopt("sweep") \/ Adopt("owner") \/ Adopted \/ Remove
Spec == Init /\ [][Next]_vars /\ WF_vars(Ask) /\ WF_vars(Answer) /\ WF_vars(Host) /\ WF_vars(Adopted)

TypeOK ==
  /\ {disk, hosted, took, asked, removed, verdict, viaAdopt} \subseteq BOOLEAN
  /\ ask \in {"idle", "checking", "passed"} /\ adopt \in {"idle", "loading"} /\ slow \in 0..Slow /\ acts \in 0..Acts /\ tries \in 0..2

\* no version whose check refuses it for what it is gets in, and it is not asked again after that
P1_NoBadGame == ~Good => ~hosted
P2_RefusedStaysRefused == tries = 0
\* what the owner removed is not served
P3_RemovedStaysOff == removed => ~hosted
\* a version that was off for time and is hosted now has been taken up
P4_TakenUp == (hosted /\ (asked \/ viaAdopt)) => took
\* only the owner takes an installed version off the disk
P6_NotLostForTime == [][(disk /\ asked /\ ~disk') => removed']_vars
\* a good version is hosted at last, or the owner took it off
P7_HostedAtLast == Good => <>(hosted \/ removed)

\* witnesses: each must fail
W_NeverHosted == ~hosted
W_NeverAdoptedLate == ~viaAdopt
W_NeverRemovedInACheck == ~(removed /\ ask = "passed")
W_NeverRefused == ~verdict
=============================================================================
