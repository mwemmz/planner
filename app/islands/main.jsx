import { createRoot } from "react-dom/client";
import { animate, stagger } from "motion";
import Sortable from "sortablejs";

// The main app draws its screens as plain HTML. Wherever it leaves <div data-island="name">, React takes over that box.
const parts = { week: () => import("./WeekPlanner.jsx"), pace: () => import("./PaceChart.jsx"), tabs: () => import("./Tabs.jsx"), switch: () => import("./Switch.jsx") };
const roots = new Map();
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// Steps in the breakdown can be dragged by their handle to a new place in the same list.
function sortables() {
  for (const ol of document.querySelectorAll("ol[data-par]")) {
    if (ol._sort) continue;
    ol._sort = Sortable.create(ol, {
      handle: ".dh", draggable: "li[data-id]", animation: calm() ? 0 : 170, ghostClass: "sort-ghost", dragClass: "sort-drag",
      forceFallback: false, delay: 0, touchStartThreshold: 4,
      onEnd: () => window.GSAPI.reorder(ol.dataset.par, [...ol.children].filter((li) => li.dataset && li.dataset.id).map((li) => li.dataset.id)),
    });
  }
}

async function scan() {
  sortables();
  for (const [el, r] of roots) if (!el.isConnected) { r.unmount(); roots.delete(el); }
  for (const el of document.querySelectorAll("[data-island]")) {
    if (roots.has(el)) continue;
    const load = parts[el.dataset.island];
    if (!load) continue;
    const mod = await load();
    if (!el.isConnected || roots.has(el)) continue;
    const Part = mod.default;
    const r = createRoot(el);
    roots.set(el, r);
    const props = el.dataset.props ? JSON.parse(el.dataset.props) : {};
    r.render(<Part api={window.GSAPI} id={el.dataset.id || ""} {...props} />);
  }
}

// Cards slide up one after another when you open a screen.
function enter() {
  if (calm()) return;
  const els = [...document.querySelectorAll("#main > .card, #main .dash .card, #main .gdash .card, #main .goal, #main .item, #main .stats4 > *, #main .week, #main .hero, #main .hfx")].slice(0, 24);
  // The big sentence on the focus card appears word by word.
  const h = document.querySelector("#main .hero h2, #main .hfx h2");
  if (h && !h.children.length && h.textContent.trim()) {
    const words = h.textContent.trim().split(/\s+/);
    h.setAttribute("aria-label", words.join(" "));
    h.innerHTML = words.map((w) => `<span aria-hidden="true" style="display:inline-block;white-space:pre">${w.replace(/</g, "&lt;")} </span>`).join("");
    animate(h.children, { opacity: [0, 1], transform: ["translateY(10px)", "translateY(0)"], filter: ["blur(6px)", "blur(0px)"] }, { duration: 0.5, delay: stagger(0.06, { startDelay: 0.15 }), ease: [0.2, 0.8, 0.2, 1] });
  }
  if (els.length) animate(els, { opacity: [0, 1], transform: ["translateY(14px) scale(.985)", "translateY(0) scale(1)"] }, { duration: 0.45, delay: stagger(0.045), ease: [0.2, 0.8, 0.2, 1] });
}

// Sheets and pop-ups spring open.
function pop(el) {
  if (calm() || !el) return;
  animate(el, { opacity: [0, 1], transform: ["translateY(24px) scale(.97)", "translateY(0) scale(1)"] }, { type: "spring", stiffness: 380, damping: 30 });
}

window.GSI = { scan, enter, pop };
window.dispatchEvent(new Event("gs-islands"));
