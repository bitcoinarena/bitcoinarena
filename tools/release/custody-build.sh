#!/opt/homebrew/bin/bash
# SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
# Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
# slice 5: the custody binaries for every release system, built on the test host (2026-10-18: "use the mac to compile things
# as much") from the patched fork 5fa01c5d7e6 (upstream v0.12.2, kanban #584: the LNv2 gateway fixes; the BLWP commits of 7e8caa9fd3a; crunchy 0.2.4; gatewayd without jemalloc on Windows and Linux): stripped, no
# debug info. Linux against glibc 2.31 (zig), so older systems run it; macOS natively for both architectures; Windows through zig.
# ONLY: os-arch keys to build (default all).
# Writes out/<bin>-<os>-<arch>[.exe] and out/SHA256SUMS.custody. BINS: which (default: gatewayd fedimintd fedimint-cli arena-stake-lock; jemalloc off for all).
# arena-stake-lock: packages/arena-node/tools/stake-lock copied into $F as a workspace member (kanban #824).
set -uo pipefail
B=${FEDWIN:-$HOME/blwp-offload/fedwin}; F=$B/src; OUT=$B/out; mkdir -p $OUT   # FEDWIN: the build folder (kanban #808: the second machine's is ~/m808/blwp-offload/fedwin)
export PATH=$HOME/.cargo/bin:$B/zig-aarch64-macos-0.16.0:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
export AWS_LC_SYS_PREBUILT_NASM=1 CARGO_NET_RETRY=10 CARGO_PROFILE_RELEASE_DEBUG=false CARGO_PROFILE_RELEASE_STRIP=symbols
export CFLAGS_x86_64_pc_windows_gnu="-Wno-unused-command-line-argument" CXXFLAGS_x86_64_pc_windows_gnu="-Wno-unused-command-line-argument"
export LIBCLANG_PATH=/Library/Developer/CommandLineTools/usr/lib
export BINDGEN_EXTRA_CLANG_ARGS_x86_64_pc_windows_gnu="-I$B/zig-aarch64-macos-0.16.0/lib/include -I$B/zig-aarch64-macos-0.16.0/lib/libc/include/any-windows-any"
# FORK_HASH (kanban #3910): the fork commit checked out in $F. 1.9's fedimintd and fedimint-cli: 20d79ed6d24 (branch blwp/custody-19-3910) = 5fa01c5d7e6 +
# packages/arena-node/tools/fedimint-spent-nonces.patch; its gatewayd and arena-stake-lock stay 5fa01c5d's (BINS="fedimintd fedimint-cli")
# kanban #4010: the next 1.9 custody is 328fc3466a6 (branch blwp/custody-19-4010) = 20d79ed6d24 + the spent set in pages (blwp_spent_nonces_page; federation A's
# whole set answered "Response is too big") + packages/arena-node/tools/fedimint-audit-throttle.patch (kanban #2910). Built as release custody-328fc346 (linux-x64,
# darwin-arm64) and pinned by build-release.sh for those two platforms since 2026.1.9.31 (#4065); the others keep custody-20d79ed6 until built.
export FEDIMINT_BUILD_FORCE_GIT_HASH=${FORK_HASH:-328fc3466a6e37e06cb9f675f8d139c653dd04d0} CARGO_TARGET_DIR=$B/target-custody
say() { echo "$(date -u +%T) $*"; }
rustup target add x86_64-pc-windows-gnu x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu x86_64-apple-darwin >/dev/null 2>&1 || { say "rustup targets failed"; exit 1; }
cd $F
# target, how, os-arch, exe suffix
for row in "x86_64-pc-windows-gnu zig windows-x64 .exe" "x86_64-unknown-linux-gnu.2.31 zig linux-x64 -" "aarch64-unknown-linux-gnu.2.31 zig linux-arm64 -" \
           "aarch64-apple-darwin cargo darwin-arm64 -" "x86_64-apple-darwin cargo darwin-x64 -"; do
  set -- $row; tgt=$1; how=$2; key=$3; ext=${4/-/}; dir=${tgt%.2.31}
  [ -n "${ONLY:-}" ] && [[ " $ONLY " != *" $key "* ]] && continue
  for bin in ${BINS:-gatewayd fedimintd fedimint-cli arena-stake-lock}; do
    case $bin in arena-stake-lock) spec="-p arena-stake-lock";; gatewayd) spec="-p fedimint-gateway-server --bin gatewayd";; fedimintd) spec="-p fedimintd --no-default-features";; fedimint-cli) spec="-p fedimint-cli --no-default-features";; esac
    t0=$(date +%s); say "$bin for $key ($tgt)"
    if [ $how = zig ]; then cargo zigbuild --release --target $tgt $spec > $B/custody-$bin-$key.log 2>&1
    else cargo build --release --target $tgt $spec > $B/custody-$bin-$key.log 2>&1; fi
    rc=$?; say "$bin $key: exit $rc after $(( $(date +%s) - t0 )) s"
    if [ $rc = 0 ]; then cp $CARGO_TARGET_DIR/$dir/release/$bin$ext $OUT/$bin-$key$ext; ls -la $OUT/$bin-$key$ext; file $OUT/$bin-$key$ext | cut -c1-160
    else grep -E "^error" -A6 $B/custody-$bin-$key.log | head -14; fi
  done
done
cd $OUT && shasum -a 256 gatewayd-* fedimintd-* fedimint-cli-* arena-stake-lock-* > SHA256SUMS.custody && cat SHA256SUMS.custody
say done
