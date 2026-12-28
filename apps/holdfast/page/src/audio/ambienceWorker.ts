// Makes the ambience's beds and spot sounds off the main thread (ambience.ts inWorker).
import { making, type Job } from "./ambience.ts";

self.onmessage = (e: MessageEvent<Job & { id: number }>) => {
  const chans = making(e.data);
  (self as unknown as Worker).postMessage(
    { id: e.data.id, chans },
    chans.map((c) => c.buffer),
  );
};
