#!/usr/bin/env bash
# Rebuild the Arena wasm lock client with whole-msat e-cash (2026-10-01: "we want 1 sat = 1 sat").
set -euxo pipefail
# WHERE: the test host's /srv/arena by default; ARENA_LOCK_BUILD and ARENA_FORK_DIR move it (the test host: a whole
# wasm build of the fork is a job that takes the test host past load 12)
B=${ARENA_LOCK_BUILD:-/srv/arena/lockclient-build}
FORK=${ARENA_FORK_DIR:-/srv/arena/fedimint-fork}
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) WASI_PLAT=arm64-macos; WB_PLAT=aarch64-apple-darwin; SEDI=(sed -i '') ;;
  *) WASI_PLAT=x86_64-linux; WB_PLAT=x86_64-unknown-linux-musl; SEDI=(sed -i) ;;
esac
mkdir -p $B
# THE SOURCES ARE THIS SCRIPT'S OWN DIRECTORY (2026-10-04): the crate and the patches next to it, not a fixed old
# checkout - before, every run re-linked the crate to /srv/arena/blwp-build-a535 and built that tree's lib.rs.
HERE=${ARENA_LOCK_CLIENT_DIR:-$(cd "$(dirname "$0")" && pwd)}
export RUSTUP_HOME=$B/rustup CARGO_HOME=$B/cargo PATH=$B/cargo/bin:$PATH
cd $B
# 1. TOOLS (as the user; no sudo): rustup + wasm32 target, wasi-sdk's clang, wasm-bindgen 0.2.106 (the lockfile's)
[ -x $B/cargo/bin/rustup ] || curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable
rustup target add wasm32-unknown-unknown
if [ ! -x $B/wasi-sdk/bin/clang ]; then
  curl -sSL -o wasi.tgz https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-25/wasi-sdk-25.0-${WASI_PLAT}.tar.gz
  mkdir -p wasi-sdk && tar xzf wasi.tgz -C wasi-sdk --strip-components=1
fi
if [ ! -x $B/wasm-bindgen/wasm-bindgen ]; then
  curl -sSL -o wb.tgz https://github.com/rustwasm/wasm-bindgen/releases/download/0.2.106/wasm-bindgen-0.2.106-${WB_PLAT}.tar.gz
  mkdir -p wasm-bindgen && tar xzf wb.tgz -C wasm-bindgen --strip-components=1
