import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const DEFAULT_RPC = {
  pubnet: "https://mainnet.sorobanrpc.com",
  testnet: "https://soroban-testnet.stellar.org",
};

/** Read configuration from environment variables. Every value has a safe default. */
export function loadConfig(env = process.env) {
  const network = env.NETWORK === "testnet" ? "testnet" : "pubnet";
  const registryPath = env.REGISTRY_PATH ?? require.resolve("vyber-decoder/registry/registry.json");
  return {
    network,
    rpcUrl: env.RPC_URL ?? DEFAULT_RPC[network],
    dbPath: env.DB_PATH ?? `./data/vyber-${network}.db`,
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? "127.0.0.1",
    pollMs: Number(env.POLL_MS ?? 6000),
    /** Ledger to start from on first run. Default: as far back as the RPC keeps events. */
    startLedger: env.START_LEDGER ? Number(env.START_LEDGER) : undefined,
    /** How far back to scan transactions for agent payments on first run (720 ledgers is about one hour). */
    agentBackfillLedgers: Number(env.AGENT_BACKFILL_LEDGERS ?? 720),
    /** RPC calls per second, shared by both loops. Public endpoints rate-limit; raise this on a dedicated RPC. */
    rpcRps: Number(env.RPC_RPS ?? 3),
    /** Comma-separated channel contract ids. Empty: watch channel events from any contract. */
    channelContracts: (env.CHANNEL_CONTRACTS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    registryPath,
    registry: JSON.parse(readFileSync(registryPath, "utf8")),
  };
}
