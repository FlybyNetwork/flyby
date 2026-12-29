# Security

Flyby is a testnet prototype that nobody has audited. Don't put anything of value on it. What we know could go wrong is at
<https://flyby.network/security/>.

Found something else? Please don't open an issue for it. Press **Report a vulnerability** under this repository's
**Security** tab, and only we will see it. Say which commit you looked at and how to repeat it.

We fix the newest commit of `main` only.

## Packages we leave out

Stellar Wallets Kit also has modules for WalletConnect, Reown and HOT Wallet. No page of ours loads them, but they bring some 300
packages, and `npm audit` had 33 warnings on them and on Freighter's package. So `overrides` in `package.json` does two things:

| Package | What is there instead | Why nothing misses it |
|---|---|---|
| `@reown/appkit`, `@walletconnect/sign-client`, `@hot-wallet/sdk` | `fs@0.0.1-security`, npm's own empty package | `apps/wallets.ts` lists the wallets we offer, and these aren't among them. Every page builds to the same bytes with and without them |
| `semver` 7.7.1, which Freighter's package asks for | 7.8.6, which has the fix | The file we load from that package doesn't use it |

On 29 December 2026 `npm audit` then found nothing. To offer one of those wallets, take its line out of `overrides` first.
