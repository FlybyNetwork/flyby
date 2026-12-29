/** What the node says when a block lands while it runs a view. */
export const TORN = /retry the view|simulation could not complete|kSyscallErrorCodeInvalidSyscallInput/;
export const VIEW_TRIES = 20;
/** Past those it goes on for this long, as each of many short blocks can break off a long read. */
export const VIEW_MS = 5000;

/** Reads again when a block landed while the engine was reading. */
export async function whole<T>(read: () => Promise<T>): Promise<T> {
  const began = performance.now();
  for (let tries = 1; ; tries++) {
    try {
      return await read();
    } catch (e) {
      if (!TORN.test(String(e)) || (tries >= VIEW_TRIES && performance.now() - began > VIEW_MS)) throw e;
    }
  }
}
