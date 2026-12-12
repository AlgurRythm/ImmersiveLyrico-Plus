// The "?" button in the bottom right: opens a panel above it with the tools moved out of the
// three-dot menu (info, console, lyric import and export, video and artwork search).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  function show(open) {
    const menu = $("help-menu");
    if (open) {
      menu.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => menu.classList.add("open")));
    } else {
      menu.classList.remove("open");
      setTimeout(() => { if (!menu.classList.contains("open")) menu.hidden = true; }, 220);
    }
  }
  document.addEventListener("DOMContentLoaded", () => {
    const btn = $("help-btn"), menu = $("help-menu");
    btn.addEventListener("click", e => {
      e.stopPropagation();
      show(!menu.classList.contains("open"));
    });
    menu.addEventListener("click", e => {
      if (e.target.closest("button")) show(false);
    });
    document.addEventListener("click", e => {
      if (menu.classList.contains("open") && !menu.contains(e.target) && e.target !== btn) show(false);
    });
  });
})();
