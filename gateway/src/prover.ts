// Proves random values on a thread of its own: a proof takes long enough that a burst
// of them would hold up every other call.

import { parentPort, Worker, workerData } from "node:worker_threads";
import { randomProver } from "@flyby/sdk";

type Prover = ReturnType<typeof randomProver>;
type Request = Parameters<Prover["prove"]>[0];
type Proof = Awaited<ReturnType<Prover["prove"]>>;

export function startProver(secret: Uint8Array) {
  const waiting = new Map<number, { done: (proof: Proof) => void; fail: (why: unknown) => void }>();
  let asked = 0;
  let worker: Worker | undefined;

  function start() {
    const started = new Worker(new URL(import.meta.url), { workerData: { secret } });
    started.unref();
    started.on("message", ({ id, proof, why }: { id: number; proof?: Proof; why?: string }) => {
      const one = waiting.get(id);
      waiting.delete(id);
      if (proof) one?.done(proof);
      else one?.fail(new Error(why));
    });
    const ended = (why: unknown) => {
      if (worker === started) worker = undefined;
      for (const { fail } of waiting.values()) fail(why);
      waiting.clear();
    };
    started.on("error", ended);
    started.on("exit", () => worker === started && ended(new Error("The prover has stopped")));
    return started;
  }

  return {
    key: randomProver(secret).key,
    prove: ({ app, tag, count, seed }: Request) =>
      new Promise<Proof>((done, fail) => {
        const id = asked++;
        waiting.set(id, { done, fail });
        (worker ??= start()).postMessage({ id, request: { app, tag, count, seed } });
      }),
    stop: async () => void (await worker?.terminate()),
  };
}

if (workerData?.secret && parentPort) {
  const { prove } = randomProver(workerData.secret);
  const port = parentPort;
  port.on("message", async ({ id, request }: { id: number; request: Request }) => {
    try {
      port.postMessage({ id, proof: await prove(request) });
    } catch (e) {
      port.postMessage({ id, why: String(e) });
    }
  });
}
