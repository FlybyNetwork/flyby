/** About a ledger on Stellar, and how long it waits if that hasn't brought the record in a minute. */
const [AGAIN_MS, LATER_MS] = [5000, 60_000];
const OFTEN = 12;

/** Whether Stellar refuses what a session made of a record, as it's more than its signed terms allow. One that it takes is home a few
 * seconds after the end on the session, or whenever that lands. After a minute the contract there is asked if it `allows` it. */
export async function broke(record: () => Promise<{ over: boolean }>, allows: () => Promise<boolean>) {
  for (let asked = 1; ; asked++) {
    try {
      if ((await record()).over) return false;
      if (asked >= OFTEN && !(await allows())) return true;
    } catch (e) {
      console.warn("Could not read what Stellar has of it yet:", e);
    }
    await new Promise((done) => setTimeout(done, asked < OFTEN ? AGAIN_MS : LATER_MS));
  }
}
