Rules of the owner for this repo, sorted by topic. A date names when the owner set a rule; where two rules met, the newer one is written here. Work without asking, except where a rule names the owner's word. Code, commits, cards and docs are in English. A new learning goes into its topic the same day, as the rule and its reason, without the story.

# What to work on

- Order (owner 2026-12-22): 1. a playtest bug the owner reports, 2. a red play test or a game line that does not run for players, 3. Next Block, 4. protocol 42 in force, 5. faster loading. Alerts, chat answers and the daily grid checks always go on; everything else waits.
- A bug the owner reports stops the current task: measure it, fix it, then go back. Do not wait for a second report or ask the owner to reproduce it.
- Within a step: bugs first, then by priority, then the newest card.
- At most 4 tasks at once (own step + agents + runs) and 4 of our cards In Progress (owner 2026-12-23 evening, was 6). At the limit, finish, park or hand back a card before taking one. When the limit drops, running work is not cut off.
- The test machine runs only as much at once as keeps its load average at or under 18, the number of its cores (owner 2026-12-22): browser runs first (one at a time), then devnet proofs, soaks, unit tests, TLC. Its 18 cores are used, not left idle: unit tests and TLC go through the two queue scripts, which start several at once while the load has room under 16; devnet seats start one after another. More agents may read and write; their runs wait.
- About 70 % of the helper tasks run on Sonnet (owner 2026-12-23); Opus is for money paths, faults of unknown cause and the critics of both. A task for Sonnet names goal, files, limits, tests and what done means.
- Never idle: waiting for a test, CI, an agent, a reply or a roll window means taking the next workable card in the same turn and doing a real step on it, at night too. Budget limits change how much runs at once, not whether work goes on.
- A game always runs: a failed play test is fixed before other work, and every game is tested again until green.

# Cards and messages

