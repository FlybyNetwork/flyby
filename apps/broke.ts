/** About a ledger on Stellar, and how long it waits if that hasn't brought the record in a minute. */
const [AGAIN_MS, LATER_MS] = [5000, 60_000];
const OFTEN = 12;

/** Whether the contract on Stellar found that a record came home with more than its signed terms allow. It has that a few seconds
 * after the end on the session, or whenever that lands, so it's asked for as long as the page is open. */
export async function broke(record: () => Promise<{ over: boolean; broke: boolean }>) {
  for (let asked = 1; ; asked++) {
    try {
      const { over, broke } = await record();
      if (over) return broke;
    } catch (e) {
      console.warn("Could not read what Stellar has of it yet:", e);
    }
    await new Promise((done) => setTimeout(done, asked < OFTEN ? AGAIN_MS : LATER_MS));
  }
}
