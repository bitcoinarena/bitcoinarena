/* SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
 * Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
 * wasm-bindgen OVER ONE INPUT WRITES ITS FUNCTIONS IN ANOTHER ORDER EVERY TIME (kanban #6019): the order hangs on the hash seeds it asks the system for and on where its memory lies. For a build
 * anyone can repeat bit for bit it runs with fixed seeds and fixed addresses (build-wasm.sh). Built twice: as a library that answers the seeds, and with -DLAUNCH as the starter without random addresses. */
#ifdef LAUNCH
#include <stdio.h>
#include <sys/wait.h>
#ifdef __APPLE__
#include <spawn.h>
extern char **environ;
int main(int c, char **v) { posix_spawnattr_t a; pid_t p; int s; (void)c; posix_spawnattr_init(&a); posix_spawnattr_setflags(&a, 0x0100 /* no random addresses */); if (posix_spawn(&p, v[1], 0, &a, v + 1, environ)) { perror(v[1]); return 1; } waitpid(p, &s, 0); return s ? 1 : 0; }
#else
#include <sys/personality.h>
#include <unistd.h>
int main(int c, char **v) { (void)c; if (personality(ADDR_NO_RANDOMIZE) < 0) { perror("personality"); return 1; } execv(v[1], v + 1); perror(v[1]); return 1; }
#endif
#else
#include <string.h>
#include <sys/types.h>
#ifdef __APPLE__
extern int CCRandomGenerateBytes(void *b, size_t n);
static int seven(void *b, size_t n) { memset(b, 7, n); return 0; }
__attribute__((used, section("__DATA,__interpose"))) static struct { const void *with, *instead; } t[] = { { (void *)seven, (void *)CCRandomGenerateBytes } };
#else
ssize_t getrandom(void *b, size_t n, unsigned f) { (void)f; memset(b, 7, n); return (ssize_t)n; }
#endif
#endif
