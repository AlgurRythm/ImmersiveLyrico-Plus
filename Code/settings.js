// Settings page. Music and lyric search settings are sent to the bridge; display, look, video and
// the lyric style are saved in this browser. Each section has a live sample beside it.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  let s = BL.load();
  // Album quality slider: 0 = 16 px (the size of an .ico file), 100 = the original picture.
  const ART_MIN = 16, ART_MAX = 1080;
  function sliderToPx(v) { return +v >= 100 ? 0 : Math.round(ART_MIN * Math.pow(ART_MAX / ART_MIN, +v / 99)); }
  function pxToSlider(px) { return !px ? 100 : Math.round(99 * Math.log(px / ART_MIN) / Math.log(ART_MAX / ART_MIN)); }
  function artLabel(px) { return px ? px + " px" : "original size"; }
  let bridge = null;          // settings from the bridge (sources, word preference, ...)
  let hintRow = null;         // the setting the example is describing

  // ---------- Lyric style (the player reads this key too) ----------
  const STYLE_KEY = "bl-lyric-style";
  const STYLE_DEFAULTS = {
    lyricFont: "Segoe UI", currentFont: "Segoe UI",
    lyricMode: "default", lyricColor: "#808080",
    currentMode: "default", currentColor: "#ffffff",
  };
  const LYRIC_FONTS = ["Segoe UI", "Segoe UI Semibold", "Segoe UI Light", "Arial", "Calibri",
                       "Verdana", "Tahoma", "Georgia", "Bahnschrift"];
  const CURRENT_FONTS = ["Segoe UI Black", "Segoe UI Semibold", "Segoe UI", "Arial Black", "Arial",
                         "Calibri", "Verdana", "Georgia"];
  const LYRIC_MODES = [["default", "Grey (default)"], ["custom", "Custom"], ["theme", "Theme"]];
  const CURRENT_MODES = [["default", "White (default)"], ["custom", "Custom"], ["theme", "Theme"]];

  function readStyle() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STYLE_KEY) || "{}") || {}; } catch (e) { saved = {}; }
    return Object.assign({}, STYLE_DEFAULTS, saved);
  }

  function saveStyle(patch) {
    try { localStorage.setItem(STYLE_KEY, JSON.stringify(Object.assign(readStyle(), patch))); } catch (e) { /* storage blocked */ }
    drawSamples();
  }

  const OUTPUT_LABELS = {
    "Auto": "Auto (whatever is playing)",
    "Spotify": "Spotify",
    "YouTube": "YouTube (browser tabs)",
    "YouTube Music": "YouTube Music",
  };

  // What each height preset looks like in practice.
  const HEIGHT_CAPTIONS = {
    10: "Top: the current line sits near the top, so the lines to come are easy to read.",
    30: "Upper: the current line sits a little above the middle, with more of the next lines below it.",
    45: "Middle: the current line sits near the centre. This is the default.",
    60: "Lower: the current line sits below the middle, with more of the lines just sung above it.",
    80: "Bottom: the current line sits near the bottom, so the lines just sung stay visible above it.",
  };

  // Lines for the example. Each one is a short lyric so the effect of the settings is easy to see.
  const SAMPLE = [
    "The first line I sang",
    "The line before the one",
    "This is the line being sung now",
    "And the next line waits below",
    "Then one more line after that",
    "Something further down the song",
    "Closing the little example here",
  ];
  let previewActive = 2;      // the line shown as sung in the example (moves every 1.8 s)
  let previewChangedAt = 0;   // when previewActive last changed (ms)
  const previewState = { cur: 2, vel: 0 };   // the example's scroll position, moved by the style
  let previewLast = 0;
  let previewRaf = 0;

  function fillSelect(id, options, labelOf) {
    const el = $(id);
    el.innerHTML = "";
    for (const value of options) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = labelOf ? labelOf(value) : value;
      el.appendChild(opt);
    }
  }

  function fillModes(id, modes) {
    const el = $(id);
    el.innerHTML = "";
    for (const [value, label] of modes) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      el.appendChild(opt);
    }
  }

  function say(id, text) {
    $(id).textContent = text;
  }

  // ---------- Tabs ----------

  function showTab(name) {
    document.querySelectorAll(".tab[data-tab]").forEach(t => t.classList.toggle("on", t.dataset.tab === name));
    document.querySelectorAll(".panel").forEach(p => p.classList.toggle("on", p.dataset.panel === name));
    setPreviewRunning(name === "display");
    if (name === "display") drawExample();
    drawSamples();
  }

  // ---------- Bridge settings ----------

  async function sendBridge(change, statusId) {
    say(statusId, "Saving...");
    try {
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      const data = await r.json();
      if (!data.ok) {
        say(statusId, "Not saved: " + (data.error || "error"));
        return null;
      }
      bridge = data;
      say(statusId, "Saved");
      return data;
    } catch (e) {
      say(statusId, "Bridge not running.");
      return null;
    }
  }

  function renderSources() {
    const box = $("sources");
    box.innerHTML = "";
    const items = bridge.sources;
    // The lyric test's source picker lists the same sources, in the same order.
    const picker = $("test-source");
    if (picker) {
      const keep = picker.value;
      picker.innerHTML = "";
      const all = document.createElement("option");
      all.value = "";
      all.textContent = "All sources, in order";
      picker.appendChild(all);
      items.forEach((item) => {
        const opt = document.createElement("option");
        opt.value = item.name;
        opt.textContent = item.name;
        picker.appendChild(opt);
      });
      picker.value = keep;
    }
    items.forEach((item, i) => {
      const row = document.createElement("div");
      row.className = "source-row";

      const name = document.createElement("span");
      name.className = "name";
      name.textContent = (i + 1) + ".  " + item.name;

      const toggle = document.createElement("label");
      toggle.className = "switch";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = item.enabled;
      check.addEventListener("change", () => {
        const next = bridge.sources.map(x => ({ ...x }));
        next[i].enabled = check.checked;
        sendSources(next);
      });
      const track = document.createElement("span");
      toggle.appendChild(check);
      toggle.appendChild(track);

      const up = document.createElement("button");
      up.textContent = "▲";
      up.disabled = i === 0;
      up.addEventListener("click", () => moveSource(i, -1));
      const down = document.createElement("button");
      down.textContent = "▼";
      down.disabled = i === items.length - 1;
      down.addEventListener("click", () => moveSource(i, 1));

      row.append(name, up, down, toggle);
      box.appendChild(row);
    });
  }

  function moveSource(i, step) {
    const next = bridge.sources.map(x => ({ ...x }));
    const j = i + step;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    sendSources(next);
  }

  async function sendSources(sources) {
    const data = await sendBridge({ sources }, "search-status");
    if (data) renderSources();
  }

  async function loadBridge() {
    try {
      const data = await (await fetch("/api/settings", { cache: "no-store" })).json();
      bridge = data;
      fillSelect("output", data.output_options, v => OUTPUT_LABELS[v] || v);
      $("output").value = data.output;
      $("word-first").checked = !!data.word_first;
      $("retry").checked = !!data.retry;
      $("fast").checked = !!data.fast;
      $("guarantee").checked = !!data.guarantee;
      $("save-lyrics").checked = !!data.save_lyrics;
      $("save-slow").checked = !!data.save_slow;
      renderSources();
    } catch (e) {
      say("search-status", "Bridge not running.");
    }
  }

  // ---------- Labels ----------

  function heightWord(p) {
    if (p <= 20) return "Top";
    if (p <= 37) return "Upper";
    if (p <= 52) return "Middle";
    if (p <= 70) return "Lower";
    return "Bottom";
  }

  function nearestPreset(p) {
    const presets = [10, 30, 45, 60, 80];
    return presets.reduce((best, v) => (Math.abs(v - p) < Math.abs(best - p) ? v : best), presets[0]);
  }

  function showLabels() {
    $("size-value").textContent = s.lyricSize + "%";
    $("current-value").textContent = s.currentSize + "%";
    $("gap-value").textContent = s.lineGap + " px";
    $("position-value").textContent = s.lyricPosition + "%  " + heightWord(s.lyricPosition);
    $("blur-value").textContent = s.blur + "%";
    $("side-value").textContent = s.sideWidth + "%";
    $("strength-value").textContent = s.backdropStrength + "%";
    $("bg-blur-value").textContent = (s.backdropBlur * 0.5).toFixed(0) + " px";
    $("dim-value").textContent = s.dimAmount + "%";
    $("video-tol-value").textContent = s.videoTolerance + " s";
    $("video-size-value").textContent = s.videoSize + "%";
    $("dim-amount").disabled = !s.dimBackground;
    $("smooth-min-value").textContent = Number(s.smoothLightMin).toFixed(1) + " s";
    const near = nearestPreset(s.lyricPosition);
    document.querySelectorAll("#height-chips .chip").forEach(chip => {
      chip.classList.toggle("on", Number(chip.dataset.pos) === near && Math.abs(near - s.lyricPosition) <= 3);
    });
    $("height-caption").textContent = HEIGHT_CAPTIONS[near];
  }

  // ---------- The lyrics example (Lyrics display tab) ----------

  // Splits a sample line into one element per word, so each word can be filled and animated.
  // Words keep their spaces (pre), which is why the example shows them.
  function previewSetText(span, text) {
    if (span._text === text) return;
    span._text = text;
    span.textContent = "";
    const parts = text.split(" ");
    span._words = parts.map((word, k) => {
      const ws = document.createElement("span");
      ws.className = "w";
      ws.style.whiteSpace = "pre";
      ws.textContent = word + (k < parts.length - 1 ? " " : "");
      span.appendChild(ws);
      return ws;
    });
  }

  // The sung line fills word by word and takes the style's word effect on each word.
  // SmoothLight adds a glow to the word being drawn.
  function previewWords(span, sid, t, isActive, glowColour) {
    const words = span._words || [];
    const n = words.length;
    const smoothLight = s.highlight === "smooth";
    const glowHex = s.smoothLightColor || BL.currentColors().accent;
    words.forEach((ws, k) => {
      let p = 0;
      let fx = null;
      if (isActive && n) {
        const start = (k / n) * PREVIEW_SUNG_SECONDS;
        const end = ((k + 1) / n) * PREVIEW_SUNG_SECONDS;
        p = Math.max(0, Math.min(1, (t - start) / (end - start)));
        fx = BLStyles.wordFx(sid, { p, t: t - start, dur: end - start, k, count: n, now: t });
      }
      const transform = fx ? `translateY(${fx.y.toFixed(2)}px) scale(${fx.scale.toFixed(3)})` : "";
      if (ws._tf !== transform) {
        ws._tf = transform;
        ws.style.transform = transform;
      }
      const glow = fx ? Math.max(0, Math.min(1, fx.glow)) : 0;
      ws.style.filter = glow > 0.02
        ? `drop-shadow(0 0 ${(6 + 10 * glow).toFixed(1)}px ${glowColour})`
        : "";
      // The example shows SmoothLight on every sung word, so its effect can be seen.
      if (isActive && smoothLight && p > 0 && p < 1) {
        const eased = p * p * (3 - 2 * p);
        BL.smoothWipe(ws, p, 0.25 + 0.75 * eased, glowHex, "#ffffff", "#808080");
        ws.style.removeProperty("--p");
      } else {
        BL.clearSmoothWipe(ws);
        if (isActive && s.highlight !== "line") ws.style.setProperty("--p", (p * 100).toFixed(1) + "%");
        else ws.style.removeProperty("--p");
      }
    });
  }

  // Draws the example lines at the positions and looks the chosen lyric style gives them.
  // The lines are a window that slides on forever, so the example never jumps back to the start.
  const PREVIEW_LINES = 9;               // lines in the window (the sung line is the middle one)
  const PREVIEW_MIDDLE = 4;
  const PREVIEW_SUNG_SECONDS = 2.4;      // how long the sung example line takes, word by word
  let previewCurrent = null;             // the line index that is being sung now
  let previewLineAt = 0;                 // when that line became the one being sung (ms)

  function renderPreview(now) {
    const box = $("preview");
    const sid = s.lyricStyle || "classic";
    const look = BLStyles.get(sid);
    const edgeShare = (BLStyles.config(sid).edgeBand || 20) / 100;
    const h = box.clientHeight || 330;
    const anchor = h * s.lyricPosition / 100;
    const sp = (26 + s.lineGap * 1.3) * look.spacing;
    const accent = BL.currentColors().accent;
    const glowColour = s.highlight === "smooth" ? "var(--smooth-glow)" : "var(--accent)";
    const activeAge = Math.max(0, (now - previewChangedAt) / 1000);
    const grow = s.expressive ? s.currentSize / 100 - 1 : 0;   // Current line size, as in the player
    const n = SAMPLE.length;
    box.classList.toggle("mode-wipe", s.highlight !== "line");
    box.style.perspective = look.perspective ? (look.perspective * 0.6) + "px" : "";
    if (box.children.length !== PREVIEW_LINES) {
      box.innerHTML = "";
      for (let k = 0; k < PREVIEW_LINES; k++) {
        const div = document.createElement("div");
        // Our own CSS transitions would lag behind the animation, so the example turns them off.
        div.style.transition = "none";
        const span = document.createElement("span");
        span.className = "t";
        div.appendChild(span);
        box.appendChild(div);
      }
    }
    // The window follows where the scroll actually is, so lines glide instead of jumping.
    const pos = previewState.cur;
    const base = Math.floor(pos);
    const current = Math.round(pos);
    if (current !== previewCurrent) {
      previewCurrent = current;
      previewLineAt = now;
    }
    const t = Math.max(0, (now - previewLineAt) / 1000);
    [...box.children].forEach((div, k) => {
      const a = base - PREVIEW_MIDDLE + k;            // the line's absolute position in the song
      const dist = a - previewState.cur;
      const text = SAMPLE[((a % n) + n) % n];
      const span = div.firstChild;
      previewSetText(span, text);
      const isActive = a === current;
      const p = BLStyles.linePose(sid, {
        i: a, dist, anchor, sp, px: 15 * s.lyricSize / 100,
        blur: s.blur / 100, boost: grow, activeAge, now: now / 1000,
      });
      const y = p.y;
      // SmoothLight: the lines next to the sung one glow a little.
      div.className = "line words" + (isActive ? " active" : (a < current ? " past" : ""));
      previewWords(span, sid, t, isActive, glowColour);
      div.style.color = look.albumColours
        ? (isActive ? accent : mixHex(accent, "#808080", 0.5)) : "";
      div.style.top = y + "px";
      div.style.opacity = p.opacity.toFixed(2);
      div.style.fontSize = `calc(clamp(20px, 2.8vw, 32px) * 0.6 * var(--lyric-scale) * ${(p.size * (1 + grow * BLStyles.emphasis(dist))).toFixed(3)})`;
      div.style.textAlign = isActive ? s.currentSide : s.lyricSide;
      div.style.transform = BLStyles.transform(p);
      div.style.filter = BLStyles.filter(p, BL.edgeBlur(y, h, s.blur, edgeShare), "", glowColour);
    });
  }

  // The hint under the Lyric style list describes the style that is chosen.
  function showStyleHint() {
    const row = $("lyric-style").closest(".hint");
    if (row) row.dataset.hint = "<b>Lyric style</b>: " + BLStyles.get(s.lyricStyle || "classic").description;
  }

  function drawExample() {
    showStyleHint();
    $("smooth-color-row").style.display = s.highlight === "smooth" ? "" : "none";
    $("smooth-min-row").style.display = s.highlight === "smooth" ? "" : "none";
    renderPreview(performance.now());
    updateExampleCaption();
  }

  // While the Lyrics display tab is open, the example moves on every frame.
  function previewLoop(now) {
    // Half speed, so the glide from one line to the next is visible in the example.
    const dt = previewLast ? Math.min(0.05, (now - previewLast) / 1000) * 0.5 : 0;
    previewLast = now;
    BLStyles.step(s.lyricStyle || "classic", previewState, previewActive, dt);
    renderPreview(now);
    previewRaf = requestAnimationFrame(previewLoop);
  }

  function setPreviewRunning(on) {
    if (on && !previewRaf) {
      previewLast = 0;
      previewRaf = requestAnimationFrame(previewLoop);
    } else if (!on && previewRaf) {
      cancelAnimationFrame(previewRaf);
      previewRaf = 0;
    }
  }

  // The caption under the example says what the setting under the mouse does.
  function updateExampleCaption() {
    const caption = $("example-caption");
    if (hintRow) {
      caption.innerHTML = hintRow.dataset.hint;
    } else {
      caption.textContent = "Move over a setting to see what it does.";
    }
  }

  // A row is "active" while the pointer is over it or focus is inside it. It clears only when
  // both have left, so a slider or select that still has focus keeps its caption.
  function bindHints() {
    document.querySelectorAll(".hint").forEach(row => {
      if (row._hintBound) return;   // bound once; rows added later can call this again
      row._hintBound = true;
      const activate = () => {
        if (hintRow && hintRow !== row) hintRow.classList.remove("on");
        hintRow = row;
        row.classList.add("on");
        updateExampleCaption();
      };
      const deactivate = () => {
        if (row.matches(":hover") || row.contains(document.activeElement)) return;
        row.classList.remove("on");
        if (hintRow === row) hintRow = null;
        updateExampleCaption();
      };
      row.addEventListener("mouseenter", activate);
      row.addEventListener("focusin", activate);
      row.addEventListener("mouseleave", deactivate);
      row.addEventListener("focusout", deactivate);
    });
  }

  // ---------- Samples (Look and Music video) ----------

  // Mixes two hex colours: t = 0 gives a, t = 1 gives b.
  function mixHex(a, b, t) {
    const pa = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16));
    const pb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
    return "#" + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("");
  }

  // The colours the player will use for waiting and sung lines, from the lyric style.
  function lyricColours(style, colours) {
    const idle = style.lyricMode === "custom" ? style.lyricColor
      : style.lyricMode === "theme" ? mixHex(colours.accent, "#808080", 0.5) : "#808080";
    const active = style.currentMode === "custom" ? style.currentColor
      : style.currentMode === "theme" ? colours.accent : "#ffffff";
    return { idle, active };
  }

  function drawSamples() {
    const colours = BL.currentColors();
    const style = readStyle();
    const lc = lyricColours(style, colours);

    // Background
    const bgArt = $("bgs-art");
    const bgDim = $("bgs-dim");
    const box = $("bg-sample");
    const mode = s.backdrop;
    const strength = s.backdropStrength / 100;
    bgArt.style.display = mode === "off" ? "none" : "";
    bgArt.style.opacity = strength;
    bgArt.style.filter = mode === "blur" ? `blur(${(s.backdropBlur * 0.5).toFixed(0)}px) saturate(1.1)`
      : mode === "dim" ? "brightness(.4) saturate(1.05)" : "none";
    bgDim.style.background = s.dimBackground ? `rgba(0,0,0,${s.dimAmount / 100})` : "transparent";
    box.style.background = mode === "off" ? colours.bg : "#000";
    const bgText = mode === "off" ? "Theme colour behind the player."
      : mode === "blur" ? "Blurred album art behind the player."
      : mode === "dim" ? "Dimmed album art behind the player."
      : "The music video plays behind the player.";
    $("bg-sample-text").textContent = bgText + " Album art at " + artLabel(s.albumPx) + ".";

    // Theme
    $("sw-bg").style.background = colours.bg;
    $("sw-panel").style.background = colours.panel;
    $("sw-accent").style.background = colours.accent;
    $("sw-button").style.background = colours.button;
    $("theme-accent-line").style.color = colours.accent;

    // Lyric colours
    $("cs-idle").style.color = lc.idle;
    $("cs-active").style.color = lc.active;

    // Fonts
    $("fs-ui").style.fontFamily = `"${s.fonts.ui}", system-ui, sans-serif`;
    $("fs-lyric").style.fontFamily = `"${style.lyricFont}", system-ui, sans-serif`;
    $("fs-current").style.fontFamily = `"${style.currentFont}", system-ui, sans-serif`;
    $("fs-text").textContent = "Interface: " + s.fonts.ui + ". Lyric lines: " + style.lyricFont
      + ". Current line: " + style.currentFont + ".";

    // Music video: album place
    const va = $("vs-album");
    va.classList.toggle("round", !!s.vinyl);
    const labels = [];
    labels.push(s.albumVideo ? "Video plays here" : "Album picture");
    if (s.vinyl) labels.push("spinning");
    if (s.backdrop === "video") labels.push("video behind the player");
    $("vs-label").textContent = labels.join(" · ");

    // Music video: picture size
    const vp = $("vp-img");
    vp.style.transform = `scale(${s.videoSize / 100})`;
    $("vp-label").textContent = s.videoQuality + "p" + (s.videoCaptions ? " · captions on" : "");

    // Music video: finding
    // The Finding videos and Saved choices samples were removed from the page, so these may be absent.
    if ($("vf-big")) $("vf-big").textContent = "± " + s.videoTolerance + " s";
    if ($("vf-text")) $("vf-text").textContent = "Matches songs within " + s.videoTolerance + " seconds of their length. "
      + (s.videoAuto !== false ? "Picked automatically." : "You choose each one with Search video.");
  }

  // ---------- Style settings: one card, rebuilt for the chosen lyric style ----------
  // Each setting is shown as the control for its type: range (slider), color, toggle or choice.
  function styleRow(sid, def) {
    const row = document.createElement("div");
    row.className = (def.type === "range" ? "row stack" : "row") + " hint";
    row.dataset.hint = "<b>" + def.label + "</b>: " + def.help;

    const label = document.createElement("span");
    label.textContent = def.label + " ";
    const shown = document.createElement("span");
    shown.className = "value";
    label.appendChild(shown);
    row.appendChild(label);

    const value = BLStyles.config(sid)[def.key];
    const showValue = v => { if (def.type === "range") shown.textContent = v + (def.unit || ""); };
    const set = v => {
      BLStyles.setParam(sid, def.key, v);
      showValue(BLStyles.config(sid)[def.key]);
      drawExample();
      drawSamples();
    };

    if (def.type === "range") {
      const input = document.createElement("input");
      input.type = "range";
      input.min = def.min;
      input.max = def.max;
      input.step = def.step;
      input.value = value;
      input.addEventListener("input", () => set(Number(input.value)));
      showValue(value);
      row.appendChild(input);
    } else if (def.type === "toggle") {
      const sw = document.createElement("label");
      sw.className = "switch";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = !!value;
      check.addEventListener("change", () => set(check.checked));
      sw.append(check, document.createElement("span"));
      row.appendChild(sw);
    } else if (def.type === "color") {
      const wrap = document.createElement("span");
      const input = document.createElement("input");
      input.type = "color";
      input.value = value || BL.currentColors().accent;
      input.addEventListener("input", () => set(input.value));
      const clear = document.createElement("button");
      clear.className = "chip";
      clear.textContent = "Accent";
      clear.addEventListener("click", () => { set(""); input.value = BL.currentColors().accent; });
      wrap.append(input, document.createTextNode(" "), clear);
      row.appendChild(wrap);
    } else if (def.type === "choice") {
      const select = document.createElement("select");
      (def.options || []).forEach(([v, text]) => {
        const opt = document.createElement("option");
        opt.value = v;
        opt.textContent = text;
        select.appendChild(opt);
      });
      select.value = value;
      select.addEventListener("change", () => set(select.value));
      row.appendChild(select);
    }
    return row;
  }

  function renderStyleParams() {
    const sid = s.lyricStyle || "classic";
    $("style-card-title").textContent = BLStyles.get(sid).label + " settings";
    const box = $("style-params");
    box.innerHTML = "";
    let group = null;
    BLStyles.params(sid).forEach(def => {
      if (def.group !== group) {
        group = def.group;
        const title = document.createElement("div");
        title.className = "sample-title";
        title.style.marginTop = box.children.length ? "16px" : "0";
        title.textContent = group;
        box.appendChild(title);
      }
      box.appendChild(styleRow(sid, def));
    });
    bindHints();
  }

  // ---------- Colours ----------

  function showColours() {
    const c = BL.currentColors();
    $("c-accent").value = c.accent;
    $("c-background").value = c.bg;
    const style = readStyle();
    $("ls-lyric-mode").value = style.lyricMode;
    $("ls-lyric-color").value = style.lyricColor;
    $("ls-current-mode").value = style.currentMode;
    $("ls-current-color").value = style.currentColor;
    $("ls-current-font").value = style.currentFont;
  }

  // The lyrics font is kept in both stores, so show the one the player uses for lyric lines.
  function lyricFontValue() {
    return readStyle().lyricFont;
  }

  function update(change) {
    s = BL.save(Object.assign({}, s, change));
    if ("lyricStyle" in change) renderStyleParams();
    showLabels();
    drawExample();
    showColours();
    drawSamples();
  }

  function setColour(key, value) {
    update({ colors: Object.assign({}, s.colors, { [key]: value }) });
  }

  function showAll() {
    $("highlight").value = s.highlight;
    document.querySelector(`input[name="lyric-side"][value="${s.lyricSide || "left"}"]`).checked = true;
    document.querySelector(`input[name="current-side"][value="${s.currentSide || "left"}"]`).checked = true;
    $("smooth-color").value = s.smoothLightColor || BL.currentColors().accent;
    $("smooth-min").value = s.smoothLightMin;
    $("size").value = s.lyricSize;
    $("current").value = s.currentSize;
    $("gap").value = s.lineGap;
    $("position").value = s.lyricPosition;
    $("blur").value = s.blur;
    $("side").value = s.sideWidth;
    $("show-lyrics").checked = !!s.showLyrics;
    $("expressive").checked = !!s.expressive;
    $("lyric-style").value = s.lyricStyle || "classic";
    $("glow").checked = !!s.glow;
    $("smooth").checked = !!s.smooth;
    $("backdrop").value = s.backdrop;
    $("strength").value = s.backdropStrength;
    $("bg-blur").value = s.backdropBlur;
    $("dim-on").checked = !!s.dimBackground;
    $("dim-amount").value = s.dimAmount;
    $("album-quality").value = pxToSlider(s.albumPx);
    $("album-quality-value").textContent = artLabel(s.albumPx);
    $("set-album-video").checked = !!s.albumVideo;
    $("set-vinyl").checked = !!s.vinyl;
    $("set-video-auto").checked = s.videoAuto !== false;
    $("video-tol").value = s.videoTolerance;
    $("set-video-bg").checked = s.backdrop === "video";
    $("video-quality").value = String(s.videoQuality);
    $("video-size").value = s.videoSize;
    $("set-video-captions").checked = !!s.videoCaptions;
    $("video-glow").value = s.videoGlowColor || "#7dd3fc";
    $("video-glow-on").checked = !!s.videoGlowOn;
    $("theme").value = s.theme;
    $("font-ui").value = s.fonts.ui;
    $("font-lyrics").value = lyricFontValue();
    renderStyleParams();
    showLabels();
    drawExample();
    showColours();
    drawSamples();
  }

  function bindDisplay() {
    $("style-reset").addEventListener("click", () => {
      BLStyles.resetParams(s.lyricStyle || "classic");
      renderStyleParams();
      drawExample();
      drawSamples();
    });
    $("highlight").addEventListener("change", e => update({ highlight: e.target.value }));
    document.querySelectorAll('input[name="lyric-side"]').forEach(r =>
      r.addEventListener("change", e => { if (e.target.checked) update({ lyricSide: e.target.value }); }));
    document.querySelectorAll('input[name="current-side"]').forEach(r =>
      r.addEventListener("change", e => { if (e.target.checked) update({ currentSide: e.target.value }); }));
    $("smooth-color").addEventListener("input", e => update({ smoothLightColor: e.target.value }));
    $("smooth-min").addEventListener("input", e => update({ smoothLightMin: Number(e.target.value) }));
    $("size").addEventListener("input", e => update({ lyricSize: Number(e.target.value) }));
    $("current").addEventListener("input", e => update({ currentSize: Number(e.target.value) }));
    $("gap").addEventListener("input", e => update({ lineGap: Number(e.target.value) }));
    $("position").addEventListener("input", e => update({ lyricPosition: Number(e.target.value) }));
    document.querySelectorAll("#height-chips .chip").forEach(chip => {
      chip.addEventListener("click", () => update({ lyricPosition: Number(chip.dataset.pos) }));
    });
    $("blur").addEventListener("input", e => update({ blur: Number(e.target.value) }));
    $("side").addEventListener("input", e => update({ sideWidth: Number(e.target.value) }));
    $("show-lyrics").addEventListener("change", e => update({ showLyrics: e.target.checked }));
    $("expressive").addEventListener("change", e => update({ expressive: e.target.checked }));
    $("lyric-style").addEventListener("change", e => update({ lyricStyle: e.target.value }));
    $("glow").addEventListener("change", e => update({ glow: e.target.checked }));
    $("smooth").addEventListener("change", e => update({ smooth: e.target.checked }));
    $("video-glow").addEventListener("input", e => update({ videoGlowColor: e.target.value }));
    $("video-glow-clear").addEventListener("click", () => update({ videoGlowColor: "" }));
    $("video-glow-on").addEventListener("change", e => update({ videoGlowOn: e.target.checked }));
  }

  function bindLook() {
    $("backdrop").addEventListener("change", e => update({ backdrop: e.target.value }));
    $("strength").addEventListener("input", e => update({ backdropStrength: Number(e.target.value) }));
    $("bg-blur").addEventListener("input", e => update({ backdropBlur: Number(e.target.value) }));
    $("dim-on").addEventListener("change", e => update({ dimBackground: e.target.checked }));
    $("dim-amount").addEventListener("input", e => update({ dimAmount: Number(e.target.value) }));
    $("album-quality").addEventListener("input", e => {
      $("album-quality-value").textContent = artLabel(sliderToPx(e.target.value));
      update({ albumPx: sliderToPx(e.target.value) });
    });
    $("theme").addEventListener("change", e => update({ theme: e.target.value }));
    $("c-accent").addEventListener("input", e => setColour("accent", e.target.value));
    $("c-background").addEventListener("input", e => setColour("background", e.target.value));
    document.querySelectorAll("[data-clear]").forEach(btn => {
      btn.addEventListener("click", () => setColour(btn.dataset.clear, null));
    });

    // Lyric colours and lyric fonts (stored with the lyric style key)
    $("ls-lyric-mode").addEventListener("change", e => saveStyle({ lyricMode: e.target.value }));
    $("ls-lyric-color").addEventListener("input", e => saveStyle({ lyricColor: e.target.value, lyricMode: "custom" }));
    $("ls-current-mode").addEventListener("change", e => saveStyle({ currentMode: e.target.value }));
    $("ls-current-color").addEventListener("input", e => saveStyle({ currentColor: e.target.value, currentMode: "custom" }));
    $("ls-current-font").addEventListener("change", e => saveStyle({ currentFont: e.target.value }));

    // Fonts: the lyrics font is one setting for the player's lyric lines and the lyrics fallback
    $("font-ui").addEventListener("change", e => update({ fonts: Object.assign({}, s.fonts, { ui: e.target.value }) }));
    $("font-lyrics").addEventListener("change", e => {
      saveStyle({ lyricFont: e.target.value });
      update({ fonts: Object.assign({}, s.fonts, { lyrics: e.target.value }) });
    });
  }

  function bindVideo() {
    $("set-album-video").addEventListener("change", e => update({ albumVideo: e.target.checked }));
    $("set-vinyl").addEventListener("change", e => update({ vinyl: e.target.checked }));
    $("set-video-bg").addEventListener("change", e => update(e.target.checked
      ? { backdrop: "video", albumVideo: false }
      : { backdrop: "off" }));
    $("video-quality").addEventListener("change", e => update({ videoQuality: Number(e.target.value) }));
    $("video-size").addEventListener("input", e => update({ videoSize: Number(e.target.value) }));
    $("set-video-captions").addEventListener("change", e => update({ videoCaptions: e.target.checked }));
    $("set-video-auto").addEventListener("change", e => update({ videoAuto: e.target.checked }));
    $("video-tol").addEventListener("input", e => update({ videoTolerance: Number(e.target.value) }));
    $("forget-videos").addEventListener("click", () => {
      localStorage.removeItem("bl-videos");
      say("forget-status", "Saved video choices forgotten.");
    });
  }

  function bindData() {
    $("reset-layout").addEventListener("click", () => {
      BL.resetLayout();
      s = BL.load();
      say("data-status", "Player layout reset. It returns to the default place on the player page.");
    });

    $("reset-display").addEventListener("click", () => {
      s = BL.reset();
      showAll();
      say("data-status", "Display and customization reset.");
    });

    $("export").addEventListener("click", () => {
      const blob = new Blob([BL.exportText()], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "immersivelyrico-settings.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      say("data-status", "Settings exported.");
    });

    $("import-file").addEventListener("change", async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        BL.importText(await file.text());
        s = BL.load();
        showAll();
        say("data-status", "Settings imported.");
      } catch (err) {
        say("data-status", "Not imported: " + err.message);
      }
      e.target.value = "";
    });
  }

  // ---------- YouTube Music sign-in ----------
  async function youtubeRequest(path, body) {
    try {
      const r = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
      const data = await r.json();
      loadYoutubeAccount();              // the status and account follow every change
      return data;
    } catch (e) {
      return { ok: false, error: "Bridge not running." };
    }
  }

  // Shows whether YouTube Music is connected, and the account name and picture on the right.
  async function loadYoutubeAccount() {
    try {
      const a = await (await fetch("/api/youtube/account", { cache: "no-store" })).json();
      $("yt-name").textContent = a.connected ? (a.name || "Signed in") : "Not signed in";
      const state = $("yt-state");
      state.textContent = a.connected ? "Connected" : "Not connected";
      state.className = "yt-state " + (a.connected ? "on" : "off");
      const img = $("yt-avatar"), initial = $("yt-initial");
      if (a.connected && a.photo) {
        img.src = a.photo;
        img.hidden = false;
        initial.hidden = true;
      } else {
        img.removeAttribute("src");
        img.hidden = true;
        initial.textContent = a.connected && a.name ? a.name.trim().charAt(0).toUpperCase() : "?";
        initial.hidden = false;
      }
    } catch (e) {
      $("yt-state").textContent = "Bridge not running";
      $("yt-state").className = "yt-state off";
    }
  }

  let ytPoll = null;
  function watchYoutubeSignin() {
    clearInterval(ytPoll);
    ytPoll = setInterval(async () => {
      try {
        const r = await (await fetch("/api/youtube/status", { cache: "no-store" })).json();
        say("yt-signin-status", r.message || "");
        if (r.state === "done" || r.state === "failed") clearInterval(ytPoll);
        if (r.state === "done") {
          loadYoutubeAccount();
        }
      } catch (e) {
        clearInterval(ytPoll);
        say("yt-signin-status", "Bridge not running.");
      }
    }, 2000);
  }

  // ---------- Playlists ----------
  async function playlistRequest(path, body) {
    try {
      const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify(body || {}) });
      return await r.json();
    } catch (e) {
      return { ok: false, error: "Bridge not running." };
    }
  }

  function renderPlaylists(items) {
    const list = $("pl-list");
    list.textContent = "";
    if (!items.length) {
      say("pl-status", "No playlists yet. Paste a link above and press Add playlist.");
      return;
    }
    items.forEach(item => {
      const row = document.createElement("div");
      row.className = "cand";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = item.shown !== false;
      box.addEventListener("change", async () => {
        const r = await playlistRequest("/api/playlists/show", { id: item.id, shown: box.checked });
        if (r.playlists) renderPlaylists(r.playlists);
      });
      const body = document.createElement("div");
      body.className = "cand-body";
      const name = document.createElement("div");
      name.className = "cand-src";
      name.textContent = item.title || "Playlist";
      const count = document.createElement("div");
      count.className = "cand-sample";
      count.textContent = (item.count || 0) + " songs";
      body.append(name, count);
      const remove = document.createElement("button");
      remove.textContent = "Remove";
      remove.addEventListener("click", async () => {
        const r = await playlistRequest("/api/playlists/remove", { id: item.id });
        if (r.playlists) renderPlaylists(r.playlists);
      });
      row.append(box, body, remove);
      list.appendChild(row);
    });
    say("pl-status", items.length + " playlist" + (items.length === 1 ? "" : "s") + ".");
  }

  async function loadPlaylists() {
    try {
      const r = await (await fetch("/api/playlists", { cache: "no-store" })).json();
      renderPlaylists(r.playlists || []);
    } catch (e) {
      say("pl-status", "Bridge not running.");
    }
  }

  function bindPlaylists() {
    loadPlaylists();
    const show = $("pl-show");
    show.checked = BL.load().showPlaylistBtn !== false;
    const secs = $("sync-seconds"), secVal = $("sync-value");
    const cur = Number(BL.load().syncSeconds);
    secs.value = String(isFinite(cur) && cur >= 0.5 ? cur : 0.5);
    secVal.textContent = secs.value + " s";
    secs.addEventListener("input", () => {
      secVal.textContent = secs.value + " s";
      BL.save(Object.assign({}, BL.load(), { syncSeconds: Number(secs.value) }));
    });
    const resync = $("resync-state"), bar = $("show-sync-bar");
    resync.checked = BL.load().resyncState !== false;
    bar.checked = !!BL.load().showSyncBar;
    resync.addEventListener("change", () => BL.save(Object.assign({}, BL.load(), { resyncState: resync.checked })));
    bar.addEventListener("change", () => BL.save(Object.assign({}, BL.load(), { showSyncBar: bar.checked })));
    show.addEventListener("change", () => BL.save(Object.assign({}, BL.load(), { showPlaylistBtn: show.checked })));
    $("pl-add").addEventListener("click", async () => {
      say("pl-status", "Reading the playlist...");
      const r = await playlistRequest("/api/playlists/add", { url: $("pl-url").value });
      if (r.ok) {
        $("pl-url").value = "";
        renderPlaylists(r.playlists);
        say("pl-status", "Added " + (r.playlist.title || "the playlist") + ".");
      } else {
        say("pl-status", r.error || "Could not add that playlist.");
        if (r.playlists) renderPlaylists(r.playlists);
      }
    });
    $("pl-refresh").addEventListener("click", async () => {
      say("pl-status", "Refreshing playlists...");
      const r = await playlistRequest("/api/playlists/refresh", {});
      if (r.playlists) renderPlaylists(r.playlists);
      if (r.errors && r.errors.length) say("pl-status", r.errors.join(" "));
      else if (r.ok) say("pl-status", "Playlists refreshed.");
    });
  }

  function bindYoutube() {
    safe(loadYoutubeAccount);
    safe(bindPlaylists);
    $("yt-signin").addEventListener("click", async () => {
      say("yt-signin-status", "Opening the sign-in window...");
      const r = await youtubeRequest("/api/youtube/signin");
      if (r.ok) watchYoutubeSignin();
      else say("yt-signin-status", r.error || "Could not open the sign-in window.");
    });
  }

  function bindBridge() {
    $("output").addEventListener("change", e => sendBridge({ output: e.target.value }, "search-status"));
    $("word-first").addEventListener("change", e => sendBridge({ word_first: e.target.checked }, "search-status"));
    $("retry").addEventListener("change", e => sendBridge({ retry: e.target.checked }, "search-status"));
    $("fast").addEventListener("change", e => sendBridge({ fast: e.target.checked }, "search-status"));
    $("guarantee").addEventListener("change", e => sendBridge({ guarantee: e.target.checked }, "search-status"));
    $("save-lyrics").addEventListener("change", e => sendBridge({ save_lyrics: e.target.checked }, "search-status"));
    $("save-slow").addEventListener("change", e => sendBridge({ save_slow: e.target.checked }, "search-status"));
    $("test-run").addEventListener("click", async () => {
      const out = $("test-out");
      out.value = "Running...";
      try {
        const r = await (await fetch("/api/lyrics/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: $("test-title").value, artist: $("test-artist").value, source: $("test-source").value }),
        })).json();
        out.value = r.ok ? r.text : (r.error || "Could not run the test.");
      } catch (e) {
        out.value = "Bridge not running.";
      }
    });
    $("refresh-lyrics").addEventListener("click", async () => {
      say("search-status", "Searching...");
      try {
        const r = await (await fetch("/api/lyrics/refresh", { method: "POST" })).json();
        say("search-status", r.ok ? "Searching again. Lyrics appear on the player page." : r.error);
      } catch (e) {
        say("search-status", "Bridge not running.");
      }
    });
  }

  document.querySelectorAll(".tab[data-tab]").forEach(tab => {
    tab.addEventListener("click", () => showTab(tab.dataset.tab));
  });

  fillSelect("font-ui", BL.FONT_CHOICES);
  fillSelect("font-lyrics", BL.FONT_CHOICES);
  fillSelect("ls-current-font", CURRENT_FONTS);
  fillModes("ls-lyric-mode", LYRIC_MODES);
  fillModes("ls-current-mode", CURRENT_MODES);
  // The lyric style list comes from lyricstyle.js, so a new style shows up here by itself.
  const styleSel = $("lyric-style");
  styleSel.innerHTML = "";
  BLStyles.options().forEach(o => {
    const opt = document.createElement("option");
    opt.value = o.id;
    opt.textContent = o.label;
    styleSel.appendChild(opt);
  });
  // The example line moves on every 3 s, so each style shows its motion.
  setInterval(() => {
    if (document.hidden) return;     // no work while the window is in the background
    previewActive += 1;
    previewChangedAt = performance.now();
  }, 3000);
  bindDisplay();
  bindLook();
  bindVideo();
  bindData();
  bindBridge();
  function bindLyricScroll() {
    const scroll = $("lyrics-scroll"), seek = $("seek-on-click");
    scroll.checked = !!BL.load().lyricsScroll;
    seek.checked = BL.load().seekOnLyricClick !== false;
    scroll.addEventListener("change", () => BL.save(Object.assign({}, BL.load(), { lyricsScroll: scroll.checked })));
    seek.addEventListener("change", () => BL.save(Object.assign({}, BL.load(), { seekOnLyricClick: seek.checked })));
  }

  function bindLogout() {
    $("yt-logout").addEventListener("click", async () => {
      try { await fetch("/api/youtube/disconnect", { method: "POST" }); } catch (e) { /* bridge not running */ }
      say("yt-signin-status", "Logged out. Press Sign in to use another account.");
      loadYoutubeAccount();
    });
  }

  // Each section starts on its own: a failure in one (for example, no bridge running) does not stop the rest.
  function safe(fn) {
    try { const r = fn(); if (r && r.catch) r.catch(err => console.error(err)); }
    catch (err) { console.error(err); }
  }

  // The preview uses the same sizes and colours as the lyrics page.
  function updatePreview() {
    const st = BL.load();
    const box = $("music-preview");
    // The lyrics page saves its real lyric size; the preview uses it so the sizes match.
    let real = { px: 28 };
    try { real = Object.assign(real, JSON.parse(localStorage.getItem("bl-lyric-metrics") || "{}")); } catch (e) { /* none yet */ }
    box.style.fontSize = (real.px || 28) + "px";
    box.style.setProperty("--ms", String(st.musicScale / 100));
    box.style.setProperty("--note", String(st.musicNoteSize / 100));
    box.style.setProperty("--barh", String(st.musicBarHeight / 100));
    if (st.musicColor) box.style.setProperty("--note-c", st.musicColor); else box.style.removeProperty("--note-c");
    if (st.musicBarColor) box.style.setProperty("--bar-c", st.musicBarColor); else box.style.removeProperty("--bar-c");
    $("mp-track").style.width = Math.min(100, st.musicBarLength * (st.musicScale / 100)) + "%";
  }

  function bindRange(id, valId, key, suffix) {
    const el = $(id), val = $(valId);
    el.value = String(BL.load()[key] || el.min);
    val.textContent = el.value + suffix;
    el.addEventListener("input", () => {
      val.textContent = el.value + suffix;
      BL.save(Object.assign({}, BL.load(), { [key]: Number(el.value) }));
      updatePreview();
    });
  }

  function bindColour(id, resetId, key) {
    const el = $(id);
    el.value = BL.load()[key] || "#00b4ff";
    el.addEventListener("input", () => { BL.save(Object.assign({}, BL.load(), { [key]: el.value })); updatePreview(); });
    $(resetId).addEventListener("click", () => { BL.save(Object.assign({}, BL.load(), { [key]: "" })); updatePreview(); });
  }

  function bindDisplayExtras() {
    bindRange("music-scale", "music-scale-value", "musicScale", "%");
    bindRange("music-note", "music-note-value", "musicNoteSize", "%");
    bindRange("music-bar-h", "music-bar-h-value", "musicBarHeight", "%");
    bindRange("music-bar-l", "music-bar-l-value", "musicBarLength", "%");
    window.addEventListener("storage", (e) => { if (e.key === "bl-lyric-metrics") updatePreview(); });
    bindColour("music-color", "music-color-reset", "musicColor");
    bindColour("music-bar-color", "music-bar-color-reset", "musicBarColor");
    updatePreview();
  }
  safe(bindDisplayExtras);
  safe(bindLogout);
  safe(bindLyricScroll);
  safe(bindYoutube);
  bindHints();
  showAll();
  loadBridge();
  window.addEventListener("resize", () => { drawExample(); drawSamples(); });
})();
