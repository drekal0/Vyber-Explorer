// Vyber Explorer dashboard. Plain JS, no build step, no external scripts.
const $ = (s, el = document) => el.querySelector(s);
const state = { days: 30, tab: "agents", health: null };

// Color follows the entity, in a fixed order. At most three named series; the rest fold into "Other".
const ASSET_ORDER = ["USDC", "EURC", "USDT0"];
const COUNTRY_ORDER = ["NG", "KE", "GH"];
const SLOTS = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];
const OTHER = "var(--series-other)";
const COUNTRY_NAMES = { NG: "Nigeria", KE: "Kenya", GH: "Ghana", ZA: "South Africa", UG: "Uganda", TZ: "Tanzania", RW: "Rwanda", ZM: "Zambia", SN: "Senegal", CM: "Cameroon", CI: "Côte d'Ivoire" };
const PROTOCOL_LABELS = { "x402": "x402", "mpp-charge": "MPP charge", "sponsored-unattributed": "Unattributed sponsored transfer" };
const DIRECTION_LABELS = { "off-ramp": "Off-ramp", "on-ramp": "On-ramp", "local-mint": "Local deposit (mint)", "local-burn": "Local withdrawal (burn)", "local-to-anchor": "Local token to anchor", "local-from-anchor": "Local token from anchor" };

const api = async (path) => {
  const sep = path.includes("?") ? "&" : "?";
  const r = await fetch(`${path}${sep}days=${state.days}`);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
};

