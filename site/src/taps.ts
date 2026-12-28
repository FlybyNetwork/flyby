export const WAITING = "Waiting for the session";
const SLOW_MS = 2000;

/** Makes calls and says on this line what becomes of them, above what stood there. Several may be out at once. */
export function tapsOn(line: { textContent: string | null }) {
  let [mine, under] = ["", ""];
  let [calls, failedAt, slow] = [0, 0, 0];
  /** Somebody else may have written there since. */
  const isMine = () => mine !== "" && line.textContent === mine;
  const say = (text: string) => {
    if (!isMine()) under = line.textContent ?? "";
    line.textContent = mine = text;
  };
  return async (work: () => Promise<unknown>, why: (e: unknown) => string) => {
    const number = ++calls;
    let isSlow = false;
    const timer = setTimeout(() => {
      [isSlow, slow] = [true, slow + 1];
      say(WAITING);
    }, SLOW_MS);
    const failed = await work().then(() => undefined, why);
    clearTimeout(timer);
    if (isSlow) slow--;
    if (failed !== undefined) {
      failedAt = calls;
      return say(failed);
    }
    // An answer to a call from before a failure doesn't make that good.
    if (isMine() && (mine === WAITING ? !slow : number > failedAt)) line.textContent = under;
  };
}
