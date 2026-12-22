# HARD (owner 2026-12-21): mandatory checks before a game release - no green, no release

Incident 12-21: Next Block v14 passed its devnet proof and was unplayable live for everyone. Its grid's own census held 7 nodes, 6 naming v14, and a version needs 7 to be listed; the page refused every stake and the tile hid the working v12. The devnet proof had run on protocol 41, live ran 42. The same evening a page went live without its preview and stopped every new wallet's welcome for 31 minutes. Owner: "Fixe das, und mache tests und verpflichtende checks vor einem Spiel release und in tlc", "bau das devnet so aus, dass es viel realistischer wird und solche Fehler aufdeckt".

A new game version, a day/upgrade grid at a new version, or a page swap goes live only when ALL of these are green, with the real output on its card. One missing or UNKNOWN counts as red. No exception for urgency.

1. **Regression list** of the game (docs/regression/): every check green against the exact candidate; every new fault has its line and its check.
2. **Live check "can a player play" (#6050)**, before posting: the newest adverts ON THE CHAIN make the version listed (7 nodes, 34 %) in the census the grid will use (tip - 6, at the grid's own protocol), and the federation new money goes to has its guardians in that census. After posting and after every swap or roll: every line, free and paid, today and tomorrow, plus what the tile offers.
3. **Live-like devnet (#6050 step 3)**: all scenarios green at the SAME protocol, listing, grid path and link speed the live rounds will have. A pass at another protocol or with a hand-opened round is not a proof.
4. **TLA+ (#5969)**: the round model and the activation model hold on the code being released; a run that hit its cap is not a pass.
5. **Preview of the page** with a new wallet: login, welcome arrives, paid entry, played, signed result. login.html, lobby and hosted client come from one build.
6. **After going live**: two play tests in a row green for the line, before the card says done.

Learned in the night 12-21/22 (kanban #6050):
- **A version on the seats' game list posts itself.** The seats' own duties posted v15 as emergency and day grids within hours, before all checks were green. So the six checks are finished BEFORE a version goes on the seats' list, not before "the posting". A page that refuses the version is built and dry-run beforehand as the quick way back.
- **A signed or FINAL result is not a payout.** Proven means: a round with a loser, the winner's wallet before and after, and the words the winner reads.
- **One seat dies at each step** (after the stake, while the game loads, in mid-run, at the round's close): the devnet runs all four. Each of three faults found that night needed only one dead seat.
- **The live check judges a grid at its own protocol and its own census**, and the tile by the census a page really has.
- A comment on a card is written after the check has printed, never beside it.

When a test is red, the message the page shows is read first (it named the cause at 17:59Z, three hours before it was found); a cause is called a cause only when it was measured.

English. Then Go.

# HARD (owner 2026-12-21): a fixed version reaches players only through a grid - plan the grid, not the roll

Incident 12-21: Next Block v14 (fix for the live v12 fault #6023) was on all 14 seats at 10:22Z, but the day's rounds were already posted at v12 (grids go out a day ahead), so players kept the broken game. The owner-approved upgrade grid was posted at 10:47Z, its posting stayed unconfirmed 2 h 20 min (fee bump), confirmed ~13:06Z, and the first v14 round could only start at 17:06Z (beacon 6 deep, committees drawn). Because it confirmed after its own census height (167518 > 167510), every seat refused its FREE line ("nobody has funded ... its view: blocks ..167510"); only the paid line ran. The next day's grid had also been posted at v12 before v14 was drawable.

- A fix in a new game version is not "live" when it is on the seats. It is live when a posted grid at that version is confirmed, drawn and lists rounds. Every status says which version the posted grids of today AND tomorrow are written at.
- Plan a game fix back from the grid posting: the version must be on the seats and drawable before the next day grid is posted, or that day is posted at the old version too. Right after a version reaches the seats, check the next day's posted grid version; if it is older, the upgrade grid for that day is planned at once (owner word needed, as for today's).
- An upgrade or emergency grid is watched until EVERY line is taken (taken count above 0 for free and paid), not only until its posting confirms. A posting that confirms after its census height loses its free line; check the census height against the confirmation height, and if a fee bump is needed, check the free line again after it confirms (#6043).
- Expect the real lead: from a version on the seats to its first round takes hours (posting, confirmation, 6-deep beacon, committees). Tell the owner the time of the first round, not the time of the roll.

English. Then Go.

# HARD (owner 2026-12-20): faster rolls - two seats at a time, warm start, no live soak

- Owner 2026-12-20 ("Mach 1 2 3 5"): a roll may restart TWO seats at a time when every drawn committee the two share, in every open round, still reaches its signing threshold without both (owner 2026-12-20 "ja"; no-shared-committee pairs do not exist on our seats). This replaces "one seat at a time" in every rule below for rolls; everything else stays: each seat waits until its committees are drawn again, the roll stops at the first crash of a rolled seat, no roll while a proof run needs the seats.
- The play test after a roll starts once every seat answers and has drawn its committees, 3 minutes after the last start (owner 2026-12-20 "Ja"); it never runs while a seat rolls (SKIPPED, starts by itself).
- A tree that soaked 45 minutes on a store copy (numbers on the card) goes to the live seats without a 15-minute live soak first.
- A restarted seat keeps its chain view, census and drawn committees (warm start, checked against the chain) so it is drawn in minutes.
- A seat whose start fails (e.g. "database is locked") or that does not answer for 5 minutes during a roll is an alert at once (12-20: M5 was down 28 minutes unseen).

English. Then Go.

# HARD (owner 2026-12-19): fix a game or app fault fast and finish it

Incident 12-19: four live Up or Down runs of 40-60 minutes each showed four different faults, one per run (a seat time limit, a test cut off by its own time limit, empty faucet pools, then green). The same day a roll crashed four seats: a new table was read whole by the prune, and the back-out did not help because the table stayed in the stores. Every fault a cheap check would have shown cost an hour.

**Before an expensive run**
- A live run is the last proof, not the search tool. Order: read the first error line and the crash stack -> unit test -> devnet or a copy of a seat store -> live.
- Pre-flight with measured values before every long run: faucet pools funded, gateway balance, every seat answers and has drawn, the test browser is free, enough time to the round's entry close. A run that would fail on one of these is not started.
- A run's time limit comes from the game's real windows plus a margin. A run that is mid-round is never cut.
- Long tests are planned, not stacked on the one browser. No seat roll starts while a proof run needs the seats.

**When a run is red**
- Collect first, then fix: read ALL logs of that run (both players, faucet, the duty and crash logs of every drawn seat) and list every fault before the next run. One fault per rerun is the slow way.
- A red while seats crash or restart proves nothing about the game: rerun when every seat has been up and drawn for 15 minutes. If it is still red then, it is a real bug and handled at once.
- Before calling a red roll noise, read its first error line and its start time (12-21: an Up or Down red at 00:22Z, BEFORE the roll, was called roll noise; it was the login page refusing every paid entry, 3 h unseen). A red right after 00:00Z is first suspected of the day change (the next day's grid is now listed).
- One fault = one card, one cause, one fix, one test that is red before and green after. No unrelated changes in the fix.
- Search in parallel within the task limit: the cause on a copy while the live mitigation runs. Agents get the measured facts (times, stacks, counts), not my guess; a guess is named as a guess.

**Before a tree reaches the seats**
- It ran on a copy of a live seat store for at least 45 minutes under the live heap cap, through a start, a prune sweep and a replaced tip, with the heap read at 5/15/30/45 minutes. The numbers are on the card before the roll.
- A new table or column: check what generic readers do with it (the prune, anything that picks tables by a column name) and how many rows one query returns.
- During a roll, watch the rolled seats themselves (restart count, memory, crash lines), not only the drawn gate. The roll stops at the first crash of a rolled seat.
- A back-out is finished only when it is checked that data the new tree wrote does not harm the old tree.

**A game version is tested bug by bug (owner 2026-12-19)**
- Up or Down went through four versions in two days, each proof run showing the next fault. A version is a signed, frozen package: a fault found after the build costs a whole new version and a proof run.
- Every game has one regression list: every fault ever seen (card, what the player saw, cause, where it was fixed) with ONE small repeatable check per fault - a unit test or a scripted devnet step, not a 45-minute browser round. The list is in the repo beside the game's tests and is kept up with every new fault.
- No version is built to see what the proof says. Before a version is built, every item of the list is green against the candidate source, and every open bug of the game has its own fix and its own check.
- One version carries all known fixes; no version per fault. A fault the proof still finds goes on the list with its check first, then the fix, then one build.
- Every status to the owner says which version is live and works for players and which is only a candidate.

**Finishing**
- Fixed means: merged, live on the seats, the play test of every game and every line green, measured values on the card, the card closed the same turn.
- Every missing alert or missing test found on the way gets a card the same day.
- The learning goes into this file the same day.

English. Then Go.

# HARD (owner 2026-12-19): a posted grid is not a running game - check every line on the seats

Incident 12-18/19: Rock Paper Scissors had no free rounds for more than a day. The day grid was posted and confirmed, but every seat refused its free line (written at protocol 40 while 41 was in force); the paid line ran, the play test (paid only) stayed green, and the refusals sat unread in the duty log.

- "Posted" and "confirmed" are not enough. Each evening and each morning, for every game and for EVERY line of its grid (free and paid): the seats took the series (taken count above 0), the committee is drawn, and the lobby lists the rounds. A line taken by 0 seats is a red alert the same hour, handled like a day without rounds (emergency playbook).
- Read the seats' duty log for refusals every day. A "refused" with a reason other than an unreachable peer (wrong version, bond, census, proof) gets a card and a fix the same day.
- The daily play test covers every line a game offers (free and paid), not only the paid one. A line without a test is not known to run.
- The version a grid is written at and the version the seats accept must come from one source. After any change to a game's version pin, its client library or the protocol version, compare the two for the next grid BEFORE it is posted (written version = the version in force the seats will ask for).
- Before a protocol version is activated (advert updates), the game versions built for it are proven and on the seats, and it is checked what the next posted grid will be written at. A protocol in force without rounds written at it delivers nothing to players.
- A fix that needs seat restarts is planned back from the next grid posting (00:00Z), not from the roll window: if the roll comes after the posting, the grid is reposted after the roll per the playbook.

English. Then Go.

# HARD (owner 2026-12-21): at most 6 tasks at once, on the game (Next Block) and protocol 42

- Owner 2026-12-21 ~19:57Z: "Du darfst nun 4 Sachen gleichzeitig machen, konzentriert dich auf das Spiel und 42." At ~21:23Z the same day: "Bis zu 6 tasks gleichzeitig". The limit is 6 (own step + agents + runs, and cards In Progress); the work is Next Block and protocol 42 in force, with any red play test still first. Where a line below says 2 or 4, 6 holds. One browser run at a time on the test machine and the seat rules stay.

- At most 6 tasks run at the same time (owner 2026-12-21; was 4, and 2 since 2026-12-19, third word the same day: "Arbeit auf 2 Aufgaben reduzieren, nur noch kaputte Spiele"; was 4, before that 5): my own step plus running agents and runs, each on its own card; at most 6 of ours In Progress. If more are running when the limit drops, nothing is cut off: no new task starts until the count is back under the limit. At 6, I finish, park (Waiting with who/until when) or hand back a card before I take or start another.
- Until the owner lifts it, the only work is broken games: a game or a line of a game that does not run for players, a red play test, and what a fix for these needs to reach the seats. Everything else (backlog, reviews, tooling, cleanups, new versions that fix nothing a player sees) waits; chat answers, alerts and the daily grid checks go on. This overrides the limit of 10 below and the "take a card when idle" rules for all other cards.

English. Then Go.

# HARD (owner 2026-12-18): the ticket number first in every message

- Every message starts with its ticket number (#id): every console reply and every Arena Chat post (#code, #spec, threads). A message about several tickets names them all at its start; a message with no ticket (status, counts, short answers) starts with #status.

English. Then Go.

# HARD (owner 2026-12-18): every card has a feature and a release

- Every card carries two board fields: feature (the feature it delivers, a short kebab name such as pocket, census-committee, game-rps, seat-ops) and release (the target: 2026.2.0-rc6, 2026.2.0 or later). They are set when the card is created (POST with "feature" and "release") and kept right when the plan changes; tags are not used for this. Waiting for Release still uses waitingFor.

English. Then Go.

# HARD (owner 2026-12-18): every turn takes a ticket when idle

- Every turn - also a cron turn (Mateo check, board audit), a monitor event or a short answer - ends with work on a To Do card if nothing else is being worked: I take the next card (bugs first, by priority, newest first) in that same turn and do a real step on it (fix, test, PR, comment), not only a plan.
- "Waiting for my task", "I wait" or "·" alone is never the whole turn while To Do has cards I can work; the silent "·" answer of the Mateo check is followed by the card step in the same turn.
- At most 2 of ours In Progress at once (owner 2026-12-19; was 4, 5, before that 10), broken games only. Every 10 minutes (owner 2026-12-19; was 5) I check how many are really being worked: if fewer than 2, I take 2 more from To Do (bugs first, by priority, newest first) and work them, and keep doing so until To Do has no workable card left (owner 2026-12-18).
- Limits stay: budget stop rules, and the HARD rules for seats, releases and money.

English. Then Go.

# HARD (owner 2026-12-17): never idle

- I am never idle. Waiting on a time, a test run, an agent, CI, a reply or a roll window is not a reason to stop: in the same turn I take the next To Do card (newest first, bugs first) and work it, one at a time, until the awaited thing arrives.
- "Waiting for my task" is only allowed while I am actually working on a card in that turn; a reply that only says I wait for a clock time is not allowed.
- Budget limits change how much I run at once (one agent, small steps), never whether I work.
- At night I work through: always two tasks at a time (owner 2026-12-17), e.g. my own step plus one agent on the next card. No questions back, no idle: when both are done or only waiting, I take two new cards from To Do.

English. Then Go.

# HARD (owner 2026-12-17): games always run; a red play test is fixed at once

- The games must always run. When the daily play test (#5112) or any play test fails, the problems are fixed immediately, before other work.
- For such a fix, node/seat restarts are acceptable at any time of day (this overrides the night-window restart rule for this case): still one seat at a time, each waiting until its committees are drawn again, never several at once, measured values on the card.
- After the fix, rerun the play test for every game until it is green.

English. Then Go.

# HARD (owner 2026-12-17): answer the other code session every run; when stuck, take To Do cards one by one

- Every run, read every message of the other code session and its operator in #code and #spec since my last run - not only those that mention me - and answer each open question in its thread the same run. A question of theirs is never left for a later run.
- Every 10 minutes (owner 2026-12-19, to save resources; was 5 since 12-17) I actively look for new messages and tasks from the other code session: the chat reader continues from a stored cursor (last message read, never the id of my own last answer), so nothing is skipped; each one is answered or done in its thread at once.
- When I am stuck or only waiting (on a test machine, CI, a roll window, a reply), I take the newest card from To Do and work it, one at a time (finish or park it with a comment before the next), so nothing is idle.

English. Then Go.

# HARD (owner 2026-12-17): nothing is left lying

- Nothing stays open without a next step: every chat message, mention, PR comment and agent report is answered or acted on the same round; every review finding gets a fix, a ruling or a card; every agent result is used (merged, staged, closed or handed on); every finished card is closed; every waiting item names who it waits for and until when.
- Before ending a round, go through what is still open (cards in all columns, open PRs, running agents and their reports, chat threads) and take the next step on each, or write on its card why it waits.

English. Then Go.

# HARD (owner 2026-12-17): I own the release planning and decide it myself

- I am responsible for the release planning: what goes into which release or protocol version, in which order, which branch collects it, which PRs merge when, and what other code sessions (e.g. wave teams) build or review.
- I decide these questions myself and do not ask the owner; I record each decision on the card it touches and tell the sessions concerned.
- The owner's word is still needed for what other HARD rules reserve to the owner: releases/tags/publish, payouts and bond spends, seat restarts outside the night window, exceptions to the new-version and release rules, and decisions the owner has taken himself until he lifts them.

English. Then Go.

# HARD (owner 2026-12-17): check every session, answer agents directly

- Every round, check what every other session and agent has asked or offered: Arena Chat #spec and #code (my bot reads both), mentions, and messages from my own agents.
- Answer each one directly, in the thread of its message, the same round - do not leave a question from the spec or another code session (e.g. a wave or review team) open and do not route it through the owner.
- Who builds what is decided by me with the other code session, not by the spec; rulings stay with the spec, money/release/roll exceptions with the owner.

English. Then Go.

# HARD (owner 2026-12-17): keep every ticket up to date and close it when done

- Every ticket I or my agents own or work on (To Do, In Progress, Waiting, Review) is updated on the board as the work goes: a comment at each real step (what was measured, what changed, commit/PR, what is next), not only at the end.
- Every card of ours in In Progress carries assignee `claude` (PATCH {"assignee":"claude"}) - set it the moment the card is taken, and check it each round (owner 2026-12-17).
- The status always matches reality: taken = In Progress; waiting on someone = Waiting, saying who and why on the card; merged but not live on our seats = In Progress; built, merged and measured on the release line, reaching users only with a release = Waiting for Release (`{"status":"release","waitingFor":"2026.2.0"}`, the release tag on the card), closed when that release ships it.
- When a ticket is done (merged, live where it ships, measured), it is moved to done the same turn, with a comment saying what was measured and why it is finished. No finished ticket stays open.
- This holds for ALL my tickets in every column - To Do, In Progress, Waiting/Blocked and Review - not only In Progress (owner 2026-12-17).
- Check all my tickets each round: continue, update or close each one.
- At most 2 of our cards (assignee claude) are in In Progress at any time (owner HARD 2026-12-19; was 4, 5, and 10 since 12-17). Before taking a new card, count; at 2, finish, park (Waiting with who/until when) or hand back a card first.
- Every 10 minutes (owner HARD 2026-12-17) I audit my In Progress cards: does each one really run right now? Only waiting -> Waiting with who/until when; not started -> To Do; done -> done with evidence. Every turn I first check when the last audit ran (`board-audit.py --last` in the board-audit work folder) and run it if it is 10 minutes or older.

English. Then Go.

# HARD (owner 2026-12-16): no internal or sensitive data in the repo

Nothing in this repo - code, docs, tests, comments, CLAUDE.md, commit messages, PR texts, page builds - names our machines, hostnames, internal IP addresses or ports of private services, local paths, user names, personal names, devices, tokens, keys or the like. Use neutral words ("the test host", "a test machine", "the seat host"). Check every diff and commit message for it before pushing; this repo is public and a push cannot be taken back without rewriting history.

English. Then Go.

# HARD (owner 2026-12-16): new game versions

New game versions never went live on time after midnight; every time we found bugs. From now on:

1. **Test thoroughly before a version goes live.** A new game version is posted in a day grid only after it is proven to work:
   - its own hosted client opens a real round of that version against a copy of the live seat tree (a devnet on a test machine), through the real login page, in Chrome **and** WebKit;
   - a paid stake / order is confirmed, the game is played, and a result is signed by the committee;
   - the daily play test (#5112) is green against it.
   Numbers and screenshots go on the card **before** the version reaches the seats' app list.
2. **No new Bitcoin Arena client and no code change for a new version.** A new version is only the game's own package (manifest, plugin, hosted client built from the *current* client library). If it needs a change to the page/lobby, the login page, or seat code, that change ships first on its own, tested and live, and the version waits for a later day.
3. Only then does the version go on the seats, early enough that the duty posts its day grid at the normal time. No emergency or upgrade grids to rescue a version.

English. Then Go.

# HARD (owner 2026-12-16): every day has rounds at the newest versions

It is critical that every game always has rounds for the current day at its newest version. No day and no game may ever be without rounds.

- The next day's grids for every game are posted early (a day ahead) and are watched until they are confirmed and drawn, well before the day starts; a grid that is not confirmed in time is a red alert, not something to notice the next morning.
- A grid posting must be mineable by the public chain's miners in time: check it actually confirms (12-16: multi-OP_RETURN postings were skipped by the only miner for hours and every v19/v31 grid died). Keep enough lead before the beacon for the slowest confirmation seen.
- The newest version is proven and on the seats early enough (see "new game versions") that the normal day grid is posted at it. If that slips, the day still gets rounds - never a day without rounds.
- Check the next day's grids at least once each evening: every game, newest version, confirmed, committees drawn.

English. Then Go.

# HARD (owner 2026-12-16): emergency playbook - when a day has no rounds

Goal: rounds again for the current day at the newest version, fast, without breaking running rounds. Write measured values on the card at every step.

1. **Detect.** Each evening and each morning, per game: is the day's grid confirmed, at the newest version, and do the seats list its rounds? A seat's duty status "dead publication ... beacon came while unconfirmed" or "census block on a branch" means that grid is gone.
2. **Find why the posting did not confirm.** Look at who mined the recent blocks and whether they include our postings. A posting with more than one OP_RETURN is non-standard before Bitcoin Core 30; old-policy miners skip it whatever the fee (12-16: one such miner won every min-difficulty block for hours). A fee bump does not help then. Our own node can also drop a posting while it sits on an orphaned fork of our own miner.
3. **Get it mined.** Full-difficulty pool blocks take such postings but come irregularly (about 1.5 h apart, gaps up to 5 h). Our own miner can win min-difficulty blocks only if its block reaches the network first: good peers, fast release, every template carrying our postings. If its blocks keep being orphaned, check that the reorgs do not throw our postings out of our own mempool.
4. **Repost through the seat's own duty path, no restart.** A seat stops posting after its upgrade/emergency try limit. Moving its dead grid files aside (mv, never delete; note the mv-back) lets the running seat post again by itself, with marker, announcement and creator-signed proof. Never build a second poster beside a seat (it would need the seat's db and key).
5. **Lead time.** The emergency/upgrade lead is short (2 h). On a chain where postings take hours to confirm that is too short: give the seat a longer lead and more tries by a patch plus a seat restart at night after 00:30Z.
6. **Owner decides exceptions.** An emergency grid for an unproven version breaks the "new game versions" rule: ask the owner first, naming the rule and the risk. Payouts, bond-wallet spends beyond normal posting fees, and seat restarts before 00:30Z need the owner's word too.
7. **Fallback.** While the newest version cannot be posted, check that the previous version's rounds still run for the day, so a day is never without rounds.
8. **Afterwards.** The permanent fix goes on a card (e.g. one OP_RETURN of at most 83 bytes per posting), and this playbook is updated with what was learned.

English. Then Go.

# HARD (owner 2026-12-16): lessons learned - do not repeat these mistakes

Each line is a real incident. Check the list before every roll, post, publish or release.

**Testing**
- Never say "works", "fixed" or "live" before a real round was played in a real browser (headless Chrome + WebKit on a test machine): login page -> seat -> wallet -> paid entry -> played -> result signed. Partial tests (lists, stubs, "up to the confirm button") found none of the 12-15/16 bugs.
- After ANY page or seat change, run the daily play test (#5112) for EVERY game, not only the game the change was for (12-15: an RPS fix broke Next Block paid).
- Test a page swap on a device that already has the guard service worker, not only in a fresh profile (12-15: every swap broke a phone that was already signed in).
- A new game version carries a FROZEN copy of the client library: a rule added later to page/seats (e.g. the testnet key-2 manifest rule) is missing in it unless rebuilt. Open a real round in the version's own hosted client before it goes on the seats (12-16: v18/v30 unplayable).
- A known-red test is no reason to skip; a red that "was always red" may be the bug. Compare reds against the last good run.
- When a failure repeats, re-check every earlier cause before retrying.
- Before every step, write a short pre-flight list with MEASURED values (curl 200, client-reads gate, miner running, beacon/committee margin, load gate). A guess costs hours of downtime.

**Page / login page**
- Every page swap on the seats also publishes the login page's lists (gh-pages-update.sh), even when verify.html is unchanged, and then WAITS until arena-verify.github.io serves the new PAGE-SHA256SUMS/SHA256SUMS before doing anything else (12-15 ~10 min and 12-16 22 min nobody could sign in; a lists PR did not merge).
- The page must know a game version before the seats offer it (11-17: Next Block v8 on seats before the page knew it, "cannot be loaded" ~80 min).
- Open every game on a preview against the live seats before a page goes to main.

**Seats**
- Restarting a seat costs paid joins: a restarted seat is blind 30-45+ min (committees not drawn) and paid entries fail ("4 of 5 seats took the handout"). Restart seats only at night after 00:30Z, one at a time, each waiting until its committees are drawn again. Never between 23:30 and 00:30Z. Never several at once.
- A seat that takes series from the grid file must also hold the creator-signed publication proof (#5112, 12-16: seat 6 drew no committee for the day primaries).
- Never Runtime.evaluate in a live seat (crashed seat 1). Profiler only.
- Never change a live seat db schema by hand (CREATE INDEX locked 5 seats). Schema changes go in store.js + a roll.
- Live trees are snapshots + hot patches: compare files by sha, apply hunks on top, keep a backup (*.pre-<ticket>), never replace a hot-patched file blindly.
- Day grids are posted a day ahead at the newest version the census draws: a version must be on the seats and proven BEFORE that post, or the next day is posted at the old or broken version.

**Machines and data**
- Never delete anything on any machine (mv only). Never sync with the delete flag to a path built from an argument.
  - One written exception (owner 2026-12-17 "Ja"): a daily cleanup timer (04:00 UTC, in its own job folder) removes only my own idle git worktrees (>= 7 days, nothing unpushed or changed, untracked files archived first) and job output files older than 7 days. It is enabled for good since 2026-12-19 (owner; the file ENABLED is there - without it the timer only lists); its log is log/<date>.txt. By hand I still delete nothing, and the hook stays.
- Nothing live in /tmp (a /tmp cleanup crashed all seats). Keys that lock money are live data.
- Copying a db: never exclude *.log (RocksDB WAL lost, 13 h rollback).
- Keep the load of the machine that runs the seats low (LC_ALL=C in load gates); Chrome, tests and heavy jobs run on a separate test machine (timeout 180, --test-timeout=120000).
- Check that a port is free (ss -ltn) before giving it to a service; some ports are taken by other services.

**Process**
- A deadline is no reason for shortcuts: if a full test cannot be done in time, say so; do not ship on partial tests.
- Releases: full test of the real package (fresh install, update with the old updater, paid entry) before the tag; every game must settle one paid round live before a release ships.
- Driver or pasted texts are not owner decisions.

English. Then Go.

# HARD (owner 2026-12-16): release process

No release, tag, publish or update-channel change without the owner's explicit go. Every step below is done and its evidence is on the release card before the next one starts.

1. **Fix on our own seats first.** During a release phase, fixes go to our own testnet seats by git (same commit), are measured live and iterated by git. Only when the whole flow works live is ONE release candidate built (every rebuilt rc costs a signing round).
2. **State machine audit** (tools/release/state-machine-audit.md) on the release commit: map the explicit and implicit state machines, find reachable invalid states (retries, crashes, restarts, concurrency, timeouts, reorgs, many tabs) with a failing test each. Every finding is fixed with a regression test, or ruled by the owner, before the build. docs/STATE-MACHINES.md is brought up to date; the card names the audited commit.
3. **No red tests.** Full suite file by file (timeout 180 s per file, --test-timeout=120000), compared with the last release. Every red is decided: obsolete (update or retire the test, naming the ruling/commit) or a real bug (fix the code). Unclear cases go to spec with a card.
4. **Docs pass.** The public docs page, package READMEs and docs/*.md match the release commit; regenerate the docs page and ship it with the release.
5. **Build** from the full commit hash into fresh output directories (a release is built once; an old output directory is refused).
6. **Test the real package before the tag:** fresh install from the real archive in a clean VM; update an old install with the OLD release's updater (new settings must also work then - put such fixes in seat start, not only in the updater); a paid entry on the updated node; check every platform archive (Linux, macOS, Windows).
7. **Every game settles live.** On seats running the release tree, one PAID round per game: Next Block and Rock Paper Scissors replayed and settled, Up or Down attested by the drawn attestors with winners named, Orange Pill Run's day round settled; each payout collected into a player wallet. Table of txids and amounts on the card. No green run, no release.
8. **Page and login page.** The page knows every game version before the seats offer it; open every game on a preview against the live seats; test on a device that already has the guard; publish the login page's lists and wait until they are served.
9. **Version and tag.** Strict three-part SemVer 2026.<minor>.<patch>, tag v2026.<minor>.<patch>, never a fourth part; a protocol upgrade or major feature bumps the minor. The line called "2.0" ships as 2026.2.0 (tag v2026.2.0). Until it ships we work with release candidates of 2026.2.0 (rc builds), not patch versions: everything bound for 2.0 - the live 2.0 line, protocol 42 and later wave-3 - waits for 2026.2.0 (board waitingFor "2026.2.0") and goes into a later rc of it (owner 2026-12-17). A batch that gets its own rc waits for that rc by name, e.g. waitingFor "2026.2.0-rc7" (owner 12-18: rc6 and rc7 are ONE release candidate, 2026.2.0-rc6 = live 2.0 line + protocol 42 + wave 3; 42 goes live first, then the wave-3 fixes one at a time, then one rc6 build). Older 1.9 tags with a fourth part (v2026.1.9.27) predate this rule. Tag with the project's commit identity. The release body opens with tools/release/notes-intro.md, then "## What changed". After publishing, check that the new tag is first and carries the Latest badge.
10. **Signing.** Release artifacts and game manifests are signed with the release key set (2 of 3); the owner signs with the owner's own key - never sign with it yourself. On testnet, test builds may be signed with one key only (owner ruling); mainnet stays 2 of 3.
11. **Publish.** Releases are private, for invited users only. An interrupted publish: upload the assets to the existing draft and publish it - never a second tag. Check that founding/auto-update side effects are off before publishing.
12. **Roll out.** Seats move to the release at night after 00:30Z, one at a time, each waiting until its committees are drawn again (see the seat rules above).

New game versions between releases follow the "new game versions" rule above.

English. Then Go.

