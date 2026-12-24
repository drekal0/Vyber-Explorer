// Live mode: index Stellar RPC and serve the free API and dashboard.
import { createApiServer } from "./api.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { prepareRegistry, runIndexer } from "./indexer.js";
import { Rpc } from "./rpc.js";

const config = loadConfig();
const store = openDb(config.dbPath);
const { resolved, index } = await prepareRegistry(config);

console.info(`[vyber] network=${config.network} rpc=${config.rpcUrl} db=${config.dbPath}`);
console.info(`[vyber] tracking ${index.assetByContract.size} assets, ${index.facilitatorByAccount.size} facilitator accounts, ${index.anchorByName.size} anchors`);

const relabelled = store.relabel(index);
if (relabelled) console.info(`[vyber] ${relabelled} stored transfers now attributed to registry facilitators`);

const server = createApiServer(store, { mode: "live", network: config.network, registry: resolved });
server.listen(config.port, config.host, () => console.info(`[vyber] dashboard and API on http://${config.host}:${config.port}`));

const ac = new AbortController();
for (const s of ["SIGINT", "SIGTERM"]) {
  process.on(s, () => {
    ac.abort();
    server.close();
    store.close();
    process.exit(0);
  });
}

const rpc = new Rpc(config.rpcUrl, { rps: config.rpcRps });
await runIndexer({ config, rpc, store, index, signal: ac.signal });
