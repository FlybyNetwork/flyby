/** What the node says when a block lands while it runs a view. */
export const TORN = /retry the view|simulation could not complete|kSyscallErrorCodeInvalidSyscallInput/;
export const VIEW_TRIES = 20;

/** Reads again when a block landed while the engine was reading. */
export async function whole<T>(read: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await read();
    } catch (e) {
      if (tries === VIEW_TRIES || !TORN.test(String(e))) throw e;
    }
  }
}
