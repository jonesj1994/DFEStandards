// Hardware replacement roadmap: a print-ready report of when each device
// should be replaced, from the hardware register saved in this browser.
// The dates come from HardwareModel.roadmap (hardware-data.js); this file only
// lays them out. Everything shown is escaped, and nothing is written back to
// the register.
(function () {
  "use strict";

  const HM = window.HardwareModel;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + "s")}`;
  const pound = n => "£" + Math.round(n).toLocaleString("en-GB");

  const OPTIONS_KEY = "hardware_report_options_v1";
  const DEFAULT_OPTIONS = { meeting: "", date: "", author: "", cycleYears: 5, yearStartMonth: 9, detail: true, typeCycles: {} };
  const TEXT_LIMITS = { meeting: 120, date: 10, author: 120 };

  function fmtDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return "";
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  }
  function ageText(months) {
    if (months == null) return "Unknown";
    const y = Math.floor(months / 12), m = months % 12;
    return !y && !m ? "Under a month" : [y ? `${y} yr` : "", m ? `${m} mth` : ""].filter(Boolean).join(" ");
  }
  const years = months => (months / 12).toFixed(1);

  // ── Settings ───────────────────────────────────────────────────────────────
  function loadOptions() {
    const out = { ...DEFAULT_OPTIONS };
    try {
      const o = JSON.parse(localStorage.getItem(OPTIONS_KEY) || "null");
      if (!o || typeof o !== "object") return out;
      Object.keys(TEXT_LIMITS).forEach(k => { if (typeof o[k] === "string") out[k] = o[k].slice(0, TEXT_LIMITS[k]); });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(out.date)) out.date = "";
      if (Number.isInteger(o.cycleYears) && o.cycleYears >= 1 && o.cycleYears <= 15) out.cycleYears = o.cycleYears;
      if (o.yearStartMonth === 4) out.yearStartMonth = 4;
      if (typeof o.detail === "boolean") out.detail = o.detail;
      out.typeCycles = {};
      if (o.typeCycles && typeof o.typeCycles === "object") HM.TYPES.forEach(t => {
        const v = o.typeCycles[t];
        if (Number.isInteger(v) && v >= 1 && v <= 15) out.typeCycles[t] = v;
      });
    } catch (e) { /* use defaults */ }
    return out;
  }
  function saveOptions() {
    try { localStorage.setItem(OPTIONS_KEY, JSON.stringify(opts)); } catch (e) { /* lasts until the page closes */ }
  }

  // ── Pieces ─────────────────────────────────────────────────────────────────
  const WHY = { cycle: n => `${n}-year refresh`, support: () => "Support ends", unsupported: () => "No longer supported", lease: () => "Lease ends" };
  const pill = rag => `<span class="pill ${esc(String(rag).toLowerCase())}">${esc(rag)}</span>`;
  const tile = (big, label, cls, sub) => `<div class="ov-tile ${cls ? "ov-" + esc(cls) : ""}"><div class="ov-big">${esc(big)}</div><div class="ov-label">${esc(label)}</div>${sub ? `<div class="ov-sub">${esc(sub)}</div>` : ""}</div>`;

  function costLine(b) {
    if (!b.priced) return "";
    return `<p class="muted rm-cost">Original purchase price of these devices, where recorded: <strong>${esc(pound(b.cost))}</strong>${b.unpriced ? ` (${plural(b.unpriced, "device has", "devices have")} no price recorded)` : ""}. Prices change, so use this as a guide only, not a budget.</p>`;
  }

  function overview(rm, school, opts) {
    const meta = [
      opts.meeting && `Presented to <strong>${esc(opts.meeting)}</strong>`,
      opts.date && `<strong>${esc(fmtDate(opts.date))}</strong>`,
      opts.author && `Prepared by <strong>${esc(opts.author)}</strong>`
    ].filter(Boolean).join(" &middot; ");
    const [now, ...rest] = rm.buckets;
    const thisYear = rest[0], nextYear = rest[1];
    const sumCost = b => b.priced ? `Originally cost ${pound(b.cost)}${b.unpriced ? " (some prices missing)" : ""}` : "";
    const tiles = [
      tile(String(rm.planned.length), "devices in the plan", "", `${rm.cycleYears}-year refresh cycle`),
      tile(String(now.items.length), "to replace now", now.items.length ? "red" : "green", now.items.length ? "past their date, or no longer supported" : "none past their date"),
      tile(String(thisYear.items.length), `due in ${thisYear.label}`, thisYear.items.length ? "amber" : "", sumCost(thisYear)),
      tile(String(nextYear.items.length), `due in ${nextYear.label}`, "", sumCost(nextYear)),
      tile(String(rm.unscheduled.length), "devices with no date", rm.unscheduled.length ? "amber" : "green", rm.unscheduled.length ? "add a purchase date to plan them" : "every device can be planned"),
      tile(rm.planned.some(x => x.ageMonths != null) ? `${years(rm.averageAgeMonths)} yrs` : "n/a", "average age", "", rm.redNow ? `${plural(rm.redNow, "device is", "devices are")} rated Red in the register` : "")
    ];
    const max = Math.max(1, ...rm.buckets.map(b => b.items.length));
    const bars = rm.buckets.map(b => `<li class="rm-bar-row">
        <span class="rm-bar-label">${esc(b.label)}</span>
        <span class="rm-bar"><span class="rm-bar-fill ${b.key === "now" ? "now" : b.key === "later" ? "later" : ""}" style="width:${(b.items.length / max * 100).toFixed(1)}%"></span></span>
        <span class="rm-bar-count">${b.items.length}</span>
      </li>`).join("");
    const cols = rm.buckets;
    const typeRows = rm.types.map(t => `<tr><th scope="row">${esc(t.type)}</th>${cols.map(b => `<td class="num${t.counts[b.key] ? "" : " rm-zero"}">${t.counts[b.key] || "·"}</td>`).join("")}<td class="num rm-total">${t.total}</td></tr>`).join("");
    const totalRow = `<tr class="rm-sumrow"><th scope="row">All devices</th>${cols.map(b => `<td class="num">${b.items.length}</td>`).join("")}<td class="num rm-total">${rm.planned.length}</td></tr>`;
    return `<section class="overview" aria-labelledby="ov-title">
      <header class="ov-head">
        <div class="ov-brand"><img src="favicon.svg" alt="" width="22" height="22" /> Hardware replacement roadmap</div>
        <h1 id="ov-title">When devices need replacing</h1>
        <p class="ov-school">${esc(school || "School name not entered")}</p>
        ${meta ? `<p class="ov-metaline">${meta}</p>` : ""}
      </header>
      <div class="tr-tiles">${tiles.join("")}</div>
      <div class="ov-box">
        <h3>Devices due each ${rm.yearStartMonth === 4 ? "financial" : "academic"} year</h3>
        <ul class="rm-bars">${bars}</ul>
      </div>
      <div class="ov-box">
        <h3>By type of device</h3>
        <div class="rm-wrap"><table class="data-table rm-types">
          <thead><tr><th scope="col">Device type</th>${cols.map(b => `<th scope="col" class="num">${esc(b.key === "now" ? "Now" : b.label)}</th>`).join("")}<th scope="col" class="num">Total</th></tr></thead>
          <tbody>${typeRows}${totalRow}</tbody>
        </table></div>
      </div>
    </section>`;
  }

  function deviceTable(rm, items) {
    const hasOwn = items.some(it => it.e.replacementDate);
    return `<div class="table-wrap rm-wrap"><table class="data-table rm-table">
      <thead><tr><th scope="col">Asset</th><th scope="col">Type</th><th scope="col">Make and model</th><th scope="col">Where or who</th><th scope="col">Age</th><th scope="col">Replace by</th><th scope="col">Why</th>${hasOwn ? '<th scope="col">Date in register</th>' : ""}<th scope="col">Check</th></tr></thead>
      <tbody>${items.map(it => {
        const e = it.e;
        const tag = String(e.assetTag || "").trim();
        const where = [e.site, e.room, e.assignedTo].map(x => String(x || "").trim()).filter(Boolean).join(", ");
        const mm = [e.make, e.model].map(x => String(x || "").trim()).filter(Boolean).join(" ");
        return `<tr>
          <td>${tag ? esc(tag) : '<span class="missing">No number</span>'}${e.serialNumber ? `<span class="area">S/N ${esc(e.serialNumber)}</span>` : ""}</td>
          <td>${esc(e.type)}</td><td>${esc(mm)}</td><td>${esc(where)}</td>
          <td class="nowrap">${esc(ageText(it.ageMonths))}${it.noStart ? '<span class="date-note soon">no purchase date</span>' : ""}</td>
          <td class="nowrap">${it.basis === "unsupported" ? "Now" : esc(HM.formatDate(it.due))}</td>
          <td>${esc(WHY[it.basis](it.cycle))}</td>
          ${hasOwn ? `<td class="nowrap">${esc(HM.formatDate(e.replacementDate)) || "–"}</td>` : ""}
          <td>${pill(it.rag)}</td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>`;
  }

  let sectionNo = 0;
  const num = () => ++sectionNo;

  function listSections(rm) {
    return rm.buckets.filter(b => b.items.length).map(b => {
      const isNow = b.key === "now";
      return `<section class="section" aria-labelledby="h-${esc(b.key)}">
        <h2 id="h-${esc(b.key)}">${num()}. ${isNow ? "Replace now" : b.key === "later" ? "Later than " + esc(rm.buckets[rm.buckets.length - 2].label) : esc(b.label)}
          <span class="muted">${plural(b.items.length, "device")}</span></h2>
        <p class="intro">${isNow
          ? "These are past the date they should have been replaced, or are marked as no longer supported. Oldest first."
          : b.key === "later" ? "Not due within the years shown above." : `Due between ${esc(HM.formatDate(b.from))} and ${esc(HM.formatDate(HM.addDays(HM.addMonths(b.from, 12), -1)))}. Earliest first.`}</p>
        ${deviceTable(rm, b.items)}
        ${costLine(b)}
      </section>`;
    }).join("");
  }

  function unscheduledSection(rm) {
    if (!rm.unscheduled.length) return "";
    return `<section class="section" aria-labelledby="h-nodate">
      <h2 id="h-nodate">${num()}. Devices that can't be planned yet <span class="muted">${plural(rm.unscheduled.length, "device")}</span></h2>
      <p class="intro">These have no purchase date, no date first used, and no support or lease end date, so there is nothing to work a replacement date from. Add a purchase date in the register and they will appear in the roadmap.</p>
      <div class="table-wrap rm-wrap"><table class="data-table rm-table">
        <thead><tr><th scope="col">Asset</th><th scope="col">Type</th><th scope="col">Make and model</th><th scope="col">Where or who</th><th scope="col">Check</th></tr></thead>
        <tbody>${rm.unscheduled.map(({ e, rag }) => {
          const tag = String(e.assetTag || "").trim();
          const where = [e.site, e.room, e.assignedTo].map(x => String(x || "").trim()).filter(Boolean).join(", ");
          const mm = [e.make, e.model].map(x => String(x || "").trim()).filter(Boolean).join(" ");
          return `<tr><td>${tag ? esc(tag) : '<span class="missing">No number</span>'}${e.serialNumber ? `<span class="area">S/N ${esc(e.serialNumber)}</span>` : ""}</td><td>${esc(e.type)}</td><td>${esc(mm)}</td><td>${esc(where)}</td><td>${pill(rag)}</td></tr>`;
        }).join("")}</tbody>
      </table></div>
    </section>`;
  }

  function aboutSection(rm) {
    const x = rm.excluded;
    const ex = [
      [x.disposed, "disposed of"], [x.lost, "lost or stolen"], [x.retired, "retired and waiting for disposal"],
      [x.staffByod, "personal devices of staff, governors or volunteers"], [x.pupilByod, "personal devices of pupils"],
      [x.loaned, "loaned by another organisation"]
    ].filter(r => r[0]);
    const startName = rm.yearStartMonth === 4 ? "1 April" : "1 September";
    return `<section class="section about keep-together" aria-labelledby="h-about">
      <h2 id="h-about">${num()}. How the dates are worked out</h2>
      <div class="rounded-box">
        <p style="margin-top:0">Each device is due for replacement on the <strong>earliest</strong> of these dates:</p>
        <ul class="bullets">
          <li><strong>Refresh cycle:</strong> ${rm.cycleYears} years${Object.keys(rm.typeCycles).length ? `, except ${esc(Object.keys(rm.typeCycles).map(k => `${k} ${rm.typeCycles[k]} years`).join(", "))}` : ""}, after the date it was made or first used, if the register has one, otherwise after its purchase date.</li>
          <li><strong>Support ends:</strong> the date its operating system or firmware stops getting security updates. A device marked as no longer supported is due now.</li>
          <li><strong>Lease ends:</strong> for leased devices only.</li>
        </ul>
        <p>Dates already passed are shown as <strong>Replace now</strong>. Years run from ${startName} to the day before the next ${startName}; ${esc(rm.currentLabel)} is the current year. The "Date in register" column, where shown, is the school's own "next review or replacement due" date. It is shown for comparison and does not change the roadmap.</p>
      </div>
      <h3>What is in this report</h3>
      <div class="rounded-box">
        <table class="meta-table"><tbody>
          <tr><th scope="row">Assets in the register</th><td>${rm.total}</td></tr>
          <tr><th scope="row">In the roadmap</th><td>${rm.planned.length}</td></tr>
          <tr><th scope="row">No date to plan from</th><td>${rm.unscheduled.length}</td></tr>
          <tr><th scope="row">Left out</th><td>${rm.excludedTotal}${ex.length ? ": " + esc(ex.map(r => `${r[0]} ${r[1]}`).join(", ")) : ""}</td></tr>
          <tr><th scope="row">Report produced</th><td>${esc(fmtDate(rm.today))}</td></tr>
        </tbody></table>
      </div>
      <p class="muted">Made from the school's own hardware register with the IT Schools Compliance Toolkit. It is a planning guide: devices often last longer or shorter than the cycle, and the Red and Amber checks in the register still apply whatever the date says.</p>
    </section>`;
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  let opts = loadOptions();

  function render() {
    const root = $("report");
    const state = HM.loadState();
    if (!state.items.length) {
      document.title = "Hardware replacement roadmap";
      root.innerHTML = `<div class="empty">
        <h1>No devices to plan yet</h1>
        <p>There is nothing in the hardware register in this browser. Add your devices (Quick add is the fastest way), then create the roadmap again.</p>
        <p><a href="hardware.html">Open the hardware register</a></p>
      </div>`;
      return;
    }
    const rm = HM.roadmap(state, HM.isoToday(), { cycleYears: opts.cycleYears, typeCycles: opts.typeCycles, yearStartMonth: opts.yearStartMonth });
    document.title = `${state.school.name || "School"} - hardware replacement roadmap`;
    sectionNo = 0;
    const parts = [overview(rm, state.school.name, opts)];
    if (opts.detail) parts.push(listSections(rm));
    parts.push(unscheduledSection(rm), aboutSection(rm));
    root.innerHTML = parts.join("");
  }

  function bindOptions() {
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
    const cycle = $("opt-cycle");
    cycle.value = opts.cycleYears;
    cycle.addEventListener("input", () => {
      const n = Number(cycle.value);
      if (Number.isInteger(n) && n >= 1 && n <= 15) { opts.cycleYears = n; saveOptions(); render(); }
    });
    const year = $("opt-year");
    year.value = String(opts.yearStartMonth);
    year.addEventListener("change", () => { opts.yearStartMonth = Number(year.value) === 4 ? 4 : 9; saveOptions(); render(); });
    const box = $("opt-types");
    box.innerHTML = HM.TYPES.map((t, i) => `<div class="tfield"><label for="opt-t${i}">${esc(t)}</label><input type="number" id="opt-t${i}" data-type="${esc(t)}" min="1" max="15" step="1" inputmode="numeric" placeholder="${esc(opts.cycleYears)}" /></div>`).join("");
    box.querySelectorAll("input").forEach(el => {
      const t = el.dataset.type;
      if (opts.typeCycles[t]) el.value = opts.typeCycles[t];
      el.addEventListener("input", () => {
        const n = Number(el.value);
        if (el.value === "") delete opts.typeCycles[t];
        else if (Number.isInteger(n) && n >= 1 && n <= 15) opts.typeCycles[t] = n;
        else return;
        saveOptions(); render();
      });
    });
    cycle.addEventListener("input", () => box.querySelectorAll("input").forEach(el => { el.placeholder = opts.cycleYears; }));
    const d = $("opt-detail");
    d.checked = opts.detail;
    d.addEventListener("change", () => { opts.detail = d.checked; saveOptions(); render(); });
  }

  $("btn-print").addEventListener("click", () => window.print());
  bindOptions();
  render();
})();
