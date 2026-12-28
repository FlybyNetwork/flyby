/** A failed load asked again: a retry `gap` ms after the last failure, `cap` of them, none while one is loading, then
 *  one every `slow` ms until it lands (none by default). A run reports its first failure and, where its retries end, the
 *  one that ends them, so an outage is one page error and a load given up a second, not a silent stop. */
export function loadRetry(gap = 1000, cap = 5, slow = Infinity) {
  let failedAt = -Infinity,
    tries = 0,
    failing = false,
    loading = false,
    ended = false;
  const wait = () => (tries < cap ? gap : slow);
  return {
    /** A load failed at `now`: 'first' for the run's first failure, 'last' for the one after its last retry (never with
     *  `slow`), the two to report, each once a run however many loads share it; false for the rest. */
    failed(now: number): "first" | "last" | false {
      failedAt = now;
      loading = false;
      const first = !failing;
      failing = true;
      if (first) return "first";
      if (wait() < Infinity || ended) return false;
      ended = true;
      return "last";
    },
    /** Whether a retry is due at `now`; a true answer counts as one, under way until it fails or lands. */
    due(now: number) {
      if (!failing || loading || now - failedAt < wait()) return false;
      tries++;
      loading = true;
      return true;
    },
    /** Ms from a failure to the retry it is due, Infinity once the retries have ended. */
    get wait() {
      return wait();
    },
    /** A load landed, or a new ask began: the run ends. */
    clear() {
      failing = loading = ended = false;
      tries = 0;
      failedAt = -Infinity;
    },
  };
}