fi
# 2. THE TREE: a worktree of the fork at its testnet4 commit, the one stock patch, the denominations change, the crate
# THE FORK REVISION (kanban #1044 B1): f1481d4bcfa as before; the Arena lock (ARENA_LOCK_CLIENT_FEATURES=arena-lock) needs the
# fork branch that carries fedimint-lnv2-common arena_lock (ARENA_FORK_REV), in a build directory of its own (ARENA_LOCK_BUILD)
# THE 2.0 LINE SHIPS the arena-lock build: ARENA_FORK_REV=d7d91d1e0 ARENA_LOCK_CLIENT_FEATURES=arena-lock (0.12.2 + the variant, the custody the line ships);
# d7d91d1e0 is 1ca203a9f96 plus the lock's fallback claim (kanban #1281). This line named 1ca203a9f96 until kanban #6019, though the shipped wasm (d69a5ed0,
# a5cad6ef93) was built from d7d91d1e0: a build of the older one computes other contract ids. Compare the ids of a new build with the shipped one's first.
# dist/ and the WebGL template hold its out/, then tools/known-clients.js. A CARGO_TARGET_DIR set outside is where wasm-bindgen reads.
REV=${ARENA_FORK_REV:-f1481d4bcfa}
if [ ! -d $B/tree ]; then git -C $FORK worktree add --detach $B/tree $REV; fi
cd $B/tree
git checkout -- . && git clean -fdq && git checkout -q --detach $REV
patch -p1 < $HERE/fedimint-lnv2-send-expiry.patch
# 1 SAT = 1 SAT: the client issues and spends notes from 1 msat (the federation signs 0..41 already)
patch -p1 < $HERE/fedimint-mintv2-whole-msat.patch
patch -p1 < $HERE/fedimint-lnv2-testnet4-invoices.patch
# LOST DEPOSITS (kanban #883): the receive scan the client already runs for LNURL, for this client's own key
awk -v f=$HERE/lnv2-scan-receive.rs '/Receive an incoming contract locked to a public key derived from our/ && !d { while ((getline l < f) > 0) print l; d = 1 } { print }' modules/fedimint-lnv2-client/src/lib.rs > /tmp/lnv2-lib.rs && cp /tmp/lnv2-lib.rs modules/fedimint-lnv2-client/src/lib.rs
grep -q "fn scan_receives" modules/fedimint-lnv2-client/src/lib.rs
# RECOVERY IN THE BROWSER (2026-10-04: "patch Fedimint's recovery so it runs in the browser"): mintv2's
# recovery-slice fetch timed out on tokio's clock, whose std::time::Instant panics on wasm32
patch -p1 < $HERE/fedimint-mintv2-recovery-wasm-clock.patch
grep -q "fedimint_core::runtime::timeout(" modules/fedimint-mintv2-client/src/api.rs
# THE STAKE LOCK'S LATENCY (2026-10-05; applies on top of the recovery clock): change notes checked once per
# note (a threshold of shares combined, share by share only when that fails); the tweak grinder yields every 4096 tries
# and keeps 200 ready; the change-note work starts a turn after the acceptance; notes counted and chosen by their key's
# denomination byte, only the chosen decoded
patch -p1 < $HERE/fedimint-mintv2-lock-latency.patch
grep -q "CombinedShareThreshold::new" modules/fedimint-mintv2-client/src/api.rs
# ACCEPTED ONCE f + 1 GUARDIANS SAY SO (normal since, 2026-10-06 14:33): the client's await_transaction
# stops at f + 1 = 3 of 7 identical answers instead of n - f - an honest guardian answers only after consensus (still 5 of 7)
# accepted the transaction, so the f a federation tolerates cannot make it up alone
patch -p1 < $HERE/fedimint-client-accept-f1.patch; grep -q "fn one_honest" fedimint-api-client/src/query.rs
# A READ THAT RUNS OUT OF PEERS IS AN ERROR, NOT A PANIC (measured live 2026-10-06 12:39Z): the stake lock's
# stored-contract read waits for all n answers; a guardian whose request failed (fewer than f + 1 failed) left fedimint's
# request_with_strategy with no futures and it panicked, killing the lock client. Now it returns the peers' errors.
patch -p1 < $HERE/fedimint-api-client-no-exhaust-panic.patch; grep -q "kanban #196" fedimint-api-client/src/api/mod.rs
# THE ACCEPTANCE AWAITED BESIDE THE SUBMISSION (opt-in ARENA_AWAIT_PARALLEL=1): not after a threshold of submit
# answers, which the guardians give only once the transaction is accepted
# THE TWEAK GRINDER YIELDS FOR REAL (opt-in ARENA_GRINDER_YIELD=1): sleep(0) is ready at its first poll on wasm
# (n0_future), so the grinder held the client's one thread for a whole tweak (~65536 tries, ~250 ms) - the acceptance waited
# behind it (measured: 5 of 7 guardian answers arriving at once after a 220-280 ms gap). A 1 ms sleep every 1024 tries.
if [ -n "${ARENA_GRINDER_YIELD:-}" ]; then
  F=modules/fedimint-mintv2-client/src/lib.rs
  grep -q "if tries % 4096 == 0 {" $F
  perl -0pi -e 's/if tries % 4096 == 0 \{\n(\s*)fedimint_core::task::sleep\(Duration::ZERO\)\.await;/if tries % 1024 == 0 {\n$1fedimint_core::task::sleep(Duration::from_millis(1)).await;/' $F
  grep -q "if tries % 1024 == 0 {" $F && grep -q "sleep(Duration::from_millis(1))" $F
