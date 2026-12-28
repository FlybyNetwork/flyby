/** Ends a program once `stop` is through, on Ctrl-C or when its terminal closes. Under npm it hears of a Ctrl-C twice, and npm may be gone
 * first and the terminal with it, so whatever comes later must not cut the stop short. One that takes longer than `npm start` waits for
 * would run on unseen beside the next, so it's given up before, and `left` says what may not be done. */
export function endAfter(stop: () => Promise<unknown>, left: string, seconds = 20) {
  let isEnding = false;
  const end = async () => {
    if (isEnding) return;
    isEnding = true;
    setTimeout(() => {
      console.error(`Ended after ${seconds} s, before it was done: ${left}`);
      process.exit(1);
    }, seconds * 1000);
    await stop();
    process.exit(0);
  };
  for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, end);
}
