/* ============================================================
   Φ · Physical Hardware Intelligence — interactions
   ============================================================ */

/* ---- intro: eyes-opening splash, then reveal the page ---- */
(() => {
  "use strict";
  const intro = document.getElementById("intro");
  if (!intro) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    intro.remove();
    return;
  }
  /* Arriving with a hash — every other page links straight to #schedule — means
     the visitor asked for one section, not a splash. The lock below sets
     overflow:hidden before the browser can make its jump, so the anchor is
     swallowed and you land at the top of the page instead. Skip it. */
  const target = location.hash && document.getElementById(location.hash.slice(1));
  if (location.hash && !target) { intro.remove(); return; }   // e.g. #folding: the bench opens that project
  if (target) {
    intro.remove();
    // instant, not the smooth default: arriving from another page should land
    // there, not animate three thousand pixels down the homepage first.
    // Twice, because the first jump happens before the webfonts and the hero
    // SVG have settled, and everything above the target then grows under it.
    const jump = () => target.scrollIntoView({ behavior: "instant" });
    requestAnimationFrame(jump);
    window.addEventListener("load", () => requestAnimationFrame(jump), { once: true });
    return;
  }
  document.documentElement.classList.add("intro-lock");
  const release = () => {
    document.documentElement.classList.remove("intro-lock");
    intro.remove();
  };
  intro.addEventListener("animationend", (e) => { if (e.target === intro) release(); });
  setTimeout(release, 2600); // safety net in case animationend doesn't fire
})();

(() => {
  "use strict";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  /* ---------- nav ---------- */
  const nav = $("#nav"), toggle = $("#navToggle"), links = $("#navLinks");
  const onScroll = () => nav.classList.toggle("scrolled", window.scrollY > 40);
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });
  toggle.addEventListener("click", () => { const open = links.classList.toggle("open"); toggle.setAttribute("aria-expanded", String(open)); });
  $$("#navLinks a").forEach(a => a.addEventListener("click", () => { links.classList.remove("open"); toggle.setAttribute("aria-expanded", "false"); }));

  /* ---------- scroll reveal ---------- */
  if ("IntersectionObserver" in window && !reduce) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
    }, { threshold: 0.12, rootMargin: "0px 0px -8% 0px" });
    $$(".reveal").forEach(el => io.observe(el));
  } else { $$(".reveal").forEach(el => el.classList.add("in")); }

  /* ---------- scroll-spy nav ---------- */
  (function spy() {
    const map = new Map();
    $$("#navLinks a").forEach(a => { const id = a.getAttribute("href"); if (id && id.startsWith("#")) map.set(id.slice(1), a); });
    if (!map.size || !("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver((entries) => {
      entries.forEach(e => { if (e.isIntersecting) { map.forEach(a => a.classList.remove("active")); const a = map.get(e.target.id); if (a) a.classList.add("active"); } });
    }, { rootMargin: "-45% 0px -50% 0px", threshold: 0 });
    [...map.keys()].forEach(id => { const el = document.getElementById(id); if (el) io.observe(el); });
  })();

})();
