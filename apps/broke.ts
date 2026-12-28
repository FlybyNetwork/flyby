/** About a ledger on Stellar. */
const AGAIN_MS = 5000;
const TRIES = 12;

/** Whether the contract on Stellar found that a record came home with more than its signed terms allow. It has that a few seconds
 * after the end on the session. Without an answer nothing is said against the session. */
export async function broke(record: () => Promise<{ over: boolean; broke: boolean }>, wait = AGAIN_MS) {
  for (let i = 0; i < TRIES; i++) {
    if (i) await new Promise((done) => setTimeout(done, wait));
    try {
      const { over, broke } = await record();
      if (over) return broke;
    } catch (e) {
      console.warn("Could not read what Stellar has of it yet:", e);
    }
  }
  return false;
}
