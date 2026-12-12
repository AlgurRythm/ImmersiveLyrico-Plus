// Lyric styles. Each style decides how the lyric lines move and look: where each line sits,
// how it scrolls, how it fades, blurs, grows or glows. The styles draw nothing themselves; the
// player (player-1.js) and the Settings example ask a style for the pose of each line every frame.
//
// Each style declares its capabilities (caps: the groups of settings it uses) and its own extra
// settings (extra). A setting has a type: "range" (min, max, step, unit), "color", "toggle" or
// "choice". Values are saved per style in this browser under "bl-style-params".
//
// Load after common.js and before player-1.js: <script src="/Code/lyricstyle.js"></script>

window.BLStyles = (function () {
  "use strict";

  const DEG = 180 / Math.PI;
  const KEY = "bl-style-params";

  // ---------- Small helpers ----------
  function clamp(v, lo, hi) {
    if (lo === undefined) lo = 0;
    if (hi === undefined) hi = 1;
    if (!Number.isFinite(v)) return lo;
    return Math.min(hi, Math.max(lo, v));
  }

  function numberOr(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
  }

  // Prevent large frame delays from destabilizing animation.
  function safeDelta(dt) {
    return clamp(numberOr(dt, 0), 0, 0.1);
  }

  function validScrollState(state, goal) {
    if (!state || typeof state !== "object") return false;
    if (!Number.isFinite(state.cur)) state.cur = goal;
    if (!Number.isFinite(state.vel)) state.vel = 0;
    return true;
  }

  function emphasis(dist) {
    return clamp(1 - Math.abs(dist));
  }

  // A setting from the style's saved values, or the fallback when it is not set.
  function cv(c, name, fallback) {
    const cfg = c && c.cfg;
    return cfg && Number.isFinite(cfg[name]) ? cfg[name] : fallback;
  }

  // ---------- Scroll rules ----------
  // Each rule takes an optional cfg. A scrollRate or spring value in cfg replaces the default.
  const scrollRule = {
    steady(speed) {
      const base = Math.max(0, numberOr(speed, 3));
      return function (state, goal, dt, cfg) {
        if (!Number.isFinite(goal) || !validScrollState(state, goal)) return;
        const rate = cfg && Number.isFinite(cfg.scrollRate) ? Math.max(0, cfg.scrollRate) : base;
        const delta = safeDelta(dt);
        const gap = goal - state.cur;

        if (gap < -0.5) {
          state.cur = goal;
          state.vel = 0;
          return;
        }

        if (Math.abs(gap) < 0.0001 || delta === 0) return;

        const step = Math.max(rate, Math.abs(gap) * 4) * delta;
        state.cur += clamp(gap, -step, step);
      };
    },

    spring(K, C) {
      const baseK = Math.max(0, numberOr(K, 90));
      const baseC = Math.max(0, numberOr(C, 14));

      return function (state, goal, dt, cfg) {
        if (!Number.isFinite(goal) || !validScrollState(state, goal)) return;

        const stiffness = cfg && Number.isFinite(cfg.springStiffness) ? Math.max(0, cfg.springStiffness) : baseK;
        const damping = cfg && Number.isFinite(cfg.springDamping) ? Math.max(0, cfg.springDamping) : baseC;

        if (goal - state.cur < -0.5) {
          state.cur = goal;
          state.vel = 0;
          return;
        }

        let t = safeDelta(dt);

        while (t > 0) {
          const h = Math.min(t, 1 / 120);
          const acceleration =
            stiffness * (goal - state.cur) - damping * state.vel;

          state.vel += acceleration * h;
          state.cur += state.vel * h;
          t -= h;
        }

        if (
          Math.abs(goal - state.cur) < 0.0005 &&
          Math.abs(state.vel) < 0.001
        ) {
          state.cur = goal;
          state.vel = 0;
        }
      };
    },

    eased(rate) {
      const base = Math.max(0, numberOr(rate, 6.5));

      return function (state, goal, dt, cfg) {
        if (!Number.isFinite(goal) || !validScrollState(state, goal)) return;

        const smoothing = cfg && Number.isFinite(cfg.scrollRate) ? Math.max(0, cfg.scrollRate) : base;

        if (goal - state.cur < -0.5) {
          state.cur = goal;
          state.vel = 0;
          return;
        }

        const delta = safeDelta(dt);
        if (delta === 0 || smoothing === 0) return;

        state.cur +=
          (goal - state.cur) * (1 - Math.exp(-delta * smoothing));

        if (Math.abs(goal - state.cur) < 0.0005) {
          state.cur = goal;
        }
      };
    },
  };

  // ---------- Base pose ----------
  function basePose(c) {
    return {
      y: numberOr(c.anchor, 0) + numberOr(c.dist, 0) * numberOr(c.sp, 0),
      x: 0,
      z: 0,
      rotX: 0,
      scale: 1,
      size: 1,
      boost: Math.max(0, numberOr(c.boost, 0)),
      opacity: 1,
      blur: 0,
      glow: 0,
      wipe: true,
    };
  }

  // ---------- Settings: capabilities and extra settings ----------
  // A capability is a group of settings. A style lists the groups it uses in caps.
  const CAPS = {
    size: {
      title: "Size",
      params: [
        { key: "sizeBefore", label: "Size before drawn", type: "range", min: 50, max: 150, step: 5, def: 100, unit: "%",
          help: "How big lines that are not sung yet are, compared with normal." },
        { key: "sizeAfter", label: "Size after drawn", type: "range", min: 50, max: 150, step: 5, def: 100, unit: "%",
          help: "How big lines that have already been sung are, compared with normal." },
      ],
    },
    word: {
      title: "While a word is drawn",
      params: [
        { key: "wordLift", label: "Height the text drops while drawn", type: "range", min: -30, max: 30, step: 1, def: 0, unit: "px",
          help: "How far each word moves while it is sung. Negative lifts it, positive drops it." },
        { key: "wordGrow", label: "Size of text while drawn", type: "range", min: 0, max: 50, step: 1, def: 0, unit: "%",
          help: "How much bigger each word gets while it is sung." },
      ],
    },
    glow: {
      title: "Glow",
      params: [
        { key: "glowStrength", label: "Glow strength", type: "range", min: 0, max: 100, step: 5, def: 100, unit: "%",
          help: "How strong the glow is." },
        { key: "glowColour", label: "Glow colour", type: "color", def: "",
          help: "The glow colour. Clear it to use the accent colour." },
      ],
    },
    edge: {
      title: "Top and bottom",
      params: [
        { key: "edgeBand", label: "Blur height", type: "range", min: 5, max: 40, step: 1, def: 20, unit: "%",
          help: "How much of the top and bottom of the panel is blurred and shrunk." },
      ],
    },
    scroll: {
      title: "Movement",
      params: [
        { key: "scrollRate", label: "Scroll speed", type: "range", min: 1, max: 15, step: 0.5, def: 3, unit: "",
          help: "How quickly the lines move to the next line." },
      ],
    },
    spring: {
      title: "Spring",
      params: [
        { key: "springStiffness", label: "Spring stiffness", type: "range", min: 20, max: 200, step: 5, def: 90, unit: "",
          help: "How firmly the lines snap into place." },
        { key: "springDamping", label: "Spring settling", type: "range", min: 0, max: 40, step: 1, def: 14, unit: "",
          help: "Lower bounces more before it settles; higher settles at once." },
      ],
    },
  };

  // Extra settings used by one style only.
  const EXTRA = {
    focusGrow: { key: "focusGrow", label: "Size of the active line", type: "range", min: 0, max: 30, step: 1, def: 8, unit: "%",
      help: "How much bigger the line being sung is in Focus." },
    focusBlur: { key: "focusBlur", label: "Blur of distant lines", type: "range", min: 0, max: 60, step: 1, def: 24, unit: "%",
      help: "How strongly lines far from the active one blur in Focus." },
    wheelRadius: { key: "wheelRadius", label: "Size of the drum", type: "range", min: 50, max: 200, step: 5, def: 100, unit: "%",
      help: "How big the turning drum is in Wheel." },
    popBounce: { key: "popBounce", label: "Bounce when a line appears", type: "range", min: 0, max: 40, step: 1, def: 16, unit: "%",
      help: "How far a new line overshoots in Pop." },
    glowPulse: { key: "glowPulse", label: "Breathing pulse", type: "toggle", def: true,
      help: "The line being sung in Glow breathes in and out." },
    slideDistance: { key: "slideDistance", label: "Slide distance", type: "range", min: 0, max: 400, step: 10, def: 220, unit: "%",
      help: "How far lines travel sideways in Slide." },
    minimalFade: { key: "minimalFade", label: "Fade of distant lines", type: "range", min: 0, max: 100, step: 5, def: 60, unit: "%",
      help: "How quickly distant lines fade out in Minimal." },
  };

  // ---------- Styles ----------
  // caps: the capability groups the style uses. extra: its own settings. defaults: its starting values.
  const STYLES = {
    classic: {
      label: "Classic",
      description: "Plain lines that scroll steadily. The line being sung turns white.",
      align: "left",
      spacing: 1,
      perspective: 0,
      caps: ["size", "scroll", "edge"],
      extra: [],
      defaults: { scrollRate: 3 },
      scroll: scrollRule.steady(3),
      pose: basePose,
    },

    colourful: {
      label: "Colourful",
      description: "Like Classic, but the colours come from the album art.",
      align: "left",
      spacing: 1,
      perspective: 0,
      caps: ["size", "scroll", "edge"],
      extra: [],
      defaults: { scrollRate: 3 },
      scroll: scrollRule.steady(3),
      pose: basePose,
      albumColours: true,
    },

    spring: {
      label: "Spring motion",
      description: "The lines bounce into place with a soft overshoot.",
      align: "left",
      spacing: 1,
      perspective: 0,
      caps: ["size", "spring", "edge"],
      extra: [],
      defaults: { springStiffness: 90, springDamping: 14 },
      scroll: scrollRule.spring(90, 14),
      pose: basePose,
    },

    expressive: {
      label: "Expressive",
      description: "The line being sung grows and leans to the right; the rest stay put.",
      align: "left",
      spacing: 1,
      perspective: 0,
      caps: ["size", "scroll", "edge"],
      extra: [],
      defaults: { scrollRate: 3 },
      scroll: scrollRule.steady(3),

      pose(c) {
        const p = basePose(c);
        const e = emphasis(c.dist);

        p.boost = Math.max(0, numberOr(c.boost, 0.3));
        p.scale = 1 + 0.04 * e;
        p.x = e * numberOr(c.px, 0) * 0.6;

        return p;
      },
    },

    apple: {
      label: "Apple Music",
      description: "Left-aligned lines with a gentle glide. Distant lines soften and blur.",
      align: "left",
      spacing: 1.12,
      perspective: 0,
      caps: ["size", "scroll", "word", "edge"],
      extra: [],
      defaults: { scrollRate: 6.5 },
      scroll: scrollRule.eased(6.5),

      pose(c) {
        const p = basePose(c);
        const d = Math.abs(c.dist);
        const e = emphasis(c.dist);

        p.opacity = clamp(1 - 0.3 * d, 0.3, 1);
        p.blur =
          clamp((d - 0.3) * 1.5, 0, 3.5) *
          clamp(numberOr(c.blur, 0), 0, 1);

        p.scale = 1 + 0.03 * e;
        p.boost = 0.12;

        return p;
      },
    },

    spotify: {
      label: "Spotify",
      description: "Bold left-aligned lines with more space. The sung part fills word by word.",
      align: "left",
      spacing: 1.2,
      perspective: 0,
      caps: ["size", "scroll", "word", "edge"],
      extra: [],
      defaults: { scrollRate: 9 },
      scroll: scrollRule.eased(9),

      pose(c) {
        const p = basePose(c);
        p.boost = 0;
        return p;
      },
    },

    focus: {
      label: "Focus",
      description: "The active line is sharp and large. Distant lines blur out of focus.",
      align: "center",
      spacing: 1.05,
      perspective: 0,
      caps: ["size", "scroll", "word", "edge"],
      extra: ["focusGrow", "focusBlur"],
      defaults: { scrollRate: 5 },
      scroll: scrollRule.eased(5),

      pose(c) {
        const p = basePose(c);
        const d = Math.abs(c.dist);
        const e = emphasis(c.dist);

        p.scale = 1 + (cv(c, "focusGrow", 8) / 100) * e;
        p.blur =
          clamp(d * (cv(c, "focusBlur", 24) / 10), 0, 9) *
          (0.4 + 0.6 * clamp(numberOr(c.blur, 0), 0, 1));

        p.opacity = clamp(1 - 0.22 * d, 0.25, 1);
        p.boost = 0;

        return p;
      },
    },

    wheel: {
      label: "Wheel",
      description: "Lines sit on a turning drum and curve away in depth.",
      align: "center",
      spacing: 1,
      perspective: 700,
      caps: ["size", "scroll", "edge"],
      extra: ["wheelRadius"],
      defaults: { scrollRate: 8 },
      scroll: scrollRule.eased(8),

      pose(c) {
        const p = basePose(c);
        const sp = numberOr(c.sp, 0);
        const dist = numberOr(c.dist, 0);
        const anchor = numberOr(c.anchor, 0);

        const R = sp * 2.1 * (cv(c, "wheelRadius", 100) / 100);
        const a = clamp(dist * 0.42, -1.35, 1.35);

        p.y = anchor + Math.sin(a) * R;
        p.z = (Math.cos(a) - 1) * R;
        p.rotX = -a * DEG * 0.9;
        p.opacity = clamp(Math.pow(Math.cos(a), 4), 0.15, 1);
        p.boost = 0;

        return p;
      },
    },

    pop: {
      label: "Pop",
      description: "Each new line springs out to full size and settles with a small bounce.",
      align: "center",
      spacing: 1,
      perspective: 0,
      caps: ["size", "spring", "word", "edge"],
      extra: ["popBounce"],
      defaults: { springStiffness: 70, springDamping: 11 },
      scroll: scrollRule.spring(70, 11),

      pose(c) {
        const p = basePose(c);
        const e = emphasis(c.dist);
        const t = Math.max(0, numberOr(c.activeAge, 0));
        const amount = cv(c, "popBounce", 16) / 100;

        const bounce =
          amount * Math.exp(-4.5 * t) * Math.cos(9 * t) * e;

        p.scale = 1 + 0.06 * e + bounce;
        p.opacity = clamp(1 - 0.2 * Math.abs(c.dist), 0.35, 1);
        p.boost = 0.1;

        return p;
      },
    },

    glow: {
      label: "Glow",
      description: "The active line breathes with a soft glow in the accent colour.",
      align: "center",
      spacing: 1,
      perspective: 0,
      caps: ["size", "scroll", "word", "glow", "edge"],
      extra: ["glowPulse"],
      defaults: { scrollRate: 7, glowStrength: 100, glowColour: "" },
      scroll: scrollRule.eased(7),

      pose(c) {
        const p = basePose(c);
        const e = emphasis(c.dist);
        const pulsing = !(c.cfg && c.cfg.glowPulse === false);
        const pulse = pulsing
          ? 0.5 + 0.5 * Math.sin(numberOr(c.now, 0) * 2.4)
          : 1;

        p.glow = e * (0.55 + 0.45 * pulse);
        p.scale = 1 + 0.04 * e;
        p.opacity = clamp(1 - 0.2 * Math.abs(c.dist), 0.35, 1);
        p.boost = 0.08;

        return p;
      },
    },

    minimal: {
      label: "Minimal",
      description: "Only nearby lines remain visible; distant lines fade away.",
      align: "center",
      spacing: 1.5,
      perspective: 0,
      caps: ["size", "scroll", "edge"],
      extra: ["minimalFade"],
      defaults: { scrollRate: 8 },
      scroll: scrollRule.eased(8),

      pose(c) {
        const p = basePose(c);
        const d = Math.abs(c.dist);
        const e = emphasis(c.dist);

        p.opacity = clamp(1 - (cv(c, "minimalFade", 60) / 100) * d, 0, 1);
        p.blur =
          clamp((d - 1) * 4, 0, 4) *
          clamp(numberOr(c.blur, 0), 0, 1);

        p.scale = 1 + 0.05 * e;
        p.boost = 0.1;

        return p;
      },
    },

    slide: {
      label: "Slide",
      description: "Upcoming lines slide in from the right; previous lines slide out left.",
      align: "center",
      spacing: 1,
      perspective: 0,
      caps: ["size", "scroll", "edge"],
      extra: ["slideDistance"],
      defaults: { scrollRate: 6 },
      scroll: scrollRule.eased(6),

      pose(c) {
        const p = basePose(c);
        const d = clamp(numberOr(c.dist, 0), -2, 2);

        p.x = d * numberOr(c.px, 0) * 2.2 * (cv(c, "slideDistance", 220) / 220);
        p.opacity = clamp(1 - 0.3 * Math.abs(c.dist), 0.2, 1);
        p.boost = 0.1;

        return p;
      },
    },
  };

  // ---------- Word effects: how one word changes while it is being sung ----------
  // c: { p (0 to 1 through the word), t (seconds since the word began), dur, k, count, now }
  // Returns { y (px), scale, glow (0 to 1) }. Only word-timed lyrics have words to animate.
  function hump(p) { return Math.sin(Math.PI * clamp(p)); }
  function smooth(t) { t = clamp(t); return t * t * (3 - 2 * t); }

  STYLES.apple.word = function (c) {
    const h = hump(c.p);
    return { y: -2 * h, scale: 1 + 0.03 * h, glow: 0 };
  };

  STYLES.focus.word = function (c) {
    const h = hump(c.p);
    return { y: 0, scale: 1 + 0.06 * h, glow: 0 };
  };

  STYLES.pop.word = function (c) {
    const h = hump(c.p);
    return { y: 0, scale: 1 + 0.18 * h, glow: 0 };
  };

  STYLES.glow.word = function (c) {
    const h = hump(c.p);
    return { y: 0, scale: 1 + 0.05 * h, glow: h };
  };

  STYLES.bounce = {
    label: "Bounce",
    description: "Each word hops up as it is sung and lands back in place.",
    align: "center",
    spacing: 1,
    perspective: 0,
    caps: ["size", "scroll", "word", "edge"],
    extra: [],
    defaults: { scrollRate: 7 },
    scroll: scrollRule.eased(7),
    pose: basePose,
    word(c) {
      return { y: -12 * hump(c.p), scale: 1 + 0.04 * hump(c.p), glow: 0 };
    },
  };

  const ORDER = [
    "classic",
    "apple",
    "spotify",
    "focus",
    "wheel",
    "pop",
    "bounce",
    "glow",
    "minimal",
    "slide",
  ];

  // ---------- Saved settings per style ----------
  function key(id) {
    return STYLES[id] ? id : "classic";
  }

  // The settings a style offers, in the order of its capabilities, each with its current default.
  function paramDefs(sid) {
    const style = STYLES[sid];
    const list = [];
    for (const cap of style.caps || []) {
      for (const p of CAPS[cap].params) {
        list.push(Object.assign({}, p, { group: CAPS[cap].title }));
      }
    }
    for (const name of style.extra || []) {
      list.push(Object.assign({}, EXTRA[name], { group: "Style" }));
    }
    return list.map((p) => {
      const d = style.defaults && Object.prototype.hasOwnProperty.call(style.defaults, p.key)
        ? style.defaults[p.key] : p.def;
      return Object.assign({}, p, { def: d });
    });
  }

  function readSaved() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || "{}");
      return v && typeof v === "object" ? v : {};
    } catch (e) {
      return {};
    }
  }

  let saved = readSaved();
  const cache = {};

  function writeSaved() {
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { /* storage blocked */ }
  }

  // Keeps a value inside what its type allows. Anything else gives the default.
  function validate(def, v) {
    if (v === undefined || v === null) return def.def;
    if (def.type === "range") {
      const n = Number(v);
      return Number.isFinite(n) ? clamp(n, def.min, def.max) : def.def;
    }
    if (def.type === "toggle") return typeof v === "boolean" ? v : def.def;
    if (def.type === "color") {
      if (v === "") return "";
      return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : def.def;
    }
    if (def.type === "choice") {
      return (def.options || []).some((o) => o[0] === v) ? v : def.def;
    }
    return def.def;
  }

  // The current values for a style (never change the object returned).
  function config(id) {
    const sid = key(id);
    if (!cache[sid]) {
      const out = {};
      const mine = saved[sid] || {};
      for (const def of paramDefs(sid)) out[def.key] = validate(def, mine[def.key]);
      cache[sid] = out;
    }
    return cache[sid];
  }

  function params(id) {
    return paramDefs(key(id));
  }

  // Saves one setting for a style. Returns false if the style has no such setting.
  function setParam(id, name, value) {
    const sid = key(id);
    const def = paramDefs(sid).find((d) => d.key === name);
    if (!def) return false;
    saved[sid] = Object.assign({}, saved[sid], { [name]: validate(def, value) });
    delete cache[sid];
    writeSaved();
    return true;
  }

  function resetParams(id) {
    const sid = key(id);
    delete saved[sid];
    delete cache[sid];
    writeSaved();
  }

  // Another page changed the settings: read them again.
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("storage", (e) => {
      if (e.key !== KEY) return;
      saved = readSaved();
      for (const k of Object.keys(cache)) delete cache[k];
    });
  }

  // ---------- Engine: what the player calls ----------
  function share(cfg, name) {
    return Number.isFinite(cfg[name]) ? cfg[name] / 100 : 1;
  }

  // The pose of one line. Adds the Size before / Size after settings and the glow strength.
  function linePose(id, c) {
    const sid = key(id);
    const cfg = config(sid);
    const dist = numberOr(c.dist, 0);
    const p = STYLES[sid].pose(Object.assign({}, c, { cfg }));

    // Lines not yet sung use Size before, lines already sung use Size after. The line being
    // sung (distance 0) keeps its normal size.
    const near = Math.min(1, Math.abs(dist));
    const f = dist > 0 ? share(cfg, "sizeBefore") : dist < 0 ? share(cfg, "sizeAfter") : 1;
    p.size *= 1 + (f - 1) * near;

    if (Number.isFinite(cfg.glowStrength)) p.glow *= cfg.glowStrength / 100;
    return p;
  }

  // The effect on one word being drawn: the style's own effect, plus Height dropped and Size
  // while drawn. Returns null when there is nothing to apply.
  function wordFx(id, c) {
    const sid = key(id);
    const style = STYLES[sid];
    const cfg = config(sid);
    const lift = Number.isFinite(cfg.wordLift) ? cfg.wordLift : 0;
    const grow = Number.isFinite(cfg.wordGrow) ? cfg.wordGrow : 0;
    if (!style.word && !lift && !grow) return null;

    const base = style.word ? style.word(c) : { y: 0, scale: 1, glow: 0 };
    const h = hump(c.p);
    const glowShare = Number.isFinite(cfg.glowStrength) ? cfg.glowStrength / 100 : 1;
    return {
      y: base.y + lift * h,
      scale: base.scale * (1 + (grow / 100) * h),
      glow: base.glow * glowShare,
    };
  }

  // Moves the scroll state of a style one frame toward the goal line.
  function step(id, state, goal, dt) {
    const sid = key(id);
    STYLES[sid].scroll(state, goal, dt, config(sid));
  }

  // ---------- Public helpers ----------
  function get(id) {
    return STYLES[id] || STYLES.classic;
  }

  function options() {
    return ORDER.map((id) => ({
      id,
      label: STYLES[id].label,
      description: STYLES[id].description,
    }));
  }

  function transform(p) {
    p = p || {};

    const x = numberOr(p.x, 0);
    const z = numberOr(p.z, 0);
    const rotX = numberOr(p.rotX, 0);
    const scale = numberOr(p.scale, 1);

    return (
      `translate3d(${x.toFixed(1)}px,0,${z.toFixed(1)}px) ` +
      `rotateX(${rotX.toFixed(2)}deg) scale(${scale.toFixed(3)})`
    );
  }

  // glowColour: the colour of the glow (a CSS colour or variable). Empty = the accent colour.
  function filter(p, edgePx, outline, glowColour) {
    p = p || {};

    const parts = [];

    if (outline) parts.push(outline);

    const blur =
      Math.max(0, numberOr(p.blur, 0)) +
      Math.max(0, numberOr(edgePx, 0));

    const glow = clamp(numberOr(p.glow, 0), 0, 1);

    if (blur > 0.2) {
      parts.push(`blur(${blur.toFixed(1)}px)`);
    }

    if (glow > 0.02) {
      parts.push(
        `drop-shadow(0 0 ${(6 + 10 * glow).toFixed(1)}px ${glowColour || "var(--accent)"})`
      );
    }

    return parts.join(" ");
  }

  return {
    get,
    options,
    transform,
    filter,
    ids: ORDER.slice(),
    emphasis,
    scrollRule,
    params,
    config,
    setParam,
    resetParams,
    linePose,
    wordFx,
    step,
  };
})();
