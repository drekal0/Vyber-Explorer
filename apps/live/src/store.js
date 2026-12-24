import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { explainFailure } from "./explain.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (code TEXT PRIMARY KEY, title TEXT NOT NULL, host_hash TEXT NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS attendees (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, address TEXT NOT NULL, token_hash TEXT NOT NULL,
  joined_at INTEGER NOT NULL, funded_at INTEGER, help_message TEXT, help_title TEXT, help_fix TEXT, help_at INTEGER,
  UNIQUE (code, address));
CREATE TABLE IF NOT EXISTS observations (
  tx_hash TEXT NOT NULL, op INTEGER NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, contract_id TEXT, function_name TEXT,
  ok INTEGER NOT NULL, failure TEXT, ledger INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (tx_hash, op));
CREATE INDEX IF NOT EXISTS observations_source ON observations(source, at);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
export const SESSION_MS = 12 * 3600_000;
const QUIET_MS = 10 * 60_000;
export const MAX_ATTENDEES = 300;

const sha = (t) => createHash("sha256").update(String(t)).digest("hex");
const same = (token, hashHex) => timingSafeEqual(Buffer.from(sha(token), "hex"), Buffer.from(hashHex, "hex"));
const newToken = () => randomBytes(24).toString("base64url");

export class LiveStore {
  constructor(path = ":memory:", now = Date.now) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
    this.now = now;
  }
  run(sql, ...p) { return this.db.prepare(sql).run(...p); }
  get(sql, ...p) { return this.db.prepare(sql).get(...p); }
  all(sql, ...p) { return this.db.prepare(sql).all(...p); }
  getState(k) { return this.get("SELECT value FROM state WHERE key = ?", k)?.value; }
  setState(k, v) { this.run("INSERT INTO state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", k, String(v)); }
  close() { this.db.close(); }

  createSession(title) {
    const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    const hostToken = newToken();
    this.run("INSERT INTO sessions (code, title, host_hash, created_at) VALUES (?, ?, ?, ?)", code, title, sha(hostToken), this.now());
    return { code, hostToken };
  }
  session(code) { return this.get("SELECT * FROM sessions WHERE code = ?", String(code).toUpperCase()); }
  isOpen(s) { return Boolean(s) && !s.ended_at && this.now() - s.created_at < SESSION_MS; }
  hasOpenSession() { return this.get("SELECT COUNT(*) AS n FROM sessions WHERE ended_at IS NULL AND created_at > ?", this.now() - SESSION_MS).n > 0; }
  isHost(s, token) { return Boolean(token) && same(token, s.host_hash); }
  end(s) { this.run("UPDATE sessions SET ended_at = ? WHERE code = ?", this.now(), s.code); }

  join(s, name, address) {
    const token = newToken();
    this.run("INSERT INTO attendees (code, name, address, token_hash, joined_at) VALUES (?, ?, ?, ?, ?)", s.code, name, address, sha(token), this.now());
    return token;
  }
  attendee(s, token) { return token ? this.get("SELECT * FROM attendees WHERE code = ? AND token_hash = ?", s.code, sha(token)) : undefined; }
  setHelp(a, message, explanation) {
    this.run("UPDATE attendees SET help_message = ?, help_title = ?, help_fix = ?, help_at = ? WHERE id = ?", message, explanation?.title ?? null, explanation?.fix ?? null, this.now(), a.id);
  }
  clearHelp(code, id) { this.run("UPDATE attendees SET help_message = NULL, help_title = NULL, help_fix = NULL, help_at = NULL WHERE id = ? AND code = ?", id, code); }

  unfunded() {
    return this.all(`SELECT DISTINCT a.address FROM attendees a JOIN sessions s ON s.code = a.code
      WHERE a.funded_at IS NULL AND s.ended_at IS NULL AND s.created_at > ? LIMIT 200`, this.now() - SESSION_MS).map((r) => r.address);
  }
  markFunded(address) { this.run("UPDATE attendees SET funded_at = ? WHERE address = ? AND funded_at IS NULL", this.now(), address); }

  addObservations(list) {
    const ins = this.db.prepare("INSERT OR IGNORE INTO observations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    this.db.exec("BEGIN");
    try {
      list.forEach((o, i) => ins.run(o.txHash, o.op ?? i, o.source, o.kind, o.contractId ?? null, o.functionName ?? null, o.ok ? 1 : 0, o.failure ?? null, o.ledger, o.at));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  /** Everyone's activity is kept briefly so people can join late; strangers' activity is then deleted. */
  prune() {
    this.run("DELETE FROM observations WHERE at < ? AND source NOT IN (SELECT address FROM attendees)", this.now() - SESSION_MS);
  }

  /** Where one attendee is, worked out from chain activity since the session began. */
  progress(s, a) {
    const obs = this.all("SELECT * FROM observations WHERE source = ? AND at >= ? AND at <= ? ORDER BY ledger, op", a.address,
      Math.floor(s.created_at / 1000) * 1000, s.ended_at ?? s.created_at + SESSION_MS);
    const deploys = obs.filter((o) => o.kind === "deploy" && o.ok);
    const own = new Set(deploys.map((o) => o.contract_id));
    const call = obs.find((o) => o.kind === "invoke" && o.ok && own.has(o.contract_id));
    const last = obs.at(-1);
    const step = (o) => (o ? { done: true, at: o.at, txHash: o.tx_hash, contractId: o.contract_id } : { done: false });
    const steps = {
      funded: a.funded_at || obs.length ? { done: true, at: a.funded_at ?? obs[0].at } : { done: false },
      deployed: step(deploys[0]),
      called: step(call),
    };
    let problem = null;
    if (a.help_at) {
      problem = { from: "attendee", at: a.help_at, message: a.help_message, title: a.help_title ?? "Asked for help", fix: a.help_fix };
    } else if (last && !last.ok) {
      problem = { from: "chain", at: last.at, txHash: last.tx_hash, code: last.failure, ...explainFailure(last.failure) };
    }
    const lastAt = Math.max(a.joined_at, a.funded_at ?? 0, last?.at ?? 0);
    let status = "working";
    if (problem) status = "stuck";
    else if (steps.called.done) status = "done";
    else if (this.now() - lastAt > QUIET_MS) status = "quiet";
    return { id: a.id, name: a.name, address: a.address, status, steps, problem, lastAt, failures: obs.filter((o) => !o.ok).length };
  }
  board(s) {
    const rank = { stuck: 0, quiet: 1, working: 2, done: 3 };
    return this.all("SELECT * FROM attendees WHERE code = ? ORDER BY joined_at", s.code).map((a) => this.progress(s, a))
      .sort((x, y) => rank[x.status] - rank[y.status] || x.lastAt - y.lastAt);
  }
}
