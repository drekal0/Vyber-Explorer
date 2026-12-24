import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_payments (
  id TEXT PRIMARY KEY,
  tx_hash TEXT NOT NULL,
  ledger INTEGER NOT NULL,
  closed_at TEXT NOT NULL,
  day TEXT NOT NULL,
  protocol TEXT NOT NULL,
  facilitator TEXT,
  submitter TEXT NOT NULL,
  payer TEXT NOT NULL,
  payee TEXT NOT NULL,
  asset TEXT NOT NULL,
  asset_contract TEXT NOT NULL,
  amount INTEGER NOT NULL,
  amount_decimal TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_payments_day ON agent_payments(day);
CREATE INDEX IF NOT EXISTS agent_payments_payee ON agent_payments(payee);

-- Only payments settled by a facilitator in the registry count as agent payments.
CREATE VIEW IF NOT EXISTS confirmed_payments AS
  SELECT * FROM agent_payments WHERE protocol <> 'sponsored-unattributed';

CREATE TABLE IF NOT EXISTS channel_events (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  channel TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  ledger INTEGER NOT NULL,
  closed_at TEXT NOT NULL,
  day TEXT NOT NULL,
  from_addr TEXT,
  to_addr TEXT,
  token TEXT,
  amount INTEGER,
  effective_at_ledger INTEGER
);
CREATE INDEX IF NOT EXISTS channel_events_channel ON channel_events(channel);

CREATE TABLE IF NOT EXISTS corridor_flows (
  id TEXT PRIMARY KEY,
  tx_hash TEXT NOT NULL,
  ledger INTEGER NOT NULL,
  closed_at TEXT NOT NULL,
  day TEXT NOT NULL,
  anchor TEXT NOT NULL,
  country TEXT NOT NULL,
  currency TEXT NOT NULL,
  direction TEXT NOT NULL,
  counterparty TEXT,
  asset TEXT NOT NULL,
  asset_contract TEXT NOT NULL,
  amount INTEGER NOT NULL,
  amount_decimal TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS corridor_flows_day ON corridor_flows(day);

CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function openDb(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  return new Store(db);
}

const day = (closedAt) => closedAt.slice(0, 10);

export class Store {
  constructor(db) {
    this.db = db;
    this.insertPayment = db.prepare(`INSERT OR IGNORE INTO agent_payments
      (id, tx_hash, ledger, closed_at, day, protocol, facilitator, submitter, payer, payee, asset, asset_contract, amount, amount_decimal)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    this.insertChannel = db.prepare(`INSERT OR IGNORE INTO channel_events
      (id, kind, channel, tx_hash, ledger, closed_at, day, from_addr, to_addr, token, amount, effective_at_ledger)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    this.insertFlow = db.prepare(`INSERT OR IGNORE INTO corridor_flows
      (id, tx_hash, ledger, closed_at, day, anchor, country, currency, direction, counterparty, asset, asset_contract, amount, amount_decimal)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  }

  addPayment(p) {
    this.insertPayment.run(p.id, p.txHash, p.ledger, p.closedAt, day(p.closedAt), p.protocol, p.facilitator ?? null,
      p.submitter, p.payer, p.payee, p.asset, p.assetContract, BigInt(p.amount), p.amountDecimal);
  }

  /** Label stored unattributed transfers whose submitter has since been added to the registry. */
  relabel(index) {
    const upd = this.db.prepare("UPDATE agent_payments SET protocol = ?, facilitator = ? WHERE submitter = ? AND protocol = 'sponsored-unattributed'");
    let n = 0;
    this.tx(() => {
      for (const [account, f] of index.facilitatorByAccount) n += Number(upd.run(f.protocol, f.name, account).changes);
    });
    return n;
  }

  addChannelEvent(c) {
    this.insertChannel.run(c.id, c.kind, c.channel, c.txHash, c.ledger, c.closedAt, day(c.closedAt), c.from ?? null,
      c.to ?? null, c.token ?? null, c.amount === undefined ? null : BigInt(c.amount), c.effectiveAtLedger ?? null);
  }

  addFlow(f) {
    this.insertFlow.run(f.id, f.txHash, f.ledger, f.closedAt, day(f.closedAt), f.anchor, f.country, f.currency,
      f.direction, f.counterparty ?? null, f.asset, f.assetContract, BigInt(f.amount), f.amountDecimal);
  }

  getState(key) {
    return this.db.prepare("SELECT value FROM state WHERE key = ?").get(key)?.value;
  }

  setState(key, value) {
    this.db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
  }

  /** Run fn inside one transaction. */
  tx(fn) {
    this.db.exec("BEGIN");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  all(sql, ...params) {
    return this.db.prepare(sql).all(...params);
  }

  get(sql, ...params) {
    return this.db.prepare(sql).get(...params);
  }

  close() {
    this.db.close();
  }
}
