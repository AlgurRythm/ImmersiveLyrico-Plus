// Player part 1: setup, lyric drawing, lyric layout, timeline, artwork search and offsets. Load after player-data.js.
"use strict";

  const D = window.BLData;
  const $ = (id) => document.getElementById(id);

  // The desktop look (config.py and Song.py):
  //   lyric font 13pt bold (about 17px), active line 16pt (about 21px),
  //   lines 44px apart at reference size, Expressive makes the current line 10% bigger.
  const BASE_LYRIC_PX = 17;
  const ACTIVE_GROWTH = 0.25;
  const EXPRESSIVE_BOOST = 0.10;
  const EXPRESSIVE_STYLE_BOOST = 0.30;  // the Expressive lyric style grows the current line more
  const LINE_SPACING_PX = 44;
  const LINE_LEFT_PX = 6;
  const LINE_RIGHT_PX = 24;
  const MIN_SCALE = 0.5;            // Adaptive Lyric Size never shrinks a line below this
  const MIN_SCALE_CUTOFF = 0.35;    // LyricsCutOff allows smaller lines so long ones stay on one row
  const SECOND_SCALE = 0.8;
  const SECOND_OPEN_LEAD = 0.3;
  const SECOND_OPEN_SECONDS = 0.35;
  const SECOND_CLOSE_SECONDS = 0.4;
  const SECOND_START = 0.3;
  const SECOND_DROP = 0.62;
  const SECOND_PUSH = 0.5;
  const IDLE_LYRIC = "#808080";     // the desktop's grey for lines that are not being sung
  const SNAP_PX = 6;
  const SCROLL_LINES_PER_SECOND = 3;   // the lyrics move at this steady speed toward the current line
  let frameDt = 0;                     // seconds since the last frame
  const OUTLINE = "drop-shadow(1.5px 0 0 var(--outline-color)) drop-shadow(-1.5px 0 0 var(--outline-color)) " +
                  "drop-shadow(0 1.5px 0 var(--outline-color)) drop-shadow(0 -1.5px 0 var(--outline-color))";
  const EDGE_MIN_GAP = 0.2;

  const ELEMENT_EL = {
    art: "part-art", title: "title", artist: "artist",
    timeline: "part-timeline", play: "play", menu: "menu-btn",
  };

  const FONT_CHOICES = {
    title: ["Bahnschrift", "Segoe UI", "Segoe UI Semibold", "Segoe UI Black", "Arial", "Calibri", "Verdana", "Georgia"],
    lyrics: ["Segoe UI", "Segoe UI Semibold", "Segoe UI Light", "Arial", "Calibri", "Verdana",
             "Tahoma", "Georgia", "Bahnschrift"],
    active: ["Segoe UI Black", "Segoe UI Semibold", "Segoe UI", "Arial Black", "Arial", "Calibri",
             "Verdana", "Georgia"],
    system: ["Segoe UI", "Arial", "Calibri", "Tahoma", "Verdana", "Bahnschrift"],
  };
  const FONT_FALLBACK = '"Segoe UI", system-ui, sans-serif';

  const EDITOR_CSS = `
    #ed-box { position: fixed; z-index: 30; display: none; pointer-events: none;
              border: 2px solid var(--accent); border-radius: 10px; }
    #ed-box .h { position: absolute; background: var(--accent); pointer-events: auto; }
    #ed-box .rot { left: 50%; top: -30px; width: 16px; height: 16px; margin-left: -8px;
                   border-radius: 50%; cursor: grab; }
    #ed-box .scale { right: -9px; bottom: -9px; width: 14px; height: 14px; border-radius: 4px;
                     cursor: nwse-resize; }
    .ed-guide { position: fixed; z-index: 29; background: var(--accent); pointer-events: none; display: none; }
    .ed-grip { position: fixed; z-index: 28; width: 6px; background: var(--accent); border-radius: 3px;
               cursor: ew-resize; display: none; }
    .ed-anchor { position: fixed; z-index: 28; height: 3px; background: var(--accent);
                 cursor: ns-resize; display: none; }
    .ed-anchor span { position: absolute; right: 12px; top: -26px; font-size: 12px; white-space: nowrap;
                      background: var(--panel); color: var(--accent); padding: 2px 8px; border-radius: 6px; }
    #ed-presets { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 27;
                  display: none; gap: 8px; padding: 8px; background: var(--panel); border-radius: 14px;
                  box-shadow: 0 8px 30px rgba(0, 0, 0, .4); }
    #ed-presets button { font: inherit; font-size: 13px; cursor: pointer; border: 0; border-radius: 8px;
                         background: var(--button); color: var(--fg); padding: 8px 12px; }
    #ed-presets button:hover { filter: brightness(1.2); }

    /* Lyrics look like the desktop app: solid grey lines with a black outline, white when sung. */
    #list .line { text-shadow: none; opacity: 1; color: var(--lyric-idle-color, #808080); letter-spacing: normal; font-weight: 700; font-family: var(--lyric-font); }
    #list .line.past { color: var(--lyric-idle-color, #808080); opacity: 1; }
    #list .line.active { color: var(--lyric-active-color, #ffffff); opacity: 1; font-family: var(--current-font); font-weight: 700; }
    #list .line.sub { color: var(--lyric-idle-color, #808080); font-family: var(--lyric-font); }
    #list .line.sub.lit { color: var(--lyric-active-color, #ffffff); }
    #title, #artist { paint-order: stroke fill; -webkit-text-stroke: 2px var(--outline-color, #000); }
  `;

  const view = {
    model: null,
    lineEls: [],
    subEls: [],
    gapEls: [],
    active: -1,
    cur: 0,
    room: 0,
    editing: false,
    sel: null,
    drag: null,
    guides: [],
    playIcon: null,
    menuOpen: false,
    measure: null,
    ov: null,
    shownNow: "",
    shownTotal: "",
    style: null,
    theme: null,
    themeToken: 0,
  };

  // ---------- Small helpers ----------
  function clamp(v, lo, hi) {
    if (lo === undefined) lo = 0;
    if (hi === undefined) hi = 1;
    return Math.min(hi, Math.max(lo, v));
  }

  function ease(t) {
    t = clamp(t);
    return t * t * (3 - 2 * t);
  }

  function sceneScale() {
    const w = window.innerWidth || 860;
    const h = window.innerHeight || 640;
    return clamp(Math.min(w / 860, h / 640), 0.6, 2.2);
  }

  function setStatus(text) {
    const el = $("status");
    el.textContent = text || "";
    el.style.display = text ? "flex" : "none";
  }

  function setShown(el, on) {
    if (el._shown === on) return;
    el._shown = on;
    el.style.display = on ? "flex" : "none";
  }

  // ---------- Fonts and colours ----------
  function fontChoice(category, name) {
    if (name && name.indexOf("Imported: ") === 0) return name;   // imported font files, loaded by common.js
    return FONT_CHOICES[category].indexOf(name) >= 0 ? name : FONT_CHOICES[category][0];
  }

  function fontStack(name) {
    return `"${name}", ${FONT_FALLBACK}`;
  }

  function applyFonts() {
    const fonts = D.setting("fonts", {});
    const root = document.documentElement.style;
    root.setProperty("--font-ui", fontStack(fontChoice("system", fonts.ui || "Segoe UI")));
    root.setProperty("--font-lyrics", fontStack(fontChoice("lyrics", fonts.lyrics || "Segoe UI")));
    root.setProperty("--font-title", fontStack(fontChoice("title", fonts.title || "Bahnschrift")));
    root.setProperty("--font-active", fontStack(fontChoice("active", fonts.active || fonts.lyrics || "Segoe UI")));
    $("title").style.fontFamily = "var(--font-title)";
    root.setProperty("--font-artist", fontStack(fontChoice("system", fonts.artist || "Segoe UI")));
    $("artist").style.fontFamily = "var(--font-artist)";
  }

  function applyColours() {
    const colours = D.setting("colors", {});
    document.documentElement.style.setProperty("--outline-color", colours.shadow || "#000000");
  }

  // ---------- Track, art and backdrop ----------
  function artUrl(size, kind) {
    const e = D.embeddedId && D.embeddedId();
    return `/api/art?size=${size}&k=${D.artKeyNow()}` + (kind ? `&kind=${kind}` : "")
      + (e ? `&e=${encodeURIComponent(e)}` : "");
  }

  // Background blur from Settings: 0 is sharp (and the picture is not enlarged), 100 is 50 px.
  function applyBlurVars(el) {
    const pct = Math.max(0, Math.min(100, Number(D.setting("backdropBlur", 80)) || 0));
    el.style.setProperty("--bd-blur", (pct * 0.5).toFixed(1) + "px");
    el.style.setProperty("--bd-scale", pct > 0 ? "1.2" : "1");
  }

  // The glow colour tints the whole background behind the player, not only the album column.
  // The tint colour: the glow colour only when its own toggle is on. Otherwise no tint at all,
  // whatever colour is stored.
  function glowTint() {
    return D.setting("videoGlowOn", false) ? (D.setting("videoGlowColor", "") || "") : "";
  }

  function applyBackdropGlow(el) {
    const glow = glowTint();
    el.style.backgroundColor = glow;
    el.style.backgroundBlendMode = glow ? "color" : "";
  }

  // Waits until an image can be loaded, then calls done(). While stillWanted() is true it keeps
  // trying, slowly, so artwork the bridge is still searching for appears without a reload.
  function whenReady(url, done, stillWanted) {
    let tries = 0;
    const attempt = () => {
      if (!stillWanted()) return;
      const probe = new Image();
      probe.onload = () => { if (stillWanted()) done(); };
      probe.onerror = () => {
        tries += 1;
        setTimeout(attempt, Math.min(10000, 1000 + tries * 700));
      };
      probe.src = url;
    };
    attempt();
  }

  let bgWantUrl = null;    // the background picture that should be showing now
  let bgShownUrl = null;   // the background picture that is showing

  function applyBackdrop(url) {
    const el = $("backdrop");
    if (!el) return;
    if (!D.currentTrack()) {
      // Nothing playing: the placeholder background shows, sharp and as designed.
      bgWantUrl = null;
      bgShownUrl = null;
      el.hidden = false;
      el.className = "backdrop";
      el.style.backgroundImage = 'url("Placeholder-BG.png")';
      el.style.backgroundColor = "";             // clear any tint
      el.style.backgroundBlendMode = "";         // clear any tint
      el.style.removeProperty("--bd-blur");
      el.style.removeProperty("--bd-scale");
      return;
    }
    const mode = D.setting("backdrop", "off");
    if (mode === "video") {
      bgWantUrl = null;
      el.className = "backdrop video";
      applyBlurVars(el);
      el.style.backgroundImage = "";
      el.hidden = !bgVideo;
      return;
    }
    if (mode === "off" || !url) {
      bgWantUrl = null;
      el.hidden = true;
      el.style.backgroundImage = "";
      return;
    }
    el.hidden = false;
    el.className = "backdrop " + (mode === "dim" ? "dim" : "blur");
    applyBlurVars(el);
    applyBackdropGlow(el);                       // tint the whole background
    el.style.setProperty("--bd-op", (Number(D.setting("backdropStrength", 60)) / 100).toFixed(2));
    if (url === bgShownUrl) {
      el.style.backgroundImage = `url("${url}")`;
      return;
    }
    bgWantUrl = url;
    // Show the album picture at once as a stand-in; the background picture replaces it when it is ready.
    el.style.backgroundImage = `url("${$("art").getAttribute("src") || "Placeholder-Album.png"}")`;
    whenReady(url,
      () => {
        bgShownUrl = url;
        el.style.backgroundImage = `url("${url}")`;
      },
      () => bgWantUrl === url && !!D.currentTrack());
  }

  // The last album picture is kept in this browser (one song only), so it shows at once next time.
  const ART_CACHE_KEY = "bl-art-cache";

  function cachedArt(trackId) {
    try {
      const c = JSON.parse(localStorage.getItem(ART_CACHE_KEY) || "null");
      return c && c.id === trackId ? c.data : null;
    } catch (e) {
      return null;
    }
  }

  function cacheArt(trackId, img) {
    try {
      if (!img.naturalWidth) return;
      const scale = Math.min(1, 360 / img.naturalWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      localStorage.setItem(ART_CACHE_KEY, JSON.stringify({ id: trackId, data: canvas.toDataURL("image/jpeg", 0.85) }));
    } catch (e) { /* storage full or canvas blocked: no cache */ }
  }

  function renderTrack(track) {
    if (!track) {
      $("title").textContent = "Nothing playing";
      $("artist").textContent = "Play something in Spotify, YouTube or YouTube Music";
      $("play").disabled = true;
      $("m-refresh").disabled = true;
      $("m-search").disabled = true;
      $("m-video-search").disabled = true;
      $("m-offset").disabled = true;
      $("m-art").disabled = true;
      $("art").onerror = null;
      $("art").src = "Placeholder-Album.png";
      applyBackdrop(null);
      refreshVideos();
      return;
    }
    $("title").textContent = track.title || "Unknown title";
    $("artist").textContent = track.artist || "";
    $("play").disabled = false;
    $("m-refresh").disabled = false;
    $("m-search").disabled = false;
    $("m-video-search").disabled = false;
    $("m-offset").disabled = false;
    $("m-art").disabled = false;
    const img = $("art");
    const size = window.BL && BL.artSize ? BL.artSize() : 360;
    const key = D.artKeyNow();
    img.onerror = null;
    img.src = cachedArt(track.id) || "Placeholder-Album.png";   // last picture for this song, or the placeholder
    whenReady(artUrl(size),
      () => {
        if (D.artKeyNow() !== key) return;
        img.src = artUrl(size);
        const fresh = new Image();
        fresh.onload = () => cacheArt(track.id, fresh);
        fresh.src = artUrl(size);
        // The background is still waiting: let it use this picture until its own one is ready.
        if (bgWantUrl && bgShownUrl !== bgWantUrl) $("backdrop").style.backgroundImage = `url("${artUrl(size)}")`;
      },
      () => D.artKeyNow() === key && !!D.currentTrack());
    applyBackdrop(artUrl(640, "bg"));
    refreshTheme();
    refreshVideos();
  }

  // ---------- Lyric style (set on the settings page, Look tab) ----------

  const STYLE_KEY = "bl-lyric-style";
  const STYLE_DEFAULTS = {
    lyricFont: "Segoe UI", currentFont: "Segoe UI",
    lyricMode: "default", lyricColor: "#808080",
    currentMode: "default", currentColor: "#ffffff",
  };

  function readStyle() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STYLE_KEY) || "{}") || {}; } catch (e) { saved = {}; }
    return Object.assign({}, STYLE_DEFAULTS, saved);
  }

  function mixHex(a, b, t) {
    const pa = [1, 3, 5].map((i) => parseInt(a.substr(i, 2), 16));
    const pb = [1, 3, 5].map((i) => parseInt(b.substr(i, 2), 16));
    return "#" + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("");
  }

  // The most vivid colour in the album art (Theme mode).
  function themeFromImage(img) {
    try {
      const c = document.createElement("canvas");
      c.width = 32;
      c.height = 32;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0, 32, 32);
      const data = g.getImageData(0, 0, 32, 32).data;
      let best = null, bestScore = -1;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], gr = data[i + 1], b = data[i + 2];
        const max = Math.max(r, gr, b), min = Math.min(r, gr, b);
        const sat = max ? (max - min) / max : 0;
        const val = max / 255;
        if (sat < 0.25 || val < 0.35) continue;
        const score = sat * val;
        if (score > bestScore) {
          bestScore = score;
          best = [r, gr, b];
        }
      }
      if (!best) return "#7dd3fc";
      return "#" + best.map((v) => v.toString(16).padStart(2, "0")).join("");
    } catch (e) {
      return "#7dd3fc";
    }
  }

  function applyStyle() {
    const s = view.style || STYLE_DEFAULTS;
    const root = document.documentElement.style;
    root.setProperty("--lyric-font", fontStack(fontChoice("lyrics", s.lyricFont)));
    root.setProperty("--current-font", fontStack(fontChoice("active", s.currentFont)));
    const accent = view.theme || "#7dd3fc";
    const colourful = BLStyles.get(D.setting("lyricStyle", "classic")).albumColours;
    let idle = "#808080";
    if (s.lyricMode === "custom" && !colourful) idle = s.lyricColor;
    else if (colourful || s.lyricMode === "theme") idle = mixHex(accent, "#808080", 0.5);
    let active = "#ffffff";
    if (s.currentMode === "custom" && !colourful) active = s.currentColor;
    else if (colourful || s.currentMode === "theme") active = accent;
    root.setProperty("--lyric-idle-color", idle);
    root.setProperty("--lyric-active-color", active);
  }

  function refreshTheme() {
    const token = ++view.themeToken;
    const style = view.style || STYLE_DEFAULTS;
    const needed = style.lyricMode === "theme" || style.currentMode === "theme"
      || BLStyles.get(D.setting("lyricStyle", "classic")).albumColours;
    if (!D.currentTrack() || !needed) {
      view.theme = null;
      applyStyle();
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (token !== view.themeToken) return;
      view.theme = themeFromImage(img);
      applyStyle();
    };
    img.onerror = () => {
      if (token !== view.themeToken) return;
      view.theme = null;
      applyStyle();
    };
    img.src = artUrl(64);
  }

  // ---------- Status line ----------
  function refreshStatus() {
    if (D.isOffline()) {
      setStatus("Bridge not running. Start bridge.py, then reload this page.");
      return;
    }
    if (!D.currentTrack()) {
      setStatus("Waiting for ImmersiveLyrico+...");
      return;
    }
    const m = view.model;
    setStatus(m && m.status !== "found" ? m.note : "");
  }

  // How far a line is into the blurred top or bottom edge: 0 in the middle, 1 at the edge.
  // Lines there shrink as well as blur, matching the blur band in common.js.
  function edgeShrink(y, h, blurPercent, bandShare) {
    const band = h * (bandShare > 0 ? bandShare : 0.2);
    if (!h || band <= 0) return 1;
    const top = clamp((band - y) / band);
    const bottom = clamp((y - (h - band)) / band);
    return 1 - 0.3 * Math.max(top, bottom) * (clamp(blurPercent / 100, 0, 1));
  }

  // ---------- Measuring and sizing ----------
  // Widths are cached by text, font and size. The size is rounded to 0.1 px for the key and for
  // the measurement, so a size that drifts a tiny amount each frame reuses the same entry.
  const WIDTH_CACHE_MAX = 5000;
  const widthCache = new Map();

  function textWidth(text, px, family, weight) {
    const w = weight || 700;
    const size = Math.round(px * 10) / 10;
    const key = w + "|" + size + "|" + family + "|" + text;
    const hit = widthCache.get(key);
    if (hit !== undefined) return hit;
    if (!view.measure) view.measure = document.createElement("canvas").getContext("2d");
    view.measure.font = `${w} ${size}px ${family}`;
    const width = view.measure.measureText(text).width;
    if (widthCache.size >= WIDTH_CACHE_MAX) widthCache.clear();
    widthCache.set(key, width);
    return width;
  }

  function metrics() {
    const scale = sceneScale();
    const cutOff = !!D.setting("lyricsCutOff", false);
    const sizePct = Number(D.setting("lyricSize", 100)) || 100;
    const list = $("list");
    const first = view.lineEls[0] || list;
    return {
      scale,
      px: BASE_LYRIC_PX * scale * sizePct / 100,
      sp: LINE_SPACING_PX * scale,
      avail: Math.max(0, view.availPx != null ? view.availPx : list.clientWidth),
      minScale: cutOff ? MIN_SCALE_CUTOFF : MIN_SCALE,
      family: fontStack(fontChoice("lyrics", view.style.lyricFont)),
      activeFamily: fontStack(fontChoice("active", view.style.currentFont)),
    };
  }

  function applyInset() {
    const scale = sceneScale();
    const list = $("list");
    list.style.left = (LINE_LEFT_PX * scale) + "px";
    list.style.right = (LINE_RIGHT_PX * scale) + "px";
  }

  // Size of a line at emphasis e (0 far from the current line, 1 on it): the desktop font morph,
  // then Expressive, then shrunk to fit the panel on one row.
  function lineSize(text, e, m, boost) {
    const px = m.px * (1 + ACTIVE_GROWTH * e) * (1 + boost * e);
    const width = e > 0.5
      ? textWidth(text || " ", px, m.activeFamily, 700)
      : textWidth(text || " ", px, m.family, 700);
    const fit = width <= m.avail || m.avail <= 0 ? 1 : Math.max(m.minScale, m.avail / width);
    return px * fit;
  }

  function subSize(text, open, m) {
    const px = m.px * SECOND_SCALE * (0.6 + 0.4 * open);
    const width = textWidth(text, px, m.family);
    const fit = width <= m.avail || m.avail <= 0 ? 1 : Math.max(m.minScale, m.avail / width);
    return px * fit;
  }

  // Where a line sits across the panel: left, center or right.
  function sideJustify(side) {
    return side === "center" ? "center" : side === "right" ? "flex-end" : "flex-start";
  }

  // ---------- Wipe: the sung part of a line is white ----------
  function setWipe(span, frac) {
    const p = (clamp(frac) * 100).toFixed(1) + "%";
    if (span._p === p) return;
    span._p = p;
    span.style.backgroundImage =
      `linear-gradient(90deg, var(--lyric-active-color) ${p}, var(--lyric-idle-color) ${p})`;
    span.style.webkitBackgroundClip = "text";
    span.style.backgroundClip = "text";
    span.style.color = "transparent";
    span.style.webkitTextFillColor = "transparent";
  }

  function clearWipe(span) {
    if (!span || !span._p) return;
    span._p = null;
    span.style.backgroundImage = "";
    span.style.webkitBackgroundClip = "";
    span.style.backgroundClip = "";
    span.style.color = "";
    span.style.webkitTextFillColor = "";
  }

  // How far the colour has travelled across the text, using the word timings.
  function wordEdge(words, pos, lead, px, family, weight) {
    const full = lead + words.map((w) => w[2]).join("");
    const total = textWidth(full, px, family, weight);
    if (!total) return 0;
    let edge = textWidth(lead, px, family, weight);
    for (const w of words) {
      const start = w[0], end = w[1], text = w[2];
      const p = end > start ? clamp((pos - start) / (end - start)) : (pos >= start ? 1 : 0);
      edge += textWidth(text, px, family, weight) * p;
    }
    return clamp(edge / total);
  }

  // Word-timed lyrics fill word by word. Line-timed lyrics have no word times, so the current
  // line is simply lit as a whole (no fill).
  function updateMainWipe(model, i, el, pos, size, m) {
    const span = el.firstChild;
    const voice = model.voices[i];
    if (D.setting("highlight", "wipe") === "line" || !voice.main) {
      clearWipe(span);
      return;
    }
    // Only word-timed lyrics are drawn word by word. Line-timed lyrics light the whole line at once.
    if (!model.wordsOn || !voice.mainWords.length) {
      clearWipe(span);
      return;
    }
    const family = el.classList.contains("active") ? m.activeFamily : m.family;
    setWipe(span, wordEdge(voice.mainWords, pos, "", size, family, 700));
  }

  // ---------- Second voice and music rows ----------
  function secondOpenness(model, i, pos) {
    const v = model.voices[i];
    if (v.overlap) {
      // An overlapping line appears exactly when it starts and goes exactly when it ends.
      return pos >= v.secondStart && pos < v.secondEnd ? 1 : 0;
    }
    const line = model.lines[i];
    const w = v.secondWords;
    const start = w.length ? w[0][0] : line.t;
    const end = w.length ? w[w.length - 1][1] : model.ends[i];
    const open = ease((pos - (start - SECOND_OPEN_LEAD)) / SECOND_OPEN_SECONDS);
    const close = ease((pos - end) / SECOND_CLOSE_SECONDS);
    return open * (1 - close);
  }

  // The second voice as drawn: an overlapping line in brackets, a bracketed part of a line with a dash.
  function secondLabel(voice) {
    return voice.overlap ? "(" + voice.second + ")" : "\u2013 " + voice.second;
  }

  function currentRow(model, pos, idx) {
    if (idx >= 0 && model.voices[idx] && model.voices[idx].second) {
      const open = secondOpenness(model, idx, pos);
      if (open > 0.01) return { kind: "sub", row: idx, index: idx, open };
    }
    for (let k = 0; k < model.gaps.length; k++) {
      const g = model.gaps[k];
      const lead = g.start - SECOND_OPEN_LEAD;
      if (pos < lead || pos > g.end + SECOND_CLOSE_SECONDS) continue;
      const open = ease((pos - lead) / SECOND_OPEN_SECONDS) *
                   (1 - ease((pos - g.end) / SECOND_CLOSE_SECONDS));
      if (open > 0.01) {
        return {
          kind: "music", row: g.row, index: k, open,
          frac: clamp((pos - g.start) / Math.max(g.end - g.start, 0.01)),
        };
      }
    }
    return null;
  }

  // ---------- Building the lyric elements ----------
  function makeRow(kind) {
    const el = document.createElement("div");
    el.className = kind === "sub" ? "line sub" : "line";
    el.style.position = "absolute";
    el.style.left = "0";
    el.style.right = "0";
    el.style.top = "0";
    el.style.display = "none";
    el.style.alignItems = "center";
    el.style.whiteSpace = "nowrap";
    el.style.transition = kind === "sub" ? "none" : "color .3s";
    el._shown = false;
    return el;
  }

  function makeMusic() {
    const el = document.createElement("div");
    el.style.cssText = "position:absolute;left:0;right:0;top:0;display:none;align-items:center;";
    el._shown = false;
    const note = document.createElement("span");
    note.textContent = "\u266A";
    note.style.cssText = "color:var(--accent);font-weight:700;font-size:0.9em;";
    const track = document.createElement("div");
    track.style.cssText = "position:relative;border-radius:3px;background:var(--button);overflow:hidden;width:0;";
    const fill = document.createElement("div");
    fill.style.cssText = "position:absolute;left:0;top:0;bottom:0;width:0;background:var(--accent);";
    track.appendChild(fill);
    el.appendChild(note);
    el.appendChild(track);
    el._track = track;
    el._note = note;
    el._fill = fill;
    return el;
  }

  // One element per word, so each word can be filled and animated on its own.
  function splitWords(span, words) {
    span.textContent = "";
    return words.map((w) => {
      const ws = document.createElement("span");
      ws.className = "w";
      ws.style.whiteSpace = "pre";
      ws.textContent = w[2];
      ws._t = [w[0], w[1]];
      span.appendChild(ws);
      return ws;
    });
  }

  // SmoothLight colours for this frame: the glow colour, the sung colour and the waiting colour.
  function currentSmoothCols() {
    const cs = getComputedStyle(document.documentElement);
    return {
      glow: D.setting("smoothLightColor", "") || BL.currentColors().accent,
      active: cs.getPropertyValue("--lyric-active-color").trim() || "#ffffff",
      idle: cs.getPropertyValue("--lyric-idle-color").trim() || "#808080",
    };
  }

  // Each word fills as it is sung (when highlight is wipe) and takes its style's word effect.
  // SmoothLight: a word that takes at least the SmoothLight time glows inside its letters while it is
  // drawn: a little at the edge being drawn, more half way, and fully by the end of the word.
  function updateWordLine(el, active, pos, styleId, nowSec, glowColour, cols) {
    const mode = D.setting("highlight", "wipe");
    const wipeOn = mode !== "line";
    const minSec = Number(D.setting("smoothLightMin", 0.8));
    const count = el._words.length;
    el._words.forEach((ws, k) => {
      const start = ws._t[0], end = ws._t[1];
      const dur = Math.max(0.01, end - start);
      const p = clamp((pos - start) / dur);
      const fx = active
        ? BLStyles.wordFx(styleId, { p, t: pos - start, dur, k, count, now: nowSec })
        : null;
      const transform = fx ? `translateY(${fx.y.toFixed(2)}px) scale(${fx.scale.toFixed(3)})` : "";
      if (ws._tf !== transform) {
        ws._tf = transform;
        ws.style.transform = transform;
      }
      // The style's own glow (Glow style) stays as a drop shadow.
      const glow = fx ? clamp(fx.glow, 0, 1) : 0;
      ws.style.filter = glow > 0.02
        ? `drop-shadow(0 0 ${(6 + 10 * glow).toFixed(1)}px ${glowColour || "var(--accent)"})`
        : "";
      if (mode === "smooth" && active && dur >= minSec && p > 0 && p < 1) {
        BL.smoothWipe(ws, p, 0.25 + 0.75 * ease(p), cols.glow, cols.active, cols.idle);
      } else if (active && wipeOn) {
        setWipe(ws, p);
      } else {
        clearWipe(ws);
      }
    });
  }

  function renderLines(model) {
    const list = $("list");
    list.innerHTML = "";
    view.model = model;
    view.lineEls = [];
    view.scrollOff = 0;
    view.syncing = false;
    view.subEls = [];
    view.gapEls = [];
    view.active = -1;
    view.cur = 0;
    view.room = 0;
    if (!model || model.status !== "found") return;

    model.lines.forEach((line, i) => {
      const voice = model.voices[i];
      const el = makeRow("line");
      const span = document.createElement("span");
      span.className = "t";
      if (model.wordsOn && voice.mainWords.length) {
        el.classList.add("words");
        el._words = splitWords(span, voice.mainWords);
      } else {
        span.textContent = voice.main || "\u00a0";
      }
      el.appendChild(span);
      el.addEventListener("click", () => {
        if (view.justDragged) return;
        if (D.setting("lyricsScroll", false) || !D.setting("seekOnLyricClick", true)) return;
        D.seek(line.t);
      });
      if (!voice.main) el._blank = true;
      list.appendChild(el);
      view.lineEls.push(el);

      if (voice.second) {
        const sub = makeRow("sub");
        const subSpan = document.createElement("span");
        subSpan.className = "t";
        subSpan.textContent = secondLabel(voice);
        sub.appendChild(subSpan);
        list.appendChild(sub);
        view.subEls.push(sub);
      } else {
        view.subEls.push(null);
      }
    });

    model.gaps.forEach(() => {
      const music = makeMusic();
      list.appendChild(music);
      view.gapEls.push(music);
    });
  }

  function setActive(index) {
    if (index === view.active) return;
    const els = view.lineEls;
    for (let i = 0; i < els.length; i++) {
      els[i].classList.toggle("active", i === index);
      els[i].classList.toggle("past", i < index);
    }
    view.active = index;
  }

  // ---------- Drawing the lyrics each frame ----------

  // ---------- Lyric scrolling (Allow scroll lyrics) ----------
  // The lines follow the music; when scrolling is on, the user can move them by hand. The Sync
  // button brings them back to the line being sung.
  const lyricsPanel = $("lyrics");
  function nudgeScroll(d) {
    const lim = (view.lineEls.length + 1) * (view.lastSp || 40);
    view.scrollOff = Math.max(-lim, Math.min(lim, (view.scrollOff || 0) + d));
    view.syncing = false;
  }
  lyricsPanel.addEventListener("wheel", (e) => {
    if (!D.setting("lyricsScroll", false)) return;
    e.preventDefault();
    nudgeScroll(-e.deltaY);
  }, { passive: false });
  let dragFrom = null;
  lyricsPanel.addEventListener("pointerdown", (e) => {
    view.justDragged = false;
    if (!D.setting("lyricsScroll", false)) return;
    dragFrom = { y: e.clientY, moved: 0 };
  });
  lyricsPanel.addEventListener("pointermove", (e) => {
    if (!dragFrom) return;
    const dy = e.clientY - dragFrom.y;
    dragFrom.y = e.clientY;
    dragFrom.moved += Math.abs(dy);
    if (dragFrom.moved > 4) view.justDragged = true;
    nudgeScroll(dy);
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach((t) =>
    lyricsPanel.addEventListener(t, () => { dragFrom = null; }));
  $("lyrics-sync").addEventListener("click", () => { view.syncing = true; });

  // The lyric area and column sizes change rarely. Watch them once, so each frame reuses the numbers
  // instead of making the browser work out the layout again.
  if (window.ResizeObserver) {
    const sizes = new ResizeObserver(() => {
      view.panelPx = $("lyrics").clientHeight;
      view.availPx = $("list").clientWidth;
    });
    sizes.observe($("lyrics"));
    sizes.observe($("list"));
  }

  function layoutLyrics(pos) {
    const model = view.model;
    if (!model || model.status !== "found" || !view.lineEls.length) return;
    if ($("player").classList.contains("no-lyrics")) return;

    // The lyric style decides where each line goes and how it looks (see lyricstyle.js).
    const m = metrics();
    const styleId = D.setting("lyricStyle", "classic");
    const look = BLStyles.get(styleId);
    const edgeShare = (BLStyles.config(styleId).edgeBand || 20) / 100;
    m.sp *= look.spacing;
    $("list").style.perspective = look.perspective ? look.perspective + "px" : "";
    const now = performance.now();
    // Current Line Size: how much bigger the line being sung is (only when Larger current line is on).
    const grow = D.setting("expressive", true) ? Number(D.setting("currentSize", 115)) / 100 - 1 : 0;
    const smoothLight = D.setting("highlight", "wipe") === "smooth";
    const styleGlow = BLStyles.config(styleId).glowColour;
    const glowColour = styleGlow || (smoothLight ? "var(--smooth-glow)" : "var(--accent)");
    const smoothCols = smoothLight ? currentSmoothCols() : null;
    const blurPct = Number(D.setting("blur", 50));
    const blur = blurPct;
    const blurAmount = Math.max(0, Math.min(1, blurPct / 100));
    const glowSetting = !!D.setting("glow", false);
    const idx = D.lyricIndex(pos);
    if (idx !== view.active) {
      setActive(idx);
      view.changedAt = now;
    }
    const activeAge = Math.max(0, (now - (view.changedAt || 0)) / 1000);

    // Move the lyrics toward the current line (smooth movement off = jump).
    const goal = idx < 0 ? 0 : idx;
    if (!D.setting("smooth", true)) {
      view.cur = goal;
      view.vel = 0;
    } else {
      BLStyles.step(styleId, view, goal, frameDt);
    }

    const row = currentRow(model, pos, idx);
    view.room += ((row ? 1 : 0) - view.room) * 0.2;

    const panel = $("lyrics");
    const h = view.panelPx != null ? view.panelPx : panel.clientHeight;
    let anchor = h * D.anchorPercent() / 100;
    const pinned = Math.min(anchor, h * 0.97 - 6 * m.scale - m.sp);
    anchor += (pinned - anchor) * ease(view.room);
    const push = row ? row.open * m.sp * SECOND_PUSH : 0;
    const scrolling = !!D.setting("lyricsScroll", false);
    if (!scrolling) { view.scrollOff = 0; view.syncing = false; }
    if (view.syncing) {
      view.scrollOff += (0 - view.scrollOff) * 0.2;
      if (Math.abs(view.scrollOff) < 0.5) { view.scrollOff = 0; view.syncing = false; }
    }
    const scrollOff = view.scrollOff || 0;
    view.lastSp = m.sp;
    if (now - (view.metricsSavedAt || 0) > 1000) {
      view.metricsSavedAt = now;
      try { localStorage.setItem("bl-lyric-metrics", JSON.stringify({ px: m.px, avail: m.avail })); } catch (e) { /* storage blocked */ }
    }
    $("lyrics-sync").hidden = !(scrolling && Math.abs(scrollOff) > 1 && !view.syncing);

    // Where and how each line is drawn this frame.
    const poseFor = (i) => BLStyles.linePose(styleId, {
      i, dist: i - view.cur, anchor, sp: m.sp, px: m.px,
      blur: blurAmount, boost: grow, activeAge, now: now / 1000,
    });
    const poses = [];
    const ys = [];
    view.lineEls.forEach((el, i) => {
      poses[i] = poseFor(i);
      ys[i] = poses[i].y + (row && i > row.row ? push : 0) + scrollOff;
    });
    const lineY = (i) => {
      if (ys[i] !== undefined) return ys[i];
      return poseFor(i).y + (row && i > row.row ? push : 0) + scrollOff;
    };

    const smoothK = 1 - Math.exp(-frameDt * 12);
    view.lineEls.forEach((el, i) => {
      if (el._blank) return;
      const p = poses[i];
      const y = ys[i];
      const visible = y > -m.sp && y < h + m.sp;
      setShown(el, visible);
      if (!visible) return;
      const e = Math.max(0, 1 - Math.abs(i - view.cur));
      if (glowSetting && i === idx) p.glow = Math.max(p.glow, 0.7);
      // SmoothLight: only the line being sung glows (its words glow as they are drawn, see updateWordLine).
      if (smoothLight && i === idx && !el._words) p.glow = Math.max(p.glow, 0.5);
      const edge = BL.edgeBlur(y, h, blur, edgeShare);
      // Sizes ease toward their targets, so growth and edge shrink animate smoothly.
      const target = lineSize(model.voices[i].main, e, m, grow) * p.size * edgeShrink(y, h, blur, edgeShare);
      if (el._size === undefined) el._size = target;
      el._size += (target - el._size) * smoothK;
      const size = el._size;
      el.style.height = m.sp.toFixed(1) + "px";
      el.style.fontSize = size.toFixed(2) + "px";
      el.style.top = (y - m.sp / 2).toFixed(1) + "px";
      el.style.justifyContent = sideJustify(i === idx ? D.setting("currentSide", "left") : D.setting("lyricSide", "left"));
      el.style.opacity = p.opacity.toFixed(2);
      el.style.transform = BLStyles.transform(p);
      el.style.filter = BLStyles.filter(p, edge, OUTLINE, glowColour);
      if (el._words) updateWordLine(el, i === idx, pos, styleId, now / 1000, glowColour, smoothCols);
      else if (i === idx && p.wipe) updateMainWipe(model, i, el, pos, size, m);
      else clearWipe(el.firstChild);
    });

    view.subEls.forEach((el, i) => {
      if (!el) return;
      const open = row && row.kind === "sub" && row.index === i ? row.open : 0;
      if (!open) {
        setShown(el, false);
        return;
      }
      setShown(el, true);
      const y = lineY(i) + m.sp * (SECOND_START + (SECOND_DROP - SECOND_START) * open);
      const voice = model.voices[i];
      const size = subSize(secondLabel(voice), open, m);
      el.style.height = m.sp.toFixed(1) + "px";
      el.style.fontSize = size.toFixed(2) + "px";
      el.style.top = (y - m.sp / 2).toFixed(1) + "px";
      el.style.opacity = (0.5 + 0.5 * open).toFixed(2);
      const b = BL.edgeBlur(y, h, blur, edgeShare);
      el.style.filter = [OUTLINE, b > 0.2 ? `blur(${b.toFixed(1)}px)` : ""].join(" ");
      el.style.justifyContent = sideJustify(D.setting("lyricSide", "left"));
      const span = el.firstChild;
      if (model.wordsOn && voice.secondWords.length) {
        const lead = voice.overlap ? "(" : "\u2013 ";
        const words = voice.overlap
          ? voice.secondWords.concat([[voice.secondEnd, voice.secondEnd, ")"]])
          : voice.secondWords;
        el.classList.remove("lit");
        setWipe(span, wordEdge(words, pos, lead, size, m.family, 700));
      } else {
        // Line-timed second voice: the whole line lights as it starts.
        clearWipe(span);
        el.classList.toggle("lit", !!voice.overlap && pos >= voice.secondStart);
      }
    });

    view.gapEls.forEach((music, k) => {
      const g = model.gaps[k];
      const open = row && row.kind === "music" && row.index === k ? row.open : 0;
      if (!open) {
        setShown(music, false);
        return;
      }
      setShown(music, true);
      const y = lineY(g.row) + m.sp * (SECOND_START + (SECOND_DROP - SECOND_START) * open);
      music.style.height = m.sp.toFixed(1) + "px";
      music.style.top = (y - m.sp / 2).toFixed(1) + "px";
      music.style.opacity = open.toFixed(2);
      const ms = Number(D.setting("musicScale", 100)) / 100;
      music._note.style.fontSize = (0.9 * ms * Number(D.setting("musicNoteSize", 100)) / 100).toFixed(2) + "em";
      music._note.style.color = D.setting("musicColor", "") || "var(--accent)";
      music._fill.style.background = D.setting("musicBarColor", "") || "var(--accent)";
      music._track.style.height = Math.max(2, Math.round(m.px * 0.12 * ms * Number(D.setting("musicBarHeight", 100)) / 100)) + "px";
      music._track.style.marginLeft = (m.px * 0.3 * ms) + "px";
      const barLen = Math.min(m.avail, m.avail * (Number(D.setting("musicBarLength", 60)) / 100) * ms) * open;
      music._track.style.width = barLen.toFixed(1) + "px";
      music._fill.style.width = (barLen * row.frac).toFixed(1) + "px";
    });
  }

  function applyDim() {
    const el = $("dimmer");
    if (!el) return;
    const on = !!D.setting("dimBackground", false);
    el.hidden = !on;
    el.style.background = `rgba(0, 0, 0, ${(Number(D.setting("dimAmount", 50)) / 100).toFixed(2)})`;
  }

  function applyLyricVisibility() {
    const show = !!D.setting("showLyrics", true);
    $("player").classList.toggle("no-lyrics", !show);
    $("m-lyrics").textContent = "Show lyrics: " + (show ? "on" : "off");
  }

  // ---------- Timeline and play button ----------

  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
  }

  function updateTimeline(pos) {
    const dur = D.duration();
    const frac = dur ? Math.min(1, pos / dur) : 0;
    const fill = (frac * 100).toFixed(2) + "%";
    if (fill !== view.shownFill) {
      $("fill").style.width = fill;
      view.shownFill = fill;
    }
    const now = formatTime(pos);
    if (now !== view.shownNow) {
      $("now").textContent = now;
      view.shownNow = now;
    }
    const total = dur ? formatTime(dur) : "--:--";
    if (total !== view.shownTotal) {
      $("total").textContent = total;
      view.shownTotal = total;
    }
  }

  function updatePlayIcon() {
    const playing = D.isPlaying() && !!D.currentTrack();
    if (playing === view.playIcon) return;
    view.playIcon = playing;
    $("play").innerHTML = playing ? "&#10074;&#10074;" : "&#9654;";
    document.body.classList.toggle("playing", playing);
  }

  // ---------- Choose artwork ----------
  function postJson(path, body) {
    return fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    }).then((r) => r.json()).catch(() => null);
  }

  // Reload the album picture and the background with the current artwork (the stamp beats the cache).
  function refreshArt() {
    const size = BL.artSize ? BL.artSize() : 360;
    const stamp = "&r=" + Date.now();
    $("art").src = artUrl(size) + stamp;
    applyBackdrop(artUrl(640, "bg") + stamp);
  }

  function showArtStep(step) {
    $("art-step-confirm").hidden = step !== "confirm";
    $("art-step-choose").hidden = step !== "choose";
  }

  async function artSearch() {
    const title = $("art-title").value.trim();
    const artist = $("art-artist").value.trim();
    if (!title) {
      $("art-info").textContent = "Enter a name.";
      showArtStep("choose");
      return;
    }
    $("art-go").disabled = true;
    $("art-info").textContent = "Searching for artwork...";
    $("art-list").innerHTML = "";
    showArtStep("choose");
    const data = await postJson("/api/art/search", { title, artist });
    $("art-go").disabled = false;
    if (!data || !data.ok) {
      $("art-info").textContent = (data && data.error) || "Bridge not running.";
      return;
    }
    if (!data.candidates.length) {
      $("art-info").textContent = "No artwork found for this song.";
      return;
    }
    $("art-info").textContent = data.candidates.length + " found. Choose one:";
    data.candidates.forEach((c) => {
      const row = document.createElement("div");
      row.className = "cand";
      const img = document.createElement("img");
      img.src = c.thumb;
      img.alt = "";
      img.style.cssText = "width:64px;height:64px;border-radius:6px;object-fit:cover;flex:none;";
      const body = document.createElement("div");
      body.className = "cand-body";
      const name = document.createElement("div");
      name.className = "cand-src";
      name.textContent = c.name;
      body.appendChild(name);
      const use = document.createElement("button");
      use.textContent = "Use";
      use.addEventListener("click", async () => {
        use.disabled = true;
        const r = await postJson("/api/art/choose", { index: c.index, target: $("art-target").value });
        use.disabled = false;
        if (r && r.ok) {
          refreshArt();
          $("art-info").textContent = "Artwork changed.";
        } else {
          $("art-info").textContent = (r && r.error) || "Could not use that artwork.";
        }
      });
      row.append(img, body, use);
      $("art-list").appendChild(row);
    });
  }

  async function artAutomatic() {
    const r = await postJson("/api/art/choose", { index: null, target: $("art-target").value });
    if (r && r.ok) {
      refreshArt();
      $("art-info").textContent = "Back to the automatic artwork.";
    }
  }

  // Opens on the confirm step, with the playing song's name and artist filled in.
  function openArt() {
    const t = D.currentTrack();
    if (!t) return;
    $("art-title").value = t.title || "";
    $("art-artist").value = t.artist || "";
    showArtStep("confirm");
    $("art-dialog").showModal();
  }

  // ---------- Offset: lyrics and video against the music ----------
  // Plus moves them later, minus earlier. Saved per song (title and artist) or per video.

  let offsets = { lyrics: 0, video: 0 };
  let offsetScope = "song";

  function songKey(t) {
    return "song:" + (t.title || "").trim().toLowerCase() + "|" + (t.artist || "").trim().toLowerCase();
  }

  function offsetStore() {
    try { return JSON.parse(localStorage.getItem("bl-offsets") || "{}") || {}; } catch (e) { return {}; }
  }

  function loadOffsets() {
    const t = D.currentTrack();
    if (!t) { offsets = { lyrics: 0, video: 0 }; return; }
    const store = offsetStore();
    let rec = store[songKey(t)] || {};
    if (videoId && store["video:" + videoId]) rec = store["video:" + videoId];
    offsets = { lyrics: Number(rec.lyrics) || 0, video: Number(rec.video) || 0 };
    renderOffsets();
  }

  function saveOffsets() {
    const t = D.currentTrack();
    if (!t) return;
    const store = offsetStore();
    const key = offsetScope === "video" && videoId ? "video:" + videoId : songKey(t);
    store[key] = { lyrics: offsets.lyrics, video: offsets.video };
    try { localStorage.setItem("bl-offsets", JSON.stringify(store)); } catch (e) { /* storage full */ }
  }

  // The step the offset buttons move by: 0.1, 0.5 or 1 second.
  let offStep = 0.5;

  function renderOffsets() {
    const step = offStep.toFixed(1) + " s";
    $("lo-minus").textContent = "−" + step;
    $("lo-plus").textContent = "+" + step;
    $("vo-minus").textContent = "−" + step;
    $("vo-plus").textContent = "+" + step;
    $("ao-minus").textContent = "−" + step;
    $("ao-plus").textContent = "+" + step;
    document.querySelectorAll("#off-step .chip").forEach((chip) => {
      chip.classList.toggle("on", Number(chip.dataset.step) === offStep);
    });
    $("lo-value").textContent = offsets.lyrics.toFixed(1) + " s";
    $("vo-value").textContent = offsets.video.toFixed(1) + " s";
    $("off-note").textContent = offsetScope === "video" && !videoId
      ? "No video is chosen for this song, so the offset is saved for the song."
      : "";
  }

  function nudge(which, delta) {
    offsets[which] = Math.round((offsets[which] + delta) * 10) / 10;
    saveOffsets();
    renderOffsets();
    if (which === "video") cuePreview();
  }

  // Audio jump: moves the music in the player app by the step. It is a one-time jump, not saved.
  function nudgeAudio(delta) {
    if (!D.currentTrack()) return;
    D.seek(D.position() + delta);
    const shown = $("ao-value");
    shown.textContent = (delta > 0 ? "+" : "") + delta.toFixed(1) + " s";
    setTimeout(() => { shown.textContent = "now"; }, 1200);
    cuePreview();
  }

  // ---------- Offset preview: a small video in the corner of the dialog ----------
  let preview = null;
  let cueTimer = null;

  function openPreview() {
    closePreview();
    const box = $("op-box");
    box.querySelectorAll(".vframe").forEach((node) => node.remove());   // keep the lyric line
    $("op-none").hidden = !!videoId;
    if (!videoId) {
      cuePreview();
      return;
    }
    preview = BLVideo.create(box, videoId, { quality: 240 });
    box.insertBefore(preview.video.parentNode, $("op-lyric"));
    cuePreview();
  }

  // The lyric line for the moment shown in the preview (with the lyric offset applied).
  function previewLyric() {
    const model = D.lyrics();
    if (!model || model.status !== "found") return "";
    const pos = D.position() - offsets.lyrics;
    const i = D.lyricIndex(pos);
    return i >= 0 ? model.lines[i].text : "";
  }

  // Shows the frame and the lyric line for the current moment. The video stays paused, so the
  // dialog only changes when the offset changes.
  function cuePreview() {
    $("op-lyric").textContent = previewLyric();
    if (!preview || !preview.video) return;
    const v = preview.video;
    const go = () => {
      clearTimeout(cueTimer);
      v.pause();
      v.currentTime = Math.max(0, D.position() - offsets.video);
    };
    if (v.readyState >= 1) go();
    else v.addEventListener("loadedmetadata", go, { once: true });
  }

  function closePreview() {
    clearTimeout(cueTimer);
    if (preview) {
      preview.destroy();
      preview = null;
    }
  }


  function openOffset() {
    if (!D.currentTrack()) return;
    $("off-scope").value = offsetScope;
    renderOffsets();
    $("offset-dialog").hidden = false;    // a plain panel, not a modal: the player stays usable
    openPreview();
  }

  function closeOffset() {
    $("offset-dialog").hidden = true;
    closePreview();
  }

  // ---------- Vinyl and music video ----------

