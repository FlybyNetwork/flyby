/** Ends a program once `stop` is through, on Ctrl-C or when its terminal closes. Under npm it hears of a Ctrl-C twice, and npm may be gone
 * first and the terminal with it, so whatever comes later must not cut the stop short. */
export function endAfter(stop: () => Promise<unknown>) {
  let ending: Promise<never> | undefined;
  for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void (ending ??= stop().then(() => process.exit(0))));
}
