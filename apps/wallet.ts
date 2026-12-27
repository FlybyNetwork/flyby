import type { StellarSigner } from "@flyby/sdk";
import { contract, Keypair } from "@stellar/stellar-sdk";

/** What the player's wallet answered instead of a signature. */
export class WalletError extends Error {}

/** Only people with a wallet load the kit: it is far larger than any of our pages. */
async function load(theme: object) {
  const [{ StellarWalletsKit, Networks, SwkAppLightTheme }, { closeEvent }, { wallets }] = await Promise.all([
    import("@creit.tech/stellar-wallets-kit"),
    import("@creit.tech/stellar-wallets-kit/state"),
    import("./wallets.ts"),
  ]);
  StellarWalletsKit.init({
    modules: wallets(),
    network: Networks.TESTNET,
    theme: { ...SwkAppLightTheme, ...theme },
  });
  return { kit: StellarWalletsKit, close: () => closeEvent.next() };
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

/** So that the list is there when it is asked for. */
export const loadWallets = () => loaded({});

export interface Wallet {
  id: string;
  name: string;
  icon: string;
  /** Whether it can be used right away. If not, its page has it. */
  isHere: boolean;
  url: string;
  /** This page was opened by the wallet's own browser. */
  isAround: boolean;
}

/** The wallets for Stellar, those that are here first. Takes a second at most. */
export async function listWallets(): Promise<Wallet[]> {
  const { kit: all } = await loaded({});
  const wallets = (await all.refreshSupportedWallets()).map(({ id, name, icon, url, isAvailable, isPlatformWrapper }) => ({
    // People know it by the name it had.
    id, name: id === "varial" ? "Varial (Freighter)" : name, icon, url, isHere: isAvailable, isAround: isPlatformWrapper,
  }));
  return wallets.sort((a, b) => Number(b.isHere) - Number(a.isHere));
}

/** Asks a wallet of the list for its account. */
export async function pickWallet(id: string) {
  const { kit: all } = await loaded({});
  all.setWallet(id);
  return (await ask(all.fetchAddress())).address;
}

/** Goes for a wallet on a network that no wallet knows. */
export const TEST = "test-account";

/** An account whose key this browser keeps. */
export function testAccount() {
  const saved = localStorage.getItem(TEST);
  if (saved) return Keypair.fromSecret(saved);
  const fresh = Keypair.random();
  localStorage.setItem(TEST, fresh.secret());
  return fresh;
}

/** A wallet that was picked before, also on another page. It is only asked once there is something to sign. */
export const reopen = (id: string, address: string): StellarSigner => ({
  address,
  signTransaction: async (xdr, options) => {
    if (id === TEST) return contract.basicNodeSigner(testAccount(), options!.networkPassphrase!).signTransaction(xdr, options);
    const { kit: all } = await loaded({});
    all.setWallet(id);
    return ask(all.signTransaction(xdr, options));
  },
});

/** The kit's list of wallets knows only the mouse. This lets the keyboard use it, until the function it gives is called. */
function withKeys(list: HTMLElement, close: () => void) {
  const mend = () => {
    const wallets = [...list.querySelectorAll("li")].filter((item) => !item.role);
    for (const item of wallets) Object.assign(item, { role: "button", tabIndex: 0 });
    if (!list.contains(document.activeElement)) wallets[0]?.focus();
  };
  const press = (e: KeyboardEvent) => {
    if (e.key === "Escape") return close();
    const item = document.activeElement;
    if ((e.key !== "Enter" && e.key !== " ") || !(item instanceof HTMLLIElement) || !list.contains(item)) return;
    e.preventDefault();
    if (!e.repeat) item.click();
  };
  const watch = new MutationObserver(mend);
  watch.observe(list, { childList: true, subtree: true });
  mend();
  addEventListener("keydown", press);
  return () => {
    watch.disconnect();
    removeEventListener("keydown", press);
  };
}

/** Lets the player pick a wallet and an account in it. */
export async function connect(theme: object): Promise<StellarSigner> {
  const from = document.activeElement;
  const { kit: wallet, close } = await loaded(theme);
  const picked = wallet.authModal();
  const keys = withKeys(document.body.lastElementChild as HTMLElement, close);
  const { address } = await ask(picked).finally(() => {
    keys();
    // Once whoever asked has enabled its button again.
    setTimeout(() => from instanceof HTMLElement && from.focus());
  });
  return { address, signTransaction: (xdr, options) => ask(wallet.signTransaction(xdr, options)) };
}
