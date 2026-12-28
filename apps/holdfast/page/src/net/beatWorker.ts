// Online play's timer (net/beat.ts), run in a dedicated worker: a hidden page's own timers are slowed to once a second
// or less, a worker's are not, and its messages still wake the page.

/** To the worker: beat every `every` ms (a beat already running is replaced), or stop. */
export type BeatAsk = { every: number } | "stop";

interface Scope {
  onmessage: ((e: MessageEvent<BeatAsk>) => void) | null;
  postMessage(m: null): void;
}
type Timers = { setInterval: (fn: () => void, ms: number) => unknown; clearInterval: (id: never) => void };

/** The worker's side: posts null on each beat. */
export function beat(scope: Scope, timers: Timers = globalThis as unknown as Timers): void {
  let id: unknown = null;
  const stop = () => {
    if (id !== null) timers.clearInterval(id as never);
    id = null;
  };
  scope.onmessage = (e) => {
    stop();
    if (e.data !== "stop") id = timers.setInterval(() => scope.postMessage(null), e.data.every);
  };
}

declare const WorkerGlobalScope: { new (): unknown } | undefined;
if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) beat(self as unknown as Scope);