const fmtInt = (v) => Number(v ?? 0).toLocaleString("en-US");
const fmtNum = (v, max = 2) => Number(v ?? 0).toLocaleString("en-US", { maximumFractionDigits: max });
const fmtPrice = (v) => {
  const x = Number(v ?? 0);
  if (x === 0) return "0";
  return x < 0.01 ? x.toPrecision(2) : fmtNum(x, 4);
};
const short = (a) => (a && a.length > 12 ? `${a.slice(0, 5)}…${a.slice(-4)}` : a ?? "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const countryName = (c) => COUNTRY_NAMES[c] ?? c;

function explorerLink(kind, id) {
  const live = state.health?.mode === "live" && /^[0-9a-f]{64}$|^[GC][A-Z2-7]{55}$/.test(id);
  const net = state.health?.network === "testnet" ? "testnet" : "public";
  const text = `<span class="mono" title="${esc(id)}">${esc(short(id))}</span>`;
  return live ? `<a href="https://stellar.expert/explorer/${net}/${kind}/${esc(id)}" target="_blank" rel="noopener">${text}</a>` : text;
}

function seriesKeys(values, order) {
  const named = order.filter((k) => values.has(k)).slice(0, 3);
  for (const k of [...values].sort()) if (named.length < 3 && !named.includes(k)) named.push(k);
  const hasOther = [...values].some((k) => !named.includes(k));
  return { named, hasOther, colorOf: (k) => (named.includes(k) ? SLOTS[named.indexOf(k)] : OTHER), bucket: (k) => (named.includes(k) ? k : "Other") };
}

function dayRange(rows) {
  const days = [...new Set(rows.map((r) => r.day))].sort();
  if (!days.length) return [];
  const out = [];
  for (let d = new Date(days[0] + "T00:00:00Z"); d <= new Date(days[days.length - 1] + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const shortDay = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= v);
}

// ---------- tooltip ----------
const tip = $("#tooltip");
function showTip(evt, head, rows) {
  tip.innerHTML = `<div class="head">${esc(head)}</div>` + rows.map((r) => `<div class="row" style="--c:${r.color}"><span class="k">${esc(r.label)}</span><span>${esc(r.value)}</span></div>`).join("");
  tip.hidden = false;
  const x = Math.min(evt.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.min(evt.clientY + 14, window.innerHeight - tip.offsetHeight - 8);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}
const hideTip = () => { tip.hidden = true; };

// ---------- charts ----------
function legendHtml(series) {
  if (series.length < 2) return "";
  return `<ul class="legend">${series.map((s) => `<li><span class="sw" style="background:${s.color}"></span>${esc(s.label)}</li>`).join("")}</ul>`;
}

function chartTable(days, series, unit) {
  return `<div class="scroll"><table><thead><tr><th>Day</th>${series.map((s) => `<th class="num">${esc(s.label)}</th>`).join("")}<th class="num">Total</th></tr></thead><tbody>${
    days.map((d, i) => `<tr><td>${d}</td>${series.map((s) => `<td class="num">${unit(s.values[i])}</td>`).join("")}<td class="num">${unit(series.reduce((a, s) => a + s.values[i], 0))}</td></tr>`).join("")
  }</tbody></table></div>`;
}

/** Stacked bars: one column per day, 2px surface gap between segments, rounded top. */
function stackedBars(el, days, series, { unit = fmtInt, label = "payments" } = {}) {
  if (!days.length) { el.innerHTML = `<div class="empty">No data in this range yet.</div>`; return; }
  const W = 900, H = 260, L = 44, R = 8, T = 8, B = 26;
  const totals = days.map((_, i) => series.reduce((a, s) => a + s.values[i], 0));
  const max = niceMax(Math.max(...totals));
  const pw = W - L - R, ph = H - T - B;
  const step = pw / days.length;
  const bw = Math.max(3, Math.min(28, step * 0.62));
  const y = (v) => T + ph - (v / max) * ph;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const labelEvery = Math.ceil(days.length / 10);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)} per day">`;
  svg += `<g class="axis">${ticks.map((t) => `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${unit(t)}</text>`).join("")}</g>`;
  days.forEach((d, i) => {
    const cx = L + step * i + step / 2;
    let base = 0;
    const segs = series.map((s) => ({ s, v: s.values[i] })).filter((x) => x.v > 0);
    segs.forEach((seg, j) => {
      const top = y(base + seg.v), bottom = y(base);
      const isTop = j === segs.length - 1;
      const h = Math.max(1, bottom - top - (j > 0 ? 2 : 0));
      const r = isTop ? Math.min(4, h, bw / 2) : 0;
      const x0 = cx - bw / 2, y0 = top, y1 = top + h;
      svg += r
        ? `<path d="M${x0},${y1} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + bw - r} Q${x0 + bw},${y0} ${x0 + bw},${y0 + r} V${y1} Z" fill="${seg.s.color}"/>`
        : `<rect x="${x0}" y="${y0}" width="${bw}" height="${h}" fill="${seg.s.color}"/>`;
      base += seg.v;
    });
    if (i % labelEvery === 0) svg += `<text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle" style="fill:var(--text-secondary);font-size:11px">${shortDay(d)}</text>`;
    svg += `<rect class="hit" data-i="${i}" x="${L + step * i}" y="${T}" width="${step}" height="${ph}" fill="transparent"/>`;
  });
  svg += `<line class="baseline" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/></svg>`;
  el.innerHTML = legendHtml(series) + svg;
  el.dataset.table = chartTable(days, series, unit);
  el.querySelectorAll(".hit").forEach((h) => {
    const i = Number(h.dataset.i);
    h.addEventListener("mousemove", (e) => showTip(e, shortDay(days[i]), [
      ...series.map((s) => ({ label: s.label, value: unit(s.values[i]), color: s.color })),
      ...(series.length > 1 ? [{ label: "Total", value: unit(totals[i]), color: "transparent" }] : []),
    ]));
    h.addEventListener("mouseleave", hideTip);
  });
}

/** Lines with a crosshair tooltip and end-of-line direct labels. */
function lines(el, days, series, { unit = fmtNum, label = "volume" } = {}) {
  if (!days.length) { el.innerHTML = `<div class="empty">No corridor flows in this range yet. Add anchors to the registry to start tracking.</div>`; return; }
  const W = 900, H = 260, L = 56, R = 110, T = 10, B = 26;
  const max = niceMax(Math.max(...series.flatMap((s) => s.values)));
  const pw = W - L - R, ph = H - T - B;
  const x = (i) => L + (days.length === 1 ? pw / 2 : (i / (days.length - 1)) * pw);
  const y = (v) => T + ph - (v / max) * ph;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const labelEvery = Math.ceil(days.length / 10);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)} per day">`;
  svg += `<g class="axis">${ticks.map((t) => `<line class="gridline" x1="${L}" x2="${L + pw}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${unit(t)}</text>`).join("")}</g>`;
  days.forEach((d, i) => { if (i % labelEvery === 0) svg += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" style="fill:var(--text-secondary);font-size:11px">${shortDay(d)}</text>`; });
  svg += `<line class="baseline" x1="${L}" x2="${L + pw}" y1="${y(0)}" y2="${y(0)}"/>`;
  // End labels, nudged apart so they never overlap.
  const ends = series.map((s) => ({ s, y: y(s.values[s.values.length - 1]) })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 14) ends[k].y = ends[k - 1].y + 14;
  for (const s of series) {
    svg += `<path d="${s.values.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ")}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  }
  if (series.length <= 4) for (const e of ends) svg += `<text class="direct-label" x="${L + pw + 8}" y="${e.y + 4}">${esc(e.s.label)}</text>`;
  svg += `<line class="crosshair" x1="0" x2="0" y1="${T}" y2="${T + ph}" stroke="var(--text-secondary)" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>`;
  svg += `<g class="dots"></g><rect class="hit" x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent"/></svg>`;
  el.innerHTML = legendHtml(series) + svg;
  el.dataset.table = chartTable(days, series, unit);
  const svgEl = el.querySelector("svg"), cross = el.querySelector(".crosshair"), dots = el.querySelector(".dots");
  const hit = el.querySelector(".hit");
  hit.addEventListener("mousemove", (e) => {
    const pt = svgEl.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const p = pt.matrixTransform(svgEl.getScreenCTM().inverse());
    const i = Math.max(0, Math.min(days.length - 1, Math.round(((p.x - L) / pw) * (days.length - 1))));
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
    dots.innerHTML = series.map((s) => `<circle cx="${x(i)}" cy="${y(s.values[i])}" r="4" fill="${s.color}" stroke="var(--surface-1)" stroke-width="2"/>`).join("");
    showTip(e, shortDay(days[i]), series.map((s) => ({ label: s.label, value: unit(s.values[i]), color: s.color })));
  });
  hit.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); dots.innerHTML = ""; hideTip(); });
}

