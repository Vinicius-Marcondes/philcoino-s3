// The site's only script: the theme switch, the phone menu, copy buttons, and
// the guide's one-step-at-a-time paging. Every page reads fine without it —
// the guide then shows all its steps in order — so nothing here is load-bearing
// for the content.
//
// The theme itself is applied by an inline script in each page's <head>, before
// first paint; this file only flips it. localStorage can throw (private
// windows, blocked site data), so every touch of it is guarded and the page
// falls back to the OS preference.

(function () {
  "use strict";

  var THEME_KEY = "philcoino.site.theme";
  var root = document.documentElement;

  function savedTheme() {
    try { return localStorage.getItem(THEME_KEY); } catch (e) { return null; }
  }

  // ---- theme ----------------------------------------------------------------

  document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* keep it for this page only */ }
    });
  });

  // Follow the OS until the visitor picks — then their pick wins.
  var media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", function (e) {
    if (!savedTheme()) root.dataset.theme = e.matches ? "dark" : "light";
  });

  // ---- phone menu -----------------------------------------------------------

  function toggler(btn, target) {
    if (!btn || !target) return;
    btn.addEventListener("click", function () {
      var open = !target.classList.contains("open");
      target.classList.toggle("open", open);
      btn.setAttribute("aria-expanded", String(open));
    });
  }
  toggler(document.querySelector("[data-menu-toggle]"), document.getElementById("menu"));

  // ---- language switch keeps your place -------------------------------------

  // Step and section ids are the same in both languages, so carrying the hash
  // across lands the reader on the step they were reading.
  document.querySelectorAll("a[hreflang]").forEach(function (a) {
    a.addEventListener("click", function () {
      if (location.hash) a.href = a.href.split("#")[0] + location.hash;
    });
  });

  // ---- copy buttons ---------------------------------------------------------

  document.querySelectorAll(".term").forEach(function (term) {
    var btn = term.querySelector(".copy");
    var pre = term.querySelector("pre");
    if (!btn || !pre || !navigator.clipboard) { if (btn) btn.hidden = true; return; }
    var label = btn.querySelector("span");
    var idle = label.textContent;
    btn.addEventListener("click", function () {
      // Prompts and trailing comments are for reading, not for pasting.
      var copy = pre.cloneNode(true);
      copy.querySelectorAll(".p, .c").forEach(function (n) { n.remove(); });
      var text = copy.textContent.split("\n").map(function (l) { return l.trimEnd(); }).join("\n").trim();
      navigator.clipboard.writeText(text).then(function () {
        label.textContent = btn.dataset.done || "Copied";
        setTimeout(function () { label.textContent = idle; }, 1600);
      });
    });
  });

  // ---- guide paging ---------------------------------------------------------

  var steps = Array.prototype.slice.call(document.querySelectorAll(".step"));
  if (!steps.length) return;

  var side = document.getElementById("steps");
  var stepBtn = document.querySelector("[data-steps-toggle]");
  var pager = document.querySelector(".pager");
  var rail = document.querySelector(".rail [data-rail]");
  toggler(stepBtn, side);

  function stepFor(id) {
    if (!id) return steps[0];
    var el = document.getElementById(id);
    if (!el) return steps[0];
    return el.classList.contains("step") ? el : el.closest(".step") || steps[0];
  }

  function pad(n) { return (n < 10 ? "0" : "") + n; }

  function link(step, cls, label) {
    var i = steps.indexOf(step);
    var a = document.createElement("a");
    a.className = cls;
    a.href = "#" + step.id;
    var l = document.createElement("span");
    l.className = "lbl";
    l.textContent = label;
    var b = document.createElement("b");
    b.textContent = pad(i + 1) + " · " + step.dataset.title;
    a.append(l, b);
    return a;
  }

  var spy = null;

  function show(id, scroll) {
    var step = stepFor(id);
    var i = steps.indexOf(step);

    steps.forEach(function (s) { s.classList.toggle("on", s === step); });
    side.querySelectorAll("a.s").forEach(function (a) {
      if (a.getAttribute("href") === "#" + step.id) a.setAttribute("aria-current", "step");
      else a.removeAttribute("aria-current");
    });
    side.classList.remove("open");
    if (stepBtn) {
      stepBtn.setAttribute("aria-expanded", "false");
      stepBtn.querySelector(".mono").textContent = pad(i + 1) + " / " + pad(steps.length);
      stepBtn.querySelector(".t").textContent = step.dataset.title;
    }

    pager.replaceChildren();
    if (i > 0) pager.append(link(steps[i - 1], "prev", pager.dataset.prev));
    if (i < steps.length - 1) pager.append(link(steps[i + 1], "next", pager.dataset.next));

    // "On this page" — the step's own h2s.
    rail.replaceChildren();
    var heads = step.querySelectorAll("h2[id]");
    heads.forEach(function (h) {
      var a = document.createElement("a");
      a.href = "#" + h.id;
      a.textContent = h.textContent;
      rail.append(a);
    });
    if (spy) spy.disconnect();
    if ("IntersectionObserver" in window) {
      spy = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (!e.isIntersecting) return;
          rail.querySelectorAll("a").forEach(function (a) {
            a.setAttribute("aria-current", String(a.getAttribute("href") === "#" + e.target.id));
          });
        });
      }, { rootMargin: "-90px 0px -70% 0px" });
      heads.forEach(function (h) { spy.observe(h); });
    }

    document.title = step.dataset.title + " · " + document.body.dataset.guide;

    if (scroll) {
      var target = id && document.getElementById(id);
      if (target && target !== step) target.scrollIntoView();
      else window.scrollTo(0, 0);
    }
  }

  window.addEventListener("hashchange", function () { show(location.hash.slice(1), true); });
  show(location.hash.slice(1), false);
  // A link to a step needs nothing more: the browser's own jump lands on it,
  // and .step's scroll-margin-top keeps the step menu above it in view. A link
  // to a heading inside a step does: when the browser first looked for it, its
  // step was still hidden, so there was nothing to jump to. Once the page has
  // loaded, scroll to it ourselves — after the browser's own attempt, hence the
  // timeout rather than calling it straight from the handler.
  var first = location.hash && document.getElementById(location.hash.slice(1));
  if (first && !first.classList.contains("step")) {
    window.addEventListener("load", function () {
      setTimeout(function () { first.scrollIntoView(); }, 0);
    });
  }
})();
