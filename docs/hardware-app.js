// Hardware and asset register page. Field definitions and compliance rules
// live in hardware-data.js (window.HardwareModel); this file is the page
// itself: views, saving, and Excel/CSV import and export.
(function () {
  "use strict";

  // ── Everything start-up uses is declared here, above init() ──────────────
  // (init() runs on the last line of this file. An earlier tracker bug read a
  // const declared below its load call, and saved data was lost on reload.)
  const HM = window.HardwareModel;
  const AM = window.AssessmentModel;
  const SL = window.SchoolLookup;
  const HIDDEN_SHEET = "_hardware_register";
  const HIDDEN_MARKER = "hardware-register-snapshot";
  const INFO_TITLE = "Hardware and Asset Register";
  const DFE_TEMPLATE_SHEET = "Digital technology assets";   // DfE asset register template
  // Example rows in the DfE template, skipped on import (by serial number)
  const DFE_TEMPLATE_EXAMPLES = ["d12398765x", "as987612435d", "ip34567654z", "ramp341290d", "hpe9876t543e", "vs7654321a"];
  const CELL_CHUNK = 30000;                       // Excel cells hold at most 32,767 characters
  const MAX_HIDDEN_JSON = 8 * 1024 * 1024;
  const MAX_CSV_BYTES = 10 * 1024 * 1024;
  const RAG_CLASS = { Red: "red", Amber: "amber", Green: "green", Closed: "met" };
  const RAG_LIST = ["Red", "Amber", "Green", "Closed"];
  const RAG_ORDER = { Red: 0, Amber: 1, Green: 2, Closed: 3 };
  const RAG_SUB = { Red: "need action now", Amber: "need attention soon", Green: "no issues found", Closed: "disposed of or lost, all recorded" };
  const VIEW_TITLES = {
    dashboard: "Hardware and Asset Register", list: "Asset list", edit: "Edit asset", quick: "Quick add and CSV import",
    school: "School details", guide: "Field guide and rules", fill: "Fill in numbers and serials"
  };
  // Dashboard "needs attention" lists: [title, reason codes]
  const ATTENTION = [
    ["Unsupported, or no support end date", ["unsupported", "no-support-date", "unsupported-stored"]],
    ["Portable devices not confirmed as encrypted", ["not-encrypted"]],
    ["Default admin passwords and exposed admin pages", ["default-password", "admin-exposed"]],
    ["No malware protection, screen lock or firewall", ["no-malware", "no-screen-lock", "no-firewall"]],
    ["Disposal records missing", ["disposal-no-wipe", "disposal-no-weee", "disposal-no-date", "awaiting-disposal"]],
    ["Lost or stolen", ["lost-no-action", "lost-no-dpo", "lost-no-date"]],
    ["Support ending soon", ["support-ending"]],
    ["Updates and firmware checks", ["updates-unknown", "updates-overdue", "firmware-check"]],
    ["Warranties and leases ending", ["warranty-ending", "lease-ending", "lease-ended"]],
    ["Below DfE minimum requirements", ["home-edition", "short-support", "short-warranty"]],
    ["Security settings not confirmed", ["encryption-unknown", "malware-unknown", "screen-lock-unknown", "firewall-unknown", "admin-unknown", "not-managed"]],
    ["Checks overdue, or replacement due", ["audit-overdue", "replacement-due"]],
    ["Missing asset number, serial number or location", ["no-identity", "no-location"]],
    ["Duplicate asset or serial numbers", ["dup-asset-number", "dup-serial"]]
  ];
  const LIST_COLS = [
    ["assetTag", "Asset number"], ["type", "Type"], ["makeModel", "Make and model"], ["where", "Where or who"],
    ["osText", "OS or firmware"], ["supportEnd", "Support ends"], ["status", "Status"], ["rag", "Check"]
  ];
  const BLANK_FILTERS = Object.freeze({ q: "", type: "", status: "", site: "", ownership: "", rag: "", support: "", incomplete: false, duplicates: false });
  // The "Support" filter: which Check reasons each choice looks for
  const SUPPORT_FILTERS = [
    ["any", "Needs checking (any of the below)", ["unsupported", "unsupported-stored", "support-ending", "no-support-date"]],
    ["out", "Out of support, or marked not supported", ["unsupported", "unsupported-stored"]],
    ["ending", "Support ends soon", ["support-ending"]],
    ["nodate", "No support end date recorded", ["no-support-date"]],
    ["lcany", "Published support date to fill in or check", null],
    ["lcfill", "Blank, but a published date is available", null],
    ["lcdiff", "Recorded date differs from the published one", null]
  ];
  // Published support dates (os-lifecycle.js); null-safe if that file did not load
  const lcOf = e => HM.lifecycleFor(e, window.OsLifecycle, today());
  const lcStateOf = e => HM.lifecycleCheck(e, lcOf(e));
  // Checks that mean "a detail has not been filled in yet" (as opposed to a real problem)
  const INCOMPLETE_CODES = ["no-identity", "no-location", "no-support-date", "encryption-unknown", "malware-unknown",
    "screen-lock-unknown", "firewall-unknown", "admin-unknown", "not-managed", "updates-unknown"];
  // Quick add: details shared by every device added in one go
  const SHARED_FIELDS = ["assignment", "ownership", "condition", "purchaseDate", "supplier", "warrantyEnd"];
  const MAX_FILL_ROWS = 300;
  // Columns in the blank CSV template, and which of them are a choice from a list
  const CSV_TEMPLATE_COLS = ["assetTag", "type", "make", "model", "serialNumber", "site", "room", "assignment", "assignedTo", "ownership",
    "os", "osVersion", "supportEnd", "purchaseDate", "warrantyEnd", "supplier"];
  const CSV_CHOICES = ["type", "assignment", "ownership"];
  const NUM_PAD = 4;

  let reg = HM.emptyState();
  let view = "dashboard";
  let editId = null;
  let filters = Object.assign({}, BLANK_FILTERS);
  let sort = { key: "assetTag", dir: 1 };
  let saveTimer = null;
  let profileConflict = null;
  let selected = new Set();           // asset ids ticked in the list
  let showWhy = false;                // "Why" links on the edit form
  let navOrder = [];                  // asset ids, in the order the edit page's Previous / Next follow
  let fillMissingOnly = true;         // fill-in view: only assets missing a number or serial

  const $ = id => document.getElementById(id);

  // ── Helpers ────────────────────────────────────────────────────────────────
  // Escape for HTML text and attribute values (including inside <textarea>)
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  // Only http(s) links are ever put into an href
  function safeHref(v) {
    try {
      const u = new URL(String(v || "").trim());
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
    } catch (e) { return ""; }
  }
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove("show"), 4000);
  }
  const today = () => HM.isoToday();
  const fmt = iso => HM.formatDate(iso) || "";
  const findItem = id => reg.items.find(e => e.id === id);
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const trimmed = v => String(v == null ? "" : v).trim();
  const makeModel = e => [e.make, e.model].map(x => String(x || "").trim()).filter(Boolean).join(" ");
  const where = e => [e.site, e.room, e.assignedTo].map(x => String(x || "").trim()).filter(Boolean).join(", ");
  const osText = e => [e.os, e.osVersion].map(x => String(x || "").trim()).filter(Boolean).join(" ");
  function displayName(e) {
    const tag = String(e.assetTag || "").trim();
    const what = makeModel(e) || e.type || "";
    if (tag && what) return `${tag} · ${what}`;
    return tag || (what ? `${what}${e.serialNumber ? " (" + String(e.serialNumber).trim() + ")" : " (no asset number)"}` : "Untitled asset");
  }
  const ragPill = r => `<span class="rag-pill ${RAG_CLASS[r] || "not-set"}">${esc(r)}</span>`;
  const sortValue = (e, key) => key === "makeModel" ? makeModel(e) : key === "where" ? where(e) : key === "osText" ? osText(e) : String(e[key] || "");
  // Records with the same serial number, or (if no serial) the same asset number, are the same device
  // ("N/A", "unknown" and the like are not real serial numbers, so they never make two devices the same)
  const deviceKey = e => {
    const s = String(e.serialNumber || "").trim().toLowerCase();
    if (s && !HM.isPlaceholder(s)) return "s|" + s;
    const a = String(e.assetTag || "").trim().toLowerCase();
    return a && !HM.isPlaceholder(a) ? "a|" + a : "";
  };

  // Duplicate asset numbers and serial numbers: one rule, in hardware-data.js, used
  // for the flags and for the Amber check
  const NO_DUPS = Object.freeze({ assetTag: [], serialNumber: [] });
  const dupMaps = () => HM.duplicates(reg.items);
  const dupsOf = (e, maps) => maps.get(e.id) || NO_DUPS;
  const hasDup = d => d.assetTag.length > 0 || d.serialNumber.length > 0;
  const dupCount = () => HM.duplicates(reg.items).size;

  // ── Saving ─────────────────────────────────────────────────────────────────
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      localStorage.setItem(HM.STATE_KEY, JSON.stringify(reg));
      return true;
    } catch (e) {
      toast("Could not save in this browser. Export to Excel to keep a copy.");
      return false;
    }
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (saveNow()) {
        const ind = $("save-indicator");
        clearTimeout(save.shown);
        ind.classList.add("saved");
        save.shown = setTimeout(() => ind.classList.remove("saved"), 2000);
      }
    }, 300);
  }

  // ── Shared school profile ─────────────────────────────────────────────────
  // Fill an empty school name and URN from the school chosen on the home page.
  // If the register holds a different school, offer to switch instead.
  function syncFromProfile() {
    const profile = SL && SL.loadProfile();
    if (!profile) return;
    const s = reg.school;
    if ((s.name || s.urn) && SL.differs(s.urn, s.name, profile)) {
      if (s.keptURN !== String(profile.urn)) profileConflict = profile;
      return;
    }
    let changed = false;
    if (!s.name && profile.name) { s.name = AM.limitText(profile.name).slice(0, 300); changed = true; }
    if (!s.urn && profile.urn) { s.urn = AM.limitText(profile.urn).slice(0, 300); changed = true; }
    if (changed) saveNow();
  }
  function profileNotice() {
    if (!profileConflict) return "";
    const p = profileConflict, s = reg.school;
    return `<div class="profile-notice" role="status">
      The school chosen on the home page is <strong>${esc(p.name)}</strong> (URN ${esc(p.urn)}), but this register holds
      <strong>${esc(s.name || "another school")}</strong>${s.urn ? ` (URN ${esc(s.urn)})` : ""}.
      Switching changes the school details only. Your asset list stays as it is.
      <div class="hw-actions">
        <button type="button" class="btn btn-primary btn-sm" id="btn-profile-switch">Switch to ${esc(p.name)}</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-profile-keep">Keep ${esc(s.name || "current details")}</button>
      </div>
    </div>`;
  }

  // ── Dialog (confirmations and import choice) ──────────────────────────────
  // Resolves with the value of the button chosen, or "cancel". Text is set
  // with textContent, so nothing in it is treated as HTML.
  function ask(title, body, buttons) {
    return new Promise(resolve => {
      const d = $("hw-dialog");
      $("hw-dialog-title").textContent = title;
      const b = $("hw-dialog-body");
      b.textContent = "";
      (Array.isArray(body) ? body : [body]).forEach(text => {
        const p = document.createElement("p");
        p.textContent = text;
        b.appendChild(p);
      });
      const wrap = $("hw-dialog-buttons");
      wrap.textContent = "";
      const done = v => { d.close(); resolve(v); };
      buttons.forEach(([label, value, cls]) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn " + (cls || "btn-secondary");
        btn.textContent = label;
        btn.dataset.value = value;
        btn.addEventListener("click", () => done(value));
        wrap.appendChild(btn);
      });
      d.oncancel = e => { e.preventDefault(); done("cancel"); };
      d.showModal();
      const first = wrap.querySelector("button");
      if (first) first.focus();
    });
  }

  // ── Routing ────────────────────────────────────────────────────────────────
  // Every page has its own address (hardware.html#/list, #/edit/<id>, ...), so the
  // browser's Back and Forward buttons move between pages instead of leaving the register.
  //   opts.pop     - we are following Back or Forward (or the opening address): don't add history
  //   opts.replace - swap the current history entry instead of adding one (Previous / Next, delete)
  const ROUTE_VIEWS = ["dashboard", "list", "edit", "quick", "school", "guide", "fill"];
  const routeHash = (v, id) => v === "dashboard" ? "" : "#/" + v + (v === "edit" && id ? "/" + encodeURIComponent(id) : "");
  function parseRoute() {
    const m = /^#\/([a-z]+)(?:\/([^/]+))?$/.exec(location.hash || "");
    if (!m || !ROUTE_VIEWS.includes(m[1])) return { v: "dashboard", id: null };
    let id = null;
    try { id = m[2] ? decodeURIComponent(m[2]) : null; } catch (e) { id = null; }
    return { v: m[1] === "edit" && !id ? "list" : m[1], id };
  }
  function navigate(v, id, opts) {
    opts = opts || {};
    leaveEdit();
    selected.clear();             // a selection never carries over to another page, so a bulk change or delete can't reach rows that are out of sight
    if (v === "add") {
      if (reg.items.length >= HM.MAX_ITEMS) { toast(`The register holds up to ${HM.MAX_ITEMS} assets.`); v = "list"; }
      else {
        const e = HM.blankEntry();
        reg.items.push(e);
        v = "edit"; id = e.id;
      }
    }
    if (v === "edit" && (view !== "edit" || !navOrder.includes(id))) {
      // Previous / Next follow the list as it was when this asset was opened
      navOrder = shownRows().map(x => x.e.id);
      if (!navOrder.includes(id)) navOrder.push(id);
    }
    view = v;
    editId = v === "edit" ? id : null;
    let corrected = false;
    if (view === "edit" && !findItem(editId)) { view = "list"; editId = null; corrected = true; }
    if (!opts.pop || corrected) {
      const want = routeHash(view, editId);
      if (want !== location.hash) {
        const url = location.pathname + location.search + want;
        try { (opts.replace || corrected ? history.replaceState : history.pushState).call(history, null, "", url); } catch (e) { /* history unavailable */ }
      }
    }
    render();
    window.scrollTo(0, 0);
    $("sidebar").classList.remove("open");
    const h = $("content").querySelector("h2");
    if (h) { h.setAttribute("tabindex", "-1"); h.focus({ preventScroll: true }); }
  }

  // An entry left completely empty (Add, then away) is removed again
  function leaveEdit() {
    if (view !== "edit" || !editId) return;
    const e = findItem(editId);
    if (e && isBlank(e)) {
      reg.items = reg.items.filter(x => x !== e);
    }
    saveNow();
  }
  function isBlank(e) {
    const b = HM.blankEntry();
    return HM.FIELDS.every(f => {
      const v = e[f.key], d = b[f.key];
      return Array.isArray(v) ? v.length === 0 : String(v || "") === String(d || "");
    });
  }

  function render() {
    const views = { dashboard: viewDashboard, list: viewList, edit: viewEdit, quick: viewQuick, school: viewSchool, guide: viewGuide, fill: viewFill };
    $("content").innerHTML = (views[view] || viewDashboard)();
    $("topbar-title").textContent = VIEW_TITLES[view] || INFO_TITLE;
    document.title = (VIEW_TITLES[view] && view !== "dashboard" ? VIEW_TITLES[view] + " – " : "") + INFO_TITLE;
    $("sidebar-nav").querySelectorAll("a[data-view]").forEach(a => {
      const on = a.dataset.view === view || ((view === "edit" || view === "fill") && a.dataset.view === "list");
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    bind();
  }

  // ── Dashboard ──────────────────────────────────────────────────────────────
  function schoolLine() {
    const s = reg.school;
    return s.name || s.urn
      ? `<p class="hw-school">School: <strong>${esc(s.name)}</strong>${s.urn ? ` &nbsp;|&nbsp; URN: <strong>${esc(s.urn)}</strong>` : ""}</p>`
      : `<p class="hw-school"><a href="#" data-view="school">Add your school's details</a></p>`;
  }

  function reviewBanner(t) {
    if (!reg.items.length || !HM.registerReviewDue(reg, t)) return "";
    const d = reg.school.lastRegisterReview;
    return `<div class="card card-body hw-banner" role="status">
      <strong>Termly review due.</strong> ${d ? `The whole register was last reviewed on ${esc(fmt(d))}.` : "No whole-register review is recorded yet."}
      The DfE asks for the asset register to be reviewed every term and updated whenever something changes.
      <div class="hw-actions"><button type="button" class="btn btn-secondary btn-sm" id="btn-reviewed">Mark the register as reviewed today</button>
      <a href="#" class="btn btn-secondary btn-sm" data-view="school">Change the date</a></div>
    </div>`;
  }

  function viewDashboard() {
    const t = today();
    const dm = dupMaps();
    const evals = reg.items.map(e => ({ e, r: HM.evaluate(e, t, dm) }));
    const counts = { Red: 0, Amber: 0, Green: 0, Closed: 0 };
    evals.forEach(x => counts[x.r.rag]++);

    if (!reg.items.length) {
      return `<div class="hw-page">
        <h2>Hardware and asset register</h2>
        ${profileNotice()}${schoolLine()}
        <div class="card card-body">
          <p style="margin-top:0">Your register is empty. Record every device and piece of network equipment your school has, so you can show it is supported, secure, and disposed of safely.</p>
          <div class="hw-actions">
            <a href="#" class="btn btn-primary" data-view="quick">Quick add common devices</a>
            <a href="#" class="btn btn-secondary" data-view="add">Add an asset by hand</a>
            <button type="button" class="btn btn-secondary" data-action="import">Import an Excel register or the DfE template</button>
          </div>
        </div>
        ${evidenceBlock()}
      </div>`;
    }

    const cards = RAG_LIST.map(k => `
      <a class="dash-card hw-count" href="#" data-filter-rag="${k}">
        <div class="dash-card-title"><span class="rag-dot ${RAG_CLASS[k]}"></span>${esc(k)}</div>
        <div class="hw-count-num">${counts[k]}</div>
        <div class="hw-count-sub">${esc(RAG_SUB[k])}</div>
      </a>`).join("");

    const lists = ATTENTION.map(([title, codes]) => {
      const rows = [];
      evals.forEach(({ e, r }) => r.reasons.filter(x => codes.includes(x.code)).forEach(x =>
        rows.push(`<li><a href="#" data-edit="${esc(e.id)}">${esc(displayName(e))}</a> ${ragPill(x.level)} <span>${esc(x.text)}</span></li>`)));
      if (!rows.length) return "";
      return `<details class="hw-attention" ${rows.length <= 8 ? "open" : ""}>
        <summary>${esc(title)} <span class="hw-badge">${rows.length}</span></summary>
        <ul>${rows.join("")}</ul></details>`;
    }).join("");

    const active = reg.items.filter(e => e.status !== HM.ST_DISPOSED && e.status !== HM.ST_LOST);
    const tally = (key, opts) => {
      const c = new Map();
      active.forEach(e => { const k = e[key] || "Not recorded"; c.set(k, (c.get(k) || 0) + 1); });
      return opts.concat(["Not recorded"]).filter(o => c.has(o)).map(o =>
        `<tr><td>${esc(o)}</td><td>${c.get(o)}</td></tr>`).join("") || `<tr><td colspan="2">None</td></tr>`;
    };
    // Operating systems and firmware in use, with the earliest support end date
    const osMap = new Map();
    active.forEach(e => {
      const k = osText(e) || "Not recorded";
      const x = osMap.get(k) || { n: 0, end: "" };
      x.n++;
      if (e.supportEnd && (!x.end || e.supportEnd < x.end)) x.end = e.supportEnd;
      osMap.set(k, x);
    });
    const osRows = Array.from(osMap.entries()).sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 25)
      .map(([k, x]) => `<tr><td>${esc(k)}</td><td>${x.n}</td><td class="hw-nowrap">${x.end ? esc(fmt(x.end)) : "Not recorded"}</td></tr>`).join("");

    return `<div class="hw-page">
      <h2>Hardware and asset register</h2>
      ${profileNotice()}${schoolLine()}
      <p class="hw-muted">${plural(reg.items.length, "asset")} recorded, ${active.length} not disposed of or lost. Checked against today's date, ${esc(fmt(t))}.
        <a href="#" data-view="guide">How the checks work</a></p>
      ${reviewBanner(t)}
      <div class="hw-actions"><a class="btn btn-primary btn-sm" href="hardware-report.html">Replacement roadmap report</a>
        <span class="hw-muted">When each device should be replaced, on a ${5}-year refresh cycle.</span></div>
      <div class="dashboard-grid hw-counts">${cards}</div>
      <h3>Needs attention</h3>
      ${lists || `<p class="hw-muted">Nothing needs attention. Keep the register up to date whenever something changes.</p>`}
      <div class="hw-two-col">
        <div><h3>By device type</h3><div class="card hw-table-wrap"><table class="summary-table"><thead><tr><th scope="col">Type</th><th scope="col">Assets</th></tr></thead><tbody>${tally("type", HM.TYPES)}</tbody></table></div></div>
        <div><h3>By status</h3><div class="card hw-table-wrap"><table class="summary-table"><thead><tr><th scope="col">Status</th><th scope="col">Assets</th></tr></thead><tbody>${tally("status", HM.STATUSES)}</tbody></table></div></div>
      </div>
      <h3>Operating systems and firmware in use</h3>
      <p class="hw-muted">Use this to check each version against the manufacturer's support dates, and to keep the operating systems in your software register up to date.</p>
      <div class="card hw-table-wrap"><table class="summary-table"><thead><tr><th scope="col">Operating system or firmware</th><th scope="col">Assets</th><th scope="col">Earliest support end</th></tr></thead><tbody>${osRows || `<tr><td colspan="3">None</td></tr>`}</tbody></table></div>
      ${evidenceBlock()}
    </div>`;
  }

  function evidenceBlock() {
    const link = id => { const s = HM.SOURCES[id]; return `<a class="guidance-link" href="${esc(safeHref(s.url))}" target="_blank" rel="noopener">${esc(s.short)}</a>`; };
    return `<div class="card card-body hw-evidence">
      <h3 style="margin-top:0">Using this register as evidence</h3>
      <p>Export the register to Excel and refer to it from your trackers:</p>
      <ul>
        <li><a href="dfe.html">DfE standards tracker</a>: ${link("dfe-registers")} (the asset register), ${link("dfe-devices-secure")}, ${link("dfe-devices-min")}, ${link("dfe-devices-dispose")} and ${link("dfe-licence")} (end-of-support dates).</li>
        <li><a href="ce.html">Cyber Essentials tracker</a>: Scope (scope-2, scope-4, scope-5: devices, staff BYOD and devices loaned to pupils), Firewalls (fw-2, fw-3), Secure configuration (sc-2, sc-6), Security update management (sum-1 to sum-4: supported operating systems and firmware) and Malware protection (mp-1).</li>
        <li><a href="Softwareregister.html">Software register</a>: list each operating system shown above, with its support end date.</li>
      </ul>
    </div>`;
  }

  // ── List ───────────────────────────────────────────────────────────────────
  function sites() {
    const set = new Set();
    reg.items.forEach(e => { const s = String(e.site || "").trim(); if (s) set.add(s); });
    return Array.from(set).sort((a, b) => a.localeCompare(b)).slice(0, 200);
  }

  function viewList() {
    const opt = (list, cur, all) => `<option value="">${esc(all)}</option>` +
      list.map(o => `<option value="${esc(o)}" ${o === cur ? "selected" : ""}>${esc(o)}</option>`).join("");
    return `<div class="hw-page hw-wide">
      <h2>Asset list</h2>
      <div class="hw-actions">
        <a href="#" class="btn btn-primary btn-sm" data-view="add">&#43; Add an asset</a>
        <a href="#" class="btn btn-secondary btn-sm" data-view="quick">Quick add</a>
        <a href="#" class="btn btn-secondary btn-sm" data-view="fill">Fill in numbers and serials</a>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-mark-checked">Mark the assets shown as checked today</button>
        <button type="button" class="btn btn-success btn-sm" id="btn-export-shown">&#8595; Export the assets shown to Excel</button>
      </div>
      <div class="hw-filters" role="search">
        <div class="form-field"><label for="f-q">Search</label>
          <input type="search" id="f-q" value="${esc(filters.q)}" autocomplete="off" aria-describedby="f-q-help" />
          <span class="hw-sub" id="f-q-help">Asset number, serial, make, model, room or person</span></div>
        <div class="form-field"><label for="f-type">Type</label>
          <select id="f-type" data-filter="type">${opt(HM.TYPES, filters.type, "All types")}</select></div>
        <div class="form-field"><label for="f-status">Status</label>
          <select id="f-status" data-filter="status">${opt(HM.STATUSES, filters.status, "All statuses")}</select></div>
        <div class="form-field"><label for="f-site">Site</label>
          <select id="f-site" data-filter="site">${opt(sites(), filters.site, "All sites")}</select></div>
        <div class="form-field"><label for="f-ownership">Ownership</label>
          <select id="f-ownership" data-filter="ownership">${opt(HM.OWNERSHIP, filters.ownership, "Any ownership")}</select></div>
        <div class="form-field"><label for="f-rag">Check</label>
          <select id="f-rag" data-filter="rag">${opt(RAG_LIST, filters.rag, "All results")}</select></div>
        <div class="form-field"><label for="f-support">Support</label>
          <select id="f-support" data-filter="support"><option value="">Any support position</option>${SUPPORT_FILTERS.map(([k, label]) => `<option value="${k}" ${filters.support === k ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></div>
      </div>
      <div class="card card-body hw-banner" id="dup-banner" role="status" hidden>
        <strong id="dup-banner-text"></strong>
        <button type="button" class="btn btn-secondary btn-sm" data-show-dups>Show them</button>
      </div>
      <div class="card card-body hw-banner" id="lc-banner" role="status" hidden>
        <strong id="lc-banner-text"></strong>
        <span class="hw-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-lc-show">Show them</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-lc-fill" hidden></button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-lc-all" hidden></button>
        </span>
        <span class="hw-muted" id="lc-banner-src"></span>
      </div>
      <label class="hw-check hw-incomplete"><input type="checkbox" id="f-duplicates" ${filters.duplicates ? "checked" : ""} /> Only assets sharing an asset number or serial number with another</label>
      <label class="hw-check hw-incomplete"><input type="checkbox" id="f-incomplete" ${filters.incomplete ? "checked" : ""} /> Only assets with details still to fill in <span class="hw-muted">(no asset number, location or support date, or security answers not given)</span></label>
      <p class="hw-muted" id="list-count" role="status" aria-live="polite"></p>
      <div class="card card-body hw-bulk" id="bulk-bar" hidden>
        <p class="hw-bulk-count" id="bulk-count" role="status" aria-live="polite"></p>
        <div class="hw-bulk-row">
          <div class="form-field"><label for="bulk-field">Set this for them all</label>
            <select id="bulk-field">${bulkFieldOptions()}</select></div>
          <div class="form-field" id="bulk-value-wrap"></div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-bulk-apply">Apply to selected</button>
          <button type="button" class="btn btn-danger btn-sm" id="btn-bulk-delete">Delete selected</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-bulk-clear">Clear selection</button>
        </div>
      </div>
      <div class="card hw-table-wrap" id="list-table"></div>
    </div>`;
  }

  // Fields that can be set on many assets at once: text, date and choice fields
  // (not asset or serial numbers, which are one per device, and not notes)
  const bulkFields = () => HM.FIELDS.filter(f => (f.type === "text" || f.type === "date" || f.type === "select") && f.key !== "assetTag" && f.key !== "serialNumber");
  function bulkFieldOptions() {
    return HM.GROUPS.map(g => {
      const ok = new Set(bulkFields().map(f => f.key));
      const list = g.fields.filter(f => ok.has(f.key));
      return list.length ? `<optgroup label="${esc(g.title)}">${list.map(f => `<option value="${esc(f.key)}">${esc(f.label)}</option>`).join("")}</optgroup>` : "";
    }).join("");
  }
  function bulkValueInput(key) {
    const f = HM.FIELD_BY_KEY.get(key);
    if (!f) return "";
    const label = `<label for="bulk-value">${esc(f.label)}</label>`;
    if (f.type === "select") return `${label}<select id="bulk-value">${f.options.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>`;
    return `${label}<input id="bulk-value" type="${f.type === "date" ? "date" : "text"}" autocomplete="off" />`;
  }

  const supportMatch = (r, key, e) => {
    const f = SUPPORT_FILTERS.find(x => x[0] === key);
    if (!f) return false;
    if (!f[2]) {
      const st = lcStateOf(e);
      return key === "lcfill" ? st === "fill" : key === "lcdiff" ? st === "later" || st === "earlier" : ["fill", "later", "earlier", "ended"].includes(st);
    }
    return r.reasons.some(x => f[2].includes(x.code));
  };
  const isIncomplete = r => r.reasons.some(x => INCOMPLETE_CODES.includes(x.code));
  function filteredRows() {
    const t = today();
    const q = filters.q.trim().toLowerCase();
    const dm = dupMaps();
    return reg.items.map(e => ({ e, r: HM.evaluate(e, t, dm) })).filter(({ e, r }) =>
      (!filters.duplicates || hasDup(dupsOf(e, dm))) &&
      (!q || [e.assetTag, e.serialNumber, e.make, e.model, e.site, e.room, e.assignedTo, e.os].join(" ").toLowerCase().includes(q)) &&
      (!filters.type || e.type === filters.type) &&
      (!filters.status || e.status === filters.status) &&
      (!filters.site || String(e.site || "").trim() === filters.site) &&
      (!filters.ownership || e.ownership === filters.ownership) &&
      (!filters.rag || r.rag === filters.rag) &&
      (!filters.support || supportMatch(r, filters.support, e)) &&
      (!filters.incomplete || isIncomplete(r)));
  }
  // The rows the list shows, in the order it shows them (also used for Previous / Next on the edit page)
  function shownRows() {
    const rows = filteredRows();
    const key = sort.key;
    rows.sort((a, b) => {
      let x, y;
      if (key === "rag") { x = RAG_ORDER[a.r.rag]; y = RAG_ORDER[b.r.rag]; }
      else { x = sortValue(a.e, key).toLowerCase(); y = sortValue(b.e, key).toLowerCase(); }
      // Blanks sort last in both directions
      if (x === "" && y !== "") return 1;
      if (y === "" && x !== "") return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || displayName(a.e).localeCompare(displayName(b.e));
    });
    return rows;
  }

  function renderListTable() {
    const rows = shownRows();
    $("list-count").textContent = `Showing ${rows.length} of ${plural(reg.items.length, "asset")}.`;
    const head = `<th scope="col" class="hw-selcol"><input type="checkbox" id="sel-all" aria-label="Select all ${rows.length} assets shown" /></th>` +
      LIST_COLS.map(([k, label]) => {
      const s = sort.key === k ? (sort.dir > 0 ? "ascending" : "descending") : "none";
      const arrow = s === "ascending" ? "&#9650;" : s === "descending" ? "&#9660;" : "";
      return `<th scope="col" aria-sort="${s}"><button type="button" class="hw-sort" data-sort="${k}">${esc(label)} <span aria-hidden="true">${arrow}</span></button></th>`;
    }).join("") + `<th scope="col"><span class="visually-hidden">Edit</span></th>`;
    updateLcBanner();
    const dm = dupMaps();
    const total = dupCount();
    $("dup-banner").hidden = !total || filters.duplicates;
    $("dup-banner-text").textContent = total ? `${plural(total, "asset")} share an asset number or serial number with another asset.` : "";
    const body = rows.map(({ e, r }) => {
      const tag = trimmed(e.assetTag);
      const label = tag ? esc(tag) : e.serialNumber ? `S/N ${esc(e.serialNumber)}` : '<span class="hw-none">No number yet</span>';
      const dd = dupsOf(e, dm);
      const flags = (dd.assetTag.length ? '<span class="hw-dupflag">Duplicate asset number</span>' : "") + (dd.serialNumber.length ? '<span class="hw-dupflag">Duplicate serial number</span>' : "");
      const lst = lcStateOf(e);
      const dateFlag = lst === "later" || lst === "earlier" ? `<span class="hw-dupflag" title="The published date is ${esc(fmt(lcOf(e).date))}">Differs from published</span>` : "";
      return `<tr>
      <td class="hw-selcol"><input type="checkbox" data-select="${esc(e.id)}" ${selected.has(e.id) ? "checked" : ""} aria-label="Select ${esc(displayName(e))}" /></td>
      <td><a href="#" data-edit="${esc(e.id)}">${label}</a>${tag && e.serialNumber ? `<span class="hw-sub">S/N ${esc(e.serialNumber)}</span>` : ""}${flags}</td>
      <td class="hw-nowrap">${esc(e.type)}</td><td>${esc(makeModel(e))}</td><td>${esc(where(e))}</td><td>${esc(osText(e))}</td>
      <td class="hw-nowrap">${esc(fmt(e.supportEnd))}${dateFlag}</td><td class="hw-nowrap">${esc(e.status)}</td>
      <td>${ragPill(r.rag)}${r.reasons.length ? `<span class="hw-reason-count">${plural(r.reasons.length, "issue")}</span>` : ""}</td>
      <td class="hw-row-actions"><button type="button" class="btn btn-secondary btn-sm" data-edit="${esc(e.id)}" aria-label="Edit ${esc(displayName(e))}">Edit</button></td></tr>`;
    }).join("");
    $("list-table").innerHTML = `<table class="summary-table hw-table"><thead><tr>${head}</tr></thead>
      <tbody>${body || `<tr><td colspan="${LIST_COLS.length + 2}">${reg.items.length ? "No assets match these filters." : "No assets recorded yet."}</td></tr>`}</tbody></table>`;
    $("list-table").querySelectorAll("[data-sort]").forEach(b => b.addEventListener("click", () => {
      sort = sort.key === b.dataset.sort ? { key: sort.key, dir: -sort.dir } : { key: b.dataset.sort, dir: 1 };
      renderListTable();
      const again = $("list-table").querySelector(`[data-sort="${b.dataset.sort}"]`);
      if (again) again.focus();
    }));
    const shownIds = rows.map(x => x.e.id);
    const all = $("sel-all");
    const sync = () => {
      const n = shownIds.filter(id => selected.has(id)).length;
      all.checked = shownIds.length > 0 && n === shownIds.length;
      all.indeterminate = n > 0 && n < shownIds.length;
      updateBulkBar(shownIds);
    };
    all.addEventListener("change", () => {
      shownIds.forEach(id => { if (all.checked) selected.add(id); else selected.delete(id); });
      $("list-table").querySelectorAll("[data-select]").forEach(cb => { cb.checked = all.checked; });
      sync();
    });
    $("list-table").querySelectorAll("[data-select]").forEach(cb => cb.addEventListener("change", () => {
      if (cb.checked) selected.add(cb.dataset.select); else selected.delete(cb.dataset.select);
      sync();
    }));
    sync();
    bindRowActions($("list-table"));
  }

  // Only the selected assets that are shown count, so a filter can never
  // make a bulk change reach assets the person can't see
  const selectedShown = () => shownRows().map(x => x.e).filter(e => selected.has(e.id));
  function updateBulkBar(shownIds) {
    const bar = $("bulk-bar");
    if (!bar) return;
    const n = (shownIds || shownRows().map(x => x.e.id)).filter(id => selected.has(id)).length;
    bar.hidden = !n;
    $("bulk-count").textContent = n ? `${plural(n, "asset")} selected.` : "";
  }

  async function bulkApply() {
    const targets = selectedShown();
    const key = $("bulk-field").value;
    const f = HM.FIELD_BY_KEY.get(key);
    const input = $("bulk-value");
    if (!f || !input || !targets.length) return;
    const raw = String(input.value || "").trim();
    if (!raw) { toast(`Enter a value for "${f.label}" first.`); input.focus(); return; }
    const probe = HM.sanitiseEntry({ [key]: raw })[key];
    if (!probe) { toast(f.type === "date" ? "Enter a valid date." : "That value is not one of the choices."); return; }
    // Questions that don't apply to a device (for example "Storage encrypted?" on a switch) are skipped
    const applies = targets.filter(e => !f.showIf || f.showIf(e));
    const skipped = targets.length - applies.length;
    if (!applies.length) { toast(`"${f.label}" doesn't apply to any of the ${plural(targets.length, "asset")} selected.`); return; }
    const shownValue = f.type === "date" ? fmt(probe) : probe;
    const choice = await ask(`Set "${f.label}" for ${plural(applies.length, "asset")}?`, [
      `"${f.label}" will be set to "${shownValue}" on ${plural(applies.length, "asset")}, replacing any answer already there.`,
      skipped ? `${plural(skipped, "selected asset")} will be left alone because the question doesn't apply to them.` : "Only do this if it is true for every one of them.",
      f.basis === "required" && f.type === "select" ? "This is an answer the register checks. Only choose it if you know it is right for each device." : ""
    ].filter(Boolean), [["Apply", "ok", "btn-primary"], ["Cancel", "cancel"]]);
    if (choice !== "ok") return;
    applies.forEach(e => setField(e, key, raw));
    saveNow();
    renderListTable();
    toast(`Updated ${plural(applies.length, "asset")}.${skipped ? ` ${skipped} skipped.` : ""}`);
  }

  async function bulkDelete() {
    const targets = selectedShown();
    if (!targets.length) return;
    const choice = await ask(`Delete ${plural(targets.length, "asset")}?`, [
      `${plural(targets.length, "selected asset")} will be removed from the register. This cannot be undone.`,
      "If a device has been disposed of, lost or stolen, set its status instead, so the register keeps a record of what happened to it."
    ], [["Delete", "delete", "btn-danger"], ["Cancel", "cancel"]]);
    if (choice !== "delete") return;
    const ids = new Set(targets.map(e => e.id));
    reg.items = reg.items.filter(e => !ids.has(e.id));
    ids.forEach(id => selected.delete(id));
    saveNow();
    renderListTable();
    toast(`Deleted ${plural(ids.size, "asset")}.`);
  }

  async function markShownChecked() {
    const rows = filteredRows().filter(({ e }) => e.status !== HM.ST_DISPOSED && e.status !== HM.ST_LOST);
    if (!rows.length) { toast("No assets to mark: disposed of and lost assets are skipped."); return; }
    const t = today();
    const choice = await ask("Mark these assets as checked today?", [
      `${plural(rows.length, "asset")} shown in the list will have "Last checked" set to ${fmt(t)}.`,
      "Only do this if someone has seen each device and checked its details. Disposed of and lost assets are skipped."
    ], [["Mark as checked", "ok", "btn-primary"], ["Cancel", "cancel"]]);
    if (choice !== "ok") return;
    rows.forEach(({ e }) => { e.lastAudited = t; });
    saveNow();
    renderListTable();
    toast(`${plural(rows.length, "asset")} marked as checked today.`);
  }

  // ── Fill in numbers and serials ───────────────────────────────────────────
  // One compact table for typing in the details that are different for every
  // device, working through the assets shown in the list. Enter moves down a
  // column, so a barcode scanner can be used.
  const FILL_COLS = [["assetTag", "Asset number"], ["serialNumber", "Serial number"], ["room", "Room"]];
  function fillRows() {
    let rows = shownRows().filter(({ e }) => e.status !== HM.ST_DISPOSED && e.status !== HM.ST_LOST);
    if (fillMissingOnly) rows = rows.filter(({ e }) => !trimmed(e.assetTag) || !trimmed(e.serialNumber));
    return rows;
  }
  function viewFill() {
    const all = fillRows();
    const rows = all.slice(0, MAX_FILL_ROWS);
    const body = rows.map(({ e }) => `<tr>
      <th scope="row" class="hw-fill-what">${esc(e.type || "Asset")}<span class="hw-sub">${esc(makeModel(e)) || "&nbsp;"}</span></th>
      ${FILL_COLS.map(([k, label]) => `<td><input type="text" data-fill="${k}" data-id="${esc(e.id)}" value="${esc(e[k])}" aria-label="${esc(label)}: ${esc(displayName(e))}" autocomplete="off" />${k === "serialNumber" || k === "assetTag" ? `<span class="hw-dup" data-dup hidden>Already used by another asset</span>` : ""}</td>`).join("")}
      <td class="hw-row-actions"><a href="#" class="btn btn-secondary btn-sm" data-edit="${esc(e.id)}" aria-label="Open ${esc(displayName(e))}">Open</a></td>
    </tr>`).join("");
    return `<div class="hw-page hw-wide">
      <p><a href="#" data-view="list">&#8592; Back to the asset list</a></p>
      <h2>Fill in numbers and serials</h2>
      <p class="hw-muted">Type each device's asset number, serial number and room. Changes save as you type. Press <strong>Enter</strong> to move down to the next row, which also works with a barcode scanner. The assets shown follow the filters on the asset list.</p>
      <label class="hw-check"><input type="checkbox" id="fill-missing" ${fillMissingOnly ? "checked" : ""} /> Only assets still missing an asset number or serial number</label>
      <p class="hw-muted" role="status" aria-live="polite">${all.length ? `${plural(all.length, "asset")}${all.length > rows.length ? `, showing the first ${rows.length}. Use the filters on the asset list to narrow it down` : ""}.` : ""}</p>
      ${rows.length ? `<div class="card hw-table-wrap"><table class="summary-table hw-fill-table"><thead><tr><th scope="col">Device</th>${FILL_COLS.map(([, l]) => `<th scope="col">${esc(l)}</th>`).join("")}<th scope="col"><span class="visually-hidden">Open</span></th></tr></thead><tbody>${body}</tbody></table></div>`
        : `<div class="card card-body"><p style="margin:0">${reg.items.length ? "Nothing to fill in here: every asset shown has an asset number and a serial number." : "No assets yet."} <a href="#" data-view="list">Back to the asset list</a></p></div>`}
    </div>`;
  }

  // ── Edit form ──────────────────────────────────────────────────────────────
  function fieldInput(f, e) {
    const id = "fld-" + f.key;
    const describedBy = `help-${f.key} why-${f.key}`;
    const v = e[f.key];
    if (f.type === "checks") {
      return f.options.map((o, i) => `<label class="hw-check"><input type="checkbox" data-key="${esc(f.key)}" value="${esc(o)}" ${v.includes(o) ? "checked" : ""} id="${id}-${i}" /> ${esc(o)}</label>`).join("");
    }
    if (f.type === "select") {
      const blank = f.key === "status" ? "" : `<option value="">Not recorded</option>`;
      return `<select id="${id}" data-key="${esc(f.key)}" aria-describedby="${describedBy}">${blank}${f.options.map(o => `<option value="${esc(o)}" ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    }
    if (f.type === "textarea") {
      return `<textarea id="${id}" data-key="${esc(f.key)}" rows="4" aria-describedby="${describedBy}">${esc(v)}</textarea>`;
    }
    const type = f.type === "date" ? "date" : "text";
    return `<input type="${type}" id="${id}" data-key="${esc(f.key)}" value="${esc(v)}" aria-describedby="${describedBy}" />`;
  }

  function whyLine(f) {
    if (!f.refs.length) return "";
    return "Why: " + f.refs.map(id => {
      const s = HM.SOURCES[id];
      return `<a href="${esc(safeHref(s.url))}" target="_blank" rel="noopener">${esc(s.short)}</a>`;
    }).join(" · ");
  }

  function viewEdit() {
    const e = findItem(editId);
    if (!e) return "<p>Not found.</p>";
    const groups = HM.GROUPS.map(g => {
      const fields = g.fields.map(f => {
        const wide = f.type === "textarea" || f.type === "checks";
        const badge = f.basis === "required"
          ? `<span class="hw-basis req">Required by a standard</span>` : `<span class="hw-basis good">Good practice</span>`;
        const label = f.type === "checks"
          ? `<fieldset class="hw-checks" aria-describedby="help-${f.key} why-${f.key}"><legend>${esc(f.label)} ${badge}</legend>${fieldInput(f, e)}</fieldset>`
          : `<label for="fld-${f.key}">${esc(f.label)} ${badge}</label>${fieldInput(f, e)}`;
        return `<div class="form-field hw-field${wide ? " full-width" : ""}" data-wrap="${esc(f.key)}">
          ${label}
          <p class="hw-help" id="help-${f.key}">${esc(f.help)}${f.showIfText ? ` <em>(${esc(f.showIfText)})</em>` : ""}</p>
          <p class="hw-why" id="why-${f.key}">${whyLine(f)}</p>
        </div>`;
      }).join("");
      return `<fieldset class="card hw-group" id="group-${g.id}" data-group="${g.id}">
        <legend>${esc(g.title)}</legend>
        ${g.intro ? `<p class="hw-muted">${esc(g.intro)}</p>` : ""}
        <div class="form-grid">${fields}</div>
      </fieldset>`;
    }).join("");
    const pos = navOrder.indexOf(e.id);
    const nav = `<button type="button" class="btn btn-secondary btn-sm" data-nav="prev"${pos <= 0 ? " disabled" : ""}>&#8592; Previous</button>
        <button type="button" class="btn btn-secondary btn-sm" data-nav="next"${pos < 0 || pos >= navOrder.length - 1 ? " disabled" : ""}>Next &#8594;</button>
        <button type="button" class="btn btn-secondary btn-sm" data-nav="incomplete">Next with details to fill in &#8594;</button>`;
    return `<div class="hw-page${showWhy ? "" : " hw-hide-why"}" id="edit-page">
      <p class="hw-edit-top"><a href="#" data-view="list">&#8592; Back to the asset list</a>
        <span class="hw-pos">${pos >= 0 && navOrder.length > 1 ? `Asset ${pos + 1} of ${navOrder.length}` : ""}</span>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-why" aria-pressed="${showWhy}">${showWhy ? "Hide" : "Show"} where each question comes from</button></p>
      <h2 id="edit-title">${esc(displayName(e))}</h2>
      <p class="hw-muted">Changes save automatically. Fields marked <span class="hw-basis req">Required by a standard</span> support a DfE standard, Cyber Essentials, UK GDPR or waste law; the others are good practice. Questions that don't apply to this device are hidden.</p>
      <div class="card card-body hw-prefill" id="prefill-box"${canFillDetails(e) ? "" : " hidden"}>
        <p style="margin:0 0 8px"><strong id="prefill-name">${esc(makeModel(e))}</strong> is in the Quick add list, which has typical details for it: the device type and, where there is one, the usual operating system or firmware.</p>
        <button type="button" class="btn btn-primary btn-sm" id="btn-prefill">Fill in typical details</button>
        <span class="hw-muted" style="margin-left:8px">Only empty fields are filled in. Check them afterwards.</span>
      </div>
      <div id="rag-panel" class="card card-body hw-rag-panel" aria-live="polite"></div>
      <div id="dup-panel" class="card card-body hw-banner" aria-live="polite" hidden></div>
      <div id="lc-panel" class="card card-body hw-banner" aria-live="polite" hidden></div>
      ${groups}
      <div class="hw-actions hw-sticky-actions" id="edit-actions">
        <a href="#" class="btn btn-primary" data-view="list">Done</a>
        ${nav}
        <button type="button" class="btn btn-secondary" data-duplicate="${esc(e.id)}">Duplicate</button>
        <button type="button" class="btn btn-danger" data-delete="${esc(e.id)}">Delete</button>
      </div>
    </div>`;
  }

  function updateRagPanel(e) {
    const p = $("rag-panel");
    if (!p) return;
    const t = today();
    const r = HM.evaluate(e, t, dupMaps());
    const items = r.reasons.map(x => `<li>${ragPill(x.level)} ${esc(x.text)}</li>`).join("");
    const age = HM.ageText(e.madeDate || e.purchaseDate, t);
    const info = `<p class="hw-info">Cyber Essentials scope: ${esc(HM.ceScope(e))}${age ? ` · Age: ${esc(age)}` : ""}</p>`;
    p.className = "card card-body hw-rag-panel " + (RAG_CLASS[r.rag] || "");
    p.innerHTML = `<div class="hw-rag-head"><strong>Check:</strong> ${ragPill(r.rag)}</div>` +
      (r.rag === "Closed" ? `<p class="hw-muted">Disposed of or lost, with everything recorded. Kept for the record.</p>`
        : items ? `<ul class="hw-reasons">${items}</ul>` : `<p class="hw-muted">No issues found.</p>`) + info;
  }

  // ── Published support dates ────────────────────────────────────────────────
  const lcLive = e => e.status !== HM.ST_DISPOSED && e.status !== HM.ST_LOST;
  function lcCounts() {
    const c = { fill: 0, later: 0, earlier: 0, ended: 0 };
    reg.items.forEach(e => {
      if (!lcLive(e)) return;
      const st = lcStateOf(e);
      if (st in c) c[st]++;
    });
    return c;
  }
  function updateLcBanner() {
    const b = $("lc-banner");
    if (!b) return;
    const d = window.OsLifecycle;
    const { fill, later, earlier, ended } = lcCounts();
    const diff = later + earlier;
    const n = fill + diff + ended;
    b.hidden = !d || !n || ["lcany", "lcfill", "lcdiff"].includes(filters.support);
    const bits = [];
    if (fill) bits.push(`${plural(fill, "asset")} with no support end date ${fill === 1 ? "has" : "have"} one published for the operating system`);
    if (diff) bits.push(`${plural(diff, "asset")} ${diff === 1 ? "has" : "have"} a support end date that differs from the published one`);
    if (ended) bits.push(`${plural(ended, "asset")} ${ended === 1 ? "runs" : "run"} a version published as no longer supported`);
    $("lc-banner-text").textContent = bits.join("; ") + (n ? "." : "");
    $("lc-banner-src").textContent = d ? `Published dates from ${d.source}, checked weekly (data of ${fmt(d.generated)}). A date earlier than the published one can be right if the device itself stops being supported sooner. Always confirm against the manufacturer.` : "";
    const f = $("btn-lc-fill"), a = $("btn-lc-all");
    f.hidden = !fill || !diff;           // with only blanks, "use published" says the same thing
    f.textContent = `Fill in only the ${fill} blank date${fill === 1 ? "" : "s"}`;
    a.hidden = !fill && !diff;
    a.textContent = `Use the published dates for all ${fill + diff} asset${fill + diff === 1 ? "" : "s"}`;
  }
  // overwrite: also replace dates that were entered and differ from the published one
  async function lcApply(overwrite) {
    const targets = reg.items.filter(e => lcLive(e) && (lcStateOf(e) === "fill" || (overwrite && ["later", "earlier"].includes(lcStateOf(e)))));
    if (!targets.length) return;
    const blanks = targets.filter(e => lcStateOf(e) === "fill");
    const changes = targets.filter(e => lcStateOf(e) !== "fill");
    const lines = [];
    if (blanks.length) lines.push(`${plural(blanks.length, "empty support end date")} will be filled in.`);
    if (changes.length) {
      lines.push(`${plural(changes.length, "date")} you or someone else entered will be replaced with the published date:`);
      changes.slice(0, 8).forEach(e => lines.push(`${displayName(e)}: ${fmt(e.supportEnd)} \u2192 ${fmt(lcOf(e).date)}`));
      if (changes.length > 8) lines.push(`...and ${changes.length - 8} more.`);
      lines.push("An earlier date may have been right if the device itself stops being supported sooner than its software. This cannot be undone here: Export Excel first if you want a copy.");
    } else {
      lines.push("Dates already entered are never changed by this option.");
    }
    lines.push("Published dates are the vendor's end of support from endoflife.date. Confirm against the manufacturer where it matters.");
    const choice = await ask(`Use published support dates for ${plural(targets.length, "asset")}?`, lines,
      [[changes.length ? "Replace and fill in" : "Fill them in", "ok", "btn-primary"], ["Cancel", "cancel"]]);
    if (choice !== "ok") return;
    targets.forEach(e => { setField(e, "supportEnd", lcOf(e).date); });
    saveNow();
    renderListTable();
    toast(`Support end date set for ${plural(targets.length, "asset")}.`);
  }
  function updateLcPanel(e) {
    const p = $("lc-panel");
    if (!p) return;
    const lc = lcOf(e);
    const st = HM.lifecycleCheck(e, lc);
    if (!lc || st === "none" || st === "ok") {
      // Nothing to prompt about; still say what was found when it agrees, so the date is trusted
      p.hidden = !(lc && st === "ok");
      p.className = "card card-body hw-info-panel";
      p.innerHTML = lc && st === "ok" ? `<p style="margin:0" class="hw-muted">Published support end date for ${esc(lc.productLabel)} ${esc(lc.release)}: <strong>${esc(fmt(lc.date))}</strong>. It matches the date recorded.</p>` : "";
      return;
    }
    const what = `${esc(lc.productLabel)} ${esc(lc.release)}`;
    const src = `<span class="hw-muted">Source: <a href="${esc(lc.url)}" target="_blank" rel="noopener noreferrer">${esc(lc.source)}</a>, data of ${esc(fmt(lc.generated))}. Confirm against the manufacturer.</span>`;
    p.className = "card card-body hw-banner";
    p.hidden = false;
    if (st === "fill") {
      p.innerHTML = `<p style="margin:0 0 6px"><strong>Published support end date for ${what}: ${esc(fmt(lc.date))}.</strong> No date is recorded for this asset.</p>
        <button type="button" class="btn btn-primary btn-sm" id="btn-lc-use">Use ${esc(fmt(lc.date))}</button> ${src}`;
    } else if (st === "later" || st === "earlier") {
      p.innerHTML = `<p style="margin:0 0 6px"><strong>The support end date recorded does not match the published one.</strong> It is ${esc(fmt(e.supportEnd))}, but ${what} is published as supported until ${esc(fmt(lc.date))}. ${st === "later" ? "Check the recorded date: the software is not supported for longer than the published date." : "That can be right if the device itself stops being supported sooner than its software."}</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-lc-use">Change it to ${esc(fmt(lc.date))}</button> ${src}`;
    } else {
      p.innerHTML = `<p style="margin:0 0 6px"><strong>${what} is published as no longer supported</strong>, with no end date given.</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-lc-no">Mark as not supported</button> ${src}`;
    }
    const use = $("btn-lc-use"), no = $("btn-lc-no");
    if (use) use.addEventListener("click", () => { setField(e, "supportEnd", lc.date); saveNow(); render(); toast("Support end date updated. Check it against the device."); });
    if (no) no.addEventListener("click", () => { setField(e, "supported", "No"); saveNow(); render(); toast('Marked as "not supported".'); });
  }

  function updateDupPanel(e) {
    const p = $("dup-panel");
    if (!p) return;
    const d = dupsOf(e, dupMaps());
    const parts = [["asset number", "assetTag", d.assetTag], ["serial number", "serialNumber", d.serialNumber]].filter(x => x[2].length);
    p.hidden = !parts.length;
    p.innerHTML = parts.map(([label, key, others]) =>
      `<p style="margin:0 0 4px"><strong>This ${label} is also used by:</strong> ${others.slice(0, 5).map(o => `<a href="#" data-edit="${esc(o.id)}">${esc(displayName(o))}</a>`).join(", ")}${others.length > 5 ? ` and ${others.length - 5} more` : ""}.</p>`).join("") +
      (parts.length ? `<p class="hw-muted" style="margin:4px 0 0">Each device should have its own. If it is the same device entered twice, delete one.</p>` : "");
    bindRowActions(p);
  }

  function updateVisibility(e) {
    const c = $("content");
    HM.FIELDS.forEach(f => {
      const w = c.querySelector(`[data-wrap="${f.key}"]`);
      if (w) w.hidden = !!(f.showIf && !f.showIf(e));
    });
    HM.GROUPS.forEach(g => {
      const el = c.querySelector(`[data-group="${g.id}"]`);
      if (el) el.hidden = !!(g.showIf && !g.showIf(e));
    });
  }

  // Take a value from a form control and store it, validated for its field type
  function setField(e, key, value) {
    if (!HM.FIELD_BY_KEY.has(key)) return;
    const clean = HM.sanitiseEntry({ [key]: value });
    e[key] = clean[key];
  }

  // ── Quick add and CSV ──────────────────────────────────────────────────────
  // How many assets in the register already match each Quick add product
  function starterCounts() {
    const m = new Map();
    reg.items.forEach(e => {
      const s = HM.findStarter(e.make, e.model);
      if (s) m.set(s, (m.get(s) || 0) + 1);
    });
    return m;
  }

  function viewQuick() {
    const have = starterCounts();
    const item = (s, i) => {
      const n = have.get(s) || 0;
      const search = [s.label, s.make, s.model, s.hint, s.type, s.group, s.sectionTitle].join(" ").toLowerCase();
      return `<li data-search="${esc(search)}"><label class="hw-check qa-item"><input type="checkbox" data-starter="${i}" />
        <span><span class="qa-name">${esc(s.label)}</span>${s.hint ? ` <span class="hw-muted">${esc(s.hint)}</span>` : ""}${s.generic ? ' <span class="hw-muted">(type only)</span>' : ""}${n ? ` <span class="qa-have">${n} in the register</span>` : ""}</span></label>
        <label class="qa-qty"><span class="visually-hidden">How many ${esc(s.label)}</span><input type="number" data-qty="${i}" min="1" max="${HM.QUICK_MAX}" step="1" inputmode="numeric" value="1" /></label></li>`;
    };
    const sections = HM.STARTER_SECTIONS.map(sec => {
      const idx = HM.STARTERS.map((s, i) => [s, i]).filter(([s]) => s.section === sec.id);
      const groups = sec.groups.map(g => {
        const list = idx.filter(([s]) => s.group === g.title);
        return `<div class="qa-group"><h4>${esc(g.title)}</h4><ul class="hw-starters">${list.map(([s, i]) => item(s, i)).join("")}</ul></div>`;
      }).join("");
      return `<details class="qa-section" data-section="${esc(sec.id)}">
        <summary><span class="qa-title">${esc(sec.title)}</span>
          <span class="qa-meta">${idx.length} item${idx.length === 1 ? "" : "s"}</span>
          <span class="qa-picked" data-picked="${esc(sec.id)}"></span></summary>
        <div class="qa-body">
          <p class="qa-tools"><button type="button" class="btn btn-secondary btn-sm" data-select-section="${esc(sec.id)}">Select all in this section</button></p>
          ${groups}
        </div>
      </details>`;
    }).join("");
    return `<div class="hw-page">
      <h2>Quick add</h2>
      <p>Open a heading, tick the devices your school has, enter how many of each, then select <strong>Add selected</strong>. Each device is added as a separate asset with its type, make, model family and, where there is one, its usual operating system or firmware. Fill in the asset number, exact model, serial number, version and dates from the device and your own records. Use <strong>Something else</strong> at the end of each heading to add a device by its type only. Listing a product here is not a recommendation.</p>
      <div class="card card-body">
        <div class="form-grid">
          <div class="form-field"><label for="q-site">Site or building (optional)</label><input type="text" id="q-site" autocomplete="off" /></div>
          <div class="form-field"><label for="q-room">Room (optional)</label><input type="text" id="q-room" autocomplete="off" /></div>
        </div>
        <details class="qa-shared">
          <summary>Asset numbers and details shared by everything you add (optional)</summary>
          <p class="hw-muted">Give each new device the next asset number automatically, and fill in what is the same for the whole batch, such as who bought them and when. Leave these empty to add devices with nothing filled in.</p>
          <div class="form-grid">
            <div class="form-field"><label for="q-prefix">Asset number prefix</label><input type="text" id="q-prefix" maxlength="40" autocomplete="off" placeholder="e.g. LAP-" aria-describedby="q-num-help" /></div>
            <div class="form-field"><label for="q-start">Start at</label><input type="number" id="q-start" min="0" max="99999999" step="1" inputmode="numeric" autocomplete="off" aria-describedby="q-num-help" /></div>
          </div>
          <p class="hw-help" id="q-num-help">The numbers have ${NUM_PAD} digits. Leave "Start at" empty to carry on after your highest existing number. <strong id="q-num-next"></strong></p>
          <div class="form-grid">${SHARED_FIELDS.map(k => {
            const f = HM.FIELD_BY_KEY.get(k);
            return `<div class="form-field"><label for="q-sh-${esc(k)}">${esc(f.label)}</label>${f.type === "select"
              ? `<select id="q-sh-${esc(k)}"><option value="">Not recorded</option>${f.options.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>`
              : `<input id="q-sh-${esc(k)}" type="${f.type === "date" ? "date" : "text"}" autocomplete="off" />`}</div>`;
          }).join("")}</div>
        </details>
        <div class="qa-search form-field">
          <label for="qa-search">Search the list</label>
          <input type="search" id="qa-search" placeholder="e.g. Latitude, iPad, switch" autocomplete="off" />
        </div>
        <p class="qa-none hw-muted" id="qa-none" hidden>Nothing matches. You can <a href="#" data-view="add">add an asset yourself</a> instead.</p>
        <div class="qa-sections">${sections}</div>
        <div class="qa-bar">
          <button type="button" class="btn btn-primary" id="btn-quick-add">Add selected</button>
          <span class="hw-muted" id="qa-count" role="status" aria-live="polite">Nothing selected yet.</span>
          <span class="qa-own">Can't find it? <a href="#" data-view="add">Add an asset yourself</a>.</span>
        </div>
      </div>
      <h2>Import a list from CSV</h2>
      <div class="card card-body">
        <p style="margin-top:0">Add assets from a spreadsheet saved as CSV, for example an export from Intune, Google Admin or your network management platform. Use a header row; these column names are recognised:</p>
        <p class="hw-muted">${HM.FIELDS.filter(f => f.type !== "checks").map(f => esc(f.label)).join(" · ")}</p>
        <p>Dates can be dd/mm/yyyy or yyyy-mm-dd. Devices already in the register (same serial number, or the same asset number when there is no serial) are skipped.</p>
        <div class="hw-actions">
          <button type="button" class="btn btn-secondary" id="btn-csv-template">&#8595; Download a blank CSV template</button>
          <button type="button" class="btn btn-secondary" id="btn-csv">&#8593; Choose a CSV file</button>
        </div>
        <details class="qa-values">
          <summary>What to type in each column of the template</summary>
          <p class="hw-muted">The template has the main columns. Open it in Excel or Google Sheets, add one row per device and save it as CSV. Any column left empty is simply not filled in.</p>
          <ul class="hw-values">
            <li><strong>Dates</strong>: 31/08/2026 or 2026-08-31.</li>
            ${CSV_CHOICES.map(k => { const f = HM.FIELD_BY_KEY.get(k); return `<li><strong>${esc(f.label)}</strong>: ${f.options.map(o => esc(o)).join(" &middot; ")}.</li>`; }).join("")}
          </ul>
        </details>
      </div>
    </div>`;
  }

  // Fill in the typical details for a Quick add product (device type, make,
  // model family, operating system or firmware). Only empty fields are
  // filled, so nothing the school has entered is changed. Returns how many
  // fields were filled.
  function applyDetails(e) {
    const d = HM.starterDetails(e.make, e.model);
    if (!d) return 0;
    const clean = HM.sanitiseEntry(d);
    let n = 0;
    Object.keys(d).forEach(k => {
      if (!HM.FIELD_BY_KEY.has(k)) return;
      if (!String(e[k] || "").trim() && clean[k]) { e[k] = clean[k]; n++; }
    });
    if (n && !String(e.notes || "").includes(HM.PREFILL_NOTE)) {
      e.notes = AM.limitText((String(e.notes || "").trim() ? e.notes.trim() + "\n\n" : "") + HM.PREFILL_NOTE);
    }
    return n;
  }

  // Can this entry be filled in from the Quick add list? (some fields empty)
  function canFillDetails(e) {
    const d = HM.starterDetails(e.make, e.model);
    return !!d && Object.keys(d).some(k => d[k] && !String(e[k] || "").trim());
  }

  const numberTag = (prefix, n) => prefix + String(n).padStart(NUM_PAD, "0");
  // Highest number already used with this prefix (0 if none), so new numbers carry on from it
  function highestNumber(prefix) {
    const re = new RegExp("^" + prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\d+)$", "i");
    let max = -1;
    reg.items.forEach(e => { const m = re.exec(trimmed(e.assetTag)); if (m) max = Math.max(max, Number(m[1])); });
    return max + 1 > 0 ? max : 0;
  }

  function quickAdd() {
    const c = $("content");
    const site = AM.limitText($("q-site").value).trim().slice(0, 300);
    const room = AM.limitText($("q-room").value).trim().slice(0, 300);
    const picks = [];
    let bad = false;
    c.querySelectorAll("[data-starter]:checked").forEach(el => {
      const i = Number(el.dataset.starter);
      const s = HM.STARTERS[i];
      const q = c.querySelector(`[data-qty="${i}"]`);
      const n = Number(String(q ? q.value : "1").trim());
      if (!s) return;
      if (!Number.isInteger(n) || n < 1 || n > HM.QUICK_MAX) { bad = true; return; }
      picks.push([s, n]);
    });
    if (bad) { toast(`Enter a whole number from 1 to ${HM.QUICK_MAX} for each device ticked.`); return; }
    const total = picks.reduce((t, [, n]) => t + n, 0);
    if (!total) { toast("Tick the devices you want to add first."); return; }
    const room2 = HM.MAX_ITEMS - reg.items.length;
    if (total > room2) { toast(`Only ${room2} more can be added: the register holds up to ${HM.MAX_ITEMS} assets.`); return; }
    // Shared details, checked the same way as anything typed into the form
    const shared = {};
    SHARED_FIELDS.forEach(k => {
      const el = $("q-sh-" + k);
      const v = el ? String(el.value || "").trim() : "";
      if (v && HM.sanitiseEntry({ [k]: v })[k]) shared[k] = v;
    });
    // Asset numbers: a prefix and/or a start number turns numbering on
    const prefix = AM.limitText($("q-prefix").value).trim().slice(0, 40);
    const startRaw = $("q-start").value.trim();
    const numbering = !!(prefix || startRaw);
    let next = 0, first = "", last = "";
    if (startRaw && !(Number.isInteger(Number(startRaw)) && Number(startRaw) >= 0 && Number(startRaw) <= 99999999)) {
      toast("Start at must be a whole number from 0 to 99999999, or empty."); return;
    }
    const used = new Set(reg.items.map(e => trimmed(e.assetTag).toLowerCase()).filter(Boolean));
    if (numbering) next = startRaw === "" ? highestNumber(prefix) + 1 : Number(startRaw);
    picks.forEach(([s, n]) => {
      for (let i = 0; i < n; i++) {
        // Generic items: type only. Products: make and model family, then
        // applyDetails fills the type and operating system and adds the note.
        const e = s.generic
          ? HM.sanitiseEntry(Object.assign({ type: s.type, site, room, status: HM.ST_IN_USE }, shared))
          : HM.sanitiseEntry(Object.assign({ make: s.make, model: s.model, site, room, status: HM.ST_IN_USE }, shared));
        if (!s.generic) applyDetails(e);
        if (numbering) {
          // Skip any number already taken, so every asset number stays unique
          while (used.has(numberTag(prefix, next).toLowerCase())) next++;
          e.assetTag = numberTag(prefix, next);
          used.add(e.assetTag.toLowerCase());
          if (!first) first = e.assetTag;
          last = e.assetTag;
          next++;
        }
        reg.items.push(e);
      }
    });
    saveNow();
    filters = Object.assign({}, BLANK_FILTERS);
    fillMissingOnly = true;
    navigate("fill");
    toast(`Added ${plural(total, "asset")}${numbering ? `, numbered ${first}${last !== first ? " to " + last : ""}` : ""}. Now add each device's serial number${numbering ? "" : " and asset number"}.`);
  }

  // Minimal CSV parser (RFC 4180: quoted fields, doubled quotes, CRLF)
  function parseCSV(text) {
    const rows = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += c;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  // A header row with the main columns, ready to fill in. UTF-8 with a byte
  // order mark, so Excel reads it correctly.
  function downloadCsvTemplate() {
    const head = CSV_TEMPLATE_COLS.map(k => HM.FIELD_BY_KEY.get(k).label).join(",") + "\r\n";
    const url = URL.createObjectURL(new Blob(["\ufeff" + head], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "hardware-register-template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Template downloaded. Add one row per device, save it as CSV, then choose the file here.");
  }

  function importCSV(file) {
    if (!file) return;
    if (!/\.csv$/i.test(file.name || "")) { toast(`Import failed: "${file.name}" is not a .csv file.`); return; }
    if (file.size > MAX_CSV_BYTES) { toast(`Import failed: "${file.name}" is over 10 MB, so it was refused.`); return; }
    const reader = new FileReader();
    reader.onload = async ev => {
      try {
        const rows = parseCSV(String(ev.target.result || "").replace(/^﻿/, "")).filter(r => r.some(c => c.trim()));
        if (!rows.length) throw new Error("the file is empty");
        const items = rowsToItems(rows, false);
        const have = new Set(reg.items.map(deviceKey).filter(Boolean));
        const add = [];
        let skipped = 0;
        items.forEach(e => {
          const k = deviceKey(e);
          if (k && have.has(k)) { skipped++; return; }
          if (k) have.add(k);
          add.push(e);
        });
        const room = HM.MAX_ITEMS - reg.items.length;
        if (!add.length) { toast(`Nothing to add from ${file.name}${skipped ? `: ${skipped} already in the register` : ""}.`); return; }
        const n = Math.min(add.length, room);
        // Asset numbers already used (by the register, or earlier in the file) are allowed but flagged
        const used = new Set(reg.items.map(e => trimmed(e.assetTag).toLowerCase()).filter(t => t && !HM.isPlaceholder(t)));
        let clash = 0;
        add.slice(0, n).forEach(e => {
          const t = trimmed(e.assetTag).toLowerCase();
          if (!t || HM.isPlaceholder(t)) return;
          if (used.has(t)) clash++; else used.add(t);
        });
        const choice = await ask("Add assets from CSV?", [
          `${plural(n, "asset")} will be added to your register from ${file.name}.`,
          skipped ? `${skipped} already in the register will be skipped.` : "",
          clash ? `${plural(clash, "asset")} use an asset number that is already taken. They will be added and flagged as duplicates in the asset list.` : "",
          add.length > room ? `Only ${room} more can be added: the register holds up to ${HM.MAX_ITEMS} assets.` : ""
        ].filter(Boolean), [["Add them", "add", "btn-primary"], ["Cancel", "cancel"]]);
        if (choice !== "add") return;
        reg.items.push(...add.slice(0, room));
        saveNow();
        filters = Object.assign({}, BLANK_FILTERS);
        navigate("list");
        toast(`Added ${plural(n, "asset")} from ${file.name}.`);
      } catch (err) { toast("Import failed: " + err.message); }
    };
    reader.readAsText(file);
  }

  // ── School details ─────────────────────────────────────────────────────────
  function viewSchool() {
    return `<div class="hw-page" style="max-width:680px">
      <h2>School details</h2>
      ${profileNotice()}
      <p class="hw-muted">Filled in from the school you choose on the <a href="index.html">home page</a>. Anything you type here is kept. Changes save automatically.</p>
      <div class="form-grid">
        <div class="form-field full-width"><label for="sch-name">School, college or trust name</label>
          <input type="text" id="sch-name" data-school="name" value="${esc(reg.school.name)}" /></div>
        <div class="form-field"><label for="sch-urn">URN</label>
          <input type="text" id="sch-urn" data-school="urn" value="${esc(reg.school.urn)}" inputmode="numeric" /></div>
        <div class="form-field"><label for="sch-review">Whole register last reviewed</label>
          <input type="date" id="sch-review" value="${esc(reg.school.lastRegisterReview)}" aria-describedby="sch-review-help" />
          <p class="hw-help" id="sch-review-help">The DfE asks for the asset register to be reviewed every term by the person responsible for IT equipment, and checked by the SLT digital lead.</p></div>
      </div>
    </div>`;
  }

  // ── Field guide ────────────────────────────────────────────────────────────
  function viewGuide() {
    const th = HM.THRESHOLDS;
    const rules = RAG_LIST.map(k => `<div class="rag-key-row">${ragPill(k)}<ul class="hw-rule-list">${HM.RULES[k].map(r => `<li>${esc(r)}</li>`).join("")}</ul></div>`).join("");
    const rows = HM.GROUPS.map(g => g.fields.map(f => `<tr>
      <td>${esc(g.title)}</td><td>${esc(f.label)}</td>
      <td>${f.basis === "required" ? "Required by a standard" : "Good practice"}</td>
      <td>${esc(f.help)}${f.showIfText ? ` <em>Applies to: ${esc(f.showIfText)}.</em>` : ""}</td>
      <td>${whyLine(f).replace(/^Why: /, "") || "–"}</td></tr>`).join("")).join("");
    return `<div class="hw-page hw-wide">
      <h2>Field guide and rules</h2>
      <h3>How each asset is checked</h3>
      <p class="hw-muted">Checks use today's date. Thresholds: support ending within ${th.supportEndWarnMonths} months, warranty within ${th.warrantyWarnDays} days, lease within ${th.leaseWarnDays} days, not checked for ${th.auditOverdueMonths} months, updates within ${th.patchWindowDays} days, firewall firmware and whole-register review every ${th.termlyCheckMonths} months (termly). Any Red reason makes the asset Red; otherwise any Amber reason makes it Amber.</p>
      <div class="rag-key">${rules}</div>
      ${evidenceBlock()}
      <h3>Fields</h3>
      <p class="hw-muted">The full reasoning and source quotes are in <a href="https://github.com/jonesj1994/DFEStandards/blob/main/docs/HARDWARE-REGISTER.md" target="_blank" rel="noopener">HARDWARE-REGISTER.md</a>. Column names from the <a href="${esc(safeHref(HM.SOURCES["dfe-template"].url))}" target="_blank" rel="noopener">DfE asset register template</a> are recognised on import.</p>
      <div class="card hw-table-wrap"><table class="summary-table hw-guide">
        <thead><tr><th scope="col">Area</th><th scope="col">Field</th><th scope="col">Basis</th><th scope="col">What it means</th><th scope="col">Requirement it supports</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
    </div>`;
  }

  // ── Events ─────────────────────────────────────────────────────────────────
  function bindRowActions(root) {
    if (!root) return;
    root.querySelectorAll("[data-edit]").forEach(a => a.addEventListener("click", ev => { ev.preventDefault(); navigate("edit", a.dataset.edit); }));
    root.querySelectorAll("[data-duplicate]").forEach(b => b.addEventListener("click", () => duplicate(b.dataset.duplicate)));
    root.querySelectorAll("[data-delete]").forEach(b => b.addEventListener("click", () => remove(b.dataset.delete)));
  }

  function bind() {
    const c = $("content");
    c.querySelectorAll("a[data-view]").forEach(a => a.addEventListener("click", ev => { ev.preventDefault(); navigate(a.dataset.view); }));
    c.querySelectorAll("[data-filter-rag]").forEach(a => a.addEventListener("click", ev => {
      ev.preventDefault();
      filters = Object.assign({}, BLANK_FILTERS, { rag: a.dataset.filterRag });
      navigate("list");
    }));
    c.querySelectorAll("[data-show-dups]").forEach(b => b.addEventListener("click", ev => {
      ev.preventDefault();
      filters = Object.assign({}, BLANK_FILTERS, { duplicates: true });
      if (view === "list") render(); else navigate("list");
    }));
    c.querySelectorAll("[data-action=import]").forEach(b => b.addEventListener("click", () => $("file-input").click()));
    if (view === "dashboard") {
      bindRowActions(c.querySelector(".hw-page"));
      const rv = $("btn-reviewed");
      if (rv) rv.addEventListener("click", () => {
        reg.school.lastRegisterReview = today();
        saveNow(); render(); toast("Register marked as reviewed today.");
      });
    }

    const sw = $("btn-profile-switch");
    if (sw) {
      sw.addEventListener("click", () => {
        reg.school.name = AM.limitText(profileConflict.name).slice(0, 300);
        reg.school.urn = AM.limitText(profileConflict.urn).slice(0, 300);
        reg.school.keptURN = "";
        profileConflict = null;
        saveNow(); render(); toast("School details updated.");
      });
      $("btn-profile-keep").addEventListener("click", () => {
        reg.school.keptURN = AM.limitText(profileConflict.urn).slice(0, 300);
        profileConflict = null;
        saveNow(); render();
      });
    }

    if (view === "list") {
      $("f-q").addEventListener("input", ev => { filters.q = ev.target.value; renderListTable(); });
      c.querySelectorAll("[data-filter]").forEach(s => s.addEventListener("change", () => { filters[s.dataset.filter] = s.value; renderListTable(); }));
      $("btn-mark-checked").addEventListener("click", markShownChecked);
      $("btn-lc-show").addEventListener("click", () => { filters.support = "lcany"; navigate("list"); });
      $("btn-lc-fill").addEventListener("click", () => lcApply(false));
      $("btn-lc-all").addEventListener("click", () => lcApply(true));
      $("btn-export-shown").addEventListener("click", () => exportExcel(true));
      $("f-incomplete").addEventListener("change", ev => { filters.incomplete = ev.target.checked; renderListTable(); });
      $("f-duplicates").addEventListener("change", ev => { filters.duplicates = ev.target.checked; renderListTable(); });
      const bf = $("bulk-field");
      const setBulkValue = () => { $("bulk-value-wrap").innerHTML = bulkValueInput(bf.value); };
      bf.addEventListener("change", setBulkValue);
      setBulkValue();
      $("btn-bulk-apply").addEventListener("click", bulkApply);
      $("btn-bulk-delete").addEventListener("click", bulkDelete);
      $("btn-bulk-clear").addEventListener("click", () => { selected.clear(); renderListTable(); });
      renderListTable();
    }

    if (view === "fill") {
      bindRowActions(c);
      $("fill-missing") && $("fill-missing").addEventListener("change", ev => { fillMissingOnly = ev.target.checked; render(); });
      const inputs = Array.from(c.querySelectorAll("[data-fill]"));
      const dupInputs = inputs.filter(i => i.dataset.fill === "serialNumber" || i.dataset.fill === "assetTag");
      const dupCheck = inp => {
        const e = findItem(inp.dataset.id);
        const note = inp.parentElement.querySelector("[data-dup]");
        if (!e || !note) return;
        const dup = dupsOf(e, dupMaps())[inp.dataset.fill].length > 0;
        note.hidden = !dup;
        inp.setAttribute("aria-invalid", String(dup));
      };
      inputs.forEach(inp => {
        inp.addEventListener("input", () => {
          const e = findItem(inp.dataset.id);
          if (!e) return;
          setField(e, inp.dataset.fill, inp.value);
          if (inp.dataset.fill === "serialNumber" || inp.dataset.fill === "assetTag") dupInputs.forEach(dupCheck);
          save();
        });
        inp.addEventListener("keydown", ev => {
          if (ev.key !== "Enter") return;
          ev.preventDefault();
          const below = inputs.filter(x => x.dataset.fill === inp.dataset.fill);
          const nxt = below[below.indexOf(inp) + 1];
          if (nxt) nxt.focus(); else toast("That was the last one.");
        });
      });
      dupInputs.forEach(dupCheck);
    }

    if (view === "edit") {
      const e = findItem(editId);
      bindRowActions($("edit-actions"));
      const go = id => { if (id) navigate("edit", id, { replace: true }); };
      const pos = () => navOrder.indexOf(e.id);
      c.querySelectorAll("[data-nav]").forEach(b => b.addEventListener("click", () => {
        const kind = b.dataset.nav;
        if (kind === "prev") go(navOrder[pos() - 1]);
        else if (kind === "next") go(navOrder[pos() + 1]);
        else {
          const t = today(), dm = dupMaps();
          const rest = navOrder.slice(pos() + 1).filter(id => { const x = findItem(id); return x && isIncomplete(HM.evaluate(x, t, dm)); });
          if (rest.length) go(rest[0]); else toast("No more assets after this one have details still to fill in.");
        }
      }));
      $("btn-why").addEventListener("click", () => {
        showWhy = !showWhy;
        $("edit-page").classList.toggle("hw-hide-why", !showWhy);
        $("btn-why").setAttribute("aria-pressed", String(showWhy));
        $("btn-why").textContent = (showWhy ? "Hide" : "Show") + " where each question comes from";
      });
      // Typical details from the Quick add list (shown when the make and model match)
      const prefillBox = $("prefill-box");
      const updatePrefill = () => {
        prefillBox.hidden = !canFillDetails(e);
        $("prefill-name").textContent = makeModel(e);
      };
      $("btn-prefill").addEventListener("click", () => {
        const n = applyDetails(e);
        saveNow();
        render();
        toast(n ? `Filled in ${plural(n, "field")}. Check them against the device.` : "Nothing to fill in: those fields already have answers.");
      });
      c.querySelectorAll("[data-key]").forEach(el => {
        const handler = () => {
          const key = el.dataset.key;
          if (el.type === "checkbox") {
            setField(e, key, Array.from(c.querySelectorAll(`input[type=checkbox][data-key="${key}"]:checked`)).map(x => x.value));
          } else {
            setField(e, key, el.value);
          }
          if (["assetTag", "make", "model", "type", "serialNumber"].includes(key)) $("edit-title").textContent = displayName(e);
          updateVisibility(e);
          updateRagPanel(e);
          updateDupPanel(e);
          updateLcPanel(e);
          updatePrefill();
          save();
        };
        el.addEventListener(el.tagName === "SELECT" || el.type === "checkbox" || el.type === "date" ? "change" : "input", handler);
      });
      updateVisibility(e);
      updateRagPanel(e);
      updateDupPanel(e);
      updateLcPanel(e);
    }

    if (view === "quick") {
      const qtyOf = box => c.querySelector(`[data-qty="${box.dataset.starter}"]`);
      // Live counts: items ticked per section heading, and overall with the
      // number of assets that will be added
      const updateCounts = () => {
        let total = 0, assets = 0;
        c.querySelectorAll(".qa-section").forEach(sec => {
          const ticked = Array.from(sec.querySelectorAll("[data-starter]:checked"));
          total += ticked.length;
          ticked.forEach(x => {
            const n = Number(qtyOf(x).value);
            if (Number.isInteger(n) && n > 0 && n <= HM.QUICK_MAX) assets += n;
          });
          sec.querySelector(".qa-picked").textContent = ticked.length ? `${ticked.length} selected` : "";
        });
        $("qa-count").textContent = total ? `${total} selected (${plural(assets, "asset")})` : "Nothing selected yet.";
      };
      c.querySelectorAll("[data-starter]").forEach(x => x.addEventListener("change", updateCounts));
      // Typing a quantity ticks the item
      c.querySelectorAll("[data-qty]").forEach(q => q.addEventListener("input", () => {
        const box = c.querySelector(`[data-starter="${q.dataset.qty}"]`);
        if (box && q.value.trim()) box.checked = true;
        updateCounts();
      }));
      c.querySelectorAll("[data-select-section]").forEach(b => b.addEventListener("click", () => {
        const sec = b.closest(".qa-section");
        const list = Array.from(sec.querySelectorAll("li:not([hidden]) [data-starter]"));
        const allOn = list.length && list.every(x => x.checked);
        list.forEach(x => { x.checked = !allOn; });
        b.textContent = allOn ? "Select all in this section" : "Clear this section";
        updateCounts();
      }));
      // Search: show matching items and open the sections they are in
      $("qa-search").addEventListener("input", () => {
        const q = $("qa-search").value.trim().toLowerCase();
        let any = false;
        c.querySelectorAll(".qa-section").forEach(sec => {
          let hits = 0;
          sec.querySelectorAll("li[data-search]").forEach(li => {
            const show = !q || li.dataset.search.includes(q);
            li.hidden = !show;
            if (show) hits++;
          });
          sec.querySelectorAll(".qa-group").forEach(g => { g.hidden = !g.querySelector("li:not([hidden])"); });
          sec.hidden = !hits;
          sec.open = !!q && hits > 0;
          if (hits) any = true;
        });
        $("qa-none").hidden = any;
      });
      const numHint = () => {
        const pre = AM.limitText($("q-prefix").value).slice(0, 40);
        const startRaw = $("q-start").value.trim();
        $("q-num-next").textContent = pre || startRaw
          ? `Next number: ${numberTag(pre, startRaw === "" ? highestNumber(pre) + 1 : Number(startRaw))}`
          : "";
      };
      $("q-prefix").addEventListener("input", numHint);
      $("q-start").addEventListener("input", numHint);
      $("btn-quick-add").addEventListener("click", quickAdd);
      $("btn-csv").addEventListener("click", () => $("csv-input").click());
      $("btn-csv-template").addEventListener("click", downloadCsvTemplate);
    }

    if (view === "school") {
      c.querySelectorAll("[data-school]").forEach(el => el.addEventListener("input", () => {
        reg.school[el.dataset.school === "urn" ? "urn" : "name"] = AM.limitText(el.value).slice(0, 300);
        save();
      }));
      $("sch-review").addEventListener("change", ev => {
        reg.school.lastRegisterReview = HM.validDate(ev.target.value);
        save();
      });
    }
  }

  function duplicate(id) {
    const e = findItem(id);
    if (!e) return;
    if (reg.items.length >= HM.MAX_ITEMS) { toast(`The register holds up to ${HM.MAX_ITEMS} assets.`); return; }
    leaveEdit();
    const copy = HM.sanitiseEntry(JSON.parse(JSON.stringify(e)));
    copy.id = HM.newId();
    // Each device has its own asset number and serial number
    copy.assetTag = "";
    copy.serialNumber = "";
    reg.items.splice(reg.items.indexOf(e) + 1, 0, copy);
    saveNow();
    view = "list";               // so navigate's leaveEdit does nothing
    navigate("edit", copy.id);
    toast("Copy made. Add its asset number and serial number, and change anything else that differs.");
  }

  async function remove(id) {
    const e = findItem(id);
    if (!e) return;
    const choice = await ask("Delete this asset?", [
      `"${displayName(e)}" will be removed from the register. This cannot be undone.`,
      "If the device has been disposed of, lost or stolen, set its status instead, so the register keeps a record of what happened to it."
    ], [["Delete", "delete", "btn-danger"], ["Cancel", "cancel"]]);
    if (choice !== "delete") return;
    reg.items = reg.items.filter(x => x.id !== id);
    saveNow();
    if (view === "edit") { view = "list"; editId = null; }
    navigate(view, null, { replace: true });
    toast(`Deleted "${displayName(e)}".`);
  }

  // ── Excel export ───────────────────────────────────────────────────────────
  const cellValue = v => (Array.isArray(v) ? v.join(", ") : v == null ? "" : v);

  function filterSummary() {
    const bits = [];
    if (filters.q.trim()) bits.push(`Search: "${filters.q.trim()}"`);
    [["type", "Type"], ["status", "Status"], ["site", "Site"], ["ownership", "Ownership"], ["rag", "Check"]].forEach(([k, l]) => { if (filters[k]) bits.push(`${l}: ${filters[k]}`); });
    if (filters.support) bits.push("Support: " + SUPPORT_FILTERS.find(x => x[0] === filters.support)[1]);
    if (filters.duplicates) bits.push("Only assets sharing an asset number or serial number");
    if (filters.incomplete) bits.push("Only assets with details still to fill in");
    return bits.length ? bits.join("; ") : "None (every asset)";
  }

  // shownOnly: just the assets the list is showing now, as a report (not a backup)
  function exportExcel(shownOnly) {
    shownOnly = shownOnly === true;
    leaveEdit();
    const t = today();
    const dm0 = dupMaps();
    const items = shownOnly ? shownRows().map(x => x.e) : reg.items;
    const sumSrc = shownOnly ? Object.assign({}, reg, { items }) : reg;
    const wb = XLSX.utils.book_new();
    const sum = HM.summarise(sumSrc, t);
    const th = HM.THRESHOLDS;

    const info = [
      [INFO_TITLE],
      ["School", reg.school.name],
      ["URN", reg.school.urn],
      ["Exported on", t],
      ["Register last reviewed", reg.school.lastRegisterReview],
      ...(shownOnly ? [["Report type", "Only the assets shown in the asset list when this was exported"], ["Filters applied", filterSummary()], ["Assets in this report", items.length], ["Assets in the register", reg.items.length]] : [["Assets", reg.items.length]]),
      ["Red", sum.Red], ["Amber", sum.Amber], ["Green", sum.Green], ["Closed", sum.Closed],
      [],
      ["Checks", `Red and Amber are worked out on the export date. Thresholds: support ending within ${th.supportEndWarnMonths} months, warranty within ${th.warrantyWarnDays} days, lease within ${th.leaseWarnDays} days, not checked for ${th.auditOverdueMonths} months, updates within ${th.patchWindowDays} days, firewall firmware checked every ${th.termlyCheckMonths} months.`],
      shownOnly ? ["Import", "This is a report of part of the register, so it cannot be used to restore it. Use Export Excel on the full register for a backup."]
        : ["Import", "Import this file on the Hardware and Asset Register page to restore it exactly."]
    ];
    const wsI = XLSX.utils.aoa_to_sheet(info);
    wsI["!cols"] = [{ wch: 22 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(wb, wsI, "Info");

    const header = ["ID"].concat(HM.FIELDS.map(f => f.label), ["Age", "Cyber Essentials scope", "Check", "Reasons"]);
    const rows = [header];
    const dm = dm0;
    items.forEach(e => {
      const r = HM.evaluate(e, t, dm);
      rows.push([e.id].concat(HM.FIELDS.map(f => cellValue(e[f.key])),
        [HM.ageText(e.madeDate || e.purchaseDate, t), HM.ceScope(e), r.rag, r.reasons.map(x => `${x.level}: ${x.text}`).join("\n")]));
    });
    const wsR = XLSX.utils.aoa_to_sheet(rows);
    wsR["!cols"] = header.map((h, i) => ({ wch: i === 0 ? 20 : h === "Reasons" ? 70 : h === "Notes" ? 50 : Math.max(14, Math.min(30, h.length)) }));
    wsR["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 1), c: header.length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, wsR, "Register");

    const att = [["Asset number", "Type", "Make and model", "Serial number", "Where or who", "Check", "Issue"]];
    items.forEach(e => HM.evaluate(e, t, dm).reasons.forEach(x => att.push([e.assetTag, e.type, makeModel(e), e.serialNumber, where(e), x.level, x.text])));
    if (att.length === 1) att.push(["Nothing needs attention."]);
    const wsA = XLSX.utils.aoa_to_sheet(att);
    wsA["!cols"] = [{ wch: 16 }, { wch: 18 }, { wch: 28 }, { wch: 18 }, { wch: 28 }, { wch: 8 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(wb, wsA, "Needs attention");

    const guide = [["Area", "Field", "Basis", "What it means", "Applies to", "Requirement it supports", "Source links"]];
    HM.FIELDS.forEach(f => guide.push([
      f.groupTitle, f.label, f.basis === "required" ? "Required by a standard" : "Good practice", f.help, f.showIfText || "All assets",
      f.refs.map(id => HM.SOURCES[id].short).join("; "), f.refs.map(id => HM.SOURCES[id].url).filter((u, i, a) => a.indexOf(u) === i).join(" ")
    ]));
    guide.push([]);
    RAG_LIST.forEach(k => HM.RULES[k].forEach(r => guide.push(["Check rules", k, "", r])));
    const wsG = XLSX.utils.aoa_to_sheet(guide);
    wsG["!cols"] = [{ wch: 20 }, { wch: 40 }, { wch: 22 }, { wch: 70 }, { wch: 30 }, { wch: 80 }, { wch: 60 }];
    XLSX.utils.book_append_sheet(wb, wsG, "Field guide");

    if (!shownOnly) writeHiddenSheet(wb, { kind: HIDDEN_MARKER, schemaVersion: HM.SCHEMA_VERSION, exportedAt: new Date().toISOString(), school: reg.school, items: reg.items });

    const name = reg.school.name ? "_" + reg.school.name.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 60) : "";
    const file = `Hardware_${shownOnly ? "Report" : "Register"}${name}_${t}.xlsx`;
    XLSX.writeFile(wb, file);
    toast("Exported: " + file);
  }

  // Hidden sheet for an exact round trip, chunked like assessment-model.js's
  // "_assessment" sheet. Row 1: [marker, schema version, number of chunks].
  function writeHiddenSheet(wb, obj) {
    const json = JSON.stringify(obj);
    const rows = [[HIDDEN_MARKER, HM.SCHEMA_VERSION, 0]];
    for (let i = 0; i < json.length; i += CELL_CHUNK) rows.push([json.slice(i, i + CELL_CHUNK)]);
    rows[0][2] = rows.length - 1;
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), HIDDEN_SHEET);
    wb.Workbook = wb.Workbook || {};
    wb.Workbook.Sheets = wb.Workbook.Sheets || [];
    const idx = wb.SheetNames.indexOf(HIDDEN_SHEET);
    while (wb.Workbook.Sheets.length <= idx) wb.Workbook.Sheets.push({});
    wb.Workbook.Sheets[idx].Hidden = 1;
  }

  // Returns the raw object, or null if there is no hidden sheet. Throws if it is damaged.
  function readHiddenSheet(wb) {
    const ws = sheet(wb, HIDDEN_SHEET);
    if (!ws) return null;
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
    if (!rows.length || rows[0][0] !== HIDDEN_MARKER) throw new Error("not in the expected format");
    const n = Number(rows[0][2]);
    if (!Number.isInteger(n) || n < 1 || n > Math.ceil(MAX_HIDDEN_JSON / CELL_CHUNK)) throw new Error("too large or damaged");
    let json = "";
    for (const r of rows.slice(1, 1 + n)) {
      json += String(r[0] == null ? "" : r[0]);
      if (json.length > MAX_HIDDEN_JSON) throw new Error("too large");
    }
    const obj = JSON.parse(json);
    if (!obj || typeof obj !== "object" || obj.kind !== HIDDEN_MARKER) throw new Error("not a hardware register");
    return obj;
  }

  // Sheet by name, only if the workbook really lists it (never via the prototype)
  function sheet(wb, name) {
    return Array.isArray(wb.SheetNames) && wb.SheetNames.includes(name) && Object.prototype.hasOwnProperty.call(wb.Sheets, name) ? wb.Sheets[name] : null;
  }

  // ── Excel import ───────────────────────────────────────────────────────────
  // Hidden sheet first (exact), then the visible Register sheet or a filled-in
  // DfE asset register template. Tracker and other register exports are
  // refused with a clear message.
  function readWorkbook(wb) {
    const notes = [];
    if (sheet(wb, HIDDEN_SHEET)) {
      try {
        const raw = readHiddenSheet(wb);
        if (Number(raw.schemaVersion) > HM.SCHEMA_VERSION) notes.push("the file was made by a newer version of the register; some details may be missing");
        return { state: HM.sanitiseState(raw), from: "hidden", notes };
      } catch (e) {
        notes.push("the hidden sheet was damaged (" + e.message + "), so the visible Register sheet was used");
      }
    }
    // Not a hardware register export: say what it is if we can
    let framework = "";
    try {
      const snap = AM && AM.readSnapshotSheet(XLSX, wb);
      if (snap && AM.isFramework(snap.framework)) framework = snap.framework;
    } catch (e) { /* not a tracker snapshot */ }
    const info = sheet(wb, "Info");
    const a1 = info && info.A1 ? AM.limitText(info.A1.v).trim().slice(0, 80) : "";
    if (!framework && a1) {
      if (/digital (&|and) technology standards/i.test(a1)) framework = "dfe";
      else if (/cyber essentials/i.test(a1)) framework = "cyber-essentials";
    }
    if (framework) {
      const f = AM.FRAMEWORKS[framework];
      throw new Error(`this file is a ${f.label} export, not a hardware register. Open it in the ${f.shortLabel} tracker instead.`);
    }
    if (a1 && a1 !== INFO_TITLE) {
      throw new Error(`this file is a "${a1}" export, not a hardware register. Import it on that page instead.`);
    }
    const otherHidden = (wb.SheetNames || []).find(n => /^_/.test(n) && n !== HIDDEN_SHEET);
    if (otherHidden && !notes.length) {
      throw new Error("this file was exported from another tracker or register, not the hardware register.");
    }
    if (sheet(wb, "Register")) return { state: readVisible(wb, "Register", false), from: "visible", notes };
    if (sheet(wb, DFE_TEMPLATE_SHEET)) return { state: readVisible(wb, DFE_TEMPLATE_SHEET, true), from: "template", notes };
    throw new Error(`no hardware register found in this file (it needs a sheet called Register, or "${DFE_TEMPLATE_SHEET}" from the DfE template)`);
  }

  const norm = s => String(s == null ? "" : s).trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  // Column heading -> field key (labels, keys and DfE template headings).
  // A Map keyed by normalised text, so headings can never reach the prototype.
  const HEADINGS = (() => {
    const m = new Map();
    HM.FIELDS.forEach(f => [f.label, f.key].concat(f.aliases || []).forEach(h => { const n = norm(h); if (n && !m.has(n)) m.set(n, f.key); }));
    m.set("id", "id");
    m.set(norm("Is the asset owned by your school or college?"), "_owned");
    m.set(norm("Is this asset leased or loaned?"), "_leaseLoan");
    return m;
  })();

  // Excel date serials and dd/mm/yyyy text become ISO dates
  function importDate(v) {
    if (typeof v === "number" && isFinite(v) && v > 0 && v < 200000) {
      const d = XLSX.SSF.parse_date_code(v);
      if (d) return HM.validDate(`${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`);
    }
    const s = String(v == null ? "" : v).trim();
    const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (uk) return HM.validDate(`${uk[3]}-${uk[2].padStart(2, "0")}-${uk[1].padStart(2, "0")}`);
    return HM.validDate(s.slice(0, 10));
  }

  // Rows (first row with a known heading is the header) -> sanitised entries.
  // Used by the visible Register sheet, the DfE template and CSV files.
  function rowsToItems(rows, template) {
    const hi = rows.findIndex(r => r.filter(c => HEADINGS.has(norm(c)) && HEADINGS.get(norm(c)) !== "id").length >= 2);
    if (hi < 0) throw new Error("no column headings were recognised (for example Asset number, Device type, Serial number)");
    const map = rows[hi].map(h => HEADINGS.get(norm(h)) || null);
    const items = [];
    rows.slice(hi + 1).forEach(r => {
      if (items.length >= HM.MAX_ITEMS) return;
      const first = String(r.find(c => String(c).trim() !== "") || "");
      if (/^how to fill in/i.test(first.trim())) return;
      const raw = {};
      map.forEach((key, i) => {
        if (!key || r[i] === "" || r[i] == null) return;
        const f = HM.FIELD_BY_KEY.get(key);
        if (key === "id") raw.id = String(r[i]);
        else if (key === "_owned" || key === "_leaseLoan") raw[key] = AM.limitText(r[i]).trim();
        else if (f && f.type === "date") raw[key] = importDate(r[i]);
        else if (f) raw[key] = AM.limitText(r[i]);
      });
      // DfE template: two ownership columns become one
      const ll = String(raw._leaseLoan || "").toLowerCase(), own = String(raw._owned || "").toLowerCase();
      if (!raw.ownership) {
        if (/lease/.test(ll)) raw.ownership = "Leased";
        else if (/loan/.test(ll)) raw.ownership = "Loaned or provided by another organisation";
        else if (own === "yes") raw.ownership = "Owned by the school";
      }
      delete raw._leaseLoan; delete raw._owned;
      const e = HM.sanitiseEntry(raw);
      if (!["assetTag", "serialNumber", "make", "model", "type"].some(k => String(e[k] || "").trim())) return;
      if (template && DFE_TEMPLATE_EXAMPLES.includes(String(e.serialNumber).trim().toLowerCase())) return;
      items.push(e);
    });
    return items;
  }

  function readVisible(wb, name, template) {
    const s = HM.emptyState();
    const info = sheet(wb, "Info");
    if (info) {
      XLSX.utils.sheet_to_json(info, { header: 1, raw: true, defval: "" }).forEach(r => {
        if (norm(r[0]) === "school") s.school.name = AM.limitText(r[1]).slice(0, 300);
        if (norm(r[0]) === "urn") s.school.urn = AM.limitText(r[1]).slice(0, 300);
        if (norm(r[0]) === "register last reviewed") s.school.lastRegisterReview = importDate(r[1]);
      });
    }
    const rows = XLSX.utils.sheet_to_json(sheet(wb, name), { header: 1, raw: true, defval: "" });
    s.items = rowsToItems(rows, template);
    return HM.sanitiseState(s);
  }

  function importExcel(file) {
    try { AM.checkImportFile(file); }
    catch (err) { toast("Import failed: " + err.message); return; }
    leaveEdit();
    const reader = new FileReader();
    reader.onload = async ev => {
      let parsed;
      try {
        const wb = XLSX.read(new Uint8Array(ev.target.result), AM.SAFE_XLSX_READ);
        parsed = readWorkbook(wb);
      } catch (err) { toast("Import failed: " + err.message); return; }
      const n = parsed.state.items.length, m = reg.items.length;
      const lines = [`${file.name} has ${plural(n, "asset")}${parsed.state.school.name ? ` for ${parsed.state.school.name}` : ""}. Your register has ${m}.`];
      if (parsed.from === "visible") lines.push("This file has no hidden copy, so it was read from the visible Register sheet. Check the details after importing.");
      if (parsed.from === "template") lines.push("This looks like the DfE asset register template. Its example rows are skipped. Check the details after importing: security questions are not in the template, so they will show as not confirmed.");
      parsed.notes.forEach(x => lines.push("Note: " + x + "."));
      let choice;
      if (!m) {
        choice = await ask("Import this register?", lines, [["Import", "replace", "btn-primary"], ["Cancel", "cancel"]]);
      } else {
        lines.push("Merge: add the file's assets to your register, updating assets with the same ID, the same serial number, or (if there is no serial number) the same asset number.");
        lines.push(`Replace: remove your ${plural(m, "current asset")} and use the file's instead. This cannot be undone, so export your register first if you might need it.`);
        choice = await ask("Import: merge or replace?", lines, [["Merge", "merge", "btn-primary"], ["Replace", "replace", "btn-danger"], ["Cancel", "cancel"]]);
      }
      if (choice === "cancel") return;
      applyImport(parsed.state, choice);
      view = "dashboard";
      render();
      toast(`Imported ${plural(n, "asset")} (${choice === "merge" ? "merged" : "replaced"}).`);
    };
    reader.readAsArrayBuffer(file);
  }

  function applyImport(incoming, mode) {
    if (mode === "replace") {
      const current = reg.school;
      reg = incoming;
      // A file with no school details keeps the current ones
      if (!reg.school.name && !reg.school.urn) { reg.school.name = current.name; reg.school.urn = current.urn; }
      if (!reg.school.lastRegisterReview) reg.school.lastRegisterReview = current.lastRegisterReview;
      reg.school.keptURN = current.keptURN || "";
    } else {
      incoming.items.forEach(e => {
        let i = reg.items.findIndex(x => x.id === e.id);
        const k = deviceKey(e);
        if (i < 0 && k) i = reg.items.findIndex(x => deviceKey(x) === k);
        if (i >= 0) reg.items[i] = Object.assign(e, { id: reg.items[i].id });
        else if (reg.items.length < HM.MAX_ITEMS) {
          if (reg.items.some(x => x.id === e.id)) e.id = HM.newId();
          reg.items.push(e);
        }
      });
      if (!reg.school.name) reg.school.name = incoming.school.name;
      if (!reg.school.urn) reg.school.urn = incoming.school.urn;
      if (incoming.school.lastRegisterReview > (reg.school.lastRegisterReview || "")) reg.school.lastRegisterReview = incoming.school.lastRegisterReview;
    }
    profileConflict = null;
    syncFromProfile();
    saveNow();
  }

  // ── Start-up ───────────────────────────────────────────────────────────────
  function init() {
    reg = HM.loadState();
    syncFromProfile();
    $("btn-export").addEventListener("click", exportExcel);
    $("btn-import").addEventListener("click", () => $("file-input").click());
    $("file-input").addEventListener("change", ev => {
      if (ev.target.files[0]) importExcel(ev.target.files[0]);
      ev.target.value = "";
    });
    $("csv-input").addEventListener("change", ev => {
      if (ev.target.files[0]) importCSV(ev.target.files[0]);
      ev.target.value = "";
    });
    $("menu-toggle").addEventListener("click", () => $("sidebar").classList.toggle("open"));
    $("sidebar-nav").addEventListener("click", ev => {
      const a = ev.target.closest("a[data-view]");
      if (!a) return;
      ev.preventDefault();
      navigate(a.dataset.view);
    });
    // Save any pending change when the page is closed or reloaded
    window.addEventListener("popstate", () => { const r = parseRoute(); navigate(r.v, r.id, { pop: true }); });
    window.addEventListener("pagehide", () => { if (saveTimer) saveNow(); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && saveTimer) saveNow(); });
    const first = parseRoute();
    if (first.v === "dashboard") render(); else navigate(first.v, first.id, { pop: true });
  }

  init();
})();
