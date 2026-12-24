import { test } from "node:test";
import assert from "node:assert/strict";
import { Asset, Keypair, Networks, xdr } from "@stellar/stellar-sdk";
import { explainFailure, explainMessage, redact } from "../src/explain.js";
import { PASSPHRASE, deploy, invoke, payment, upload } from "../src/fixtures.js";
import { accountKey, contractIdFromPreimage, observe } from "../src/observe.js";
import { createLiveServer, csvCell } from "../src/server.js";
import { LiveStore, SESSION_MS } from "../src/store.js";
import { recordPage, runTracker } from "../src/tracker.js";

test("contract ids are computed the way the network does it", () => {
  const usdc = new Asset("USDC", "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN");
  const pre = xdr.ContractIdPreimage.contractIdPreimageFromAsset(usdc.toXDRObject());
  assert.equal(contractIdFromPreimage(pre, Networks.PUBLIC), usdc.contractId(Networks.PUBLIC));
});

test("observe reads uploads, deploys, calls and failures, and ignores the rest", () => {
  const kp = Keypair.random();
  const d = deploy(kp);
  assert.equal(observe(upload(kp), PASSPHRASE)[0].kind, "upload");
  assert.equal(observe(d, PASSPHRASE)[0].contractId, d.contractId);
  const call = observe(invoke(kp, d.contractId), PASSPHRASE)[0];
  assert.deepEqual([call.kind, call.functionName, call.ok, call.source], ["invoke", "increment", true, kp.publicKey()]);
  assert.equal(observe(invoke(kp, d.contractId, { fail: "invokeHostFunctionTrapped" }), PASSPHRASE)[0].failure, "invokeHostFunctionTrapped");
  assert.equal(observe(invoke(kp, d.contractId, { fail: "txBadSeq" }), PASSPHRASE)[0].failure, "txBadSeq");
  assert.deepEqual(observe(payment(kp), PASSPHRASE), []);
});

test("an attendee moves through the steps, gets stuck, and recovers", () => {
  const store = new LiveStore();
  const s = store.session(store.createSession("W").code);
  const kp = Keypair.random(), other = Keypair.random();
  const a = store.attendee(s, store.join(s, "Ada", kp.publicKey()));
  const now = () => store.board(s)[0];
  assert.equal(now().steps.funded.done, false);
  const d = deploy(kp), theirs = deploy(other);
  recordPage(store, [upload(kp), d, theirs], PASSPHRASE);
  assert.equal(now().steps.deployed.contractId, d.contractId);
  recordPage(store, [invoke(kp, theirs.contractId)], PASSPHRASE);
  assert.equal(now().steps.called.done, false, "calling someone else's contract does not finish the step");
  recordPage(store, [invoke(kp, d.contractId, { fail: "invokeHostFunctionTrapped" })], PASSPHRASE);
  assert.equal(now().status, "stuck");
  assert.equal(now().problem.from, "chain");
  recordPage(store, [invoke(kp, d.contractId)], PASSPHRASE);
  assert.equal(now().status, "done");
  assert.equal(now().failures, 1);
  store.setHelp(a, "help", null);
  assert.equal(now().status, "stuck");
  store.clearHelp(s.code, a.id);
  assert.equal(now().status, "done");
  store.close();
});

test("late joiners keep earlier work, and work from before the session does not count", () => {
  const store = new LiveStore();
  const old = Keypair.random(), late = Keypair.random();
  recordPage(store, [deploy(old, { at: Date.now() - 3600_000 })], PASSPHRASE);
  const s = store.session(store.createSession("W").code);
  recordPage(store, [deploy(late)], PASSPHRASE);
  store.join(s, "Old", old.publicKey());
  store.join(s, "Late", late.publicKey());
  const by = Object.fromEntries(store.board(s).map((a) => [a.name, a.steps.deployed.done]));
  assert.deepEqual(by, { Old: false, Late: true });
  store.close();
});

test("someone silent for over ten minutes is marked quiet, and sessions close by themselves", () => {
  let t = Date.now();
  const store = new LiveStore(":memory:", () => t);
  const s = store.session(store.createSession("W").code);
  store.join(s, "Q", Keypair.random().publicKey());
  t += 11 * 60_000;
  assert.equal(store.board(s)[0].status, "quiet");
  t += SESSION_MS;
  assert.equal(store.isOpen(s), false);
  assert.equal(store.hasOpenSession(), false);
  store.close();
});

