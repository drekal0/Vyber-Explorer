import { Asset, Networks } from "@stellar/stellar-sdk";
import type { NetworkName, Registry, RegistryAnchor } from "./types.js";

export const PASSPHRASES: Record<NetworkName, string> = {
  pubnet: Networks.PUBLIC,
  testnet: Networks.TESTNET,
};

/** Fill in each asset's Stellar Asset Contract id for the given network. */
export function resolveRegistry(registry: Registry, network: NetworkName): Registry {
  const passphrase = PASSPHRASES[network];
  return {
    ...registry,
    assets: registry.assets.map((a) => ({
      ...a,
      contracts: { ...a.contracts, [network]: a.contracts?.[network] ?? new Asset(a.code, a.issuer).contractId(passphrase) },
    })),
  };
}

/** Lookup tables built once from a resolved registry. */
export interface RegistryIndex {
  network: NetworkName;
  assetByContract: Map<string, Registry["assets"][number]>;
  facilitatorByAccount: Map<string, Registry["facilitators"][number]>;
  anchorByAccount: Map<string, RegistryAnchor>;
  anchorByName: Map<string, RegistryAnchor>;
}

export function indexRegistry(registry: Registry, network: NetworkName): RegistryIndex {
  const resolved = resolveRegistry(registry, network);
  const idx: RegistryIndex = {
    network,
    assetByContract: new Map(),
    facilitatorByAccount: new Map(),
    anchorByAccount: new Map(),
    anchorByName: new Map(),
  };
  for (const a of resolved.assets) {
    const c = a.contracts?.[network];
    if (c) idx.assetByContract.set(c, a);
  }
  for (const f of resolved.facilitators.filter((f) => f.network === network)) {
    for (const acct of f.accounts) idx.facilitatorByAccount.set(acct, f);
  }
  for (const an of resolved.anchors.filter((a) => a.network === network)) {
    idx.anchorByName.set(an.name, an);
    for (const acct of an.accounts) idx.anchorByAccount.set(acct, an);
  }
  return idx;
}

/** The fields we need from a SEP-1 stellar.toml. */
export interface StellarTomlInfo {
  accounts: string[];
  currencies: { code: string; issuer: string }[];
}

/**
 * Minimal reader for the parts of a SEP-1 stellar.toml we use: the top-level
 * ACCOUNTS array and code/issuer inside each [[CURRENCIES]] table.
 * Not a general TOML parser.
 */
export function parseStellarToml(text: string): StellarTomlInfo {
  const out: StellarTomlInfo = { accounts: [], currencies: [] };
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, "").trim());
  let section = "";
  let current: { code?: string; issuer?: string } | null = null;
  const flush = () => {
    if (current?.code && current.issuer) out.currencies.push({ code: current.code, issuer: current.issuer });
    current = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (line.startsWith("[")) {
      flush();
      section = line.replace(/^\[+|\]+$/g, "").trim();
      if (section === "CURRENCIES") current = {};
      continue;
    }
    const m = line.match(/^([A-Za-z_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    const [, key, rawValue] = m;
    if (section === "" && key === "ACCOUNTS") {
      let value = rawValue;
      while (!value.includes("]") && i + 1 < lines.length) value += lines[++i];
      out.accounts.push(...(value.match(/G[A-Z2-7]{55}/g) ?? []));
    } else if (section === "CURRENCIES" && current) {
      const str = rawValue.match(/^"(.*)"$/)?.[1];
      if (key === "code" && str) current.code = str;
      if (key === "issuer" && str) current.issuer = str;
    }
  }
  flush();
  return out;
}

/** Fetch and parse an anchor's stellar.toml from its home domain. */
export async function fetchStellarToml(homeDomain: string, fetchImpl: typeof fetch = fetch): Promise<StellarTomlInfo> {
  const res = await fetchImpl(`https://${homeDomain}/.well-known/stellar.toml`);
  if (!res.ok) throw new Error(`stellar.toml for ${homeDomain}: HTTP ${res.status}`);
  return parseStellarToml(await res.text());
}

/**
 * Add accounts and local-currency assets that anchors publish in their stellar.toml.
 * Anchors without a homeDomain are left as they are. Failures are reported, not thrown.
 */
export async function expandAnchorsFromToml(
  registry: Registry,
  opts: { fetchImpl?: typeof fetch; localCurrencyCodes?: string[] } = {},
): Promise<{ registry: Registry; errors: string[] }> {
  const errors: string[] = [];
  const assets = [...registry.assets];
  const anchors: RegistryAnchor[] = [];
  for (const anchor of registry.anchors) {
    if (!anchor.homeDomain) {
      anchors.push(anchor);
      continue;
    }
    try {
      const toml = await fetchStellarToml(anchor.homeDomain, opts.fetchImpl);
      anchors.push({ ...anchor, accounts: [...new Set([...anchor.accounts, ...toml.accounts])] });
      const codes = new Set(opts.localCurrencyCodes ?? [anchor.currency]);
      for (const c of toml.currencies) {
        if (!codes.has(c.code)) continue;
        if (assets.some((a) => a.code === c.code && a.issuer === c.issuer)) continue;
        assets.push({ code: c.code, issuer: c.issuer, label: c.code, kind: "local-currency", anchor: anchor.name });
      }
    } catch (e) {
      errors.push(`${anchor.name}: ${(e as Error).message}`);
      anchors.push(anchor);
    }
  }
  return { registry: { ...registry, assets, anchors }, errors };
}
