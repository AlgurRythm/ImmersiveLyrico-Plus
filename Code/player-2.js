// Player part 2: music video, dialogs (video, menu, lyric search, console), layout editor and the frame loop. Load after player-1.js.
"use strict";
  let albumVideo = null;     // the video in place of the album picture
  let bgVideo = null;        // the video behind the player
  let videoId = null;        // the video chosen for the current track
  let mountedKey = null;     // what the videos were built for; a change rebuilds them
  let autoFor = null;        // track id an automatic video search has been started for
  let videoError = "";       // why the last automatic search found nothing, shown in Search video

  function wantsAlbumVideo() { return !!D.setting("albumVideo", false); }
  function wantsBgVideo() { return D.setting("backdrop", "off") === "video"; }

  function applyVinyl() {
    const on = !!D.setting("vinyl", false);
    $("art").classList.toggle("vinyl", on);
    $("m-vinyl").textContent = "Spinning vinyl: " + (on ? "on" : "off");
    $("m-video").textContent = "Album as video: " + (wantsAlbumVideo() ? "on" : "off");
  }

  function videoChoices() {
    try { return JSON.parse(localStorage.getItem("bl-videos") || "{}") || {}; } catch (e) { return {}; }
  }

  function rememberVideo(trackId, id) {
    const all = videoChoices();
    all[trackId] = id;
    try { localStorage.setItem("bl-videos", JSON.stringify(all)); } catch (e) { /* storage full */ }
  }

  // The video is 16:9 and as tall as the album slot; the slot takes that height, so the picture's
  // height and the album's height are the same. Centred on the slot, and never wider than the column.
  function syncVideoSize() {
    const part = $("part-art"), box = $("videobox");
    if (!albumVideo) {
      part.style.width = "";
      box.style.left = "";
      box.style.width = "";
      box.style.height = "";
      return;
    }
    const colW = document.querySelector(".side").clientWidth;
    if (!colW) return;
    const videoW = Math.min(colW, 520);
    const h = Math.round(videoW * 9 / 16);
    part.style.width = h + "px";
    box.style.width = videoW + "px";
    box.style.height = h + "px";
    box.style.left = ((h - videoW) / 2) + "px";
  }

  function videoHeight() {
    return Number(D.setting("videoQuality", 360)) || 360;
  }

  function mountVideos() {
    if (wantsAlbumVideo()) {
      albumVideo = BLVideo.create($("videobox"), videoId, {
        blur: artUrl(640),
        glow: glowTint(),
        quality: videoHeight(),
        captions: !!D.setting("videoCaptions", false),
        scale: Number(D.setting("videoSize", 100)) || 100,
        onError: (code) => {                       // cannot play: the album picture comes back
          videoError = "The video could not play (browser error " + code + "). The bridge window shows the reason.";
          console.warn("[video]", videoError);
          unmountVideos();
        },
      });
      $("videobox").hidden = false;
      $("art").hidden = true;
      syncVideoSize();
    }
    if (wantsBgVideo()) bgVideo = BLVideo.create($("backdrop"), videoId, { quality: videoHeight() });
  }

  function unmountVideos() {
    if (albumVideo) albumVideo.destroy();
    if (bgVideo) bgVideo.destroy();
    albumVideo = null;
    bgVideo = null;
    $("videobox").hidden = true;
    $("art").hidden = false;
  }

  const VIDEO_TRIES = 6;            // Guarantee mode: video searches after a miss
  const VIDEO_RETRY_MS = 20000;     // wait between them
  let videoTriesFor = null;
  let videoTries = 0;

  // The Guarantee setting is kept by the bridge, so ask it.
  async function guaranteeOn() {
    try {
      return !!(await (await fetch("/api/settings", { cache: "no-store" })).json()).guarantee;
    } catch (e) {
      return false;
    }
  }

  async function autoSearch(track) {
    if (!D.setting("videoAuto", true)) return;
    if (autoFor === track.id) return;
    autoFor = track.id;
    try {
      const data = await (await fetch("/api/video/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: track.title, artist: track.artist, duration: track.duration || null,
                               tolerance: D.setting("videoTolerance", 8) }),
      })).json();
      const now = D.currentTrack();
      if (!data.ok) videoError = data.error || "Video search failed.";
      else if (!data.best) videoError = data.error || "No playable video matched this song.";
      if (!data.ok || !data.best) {
        // Guarantee: try the video again a few times while this song is still playing.
        if (videoTriesFor !== track.id) {
          videoTriesFor = track.id;
          videoTries = 0;
        }
        if (now && now.id === track.id && videoTries < VIDEO_TRIES && await guaranteeOn()) {
          videoTries += 1;
          setTimeout(() => {
            if (D.currentTrack() && D.currentTrack().id === track.id) {
              autoFor = null;
              autoSearch(track);
            }
          }, VIDEO_RETRY_MS);
        }
        return;
      }
      if (!now || now.id !== track.id) return;
      if (videoChoices()[track.id]) return;          // the user already chose one
      rememberVideo(track.id, data.best);            // the automatic match, until the user picks another
      mountedKey = null;
      refreshVideos();
    } catch (e) {
      videoError = "Bridge not running. Start bridge.py, then reload this page.";
    }
  }

  function refreshVideos() {
    const t = D.currentTrack();
    videoId = t ? (videoChoices()[t.id] || null) : null;
    loadOffsets();
    const key = [t ? t.id : "", videoId || "", wantsAlbumVideo(), wantsBgVideo(),
                 videoHeight(), !!D.setting("videoCaptions", false), glowTint()].join("|");
    if (key === mountedKey) {
      applyBackdrop(t ? artUrl(640, "bg") : null);
      if (albumVideo) albumVideo.setScale(Number(D.setting("videoSize", 100)) || 100);
      syncVideoSize();
      return;
    }
    mountedKey = key;
    unmountVideos();
    if (!t) {
      applyBackdrop(null);
      return;
    }
    if (videoId) {
      mountVideos();
    } else if (wantsAlbumVideo() || wantsBgVideo()) {
      autoFor = null;
      autoSearch(t);
    }
    applyBackdrop(artUrl(640, "bg"));
  }

  function syncVideos(pos) {
    if (albumVideo) albumVideo.sync(pos, D.isPlaying());
    if (bgVideo) bgVideo.sync(pos, D.isPlaying());
  }

  function openVideoSearch() {
    const track = D.currentTrack();
    if (!track) return;
    $("v-title").value = track.title || "";
    $("v-artist").value = track.artist || "";
    $("v-result").textContent = videoError;
    $("v-list").innerHTML = "";
    $("video-dialog").showModal();
  }

  function formatLength(seconds) {
    const m = Math.floor(seconds / 60), s = Math.floor(seconds % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function renderVideos(videos, bestId) {
    const box = $("v-list");
    box.innerHTML = "";
    if (!videos.length) {
      $("v-result").textContent = "No videos found. Try another name or artist.";
      return;
    }
    $("v-result").textContent = videos.length + " found. Choose one to use:";
    videos.forEach((v) => {
      const row = document.createElement("div");
      row.className = "cand";
      const img = document.createElement("img");
      img.src = v.thumb || "";
      img.alt = "";
      const body = document.createElement("div");
      body.className = "cand-body";
      const head = document.createElement("div");
      head.className = "cand-src";
      head.textContent = (v.id === bestId ? "\u2605 " : "") + v.title;
      const channel = document.createElement("div");
      channel.className = "cand-sample";
      channel.textContent = v.channel + (v.duration ? "   \u00b7   " + formatLength(v.duration) : "");
      body.append(head, channel);
      const use = document.createElement("button");
      use.textContent = "Use";
      use.addEventListener("click", () => {
        const track = D.currentTrack();
        if (!track) return;
        rememberVideo(track.id, v.id);
        mountedKey = null;
        refreshVideos();
        if (wantsAlbumVideo() || wantsBgVideo()) {
          $("video-dialog").close();
        } else {
          $("v-result").textContent = "Saved. Turn on Album as video in the menu, or choose Music video behind player in Settings.";
        }
      });
      row.append(img, body, use);
      box.appendChild(row);
    });
  }

  async function runVideoSearch() {
    const title = $("v-title").value.trim();
    const artist = $("v-artist").value.trim();
    if (!title) {
      $("v-result").textContent = "Enter a name.";
      return;
    }
    $("v-result").textContent = "Searching YouTube...";
    $("v-list").innerHTML = "";
    try {
      const data = await (await fetch("/api/video/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, artist, duration: (D.currentTrack() || {}).duration || null,
                             tolerance: D.setting("videoTolerance", 8) }),
      })).json();
      if (!data.ok) {
        $("v-result").textContent = data.error || "Could not search.";
        return;
      }
      renderVideos(data.videos, data.best);
    } catch (e) {
      $("v-result").textContent = "Bridge not running.";
    }
  }


  function bindVideo() {
    $("m-vinyl").addEventListener("click", () => {
      setMenu(false);
      D.saveSetting("vinyl", !D.setting("vinyl", false));
      applyVinyl();
    });
    $("m-video").addEventListener("click", () => {
      setMenu(false);
      D.saveSetting("albumVideo", !wantsAlbumVideo());
      applyVinyl();
      refreshVideos();
    });
    $("m-video-search").addEventListener("click", () => {
      setMenu(false);
      openVideoSearch();
    });
    $("v-go").addEventListener("click", runVideoSearch);
    $("v-close").addEventListener("click", () => $("video-dialog").close());
    $("m-offset").addEventListener("click", () => {
      setMenu(false);
      openOffset();
    });
    $("lo-minus").addEventListener("click", () => nudge("lyrics", -offStep));
    $("lo-plus").addEventListener("click", () => nudge("lyrics", offStep));
    $("vo-minus").addEventListener("click", () => nudge("video", -offStep));
    $("vo-plus").addEventListener("click", () => nudge("video", offStep));
    $("ao-minus").addEventListener("click", () => nudgeAudio(-offStep));
    $("ao-plus").addEventListener("click", () => nudgeAudio(offStep));
    document.querySelectorAll("#off-step .chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        offStep = Number(chip.dataset.step);
        renderOffsets();
      });
    });
    $("off-scope").addEventListener("change", (e) => {
      offsetScope = e.target.value;
      loadOffsets();
    });
    $("off-reset").addEventListener("click", () => {
      offsets = { lyrics: 0, video: 0 };
      saveOffsets();
      renderOffsets();
    });
    $("off-close").addEventListener("click", closeOffset);
    $("m-import").addEventListener("click", () => {
      setMenu(false);
      if (!D.currentTrack()) return;
      $("lrc-file").click();
    });
    $("lrc-file").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      const t = D.currentTrack();
      if (!file || !t) return;
      const ok = D.importLrc(t.id, await file.text());
      if (!ok) window.alert("That file has no timed lines (for example [00:12.30]Lyric text).");
    });
    $("m-export").addEventListener("click", () => {
      setMenu(false);
      const text = D.exportLrcText();
      const t = D.currentTrack();
      if (!text || !t) {
        window.alert("There are no lyrics on screen to export.");
        return;
      }
      const name = `${t.artist || "Unknown"} - ${t.title || "Track"}`.replace(/[\\/:*?"<>|]/g, "") + ".lrc";
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    $("m-clear-lrc").addEventListener("click", () => {
      setMenu(false);
      const t = D.currentTrack();
      if (t) D.removeImported(t.id);
    });

    // Info: what is known about the song that is playing.
    function fmtLength(seconds) {
      const s = Math.round(seconds);
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    }
    function infoRows(data) {
      const t = data.track;
      if (!t) return [["Playing", "Nothing is playing."]];
      const v = data.video;
      const l = data.lyrics || {};
      const rows = [
        ["Title", t.title || "—"],
        ["Artist", t.artist || "—"],
        ["Album", t.album || "—"],
        ["Player app", t.app || "—"],
        ["Audio length", t.duration ? fmtLength(t.duration) : "not known"],
        ["Lyrics", l.status === "found" ? "found" : (l.status || "—")],
        ["Lyrics source", l.source || "—"],
        ["Lyric type", l.kind === "word" ? "word by word" : (l.kind === "line" ? "line by line" : "—")],
        ["Time to load lyrics", l.loadSeconds != null ? `${l.loadSeconds} s` : "—"],
        ["Video", v ? (v.title || "found") : "none found"],
      ];
      if (v && v.channel) rows.push(["Video channel", v.channel]);
      if (v && v.length) rows.push(["Video length", fmtLength(v.length)]);
      if (v && v.id) rows.push(["Video link", `https://www.youtube.com/watch?v=${v.id}`]);
      return rows;
    }
    function fillInfo(rows) {
      const box = $("info-body");
      box.replaceChildren(...rows.flatMap(([k, val]) => {
        const dt = document.createElement("dt");
        dt.textContent = k;
        const dd = document.createElement("dd");
        dd.textContent = val;
        return [dt, dd];
      }));
    }
    $("m-info").addEventListener("click", async () => {
      setMenu(false);
      fillInfo([["Playing", "Loading..."]]);
      $("info-dialog").showModal();
      try {
        const data = await (await fetch("/api/info", { cache: "no-store" })).json();
        fillInfo(infoRows(data));
      } catch (e) {
        fillInfo([["Bridge", "The bridge is not running."]]);
      }
    });
    $("info-close").addEventListener("click", () => $("info-dialog").close());
    $("m-art").addEventListener("click", () => {
      setMenu(false);
      openArt();
    });
    $("art-go").addEventListener("click", artSearch);
    $("art-back").addEventListener("click", () => showArtStep("confirm"));
    $("art-auto").addEventListener("click", artAutomatic);
    $("art-auto2").addEventListener("click", artAutomatic);
    $("art-close").addEventListener("click", () => $("art-dialog").close());
    $("art-close2").addEventListener("click", () => $("art-dialog").close());
  }

  // ---------- Menu and search ----------
  // The menu fades and drops in when it opens, and rises back out when it closes.
  let menuHideTimer = null;
  function setMenu(open) {
    view.menuOpen = open;
    const menu = $("menu");
    clearTimeout(menuHideTimer);
    if (open) {
      menu.hidden = false;
      // Wait one frame so the browser sees the closed state first; then the transition plays.
      requestAnimationFrame(() => requestAnimationFrame(() => menu.classList.add("open")));
    } else {
      menu.classList.remove("open");
      menuHideTimer = setTimeout(() => { if (!view.menuOpen) menu.hidden = true; }, 220);
    }
  }

  function openSearch() {
    const track = D.currentTrack();
    if (!track) return;
    $("s-title").value = track.title || "";
    $("s-artist").value = track.artist || "";
    $("s-current").textContent = `Playing now: ${track.title} - ${track.artist || ""}`;
    $("s-result").textContent = "";
    showSearchStep("confirm");
    $("search-dialog").showModal();
  }

  function bindMenu() {
    $("menu-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      if (view.editing) return;
      setMenu(!view.menuOpen);
    });
    document.addEventListener("click", (e) => {
      if (view.menuOpen && !$("menu").contains(e.target)) setMenu(false);
    });
    $("m-lyrics").addEventListener("click", () => {
      D.saveSetting("showLyrics", !D.setting("showLyrics", true));
      applyLyricVisibility();
      setMenu(false);
    });
    $("m-refresh").addEventListener("click", () => {
      setMenu(false);
      D.refreshLyrics();
    });
    $("m-search").addEventListener("click", () => {
      setMenu(false);
      openSearch();
    });
    $("m-edit").addEventListener("click", () => {
      setMenu(false);
      setEditing(true);
    });
    $("m-console").addEventListener("click", () => {
      setMenu(false);
      $("console-dialog").showModal();
      $("c-input").focus();
    });
  }

  function showSearchStep(step) {
    $("s-step-confirm").hidden = step !== "confirm";
    $("s-step-choose").hidden = step !== "choose";
  }

  // ---------- Search results, one source at a time ----------
  // The page asks the bridge for what has been found so far. Each new lyric is added below the
  // ones before it, so the first one found is at the top.
  let watchTimer = null;
  let shownCount = 0;

  function stopWatching() {
    clearTimeout(watchTimer);
    watchTimer = null;
  }

  function startWatching() {
    stopWatching();
    shownCount = 0;
    $("s-candidates").innerHTML = "";
    $("s-choose-info").textContent = "Searching...";
    const tick = async () => {
      const st = await D.candidateStatus();
      if (!st || !st.ok) {
        $("s-choose-info").textContent = (st && st.error) || "Could not read the search.";
        stopWatching();
        return;
      }
      showStatus(st);
      if (st.running) watchTimer = setTimeout(tick, 500);
      else stopWatching();
    };
    tick();
  }

  function showStatus(st) {
    const list = st.candidates || [];
    const n = list.length;
    if (st.running) {
      $("s-choose-info").textContent = `Searching ${st.current || "sources"}... ${n} found so far.`;
    } else if (n === 0) {
      $("s-choose-info").textContent = "No source has lyrics for this song. Try another name or artist.";
    } else {
      $("s-choose-info").textContent = `Search finished. ${n} ${n === 1 ? "source" : "sources"} found lyrics. Choose one to use:`;
    }
    for (let i = shownCount; i < n; i++) addCandidateRow(list[i], i);
    shownCount = n;
  }

  function addCandidateRow(c, n) {
    const box = $("s-candidates");
    const row = document.createElement("div");
    row.className = "cand";
    const body = document.createElement("div");
    body.className = "cand-body";
    const head = document.createElement("div");
    head.className = "cand-src";
    head.textContent = `${n === 0 ? "First found \u00b7 " : ""}${c.source} \u00b7 ${c.word ? "word by word" : "line by line"} \u00b7 ${c.count} lines`;
    const sample = document.createElement("div");
    sample.className = "cand-sample";
    (c.sample.length ? c.sample : ["(no text)"]).forEach((text) => {
      const line = document.createElement("span");
      line.textContent = text;
      sample.appendChild(line);
    });
    body.append(head, sample);
    const buttons = document.createElement("div");
    buttons.className = "cand-buttons";
    const expand = document.createElement("button");
    expand.textContent = "Expand";
    expand.addEventListener("click", () => openLyricsView(c));
    const use = document.createElement("button");
    use.textContent = "Use";
    use.addEventListener("click", async () => {
      use.disabled = true;
      const data = await D.chooseCandidate(c.index);
      if (data && data.ok) {
        head.textContent += " \u00b7 Used";
        use.textContent = "Used";
        $("s-choose-info").textContent = `Using ${c.source} lyrics.`;
        setTimeout(() => $("search-dialog").close(), 900);
      } else {
        use.disabled = false;
        $("s-choose-info").textContent = (data && data.error) || "Could not use that choice.";
      }
    });
    buttons.append(expand, use);
    row.append(body, buttons);
    box.appendChild(row);
  }

  // The full lyrics of one result, in a bigger window that scrolls. X closes it.
  function openLyricsView(c) {
    $("lv-title").textContent = `${c.source} \u00b7 ${c.count} lines`;
    const body = $("lv-body");
    body.innerHTML = "";
    const lines = c.lines && c.lines.length ? c.lines : c.sample;
    if (!c.lines || !c.lines.length) {
      const note = document.createElement("p");
      note.className = "lv-note";
      note.textContent = "Showing the sample only. The full text comes once the search sends it.";
      body.appendChild(note);
    }
    lines.forEach((text) => {
      const p = document.createElement("div");
      p.className = "lv-line";
      p.textContent = text;
      body.appendChild(p);
    });
    $("lyrics-view").showModal();
  }

  // ---------- Console: runs JavaScript against the live player ----------
  function showValue(v) {
    if (v === undefined) return "undefined";
    if (typeof v === "string") return v;
    if (typeof v === "function") return "[function]";
    try {
      return JSON.stringify(v, (k, val) => (typeof val === "function" ? "[function]" : val), 2);
    } catch (e) {
      return String(v);
    }
  }

  function runConsole() {
    const out = [];
    const originalLog = console.log;
    const originalError = console.error;
    const capture = (...args) => out.push(args.map(showValue).join(" "));
    console.log = capture;
    console.error = capture;
    try {
      const value = (0, eval)($("c-input").value);   // indirect eval: runs in the page's global scope
      if (value && typeof value.then === "function") {
        out.push("(promise: waiting...)");
        value.then((resolved) => {
          out.push("resolved: " + showValue(resolved));
          $("c-output").textContent = out.join("\n");
        }, (err) => {
          out.push("rejected: " + (err && err.message ? err.message : showValue(err)));
          $("c-output").textContent = out.join("\n");
        });
      } else if (value !== undefined) {
        out.push(showValue(value));
      }
    } catch (e) {
      out.push("Error: " + e.message);
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
    $("c-output").textContent = out.join("\n") || "(no output)";
  }

  function bindConsole() {
    $("c-run").addEventListener("click", runConsole);
    $("c-clear").addEventListener("click", () => {
      $("c-output").textContent = "";
    });
    $("c-close").addEventListener("click", () => $("console-dialog").close());
    $("c-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        runConsole();
      }
    });
  }

  function bindSearch() {
    $("s-use").addEventListener("click", () => {
      const track = D.currentTrack();
      if (!track) return;
      $("s-title").value = track.title || "";
      $("s-artist").value = track.artist || "";
    });
    $("s-go").addEventListener("click", async () => {
      const title = $("s-title").value.trim();
      const artist = $("s-artist").value.trim();
      if (!title) {
        $("s-result").textContent = "Enter a name.";
        return;
      }
      $("s-go").disabled = true;
      $("s-result").textContent = "";
      const data = await D.startCandidates(title, artist);
      $("s-go").disabled = false;
      if (!data || !data.ok) {
        $("s-result").textContent = (data && data.error) || "Could not search.";
        return;
      }
      showSearchStep("choose");
      startWatching();
    });
    $("s-back").addEventListener("click", () => showSearchStep("confirm"));
    $("s-close").addEventListener("click", () => $("search-dialog").close());
    $("s-close2").addEventListener("click", () => $("search-dialog").close());
    $("s-exit").addEventListener("click", () => $("search-dialog").close());
    $("lv-x").addEventListener("click", () => $("lyrics-view").close());
    $("search-dialog").addEventListener("close", stopWatching);
  }

  function bindPlayback() {
    $("play").addEventListener("click", () => {
      if (view.editing) return;
      D.togglePlay();
    });

    const bar = $("bar");
    const fraction = (e) => {
      const r = bar.getBoundingClientRect();
      return clamp((e.clientX - r.left) / Math.max(1, r.width));
    };
    let dragging = false;
    let frac = 0;
    bar.addEventListener("pointerdown", (e) => {
      if (view.editing || !D.currentTrack() || !D.duration()) return;
      dragging = true;
      frac = fraction(e);
      D.setDragging(true, frac);
      bar.setPointerCapture(e.pointerId);
    });
    bar.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      frac = fraction(e);
      D.setDragging(true, frac);
    });
    bar.addEventListener("pointerup", () => {
      if (!dragging) return;
      dragging = false;
      D.endDrag(frac);
    });
    bar.addEventListener("pointercancel", () => {
      if (!dragging) return;
      dragging = false;
      D.setDragging(false);
    });

    document.addEventListener("keydown", (e) => {
      const target = e.target;
      if (e.code !== "Space" ||
          (target && target.closest && target.closest("input, textarea, select, button, dialog"))) return;
      e.preventDefault();
      if (!view.editing) D.togglePlay();
    });
  }

  // =====================================================================
  // Layout editor
  // =====================================================================


  function applyElement(name) {
    const el = $(ELEMENT_EL[name]);
    if (!el) return;
    const L = D.getLayout()[name];
    const W = window.innerWidth;
    const H = window.innerHeight;
    el.style.transformOrigin = "center";
    el.style.transform =
      `translate(${(L.x * W).toFixed(1)}px, ${(L.y * H).toFixed(1)}px) rotate(${L.r.toFixed(2)}deg) scale(${L.s.toFixed(3)})`;
  }

  function applyLayout() {
    D.ELEMENTS.forEach(applyElement);
  }

  function applyEdges() {
    const e = D.getEdges();
    const panel = $("lyrics");
    panel.style.left = (e.left * 100).toFixed(2) + "%";
    panel.style.right = ((1 - e.right) * 100).toFixed(2) + "%";
  }

  function buildOverlay() {
    const css = document.createElement("style");
    css.textContent = EDITOR_CSS;
    document.head.appendChild(css);

    const box = document.createElement("div");
    box.id = "ed-box";
    const rot = document.createElement("div");
    rot.className = "h rot";
    rot.dataset.handle = "rot";
    const sc = document.createElement("div");
    sc.className = "h scale";
    sc.dataset.handle = "scale";
    box.append(rot, sc);

    const gripLeft = document.createElement("div");
    gripLeft.className = "ed-grip";
    gripLeft.dataset.grip = "left";
    const gripRight = document.createElement("div");
    gripRight.className = "ed-grip";
    gripRight.dataset.grip = "right";

    const anchor = document.createElement("div");
    anchor.className = "ed-anchor";
    anchor.dataset.grip = "anchor";
    const anchorLabel = document.createElement("span");
    anchor.appendChild(anchorLabel);

    const presets = document.createElement("div");
    presets.id = "ed-presets";
    D.presetNames().forEach((name, i) => {
      const b = document.createElement("button");
      b.textContent = name;
      b.addEventListener("click", () => D.applyPreset(i));
      presets.appendChild(b);
    });
    const custom = document.createElement("button");
    custom.textContent = "Custom";
    custom.addEventListener("click", () => D.applyCustom());
    presets.appendChild(custom);

    document.body.append(box, gripLeft, gripRight, anchor, presets);
    view.ov = { box, rot, sc, gripLeft, gripRight, anchor, anchorLabel, presets, guides: [] };
  }

  function guideEl(i) {
    if (!view.ov.guides[i]) {
      const g = document.createElement("div");
      g.className = "ed-guide";
      document.body.appendChild(g);
      view.ov.guides[i] = g;
    }
    return view.ov.guides[i];
  }

  function updateOverlay() {
    const ov = view.ov;
    if (!ov) return;
    const show = view.editing;
    ov.presets.style.display = show ? "flex" : "none";

    if (show && view.sel && ELEMENT_EL[view.sel]) {
      const el = $(ELEMENT_EL[view.sel]);
      const L = D.getLayout()[view.sel];
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const natural = view.sel === "title" || view.sel === "artist" ? el.scrollWidth : el.offsetWidth;
      const w = Math.max(10, natural * L.s);
      const h = Math.max(10, el.offsetHeight * L.s);
      ov.box.style.display = "block";
      ov.box.style.width = w + "px";
      ov.box.style.height = h + "px";
      ov.box.style.left = (cx - w / 2) + "px";
      ov.box.style.top = (cy - h / 2) + "px";
      ov.box.style.transform = `rotate(${L.r.toFixed(2)}deg)`;
    } else {
      ov.box.style.display = "none";
    }

    const pr = $("lyrics").getBoundingClientRect();
    const lyricsShown = show && !$("player").classList.contains("no-lyrics");
    ov.gripLeft.style.display = lyricsShown ? "block" : "none";
    ov.gripRight.style.display = lyricsShown ? "block" : "none";
    ov.anchor.style.display = lyricsShown ? "block" : "none";
    if (lyricsShown) {
      ov.gripLeft.style.left = (pr.left - 3) + "px";
      ov.gripLeft.style.top = pr.top + "px";
      ov.gripLeft.style.height = pr.height + "px";
      ov.gripRight.style.left = (pr.right - 3) + "px";
      ov.gripRight.style.top = pr.top + "px";
      ov.gripRight.style.height = pr.height + "px";
      const pct = D.anchorPercent();
      ov.anchor.style.left = pr.left + "px";
      ov.anchor.style.width = pr.width + "px";
      ov.anchor.style.top = (pr.top + pct / 100 * pr.height - 1.5) + "px";
      ov.anchorLabel.textContent = `Lyric position ${Math.round(pct)}%`;
    }

    view.guides.forEach((g, i) => {
      const el = guideEl(i);
      el.style.display = "block";
      if (g.type === "v") {
        el.style.left = g.pos + "px";
        el.style.top = "0";
        el.style.width = "1px";
        el.style.height = window.innerHeight + "px";
      } else {
        el.style.top = g.pos + "px";
        el.style.left = "0";
        el.style.height = "1px";
        el.style.width = window.innerWidth + "px";
      }
    });
    for (let i = view.guides.length; i < ov.guides.length; i++) {
      ov.guides[i].style.display = "none";
    }
  }

  function setEditing(on) {
    if (on === view.editing) return;
    view.editing = on;
    document.body.classList.toggle("editing", on);
    view.sel = null;
    view.drag = null;
    view.guides = [];
    if (on) D.startEditing();
    else D.saveLayout(false);
    setMenu(false);
    updateOverlay();
  }

  function centerOf(name) {
    const el = $(ELEMENT_EL[name]);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function onPointerDown(e) {
    if (!view.editing) return;
    const t = e.target;
    const inside = (sel) => t && t.closest && t.closest(sel);
    if (inside("#editbar, #ed-presets, dialog, #menu")) return;
    e.preventDefault();
    e.stopPropagation();

    const handle = inside("[data-handle]");
    if (handle && view.sel) {
      const r = $(ELEMENT_EL[view.sel]).getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      view.drag = {
        mode: handle.dataset.handle === "rot" ? "rot" : "scale",
        name: view.sel, cx, cy,
        start: Object.assign({}, D.getLayout()[view.sel]),
        d0: Math.hypot(e.clientX - cx, e.clientY - cy) || 1,
        a0: Math.atan2(e.clientY - cy, e.clientX - cx),
      };
      updateOverlay();
      return;
    }
    const grip = inside("[data-grip]");
    if (grip) {
      view.drag = grip.dataset.grip === "anchor" ? { mode: "anchor" }
                                                 : { mode: "edge", side: grip.dataset.grip };
      return;
    }
    const part = inside("[data-part]");
    if (part && ELEMENT_EL[part.dataset.part]) {
      view.sel = part.dataset.part;
      const r = $(ELEMENT_EL[view.sel]).getBoundingClientRect();
      view.drag = {
        mode: "move", name: view.sel, sx: e.clientX, sy: e.clientY,
        start: Object.assign({}, D.getLayout()[view.sel]),
        cx: r.left + r.width / 2, cy: r.top + r.height / 2,
      };
      updateOverlay();
      return;
    }
    view.sel = null;
    updateOverlay();
  }

  function onPointerMove(e) {
    const d = view.drag;
    if (!d || !view.editing) return;
    const W = window.innerWidth;
    const H = window.innerHeight;

    if (d.mode === "move") {
      let dx = e.clientX - d.sx;
      let dy = e.clientY - d.sy;
      view.guides = [];
      let bestX = null, bestY = null;
      for (const other of D.ELEMENTS) {
        if (other === d.name) continue;
        const c = centerOf(other);
        if (!c) continue;
        const diffX = c.x - (d.cx + dx);
        if (Math.abs(diffX) <= SNAP_PX && (!bestX || Math.abs(diffX) < Math.abs(bestX.diff))) {
          bestX = { diff: diffX, pos: c.x };
        }
        const diffY = c.y - (d.cy + dy);
        if (Math.abs(diffY) <= SNAP_PX && (!bestY || Math.abs(diffY) < Math.abs(bestY.diff))) {
          bestY = { diff: diffY, pos: c.y };
        }
      }
      if (bestX) {
        dx += bestX.diff;
        view.guides.push({ type: "v", pos: bestX.pos });
      }
      if (bestY) {
        dy += bestY.diff;
        view.guides.push({ type: "h", pos: bestY.pos });
      }
      D.setElement(d.name, { x: d.start.x + dx / W, y: d.start.y + dy / H });
      applyElement(d.name);
    } else if (d.mode === "scale") {
      const d1 = Math.hypot(e.clientX - d.cx, e.clientY - d.cy);
      D.setElement(d.name, { s: d.start.s * d1 / d.d0 });
      applyElement(d.name);
    } else if (d.mode === "rot") {
      const a = Math.atan2(e.clientY - d.cy, e.clientX - d.cx);
      D.setElement(d.name, { r: d.start.r + (a - d.a0) * 180 / Math.PI });
      applyElement(d.name);
    } else if (d.mode === "edge") {
      const f = clamp(e.clientX / W);
      const cur = D.getEdges();
      const next = d.side === "left"
        ? { left: clamp(f, 0, cur.right - EDGE_MIN_GAP), right: cur.right }
        : { left: cur.left, right: clamp(f, cur.left + EDGE_MIN_GAP, 1) };
      D.setEdges(next);
      applyEdges();
    } else if (d.mode === "anchor") {
      const pr = $("lyrics").getBoundingClientRect();
      D.setAnchorPercent(clamp((e.clientY - pr.top) / pr.height) * 100);
    }
    updateOverlay();
  }

  function onPointerUp() {
    const d = view.drag;
    if (!d) return;
    view.drag = null;
    view.guides = [];
    if (d.mode === "move" || d.mode === "scale" || d.mode === "rot") D.saveLayout(true);
    else if (d.mode === "edge") D.saveLayout(false);
    updateOverlay();
  }

  function onWheel(e) {
    if (!view.editing || !view.sel) return;
    e.preventDefault();
    const L = D.getLayout()[view.sel];
    D.setElement(view.sel, { s: L.s * (e.deltaY < 0 ? 1.1 : 1 / 1.1) });
    applyElement(view.sel);
    D.saveLayout(true);
    updateOverlay();
  }

  function bindEditor() {
    buildOverlay();
    $("edit-done").addEventListener("click", () => setEditing(false));
    $("edit-reset").addEventListener("click", () => D.resetLayout());
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && view.editing) setEditing(false);
    });
  }

  // ---------- Settings and layout changes ----------
  function applySettings() {
    view.style = readStyle();
    applyColours();
    applyStyle();
    refreshTheme();
    applyFonts();
    applyInset();
    applyLyricVisibility();
    applyBackdrop(D.currentTrack() ? artUrl(640, "bg") : null);
    applyDim();
    applyVinyl();
    applyLayout();
    applyEdges();
    updateOverlay();
  }

  // ---------- Frame loop ----------

  let lastFrame = 0;
  function frame(now) {
    frameDt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    const pos = D.position();
    updateTimeline(pos);
    layoutLyrics(pos - offsets.lyrics);
    syncVideos(pos - offsets.video);
    updatePlayIcon();
    if (view.editing) updateOverlay();
    requestAnimationFrame(frame);
  }

  // ---------- Start ----------
  function init() {
    const panel = $("lyrics");
    panel.style.position = "absolute";
    panel.style.top = "0";
    panel.style.bottom = "0";
    panel.style.height = "auto";

    $("play").disabled = true;
    $("m-refresh").disabled = true;
    $("m-search").disabled = true;
    $("m-edit").disabled = false;

    bindMenu();
    bindSearch();
    bindConsole();
    bindVideo();
    bindPlayback();
    bindEditor();

    D.on("track", (track) => {
      renderTrack(track);
      refreshStatus();
    });
    D.on("lyrics", (model) => {
      renderLines(model);
      refreshStatus();
    });
    D.on("status", refreshStatus);
    D.on("settings", applySettings);
    D.on("layout", () => {
      applyLayout();
      applyEdges();
      updateOverlay();
    });

    window.addEventListener("resize", () => {
      applyInset();
      applyLayout();
      updateOverlay();
      syncVideoSize();
    });

    view.style = readStyle();
    applySettings();
    renderTrack(D.currentTrack());
    refreshStatus();
    requestAnimationFrame(frame);
  }

  init();

