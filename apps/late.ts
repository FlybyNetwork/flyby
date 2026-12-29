const [FIRST_MS, MOST_MS] = [5000, 60_000];

/** Closes what a page shows once `late` names it, and tries again until it no longer does, each time after a longer wait. For
 * `setInterval`. `close` also reads how it stands afterwards. */
export function closer(late: () => bigint | undefined, close: (id: bigint) => Promise<unknown>) {
  let of: bigint | undefined;
  let [isBusy, next, wait] = [false, 0, FIRST_MS];
  return () => {
    const id = late();
    if (id !== of) [of, next, wait] = [id, 0, FIRST_MS];
    if (id === undefined || isBusy || performance.now() < next) return;
    isBusy = true;
    void close(id).catch(console.warn).finally(() => {
      isBusy = false;
      // The page may show another one by now, which waits for nothing.
      if (of === id) [next, wait] = [performance.now() + wait, Math.min(2 * wait, MOST_MS)];
    });
  };
}
