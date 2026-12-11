// Backup and disaster recovery annual report: a print-ready summary for
// governors of what is backed up, how it was tested over the year and what
// still needs doing, from the backup register saved in this browser.
// Everything shown is escaped, and nothing is written back to the register.
(function () {
  "use strict";

  const BM = window.BackupModel;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + "s")}`;

  const OPTIONS_KEY = "backup_report_options_v1";
  const DEFAULT_OPTIONS = { meeting: "", date: "", author: "", period: "last12", detail: true };
  const TEXT_LIMITS = { meeting: 120, date: 10, author: 120 };
  const RAG_ORDER = { Red: 0, Amber: 1, Green: 2, Retired: 3 };
  const PRIORITY_ORDER = { Critical: 0, High: 1, "": 2, Normal: 3 };

  function fmtDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return "";
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  }
  const short = iso => BM.formatDate(iso) || "";

  // ── Periods and terms ──────────────────────────────────────────────────────
  // "last12" is the 12 months to today; "ay2025" is 1 September 2025 to 31 August 2026.
  function periodList(today) {
    const y = +today.slice(0, 4), m = +today.slice(5, 7);
    const ayStart = m >= 9 ? y : y - 1;
    const list = [{ key: "last12", label: "The last 12 months", from: BM.addDays(BM.addMonths(today, -12), 1), to: today }];
    for (let i = 0; i < 3; i++) {
      const s = ayStart - i;
      list.push({ key: "ay" + s, label: `Academic year ${s} to ${s + 1}${i === 0 ? " (so far)" : ""}`, from: `${s}-09-01`, to: i === 0 ? today : `${s + 1}-08-31` });
    }
    return list;
  }
  // Autumn: September to December. Spring: January to March. Summer: April to August.
  function termOf(iso) {
    const y = +iso.slice(0, 4), m = +iso.slice(5, 7);
    if (m >= 9) return { key: y + "-0", name: "Autumn", year: y, order: 0 };
    if (m <= 3) return { key: y + "-1", name: "Spring", year: y, order: 1 };
    return { key: y + "-2", name: "Summer", year: y, order: 2 };
  }
  function termsIn(p) {
    const out = [], seen = new Set();
    for (let d = p.from; d <= p.to; d = BM.addDays(d, 20)) {
      const t = termOf(d);
      if (!seen.has(t.key)) { seen.add(t.key); out.push(t); }
    }
    const last = termOf(p.to);
    if (!seen.has(last.key)) out.push(last);
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  // ── Settings ───────────────────────────────────────────────────────────────
  function loadOptions() {
    const out = { ...DEFAULT_OPTIONS };
    try {
      const o = JSON.parse(localStorage.getItem(OPTIONS_KEY) || "null");
      if (!o || typeof o !== "object") return out;
      Object.keys(TEXT_LIMITS).forEach(k => { if (typeof o[k] === "string") out[k] = o[k].slice(0, TEXT_LIMITS[k]); });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(out.date)) out.date = "";
      if (typeof o.period === "string" && /^(last12|ay\d{4})$/.test(o.period)) out.period = o.period;
      if (typeof o.detail === "boolean") out.detail = o.detail;
    } catch (e) { /* use defaults */ }
    return out;
  }
  function saveOptions() {
    try { localStorage.setItem(OPTIONS_KEY, JSON.stringify(opts)); } catch (e) { /* lasts until the page closes */ }
  }

  // ── Data for the period ────────────────────────────────────────────────────
  // Every restore test, disaster recovery exercise or real recovery in the period:
  // the log entries, plus a test recorded on a system's own row that is not in the log.
  function eventsIn(state, p) {
    const ev = state.log.filter(x => x.date && x.date >= p.from && x.date <= p.to).map(x => ({ date: x.date, type: x.type || "Restore test", systems: x.systems, result: x.result, hours: x.hours, what: x.whatRestored, x, source: "log" }));
    state.items.forEach(e => {
      const d = e.lastRestoreTest;
      if (!d || d < p.from || d > p.to) return;
      if (state.log.some(x => x.date === d && x.systems.includes(e.id))) return;
      ev.push({ date: d, type: "Restore test", systems: [e.id], result: e.lastRestoreResult, hours: e.lastRestoreHours, what: "", x: null, source: "row" });
    });
    return ev.sort((a, b) => b.date.localeCompare(a.date));
  }

  // ── Pieces ─────────────────────────────────────────────────────────────────
  const pill = rag => `<span class="pill ${esc(String(rag).toLowerCase())}">${esc(rag)}</span>`;
  const resultPill = r => r ? pill(r === "Success" ? "Green" : r === "Partial" ? "Amber" : "Red").replace(/>(Green|Amber|Red)</, `>${esc(r)}<`) : '<span class="missing">Not recorded</span>';
  const tile = (big, label, cls, sub) => `<div class="ov-tile ${cls ? "ov-" + esc(cls) : ""}"><div class="ov-big">${esc(big)}</div><div class="ov-label">${esc(label)}</div>${sub ? `<div class="ov-sub">${esc(sub)}</div>` : ""}</div>`;
  const nameOf = e => (e.name || "").trim() || "Untitled system";
  const sysNames = (state, ids) => ids.map(id => { const e = state.items.find(x => x.id === id); return e ? nameOf(e) : ""; }).filter(Boolean).join(", ");

  function rtoNote(state, ev) {
    if (ev.hours === "" || ev.hours == null) return "";
    const over = [], within = [];
    ev.systems.forEach(id => {
      const e = state.items.find(x => x.id === id);
      const rto = e && BM.rtoHours(e);
      if (typeof rto === "number") (Number(ev.hours) > rto ? over : within).push(nameOf(e));
    });
    if (over.length) return `Slower than the recovery time for ${over.join(", ")}`;
    return within.length ? "Within the recovery time" : "";
  }

  function build(state, p, today) {
    const live = state.items.filter(e => e.status !== "Retired");
    const rows = state.items.map(e => ({ e, r: BM.evaluate(e, today, state.log), lr: BM.lastRestore(e, state.log) }));
    const active = rows.filter(x => x.r.rag !== "Retired");
    const needTest = active.filter(x => x.e.backedUp !== "No" && x.e.backedUp !== "Not needed (no school data)");
    const ev = eventsIn(state, p);
    const testedIds = new Set(ev.flatMap(x => x.systems));
    const notTested = needTest.filter(x => !testedIds.has(x.e.id));
    const terms = termsIn(p).map(t => {
      const list = ev.filter(x => termOf(x.date).key === t.key);
      const sys = new Set(list.flatMap(x => x.systems));
      return { t, list, ok: list.filter(x => x.result === "Success").length, part: list.filter(x => x.result === "Partial").length, fail: list.filter(x => x.result === "Failed").length, systems: sys.size };
    });
    const sum = BM.summarise(state, today);
    const open = state.log.filter(BM.logNeedsAttention).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    const tasks = [];
    active.forEach(({ e, r }) => r.reasons.forEach(x => tasks.push({ e, level: x.level, text: x.text })));
    tasks.sort((a, b) => (a.level === b.level ? 0 : a.level === "Red" ? -1 : 1) || (PRIORITY_ORDER[a.e.priority || ""] - PRIORITY_ORDER[b.e.priority || ""]) || nameOf(a.e).localeCompare(nameOf(b.e)));
    return { state, p, today, rows, active, needTest, ev, notTested, terms, sum, open, tasks, live };
  }

  let sectionNo = 0;
  const num = () => ++sectionNo;

  function overview(d, school) {
    const { sum, ev, p, terms, notTested, needTest } = d;
    const meta = [
      opts.meeting && `Presented to <strong>${esc(opts.meeting)}</strong>`,
      opts.date && `<strong>${esc(fmtDate(opts.date))}</strong>`,
      opts.author && `Prepared by <strong>${esc(opts.author)}</strong>`
    ].filter(Boolean).join(" &middot; ");
    const failed = ev.filter(x => x.result === "Failed").length, partial = ev.filter(x => x.result === "Partial").length;
    const tested = needTest.length - notTested.length;
    const tiles = [
      tile(String(sum.active), "systems covered", "", `${sum.Retired ? plural(sum.Retired, "retired system") + " not counted" : "all in use"}`),
      tile(String(sum.Green), "rated Green", "green", "no issues found"),
      tile(String(sum.Amber), "rated Amber", sum.Amber ? "amber" : "green", sum.Amber ? "need improving" : "none"),
      tile(String(sum.Red), "rated Red", sum.Red ? "red" : "green", sum.Red ? "need urgent action" : "none"),
      tile(String(ev.length), "restore tests and exercises", ev.length ? "" : "red", ev.length ? `${failed ? failed + " failed" : "none failed"}${partial ? ", " + partial + " partial" : ""}` : "none in this period"),
      tile(needTest.length ? `${tested} of ${needTest.length}` : "n/a", "systems tested in the period", needTest.length && tested < needTest.length ? "amber" : "green", notTested.length ? `${plural(notTested.length, "system")} not tested` : "every backed-up system was tested"),
      tile(String(d.open.length), "follow-up actions still open", d.open.length ? "amber" : "green", d.open.length ? "from restore tests" : "nothing outstanding"),
      tile(sum.plan.rag, "disaster recovery plan", sum.plan.rag === "Green" ? "green" : sum.plan.rag === "Red" ? "red" : "amber", "plan and contacts check")
    ];
    const maxT = Math.max(1, ...terms.map(t => t.list.length));
    const bars = terms.map(t => `<li class="rm-bar-row"><span class="rm-bar-label">${esc(t.t.name)} ${t.t.year}</span><span class="rm-bar"><span class="rm-bar-fill ${t.list.length ? "" : "later"}" style="width:${(t.list.length / maxT * 100).toFixed(1)}%"></span></span><span class="rm-bar-count">${t.list.length}</span></li>`).join("");
    return `<section class="overview" aria-labelledby="ov-title">
      <header class="ov-head">
        <div class="ov-brand"><img src="favicon.svg" alt="" width="22" height="22" /> Backup and disaster recovery report</div>
        <h1 id="ov-title">How well protected is our data?</h1>
        <p class="ov-school">${esc(school || "School name not entered")}</p>
        <p class="ov-metaline">Period covered: <strong>${esc(fmtDate(p.from))}</strong> to <strong>${esc(fmtDate(p.to))}</strong>${meta ? " &middot; " + meta : ""}</p>
      </header>
      <div class="tr-tiles">${tiles.join("")}</div>
      <div class="ov-box">
        <h3>Restore tests and exercises each term</h3>
        <p class="muted">The DfE asks for backups to be tested and the results logged every term.</p>
        <ul class="rm-bars">${bars}</ul>
      </div>
    </section>`;
  }

  function systemsSection(d) {
    const rows = d.rows.slice().sort((a, b) => (RAG_ORDER[a.r.rag] - RAG_ORDER[b.r.rag]) || (PRIORITY_ORDER[a.e.priority || ""] - PRIORITY_ORDER[b.e.priority || ""]) || nameOf(a.e).localeCompare(nameOf(b.e)));
    const tested = new Set(d.ev.flatMap(x => x.systems));
    return `<section class="section" aria-labelledby="h-systems">
      <h2 id="h-systems">${num()}. What is backed up <span class="muted">${plural(d.active.length, "system")} in use</span></h2>
      <p class="intro">Every system is checked against the DfE backup standard. Red and Amber are explained in the tasks section. Most urgent first.</p>
      <div class="table-wrap rm-wrap"><table class="data-table rm-table">
        <thead><tr><th scope="col">System</th><th scope="col">Priority</th><th scope="col">Backed up?</th><th scope="col">Run by</th><th scope="col">How often</th><th scope="col">Offline copy</th><th scope="col">Last restore test</th><th scope="col">Tested in period</th><th scope="col">Check</th></tr></thead>
        <tbody>${rows.map(({ e, r, lr }) => `<tr>
          <td>${esc(nameOf(e))}${e.status === "Retired" ? '<span class="area">Retired</span>' : ""}</td>
          <td>${esc(e.priority) || '<span class="missing">Not set</span>'}</td><td>${esc(e.backedUp) || '<span class="missing">Not known</span>'}</td>
          <td>${esc(e.runBy)}</td><td>${esc(e.frequency)}</td><td>${esc(e.offlineCopy)}</td>
          <td class="nowrap">${lr ? esc(short(lr.date)) + (lr.result ? `<span class="area">${esc(lr.result)}</span>` : "") : '<span class="missing">None</span>'}</td>
          <td>${r.rag === "Retired" ? "" : tested.has(e.id) ? "Yes" : (e.backedUp === "No" || e.backedUp === "Not needed (no school data)") ? "n/a" : "No"}</td>
          <td>${pill(r.rag)}</td></tr>`).join("") || `<tr><td colspan="9">No systems recorded.</td></tr>`}</tbody>
      </table></div>
    </section>`;
  }

  function testingSection(d) {
    const { state, terms, notTested, ev } = d;
    const termRows = terms.map(t => `<tr><th scope="row">${esc(t.t.name)} term ${t.t.year}</th><td class="num${t.list.length ? "" : " rm-zero"}">${t.list.length || "None"}</td><td class="num">${t.systems || "·"}</td><td class="num">${t.ok || "·"}</td><td class="num">${t.part || "·"}</td><td class="num">${t.fail || "·"}</td></tr>`).join("");
    const missed = terms.filter(t => !t.list.length).length;
    return `<section class="section" aria-labelledby="h-testing">
      <h2 id="h-testing">${num()}. Restore testing in the period <span class="muted">${plural(ev.length, "test or exercise", "tests and exercises")}</span></h2>
      <p class="intro">A backup only counts if it can be restored. ${missed ? `<strong>${plural(missed, "term")} had no test logged.</strong> ` : "Every term in the period has a test logged. "}Terms are autumn (September to December), spring (January to March) and summer (April to August).</p>
      <div class="table-wrap rm-wrap"><table class="data-table rm-types">
        <thead><tr><th scope="col">Term</th><th scope="col" class="num">Tests</th><th scope="col" class="num">Systems</th><th scope="col" class="num">Success</th><th scope="col" class="num">Partial</th><th scope="col" class="num">Failed</th></tr></thead>
        <tbody>${termRows}</tbody></table></div>
      ${notTested.length ? `<h3>Systems not tested in this period</h3>
        <p class="intro">${plural(notTested.length, "system")} that ${notTested.length === 1 ? "is" : "are"} backed up but ${notTested.length === 1 ? "has" : "have"} no restore test in the period: ${esc(notTested.map(x => nameOf(x.e)).join(", "))}.</p>` : ""}
      ${opts.detail && ev.length ? `<h3>Every test in the period</h3>
        <div class="table-wrap rm-wrap"><table class="data-table rm-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Systems</th><th scope="col">Result</th><th scope="col">Time taken</th><th scope="col">Issues and actions</th></tr></thead>
          <tbody>${ev.map(x => { const rn = rtoNote(state, x); const log = x.x; return `<tr>
            <td class="nowrap">${esc(short(x.date))}</td><td>${esc(x.type)}</td><td>${esc(sysNames(state, x.systems))}${x.what ? `<span class="area">${esc(x.what)}</span>` : ""}</td>
            <td>${resultPill(x.result)}</td><td>${esc(BM.formatHours(x.hours))}${rn ? `<span class="area">${esc(rn)}</span>` : ""}</td>
            <td>${log ? esc([log.issues, log.actions && "Actions: " + log.actions, (log.issues || log.actions) && log.actionStatus && "(" + log.actionStatus + ")"].filter(Boolean).join(" ")) : '<span class="missing">Recorded on the system only</span>'}</td></tr>`; }).join("")}</tbody>
        </table></div>` : ""}
    </section>`;
  }

  function tasksSection(d) {
    const { state, open, tasks } = d;
    const plan = d.sum.plan.reasons;
    const openRows = open.map(x => `<tr><td class="nowrap">${esc(short(x.date))}</td><td>${esc(sysNames(state, x.systems))}</td><td>${resultPill(x.result)}</td><td>${esc(x.issues)}</td><td>${esc(x.actions) || '<span class="missing">None recorded</span>'}</td><td>${esc(x.testedBy)}</td></tr>`).join("");
    // One row per system, its issues listed together, most urgent system first
    const bySys = [];
    tasks.forEach(t => { let g = bySys.find(x => x.e === t.e); if (!g) { g = { e: t.e, list: [] }; bySys.push(g); } g.list.push(t); });
    const taskRows = bySys.map(g => `<tr><td>${esc(nameOf(g.e))}${g.e.priority ? `<span class="area">${esc(g.e.priority)} priority</span>` : ""}</td><td>${esc(g.e.dataOwner) || '<span class="missing">No owner</span>'}</td><td><ul class="rm-issues">${g.list.map(t => `<li>${pill(t.level)} ${esc(t.text)}</li>`).join("")}</ul></td></tr>`).join("");
    return `<section class="section" aria-labelledby="h-tasks">
      <h2 id="h-tasks">${num()}. Tasks to complete <span class="muted">${plural(tasks.length + open.length + plan.length, "item")}</span></h2>
      <h3>Follow-up actions from restore tests (${open.length})</h3>
      ${open.length ? `<div class="table-wrap rm-wrap"><table class="data-table rm-table"><thead><tr><th scope="col">Date</th><th scope="col">Systems</th><th scope="col">Result</th><th scope="col">Issues found</th><th scope="col">Actions agreed</th><th scope="col">Tested by</th></tr></thead><tbody>${openRows}</tbody></table></div>`
        : `<p class="good">No follow-up actions are outstanding.</p>`}
      <h3>Issues to fix on each system (${plural(tasks.length, "issue")} across ${plural(bySys.length, "system")})</h3>
      ${tasks.length ? `<p class="intro">Red items first, then Amber, within each by recovery priority. Each is something the register's checks found against the DfE backup standard.</p>
        <div class="table-wrap rm-wrap"><table class="data-table rm-table"><thead><tr><th scope="col">System</th><th scope="col">Data owner</th><th scope="col">What needs doing</th></tr></thead><tbody>${taskRows}</tbody></table></div>`
        : `<p class="good">No issues found on any system.</p>`}
      <h3>Disaster recovery plan (${plan.length})</h3>
      ${plan.length ? `<ul class="bullets">${plan.map(x => `<li>${pill(x.level)} ${esc(x.text)}</li>`).join("")}</ul>` : `<p class="good">The disaster recovery plan checks are all met.</p>`}
    </section>`;
  }

  function planSection(d) {
    const p = d.state.plan, st = d.state;
    const row = (k, v) => `<tr><th scope="row">${esc(k)}</th><td>${v ? esc(v) : '<span class="missing">Not recorded</span>'}</td></tr>`;
    const contacts = p.contacts.filter(c => c.role || c.organisation);
    return `<section class="section keep-together" aria-labelledby="h-plan">
      <h2 id="h-plan">${num()}. The disaster recovery plan ${pill(d.sum.plan.rag)}</h2>
      <div class="rounded-box"><table class="meta-table"><tbody>
        ${row("Owner of the backup and DR plans", p.drLead)}
        ${row("Where the plan is kept", p.planLocation)}
        ${row("Printed copy kept", p.hardCopy)}
        ${row("Summary shared with all staff", p.summaryShared)}
        ${row("Backup plan last reviewed", short(p.backupPlanReviewed))}
        ${row("Disaster recovery plan last reviewed", short(p.drPlanReviewed))}
        ${row("Plan last tested or exercised", short(BM.lastDrTest(st)))}
        ${row("Where the offline copy is kept", p.offlineLocation)}
        ${row("Key contacts listed", contacts.length ? contacts.map(c => [c.role, c.organisation].filter(Boolean).join(": ")).join("; ") : "")}
      </tbody></table></div>
    </section>`;
  }

  function aboutSection(d) {
    const T = BM.THRESHOLDS;
    return `<section class="section about keep-together" aria-labelledby="h-about">
      <h2 id="h-about">${num()}. How to read this report</h2>
      <div class="rounded-box">
        <ul class="bullets" style="margin-top:0">
          <li><strong>Green</strong> means none of the register's checks found a problem. <strong>Amber</strong> means something should be improved. <strong>Red</strong> means a critical or high priority system is not backed up (or nobody knows), or a restore test failed or is too old.</li>
          <li>Restore tests older than ${T.restoreTestWarnMonths} months are Amber, and older than ${T.restoreTestMaxMonths} months are Red for critical and high priority systems. Reviews older than ${T.reviewMonths} months are flagged.</li>
          <li>The checks follow the DfE digital and technology standard on backing up data, and the RPA conditions of cyber cover where the school is a member: at least 3 copies on 2 devices with 1 off-site, one copy offline or immutable, and regular testing.</li>
          <li>Ratings are worked out on ${esc(fmtDate(d.today))}, the day this report was produced, not at the end of the period.</li>
        </ul>
      </div>
      <p class="muted">Made from the school's own backup register with the IT Schools Compliance Toolkit. It is an internal summary and not an audit. Passwords, encryption keys and recovery codes are never held in the register.</p>
    </section>`;
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  let opts = loadOptions();

  function render() {
    const root = $("report");
    const state = BM.loadState();
    if (!state.items.length) {
      document.title = "Backup and disaster recovery report";
      root.innerHTML = `<div class="empty">
        <h1>No backups to report on yet</h1>
        <p>There is nothing in the backup register in this browser. Add your systems (Quick add is the fastest way), then create the report again.</p>
        <p><a href="backup.html">Open the backup register</a></p>
      </div>`;
      return;
    }
    const today = BM.isoToday();
    const p = periodList(today).find(x => x.key === opts.period) || periodList(today)[0];
    const d = build(state, p, today);
    document.title = `${state.school.name || "School"} - backup and disaster recovery report`;
    sectionNo = 0;
    root.innerHTML = [overview(d, state.school.name), systemsSection(d), testingSection(d), tasksSection(d), planSection(d), aboutSection(d)].join("");
  }

  function bindOptions() {
    const sel = $("opt-period");
    sel.innerHTML = periodList(BM.isoToday()).map(p => `<option value="${esc(p.key)}">${esc(p.label)}</option>`).join("");
    if (!Array.from(sel.options).some(o => o.value === opts.period)) opts.period = "last12";
    sel.value = opts.period;
    sel.addEventListener("change", () => { opts.period = sel.value; saveOptions(); render(); });
    const text = { meeting: "opt-meeting", date: "opt-date", author: "opt-author" };
    Object.entries(text).forEach(([k, id]) => {
      const el = $(id);
      el.value = opts[k];
      el.addEventListener("input", () => {
        opts[k] = el.value.slice(0, TEXT_LIMITS[k]);
        if (k === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) opts.date = "";
        saveOptions(); render();
      });
    });
    const d = $("opt-detail");
    d.checked = opts.detail;
    d.addEventListener("change", () => { opts.detail = d.checked; saveOptions(); render(); });
  }

  $("btn-print").addEventListener("click", () => window.print());
  bindOptions();
  render();
})();