fi
# THE CHANGE NOTES CHECKED IN ONE BATCH ("BATCH 2", normal since): a threshold of answers gathered first, all
# combined blinded signatures checked in one random-linear-combination batch with 128-bit factors, each note's combined
# signature made once (kept from the checked batch for the output state machine); a batch that fails falls back to the
# share-by-share check, as before. The earlier variants (ARENA_NOTE_YIELDS, ARENA_NOTE_BATCH) patch the same lines.
if [ -n "${ARENA_NOTE_YIELDS:-}${ARENA_NOTE_BATCH:-}" ]; then echo "ARENA_NOTE_YIELDS/ARENA_NOTE_BATCH: replaced by the batch every build applies (#196)" >&2; exit 2; fi
patch -p1 < $HERE/fedimint-mintv2-note-batch2.patch; grep -q "static COMBINED" modules/fedimint-mintv2-client/src/api.rs
# A REJECTED TRANSACTION NO LONGER STRANDS ITS GOOD NOTES (kanban #2771, upstream PR fedimint/fedimint#9497 as ported to v0.12.2 in
# george-prime/fedimint blwp-v0122-pr9497 9f36eff9a9c): when a spend is rejected because one input note is already spent, the stock
# input state machine refunded ALL inputs in one transaction - the federation rejected that refund too, and every good note was dropped
# from the wallet (gw-c lost the use of 49M sat that way, 11-08..11-14). The fix checks each input at the federation, refunds only the
# unspent ones, and keeps the refund settled. Applies to the fork's base unchanged (input.rs is byte-identical to v0.12.2's).
patch -p1 < $HERE/fedimint-mintv2-refund-9497.patch; grep -q "await_primary_module_outputs_for_unit" modules/fedimint-mintv2-client/src/input.rs
# A RECOVERY SHARES THE PLAYER'S LINK (kanban #6019, owner 2026-12-20 "the browser must never take all of a player's bandwidth"): opening kept
# words recovers from the federation's issuance history (~183 MB on testnet), 10 slices at a time at full speed, each timing out after 10-30 s and
# fetched again on a slow link. Now 2 slices at a time, a slice given 30 s growing to 120 s. The bytes are the same; the link is not all taken.
patch -p1 < $HERE/fedimint-mintv2-recovery-slow-link.patch; grep -q "kanban #6019" modules/fedimint-mintv2-client/src/lib.rs
# A RECOVERY FROM A POINT (kanban #6019): recoverFromPoint (src/lib.rs) names the item an earlier read had come to and the notes it held open there; recover reads all, as before
patch -p1 < $HERE/fedimint-mintv2-recovery-start.patch; grep -q "get_value(&RecoveryPointKey)" modules/fedimint-mintv2-client/src/lib.rs
# A NEW WALLET'S FIRST RECEIVE IS AS QUICK AS A TOP-UP (kanban #1381, the owner 2026-11-09 "it is very slow on new accounts"; measured: the welcome's 500 sat
# credited 15-20 s after the faucet paid, a 300 sat top-up into the same wallet 1.6-1.9 s). Every transaction's rebalance stocks the wallet up to
# TARGET_PER_DENOMINATION (3) notes of every denomination from 1 msat up; an empty wallet's first receive asked ~50 notes (its claim 8432 bytes, the
# top-up's 1670), each needing a ground tweak (~65536 SHA-256 tries) the grinder had not made yet - 9.5 s before the claim, then 5.5 s of share checks.
# The stock is only for later spends: it now takes at most half the tweaks already ground; the notes the amount needs are made as before.
F=modules/fedimint-mintv2-client/src/lib.rs
grep -q "let n_missing = TARGET_PER_DENOMINATION.saturating_sub(n_denomination as usize);" $F
perl -pi -e 's/^(\s*)let n_denominations = self\.get_count_by_denomination_dbtx\(dbtx\)\.await;$/$1let n_denominations = self.get_count_by_denomination_dbtx(dbtx).await;\n$1let mut blwp_stock_budget = self.tweak_receiver.len() \/ 2;   \/\/ kanban #1381/' $F
perl -pi -e 's/let n_missing = TARGET_PER_DENOMINATION\.saturating_sub\(n_denomination as usize\);/let n_missing = TARGET_PER_DENOMINATION.saturating_sub(n_denomination as usize).min(blwp_stock_budget);\n            blwp_stock_budget -= n_missing;/' $F
grep -q "let mut blwp_stock_budget = self.tweak_receiver.len() / 2;" $F && grep -q "blwp_stock_budget -= n_missing;" $F
if [ -n "${ARENA_AWAIT_PARALLEL:-}" ]; then patch -p1 < $HERE/fedimint-client-await-parallel.patch; grep -q "drop(tx_submitted)" fedimint-client-module/src/transaction/sm.rs; fi
grep -n "(0..42).map(Denomination)" modules/fedimint-mintv2-common/src/config.rs | wc -l | tr -d ' ' | grep -qx 2
# PENDING OUTPUTS (spec 23A.5 "Notes still in issuance at the halt"): the wallet names what was issued to its seed
# and never signed, for a liquidation's pending-output claim - mintv2's own recovery scan, as a method
grep -q "fn blwp_pending_outputs" modules/fedimint-mintv2-client/src/lib.rs || cat $HERE/mintv2-pending-outputs.rs >> modules/fedimint-mintv2-client/src/lib.rs
# NOTES IN ISSUANCE: what the wallet's pending output state machines are being issued - a recovery's re-issue, a
# deposit's notes, a payment's change - which the balance does not count until each finishes
grep -q "fn blwp_issuing_msat" modules/fedimint-mintv2-client/src/lib.rs || cat $HERE/mintv2-issuing.rs >> modules/fedimint-mintv2-client/src/lib.rs
grep -q "fn blwp_issuing_detail" modules/fedimint-mintv2-client/src/lib.rs || cat $HERE/mintv2-issuing-detail.rs >> modules/fedimint-mintv2-client/src/lib.rs
# STUCK OUTPUTS (kanban #910): a machine whose transaction state was lost can be asked at the federation and ended, and what the seed was issued comes back
grep -q "fn blwp_recover_stuck" modules/fedimint-mintv2-client/src/lib.rs || cat $HERE/mintv2-recover-stuck.rs >> modules/fedimint-mintv2-client/src/lib.rs
# TWEAKS FROM THE PAGE'S WORKERS (kanban #1391, the owner 2026-11-09 "Yes fork it"): the module keeps a sender beside its tweak queue, the queue holds 256
# (a lock takes up to 22, the welcome's re-issue as many), and blwp_add_tweaks takes ground tweaks in, each checked with the grinder's own filter
F2=modules/fedimint-mintv2-client/src/lib.rs
grep -q "fn blwp_add_tweaks" $F2 || {
  perl -pi -e 's/let \(tweak_sender, tweak_receiver\) = async_channel::bounded\(\d+\);/let (tweak_sender, tweak_receiver) = async_channel::bounded(256);\n        let blwp_tweak_sender = tweak_sender.clone();/' $F2
  perl -pi -e 's/^(\s*)tweak_receiver: async_channel::Receiver<\[u8; 16\]>,$/$1tweak_receiver: async_channel::Receiver<[u8; 16]>,\n$1blwp_tweak_sender: async_channel::Sender<[u8; 16]>,/' $F2
  perl -pi -e 's/^(\s*)tweak_receiver,$/$1tweak_receiver,\n$1blwp_tweak_sender,/' $F2
  cat $HERE/mintv2-add-tweaks.rs >> $F2
  perl -0pi -e 's/(\n(\s*)let mut tries: u32 = 0;\n\s*loop \{\n)/$1$2    if BLWP_FED.load(std::sync::atomic::Ordering::Relaxed) && tweak_sender.len() >= BLWP_FED_FLOOR {\n$2        fedimint_core::task::sleep(Duration::from_millis(250)).await;\n$2        continue;\n$2    }\n/' $F2
}
grep -q "tweak_sender.len() >= BLWP_FED_FLOOR" $F2
grep -q "BLWP_GIVEN_UP" modules/fedimint-mintv2-client/src/output.rs || perl -0pi -e 'BEGIN { open F, "<", shift @ARGV; local $/; $r = <F>; } s/global_context\s*\.await_tx_accepted\(range\.txid\)\s*\.await\?;/$r/' $HERE/mintv2-stuck-output.txt modules/fedimint-mintv2-client/src/output.rs
grep -q "BLWP_GIVEN_UP" modules/fedimint-mintv2-client/src/output.rs
ln -sfn $HERE blwp-lock-client
grep -q '"blwp-lock-client"' Cargo.toml || perl -0pi -e 's/^members = \[/members = [\n  "blwp-lock-client",/m' Cargo.toml
export CC_wasm32_unknown_unknown=$B/wasi-sdk/bin/clang AR_wasm32_unknown_unknown=$B/wasi-sdk/bin/llvm-ar
export CFLAGS_wasm32_unknown_unknown="--target=wasm32-unknown-unknown"
# no path of the machine that builds goes into the file (its panics name the source they stand in), and the same bytes come out wherever it is built
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="--cfg getrandom_backend=\"wasm_js\" --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$HERE=/lock-client --remap-path-prefix=$PWD=/fedimint"
cargo build --release --target wasm32-unknown-unknown -p blwp-lock-client ${ARENA_LOCK_CLIENT_FEATURES:+--features $ARENA_LOCK_CLIENT_FEATURES}
# out-names: as built, to read a crash's addresses; out: the page's, the same bytes without the name and producers sections (kanban #6019)
# the same input gives the same bytes: fixed hash seeds, no random addresses, one thread (same-order.c)
cc -shared -fPIC -o $B/same-order.so $HERE/same-order.c && cc -DLAUNCH -o $B/same-order $HERE/same-order.c
sha256sum ${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/blwp_lock_client.wasm
mkdir -p $B/out $B/out-names && RAYON_NUM_THREADS=1 DYLD_INSERT_LIBRARIES=$B/same-order.so LD_PRELOAD=$B/same-order.so $B/same-order $B/wasm-bindgen/wasm-bindgen --target web --out-dir $B/out-names ${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/blwp_lock_client.wasm
cp $B/out-names/* $B/out/ && node $HERE/strip-names.mjs $B/out-names/blwp_lock_client_bg.wasm $B/out/blwp_lock_client_bg.wasm
sha256sum $B/out-names/blwp_lock_client_bg.wasm $B/out/blwp_lock_client_bg.wasm
ls -la $B/out
echo BUILD-OK
