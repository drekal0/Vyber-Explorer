const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
async function api(path, { token, body } = {}) {
  const r = await fetch(`/api/${path}`, { method: body ? "POST" : "GET", headers: { ...(token && { "x-token": token }), ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? "Could not reach the server."), { status: r.status });
  return j;
}
function onSubmit(form, fn) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $(".error", form), btn = $("button:not(.cmd button)", form);
    err.hidden = true; btn.disabled = true;
    try { await fn(); } catch (x) { err.textContent = x.message; err.hidden = false; }
    btn.disabled = false;
  });
}
const fatal = (m) => { $("#fatal").textContent = m; $("#fatal").hidden = false; };
const time = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
document.querySelectorAll(".cmd").forEach((c) => {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = "Copy";
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("code", c).textContent); b.textContent = "Copied"; }
    catch { getSelection().selectAllChildren($("code", c)); b.textContent = "Selected"; }
    setTimeout(() => (b.textContent = "Copy"), 1500);
  });
  c.append(b);
});

const pages = {
  home() {
    onSubmit($("#create"), async () => {
      const s = await api("sessions", { body: { title: $("#title").value } });
      location.href = `/host#${s.code}.${s.hostToken}`;
    });
    onSubmit($("#enter"), async () => {
      const s = await api(`sessions/${encodeURIComponent($("#code").value.trim())}`);
      location.href = `/join#${s.code}`;
    });
  },

  async join() {
    const code = location.hash.slice(1);
    if (!/^[A-Za-z0-9]{6}$/.test(code)) return fatal("This link has no workshop code. Go back and enter the code.");
    const key = `vyber-live-${code}`;
    let token = store.get(key);
    const about = await api(`sessions/${code}`).catch((e) => fatal(e.message));
    if (!about) return;
    document.querySelectorAll(".title").forEach((t) => (t.textContent = about.title));
    $("#demo").hidden = about.mode !== "demo";
    const refresh = async () => {
      if (!token) return;
      try {
        const { me, open } = await api(`sessions/${code}/me`, { token });
        $("#signup").hidden = true; $("#progress").hidden = false; $("#fatal").hidden = true;
        for (const [k, v] of Object.entries(me.steps)) {
          const li = $(`[data-step=${k}]`);
          li.classList.toggle("is-done", v.done);
          if (v.done) { $(".mark", li).textContent = "✓"; $(".mark", li).setAttribute("aria-label", "Done"); }
        }
        const left = Object.values(me.steps).filter((v) => !v.done).length;
        $("#next").textContent = !open ? "This workshop has ended." : left ? `Joined as ${me.name}. ${left} ${left === 1 ? "step" : "steps"} left. This page updates by itself.` : `Well done, ${me.name}. You deployed and called a contract on Stellar testnet.`;
        const p = me.problem;
        $("#problem").hidden = !p;
        const html = p && `<h2>${esc(p.title)}</h2><p>${esc(p.fix ?? "The instructor can see that you need help.")}</p>${p.from === "attendee" ? '<div class="actions"><button type="button" class="plain" id="solved">I fixed it</button></div>' : ""}`;
        if (p && $("#problem").dataset.html !== html) {
          $("#problem").innerHTML = html; $("#problem").dataset.html = html;
          $("#solved")?.addEventListener("click", async () => { await api(`sessions/${code}/help`, { token, body: { resolved: true } }).catch((e) => fatal(e.message)); refresh(); });
        }
      } catch (e) {
        if (e.status === 401) { token = null; $("#signup").hidden = false; $("#progress").hidden = true; } else fatal(e.message);
      }
    };
    if (!token) { if (about.open) $("#signup").hidden = false; else fatal("This workshop has ended."); }
    onSubmit($("#joinForm"), async () => {
      token = (await api(`sessions/${code}/join`, { body: { name: $("#name").value, address: $("#address").value } })).token;
      store.set(key, token);
      await refresh();
    });
    onSubmit($("#helpForm"), async () => {
      await api(`sessions/${code}/help`, { token, body: { message: $("#message").value } });
      $("#message").value = "";
      await refresh();
      $("#problem").scrollIntoView({ block: "center" });
    });
    refresh(); setInterval(refresh, 4000);
  },

  host() {
    const [code, token] = location.hash.slice(1).split(".");
    if (!token) return fatal("Open the full host link you were given when you created the workshop.");
    const label = { stuck: "Stuck", quiet: "Quiet 10+ min", working: "Working", done: "Finished" };
    let last = "", demo = false;
    const refresh = async () => {
      try {
        const b = await api(`sessions/${code}/board`, { token });
        demo = b.mode === "demo";
        $("#fatal").hidden = true; $("#board").hidden = false; $("#demo").hidden = !demo;
        $(".title").textContent = b.title; $("#codeText").textContent = b.code;
        $("#where").textContent = b.open ? `Join at ${location.origin}` : "This workshop has ended.";
        const c = (s) => b.attendees.filter((a) => a.status === s).length;
        $("#count").innerHTML = `<b>${c("done")}</b> of ${b.attendees.length} finished, <span class="st-stuck">${c("stuck")} stuck</span>, <span class="st-quiet">${c("quiet")} quiet</span>`;
        $("#empty").hidden = b.attendees.length > 0; $("#end").hidden = !b.open;
        const late = !demo && b.open && (!b.readAt || Date.now() - b.readAt > 60000);
        $("#fresh").textContent = demo ? "" : !b.readAt ? "Connecting to Stellar testnet." : late ? `Not up to date: last read testnet at ${time(b.readAt)}. Retrying.` : `Up to date with testnet at ${time(b.readAt)}.`;
        const cell = (v) => (v.done ? `<td class="step yes">✓ ${time(v.at)}</td>` : '<td class="step muted">Not yet</td>');
        const html = b.attendees.map((a) => `<tr class="${a.status}"><td class="name">${esc(a.name)}</td><td class="st-${a.status}">${label[a.status]}</td>${cell(a.steps.funded)}${cell(a.steps.deployed)}${cell(a.steps.called)}<td class="why">${
          a.problem ? `<b>${esc(a.problem.title)}</b>${esc(a.problem.fix ?? "")}${a.problem.message ? `<details><summary>Their error</summary><pre>${esc(a.problem.message)}</pre></details>` : ""}${a.problem.txHash && !demo ? ` <a href="https://stellar.expert/explorer/testnet/tx/${esc(a.problem.txHash)}" target="_blank" rel="noopener">See transaction</a>` : ""}${a.problem.from === "attendee" ? `<div><button class="plain" data-clear="${a.id}">Mark as helped</button></div>` : ""}` : ""}</td></tr>`).join("");
        if (html !== last && !$("#rows details[open]")) { $("#rows").innerHTML = html; last = html; }
      } catch (e) { fatal(e.message); }
    };
    $("#rows").addEventListener("click", async (e) => {
      const id = e.target.dataset?.clear;
      if (!id) return;
      await api(`sessions/${code}/clear`, { token, body: { id } }).catch((x) => fatal(x.message));
      $("#rows").querySelectorAll("details[open]").forEach((d) => (d.open = false));
      refresh();
    });
    $("#report").addEventListener("click", async () => {
      try {
        const { csv } = await api(`sessions/${code}/report`, { token });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `vyber-live-${code}.csv`; a.click();
        URL.revokeObjectURL(a.href);
      } catch (e) { fatal(e.message); }
    });
    let armed = false;
    $("#end").addEventListener("click", async () => {
      if (!armed) { armed = true; $("#end").textContent = "Click again to end it"; setTimeout(() => { armed = false; $("#end").textContent = "End workshop"; }, 4000); return; }
      await api(`sessions/${code}/end`, { token, body: {} }).catch((e) => fatal(e.message));
      refresh();
    });
    refresh(); setInterval(refresh, 4000);
  },
};
pages[document.body.dataset.page]();
