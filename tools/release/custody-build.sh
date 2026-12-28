#!/usr/bin/env bash
# SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
# Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
# slice 5: the custody binaries for every release system, built on the test host (2026-10-18: "use the mac to compile things
# as much") from the patched fork 5fa01c5d7e6 (upstream v0.12.2, kanban #584: the LNv2 gateway fixes; the BLWP commits of 7e8caa9fd3a; crunchy 0.2.4; gatewayd without jemalloc on Windows and Linux): stripped, no
# debug info. Linux against glibc 2.31 (zig), so older systems run it; macOS natively for both architectures; Windows through zig.
# ONLY: os-arch keys to build (default all).
# Writes out/<bin>-<os>-<arch>[.exe] and out/SHA256SUMS.custody. BINS: which (default: gatewayd fedimintd fedimint-cli arena-stake-lock fedimint-dbtool; jemalloc off for all).
# fedimint-dbtool (kanban #718): stock, read by a RAM-disk guardian restored after an unclean stop (guardian-recover.js) - its accepted items
# compared and, when they agree, its AlephBFT units deleted before fedimintd starts.
# arena-stake-lock: packages/arena-node/tools/stake-lock copied into $F as a workspace member (kanban #824).
# kanban #5046 (review 1214): set -e (a failed cd or rustup no longer continues), every expansion quoted, and the output emptied first -
# SHA256SUMS.custody listed whatever an earlier run had left in out/. An earlier out/ is moved aside (out.before-<time>), never removed.
# kanban #5040: no default fork - FORK_HASH (40 hex) is required and $F must be checked out at it; BUILT-FROM.custody records what was built
# from (fork commit, features, this repository's commit and whether its tree was clean, the toolchain). Upload a build under new asset
# names, never over a pinned one (gh release upload --clobber broke the rebuild of every commit pinning the earlier digest).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${FORK_HASH:?FORK_HASH: the fork commit to build from, 40 hex (kanban #5040: there is no default)}"
[[ "$FORK_HASH" =~ ^[0-9a-f]{40}$ ]] || { echo "FORK_HASH is a 40-hex commit" >&2; exit 2; }
B="${FEDWIN:-$HOME/blwp-offload/fedwin}"; F="$B/src"; OUT="$B/out"   # FEDWIN: the build folder (kanban #808: the second machine's is ~/m808/blwp-offload/fedwin)
[ -d "$F" ] || { echo "$F: no fork checkout" >&2; exit 2; }
HAVE="$(git -C "$F" rev-parse HEAD)"
[ "$HAVE" = "$FORK_HASH" ] || { echo "$F is at $HAVE, not FORK_HASH $FORK_HASH" >&2; exit 2; }
if [ -d "$OUT" ] && [ -n "$(ls -A "$OUT")" ]; then mv "$OUT" "$OUT.before-$(date -u +%Y%m%dT%H%M%SZ)"; fi
mkdir -p "$OUT"
export PATH="$HOME/.cargo/bin:$B/zig-aarch64-macos-0.16.0:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export AWS_LC_SYS_PREBUILT_NASM=1 CARGO_NET_RETRY=10 CARGO_PROFILE_RELEASE_DEBUG=false CARGO_PROFILE_RELEASE_STRIP=symbols
export CFLAGS_x86_64_pc_windows_gnu="-Wno-unused-command-line-argument" CXXFLAGS_x86_64_pc_windows_gnu="-Wno-unused-command-line-argument"
export LIBCLANG_PATH=/Library/Developer/CommandLineTools/usr/lib
export BINDGEN_EXTRA_CLANG_ARGS_x86_64_pc_windows_gnu="-I$B/zig-aarch64-macos-0.16.0/lib/include -I$B/zig-aarch64-macos-0.16.0/lib/libc/include/any-windows-any"
# FORK_HASH (kanban #1044 B1): the fork commit the binaries are built from ($F must be checked out at it). THE 2.0 LINE'S (kanban #3910): 6aae042d92a,
# branch blwp/arena-lock-3910 = d7d91d1e0b9 (kanban #3897: 5fa01c5d7e6 + the Arena lock 1ca203a9f96 + its fallback claim) + packages/arena-node/tools/
# fedimint-spent-nonces.patch (the guardian's blwp_spent_nonces, `module mintv2 validate`, pending-outputs, check-pending - liquidation, §23A.5; d7d91d1e
# lacked it), with arena-stake-lock --features arena-lock - the custody build-release.sh pins (custody-6aae042d); 1.9's was 5fa01c5d7e6 without the feature
# kanban #4010: the next 2.0 custody is 052dc9d5f2c (branch blwp/arena-lock-4010) = 6aae042d92a + the spent set in pages (blwp_spent_nonces_page; federation
# A's whole set answered "Response is too big") + packages/arena-node/tools/fedimint-audit-throttle.patch (kanban #2910). build-release.sh still pins
# custody-6aae042d until that custody is built for every platform and pinned.
export FEDIMINT_BUILD_FORCE_GIT_HASH="$FORK_HASH" CARGO_TARGET_DIR="$B/target-custody"
STAKE_LOCK_FEATURES="${STAKE_LOCK_FEATURES-arena-lock}"
say() { echo "$(date -u +%T) $*"; }
rustup target add x86_64-pc-windows-gnu x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu x86_64-apple-darwin >/dev/null 2>&1 || { say "rustup targets failed"; exit 1; }
cd "$F"
failed=""
# target, how, os-arch, exe suffix
for row in "x86_64-pc-windows-gnu zig windows-x64 .exe" "x86_64-unknown-linux-gnu.2.31 zig linux-x64 -" "aarch64-unknown-linux-gnu.2.31 zig linux-arm64 -" \
           "aarch64-apple-darwin cargo darwin-arm64 -" "x86_64-apple-darwin cargo darwin-x64 -"; do
  read -r tgt how key ext <<< "$row"; ext="${ext/-/}"; dir="${tgt%.2.31}"
  [ -n "${ONLY:-}" ] && [[ " $ONLY " != *" $key "* ]] && continue
  read -r -a bins <<< "${BINS:-gatewayd fedimintd fedimint-cli fedimint-dbtool arena-stake-lock}"
  for bin in "${bins[@]}"; do
    case "$bin" in
      arena-stake-lock) spec=(-p arena-stake-lock); [ -n "$STAKE_LOCK_FEATURES" ] && spec+=(--features "$STAKE_LOCK_FEATURES") ;;
      gatewayd) spec=(-p fedimint-gateway-server --bin gatewayd) ;;
      fedimintd) spec=(-p fedimintd --no-default-features) ;;
      fedimint-cli) spec=(-p fedimint-cli --no-default-features) ;;
      fedimint-dbtool) spec=(-p fedimint-dbtool) ;;
      *) echo "BINS: no such binary '$bin'" >&2; exit 2 ;;
    esac
    t0=$(date +%s); say "$bin for $key ($tgt)"
    log="$B/custody-$bin-$key.log"
    if [ "$how" = zig ]; then cargo zigbuild --release --target "$tgt" "${spec[@]}" > "$log" 2>&1 && rc=0 || rc=$?
    else cargo build --release --target "$tgt" "${spec[@]}" > "$log" 2>&1 && rc=0 || rc=$?; fi
    say "$bin $key: exit $rc after $(( $(date +%s) - t0 )) s"
    if [ "$rc" = 0 ]; then cp "$CARGO_TARGET_DIR/$dir/release/$bin$ext" "$OUT/$bin-$key$ext"; ls -la "$OUT/$bin-$key$ext"; file "$OUT/$bin-$key$ext" | cut -c1-160
    else failed="$failed $bin-$key"; grep -E "^error" -A6 "$log" | head -14 || true; fi
  done
