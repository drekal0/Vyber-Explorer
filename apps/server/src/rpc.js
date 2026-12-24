/**
 * Minimal Stellar RPC client with rate limiting and retries.
 *
 * Public RPC endpoints rate-limit hard (HTTP 429), so every call waits its turn
 * (`rps` calls per second at most) and retries 429, 5xx and network errors with
 * exponential backoff, honouring Retry-After when the server sends it.
 */
export class Rpc {
  constructor(url, { fetchImpl = fetch, timeoutMs = 20000, rps = 4, maxRetries = 6, baseDelayMs = 1000, log = console } = {}) {
    this.url = url;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.minGapMs = rps > 0 ? 1000 / rps : 0;
    this.maxRetries = maxRetries;
    this.baseDelayMs = baseDelayMs;
    this.log = log;
    this.nextId = 1;
    this.nextSlot = 0;
    this.stats = { calls: 0, retries: 0 };
  }

  /** Wait until this call may start, keeping calls at most `rps` per second. */
  async throttle() {
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.minGapMs;
    if (slot > now) await sleep(slot - now);
  }

  async call(method, params) {
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      this.stats.calls++;
      let retryAfterMs;
      let err;
      try {
        const res = await this.fetch(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (res.ok) {
          const body = await res.json();
          if (!body.error) return body.result;
          // JSON-RPC errors are not retried: they mean a bad request, not a busy server.
          const e = new Error(`RPC ${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
          e.rpcError = body.error;
          throw e;
        }
        err = new Error(`RPC ${method}: HTTP ${res.status}`);
        err.status = res.status;
        if (res.status !== 429 && res.status < 500) throw err;
        const ra = Number(res.headers.get("retry-after"));
        if (Number.isFinite(ra) && ra > 0) retryAfterMs = ra * 1000;
      } catch (e) {
        if (e.rpcError || (e.status && e.status !== 429 && e.status < 500)) throw e;
        err = e;
      }
      if (attempt >= this.maxRetries) throw err;
      this.stats.retries++;
      const backoff = retryAfterMs ?? Math.min(30000, this.baseDelayMs * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      // Slow every later call down too, so a busy endpoint gets breathing room.
      this.nextSlot = Math.max(this.nextSlot, Date.now() + backoff);
      await sleep(backoff);
    }
  }

  getLatestLedger() {
    return this.call("getLatestLedger");
  }

  getHealth() {
    return this.call("getHealth");
  }

  getEvents({ startLedger, endLedger, cursor, filters, limit = 1000 }) {
    const params = { filters, pagination: { limit } };
    if (cursor) {
      params.pagination.cursor = cursor;
    } else {
      params.startLedger = startLedger;
      if (endLedger) params.endLedger = endLedger;
    }
    return this.call("getEvents", params);
  }

  getTransactions({ startLedger, cursor, limit = 200 }) {
    const params = { pagination: { limit } };
    if (cursor) params.pagination.cursor = cursor;
    else params.startLedger = startLedger;
    return this.call("getTransactions", params);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
