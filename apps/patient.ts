const [TRIES, WAIT_S] = [15, 20];

/** Does what needs something from the test faucet. While that has nothing for this network, it says so and tries again by itself. */
export async function patient<T>(work: () => Promise<T>, say: (text: string) => void): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await work();
    } catch (e) {
      // Nothing was sent: the faucet refused, or an account it gave nothing to cannot send.
      if (!/faucet|friendbot|session tokens/i.test((e as Error).message)) throw e;
      if (i === TRIES) throw new Error("The test faucet is still empty. Try again in a few minutes", { cause: e });
    }
    for (let left = WAIT_S; left > 0; left--) {
      say(`The test faucet is empty right now. Trying again in ${left} s`);
      await new Promise((done) => setTimeout(done, 1000));
    }
    say("Asking the test faucet again");
  }
}
