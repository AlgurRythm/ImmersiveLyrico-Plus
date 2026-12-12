// Playlists in the player. The playlist button beside the three dots opens the playlists ticked in
// Settings; picking one opens a side panel with its songs. Songs play in YouTube's player (audio only,
// kept off screen). A song the embed refuses plays through the bridge's audio instead. While a song
// plays, the lyrics and the timeline follow it.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  let playlists = [];
  let current = null;        // the playlist being played
  let index = -1;            // the song playing in it
  let mode = "yt";           // "yt" (YouTube's player) or "audio" (the bridge's audio)
  let ytPlayer = null;
  let ytReady = false;
  let pendingId = null;      // a song picked before the player was ready
  let loadingId = null;      // a song just started: the player may still report the old one ending
  let apiRequested = false;
  let volume = 80;           // 0 to 100, remembered in this browser
  try {
    const saved = Number(localStorage.getItem("bl-pl-volume"));
    if (localStorage.getItem("bl-pl-volume") !== null && isFinite(saved)) volume = Math.max(0, Math.min(100, saved));
  } catch (e) { /* storage blocked */ }
  const audio = document.createElement("audio");
  audio.preload = "auto";
  document.body.appendChild(audio);
  audio.volume = volume / 100;
  audio.muted = volume === 0;

  function fmtTime(seconds) {
    if (!seconds && seconds !== 0) return "";
    const m = Math.floor(seconds / 60), s = Math.floor(seconds % 60);
    return m + ":" + String(s).padStart(2, "0");
  }

  // ---------- YouTube player (audio only) ----------
  function makePlayer() {
    ytPlayer = new YT.Player("pl-yt", {
      height: "1",
      width: "1",
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
      events: {
        onReady: () => {
          ytReady = true;
          ytPlayer.setVolume(volume);
          if (volume === 0) ytPlayer.mute(); else ytPlayer.unMute();
          if (pendingId) { ytPlayer.loadVideoById(pendingId); pendingId = null; }
        },
        onStateChange: onState,
        onError: () => {
          // The embed refused this song: play its audio through the bridge instead.
          if (current && index >= 0) fallbackAudio(current.tracks[index].id);
        },
      },
    });
  }

  function loadApi() {
    if (window.YT && window.YT.Player) { makePlayer(); return; }
    window.onYouTubeIframeAPIReady = makePlayer;
    if (apiRequested) return;
    apiRequested = true;
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.onerror = () => setNow("Could not load YouTube's player. Check the internet connection.");
    document.head.appendChild(script);
  }

  function ytPlaying() {
    return !!(ytPlayer && ytReady && ytPlayer.getPlayerState() === YT.PlayerState.PLAYING);
  }

  function onState(e) {
    if (mode !== "yt") return;
    if (e.data === YT.PlayerState.PLAYING) { loadingId = null; wantPlaying = true; setPlayLabel(true); }
    if (e.data === YT.PlayerState.PAUSED) { wantPlaying = false; setPlayLabel(false); }
    if (e.data === YT.PlayerState.ENDED && loadingId === null) next();
  }

  function startYt(videoId) {
    audio.pause();
    mode = "yt";
    loadingId = videoId;
    if (ytPlayer && ytReady) { ytPlayer.loadVideoById(videoId); return; }
    pendingId = videoId;
    if (!ytPlayer) loadApi();
  }

  // ---------- Audio fallback ----------
  function fallbackAudio(videoId) {
    mode = "audio";
    loadingId = null;
    if (ytPlayer && ytReady) ytPlayer.stopVideo();
    audio.src = "/api/video/stream?id=" + encodeURIComponent(videoId) + "&a=1";
    audio.play().then(() => setPlayLabel(true)).catch(() => cannotPlay());
  }

  audio.addEventListener("ended", () => { if (mode === "audio") next(); });
  audio.addEventListener("pause", () => { if (mode === "audio") setPlayLabel(false); });
  audio.addEventListener("play", () => { if (mode === "audio") setPlayLabel(true); });
  audio.addEventListener("error", () => { if (mode === "audio" && audio.getAttribute("src")) cannotPlay(); });

  // A song that neither player can play stops here; the list does not run on to the next.
  function cannotPlay() {
    setNow("This song can't be played. Choose another.");
    setPlayLabel(false);
  }

  // ---------- Now playing ----------
  function setNow(text) { $("pl-now").textContent = text; }
  function setPlayLabel(playing) { $("pl-toggle").textContent = playing ? "Pause" : "Play"; }

  function setArt(videoId) {
    const img = $("pl-art");
    img.onerror = () => { img.hidden = true; };
    img.onload = () => { img.hidden = false; };
    img.src = "/api/art?size=40&e=" + encodeURIComponent(videoId);
  }

  function markPlaying() {
    document.querySelectorAll("#pl-songs li").forEach((li, i) => li.classList.toggle("now", i === index));
  }

  // The song's artist and title. Playlist entries sometimes come without an artist, so "Artist - Title"
  // titles are split.
  function namesOf(t) {
    let artist = t.artist || "", title = t.title || "";
    if (!artist && title.indexOf(" - ") > 0) {
      const i = title.indexOf(" - ");
      artist = title.slice(0, i).trim();
      title = title.slice(i + 3).trim();
    }
    return { artist, title };
  }

  // ---------- Reading the player (the Sync setting) ----------
  let snapPos = 0, snapAt = performance.now(), snapPlaying = false, lastRead = 0;
  let wantPlaying = false;      // what the user last asked for: used when play/pause is not resynced
  let embedActive = false;
  let tickTimer = null;

  function syncMs() {
    const v = window.BL ? Number(BL.load().syncSeconds) : NaN;
    return (isFinite(v) && v >= 0.5 ? v : 0.5) * 1000;
  }

  // Read the player's time and state. Between reads the page keeps time itself.
  function readPlayer() {
    let pos = null, playing = false;
    if (mode === "audio") { pos = audio.currentTime; playing = !audio.paused; }
    else if (ytPlayer && ytReady) { pos = ytPlayer.getCurrentTime(); playing = ytPlaying(); }
    const now = performance.now();
    lastRead = now;
    if (pos === null) return;
    const resync = !window.BL || BL.load().resyncState !== false;
    snapPos = pos;
    snapPlaying = resync ? playing : wantPlaying;
    snapAt = now;
    if (window.BLData && BLData.emit) BLData.emit("clock");
  }

  // Runs every 100 ms: reads the player when its time is up and fills the sync bar.
  function tick() {
    if (!embedActive) return;
    const now = performance.now();
    const period = syncMs();
    if (now - lastRead >= period) readPlayer();
    const show = !!(window.BL && BL.load().showSyncBar);
    $("sync-bar").hidden = !show;
    if (show) $("sync-fill").style.width = Math.min(100, ((performance.now() - lastRead) / period) * 100) + "%";
  }

  function syncExternal(t) {
    if (!window.BLData || !window.BLData.setExternal) return;
    const names = namesOf(t);
    embedActive = true;
    if (!tickTimer) tickTimer = setInterval(tick, 100);   // runs only while an embedded song is in use
    readPlayer();
    window.BLData.setExternal({
      track: { id: t.id, title: names.title, artist: names.artist, duration: t.duration || null },
      position: () => (snapPlaying ? snapPos + (performance.now() - snapAt) / 1000 : snapPos),
      playing: () => snapPlaying,
      duration: () => {
        if (mode === "audio") return audio.duration && isFinite(audio.duration) ? audio.duration : (t.duration || 0);
        return ytPlayer && ytReady ? ytPlayer.getDuration() : (t.duration || 0);
      },
      toggle: toggle,
      seek: s => {
        if (mode === "audio") audio.currentTime = s;
        else if (ytPlayer && ytReady) ytPlayer.seekTo(s, true);
        readPlayer();
      },
    });
  }

  // ---------- Volume (the same for YouTube's player and the audio fallback) ----------
  function setVolume(v) {
    volume = Math.max(0, Math.min(100, v));
    audio.volume = volume / 100;
    audio.muted = volume === 0;
    if (ytPlayer && ytReady) {
      ytPlayer.setVolume(volume);
      if (volume === 0) ytPlayer.mute(); else ytPlayer.unMute();
    }
    try { localStorage.setItem("bl-pl-volume", String(volume)); } catch (e) { /* storage blocked */ }
  }

  // ---------- Playing a playlist ----------
  function playAt(i) {
    if (!current || i < 0 || i >= current.tracks.length) return;
    index = i;
    const t = current.tracks[i];
    $("pl-player").hidden = false;
    setNow((t.title || "Untitled") + (t.artist ? " - " + t.artist : ""));
    setArt(t.id);
    markPlaying();
    if (!embedActive && window.BLData && BLData.isPlaying && BLData.isPlaying()) BLData.togglePlay();
    wantPlaying = true;
    syncExternal(t);
    startYt(t.id);
  }

  function next() {
    if (current && index + 1 < current.tracks.length) playAt(index + 1);
  }

  function prev() {
    if (!current) return;
    if (index > 0) { playAt(index - 1); return; }
    if (mode === "audio") audio.currentTime = 0;
    else if (ytPlayer && ytReady) ytPlayer.seekTo(0, true);
  }

  function toggle() {
    if (mode === "audio") {
      if (audio.paused) { wantPlaying = true; audio.play().catch(() => cannotPlay()); }
      else { wantPlaying = false; audio.pause(); }
      setTimeout(readPlayer, 200);
      return;
    }
    if (!ytPlayer || !ytReady) { if (current && index < 0) playAt(0); return; }
    if (ytPlaying()) { wantPlaying = false; ytPlayer.pauseVideo(); }
    else { wantPlaying = true; ytPlayer.playVideo(); }
    setTimeout(readPlayer, 200);
  }


  function openPanel(item) {
    closePopover();
    current = item;
    index = -1;
    $("pl-panel-title").textContent = item.title || "Playlist";
    const tracks = item.tracks || [];
    $("pl-panel-count").textContent = tracks.length + " songs";
    const list = $("pl-songs");
    list.textContent = "";
    if (!tracks.length) {
      const li = document.createElement("li");
      li.className = "pl-empty";
      li.textContent = "This playlist has no songs yet. Refresh playlists in Settings.";
      list.appendChild(li);
    }
    tracks.forEach((t, i) => {
      const li = document.createElement("li");
      li.addEventListener("click", () => playAt(i));
      const num = document.createElement("span");
      num.className = "pl-num";
      num.textContent = String(i + 1);
      const thumb = document.createElement("img");
      thumb.className = "pl-thumb";
      thumb.alt = "";
      thumb.loading = "lazy";
      thumb.src = "/api/art?size=36&e=" + encodeURIComponent(t.id);
      thumb.onerror = () => { thumb.hidden = true; };
      const body = document.createElement("div");
      body.className = "pl-song-body";
      const title = document.createElement("div");
      title.className = "pl-song-title";
      title.textContent = t.title || "Untitled";
      const artist = document.createElement("div");
      artist.className = "pl-song-artist";
      artist.textContent = t.artist || "";
      body.append(title, artist);
      const time = document.createElement("span");
      time.className = "pl-time";
      time.textContent = fmtTime(t.duration);
      li.append(num, thumb, body, time);
      list.appendChild(li);
    });
    const panel = $("pl-panel");
    panel.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => panel.classList.add("open")));
  }

  function closePanel() {
    const panel = $("pl-panel");
    panel.classList.remove("open");
    setTimeout(() => { if (!panel.classList.contains("open")) panel.hidden = true; }, 340);
  }

  // ---------- Playlist button and its list ----------
  function closePopover() {
    const pop = $("pl-pop");
    pop.classList.remove("open");
    setTimeout(() => { if (!pop.classList.contains("open")) pop.hidden = true; }, 220);
  }

  function openPopover() {
    const pop = $("pl-pop");
    renderPopover();
    pop.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => pop.classList.add("open")));
  }

  function renderPopover() {
    const pop = $("pl-pop");
    pop.textContent = "";
    const shown = playlists.filter(p => p.shown !== false);
    if (!shown.length) {
      const note = document.createElement("div");
      note.className = "pl-empty-note";
      note.textContent = "No playlists shown. Add and tick them in Settings.";
      pop.appendChild(note);
      return;
    }
    shown.forEach(item => {
      const b = document.createElement("button");
      b.textContent = item.title || "Playlist";
      b.addEventListener("click", () => openPanel(item));
      pop.appendChild(b);
    });
  }

  function applyButtonSetting() {
    const show = !window.BL || BL.load().showPlaylistBtn !== false;
    $("pl-btn").hidden = !show;
    if (!show) closePopover();
  }

  async function loadPlaylists() {
    try {
      const r = await (await fetch("/api/playlists", { cache: "no-store" })).json();
      playlists = r.playlists || [];
    } catch (e) {
      playlists = [];
    }
    renderPopover();
  }

  // The account at the top right: its picture and name, when YouTube Music is signed in.
  async function loadAccount() {
    const box = $("acct"), img = $("acct-img");
    try {
      const a = await (await fetch("/api/youtube/account", { cache: "no-store" })).json();
      if (!a.connected) { box.hidden = true; return; }
      $("acct-name").textContent = a.name || "";
      $("acct-name").hidden = !a.name;
      if (a.photo) { img.src = a.photo; img.hidden = false; } else { img.hidden = true; }
      box.hidden = false;
    } catch (e) {
      box.hidden = true;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("pl-panel-close").addEventListener("click", closePanel);
    $("pl-prev").addEventListener("click", prev);
    $("pl-next").addEventListener("click", next);
    $("pl-toggle").addEventListener("click", toggle);
    $("pl-btn").addEventListener("click", e => {
      e.stopPropagation();
      if ($("pl-pop").classList.contains("open")) { closePopover(); return; }
      openPopover();
    });
    document.addEventListener("click", e => {
      if ($("pl-pop").classList.contains("open") && !$("pl-pop").contains(e.target) && e.target !== $("pl-btn")) closePopover();
    });
    const vol = $("pl-volume");
    vol.value = String(volume);
    vol.addEventListener("input", () => setVolume(Number(vol.value)));
    loadAccount();
    applyButtonSetting();
    loadPlaylists();
  });
})();
