// Demo mode: an invented workshop. The transactions are signed locally and read by the real tracker code; none were sent.
import { Keypair } from "@stellar/stellar-sdk";
import { explainMessage } from "./explain.js";
import { PASSPHRASE, deploy, invoke, upload } from "./fixtures.js";
import { createLiveServer } from "./server.js";
import { LiveStore } from "./store.js";
import { recordPage } from "./tracker.js";

const port = Number(process.env.PORT ?? 8788);
let clock = Date.now() - 45 * 60_000;
const store = new LiveStore(":memory:", () => clock);
const { code, hostToken } = store.createSession("Intro to Soroban, demo class");
const s = store.session(code);
const start = clock;
const at = (min) => start + min * 60_000;
const txs = [];

// name, minute joined, funded, deployed, called, then what went wrong
const people = [
  ["Attendee A", 1, 3, 14, 19], ["Attendee B", 1, 2, 17, 24], ["Attendee C", 2, 4, 21, 30],
  ["Attendee D", 2, 5, 38], ["Attendee E", 2, 6, 25, null, "invokeHostFunctionTrapped"], ["Attendee F", 3, 5, null, null, null, "error[E0463]: can't find crate for `core`\n  = note: the `wasm32v1-none` target may not be installed"],
  ["Attendee G", 3, 41], ["Attendee H", 3, 8], ["Attendee I", 4, 7, 29, 36], ["Attendee J", 4, 43, null, null, null, "thread 'main' panicked at src/lib.rs:4:18"],
  ["Attendee K", 5], ["Attendee L", 5, 9, 33, 40],
];
for (const [name, joined, funded, deployed, called, fail, message] of people) {
  const kp = Keypair.random();
  clock = at(joined);
  const token = store.join(s, name, kp.publicKey());
  if (funded) { clock = at(funded); store.markFunded(kp.publicKey()); }
  if (deployed) {
    txs.push(upload(kp, { at: at(deployed) - 6000 }));
    const d = deploy(kp, { at: at(deployed) });
    txs.push(d);
    if (called) txs.push(invoke(kp, d.contractId, { at: at(called) }));
    if (fail) txs.push(invoke(kp, d.contractId, { at: at(42), fail }));
  }
  if (message) { clock = at(43); store.setHelp(store.attendee(s, token), message, explainMessage(message)); }
}
recordPage(store, txs, PASSPHRASE);
store.now = Date.now;
store.setState("readAt", Date.now());

createLiveServer(store, { mode: "demo" }).listen(port, "127.0.0.1", () => {
  console.info("[live] DEMO workshop: invented attendees, no transactions were sent to Stellar");
  console.info(`[live] host board:    http://127.0.0.1:${port}/host#${code}.${hostToken}`);
  console.info(`[live] attendee page: http://127.0.0.1:${port}/join#${code}`);
});
