// File: scripts/main.js
// Journal Category Collapse (Foundry VTT v13+)
// Collapses page lists under each <li class="category"> in the journal TOC.
// Works on first open AND when pages/TOC re-render.

const MODULE_ID = "journal-category-collapse";

/* ---------------- Logging ---------------- */
const log  = (...a) => console.log(`[%c${MODULE_ID}%c]`, "color:#6aa3ff", "color:inherit", ...a);
const warn = (...a) => console.warn(`[%c${MODULE_ID}%c]`, "color:#f5a623", "color:inherit", ...a);

/* ---------------- Utils ------------------ */
const slug = (s) => String(s || "").toLowerCase().trim()
  .replace(/[^\p{Letter}\p{Number}]+/gu, "-").replace(/(^-|-$)/g, "");

function getDocFromNode(node) {
  const form = node?.closest?.("form") || document.querySelector("form#ARSJournalEntrySheet") || document;
  const appid = form?.dataset?.appid;
  const app = appid ? ui.windows?.[appid] : null;
  const doc = app?.document ?? app?.object ?? null;
  return { form, app, doc };
}

async function loadState(doc, storageKey) {
  try {
    if (doc?.getFlag) {
      const flags = (await doc.getFlag(MODULE_ID, "collapsed")) ?? {};
      return new Set(Object.keys(flags).filter((k) => flags[k]));
    }
  } catch (e) { warn("Flag read failed; using localStorage.", e); }
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const obj = JSON.parse(raw);
    return new Set(Object.keys(obj).filter((k) => obj[k]));
  } catch { return new Set(); }
}

async function saveState(doc, storageKey, set) {
  const obj = {}; set.forEach((k) => (obj[k] = true));
  try {
    if (doc?.setFlag) { await doc.setFlag(MODULE_ID, "collapsed", obj); return; }
  } catch (e) { warn("Flag write failed; using localStorage.", e); }
  localStorage.setItem(storageKey, JSON.stringify(obj));
}

/** Find a journal sidebar starting from a root; fall back to a global query. */
function findSidebar(root) {
  const tryIn = (base) =>
    base?.querySelector?.('aside[data-application-part="sidebar"]') ||
    base?.querySelector?.("aside.journal-sidebar") ||
    base?.querySelector?.("aside.sidebar") ||
    null;

  let form = root?.closest?.("form") || (root?.matches?.("form") ? root : null);
  let aside = tryIn(form || root);
  if (aside) return aside;

  // global fallback
  aside = tryIn(document.querySelector("form#ARSJournalEntrySheet")) || tryIn(document);
  return aside;
}

function findTOC(aside) {
  return aside?.querySelector?.("nav.toc") || null;
}

/* --------------- TOC transform ---------------- */

/** Move all non-category LI siblings under a <ul class="jcc-group"> after each category. */
function buildGroups(toc) {
  if (!toc) return;
  if (toc.dataset.jccGrouping === "1") return; // guard while we move nodes
  toc.dataset.jccGrouping = "1";

  const ol = toc.querySelector("ol");
  if (!ol) { toc.dataset.jccGrouping = "0"; return; }

  let currentCategory = null;
  let node = ol.firstElementChild;

  while (node) {
    const next = node.nextElementSibling;

    // Skip our own groups if we encounter them on a re-run
    if (node.matches?.("ul.jcc-group")) { node = next; continue; }

    if (node.matches?.("li.category")) {
      currentCategory = node;

      // ensure a group right after the category
      let group = currentCategory.nextElementSibling;
      if (!(group && group.matches?.("ul.jcc-group"))) {
        group = document.createElement("ul");
        group.className = "jcc-group";
        currentCategory.after(group);
      }
    }
    // Only move LI siblings that are NOT categories (pages/headings/etc.)
    else if (currentCategory && node.tagName === "LI" && !node.classList.contains("category")) {
      const group = currentCategory.nextElementSibling;
      if (group?.classList.contains("jcc-group")) group.appendChild(node);
    }

    node = next;
  }

  toc.dataset.jccGrouping = "0";
  toc.dataset.jccGrouped = "1";
}

