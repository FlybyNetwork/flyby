import { TORN } from "../src/server.ts";

/** Reads again when a block landed while the engine was reading. */
export async function whole<T>(read: () => Promise<T>, tries = 20): Promise<T> {
  try {
    return await read();
  } catch (e) {
    if (tries === 0 || !TORN.test(String(e))) throw e;
    return whole(read, tries - 1);
  }
}
