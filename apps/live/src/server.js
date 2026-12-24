import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { StrKey } from "@stellar/stellar-sdk";
import { explainMessage, redact } from "./explain.js";
import { MAX_ATTENDEES } from "./store.js";

const file = (n) => readFileSync(new URL(`../public/${n}`, import.meta.url));
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/join": ["join.html", "text/html; charset=utf-8"],
  "/host": ["host.html", "text/html; charset=utf-8"],
  "/live.css": ["live.css", "text/css; charset=utf-8"],
  "/live.js": ["live.js", "text/javascript; charset=utf-8"],
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const need = (ok, status, message) => { if (!ok) throw new HttpError(status, message); };

async function readJson(req) {
  let body = "";
  for await (const c of req) {
    body += c;
    need(body.length <= 16384, 413, "That is too much text. Paste only the last 20 lines.");
  }
  try {
    return JSON.parse(body || "{}");
  } catch {
    throw new HttpError(400, "The request was not valid JSON.");
  }
}

/** One CSV cell. A leading = + - @ is neutralised so a name cannot run as a spreadsheet formula. */
export function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportCsv(board) {
  const iso = (t) => (t ? new Date(t).toISOString() : "");
  const rows = [["name", "address", "status", "funded_at", "deployed_at", "contract_id", "deploy_tx", "called_at", "call_tx", "failed_transactions"]];
  for (const a of board) {
    rows.push([a.name, a.address, a.status, iso(a.steps.funded.at), iso(a.steps.deployed.at), a.steps.deployed.contractId, a.steps.deployed.txHash, iso(a.steps.called.at), a.steps.called.txHash, a.failures]);
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

export function createLiveServer(store, { mode = "live" } = {}) {
  const token = (req) => req.headers["x-token"];
  const clean = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

  async function api(req, url) {
    if (req.method === "POST" && url.pathname === "/api/sessions") {
      const title = clean((await readJson(req)).title, 80);
      need(title, 400, "Give the workshop a name.");
      return store.createSession(title);
    }
    if (url.pathname === "/api/health") {
      return { mode, latestLedger: Number(store.getState("latestLedger") ?? 0) || null, readAt: Number(store.getState("readAt") ?? 0) || null };
    }
    const m = /^\/api\/sessions\/([A-Za-z0-9]{6})(?:\/(join|me|help|board|report|clear|end))?$/.exec(url.pathname);
    need(m, 404, "Not found.");
    const s = store.session(m[1]);
    need(s, 404, "No workshop has that code. Check it with the instructor.");
    const action = m[2];
    const about = { code: s.code, title: s.title, open: store.isOpen(s), mode };

    if (req.method === "GET") {
      if (!action) return about;
      if (action === "me") {
        const a = store.attendee(s, token(req));
        need(a, 401, "Join the workshop first.");
        return { ...about, me: store.progress(s, a) };
      }
      need(action === "board" || action === "report", 405, "Not allowed.");
      need(store.isHost(s, token(req)), 401, "Open the host link you were given when you created this workshop.");
      const board = store.board(s);
      return action === "report" ? { csv: reportCsv(board) } : { ...about, readAt: Number(store.getState("readAt") ?? 0) || null, attendees: board };
    }

    need(req.method === "POST", 405, "Not allowed.");
    const body = await readJson(req);
    if (action === "clear" || action === "end") {
      need(store.isHost(s, token(req)), 401, "Only the host can do that.");
      if (action === "end") store.end(s);
      else store.clearHelp(s.code, Number(body.id));
      return { ok: true };
    }
    need(store.isOpen(s), 409, "This workshop has ended.");
    if (action === "join") {
      const name = clean(body.name, 40);
      const address = clean(body.address, 80);
      need(name, 400, "Enter your name.");
      need(!/^S[A-Z2-7]{55}$/.test(address), 400, "That is your SECRET key. Never share it. Paste the address that starts with G.");
      need(StrKey.isValidEd25519PublicKey(address), 400, "That is not a Stellar address. It starts with G and has 56 characters.");
      need(store.get("SELECT COUNT(*) AS n FROM attendees WHERE code = ?", s.code).n < MAX_ATTENDEES, 409, "This workshop is full.");
      need(!store.get("SELECT 1 AS x FROM attendees WHERE code = ? AND address = ?", s.code, address), 409, "Someone already joined with that address. Use your own.");
      return { token: store.join(s, name, address) };
    }
    if (action === "help") {
      const a = store.attendee(s, token(req));
      need(a, 401, "Join the workshop first.");
      if (body.resolved) {
        store.clearHelp(s.code, a.id);
        return { ok: true };
      }
      const message = redact(typeof body.message === "string" ? body.message.trim() : "").slice(-3000);
      const explanation = message ? explainMessage(message) : null;
      store.setHelp(a, message || null, explanation);
      return { explanation };
    }
    throw new HttpError(404, "Not found.");
  }

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    try {
      if (url.pathname.startsWith("/api/")) {
        const out = await api(req, url);
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(out));
        return;
      }
      const page = STATIC[url.pathname];
      need(page && (req.method === "GET" || req.method === "HEAD"), 404, "Not found.");
      res.writeHead(200, { "content-type": page[1], "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
      res.end(file(page[0]));
    } catch (e) {
      if (!e.status) console.error(e);
      res.writeHead(e.status ?? 500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.status ? e.message : "Something went wrong on the server." }));
    }
  });
}