/** Mark categories clickable, compute keys, and restore collapsed state. */
function prepareCategories(toc, collapsedSet) {
  const categories = toc.querySelectorAll("li.category");
  const prepared = [];

  categories.forEach((li, idx) => {
    if (li.classList.contains("jcc-collapsible")) return;

    let labelEl =
      li.querySelector(":scope > strong, :scope > .category-label, :scope > a, :scope > span, :scope > div") ||
      li.firstElementChild || null;

    if (!labelEl) {
      labelEl = document.createElement("span");
      labelEl.textContent = (li.textContent || "Category").trim();
      li.textContent = "";
      li.appendChild(labelEl);
    }

    labelEl.classList.add("jcc-label");
    labelEl.setAttribute("role", "button");
    labelEl.setAttribute("tabindex", "0");

    const catId = li.getAttribute("data-category-id");
    const labelText = (labelEl.textContent || "").trim();
    const key = catId || `${slug(labelText)}--${idx}`;

    li.dataset.jccKey = key;
    li.classList.add("jcc-collapsible");

    const isCollapsed = collapsedSet.has(key);
    li.classList.toggle("jcc-collapsed", isCollapsed);
    labelEl.setAttribute("aria-expanded", (!isCollapsed).toString());

    prepared.push({ key, labelText, isCollapsed });
  });

  return prepared;
}

/* --------------- Enhance one sidebar --------------- */

async function enhanceSidebar(aside) {
  if (!aside) return;

  const { doc, form } = getDocFromNode(aside);
  const docKey = doc?.uuid || doc?.id || form?.id || "unknown";
  const storageKey = `${MODULE_ID}:${game.world?.id || "world"}:${docKey}`;
  const collapsedSet = await loadState(doc, storageKey);

  let toc = findTOC(aside);
  if (!toc) { warn("No nav.toc under sidebar; skipping."); return; }

  log("Enhancing Journal sidebar…", { journalName: doc?.name, uuid: doc?.uuid, storageKey });

  // --- Core apply functions (safe to call many times) ---
  const applyToToc = () => {
    if (!toc?.isConnected) return;
    buildGroups(toc);
    const prepared = prepareCategories(toc, collapsedSet);
    log("Prepared/updated categories", { count: prepared.length });
  };

  // Toggle handlers (only attach once per aside)
  if (aside.dataset.jccBound !== "1") {
    const onToggle = async (li, trig = "click") => {
      if (!li?.classList.contains("jcc-collapsible")) return;
      const key = li.dataset.jccKey;
      const labelEl = li.querySelector(":scope > .jcc-label");
      const labelText = (labelEl?.textContent || "").trim();
      const was = li.classList.contains("jcc-collapsed");
      const now = !was;
      li.classList.toggle("jcc-collapsed", now);
      if (labelEl) labelEl.setAttribute("aria-expanded", (!now).toString());
      if (now) collapsedSet.add(key); else collapsedSet.delete(key);
      saveState(doc, storageKey, collapsedSet);
      log("Category toggled", { key, labelText, wasCollapsed: was, nowCollapsed: now, trigger: trig });
    };

    const clickHandler = (ev) => {
      const label = ev.target.closest(".jcc-label");
      if (!label || !aside.contains(label)) return;
      ev.preventDefault(); ev.stopPropagation();
      const li = label.closest("li.category.jcc-collapsible");
      onToggle(li, "click");
    };

    const keyHandler = (ev) => {
      const label = ev.target.closest(".jcc-label");
      if (!label || !aside.contains(label)) return;
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault(); ev.stopPropagation();
        const li = label.closest("li.category.jcc-collapsible");
        onToggle(li, `key:${ev.key}`);
      }
    };

    aside.addEventListener("click", clickHandler, true);
    aside.addEventListener("keydown", keyHandler, true);
    aside.dataset.jccBound = "1";
  }

  // ---- Observers: survive TOC replacement on page changes ----
  const debouncedReapply = (() => {
    let t = null;
    return (reason) => {
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        t = null;
        // If Foundry replaced <nav class="toc">, rehook the TOC observer
        const current = findTOC(aside);
        if (!current) return;
        if (current !== toc) {
          if (aside.__jcc_tocObserver) aside.__jcc_tocObserver.disconnect();
          toc = current;
          attachTocObserver();
          log("Detected new TOC node; reattached observer.", { reason });
        }
        applyToToc();
      }, 0);
    };
  })();

  const attachTocObserver = () => {
    const obs = new MutationObserver((ml) => {
      for (const m of ml) {
        if (m.type === "childList") { debouncedReapply("toc-mutation"); break; }
      }
    });
    obs.observe(toc, { childList: true, subtree: true });
    aside.__jcc_tocObserver = obs;
  };

  const attachAsideObserver = () => {
    // Watch the whole sidebar so we notice when nav.toc is torn out and rebuilt.
    const obs = new MutationObserver(() => debouncedReapply("aside-mutation"));
    obs.observe(aside, { childList: true, subtree: true });
    aside.__jcc_asideObserver = obs;
  };

  // Initial apply + observers
  applyToToc();
  attachTocObserver();
  if (!aside.__jcc_asideObserver) attachAsideObserver();

  log("Sidebar enhanced & listeners/observers attached.", { journalName: doc?.name, bound: aside.dataset.jccBound });
}

