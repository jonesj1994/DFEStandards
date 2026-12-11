// Home page header menu: the Standards and Registers dropdowns, and the
// Menu button on narrow screens. Plain buttons with aria-expanded; Escape and
// a click outside close an open dropdown.
(function () {
  "use strict";
  const drops = Array.from(document.querySelectorAll(".hm-menu .hm-btn"));
  const toggle = document.getElementById("hm-toggle"), menu = document.getElementById("hm-menu");
  if (!menu || !toggle) return;
  const panel = b => document.getElementById(b.getAttribute("aria-controls"));
  function closeAll() {
    drops.forEach(b => { b.setAttribute("aria-expanded", "false"); const p = panel(b); if (p) p.classList.remove("open"); });
  }
  drops.forEach(b => b.addEventListener("click", ev => {
    ev.stopPropagation();
    const was = b.getAttribute("aria-expanded") === "true";
    closeAll();
    if (!was) { b.setAttribute("aria-expanded", "true"); panel(b).classList.add("open"); }
  }));
  toggle.addEventListener("click", ev => {
    ev.stopPropagation();
    const open = menu.classList.toggle("open");
    toggle.setAttribute("aria-expanded", String(open));
    if (!open) closeAll();
  });
  document.addEventListener("click", ev => { if (!menu.contains(ev.target)) { closeAll(); } });
  // Moving to another page of the site, or to an anchor, closes the menu
  menu.addEventListener("click", ev => { if (ev.target.closest("a[href]")) { closeAll(); menu.classList.remove("open"); toggle.setAttribute("aria-expanded", "false"); } });
  document.addEventListener("keydown", ev => {
    if (ev.key !== "Escape") return;
    const open = drops.find(b => b.getAttribute("aria-expanded") === "true");
    if (open) { closeAll(); open.focus(); }
    else if (menu.classList.contains("open")) { menu.classList.remove("open"); toggle.setAttribute("aria-expanded", "false"); toggle.focus(); }
  });
})();
