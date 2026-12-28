import { connect } from "node:net";

/** Whether anything answers there. A visitor's browser would open that. */
export const isAnswered = (port: number, at: string, signal?: AbortSignal) => new Promise<boolean>((done) => {
  const visit = connect({ port, host: at, timeout: 2000, signal });
  const end = (is: boolean) => (visit.destroy(), done(is));
  visit.once("connect", () => end(true)).once("error", () => end(false)).once("timeout", () => end(false));
});