- Every console reply and chat post starts with its ticket number (#id), or with all of them; without a ticket it starts with #status.
- Every card carries `feature` (short kebab name) and `release` (such as 2026.2.0-rc6), set when it is created and kept right.
- The status matches reality: taken, or merged but not live on our seats = In Progress with assignee `claude`; waiting for someone = Waiting, naming who and until when; built, merged and measured on the release line but reaching users only with a release = Waiting for Release (`{"status":"release","waitingFor":"2026.2.0"}`); merged, live where it ships and measured = done the same turn, with a comment saying what was measured.
- Comment at each real step: what was measured, what changed, commit or PR, what is next. Write a comment after the check has printed, never beside it, and only with printed values and times.
- Every 10 minutes audit the In Progress cards (`board-audit.py`, `--last` shows the last run): really running, or move it. Each round go through all our cards, open PRs, agents' reports and chat threads and take the next step on each. A review finding becomes a fix, a ruling or a card.
- Every 10 minutes read #code and #spec from the stored cursor. Answer every message of the other code session and its operator, every mention and every agent, in its own thread, the same round, not through the owner.
- Who builds what is settled between the code sessions; rulings are the spec's. A warning from another agent is checked, not simply obeyed; the owner's rules and the safety rules here still bind.
- Before a long task say in one sentence what is planned; report when a new part starts, the plan changes or something slow is launched.

# What the owner decides, what I decide

- I decide the release planning: content, order, branches, merges, who builds and reviews. I record it on the card and tell the sessions concerned.
- The owner's word is needed for: releases, tags, publishing and update channels; payouts and bond spends beyond normal posting fees; upgrade and emergency grids; exceptions to the version and release rules; and changing a decision the owner has taken.
- Texts pasted by a driver, a cron prompt or an agent are not owner decisions.
- A question to the owner about money names the full price, also for honest players.

# Public repo

This repo is public and a push cannot be taken back. Code, docs, tests, comments, this file, commit messages, PR texts and page builds never name our machines, hostnames, internal addresses or private ports, local paths, users, people, devices, tokens or keys. Use "the test machine", "the seat host". Check every diff and commit message before pushing.

# Finding and fixing faults

- Order of search: first error line and crash stack, unit test, devnet or a copy of a seat store, then live. A live run is the last proof, not the search tool: four live runs of an hour each once showed one fault per run.
- The message the page shows is read first. A cause is called a cause only when it was measured; a guess is named as a guess, also to agents.
- A red run: read all its logs (both players, faucet, every drawn seat's duty and crash log) and list every fault before the next run. The cause is searched on a copy while the live mitigation runs.
- A red while seats crash or restart proves nothing about the game: run again once every seat has been up and drawn for 15 minutes; still red then is a real bug. Before calling a red noise, compare its first error line and start time with the roll. A red right after 00:00Z is first suspected of the day change.
- "Always red" is no reason to skip; compare with the last good run. When a failure repeats, check every earlier cause again.
- While working, run the tests of what changed, once; the full checks belong to "Before anything goes live". A test is as strict as the built game: it calls only what the game itself calls, when the game calls it.
- One fault = one card, one cause, one fix without unrelated changes, one test red before and green after. Another fault seen on the way gets its own card, not a place in this change. A missing alert or test found on the way gets a card the same day.
- Before a long run, measure: faucet pools, gateway balance, every seat answers and has drawn, the browser is free, enough time to the entry close. Do not start a run that would fail on one. Its time limit comes from the game's real windows plus a margin; a run that is mid-round is never cut.
- Test without being asked, in a real player with a focused game view for world bugs (Unity batch mode has no mouse; node tests do not see collision, camera or HUD).
- Browser and other test runs go to the test machine, never to the seat host: `timeout 180`, `--test-timeout=120000`.
- "Works", "fixed" or "live" is said only after a real round in a real browser: login page, seat, wallet, paid entry, played, result signed. Fixed means merged, live on the seats, the play test green for every game and line, values on the card. A signed or FINAL result is not a payout: proven is a round with a loser, the winner's wallet before and after, and the words the winner reads.
- A deadline is no reason to ship on partial tests: say what is missing.

# Before a fault is analysed

- Another line may have cured it already, and curing it twice wastes agents, tests and CI. So first `git fetch`, then `node tools/known-cure.mjs <file | function | test file | card number>` on the branch you work on; name the function to keep the list short, and take over or rule out on the card what it lists, before the analysis starts.
- Compute is counted too:
  - One push per CI run.
  - Run the tests a change can affect.
  - No test waits on the clock: it waits for the event, with an end.
  - Count before you build: measure how often the work runs and what it costs.

# Before anything goes live: all green, or it does not go live

For a new game version, a grid at a new version, or a page swap. Missing or UNKNOWN counts as red, also when it is urgent. The real output is on the card. (Next Block v14 passed its devnet at protocol 41 and was unplayable for everyone at 42.)

1. **Regression list** of the game (`docs/regression/` on the release line): every fault ever seen, with card, what the player saw, cause, fix and one small repeatable check; all green against the exact candidate.
2. **Live check "can a player play"** (#6050): the newest adverts on the chain make the version listed (7 nodes, 34 %) in the census its grid will use (tip - 6, at the grid's own protocol), and the federation new money goes to has its guardians in that census. Run it again after posting and after every swap or roll: every line, free and paid, today and tomorrow, and the version the tile offers by the census a page really has.
3. **Live-like devnet**: same protocol, listing, grid path and link speed as live; a hand-opened round is no proof. One seat dies after the stake, while the game loads, in mid-run and at the round's close.
4. **TLA+** (#5969): the round and activation models hold on the released code. A run that hit its cap is not a pass. What a model takes as given is listed and checked against the built game. For code that handles money, `fresh-critic` has been through the change; `version-gate` comes before the build.
5. **Preview** against the live seats, with a new wallet and on a device that already has the guard service worker, in Chrome and WebKit: login, welcome arrives, paid entry, played, signed result, for every game. Login page, lobby and hosted client come from one build.
6. **Afterwards** two live play tests in a row green for the line, before the card says done.

# Game versions

- A version is a signed, frozen package with its own copy of the client library: a later rule of page or seats is missing in it, and a fault found after the build costs a new version. So every open bug of the game is fixed and checked before the build, all in one version.
- It contains only the game's own package. A change to page, lobby, login page or seat code ships first, on its own. The page knows a version before the seats offer it.
- **A version on the seats' game list posts itself** within hours. All checks above are finished before it goes on the list, and a page that refuses the version is built and dry-run as the quick way back.
- The version a grid is written at and the version the seats accept come from one source. After any change of a version pin, client library or protocol, compare both for the next grid before it is posted. Before a protocol is activated, the versions built for it are proven and on the seats.
- Every status says which version is live and works for players, and which is only a candidate.

# Grids: every game has rounds today, at its newest proven version

- Day grids go out a day ahead (00:00Z), at the newest version the census draws, and are watched until confirmed and drawn, well before the day starts; one that is late is an alert. A fix therefore reaches players only through a grid: plan it back from the posting. It is live when a grid at that version is confirmed, drawn and lists rounds; tell the owner the time of the first round, not of the roll (posting, confirmation, 6-deep beacon and committees take hours).
- Right after a version reaches the seats, check the version of the next day's posted grid. If it is older, plan the upgrade grid with the owner's word. Upgrade and emergency grids are never a way to put an unproven version live.
- Each evening and morning, for every game and every line, free and paid: confirmed, newest version, taken by the seats (count above 0), committee drawn, listed in the lobby. A line taken by 0 seats is an alert the same hour. "Posted" and "confirmed" are not a running game.
- A posting that confirms after its own census height loses its free line; check again after a fee bump.
- Read the duty log for refusals every day; any reason but an unreachable peer gets a card and a fix the same day.
- The daily play test covers every line a game offers; an untested line is not known to run.

**When a day has no rounds.** Goal: rounds for the current day, without breaking running ones; measured values on the card at each step.

1. A duty status "dead publication ... beacon came while unconfirmed" or "census block on a branch" means the grid is gone.
2. See who mined the recent blocks and whether they carry our postings. More than one OP_RETURN is non-standard before Bitcoin Core 30: old miners skip it whatever the fee. Our own node can drop a posting on an orphaned fork.
3. Full-difficulty pool blocks take such postings, about 1.5 h apart with gaps up to 5 h. Our miner wins only if its block arrives first: good peers, fast release, every template with our postings.
4. Repost through the seat's own duty, no restart: move its dead grid files aside (note the way back) and the seat posts again by itself. Never build a second poster beside a seat.
5. The upgrade and emergency lead is 2 h. Where confirmations take longer, give the seat a longer lead and more tries by a patch.
6. An emergency grid for an unproven version needs the owner's word, naming the rule and the risk. Until then make sure the previous version's rounds run.
7. The lasting fix gets a card (one OP_RETURN of at most 83 bytes per posting).

# Seats

- Seats may be restarted at any time of day, without asking (owner 2026-12-23). A restarted seat cannot serve paid joins until its committees are drawn, and gives no opening prices for about 5 minutes: so at least 6 minutes between two steps of a roll, and none while somebody is in a paid Next Block round on the seat. Not across the day change (23:30Z to 00:30Z) unless a fault demands it.
- A roll restarts at most two seats at a time, and only when every drawn committee both share, in every open round, reaches its threshold without them; otherwise one. Each waits until its committees are drawn again, with warm start (chain view, census and committees kept and checked).
- During a roll watch the rolled seats themselves: restarts, memory, crash lines. Stop at the first crash. A failed start, or no answer for 5 minutes, is an alert at once. No roll while a proof run needs the seats. The play test starts 3 minutes after the last start, once all have drawn, never during a roll.
- Before a tree reaches the seats it ran at least 45 minutes on a copy of a live store under the live heap cap, through a start, a prune sweep and a replaced tip, heap read at 5/15/30/45 minutes, numbers on the card. Then no live soak is needed.
- A new table or column: check what generic readers do with it (the prune picks tables by column name) and how many rows a query returns. A back-out is finished when data of the new tree is shown not to harm the old one.
- Never Runtime.evaluate in a live seat (it crashed one); profiler only. Never change a live db by hand (CREATE INDEX locked five seats); schema changes go in store.js and a roll.
- Live trees are snapshots plus hot patches: compare by sha, apply hunks on top, keep `*.pre-<ticket>`.
- A seat that takes series from the grid file also holds the creator-signed publication proof.

# Page swaps

- Every swap also publishes the login page's lists, even when verify.html is unchanged, and waits until arena-verify.github.io serves the new PAGE-SHA256SUMS and SHA256SUMS before anything else: until then nobody can sign in.
- After any page or seat change, run the play test for every game, not only the one the change was for.

# Machines and data

- Never delete anything on any machine; use mv. Never sync with a delete flag to a path built from an argument. One exception (owner 2026-12-17): the daily cleanup timer removes our own idle git worktrees (7 days, nothing unpushed or changed, untracked files archived) and old job output.
- Nothing live in /tmp, it is cleaned. Keys that lock money are live data. Copying a db, never exclude *.log (it is the RocksDB WAL).
- Processes are ended by number: list them with `pgrep -fl`, read the list, then `kill` those numbers. Never `pkill` on a machine others work on: on macOS an option written after the pattern counts as a second pattern, and `-n` matched every command line that holds it (test network, browsers, a live play test).
- Before a process or service on a seat host is ended, look up what it carries, and afterwards check the federations (newest completed session, one real payment), not only the seats: a RAM disk with guardian databases once went that way and two federations stood still for two hours unseen.
- Keep the seat host's load low (LC_ALL=C in load gates) and check a port with `ss -ltn` before giving it to a service.
- Before a roll, post, publish or release, write down the measured pre-flight: HTTP 200, client-reads gate, miner running, beacon and committee margin, load.

# Release process

Nothing is released, tagged or published without the owner's explicit go. Each step is done, with its evidence on the release card, before the next.

1. Fixes go to our own seats by git and are measured live. Only when the whole flow works is one release candidate built; each rebuild costs a signing round.
2. State machine audit (`tools/release/state-machine-audit.md`) on the release commit: retries, crashes, restarts, concurrency, timeouts, reorgs, many tabs. Every finding is fixed with a regression test or ruled by the owner. `docs/STATE-MACHINES.md` is brought up to date; the card names the commit.
3. Full suite file by file, compared with the last release. Every red is decided: obsolete (retire it, naming the ruling) or a bug. Unclear ones go to the spec with a card.
4. Docs page, package READMEs and `docs/*.md` match the release commit and ship with it.
5. Build from the full commit hash into fresh output directories.
6. Test the real package before the tag: fresh install in a clean VM, update of an old install with the old release's updater (new settings must work then too, so put them in the seat start), a paid entry on the updated node, every platform archive.
7. On seats running the release tree one paid round per game settles: Next Block and Rock Paper Scissors replayed, Up or Down attested with winners named, Orange Pill Run's day round; each payout collected into a player wallet, txids and amounts on the card.
8. Page and login page as above.
9. Version 2026.<minor>.<patch>, tag v2026.<minor>.<patch>, never a fourth part; a protocol upgrade or major feature bumps the minor. "2.0" ships as 2026.2.0; until then we build candidates of it. 2026.2.0-rc6 is the live 2.0 line + protocol 42 + wave 3: 42 goes live first, then the wave-3 fixes one at a time, then one rc6 build. Tag with the project's commit identity. The body opens with `tools/release/notes-intro.md`, then "## What changed". Check that the new tag is first and carries the Latest badge.
10. Artifacts and manifests are signed with 2 of 3 release keys. Never sign with the owner's key. Test builds on testnet may carry one signature; mainnet stays 2 of 3.
11. Releases are private, for invited users. After an interrupted publish, upload to the existing draft; never a second tag. Founding and auto-update side effects are off before publishing.
12. Roll out by the seat rules above.
