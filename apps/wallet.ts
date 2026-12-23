import type { StellarSigner } from "@flyby/sdk";

/** What the player's wallet answered instead of a signature. */
export class WalletError extends Error {}

/** Only people with a wallet load the kit: it is far larger than any of our pages. */
async function load(theme: object) {
  const [{ StellarWalletsKit, Networks, SwkAppLightTheme }, { defaultModules }] = await Promise.all([
    import("@creit.tech/stellar-wallets-kit"),
    import("@creit.tech/stellar-wallets-kit/modules/utils"),
  ]);
  StellarWalletsKit.init({
    modules: defaultModules(),
    network: Networks.TESTNET,
    theme: { ...SwkAppLightTheme, ...theme },
  });
  return StellarWalletsKit;
}

let kit: ReturnType<typeof load> | undefined;
const loaded = (theme: object) => (kit ??= load(theme).catch((e) => {
  kit = undefined;
  throw e;
}));

/** Wallets reject with plain objects, which would show as "[object Object]". */
async function ask<T>(question: Promise<T>) {
  try {
    return await question;
  } catch (e) {
    throw new WalletError(String((e as { message?: unknown })?.message ?? e));
  }
}

/** Lets the player pick a wallet and an account in it. */
export async function connect(theme: object): Promise<StellarSigner> {
  const wallet = await loaded(theme);
  const { address } = await ask(wallet.authModal());
  return { address, signTransaction: (xdr, options) => ask(wallet.signTransaction(xdr, options)) };
}