test("common beginner errors are explained, unknown ones are not guessed", () => {
  const cases = {
    "error[E0463]: can't find crate for `core`": /cannot build/,
    "bash: stellar: command not found": /Stellar CLI/,
    "Command 'stellar' not found, but can be installed with:\nsudo apt install seqan-apps": /Stellar CLI/,
    "zsh: command not found: stellar": /Stellar CLI/,
    "'stellar' is not recognized as an internal or external command": /Stellar CLI/,
    "stellar : The term 'stellar' is not recognized as the name of a cmdlet": /Stellar CLI/,
    "Command 'cargo' not found, but can be installed with:\nsudo apt install cargo": /Rust is not installed/,
    "sh: 1: rustup: not found": /Rust is not installed/,
    "$ stellar contract build\nerror: linker `cc` not found": /C build tool/,
    "$ stellar contract invoke\nerror: contract not found": /contract was not found/,
    "error: linker `cc` not found": /C build tool/,
    "error: could not find `Cargo.toml` in `/home/x`": /wrong folder/,
    "error: `cargo metadata` exited with an error: error: could not find `Cargo.toml` in `/home/x` or any parent directory": /wrong folder/,
    "Uploading contract WASM\nerror: reading file target/wasm32v1-none/release/counter.wasm: No such file or directory (os error 2)": /built contract file/,
    "HostError: Error(Contract, #1)": /number 1/,
    "HostError: Error(WasmVm, MissingValue)": /no function/,
    "error: Account not found: GABC": /does not exist/,
    "error sending request for url: dns error": /could not reach/,
  };
  for (const [text, title] of Object.entries(cases)) assert.match(explainMessage(text)?.title ?? "none", title, text);
  assert.equal(explainMessage("thread 'main' panicked"), null);
  assert.match(explainFailure("somethingNew").title, /somethingNew/);
});

test("the API protects the board, refuses secret keys and never stores them", async () => {
  const store = new LiveStore();
  const server = createLiveServer(store);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/api/sessions`;
  const call = async (path, { token, body } = {}) => {
    const r = await fetch(base + path, { method: body ? "POST" : "GET", headers: token ? { "x-token": token } : {}, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const host = await call("", { body: { title: "W" } });
  const kp = Keypair.random();
  const secret = await call(`/${host.code}/join`, { body: { name: "A", address: kp.secret() } });
  assert.equal(secret.status, 400);
  assert.match(secret.error, /SECRET/);
  assert.equal((await call(`/${host.code}/join`, { body: { name: "A", address: "nope" } })).status, 400);
  const me = await call(`/${host.code}/join`, { body: { name: "=cmd()", address: kp.publicKey() } });
  assert.equal((await call(`/${host.code}/join`, { body: { name: "B", address: kp.publicKey() } })).status, 409);
  assert.equal((await call(`/${host.code}/board`)).status, 401);
  assert.equal((await call(`/${host.code}/board`, { token: me.token })).status, 401);
  assert.equal((await call(`/${host.code}/end`, { token: me.token, body: {} })).status, 401);
  const help = await call(`/${host.code}/help`, { token: me.token, body: { message: `key ${kp.secret()} stellar: command not found` } });
  assert.match(help.explanation.title, /Stellar CLI/);
  const board = await call(`/${host.code}/board`, { token: host.hostToken });
  assert.equal(board.attendees[0].status, "stuck");
  assert.ok(!JSON.stringify(store.all("SELECT * FROM attendees")).includes(kp.secret()));
  assert.match((await call(`/${host.code}/report`, { token: host.hostToken })).csv, /'=cmd\(\)/);
  await call(`/${host.code}/end`, { token: host.hostToken, body: {} });
  assert.equal((await call(`/${host.code}/join`, { body: { name: "C", address: Keypair.random().publicKey() } })).status, 409);
  assert.equal((await call("/ZZZZZZ")).status, 404);
  server.close(); store.close();
  assert.equal(csvCell('a"b'), '"a""b"');
  assert.equal(redact(kp.secret()), "[secret key removed]");
});

test("the tracker uses no RPC without a workshop, then finds funding and deployments", async () => {
  const store = new LiveStore();
  const kp = Keypair.random();
  const ac = new AbortController();
  let calls = 0;
  const rpc = {
    getLatestLedger: async () => { calls++; return { sequence: 500 }; },
    call: async (m, p) => { calls++; assert.equal(m, "getLedgerEntries"); return { entries: p.keys.includes(accountKey(kp.publicKey())) ? [{ key: accountKey(kp.publicKey()) }] : [] }; },
    getTransactions: async (p) => { calls++; return p.cursor ? { transactions: [], cursor: "c", latestLedger: 502 } : { transactions: [deploy(kp), { status: "SUCCESS", envelopeXdr: "bad" }], cursor: "c", latestLedger: 501 }; },
  };
  const run = runTracker({ store, rpc, passphrase: PASSPHRASE, pollMs: 10, log: { info() {}, warn() {}, error(m) { throw new Error(m); } }, signal: ac.signal });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls, 0);
  const s = store.session(store.createSession("W").code);
  store.join(s, "Ada", kp.publicKey());
  for (let i = 0; i < 80 && !store.board(s)[0].steps.deployed.done; i++) await new Promise((r) => setTimeout(r, 25));
  ac.abort();
  await run;
  const a = store.board(s)[0];
  assert.ok(a.address && store.get("SELECT funded_at FROM attendees").funded_at);
  assert.equal(a.steps.deployed.done, true);
  store.close();
});
