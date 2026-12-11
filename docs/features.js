// Which parts of the toolkit are released. Anything listed in COMING_SOON:
//  - shows as a "Coming soon" card or menu item on the home page (no link), and
//  - still works if opened directly (for testing), with a "Preview" label in
//    its top bar. test-pages.html links to every page.
// To release a section, remove its id from COMING_SOON.
(function () {
  "use strict";

  const COMING_SOON = ["ce", "accounts", "incidents"];

  // Sections kept off the home page altogether (no card, not even "Coming soon").
  // The page still works if opened directly. To bring one back, remove its id here.
  const HIDDEN = ["accounts"];

  // id -> page, so a page can tell whether it is a preview
  const PAGES = {
    dfe: "dfe.html", ce: "ce.html", trust: "trust.html", register: "softwareregister.html",
    hardware: "hardware.html", accounts: "accounts.html", backup: "backup.html", incidents: "incidents.html"
  };

  const isLive = id => !COMING_SOON.includes(id);

  // Home page: every card and menu item is marked data-feature="id". A
  // coming-soon one becomes plain, unlinked text with a "Coming soon" tag, in
  // place; a hidden one is removed from view. Releasing a section is a one-line
  // edit above, and nothing on the page can link to a page that isn't released.
  function markItems() {
    document.querySelectorAll("[data-feature]").forEach(el => {
      const id = el.dataset.feature;
      if (HIDDEN.includes(id)) { el.hidden = true; el.style.display = "none"; return; }
      if (isLive(id)) return;
      el.classList.add("coming-soon");
      el.removeAttribute("href");
      el.setAttribute("aria-disabled", "true");
      const btn = el.querySelector(".btn");
      if (btn) btn.textContent = "Coming soon";
      const h = el.querySelector("h3, .hm-t");
      if (h && !h.querySelector(".soon-tag")) {
        const tag = document.createElement("span");
        tag.className = "soon-tag";
        tag.textContent = "Coming soon";
        h.appendChild(document.createTextNode(" "));
        h.appendChild(tag);
      }
    });
  }

  // A coming-soon page opened directly: label it as a preview
  function markPreview() {
    const page = (location.pathname.split("/").pop() || "index.html").toLowerCase();
    const id = Object.keys(PAGES).find(k => PAGES[k] === page);
    if (!id || isLive(id)) return;
    // Next to the title, not inside it: pages rewrite the title as you move around
    const title = document.getElementById("topbar-title");
    if (!title || document.querySelector(".preview-tag")) return;
    const tag = document.createElement("span");
    tag.className = "preview-tag";
    tag.title = "This page is not released yet. It is shown for testing only.";
    tag.textContent = "Preview: coming soon";
    title.insertAdjacentElement("afterend", tag);
  }

  window.Features = { COMING_SOON: COMING_SOON.slice(), HIDDEN: HIDDEN.slice(), PAGES: Object.assign({}, PAGES), isLive };

  // Run now (this script is loaded at the end of the page, after the cards)
  // and again once the page has loaded, in case it was loaded earlier
  function run() { markItems(); markPreview(); }
  run();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
})();
