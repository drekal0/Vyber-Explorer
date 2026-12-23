/** Minimal Stellar RPC client: only the three methods the indexer needs. */
export class Rpc {
  constructor(url, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
    this.url = url;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
  }

  async call(method, params) {
    const res = await this.fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`RPC ${method}: HTTP ${res.status}`);
    const body = await res.json();
    if (body.error) throw new Error(`RPC ${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
    return body.result;
  }

  getLatestLedger() {
    return this.call("getLatestLedger");
  }

  getHealth() {
    return this.call("getHealth");
  }

  getEvents({ startLedger, cursor, filters, limit = 1000 }) {
    const params = { filters, pagination: { limit } };
    if (cursor) params.pagination.cursor = cursor;
    else params.startLedger = startLedger;
    return this.call("getEvents", params);
  }

  getTransaction(hash) {
    return this.call("getTransaction", { hash });
  }
}
