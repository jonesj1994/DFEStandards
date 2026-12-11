// Software register page. Field definitions and compliance rules live in
// register-data.js (window.RegisterModel); this file is the page itself:
// views, saving, and Excel/CSV import and export.
(function () {
  "use strict";

  // ── Everything start-up uses is declared here, above init() ──────────────
  // (init() runs on the last line of this file. An earlier tracker bug read a
  // const declared below its load call, and saved data was lost on reload.)
  const RM = window.RegisterModel;
  const AM = window.AssessmentModel;
  const SL = window.SchoolLookup;
  const HIDDEN_SHEET = "_software_register";
  // Columns of the CSV template, and the fields that choice columns accept
  const CSV_COLS = ["name", "vendor", "category", "type", "businessOwner", "technicalOwner", "licenceStatus", "renewalDate", "supportEnd"];
  const CSV_CHOICES = ["category", "type", "licenceStatus"];
  const HIDDEN_MARKER = "software-register-snapshot";
  const CELL_CHUNK = 30000;                       // Excel cells hold at most 32,767 characters
  const MAX_HIDDEN_JSON = 5 * 1024 * 1024;
  const MAX_CSV_BYTES = 10 * 1024 * 1024;
  const RAG_CLASS = { Red: "red", Amber: "amber", Green: "green", Removed: "met" };
  const VIEW_TITLES = {
    dashboard: "Software Register", list: "Software list", edit: "Edit software", quick: "Quick add and CSV import",
    school: "School details", guide: "Field guide and rules", fill: "Fill in key details"
  };
  // Dashboard "needs attention" lists: [title, reason codes]
  const ATTENTION = [
    ["Unsupported or past the support end date", ["unsupported"]],
    ["No support end date recorded", ["no-support-date"]],
    ["Cloud services without MFA", ["cloud-no-mfa"]],
    ["Personal data without a DPIA or data processing agreement", ["no-dpia", "no-dpa"]],
    ["Unlicensed, or no update arrangements", ["unlicensed", "no-updates"]],
    ["Licence renewals due", ["renewal-due", "renewal-passed"]],
    ["Support ending soon", ["support-ending"]],
    ["Reviews overdue", ["review-overdue"]]
  ];

  let reg = RM.emptyState();
  let view = "dashboard";
  let editId = null;
  const BLANK_FILTERS = Object.freeze({ q: "", category: "", type: "", status: "", rag: "", support: "", incomplete: false, duplicates: false });
  let filters = Object.assign({}, BLANK_FILTERS);
  let selected = new Set();           // item ids ticked in the list
  let navOrder = [];                  // ids the edit page's Previous / Next walk through
  let showWhy = false;                // show the "Why" source links under each question
  let fillMissingOnly = true;
  const MAX_FILL_ROWS = 200;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + "s")}`;
  // Reasons that mean "a detail still needs filling in" (used by the filter and Next incomplete)
  const INCOMPLETE_CODES = ["no-type", "no-support-date", "no-owner", "licence-unknown", "backup-unknown", "location-unknown"];
  // Published support dates (os-lifecycle.js, from endoflife.date); null-safe if that file did not load
  const SUPPORT_FILTERS = [
    ["lcany", "Published date to fill in or check"],
    ["lcfill", "Blank, but a published date is available"],
    ["lcdiff", "Recorded date differs from the published one"]
  ];
  const lcOf = e => RM.lifecycleFor(e, window.OsLifecycle, today());
  const lcStateOf = e => RM.lifecycleCheck(e, lcOf(e));
  const lcLive = e => e.status !== "Removed";
  const lcMatch = (e, key) => {
    const st = lcStateOf(e);
    return key === "lcfill" ? st === "fill" : key === "lcdiff" ? st === "later" || st === "earlier" : ["fill", "later", "earlier", "ended"].includes(st);
  };
  const isIncomplete = r => r.reasons.some(x => INCOMPLETE_CODES.includes(x.code));
  let sort = { key: "name", dir: 1 };
  let saveTimer = null;
  let profileConflict = null;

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
  const today = () => RM.isoToday();
  const fmt = iso => RM.formatDate(iso) || "";
  const findItem = id => reg.items.find(e => e.id === id);
  const displayName = e => (e.name || "").trim() || "Untitled software";
  const ragPill = r => `<span class="rag-pill ${RAG_CLASS[r] || "not-set"}">${esc(r)}</span>`;

  // ── Saving ─────────────────────────────────────────────────────────────────
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      localStorage.setItem(RM.STATE_KEY, JSON.stringify(reg));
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
    if (!s.name && profile.name) { s.name = String(profile.name); changed = true; }
    if (!s.urn && profile.urn) { s.urn = String(profile.urn); changed = true; }
    if (changed) saveNow();
  }
  function profileNotice() {
    if (!profileConflict) return "";
    const p = profileConflict, s = reg.school;
    return `<div class="profile-notice" role="status">
      The school chosen on the home page is <strong>${esc(p.name)}</strong> (URN ${esc(p.urn)}), but this register holds
      <strong>${esc(s.name || "another school")}</strong>${s.urn ? ` (URN ${esc(s.urn)})` : ""}.
      Switching changes the school details only. Your software list stays as it is.
      <div class="reg-actions">
        <button type="button" class="btn btn-primary btn-sm" id="btn-profile-switch">Switch to ${esc(p.name)}</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-profile-keep">Keep ${esc(s.name || "current details")}</button>
      </div>
    </div>`;
  }

  // ── Dialog (confirmations and import choice) ──────────────────────────────
  // Resolves with the value of the button chosen, or "cancel".
  function ask(title, body, buttons) {
    return new Promise(resolve => {
      const d = $("reg-dialog");
      $("reg-dialog-title").textContent = title;
      const b = $("reg-dialog-body");
      b.textContent = "";
      (Array.isArray(body) ? body : [body]).forEach(text => {
        const p = document.createElement("p");
        p.textContent = text;
        b.appendChild(p);
      });
      const wrap = $("reg-dialog-buttons");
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
  // Every page has its own address (Softwareregister.html#/list, #/edit/<id>, ...), so the
  // browser's Back and Forward buttons move between the register's pages.
  //   opts.pop     - following Back or Forward (or the opening address): don't add history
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
    selected.clear();             // a selection never carries over to another page
    if (v === "add") {
      if (reg.items.length >= RM.MAX_ITEMS) { toast(`The register holds up to ${RM.MAX_ITEMS} items.`); v = "list"; }
      else {
        const e = RM.blankEntry();
        reg.items.push(e);
        v = "edit"; id = e.id;
      }
    }
    if (v === "edit" && (view !== "edit" || !navOrder.includes(id))) {
      // Previous / Next follow the list as it was when this item was opened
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
    const b = RM.blankEntry();
    return RM.FIELDS.every(f => {
      const v = e[f.key], d = b[f.key];
      return Array.isArray(v) ? v.length === 0 : String(v || "") === String(d || "");
    });
  }

  function render() {
    const views = { dashboard: viewDashboard, list: viewList, edit: viewEdit, quick: viewQuick, school: viewSchool, guide: viewGuide, fill: viewFill };
    $("content").innerHTML = (views[view] || viewDashboard)();
    $("topbar-title").textContent = VIEW_TITLES[view] || "Software Register";
    document.title = (VIEW_TITLES[view] && view !== "dashboard" ? VIEW_TITLES[view] + " – " : "") + "Software Register";
    $("sidebar-nav").querySelectorAll("a[data-view]").forEach(a => {
      const on = a.dataset.view === view || ((view === "edit" || view === "fill") && a.dataset.view === "list");
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    bind();
  }

  // ── Dashboard ──────────────────────────────────────────────────────────────
  function viewDashboard() {
    const t = today();
    const evals = reg.items.map(e => ({ e, r: RM.evaluate(e, t) }));
    const counts = { Red: 0, Amber: 0, Green: 0, Removed: 0 };
    evals.forEach(x => counts[x.r.rag]++);
    const s = reg.school;
    const schoolLine = s.name || s.urn
      ? `<p class="reg-school">School: <strong>${esc(s.name)}</strong>${s.urn ? ` &nbsp;|&nbsp; URN: <strong>${esc(s.urn)}</strong>` : ""}</p>`
      : `<p class="reg-school"><a href="#" data-view="school">Add your school's details</a></p>`;

    if (!reg.items.length) {
      return `<div class="reg-page">
        <h2>Software register</h2>
        ${profileNotice()}${schoolLine}
        <div class="card card-body">
          <p style="margin-top:0">Your register is empty. Record every piece of software and cloud service your school uses, so you can show it is licensed, supported, kept up to date and safe for your data.</p>
          <div class="reg-actions">
            <a href="#" class="btn btn-primary" data-view="quick">Quick add common school software</a>
            <a href="#" class="btn btn-secondary" data-view="add">Add software by hand</a>
            <button type="button" class="btn btn-secondary" data-action="import">Import an Excel register</button>
          </div>
        </div>
        ${evidenceBlock()}
      </div>`;
    }

    const cards = ["Red", "Amber", "Green", "Removed"].map(k => `
      <a class="dash-card reg-count" href="#" data-filter-rag="${k}">
        <div class="dash-card-title"><span class="rag-dot ${RAG_CLASS[k]}"></span>${k === "Removed" ? "Removed" : esc(k)}</div>
        <div class="reg-count-num">${counts[k]}</div>
        <div class="reg-count-sub">${{ Red: "need action now", Amber: "need attention soon", Green: "no issues found", Removed: "kept for the record" }[k]}</div>
      </a>`).join("");

    const lists = ATTENTION.map(([title, codes]) => {
      const rows = [];
      evals.forEach(({ e, r }) => r.reasons.filter(x => codes.includes(x.code)).forEach(x =>
        rows.push(`<li><a href="#" data-edit="${esc(e.id)}">${esc(displayName(e))}</a> ${ragPill(x.level)} <span>${esc(x.text)}</span></li>`)));
      if (!rows.length) return "";
      return `<details class="reg-attention" ${rows.length <= 8 ? "open" : ""}>
        <summary>${esc(title)} <span class="reg-badge">${rows.length}</span></summary>
        <ul>${rows.join("")}</ul></details>`;
    }).join("");

    const active = reg.items.filter(e => e.status !== "Removed");
    const tally = (key, opts) => {
      const c = {};
      active.forEach(e => { const k = e[key] || "Not recorded"; c[k] = (c[k] || 0) + 1; });
      return opts.concat(["Not recorded"]).filter(o => c[o]).map(o =>
        `<tr><td>${esc(o)}</td><td>${c[o]}</td></tr>`).join("") || `<tr><td colspan="2">None</td></tr>`;
    };

    return `<div class="reg-page">
      <h2>Software register</h2>
      ${profileNotice()}${schoolLine}
      <p class="reg-muted">${reg.items.length} item${reg.items.length === 1 ? "" : "s"} recorded, ${active.length} not removed. Checked against today's date, ${esc(fmt(t))}.
        <a href="#" data-view="guide">How the checks work</a></p>
      <div class="dashboard-grid reg-counts">${cards}</div>
      <h3>Needs attention</h3>
      ${lists || `<p class="reg-muted">Nothing needs attention. Keep reviewing the register whenever something changes.</p>`}
      <div class="reg-two-col">
        <div><h3>By category</h3><div class="card reg-table-wrap"><table class="summary-table"><thead><tr><th scope="col">Category</th><th scope="col">Items</th></tr></thead><tbody>${tally("category", RM.CATEGORIES)}</tbody></table></div></div>
        <div><h3>By type</h3><div class="card reg-table-wrap"><table class="summary-table"><thead><tr><th scope="col">Type</th><th scope="col">Items</th></tr></thead><tbody>${tally("type", RM.TYPES)}</tbody></table></div></div>
      </div>
      ${evidenceBlock()}
    </div>`;
  }

  function evidenceBlock() {
    const link = id => { const s = RM.SOURCES[id]; return `<a class="guidance-link" href="${esc(safeHref(s.url))}" target="_blank" rel="noopener">${esc(s.short)}</a>`; };
    return `<div class="card card-body reg-evidence">
      <h3 style="margin-top:0">Using this register as evidence</h3>
      <p>Export the register to Excel and refer to it from your trackers:</p>
      <ul>
        <li><a href="dfe.html">DfE standards tracker</a>: ${link("dfe-licence")}, and ${link("dfe-registers")} (the register covers the software parts of the contracts and information asset registers).</li>
        <li><a href="ce.html">Cyber Essentials tracker</a>: Security update management (sum-1 to sum-4: licensed and supported, unsupported software removed, automatic updates, 14-day fixes), User access control (uac-4: MFA for every cloud service) and Scope (scope-3: every cloud service listed).</li>
      </ul>
    </div>`;
  }

  // ── List ───────────────────────────────────────────────────────────────────
  const LIST_COLS = [
    ["name", "Name"], ["vendor", "Vendor"], ["category", "Category"], ["type", "Type"], ["status", "Status"],
    ["supportEnd", "Support ends"], ["renewalDate", "Renewal"], ["rag", "Check"]
  ];
  const RAG_ORDER = { Red: 0, Amber: 1, Green: 2, Removed: 3 };

  // Items that share a name and vendor with another item (id -> true)
  function dupIds() {
    const by = new Map();
    reg.items.forEach(e => {
      const n = String(e.name || "").trim();
      if (!n) return;
      const k = nameKey(e.name, e.vendor);
      by.set(k, (by.get(k) || []).concat(e.id));
    });
    const out = new Set();
    by.forEach(ids => { if (ids.length > 1) ids.forEach(id => out.add(id)); });
    return out;
  }
  const searchText = e => [e.name, e.vendor, e.category, e.usedWhere, e.businessOwner, e.technicalOwner].join(" ").toLowerCase();

  function filteredRows() {
    const t = today();
    const q = filters.q.trim().toLowerCase();
    const dups = filters.duplicates ? dupIds() : null;
    return reg.items.map(e => ({ e, r: RM.evaluate(e, t) })).filter(({ e, r }) =>
      (!q || searchText(e).includes(q)) &&
      (!filters.category || e.category === filters.category) &&
      (!filters.type || e.type === filters.type) &&
      (!filters.status || e.status === filters.status) &&
      (!filters.rag || r.rag === filters.rag) &&
      (!filters.support || lcMatch(e, filters.support)) &&
      (!dups || dups.has(e.id)) &&
      (!filters.incomplete || isIncomplete(r)));
  }
  // The rows the list shows, in the order it shows them (also used for Previous / Next on the edit page)
  function shownRows() {
    const rows = filteredRows();
    const key = sort.key;
    rows.sort((a, b) => {
      let x, y;
      if (key === "rag") { x = RAG_ORDER[a.r.rag]; y = RAG_ORDER[b.r.rag]; }
      else { x = String(a.e[key] || "").toLowerCase(); y = String(b.e[key] || "").toLowerCase(); }
      // Blanks sort last in both directions
      if (x === "" && y !== "") return 1;
      if (y === "" && x !== "") return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || displayName(a.e).localeCompare(displayName(b.e));
    });
    return rows;
  }

  // Fields that can be set on many items at once: text, date and choice fields (not the name or notes)
  const bulkFields = () => RM.FIELDS.filter(f => (f.type === "text" || f.type === "date" || f.type === "select") && f.key !== "name");
  function bulkFieldOptions() {
    const ok = new Set(bulkFields().map(f => f.key));
    return RM.GROUPS.map(g => {
      const list = g.fields.filter(f => ok.has(f.key));
      return list.length ? `<optgroup label="${esc(g.title)}">${list.map(f => `<option value="${esc(f.key)}">${esc(f.label)}</option>`).join("")}</optgroup>` : "";
    }).join("");
  }
  function bulkValueInput(key) {
    const f = RM.FIELD_BY_KEY[key];
    if (!f) return "";
    const label = `<label for="bulk-value">${esc(f.label)}</label>`;
    if (f.type === "select") return `${label}<select id="bulk-value">${f.options.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>`;
    return `${label}<input id="bulk-value" type="${f.type === "date" ? "date" : "text"}" autocomplete="off" />`;
  }

  function viewList() {
    const opt = (list, cur, all) => `<option value="">${esc(all)}</option>` +
      list.map(o => `<option value="${esc(o)}" ${o === cur ? "selected" : ""}>${esc(o)}</option>`).join("");
    return `<div class="reg-page reg-wide">
      <h2>Software list</h2>
      <div class="reg-actions">
        <a href="#" class="btn btn-primary btn-sm" data-view="add">&#43; Add software</a>
        <a href="#" class="btn btn-secondary btn-sm" data-view="quick">Quick add</a>
        <a href="#" class="btn btn-secondary btn-sm" data-view="fill">Fill in key details</a>
        <button type="button" class="btn btn-success btn-sm" id="btn-export-shown">&#8595; Export the software shown to Excel</button>
      </div>
      <div class="reg-filters" role="search">
        <div class="form-field"><label for="f-q">Search</label>
          <input type="search" id="f-q" value="${esc(filters.q)}" autocomplete="off" aria-describedby="f-q-help" />
          <span class="reg-sub" id="f-q-help">Name, vendor, category, where used or owner</span></div>
        <div class="form-field"><label for="f-category">Category</label>
          <select id="f-category" data-filter="category">${opt(RM.CATEGORIES, filters.category, "All categories")}</select></div>
        <div class="form-field"><label for="f-type">Type</label>
          <select id="f-type" data-filter="type">${opt(RM.TYPES, filters.type, "All types")}</select></div>
        <div class="form-field"><label for="f-status">Status</label>
          <select id="f-status" data-filter="status">${opt(RM.STATUSES, filters.status, "All statuses")}</select></div>
        <div class="form-field"><label for="f-rag">Check</label>
          <select id="f-rag" data-filter="rag">${opt(["Red", "Amber", "Green", "Removed"], filters.rag, "All results")}</select></div>
        <div class="form-field"><label for="f-support">Support date</label>
          <select id="f-support" data-filter="support"><option value="">Any</option>${SUPPORT_FILTERS.map(([k, l]) => `<option value="${k}" ${filters.support === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>
      </div>
      <div class="card card-body reg-banner" id="lc-banner" role="status" hidden>
        <strong id="lc-banner-text"></strong>
        <span class="reg-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-lc-show">Show them</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-lc-fill" hidden></button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-lc-all" hidden></button>
        </span>
        <span class="reg-muted" id="lc-banner-src"></span>
      </div>
      <div class="card card-body reg-banner" id="dup-banner" role="status" hidden>
        <strong id="dup-banner-text"></strong>
        <button type="button" class="btn btn-secondary btn-sm" data-show-dups>Show them</button>
      </div>
      <label class="reg-check reg-incomplete"><input type="checkbox" id="f-duplicates" ${filters.duplicates ? "checked" : ""} /> Only software with the same name and vendor as another</label>
      <label class="reg-check reg-incomplete"><input type="checkbox" id="f-incomplete" ${filters.incomplete ? "checked" : ""} /> Only software with details still to fill in <span class="reg-muted">(no type, owner, support date or confirmed licence, or backup or data location unknown)</span></label>
      <p class="reg-muted" id="list-count" role="status" aria-live="polite"></p>
      <div class="card card-body reg-bulk" id="bulk-bar" hidden>
        <p class="reg-bulk-count" id="bulk-count" role="status" aria-live="polite"></p>
        <div class="reg-bulk-row">
          <div class="form-field"><label for="bulk-field">Set this for them all</label>
            <select id="bulk-field">${bulkFieldOptions()}</select></div>
          <div class="form-field" id="bulk-value-wrap"></div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-bulk-apply">Apply to selected</button>
          <button type="button" class="btn btn-danger btn-sm" id="btn-bulk-delete">Delete selected</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-bulk-clear">Clear selection</button>
        </div>
      </div>
      <div class="card reg-table-wrap" id="list-table"></div>
    </div>`;
  }

  function renderListTable() {
    const rows = shownRows();
    const dups = dupIds();
    $("list-count").textContent = `Showing ${rows.length} of ${plural(reg.items.length, "item")}.`;
    updateLcBanner();
    $("dup-banner").hidden = !dups.size || filters.duplicates;
    $("dup-banner-text").textContent = dups.size ? `${plural(dups.size, "item")} share a name and vendor with another item.` : "";
    const head = `<th scope="col" class="reg-selcol"><input type="checkbox" id="sel-all" aria-label="Select all ${rows.length} items shown" /></th>` +
      LIST_COLS.map(([k, label]) => {
      const s = sort.key === k ? (sort.dir > 0 ? "ascending" : "descending") : "none";
      const arrow = s === "ascending" ? "&#9650;" : s === "descending" ? "&#9660;" : "";
      return `<th scope="col" aria-sort="${s}"><button type="button" class="reg-sort" data-sort="${k}">${esc(label)} <span aria-hidden="true">${arrow}</span></button></th>`;
    }).join("") + `<th scope="col"><span class="visually-hidden">Edit</span></th>`;
    const body = rows.map(({ e, r }) => `<tr>
      <td class="reg-selcol"><input type="checkbox" data-select="${esc(e.id)}" ${selected.has(e.id) ? "checked" : ""} aria-label="Select ${esc(displayName(e))}" /></td>
      <td><a href="#" data-edit="${esc(e.id)}">${esc(displayName(e))}</a>${dups.has(e.id) ? '<span class="reg-dupflag">Same name and vendor as another</span>' : ""}</td>
      <td>${esc(e.vendor)}</td><td>${esc(e.category)}</td><td class="reg-type">${esc(e.type) || '<span class="reg-none">Not set</span>'}</td><td class="reg-nowrap">${esc(e.status)}</td>
      <td class="reg-nowrap">${esc(fmt(e.supportEnd))}${lcStateOf(e) === "later" || lcStateOf(e) === "earlier" ? `<span class="reg-dupflag" title="The published date is ${esc(fmt(lcOf(e).date))}">Differs from published</span>` : ""}</td><td class="reg-nowrap">${esc(fmt(e.renewalDate))}</td>
      <td>${ragPill(r.rag)}${r.reasons.length ? `<span class="reg-reason-count">${plural(r.reasons.length, "issue")}</span>` : ""}</td>
      <td class="reg-row-actions"><button type="button" class="btn btn-secondary btn-sm" data-edit="${esc(e.id)}" aria-label="Edit ${esc(displayName(e))}">Edit</button></td></tr>`).join("");
    $("list-table").innerHTML = `<table class="summary-table reg-table"><thead><tr>${head}</tr></thead>
      <tbody>${body || `<tr><td colspan="${LIST_COLS.length + 2}">${reg.items.length ? "No software matches these filters." : "No software recorded yet."}</td></tr>`}</tbody></table>`;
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

  // Only the selected items that are shown count, so a filter can never
  // make a bulk change reach items the person can't see
  const selectedShown = () => shownRows().map(x => x.e).filter(e => selected.has(e.id));
  function updateBulkBar(shownIds) {
    const bar = $("bulk-bar");
    if (!bar) return;
    const n = (shownIds || shownRows().map(x => x.e.id)).filter(id => selected.has(id)).length;
    bar.hidden = !n;
    $("bulk-count").textContent = n ? `${plural(n, "item")} selected.` : "";
  }

  async function bulkApply() {
    const targets = selectedShown();
    const key = $("bulk-field").value;
    const f = RM.FIELD_BY_KEY[key];
    const input = $("bulk-value");
    if (!f || !input || !targets.length) return;
    const raw = String(input.value || "").trim();
    if (!raw) { toast(`Enter a value for "${f.label}" first.`); input.focus(); return; }
    const probe = RM.sanitiseEntry({ [key]: raw })[key];
    if (!probe) { toast(f.type === "date" ? "Enter a valid date." : "That value is not one of the choices."); return; }
    // Questions that don't apply to an item (for example MFA on installed software) are skipped
    const applies = targets.filter(e => !f.showIf || f.showIf(e));
    const skipped = targets.length - applies.length;
    if (!applies.length) { toast(`"${f.label}" doesn't apply to any of the ${plural(targets.length, "item")} selected.`); return; }
    const shownValue = f.type === "date" ? fmt(probe) : probe;
    const choice = await ask(`Set "${f.label}" for ${plural(applies.length, "item")}?`, [
      `"${f.label}" will be set to "${shownValue}" on ${plural(applies.length, "item")}, replacing any answer already there.`,
      skipped ? `${plural(skipped, "selected item")} will be left alone because the question doesn't apply to them.` : "Only do this if it is true for every one of them.",
      f.basis === "required" && f.type === "select" ? "This is an answer the register checks. Only choose it if you know it is right for each one." : ""
    ].filter(Boolean), [["Apply", "ok", "btn-primary"], ["Cancel", "cancel"]]);
    if (choice !== "ok") return;
    applies.forEach(e => setField(e, key, raw));
    saveNow();
    renderListTable();
    toast(`Updated ${plural(applies.length, "item")}.${skipped ? ` ${skipped} skipped.` : ""}`);
  }

  async function bulkDelete() {
    const targets = selectedShown();
    if (!targets.length) return;
    const choice = await ask(`Delete ${plural(targets.length, "item")}?`, [
      `${plural(targets.length, "selected item")} will be removed from the register. This cannot be undone.`,
      "If the software has just stopped being used, set its status to Removed instead, to keep the record."
    ], [["Delete", "delete", "btn-danger"], ["Cancel", "cancel"]]);
    if (choice !== "delete") return;
    const ids = new Set(targets.map(e => e.id));
    reg.items = reg.items.filter(e => !ids.has(e.id));
    ids.forEach(id => selected.delete(id));
    saveNow();
    renderListTable();
    toast(`Deleted ${plural(ids.size, "item")}.`);
  }

  // ── Published support dates ────────────────────────────────────────────────
  function lcCounts() {
    const c = { fill: 0, later: 0, earlier: 0, ended: 0 };
    reg.items.forEach(e => { if (lcLive(e)) { const st = lcStateOf(e); if (st in c) c[st]++; } });
    return c;
  }
  function updateLcBanner() {
    const b = $("lc-banner");
    if (!b) return;
    const d = window.OsLifecycle;
    const { fill, later, earlier, ended } = lcCounts();
    const diff = later + earlier, n = fill + diff + ended;
    b.hidden = !d || !n || !!filters.support;
    const bits = [];
    if (fill) bits.push(`${plural(fill, "item")} with no vendor support end date ${fill === 1 ? "has" : "have"} one published`);
    if (diff) bits.push(`${plural(diff, "item")} ${diff === 1 ? "has" : "have"} a support end date that differs from the published one`);
    if (ended) bits.push(`${plural(ended, "item")} ${ended === 1 ? "is" : "are"} published as no longer supported`);
    $("lc-banner-text").textContent = bits.join("; ") + (n ? "." : "");
    $("lc-banner-src").textContent = d ? `Published dates from ${d.source}, checked weekly (data of ${fmt(d.generated)}), for Windows, Windows Server, macOS, Ubuntu, Debian, Microsoft Office and Veeam. A date earlier than the published one can be right if the product is supported for less time than that. Always confirm against the vendor.` : "";
    const f = $("btn-lc-fill"), a = $("btn-lc-all");
    f.hidden = !fill || !diff;
    f.textContent = `Fill in only the ${fill} blank date${fill === 1 ? "" : "s"}`;
    a.hidden = !fill && !diff;
    a.textContent = `Use the published dates for all ${fill + diff} item${fill + diff === 1 ? "" : "s"}`;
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
      lines.push(`${plural(changes.length, "date")} already entered will be replaced with the published date:`);
      changes.slice(0, 8).forEach(e => lines.push(`${displayName(e)}: ${fmt(e.supportEnd)} \u2192 ${fmt(lcOf(e).date)}`));
      if (changes.length > 8) lines.push(`...and ${changes.length - 8} more.`);
      lines.push("An earlier date may have been right if the product is supported for less time than that. This cannot be undone here: Export Excel first if you want a copy.");
    } else {
      lines.push("Dates already entered are never changed by this option.");
    }
    lines.push("Published dates come from endoflife.date. Confirm against the vendor where it matters.");
    const choice = await ask(`Use published support dates for ${plural(targets.length, "item")}?`, lines,
      [[changes.length ? "Replace and fill in" : "Fill them in", "ok", "btn-primary"], ["Cancel", "cancel"]]);
    if (choice !== "ok") return;
    targets.forEach(e => { setField(e, "supportEnd", lcOf(e).date); });
    saveNow();
    renderListTable();
    toast(`Support end date set for ${plural(targets.length, "item")}.`);
  }
  function updateLcPanel(e) {
    const p = $("lc-panel");
    if (!p) return;
    const lc = lcOf(e);
    const st = RM.lifecycleCheck(e, lc);
    if (!lc || st === "none" || st === "ok") {
      p.hidden = !(lc && st === "ok");
      p.className = "card card-body reg-info-panel";
      p.innerHTML = lc && st === "ok" ? `<p style="margin:0" class="reg-muted">Published support end date for ${esc(lc.productLabel)} ${esc(lc.release)}: <strong>${esc(fmt(lc.date))}</strong>. It matches the date recorded.</p>` : "";
      return;
    }
    const what = `${esc(lc.productLabel)} ${esc(lc.release)}`;
    const src = `<span class="reg-muted">Source: <a href="${esc(lc.url)}" target="_blank" rel="noopener noreferrer">${esc(lc.source)}</a>, data of ${esc(fmt(lc.generated))}. Confirm against the vendor.</span>`;
    p.className = "card card-body reg-banner";
    p.hidden = false;
    if (st === "fill") {
      p.innerHTML = `<p style="margin:0 0 6px"><strong>Published support end date for ${what}: ${esc(fmt(lc.date))}.</strong> No date is recorded for this item.</p>
        <button type="button" class="btn btn-primary btn-sm" id="btn-lc-use">Use ${esc(fmt(lc.date))}</button> ${src}`;
    } else if (st === "later" || st === "earlier") {
      p.innerHTML = `<p style="margin:0 0 6px"><strong>The support end date recorded does not match the published one.</strong> It is ${esc(fmt(e.supportEnd))}, but ${what} is published as supported until ${esc(fmt(lc.date))}. ${st === "later" ? "Check the recorded date: the product is not supported for longer than the published date." : "That can be right if this product is supported for less time than that."}</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-lc-use">Change it to ${esc(fmt(lc.date))}</button> ${src}`;
    } else {
      p.innerHTML = `<p style="margin:0 0 6px"><strong>${what} is published as no longer supported</strong>, with no end date given.</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-lc-no">Mark as not supported</button> ${src}`;
    }
    const use = $("btn-lc-use"), no = $("btn-lc-no");
    if (use) use.addEventListener("click", () => { setField(e, "supportEnd", lc.date); saveNow(); render(); toast("Support end date updated. Check it against the product."); });
    if (no) no.addEventListener("click", () => { setField(e, "supported", "No"); saveNow(); render(); toast('Marked as "not supported".'); });
  }

  // ── Fill in key details ────────────────────────────────────────────────────
  // One compact table for the details that differ for every item and that
  // the checks ask about, working through the items shown in the list.
  const FILL_COLS = [
    ["vendor", "Vendor", "text"], ["businessOwner", "Business owner", "text"], ["technicalOwner", "Technical owner", "text"],
    ["licenceStatus", "Licence status", "select"], ["renewalDate", "Renewal or expiry date", "date"], ["supportEnd", "Vendor support end date", "date"]
  ];
  const fillEmpty = e => FILL_COLS.some(([k]) => !String(e[k] || "").trim());
  function fillRows() {
    let rows = shownRows().filter(({ e }) => e.status !== "Removed");
    if (fillMissingOnly) rows = rows.filter(({ e }) => fillEmpty(e));
    return rows;
  }
  function fillInput(e, [k, label, type]) {
    const f = RM.FIELD_BY_KEY[k];
    const aria = `aria-label="${esc(label)}: ${esc(displayName(e))}"`;
    if (type === "select") return `<select data-fill="${k}" data-id="${esc(e.id)}" ${aria}><option value="">Not recorded</option>${f.options.map(o => `<option value="${esc(o)}" ${o === e[k] ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    return `<input type="${type === "date" ? "date" : "text"}" data-fill="${k}" data-id="${esc(e.id)}" value="${esc(e[k])}" ${aria} autocomplete="off" />`;
  }
  function viewFill() {
    const all = fillRows();
    const rows = all.slice(0, MAX_FILL_ROWS);
    const body = rows.map(({ e }) => `<tr>
      <th scope="row" class="reg-fill-what">${esc(displayName(e))}<span class="reg-sub">${esc(e.type) || "Type not set"}</span></th>
      ${FILL_COLS.map(c => `<td>${fillInput(e, c)}</td>`).join("")}
      <td class="reg-row-actions"><a href="#" class="btn btn-secondary btn-sm" data-edit="${esc(e.id)}" aria-label="Open ${esc(displayName(e))}">Open</a></td>
    </tr>`).join("");
    return `<div class="reg-page reg-wide">
      <p><a href="#" data-view="list">&#8592; Back to the software list</a></p>
      <h2>Fill in key details</h2>
      <p class="reg-muted">Type the vendor, owners, licence status and dates for each item. Changes save as you type. The items shown follow the filters on the software list. Removed software is left out.</p>
      <label class="reg-check"><input type="checkbox" id="fill-missing" ${fillMissingOnly ? "checked" : ""} /> Only items with a gap in these columns</label>
      <p class="reg-muted" role="status" aria-live="polite">${all.length ? `${plural(all.length, "item")}${all.length > rows.length ? `, showing the first ${rows.length}. Use the filters on the software list to narrow it down` : ""}.` : ""}</p>
      ${rows.length ? `<div class="card reg-table-wrap"><table class="summary-table reg-fill-table"><thead><tr><th scope="col">Software</th>${FILL_COLS.map(([, l]) => `<th scope="col">${esc(l)}</th>`).join("")}<th scope="col"><span class="visually-hidden">Open</span></th></tr></thead><tbody>${body}</tbody></table></div>`
        : `<div class="card card-body"><p style="margin:0">${reg.items.length ? "Nothing to fill in here: every item shown has these details." : "No software yet."} <a href="#" data-view="list">Back to the software list</a></p></div>`}
    </div>`;
  }

  // ── Edit form ──────────────────────────────────────────────────────────────
  function fieldInput(f, e) {
    const id = "fld-" + f.key;
    const describedBy = `help-${f.key} why-${f.key}`;
    const v = e[f.key];
    if (f.type === "checks") {
      return f.options.map((o, i) => `<label class="reg-check"><input type="checkbox" data-key="${f.key}" value="${esc(o)}" ${v.includes(o) ? "checked" : ""} id="${id}-${i}" /> ${esc(o)}</label>`).join("");
    }
    if (f.type === "select") {
      return `<select id="${id}" data-key="${f.key}" aria-describedby="${describedBy}"><option value="">Not recorded</option>${f.options.map(o => `<option value="${esc(o)}" ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    }
    if (f.type === "textarea") {
      return `<textarea id="${id}" data-key="${f.key}" rows="4" aria-describedby="${describedBy}">${esc(v)}</textarea>`;
    }
    const type = f.type === "date" ? "date" : f.type === "url" ? "url" : "text";
    return `<input type="${type}" id="${id}" data-key="${f.key}" value="${esc(v)}" ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ""} aria-describedby="${describedBy}" ${f.key === "name" ? "required" : ""} />`;
  }

  function whyLine(f) {
    if (!f.refs.length) return "";
    return "Why: " + f.refs.map(id => {
      const s = RM.SOURCES[id];
      return `<a href="${esc(safeHref(s.url))}" target="_blank" rel="noopener">${esc(s.short)}</a>`;
    }).join(" · ");
  }

  function viewEdit() {
    const e = findItem(editId);
    if (!e) return "<p>Not found.</p>";
    const groups = RM.GROUPS.map(g => {
      const fields = g.fields.map(f => {
        const wide = f.type === "textarea" || f.type === "checks" || f.key === "name";
        const badge = f.basis === "required"
          ? `<span class="reg-basis req">Required by a standard</span>` : `<span class="reg-basis good">Good practice</span>`;
        const label = f.type === "checks"
          ? `<fieldset class="reg-checks" aria-describedby="help-${f.key} why-${f.key}"><legend>${esc(f.label)} ${badge}</legend>${fieldInput(f, e)}</fieldset>`
          : `<label for="fld-${f.key}">${esc(f.label)} ${badge}</label>${fieldInput(f, e)}`;
        const link = f.type === "url" ? `<div class="reg-link-preview" id="preview-${f.key}">${linkPreview(e[f.key])}</div>` : "";
        return `<div class="form-field reg-field${wide ? " full-width" : ""}" data-wrap="${f.key}">
          ${label}${link}
          <p class="reg-help" id="help-${f.key}">${esc(f.help)}${f.showIfText ? ` <em>(${esc(f.showIfText)})</em>` : ""}</p>
          <p class="reg-why" id="why-${f.key}">${whyLine(f)}</p>
        </div>`;
      }).join("");
      return `<fieldset class="card reg-group" id="group-${g.id}">
        <legend>${esc(g.title)}</legend>
        ${g.intro ? `<p class="reg-muted">${esc(g.intro)}</p>` : ""}
        <div class="form-grid">${fields}</div>
      </fieldset>`;
    }).join("");
    const pos = navOrder.indexOf(e.id);
    const nav = `<button type="button" class="btn btn-secondary btn-sm" data-nav="prev"${pos <= 0 ? " disabled" : ""}>&#8592; Previous</button>
        <button type="button" class="btn btn-secondary btn-sm" data-nav="next"${pos < 0 || pos >= navOrder.length - 1 ? " disabled" : ""}>Next &#8594;</button>
        <button type="button" class="btn btn-secondary btn-sm" data-nav="incomplete">Next with details to fill in &#8594;</button>`;
    return `<div class="reg-page${showWhy ? "" : " reg-hide-why"}" id="edit-page">
      <p class="reg-edit-top"><a href="#" data-view="list">&#8592; Back to the software list</a>
        <span class="reg-pos">${pos >= 0 && navOrder.length > 1 ? `Item ${pos + 1} of ${navOrder.length}` : ""}</span>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-why" aria-pressed="${showWhy}">${showWhy ? "Hide" : "Show"} where each question comes from</button></p>
      <h2 id="edit-title">${esc(displayName(e))}</h2>
      <p class="reg-muted">Changes save automatically. Fields marked <span class="reg-basis req">Required by a standard</span> support a DfE standard, Cyber Essentials or data protection law; the others are good practice. Fields that don't apply are hidden.</p>
      <div class="card card-body reg-prefill" id="prefill-box"${canFillDetails(e) ? "" : " hidden"}>
        <p style="margin:0 0 8px"><strong id="prefill-name">${esc(e.name)}</strong> is in the Quick add list, which has typical details for it: what it's used for, the data it holds, who uses it and the personal data answers.</p>
        <button type="button" class="btn btn-primary btn-sm" id="btn-prefill">Fill in typical details</button>
        <span class="reg-muted" style="margin-left:8px">Only empty fields are filled in. Check them afterwards.</span>
      </div>
      <div id="rag-panel" class="card card-body reg-rag-panel" aria-live="polite"></div>
      <div id="lc-panel" class="card card-body reg-banner" aria-live="polite" hidden></div>
      ${groups}
      <div class="reg-actions reg-sticky-actions" id="edit-actions">
        <a href="#" class="btn btn-primary" data-view="list">Done</a>
        ${nav}
        <button type="button" class="btn btn-secondary" data-duplicate="${esc(e.id)}">Duplicate</button>
        <button type="button" class="btn btn-danger" data-delete="${esc(e.id)}">Delete</button>
      </div>
    </div>`;
  }

  function linkPreview(v) {
    const h = safeHref(v);
    if (h) return `<a href="${esc(h)}" target="_blank" rel="noopener noreferrer">Open link<span class="visually-hidden"> (opens in a new tab)</span></a>`;
    return String(v || "").trim() ? `<span class="reg-warn">Only links starting with https:// or http:// can be opened.</span>` : "";
  }

  function updateRagPanel(e) {
    const p = $("rag-panel");
    if (!p) return;
    const r = RM.evaluate(e, today());
    const items = r.reasons.map(x => `<li>${ragPill(x.level)} ${esc(x.text)}</li>`).join("");
    p.className = "card card-body reg-rag-panel " + (RAG_CLASS[r.rag] || "");
    p.innerHTML = `<div class="reg-rag-head"><strong>Check:</strong> ${ragPill(r.rag)}</div>` +
      (r.rag === "Removed" ? `<p class="reg-muted">Removed software is kept for the record and not checked.</p>`
        : items ? `<ul class="reg-reasons">${items}</ul>` : `<p class="reg-muted">No issues found.</p>`);
  }

  function updateVisibility(e) {
    RM.FIELDS.forEach(f => {
      const w = $("content").querySelector(`[data-wrap="${f.key}"]`);
      if (w) w.hidden = !!(f.showIf && !f.showIf(e));
    });
  }

  // Take a value from a form control and store it, validated for its field type
  function setField(e, key, value) {
    const f = RM.FIELD_BY_KEY[key];
    if (!f) return;
    const clean = RM.sanitiseEntry({ [key]: value });
    e[key] = clean[key];
    if (key === "status" && !value) e.status = "";
  }

  // ── Quick add and CSV ──────────────────────────────────────────────────────
  const nameKey = (name, vendor) => (String(name || "").trim() + "|" + String(vendor || "").trim()).toLowerCase();
  function existingNames() {
    return new Set(reg.items.map(e => String(e.name || "").trim().toLowerCase()));
  }

  function viewQuick() {
    const have = existingNames();
    const item = (s, i) => {
      const exists = have.has(s.name.toLowerCase());
      const search = [s.name, s.vendor, s.group, s.sectionTitle].join(" ").toLowerCase();
      return `<li data-search="${esc(search)}"><label class="reg-check"><input type="checkbox" data-starter="${i}" ${exists ? "disabled" : ""} />
        <span><span class="qa-name">${esc(s.name)}</span>${s.vendor ? ` <span class="reg-muted">${esc(s.vendor)}</span>` : ""}${exists ? ' <span class="qa-have">already added</span>' : ""}</span></label></li>`;
    };
    const sections = RM.STARTER_SECTIONS.map(sec => {
      const idx = RM.STARTERS.map((s, i) => [s, i]).filter(([s]) => s.section === sec.id);
      const added = idx.filter(([s]) => have.has(s.name.toLowerCase())).length;
      const groups = sec.groups.map(g => {
        const list = idx.filter(([s]) => s.group === g.title);
        return `<div class="qa-group">${g.title ? `<h4>${esc(g.title)}</h4>` : ""}<ul class="reg-starters">${list.map(([s, i]) => item(s, i)).join("")}</ul></div>`;
      }).join("");
      return `<details class="qa-section" data-section="${esc(sec.id)}">
        <summary><span class="qa-title">${esc(sec.title)}</span>
          <span class="qa-meta">${idx.length} item${idx.length === 1 ? "" : "s"}${added ? ` · ${added} already added` : ""}</span>
          <span class="qa-picked" data-picked="${esc(sec.id)}"></span></summary>
        <div class="qa-body">
          <p class="qa-tools"><button type="button" class="btn btn-secondary btn-sm" data-select-section="${esc(sec.id)}">Select all in this section</button></p>
          ${groups}
        </div>
      </details>`;
    }).join("");
    return `<div class="reg-page">
      <h2>Quick add</h2>
      <p>Open a heading, tick the software your school uses, then select <strong>Add selected</strong>. Each is added with its name, vendor and category, plus typical details: what it's used for, the data it usually holds, who uses it and the personal data answers. Check those against how your school uses it, then fill in the versions, dates and other details from your own records and suppliers. Listing a product here is not a recommendation.</p>
      <div class="card card-body">
        <div class="qa-search form-field">
          <label for="qa-search">Search the list</label>
          <input type="search" id="qa-search" placeholder="e.g. Senso, filtering, Microsoft" autocomplete="off" />
        </div>
        <p class="qa-none reg-muted" id="qa-none" hidden>Nothing matches. You can <a href="#" data-view="add">add it yourself</a> instead.</p>
        <div class="qa-sections">${sections}</div>
        <div class="qa-bar">
          <button type="button" class="btn btn-primary" id="btn-quick-add">Add selected</button>
          <span class="reg-muted" id="qa-count" role="status" aria-live="polite">Nothing selected yet.</span>
          <span class="qa-own">Can't find it? <a href="#" data-view="add">Add software yourself</a>.</span>
        </div>
      </div>
      <h2>Import a list from CSV</h2>
      <div class="card card-body">
        <p style="margin-top:0">Add a list from a spreadsheet saved as CSV. Download the blank template, fill in one row per piece of software, save it as CSV and choose it here. Only <strong>Name</strong> is needed; the other columns are optional. Software already in the register (same name and vendor) is skipped.</p>
        <p class="reg-actions" style="margin-top:0">
          <button type="button" class="btn btn-secondary" id="btn-csv-template">&#8595; Download a blank CSV template</button>
          <button type="button" class="btn btn-secondary" id="btn-csv">&#8593; Choose a CSV file</button>
        </p>
        <details class="qa-values"><summary>Allowed values for the choice columns</summary>
          <ul class="reg-values">${CSV_CHOICES.map(k => { const f = RM.FIELD_BY_KEY[k]; return `<li><strong>${esc(f.label)}</strong>: ${f.options.map(o => esc(o)).join(" &middot; ")}.</li>`; }).join("")}</ul>
          <p class="reg-muted">Dates can be written 31/12/2027 or 2027-12-31.</p>
        </details>
      </div>
    </div>`;
  }

  // Fill in the typical details for a Quick add product (what it's used for,
  // data it holds, who uses it, personal data answers). Only empty fields are
  // filled, so nothing the school has entered is changed. Returns how many
  // fields were filled.
  function applyDetails(e) {
    const d = RM.starterDetails(e.name);
    if (!d) return 0;
    const clean = RM.sanitiseEntry(d);
    let n = 0;
    Object.keys(d).forEach(k => {
      const empty = Array.isArray(e[k]) ? !e[k].length : !String(e[k] || "").trim();
      const v = clean[k];
      if (empty && (Array.isArray(v) ? v.length : v)) { e[k] = v; n++; }
    });
    if (n && !String(e.notes || "").includes(RM.PREFILL_NOTE)) {
      e.notes = (String(e.notes || "").trim() ? e.notes.trim() + "\n\n" : "") + RM.PREFILL_NOTE;
    }
    return n;
  }

  // Can this entry be filled in from the Quick add list? (some fields empty)
  function canFillDetails(e) {
    const d = RM.starterDetails(e.name);
    if (!d) return false;
    return Object.keys(d).some(k => Array.isArray(e[k]) ? !e[k].length : !String(e[k] || "").trim());
  }

  function addStarters(indexes) {
    const have = existingNames();
    let added = 0;
    indexes.forEach(i => {
      const s = RM.STARTERS[i];
      if (!s || have.has(s.name.toLowerCase()) || reg.items.length >= RM.MAX_ITEMS) return;
      const entry = RM.sanitiseEntry({ name: s.name, vendor: s.vendor, category: s.category, type: s.type, status: "In use" });
      applyDetails(entry);
      reg.items.push(entry);
      have.add(s.name.toLowerCase());
      added++;
    });
    saveNow();
    return added;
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

  // A blank CSV with the template's heading row only, saved as UTF-8 with a byte order mark so Excel reads it correctly
  function downloadCsvTemplate() {
    const head = CSV_COLS.map(k => RM.FIELD_BY_KEY[k].label).join(",") + "\r\n";
    const url = URL.createObjectURL(new Blob(["\ufeff" + head], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "software-register-template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Template downloaded. Add one row per piece of software, save it as CSV, then choose the file here.");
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
        // Columns are found by their heading (the template's headings, or the field names); the first row is a header if it has "name"
        const head = rows[0].map(c => norm(c));
        const hasHeader = head.includes("name") || head.includes("software") || head.includes("software name");
        const colOf = key => {
          const f = RM.FIELD_BY_KEY[key];
          const names = [norm(f.label), norm(key)].concat(key === "vendor" ? ["supplier"] : key === "name" ? ["software", "software name"] : key === "supportEnd" ? ["support end date", "support end"] : key === "renewalDate" ? ["renewal date", "renewal", "expiry date"] : []);
          return head.findIndex(h => names.includes(h));
        };
        const cols = hasHeader ? Object.fromEntries(CSV_COLS.map(k => [k, colOf(k)])) : { name: 0, vendor: 1, category: 2 };
        const start = hasHeader ? 1 : 0;
        const have = new Set(reg.items.map(e => nameKey(e.name, e.vendor)));
        const add = [];
        let skipped = 0;
        rows.slice(start).forEach(r => {
          const cell = k => (cols[k] >= 0 && r[cols[k]] != null ? AM.limitText(r[cols[k]]).trim() : "");
          const name = cell("name").slice(0, 300);
          if (!name) return;
          const vendor = cell("vendor").slice(0, 300);
          const k = nameKey(name, vendor);
          if (have.has(k)) { skipped++; return; }
          have.add(k);
          const catText = cell("category");
          const category = RM.CATEGORIES.find(c => c.toLowerCase() === catText.toLowerCase()) || (catText ? "Other" : "");
          const entry = { name, vendor, category, status: "In use" };
          ["type", "licenceStatus"].forEach(key => {
            const v = cell(key), f = RM.FIELD_BY_KEY[key];
            const m = f.options.find(o => o.toLowerCase() === v.toLowerCase());
            if (m) entry[key] = m;
          });
          ["businessOwner", "technicalOwner"].forEach(key => { entry[key] = cell(key).slice(0, 300); });
          ["renewalDate", "supportEnd"].forEach(key => { const d = cell(key) && importDate(cell(key)); if (d) entry[key] = d; });
          add.push(RM.sanitiseEntry(entry));
        });
        const room = RM.MAX_ITEMS - reg.items.length;
        if (!add.length) { toast(`Nothing to add from ${file.name}${skipped ? `: ${skipped} already in the register` : ""}.`); return; }
        const n = Math.min(add.length, room);
        const choice = await ask("Add software from CSV?", [
          `${n} item${n === 1 ? "" : "s"} will be added to your register from ${file.name}.`,
          skipped ? `${skipped} already in the register will be skipped.` : "",
          add.length > room ? `Only ${room} more can be added: the register holds up to ${RM.MAX_ITEMS} items.` : ""
        ].filter(Boolean), [["Add them", "add", "btn-primary"], ["Cancel", "cancel"]]);
        if (choice !== "add") return;
        reg.items.push(...add.slice(0, room));
        saveNow();
        navigate("list");
        toast(`Added ${n} item${n === 1 ? "" : "s"} from ${file.name}.`);
      } catch (err) { toast("Import failed: " + err.message); }
    };
    reader.readAsText(file);
  }

  // ── School details ─────────────────────────────────────────────────────────
  function viewSchool() {
    return `<div class="reg-page" style="max-width:680px">
      <h2>School details</h2>
      ${profileNotice()}
      <p class="reg-muted">Filled in from the school you choose on the <a href="index.html">home page</a>. Anything you type here is kept. Changes save automatically.</p>
      <div class="form-grid">
        <div class="form-field full-width"><label for="sch-name">School, college or trust name</label>
          <input type="text" id="sch-name" data-school="name" value="${esc(reg.school.name)}" /></div>
        <div class="form-field"><label for="sch-urn">URN</label>
          <input type="text" id="sch-urn" data-school="urn" value="${esc(reg.school.urn)}" inputmode="numeric" /></div>
      </div>
    </div>`;
  }

  // ── Field guide ────────────────────────────────────────────────────────────
  function viewGuide() {
    const th = RM.THRESHOLDS;
    const rules = ["Red", "Amber", "Green", "Removed"].map(k => `<div class="rag-key-row">${ragPill(k)}<ul class="reg-rule-list">${RM.RULES[k].map(r => `<li>${esc(r)}</li>`).join("")}</ul></div>`).join("");
    const rows = RM.GROUPS.map(g => g.fields.map(f => `<tr>
      <td>${esc(g.title)}</td><td>${esc(f.label)}</td>
      <td>${f.basis === "required" ? "Required by a standard" : "Good practice"}</td>
      <td>${esc(f.help)}${f.showIfText ? ` <em>Applies to: ${esc(f.showIfText)}.</em>` : ""}</td>
      <td>${whyLine(f).replace(/^Why: /, "") || "–"}</td></tr>`).join("")).join("");
    return `<div class="reg-page reg-wide">
      <h2>Field guide and rules</h2>
      <h3>How each item is checked</h3>
      <p class="reg-muted">Checks use today's date. Thresholds: support ending within ${th.supportEndWarnMonths} months, renewal within ${th.renewalWarnDays} days, review older than ${th.reviewOverdueMonths} months. Any Red reason makes the item Red; otherwise any Amber reason makes it Amber.</p>
      <div class="rag-key">${rules}</div>
      ${evidenceBlock()}
      <h3>Fields</h3>
      <p class="reg-muted">The full reasoning and source quotes are in <a href="https://github.com/jonesj1994/DFEStandards/blob/main/docs/SOFTWARE-REGISTER.md" target="_blank" rel="noopener">SOFTWARE-REGISTER.md</a>.</p>
      <div class="card reg-table-wrap"><table class="summary-table reg-guide">
        <thead><tr><th scope="col">Area</th><th scope="col">Field</th><th scope="col">Basis</th><th scope="col">What it means</th><th scope="col">Requirement it supports</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
    </div>`;
  }

  // ── Events ─────────────────────────────────────────────────────────────────
  function bindRowActions(root) {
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
    c.querySelectorAll("[data-action=import]").forEach(b => b.addEventListener("click", () => $("file-input").click()));
    if (view === "dashboard") bindRowActions(c);

    const sw = $("btn-profile-switch");
    if (sw) {
      sw.addEventListener("click", () => {
        reg.school.name = String(profileConflict.name || "");
        reg.school.urn = String(profileConflict.urn || "");
        reg.school.keptURN = "";
        profileConflict = null;
        saveNow(); render(); toast("School details updated.");
      });
      $("btn-profile-keep").addEventListener("click", () => {
        reg.school.keptURN = String(profileConflict.urn || "");
        profileConflict = null;
        saveNow(); render();
      });
    }

    if (view === "list") {
      $("f-q").addEventListener("input", ev => { filters.q = ev.target.value; renderListTable(); });
      c.querySelectorAll("[data-filter]").forEach(s => s.addEventListener("change", () => { filters[s.dataset.filter] = s.value; renderListTable(); }));
      $("f-incomplete").addEventListener("change", ev => { filters.incomplete = ev.target.checked; renderListTable(); });
      $("f-duplicates").addEventListener("change", ev => { filters.duplicates = ev.target.checked; renderListTable(); });
      c.querySelectorAll("[data-show-dups]").forEach(b => b.addEventListener("click", () => { filters = Object.assign({}, BLANK_FILTERS, { duplicates: true }); navigate("list"); }));
      $("btn-export-shown").addEventListener("click", () => exportExcel(true));
      $("btn-lc-show").addEventListener("click", () => { filters.support = "lcany"; navigate("list"); });
      $("btn-lc-fill").addEventListener("click", () => lcApply(false));
      $("btn-lc-all").addEventListener("click", () => lcApply(true));
      const bf = $("bulk-field");
      const setBulkValue = () => { $("bulk-value-wrap").innerHTML = bulkValueInput(bf.value); };
      bf.addEventListener("change", setBulkValue);
      setBulkValue();
      $("btn-bulk-apply").addEventListener("click", bulkApply);
      $("btn-bulk-delete").addEventListener("click", bulkDelete);
      $("btn-bulk-clear").addEventListener("click", () => { selected.clear(); renderListTable(); });
      renderListTable();
    }

    if (view === "edit") {
      const e = findItem(editId);
      // Typical details from the Quick add list (shown when the name matches)
      const prefillBox = $("prefill-box");
      const updatePrefill = () => {
        prefillBox.hidden = !canFillDetails(e);
        $("prefill-name").textContent = e.name;
      };
      $("btn-prefill").addEventListener("click", () => {
        const n = applyDetails(e);
        saveNow();
        render();
        toast(n ? `Filled in ${n} field${n === 1 ? "" : "s"}. Check them against how your school uses ${e.name}.` : "Nothing to fill in: those fields already have answers.");
      });
      bindRowActions($("edit-actions"));
      const go = id => { if (id) navigate("edit", id, { replace: true }); };
      const pos = () => navOrder.indexOf(e.id);
      c.querySelectorAll("[data-nav]").forEach(b => b.addEventListener("click", () => {
        const kind = b.dataset.nav;
        if (kind === "prev") go(navOrder[pos() - 1]);
        else if (kind === "next") go(navOrder[pos() + 1]);
        else {
          const t = today();
          const rest = navOrder.slice(pos() + 1).filter(id => { const x = findItem(id); return x && isIncomplete(RM.evaluate(x, t)); });
          if (rest.length) go(rest[0]); else toast("No more items after this one have details still to fill in.");
        }
      }));
      $("btn-why").addEventListener("click", () => {
        showWhy = !showWhy;
        $("edit-page").classList.toggle("reg-hide-why", !showWhy);
        $("btn-why").setAttribute("aria-pressed", String(showWhy));
        $("btn-why").textContent = (showWhy ? "Hide" : "Show") + " where each question comes from";
      });
      c.querySelectorAll("[data-key]").forEach(el => {
        const handler = () => {
          const key = el.dataset.key;
          if (el.type === "checkbox") {
            setField(e, key, Array.from(c.querySelectorAll(`input[type=checkbox][data-key="${key}"]:checked`)).map(x => x.value));
          } else {
            setField(e, key, el.value);
          }
          if (key === "name") $("edit-title").textContent = displayName(e);
          if (RM.FIELD_BY_KEY[key].type === "url") $("preview-" + key).innerHTML = linkPreview(e[key]);
          updateVisibility(e);
          updateRagPanel(e);
          updateLcPanel(e);
          updatePrefill();
          save();
        };
        el.addEventListener(el.tagName === "SELECT" || el.type === "checkbox" || el.type === "date" ? "change" : "input", handler);
      });
      updateVisibility(e);
      updateRagPanel(e);
      updateLcPanel(e);
    }

    if (view === "fill") {
      $("fill-missing").addEventListener("change", ev => { fillMissingOnly = ev.target.checked; render(); });
      c.querySelectorAll("[data-fill]").forEach(inp => {
        const handler = () => { const e = findItem(inp.dataset.id); if (!e) return; setField(e, inp.dataset.fill, inp.value); save(); };
        inp.addEventListener(inp.tagName === "SELECT" || inp.type === "date" ? "change" : "input", handler);
        // Enter moves down the column
        inp.addEventListener("keydown", ev => {
          if (ev.key !== "Enter" || inp.tagName === "SELECT") return;
          ev.preventDefault();
          const col = Array.from(c.querySelectorAll(`[data-fill="${inp.dataset.fill}"]`));
          const next = col[col.indexOf(inp) + 1];
          if (next) next.focus();
        });
      });
    }

    if (view === "quick") {
      const boxes = () => Array.from(c.querySelectorAll("[data-starter]:not(:disabled)"));
      // Live counts: per section heading and overall
      const updateCounts = () => {
        let total = 0;
        c.querySelectorAll(".qa-section").forEach(sec => {
          const n = sec.querySelectorAll("[data-starter]:checked:not(:disabled)").length;
          total += n;
          const tag = sec.querySelector(".qa-picked");
          tag.textContent = n ? `${n} selected` : "";
        });
        $("qa-count").textContent = total ? `${total} selected` : "Nothing selected yet.";
      };
      c.querySelectorAll("[data-starter]").forEach(x => x.addEventListener("change", updateCounts));
      c.querySelectorAll("[data-select-section]").forEach(b => b.addEventListener("click", () => {
        const sec = b.closest(".qa-section");
        const list = Array.from(sec.querySelectorAll("li:not([hidden]) [data-starter]:not(:disabled)"));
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

      $("btn-quick-add").addEventListener("click", () => {
        const picked = boxes().filter(x => x.checked).map(x => Number(x.dataset.starter));
        if (!picked.length) { toast("Tick the software you want to add first."); return; }
        const n = addStarters(picked);
        navigate("list");
        toast(`Added ${n} item${n === 1 ? "" : "s"}. Open each one to fill in its details.`);
      });
      $("btn-csv").addEventListener("click", () => $("csv-input").click());
      $("btn-csv-template").addEventListener("click", downloadCsvTemplate);
    }

    if (view === "school") {
      c.querySelectorAll("[data-school]").forEach(el => el.addEventListener("input", () => {
        reg.school[el.dataset.school] = AM.limitText(el.value).slice(0, 300);
        save();
      }));
    }
  }

  function duplicate(id) {
    const e = findItem(id);
    if (!e || reg.items.length >= RM.MAX_ITEMS) return;
    leaveEdit();
    const copy = RM.sanitiseEntry(JSON.parse(JSON.stringify(e)));
    copy.id = RM.newId();
    copy.name = (e.name || "Untitled software") + " (copy)";
    reg.items.splice(reg.items.indexOf(e) + 1, 0, copy);
    saveNow();
    view = "list";               // so navigate's leaveEdit does nothing
    navigate("edit", copy.id);
    toast("Copy made. Change the details that differ.");
  }

  async function remove(id) {
    const e = findItem(id);
    if (!e) return;
    const choice = await ask("Delete this software?", [
      `"${displayName(e)}" will be removed from the register. This cannot be undone.`,
      "If the software has just stopped being used, you could set its status to Removed instead, to keep the record."
    ], [["Delete", "delete", "btn-danger"], ["Cancel", "cancel"]]);
    if (choice !== "delete") return;
    reg.items = reg.items.filter(x => x.id !== id);
    saveNow();
    if (view === "edit") { view = "list"; editId = null; }
    navigate(view, null, { replace: true });
    toast(`Deleted "${displayName(e)}".`);
  }

  // ── Excel export ───────────────────────────────────────────────────────────
  const cellValue = (f, v) => (Array.isArray(v) ? v.join(", ") : v == null ? "" : v);

  function filterSummary() {
    const bits = [];
    if (filters.q.trim()) bits.push(`Search: "${filters.q.trim()}"`);
    [["category", "Category"], ["type", "Type"], ["status", "Status"], ["rag", "Check"]].forEach(([k, l]) => { if (filters[k]) bits.push(`${l}: ${filters[k]}`); });
    if (filters.support) bits.push("Support date: " + SUPPORT_FILTERS.find(x => x[0] === filters.support)[1]);
    if (filters.duplicates) bits.push("Only software with the same name and vendor as another");
    if (filters.incomplete) bits.push("Only software with details still to fill in");
    return bits.length ? bits.join("; ") : "None (every item)";
  }

  // shownOnly: just the items the list is showing now, as a report (not a backup)
  function exportExcel(shownOnly) {
    shownOnly = shownOnly === true;
    leaveEdit();
    const t = today();
    const wb = XLSX.utils.book_new();
    const items = shownOnly ? shownRows().map(x => x.e) : reg.items;
    const sum = RM.summarise(Object.assign({}, reg, { items }), t);

    const info = [
      ["Software Register"],
      ["School", reg.school.name],
      ["URN", reg.school.urn],
      ["Exported on", t],
      ...(shownOnly ? [["Report type", "Only the items shown in the software list when this was exported"], ["Filters applied", filterSummary()], ["Items in this report", items.length], ["Items in the register", reg.items.length]] : [["Items", reg.items.length]]),
      ["Red", sum.Red], ["Amber", sum.Amber], ["Green", sum.Green], ["Removed", sum.Removed],
      [],
      ["Checks", `Red and Amber are worked out on the export date. Thresholds: support ending within ${RM.THRESHOLDS.supportEndWarnMonths} months, renewal within ${RM.THRESHOLDS.renewalWarnDays} days, review older than ${RM.THRESHOLDS.reviewOverdueMonths} months.`],
      shownOnly ? ["Import", "This is a report of part of the register, so it cannot be used to restore it. Use Export Excel on the full register for a backup."]
        : ["Import", "Import this file on the Software Register page to restore it exactly."]
    ];
    const wsI = XLSX.utils.aoa_to_sheet(info);
    wsI["!cols"] = [{ wch: 14 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(wb, wsI, "Info");

    const header = ["ID"].concat(RM.FIELDS.map(f => f.label), ["Check", "Reasons"]);
    const rows = [header];
    items.forEach(e => {
      const r = RM.evaluate(e, t);
      rows.push([e.id].concat(RM.FIELDS.map(f => cellValue(f, e[f.key])), [r.rag, r.reasons.map(x => `${x.level}: ${x.text}`).join("\n")]));
    });
    const wsR = XLSX.utils.aoa_to_sheet(rows);
    wsR["!cols"] = header.map((h, i) => ({ wch: i === 0 ? 20 : h === "Reasons" ? 70 : h === "Notes" ? 50 : Math.max(14, Math.min(30, h.length)) }));
    wsR["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 1), c: header.length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, wsR, "Register");

    const att = [["Software", "Vendor", "Check", "Issue", "Business owner", "Technical owner"]];
    items.forEach(e => RM.evaluate(e, t).reasons.forEach(x => att.push([e.name, e.vendor, x.level, x.text, e.businessOwner, e.technicalOwner])));
    if (att.length === 1) att.push(["Nothing needs attention."]);
    const wsA = XLSX.utils.aoa_to_sheet(att);
    wsA["!cols"] = [{ wch: 30 }, { wch: 20 }, { wch: 8 }, { wch: 90 }, { wch: 20 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(wb, wsA, "Needs attention");

    const guide = [["Area", "Field", "Basis", "What it means", "Applies to", "Requirement it supports", "Source links"]];
    RM.FIELDS.forEach(f => guide.push([
      f.groupTitle, f.label, f.basis === "required" ? "Required by a standard" : "Good practice", f.help, f.showIfText || "All software",
      f.refs.map(id => RM.SOURCES[id].short).join("; "), f.refs.map(id => RM.SOURCES[id].url).filter((u, i, a) => a.indexOf(u) === i).join(" ")
    ]));
    guide.push([]);
    Object.keys(RM.RULES).forEach(k => RM.RULES[k].forEach(r => guide.push(["Check rules", k, "", r])));
    const wsG = XLSX.utils.aoa_to_sheet(guide);
    wsG["!cols"] = [{ wch: 20 }, { wch: 40 }, { wch: 22 }, { wch: 70 }, { wch: 30 }, { wch: 80 }, { wch: 60 }];
    XLSX.utils.book_append_sheet(wb, wsG, "Field guide");

    if (!shownOnly) writeHiddenSheet(wb, { kind: HIDDEN_MARKER, schemaVersion: RM.SCHEMA_VERSION, exportedAt: new Date().toISOString(), school: reg.school, items: reg.items });

    const name = reg.school.name ? "_" + reg.school.name.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 60) : "";
    const file = `Software_${shownOnly ? "Report" : "Register"}${name}_${t}.xlsx`;
    XLSX.writeFile(wb, file);
    toast("Exported: " + file);
  }

  // Hidden sheet for an exact round trip, chunked like assessment-model.js's
  // "_assessment" sheet. Row 1: [marker, schema version, number of chunks].
  function writeHiddenSheet(wb, obj) {
    const json = JSON.stringify(obj);
    const rows = [[HIDDEN_MARKER, RM.SCHEMA_VERSION, 0]];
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
    const ws = wb.Sheets[HIDDEN_SHEET];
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
    if (!obj || obj.kind !== HIDDEN_MARKER) throw new Error("not a software register");
    return obj;
  }

  // ── Excel import ───────────────────────────────────────────────────────────
  // Hidden sheet first (exact), then the visible Register sheet (older or
  // hand-edited files). Tracker exports are refused with a clear message.
  function readWorkbook(wb) {
    const notes = [];
    if (wb.Sheets[HIDDEN_SHEET]) {
      try {
        const raw = readHiddenSheet(wb);
        if (raw.schemaVersion > RM.SCHEMA_VERSION) notes.push("the file was made by a newer version of the register; some details may be missing");
        return { state: RM.sanitiseState(raw), from: "hidden", notes };
      } catch (e) {
        notes.push("the hidden sheet was damaged (" + e.message + "), so the visible Register sheet was used");
      }
    }
    if (wb.Sheets.Register) return { state: readVisible(wb), from: "visible", notes };
    // Not a register: say what it is if we can
    let framework = "";
    try {
      const snap = AM && AM.readSnapshotSheet(XLSX, wb);
      if (snap && AM.isFramework(snap.framework)) framework = snap.framework;
    } catch (e) { /* not a tracker snapshot */ }
    if (!framework && wb.Sheets.Info && wb.Sheets.Info.A1) {
      const a1 = String(wb.Sheets.Info.A1.v || "");
      if (/digital (&|and) technology standards/i.test(a1)) framework = "dfe";
      else if (/cyber essentials/i.test(a1)) framework = "cyber-essentials";
    }
    if (framework) {
      const f = AM.FRAMEWORKS[framework];
      throw new Error(`this file is a ${f.label} export, not a software register. Open it in the ${f.shortLabel} tracker instead.`);
    }
    throw new Error("no software register found in this file (it needs a sheet called Register)");
  }

  const norm = s => String(s == null ? "" : s).trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  // Excel date serials and dd/mm/yyyy text become ISO dates
  function importDate(v) {
    if (typeof v === "number" && isFinite(v) && v > 0 && v < 200000) {
      const d = XLSX.SSF.parse_date_code(v);
      if (d) return RM.validDate(`${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`);
    }
    const s = String(v == null ? "" : v).trim();
    const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (uk) return RM.validDate(`${uk[3]}-${uk[2].padStart(2, "0")}-${uk[1].padStart(2, "0")}`);
    return RM.validDate(s.slice(0, 10));
  }

  function readVisible(wb) {
    const s = RM.emptyState();
    if (wb.Sheets.Info) {
      XLSX.utils.sheet_to_json(wb.Sheets.Info, { header: 1, raw: true, defval: "" }).forEach(r => {
        if (norm(r[0]) === "school") s.school.name = AM.limitText(r[1]).slice(0, 300);
        if (norm(r[0]) === "urn") s.school.urn = AM.limitText(r[1]).slice(0, 300);
      });
    }
    const rows = XLSX.utils.sheet_to_json(wb.Sheets.Register, { header: 1, raw: true, defval: "" });
    const hi = rows.findIndex(r => r.some(c => norm(c) === "name"));
    if (hi < 0) throw new Error("the Register sheet has no Name column");
    const map = rows[hi].map(h => {
      const n = norm(h);
      if (n === "id") return "id";
      const f = RM.FIELDS.find(x => norm(x.label) === n || norm(x.key) === n);
      return f ? f.key : null;
    });
    const items = [];
    rows.slice(hi + 1).forEach(r => {
      if (items.length >= RM.MAX_ITEMS) return;
      const raw = {};
      map.forEach((key, i) => {
        if (!key || r[i] === "" || r[i] == null) return;
        const f = RM.FIELD_BY_KEY[key];
        if (key === "id") raw.id = String(r[i]);
        else if (f.type === "date") raw[key] = importDate(r[i]);
        else raw[key] = AM.limitText(r[i]);
      });
      if (!String(raw.name || "").trim()) return;
      items.push(raw);
    });
    s.items = items;
    return RM.sanitiseState(s);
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
      const lines = [`${file.name} has ${n} item${n === 1 ? "" : "s"}${parsed.state.school.name ? ` for ${parsed.state.school.name}` : ""}. Your register has ${m}.`];
      if (parsed.from === "visible") lines.push("This file has no hidden copy, so it was read from the visible Register sheet. Check the details after importing.");
      parsed.notes.forEach(x => lines.push("Note: " + x + "."));
      let choice;
      if (!m) {
        choice = await ask("Import this register?", lines, [["Import", "replace", "btn-primary"], ["Cancel", "cancel"]]);
      } else {
        lines.push("Merge: add the file's items to your register, updating items with the same ID, or the same name and vendor.");
        lines.push(`Replace: remove your ${m} current item${m === 1 ? "" : "s"} and use the file's instead. This cannot be undone, so export your register first if you might need it.`);
        choice = await ask("Import: merge or replace?", lines, [["Merge", "merge", "btn-primary"], ["Replace", "replace", "btn-danger"], ["Cancel", "cancel"]]);
      }
      if (choice === "cancel") return;
      applyImport(parsed.state, choice);
      view = "dashboard";
      render();
      toast(`Imported ${n} item${n === 1 ? "" : "s"} (${choice === "merge" ? "merged" : "replaced"}).`);
    };
    reader.readAsArrayBuffer(file);
  }

  function applyImport(incoming, mode) {
    if (mode === "replace") {
      const current = reg.school;
      reg = incoming;
      // A file with no school details keeps the current ones
      if (!reg.school.name && !reg.school.urn) reg.school = { name: current.name, urn: current.urn, keptURN: "" };
      reg.school.keptURN = current.keptURN || "";
    } else {
      incoming.items.forEach(e => {
        let i = reg.items.findIndex(x => x.id === e.id);
        if (i < 0) i = reg.items.findIndex(x => nameKey(x.name, x.vendor) === nameKey(e.name, e.vendor));
        if (i >= 0) reg.items[i] = Object.assign(e, { id: reg.items[i].id });
        else if (reg.items.length < RM.MAX_ITEMS) {
          if (reg.items.some(x => x.id === e.id)) e.id = RM.newId();
          reg.items.push(e);
        }
      });
      if (!reg.school.name) reg.school.name = incoming.school.name;
      if (!reg.school.urn) reg.school.urn = incoming.school.urn;
    }
    profileConflict = null;
    syncFromProfile();
    saveNow();
  }

  // ── Start-up ───────────────────────────────────────────────────────────────
  function init() {
    reg = RM.loadState();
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
