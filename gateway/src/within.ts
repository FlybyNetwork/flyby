/** Gives `work` this long, or until `stop`. Not `AbortSignal.any`, which leaves some memory with a source that lives on,
 * at each of the many questions a program asks in its life. */
export async function within<T>(stop: AbortSignal, ms: number, work: (signal: AbortSignal) => Promise<T>) {
  const over = new AbortController();
  const end = () => over.abort(stop.aborted ? stop.reason : new DOMException("It took too long", "TimeoutError"));
  if (stop.aborted) end();
  const late = setTimeout(end, ms);
  stop.addEventListener("abort", end);
  try {
    return await work(over.signal);
  } finally {
    clearTimeout(late);
    stop.removeEventListener("abort", end);
  }
}
