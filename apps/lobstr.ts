import { type ModuleInterface, ModuleType } from "@creit.tech/stellar-wallets-kit/types";

interface Answer {
  isConnected?: boolean;
  publicKey?: string;
  connectionKey?: string;
  signedData?: string;
  error?: unknown;
}

/** Asks the extension, which hears what this window posts to itself and answers the same way. Without `within` a person may take their time. */
function ask(type: string, more: object = {}, within?: number) {
  const messageId = Date.now() + Math.random();
  return new Promise<Answer>((done, fail) => {
    const ended = new AbortController();
    const timer = within === undefined ? undefined : setTimeout(() => {
      ended.abort();
      fail(new Error(`LOBSTR said nothing in ${within} ms`));
    }, within);
    addEventListener("message", ({ source, data }: MessageEvent) => {
      // The extension spells it `messagedId`.
      if (source !== window || data?.source !== "LOBSTR_EXTERNAL_MSG_RESPONSE" || data.messagedId !== messageId) return;
      ended.abort();
      clearTimeout(timer);
      if (data.error) fail(data.error);
      else done(data);
    }, { signal: ended.signal });
    window.postMessage({ source: "LOBSTR_EXTERNAL_MSG_REQUEST", messageId, type, version: 1, ...more }, location.origin);
  });
}

const cannot = (what: string) => Promise.reject({ code: -3, message: `LOBSTR cannot ${what} here` });

/** LOBSTR's browser extension. */
export class Lobstr implements ModuleInterface {
  moduleType = ModuleType.HOT_WALLET;
  productId = "lobstr";
  productName = "LOBSTR";
  productUrl = "https://lobstr.co";
  productIcon = "https://stellar.creit.tech/wallet-icons/lobstr.png";
  #connection = "";

  /** The kit waits a second for this. */
  async isAvailable(within = 900) {
    if ((window as { lobstrSignerExtension?: boolean }).lobstrSignerExtension) return true;
    return ask("REQUEST_CONNECTION_STATUS", {}, within).then((a) => !!a.isConnected, () => false);
  }

  async getAddress() {
    const { publicKey, connectionKey = "" } = await ask("REQUEST_ACCESS");
    if (!publicKey) throw new Error("LOBSTR gave no account");
    this.#connection = connectionKey;
    return { address: publicKey };
  }

  /** It signs with the account it gave, for the network it is set to. */
  async signTransaction(xdr: string) {
    // It gives the page a new key for each visit.
    if (!this.#connection) await this.getAddress();
    const { signedData } = await ask("SIGN", { dataToSign: xdr, connectionKey: this.#connection, signType: "transaction" });
    if (!signedData) throw new Error("LOBSTR signed nothing");
    return { signedTxXdr: signedData };
  }

  signAuthEntry = () => cannot("sign that");
  signMessage = () => cannot("sign a message");
  getNetwork = () => cannot("say which network it is on");
}
