// The block explorer that every link to Stellar testnet leads to. It answers any address with a page, so a wrong path doesn't show by its status.

export const EXPLORER = "https://testnet.stellarindex.io";
/** Its page at the explorer, of a contract or an account. */
export const pageOf = (address: string) => `${EXPLORER}/${address.startsWith("C") ? "contracts" : "accounts"}/${address}`;
export const txPage = (tx: string) => `${EXPLORER}/transactions/${tx}`;
export const ledgerPage = (ledger: number) => `${EXPLORER}/ledgers/${ledger}`;
