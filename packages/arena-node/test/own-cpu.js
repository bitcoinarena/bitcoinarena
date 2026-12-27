// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// THE PROCESSOR TIME OF ONE PIECE OF WORK (kanban #7736), whatever else runs on the thread while it waits. The thread's time between two points
// holds the work of every seat of the test, all of it at once after a machine stood still. Here only the stretches are counted that the
// work itself runs in: the call, and every callback and continuation begun by it, followed from one to the next by async_hooks.
// NOT COUNTED is what the work hands to something that was there before it: a job put in a queue that a loop started earlier runs, and the answer of a
// worker, a child or a socket whose listener was added earlier. Such work belongs to whoever began the loop or added the listener. Where the
// judged code does that, limit the whole thread's time too, loosely.
import { createHook, executionAsyncId, AsyncResource } from 'node:async_hooks';
import { WebSocket } from 'ws';

const usedMs = () => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000; };

export function ownCpu() {
  const own = new Set();
  let depth = 0, from = 0, ms = 0, runs = 0;
  const enter = () => { if (depth++ === 0) from = usedMs(); };
  const leave = () => { if (--depth === 0) ms += usedMs() - from; };
  const hook = createHook({
    init(id) { if (own.has(executionAsyncId())) own.add(id); },
    before(id) { if (own.has(id)) enter(); },
    after(id) { if (own.has(id)) leave(); },
  }).enable();
  const run = (work) => {
    const r = new AsyncResource('OWN_CPU');
    own.add(r.asyncId()); runs++;
    return r.runInAsyncScope(work);
  };
  let emit = null;
  return {
    /** Runs `work` as counted work and answers what it answers. */
    run,
    /** From here on, what a server on this thread does with each message of a web socket is counted; a client's own messages are not. */
    serverMessages() {
      emit = WebSocket.prototype.emit;
      WebSocket.prototype.emit = function (name, ...args) {
        return name === 'message' && this._isServer ? run(() => emit.call(this, name, ...args)) : emit.call(this, name, ...args);
      };
    },
    /** Milliseconds counted so far, and how many pieces of work were begun. */
    get ms() { return ms; },
    get runs() { return runs; },
    stop() { hook.disable(); if (emit) { delete WebSocket.prototype.emit; emit = null; } },
  };
}