done
[ -z "$failed" ] || { say "failed:$failed - no SHA256SUMS.custody written"; exit 1; }
if ARENA_COMMIT="$(git -C "$HERE" rev-parse HEAD 2>/dev/null)"; then ARENA_CLEAN=yes; [ -z "$(git -C "$HERE" status --porcelain)" ] || ARENA_CLEAN=no
else ARENA_COMMIT="none (not a git checkout)"; ARENA_CLEAN=unknown; fi
{ echo "fork $FORK_HASH"; echo "stake-lock-features ${STAKE_LOCK_FEATURES:-none}"; echo "arena $ARENA_COMMIT clean=$ARENA_CLEAN"
  echo "rustc $(rustc --version)"; echo "zig $(zig version 2>/dev/null || echo none)"; } > "$OUT/BUILT-FROM.custody"
cd "$OUT"; shopt -s nullglob; built=(gatewayd-* fedimintd-* fedimint-cli-* fedimint-dbtool-* arena-stake-lock-*)
# kanban #7732: shasum is part of Perl and not on every Linux's path; sha256sum writes the same lines
if command -v shasum >/dev/null; then shasum -a 256 -- "${built[@]}"; else sha256sum -- "${built[@]}"; fi > SHA256SUMS.custody
cat SHA256SUMS.custody BUILT-FROM.custody
# the release asset names (kanban #5040): <bin>-<os>-<arch>-<16 hex of its SHA-256>[.exe], uploaded beside the others, never with --clobber
while read -r h f; do b="${f%.exe}"; e="${f#"$b"}"; echo "upload $f as $b-${h:0:16}$e"; done < SHA256SUMS.custody
say done