/* --------------- Discovery & Hooks --------------- */

function installGlobalObserver() {
  const obs = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (!(node instanceof Element)) continue;

        // New or updated sheet/form
        if (node.matches?.("form") || node.closest?.("form")) {
          const form = node.matches?.("form") ? node : node.closest("form");
          const aside = findSidebar(form);
          if (aside) enhanceSidebar(aside);
        }

        // A sidebar appeared by itself
        node.querySelectorAll?.('aside[data-application-part="sidebar"], aside.journal-sidebar, aside.sidebar')
          ?.forEach(aside => enhanceSidebar(aside));
      }
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  window.__JCC_GLOBAL_OBSERVER__ = obs;
  log("Global MutationObserver installed.");
}

Hooks.once("ready", () => {
  // Initial sweep
  document.querySelectorAll('aside[data-application-part="sidebar"], aside.journal-sidebar, aside.sidebar')
    .forEach(aside => enhanceSidebar(aside));
  installGlobalObserver();
  log("Module ready.");
});

// ARS-specific
Hooks.on("renderARSJournalEntrySheet", (app, html) => {
  log("ARSJournalEntrySheet rendered", {
    journalName: app?.document?.name, id: app?.document?.id, uuid: app?.document?.uuid
  });
  const root = html?.[0] || app?.element?.[0] || document;
  const aside = findSidebar(root);
  if (aside) enhanceSidebar(aside);
});

// Generic fallback
Hooks.on("renderJournalSheet", (app, html) => {
  log("JournalSheet rendered", {
    journalName: app?.document?.name, id: app?.document?.id, uuid: app?.document?.uuid, sheetClass: app?.constructor?.name
  });
  const root = html?.[0] || app?.element?.[0] || document;
  const aside = findSidebar(root);
  if (aside) enhanceSidebar(aside);
});

Hooks.on("renderJournalPageSheet", (app, html) => {
  log("JournalPageSheet rendered", {
    pageName: app?.document?.name, pageId: app?.document?.id,
    journalName: app?.document?.parent?.name, journalId: app?.document?.parent?.id
  });
  const root = html?.[0] || app?.element?.[0] || document;
  const aside = findSidebar(root);
  if (aside) enhanceSidebar(aside);
});
