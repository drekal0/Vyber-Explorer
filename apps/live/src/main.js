// Vyber Live on Stellar testnet.
import { Networks } from "@stellar/stellar-sdk";
import { Rpc } from "../../server/src/rpc.js";
import { createLiveServer } from "./server.js";
import { LiveStore } from "./store.js";
import { runTracker } from "./tracker.js";

const env = process.env;
const port = Number(env.PORT ?? 8788);
const host = env.HOST ?? "127.0.0.1";
const rpcUrl = env.RPC_URL ?? "https://soroban-testnet.stellar.org";
const store = new LiveStore(env.DB_PATH ?? "./data/live.db");
const server = createLiveServer(store);
server.listen(port, host, () => {
  console.info(`[live] Vyber Live on http://${host}:${port} (testnet, ${rpcUrl})`);
  if (host === "127.0.0.1") console.info("[live] only this computer can open it. For a workshop on the same wifi: HOST=0.0.0.0 npm run live");
});
const ac = new AbortController();
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { ac.abort(); server.close(); store.close(); process.exit(0); });
await runTracker({ store, rpc: new Rpc(rpcUrl, { rps: Number(env.RPC_RPS ?? 3) }), passphrase: Networks.TESTNET, signal: ac.signal });
