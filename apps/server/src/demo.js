// Demo mode: generate labelled sample data through the real pipeline and serve the dashboard.
// Use this when you have no RPC access. Run `npm start` for live mainnet data.
import { createApiServer } from "./api.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { seedDemo } from "./demo-data.js";

const config = loadConfig();
const store = openDb(":memory:");
const { resolved } = await seedDemo(store, config.registry);
const server = createApiServer(store, { mode: "demo", network: "pubnet", registry: resolved });
server.listen(config.port, config.host, () => {
  console.info(`[agentpay] DEMO data (generated locally, not real activity)`);
  console.info(`[agentpay] dashboard and API on http://${config.host}:${config.port}`);
});