function hbars(el, rows, { label, value, fmt = fmtInt }) {
  if (!rows.length) { el.innerHTML = `<div class="empty">Nothing yet.</div>`; return; }
  const max = Math.max(...rows.map(value));
  el.innerHTML = rows.map((r) => `<div class="hbar"><span>${label(r)}</span><span class="track"><span class="fill" style="width:${(value(r) / max) * 100}%"></span></span><span class="num">${fmt(value(r))}</span></div>`).join("");
}

function table(el, cols, rows, empty = "Nothing yet.") {
  if (!rows.length) { el.innerHTML = `<div class="empty">${empty}</div>`; return; }
  el.innerHTML = `<div class="scroll"><table><thead><tr>${cols.map((c) => `<th class="${c.num ? "num" : ""}">${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${
    rows.map((r) => `<tr>${cols.map((c) => `<td class="${c.num ? "num" : ""}">${c.html(r)}</td>`).join("")}</tr>`).join("")
  }</tbody></table></div>`;
}

const tiles = (el, items) => {
  el.innerHTML = items.map((t) => `<div class="tile"><div class="label">${esc(t.label)}</div><div class="value">${t.value}</div>${t.hint ? `<div class="hint">${esc(t.hint)}</div>` : ""}</div>`).join("");
};

// ---------- views ----------
async function renderAgents() {
  const [summary, daily, payees, payers, recent, channels, unattributed] = await Promise.all([
    api("/api/agents/summary"), api("/api/agents/daily"), api("/api/agents/top-payees?limit=8"),
    api("/api/agents/top-payers?limit=8"), api("/api/agents/recent?limit=12"), api("/api/channels/recent?limit=6"), api("/api/agents/unattributed?limit=8"),
  ]);

  const usdVolume = summary.byAsset.filter((a) => a.asset !== "EURC").reduce((s, a) => s + a.volume, 0);
  tiles($("#agent-tiles"), [
    { label: "Agent payments", value: fmtInt(summary.payments), hint: "settled by known facilitators" },
    { label: "Paying agents", value: fmtInt(summary.payers), hint: "distinct payer accounts" },
    { label: "Paid APIs", value: fmtInt(summary.payees), hint: "distinct payee accounts" },
    { label: "USD stablecoin volume", value: `$${fmtNum(usdVolume)}`, hint: "USDC, USDT0 and other USD assets" },
  ]);

  const keys = seriesKeys(new Set(daily.map((r) => r.asset)), ASSET_ORDER);
  const days = dayRange(daily);
  const names = [...keys.named, ...(keys.hasOther ? ["Other"] : [])];
  const series = names.map((k) => ({
    label: k, color: k === "Other" ? OTHER : keys.colorOf(k),
    values: days.map((d) => daily.filter((r) => r.day === d && keys.bucket(r.asset) === k).reduce((a, r) => a + r.payments, 0)),
  }));
  stackedBars($("#chart-agents-daily"), days, series, { label: "Agent payments" });

  hbars($("#by-protocol"), summary.byProtocol, { label: (r) => esc(PROTOCOL_LABELS[r.protocol] ?? r.protocol), value: (r) => r.payments });
  table($("#by-facilitator"), [
    { label: "Facilitator", html: (r) => esc(r.facilitator) },
    { label: "Submitter", html: (r) => explorerLink("account", r.submitter) },
    { label: "Payments", num: true, html: (r) => fmtInt(r.payments) },
  ], summary.byFacilitator);

  table($("#top-payees"), [
    { label: "API (payee)", html: (r) => explorerLink("account", r.payee) },
    { label: "Payments", num: true, html: (r) => fmtInt(r.payments) },
    { label: "Agents", num: true, html: (r) => fmtInt(r.payers) },
    { label: "Price range", num: true, html: (r) => `${fmtPrice(r.minPrice)}–${fmtPrice(r.maxPrice)} ${esc(r.asset)}` },
  ], payees);

  table($("#top-payers"), [
    { label: "Agent (payer)", html: (r) => explorerLink("account", r.payer) },
    { label: "Payments", num: true, html: (r) => fmtInt(r.payments) },
    { label: "APIs used", num: true, html: (r) => fmtInt(r.payees) },
    { label: "Spent", num: true, html: (r) => `${fmtNum(r.volume, 4)} ${esc(r.asset)}` },
  ], payers);

  table($("#unattributed"), [
    { label: "Submitter", html: (r) => explorerLink("account", r.submitter) },
    { label: "Payer", html: (r) => explorerLink("account", r.payer) },
    { label: "Transfers", num: true, html: (r) => fmtInt(r.transfers) },
    { label: "Payees", num: true, html: (r) => fmtInt(r.payees) },
    { label: "Amount range", num: true, html: (r) => `${fmtPrice(r.minAmount)}–${fmtPrice(r.maxAmount)} ${esc(r.asset)}` },
    { label: "Sample tx", html: (r) => explorerLink("tx", r.sampleTx) },
  ], unattributed, "None in this range.");

  const ch = summary.channels;
  $("#channel-tiles").className = "tiles small";
  tiles($("#channel-tiles"), [
    { label: "Channels seen", value: fmtInt(ch.channels) },
    { label: "Opened", value: fmtInt(ch.opens) },
    { label: "Closed", value: fmtInt(ch.closes) },
    { label: "Deposited", value: fmtNum(ch.deposited) },
    { label: "Withdrawn by payees", value: fmtNum(ch.withdrawn) },
  ]);
  table($("#recent-channels"), [
    { label: "Event", html: (r) => `<span class="tag">${esc(r.kind)}</span>` },
    { label: "Channel", html: (r) => explorerLink("contract", r.channel) },
    { label: "When", html: (r) => esc(r.closedAt.replace("T", " ").replace("Z", " UTC")) },
    { label: "Amount", num: true, html: (r) => (r.amount === null ? "–" : fmtNum(r.amount, 4)) },
  ], channels, "No channel events yet.");

  table($("#recent-payments"), [
    { label: "When", html: (r) => esc(r.closedAt.replace("T", " ").replace("Z", " UTC")) },
    { label: "Protocol", html: (r) => esc(PROTOCOL_LABELS[r.protocol] ?? r.protocol) },
    { label: "Agent", html: (r) => explorerLink("account", r.payer) },
    { label: "API", html: (r) => explorerLink("account", r.payee) },
    { label: "Amount", num: true, html: (r) => `${esc(r.amount)} ${esc(r.asset)}` },
    { label: "Tx", html: (r) => explorerLink("tx", r.txHash) },
  ], recent);
}

async function renderCorridors() {
  const [summary, daily, recent] = await Promise.all([api("/api/corridors/summary"), api("/api/corridors/daily"), api("/api/corridors/recent?limit=12")]);
  const stable = summary.byCorridor.filter((r) => r.direction === "off-ramp" || r.direction === "on-ramp");
  const sum = (dir) => stable.filter((r) => r.direction === dir).reduce((a, r) => a + r.volume, 0);
  tiles($("#corridor-tiles"), [
    { label: "Corridor flows", value: fmtInt(summary.flows) },
    { label: "Countries", value: fmtInt(summary.countries) },
    { label: "Off-ramp volume", value: fmtNum(sum("off-ramp"), 0), hint: "stablecoin units sent to anchors" },
    { label: "On-ramp volume", value: fmtNum(sum("on-ramp"), 0), hint: "stablecoin units sent from anchors" },
  ]);

  const keys = seriesKeys(new Set(daily.map((r) => r.country)), COUNTRY_ORDER);
  const days = dayRange(daily);
  const names = [...keys.named, ...(keys.hasOther ? ["Other"] : [])];
  const series = names.map((k) => ({
    label: k === "Other" ? "Other" : countryName(k), color: k === "Other" ? OTHER : keys.colorOf(k),
    values: days.map((d) => daily.filter((r) => r.day === d && keys.bucket(r.country) === k).reduce((a, r) => a + r.volume, 0)),
  }));
  lines($("#chart-corridors-daily"), days, series, { unit: (v) => fmtNum(v, 0), label: "Stablecoin volume through anchors" });

  table($("#corridor-table"), [
    { label: "Country", html: (r) => esc(countryName(r.country)) },
    { label: "Anchor", html: (r) => esc(r.anchor) },
    { label: "Direction", html: (r) => esc(DIRECTION_LABELS[r.direction] ?? r.direction) },
    { label: "Flows", num: true, html: (r) => fmtInt(r.flows) },
    { label: "Users", num: true, html: (r) => fmtInt(r.users) },
    { label: "Volume", num: true, html: (r) => `${fmtNum(r.volume, 0)} ${esc(r.asset)}` },
  ], summary.byCorridor, "No anchors are tracked yet. Add one to the registry with its home domain.");

  table($("#recent-flows"), [
    { label: "When", html: (r) => esc(r.closedAt.replace("T", " ").replace("Z", " UTC")) },
    { label: "Country", html: (r) => esc(countryName(r.country)) },
    { label: "Direction", html: (r) => esc(DIRECTION_LABELS[r.direction] ?? r.direction) },
    { label: "Anchor", html: (r) => esc(r.anchor) },
    { label: "Amount", num: true, html: (r) => `${fmtNum(Number(r.amount), 2)} ${esc(r.asset)}` },
  ], recent, "No corridor flows yet.");
}

async function renderData() {
  const routes = [
    ["/api/health", "Indexer status and mode"],
    ["/api/agents/summary", "Totals, assets, protocols, facilitators, channels"],
    ["/api/agents/daily", "Payments and volume per day and asset"],
    ["/api/agents/top-payees", "Most-paid APIs with price ranges"],
    ["/api/agents/top-payers", "Most active agents"],
    ["/api/agents/recent", "Latest agent payments"],
    ["/api/agents/unattributed", "Sponsored transfers by unknown submitters (not counted)"],
    ["/api/channels/recent", "Latest MPP channel events"],
    ["/api/corridors/summary", "Flows by country, anchor and direction"],
    ["/api/corridors/daily", "Stablecoin corridor volume per day and country"],
    ["/api/corridors/recent", "Latest corridor flows"],
    ["/api/registry", "Assets, facilitators and anchors being tracked"],
  ];
  $("#endpoints").innerHTML = routes.map(([p, d]) => `<li><a href="${p}"><code>${p}</code></a> · ${esc(d)}</li>`).join("");
  const reg = await (await fetch("/api/registry")).json();
  $("#registry").innerHTML = `<p>${reg.assets.length} assets, ${reg.facilitators.length} facilitators, ${reg.anchors.length} anchors.</p>` +
    `<div class="scroll"><table><thead><tr><th>Type</th><th>Name</th><th>Detail</th><th>Source</th></tr></thead><tbody>` +
    reg.assets.map((a) => `<tr><td>Asset</td><td>${esc(a.label)}</td><td>${esc(a.kind)} · issuer <span class="mono" title="${esc(a.issuer)}">${esc(short(a.issuer))}</span></td><td>Stellar Ecosystem DB</td></tr>`).join("") +
    reg.facilitators.map((f) => `<tr><td>Facilitator</td><td>${esc(f.name)}</td><td>${esc(PROTOCOL_LABELS[f.protocol])} · ${f.accounts.length} account(s)</td><td>${esc(f.source)}</td></tr>`).join("") +
    reg.anchors.map((a) => `<tr><td>Anchor</td><td>${esc(a.name)}</td><td>${esc(countryName(a.country))} · ${esc(a.currency)} · ${a.accounts.length} account(s)</td><td>${esc(a.source)}</td></tr>`).join("") +
    `</tbody></table></div>`;
}

async function renderStatus() {
  const h = await (await fetch("/api/health")).json();
  state.health = h;
  $("#demo-banner").hidden = h.mode !== "demo";
  const updated = h.updatedAt ? new Date(h.updatedAt).toLocaleString() : "not yet";
  $("#status").innerHTML = `${h.network === "testnet" ? "Testnet" : "Mainnet"}${h.latestLedger ? ` · ledger ${fmtInt(h.latestLedger)}` : ""} · updated ${esc(updated)}` +
    `<span class="pill ${h.mode === "demo" ? "demo" : ""}">${h.mode === "demo" ? "Demo data" : "Live"}</span>`;
}

async function render() {
  try {
    await renderStatus();
    if (state.tab === "agents") await renderAgents();
    if (state.tab === "corridors") await renderCorridors();
    if (state.tab === "data") await renderData();
  } catch (e) {
    $("main").insertAdjacentHTML("afterbegin", `<div class="card empty">Could not load data: ${esc(e.message)}</div>`);
  }
}

// ---------- controls ----------
function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
  for (const t of ["agents", "corridors", "data"]) $(`#tab-${t}`).hidden = t !== tab;
  $(".range").style.visibility = tab === "data" ? "hidden" : "visible";
  render();
}
document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
document.querySelectorAll("[data-goto]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); setTab(a.dataset.goto); }));
document.querySelectorAll("[data-days]").forEach((b) => b.addEventListener("click", () => {
  state.days = Number(b.dataset.days);
  document.querySelectorAll("[data-days]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  render();
}));
document.querySelectorAll("[data-table-toggle]").forEach((b) => b.addEventListener("click", () => {
  const el = document.getElementById(b.dataset.tableToggle);
  const showing = b.textContent === "Hide table";
  if (showing) { b.textContent = "Show table"; render(); }
  else { b.textContent = "Hide table"; el.innerHTML = el.dataset.table ?? ""; }
}));

render();
setInterval(() => {
  const tableOpen = [...document.querySelectorAll("[data-table-toggle]")].some((b) => b.textContent === "Hide table");
  if (state.tab !== "data" && !tableOpen) render();
}, 30000);
