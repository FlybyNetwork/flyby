// How far the guard's three oracles on testnet are from Binance's price, to set how far a settled price may be from the guard's.
// Usage: node evidence/guard-bound.ts [minutes]    prints one line of JSON a minute
import { Account, Contract, nativeToScVal, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { REFLECTOR } from "../gateway/src/reflector.ts";

const server = new rpc.Server("https://soroban-testnet.stellar.org");
const nobody = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
const REDSTONE = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3", CHAINLINK = "CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4";
const IDS = { BTC: "01a0b4d9200003320000000000000000", XLM: "017be2f55a0003320000000000000000" };

async function view(contract: string, method: string, ...args: xdr.ScVal[]) {
  const tx = new TransactionBuilder(nobody, { fee: "100", networkPassphrase: "Test SDF Network ; September 2015" }).addOperation(new Contract(contract).call(method, ...args)).setTimeout(60).build();
  const said = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(said)) throw new Error("error" in said ? said.error.split("\n")[0] : "no answer");
  return scValToNative(said.result!.retval);
}
const asked = async (what: Promise<{ price: number; at: number }>) => what.catch((e: Error) => ({ error: e.message.slice(0, 80) }));

async function look(asset: "BTC" | "XLM") {
  const other = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(asset)]);
  const [binance, reflector, redstone, chainlink] = await Promise.all([
    fetch(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${asset}USDT`).then((r) => r.json()).then((r) => Number(r.price)),
    asked(view(REFLECTOR, "lastprice", other).then((r) => ({ price: Number(r.price) / 1e14, at: Number(r.timestamp) }))),
    asked(view(REDSTONE, "read_price_data_for_feed", nativeToScVal(asset)).then((r) => ({ price: Number(r.price) / 1e8, at: Number(r.package_timestamp) / 1000 }))),
    asked(view(CHAINLINK, "latest_round", xdr.ScVal.scvBytes(Buffer.from(IDS[asset].padEnd(64, "0"), "hex")), nativeToScVal(8, { type: "u32" })).then((r) => ({ price: Number(r.answer) / 1e8, at: Number(r.timestamp) }))),
  ]);
  return { asset, now: Math.round(Date.now() / 1000), binance, reflector, redstone, chainlink };
}

for (let left = Number(process.argv[2] ?? 1); left > 0; left--) {
  for (const asset of ["BTC", "XLM"] as const) console.log(JSON.stringify(await look(asset).catch((e) => ({ asset, error: String(e) }))));
  if (left > 1) await new Promise((done) => setTimeout(done, 60_000));
}
