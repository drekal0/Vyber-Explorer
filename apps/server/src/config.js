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
  const registryPath = env.REGISTRY_PATH ?? require.resolve("stellar-agentpay-decoder/registry/registry.json");
  return {
    network,
    rpcUrl: env.RPC_URL ?? DEFAULT_RPC[network],
    dbPath: env.DB_PATH ?? `./data/agentpay-${network}.db`,
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? "127.0.0.1",
    pollMs: Number(env.POLL_MS ?? 6000),
    /** Ledger to start from on first run. Default: as far back as the RPC keeps events. */
    startLedger: env.START_LEDGER ? Number(env.START_LEDGER) : undefined,
    /** Concurrent getTransaction calls when classifying transfers. */
    txConcurrency: Number(env.TX_CONCURRENCY ?? 8),
    /** Comma-separated channel contract ids. Empty: watch channel events from any contract. */
    channelContracts: (env.CHANNEL_CONTRACTS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    registryPath,
    registry: JSON.parse(readFileSync(registryPath, "utf8")),
  };
}
