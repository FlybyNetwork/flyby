import type { StellarSigner } from "@flyby/sdk";

/** What the player's wallet answered instead of a signature. */
export class WalletError extends Error {}

/** Only people with a wallet load the kit: it is far larger than the game. */
async function load() {
  const [{ StellarWalletsKit, Networks, SwkAppLightTheme }, { defaultModules }] = await Promise.all([
    import("@creit.tech/stellar-wallets-kit"),
    import("@creit.tech/stellar-wallets-kit/modules/utils"),
  ]);
  StellarWalletsKit.init({
    modules: defaultModules(),
    network: Networks.TESTNET,
    theme: {
      ...SwkAppLightTheme,
      background: "#f3f0e6",
      "background-secondary": "#e6e1d1",
      "foreground-strong": "#1a2b34",
      foreground: "#1a2b34",
      "foreground-secondary": "#4c5a61",
      primary: "#1a2b34",
      "primary-foreground": "#f3f0e6",
      border: "#1a2b34",
      "border-radius": "0",
      "font-family": '"Bricolage Grotesque Variable", sans-serif',
    },
  });
  return StellarWalletsKit;
}

let kit: ReturnType<typeof load> | undefined;
const loaded = () => (kit ??= load().catch((e) => {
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
export async function connect(): Promise<StellarSigner> {
  const wallet = await loaded();
  const { address } = await ask(wallet.authModal());
  return { address, signTransaction: (xdr, options) => ask(wallet.signTransaction(xdr, options)) };
}
