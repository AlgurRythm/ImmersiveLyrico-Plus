// Shared setup for every page. Display, customization and layout are saved in this browser.
window.BL = (function () {
  const KEY = "bl-settings";

  const DEFAULTS = {
    highlight: "wipe",        // "wipe" = colour sweeps across the line (per word when word timing is on); "line" = whole line at once; "smooth" = wipe with a glow that follows the words
    smoothLightColor: "",
    smoothLightMin: 0.8,      // SmoothLight: only words that take at least this many seconds glow     // colour of the SmoothLight glow; empty = the accent colour
    lyricSide: "left",        // where the lyrics sit: left, center or right
    currentSide: "left",      // where the line being sung sits: left, center or right
    lyricSize: 100,           // percent
    lyricPosition: 45,        // where the current line sits: 0 = top, 100 = bottom
    blur: 50,                 // blur at the top and bottom of the lyrics: 0 = off, 100 = strongest
    expressive: true,         // the current line is a little larger
    lyricStyle: "classic",    // classic, expressive (bigger, shifted current line), colourful (album colours) or spring (bouncy scroll)
    currentSize: 115,         // size of the current line, percent (used when expressive is on)
    lineGap: 14,              // space between lines, pixels
    showLyrics: true,         // false = the album fills the player and no lyrics are shown
    glow: false,              // the current line glows
    smooth: true,             // the lyrics glide between lines instead of jumping
    sideWidth: 38,            // width of the album column, percent of the window
    backdrop: "off",          // off, blur (blurred album art behind the player) or dim (album art, darkened)
    backdropStrength: 100,    // how strong the album background is, percent (100 = full colour)
    backdropBlur: 80,         // background blur: 0 = sharp, 100 = strongest (50 px)
    dimBackground: false,     // dim the background behind the lyrics and album
    dimAmount: 50,            // how dark the dim is, percent
    albumVideo: false,        // the music video takes the album picture's place
    vinyl: false,             // the album picture spins like a record
    videoAuto: true,          // pick the video closest in length automatically
    videoTolerance: 8,        // seconds a video may differ from the song and still match
    videoQuality: 360,        // the video's height in pixels: 240, 360, 480 or 720
    videoSize: 100,           // the video picture's size in percent inside its box
    videoCaptions: false,     // show the song's captions on the video
    videoGlowOn: false,       // the glow colour tints the background and video only when this is on
    videoGlowColor: "",       // tint for the glow behind the video; empty = the album's own colours
    theme: "mocha",           // mocha, light or black
    colors: { accent: null, lyricActive: null, lyricIdle: null, background: null },   // null = theme default
    fonts: { ui: "Segoe UI", lyrics: "Segoe UI" },
    albumQuality: "360p",     // old setting, kept for older saved settings
    albumPx: 360,             // album art size in pixels: 16 (smallest, like an .ico file) up to 1080; 0 = original
    syncSeconds: 0.5,         // how often the page reads the player, 0.5 to 30 seconds
    resyncState: true,        // at each read, take play or pause from the player
    showSyncBar: false,       // show a bar that fills up to the next read
    showPlaylistBtn: true,    // the playlist button beside the three dots
    lyricsScroll: false,      // allow scrolling the lyrics by hand (a Sync button brings them back)
    seekOnLyricClick: true,   // clicking a lyric line moves the timeline there (off while scrolling is on)
    musicScale: 100,          // size of the silence indicator (the note and bar), percent
    musicColor: "",           // colour of the note in the silence indicator; empty = the accent colour
    musicNoteSize: 100,       // size of the note, percent
    musicBarHeight: 100,      // thickness of the bar, percent
    musicBarLength: 60,       // length of the bar, percent of the lyric width
    musicBarColor: "",        // colour of the bar; empty = the accent colour
    layout: {                 // where each part of the player sits: moved by x, y pixels and scaled by s
      art: { x: 0, y: 0, s: 1 },
      info: { x: 0, y: 0, s: 1 },
      controls: { x: 0, y: 0, s: 1 },
    },
  };

  const THEMES = {
    mocha: { bg: "#181825", panel: "#1e1e2e", fg: "#cdd6f4", muted: "#6c7086", dim: "#7f849c",
             accent: "#7dd3fc", button: "#313244", onAccent: "#11111b",
             lyricActive: "#ffffff", lyricIdle: "#7f849c" },
    light: { bg: "#f5f5f8", panel: "#ffffff", fg: "#1e1e2e", muted: "#6c6f85", dim: "#9ca0b0",
             accent: "#1e66f5", button: "#e6e9ef", onAccent: "#ffffff",
             lyricActive: "#11111b", lyricIdle: "#9ca0b0" },
    black: { bg: "#000000", panel: "#0d0d0d", fg: "#f2f2f2", muted: "#777777", dim: "#666666",
             accent: "#ffd54f", button: "#1c1c1c", onAccent: "#000000",
             lyricActive: "#ffffff", lyricIdle: "#666666" },
  };

  // Album quality: the size the album art is shown at (0 = the picture's own size).
  const ALBUM_SIZES = { "240p": 240, "360p": 360, "480p": 480, "720p": 720, "original": 0 };

  // Fonts offered. A font is used only if it is installed on this PC; otherwise the browser falls back.
  const FONT_CHOICES = ["Segoe UI", "Segoe UI Semibold", "Segoe UI Light", "Arial", "Calibri",
                        "Verdana", "Tahoma", "Trebuchet MS", "Georgia", "Cambria", "Bahnschrift",
                        "Candara", "Corbel"];

  let cache = null;

  function copyLayout(layout) {
    const out = {};
    for (const key of Object.keys(DEFAULTS.layout)) {
      out[key] = Object.assign({}, DEFAULTS.layout[key], (layout && layout[key]) || {});
    }
    return out;
  }

  function merged(raw) {
    const s = Object.assign({}, DEFAULTS, raw || {});
    s.colors = Object.assign({}, DEFAULTS.colors, (raw && raw.colors) || {});
    s.fonts = Object.assign({}, DEFAULTS.fonts, (raw && raw.fonts) || {});
    s.layout = copyLayout(raw && raw.layout);
    return s;
  }

  function load() {
    if (!cache) {
      try {
        cache = merged(JSON.parse(localStorage.getItem(KEY) || "{}"));
      } catch (e) {
        cache = merged({});
      }
    }
    return cache;
  }

  // The colours in effect: the theme, with any custom colour on top.
  function currentColors() {
    const s = load();
    const values = Object.assign({}, THEMES[s.theme] || THEMES.mocha);
    if (s.colors.accent) values.accent = s.colors.accent;
    if (s.colors.lyricActive) values.lyricActive = s.colors.lyricActive;
    if (s.colors.lyricIdle) values.lyricIdle = s.colors.lyricIdle;
    if (s.colors.background) values.bg = s.colors.background;
    return values;
  }

  function apply() {
    const s = load();
    const root = document.documentElement;
    const c = currentColors();
    const vars = {
      "--bg": c.bg, "--panel": c.panel, "--fg": c.fg, "--muted": c.muted, "--dim": c.dim,
      "--accent": c.accent, "--button": c.button, "--on-accent": c.onAccent,
      "--lyric-active": c.lyricActive, "--lyric-idle": c.lyricIdle,
    };
    for (const name in vars) root.style.setProperty(name, vars[name]);
    root.style.setProperty("--font-ui", `"${s.fonts.ui}", system-ui, sans-serif`);
    root.style.setProperty("--font-lyrics", `"${s.fonts.lyrics}", system-ui, sans-serif`);
    root.style.setProperty("--lyric-scale", s.lyricSize / 100);
    root.style.setProperty("--side-w", s.sideWidth + "%");
    root.style.setProperty("--line-gap", s.lineGap + "px");
    root.style.setProperty("--bd-op", (s.backdropStrength / 100).toFixed(2));
    root.style.setProperty("--current-scale", s.expressive ? s.currentSize / 100 : 1);
    root.style.setProperty("--smooth-glow", s.smoothLightColor || c.accent);
  }

  // Read the settings again from storage (they may have changed on another page).
  function fresh() {
    cache = null;
    apply();
    return load();
  }

  function save(next) {
    cache = merged(next);
    try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) { /* storage full or blocked */ }
    apply();
    return cache;
  }

  function reset() {
    return save({});
  }

  function resetLayout() {
    return save(Object.assign({}, load(), { layout: copyLayout(null) }));
  }

  // Export every saved setting, including the layout, as JSON text.
  function exportText() {
    return JSON.stringify(load(), null, 2);
  }

  // Import settings from JSON text. Throws if the text is not a settings object.
  function importText(text) {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("That file is not a settings file.");
    }
    return save(data);
  }

  // Blur for a line at height y in a panel of height h. Strongest at the top and bottom edges,
  // none in the middle. blurPercent is the Blur setting (0 to 100).
  function edgeBlur(y, h, blurPercent, bandShare) {
    const max = (blurPercent / 100) * 10;          // pixels at the very edge
    if (max <= 0 || !h) return 0;
    const band = h * (bandShare > 0 ? bandShare : 0.2);   // bandShare: the blur height, 0.05 to 0.4
    const top = Math.min(Math.max((band - y) / band, 0), 1);
    const bottom = Math.min(Math.max((y - (h - band)) / band, 0), 1);
    const x = Math.max(top, bottom);
    return max * x * x * (3 - 2 * x);
  }

  // SmoothLight. The glow is a colour gradient inside the letters (background-clip: text), so it
  // never spills outside them. k is the glow amount (0 to 1); p is how far the word is sung.
  function hexMix(a, b, t) {
    const re = /^#[0-9a-f]{6}$/i;
    if (!re.test(a) || !re.test(b)) return a;
    const pa = [1, 3, 5].map(i => parseInt(a.substr(i, 2), 16));
    const pb = [1, 3, 5].map(i => parseInt(b.substr(i, 2), 16));
    return "#" + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("");
  }

  // The sung part is tinted a little toward the glow colour; the edge where the word is being drawn
  // is brightest; the part not sung yet is the waiting colour.
  function smoothWipe(el, p, k, glow, active, idle) {
    const P = (Math.max(0, Math.min(1, p)) * 100).toFixed(1);
    const E = Math.min(100, Number(P) + 12).toFixed(1);
    const sung = hexMix(active, glow, 0.5 * k);
    const edge = hexMix(active, glow, k);
    el.style.backgroundImage = `linear-gradient(90deg, ${sung} ${P}%, ${edge} ${P}%, ${idle} ${E}%)`;
    el.style.webkitBackgroundClip = "text";
    el.style.backgroundClip = "text";
    el.style.color = "transparent";
    el.style.webkitTextFillColor = "transparent";
    el._p = "smooth";
  }

  function clearSmoothWipe(el) {
    if (!el || !el._p) return;
    el._p = null;
    el.style.backgroundImage = "";
    el.style.webkitBackgroundClip = "";
    el.style.backgroundClip = "";
    el.style.color = "";
    el.style.webkitTextFillColor = "";
  }

  function artSize() {
    const v = Number(load().albumPx);
    if (v === 0) return 0;
    return Math.max(16, Math.min(isFinite(v) && v > 0 ? v : 360, 1080));
  }

  function markCurrentNav() {
    const here = location.pathname.split("/").pop() || "index.html";
    document.querySelectorAll("nav a").forEach(a => {
      if (a.getAttribute("href") === here) a.classList.add("current");
    });
  }

  // Imported fonts: the bridge keeps them in the "font" folder and lists them at /api/fonts.
  // Each one is loaded into the page under the name "Imported: <file name without extension>".
  const importedNames = [];

  function fontNameFor(file) {
    return "Imported: " + file.replace(/\.[^.]+$/, "");
  }

  function registerFonts() {
    fetch("/api/fonts", { cache: "no-store" })
      .then(r => r.json())
      .then(files => (files || []).forEach(file => {
        const name = fontNameFor(file);
        if (importedNames.indexOf(name) >= 0) return;
        importedNames.push(name);
        try {
          new FontFace(name, `url(/font/${encodeURIComponent(file)})`).load()
            .then(face => document.fonts.add(face))
            .catch(() => { /* unreadable file: the browser falls back */ });
        } catch (e) { /* browser does not support FontFace */ }
      }))
      .catch(() => { /* no bridge (opened as a file): no imported fonts */ });
  }

  apply();
  registerFonts();
  document.addEventListener("DOMContentLoaded", markCurrentNav);
  return {
    DEFAULTS, THEMES, ALBUM_SIZES, FONT_CHOICES,
    load, fresh, save, reset, resetLayout, exportText, importText,
    apply, artSize, currentColors, edgeBlur, smoothWipe, clearSmoothWipe,
    registerFonts, fontNameFor, importedNames,
  };
})();
