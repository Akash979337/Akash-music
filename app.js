(() => {
  "use strict";

  const STORAGE = {
    meta: "pulseplay_meta_v1",
    ytTracks: "pulseplay_yt_tracks_v1",
    driveTracks: "pulseplay_drive_tracks_v1",
    playlists: "pulseplay_playlists_v1",
    liked: "pulseplay_liked_v1",
    recent: "pulseplay_recent_v1",
    settings: "pulseplay_settings_v1",
    demoDisabled: "pulseplay_demo_disabled_v1",
    searchHistory: "pulseplay_search_history_v1",
    discoverCache: "pulseplay_discover_cache_v1",
  };

  const IDB_NAME = "pulseplay-db";
  const IDB_STORE = "localFiles";
  const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
  const SLEEP_OPTIONS = [
    { label: "Sleep Off", minutes: 0 },
    { label: "5m", minutes: 5 },
    { label: "15m", minutes: 15 },
    { label: "30m", minutes: 30 },
    { label: "60m", minutes: 60 },
    { label: "End of track", minutes: -1 },
  ];

  // ---------- Safe Storage ----------
  function readLS(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeLS(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage unavailable or quota exceeded.
    }
  }

  // ---------- IndexedDB for Local Audio Blobs ----------
  function openDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPut(record) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbGetAll() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDelete(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbClear() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---------- Playable Ambient Demo WAV Generator ----------
  function buildDemoWavUrl(freqs, durationSec = 10) {
    const sampleRate = 22050;
    const numSamples = sampleRate * durationSec;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, numSamples * 2, true);

    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const env = Math.min(1, t / 0.8) * Math.min(1, (durationSec - t) / 1.0);
      const pulse = 0.72 + 0.28 * Math.sin(2 * Math.PI * 0.25 * t);
      let s = 0;
      for (let k = 0; k < freqs.length; k++) {
        s += Math.sin(2 * Math.PI * freqs[k] * t) / freqs.length;
      }
      const sample = Math.max(-1, Math.min(1, s * env * pulse * 0.42));
      view.setInt16(44 + i * 2, sample * 0x7fff, true);
    }

    return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
  }

  function createDemoTracks() {
    return [
      {
        id: "demo:midnight-pad",
        source: "local",
        isDemo: true,
        demoFreqs: [220, 261.63, 329.63, 392],
        title: "Midnight Drift (Demo)",
        artist: "Akash! Music Preview",
        duration: 12,
        coverUrl: "",
        playbackRef: "demo:midnight-pad",
      },
      {
        id: "demo:aurora-chime",
        source: "local",
        isDemo: true,
        demoFreqs: [196, 246.94, 293.66, 369.99],
        title: "Aurora Horizon (Demo)",
        artist: "Akash! Music Preview",
        duration: 12,
        coverUrl: "",
        playbackRef: "demo:aurora-chime",
      },
    ];
  }

  // ---------- App State ----------
  const state = {
    localTracks: [],
    driveTracks: readLS(STORAGE.driveTracks, []),
    ytTracks: readLS(STORAGE.ytTracks, []),
    demoTracks: readLS(STORAGE.demoDisabled, false) ? [] : createDemoTracks(),
    playlists: readLS(STORAGE.playlists, [
      { id: "pl-mix", name: "Daily Mix", trackIds: [] },
    ]),
    likedIds: new Set(readLS(STORAGE.liked, [])),
    recentIds: readLS(STORAGE.recent, []),
    settings: readLS(STORAGE.settings, {
      driveClientId: "",
      ytApiKey: "",
    }),

    driveAccessToken: null,
    activeView: "home",
    searchFilter: "all",
    searchRemoteResults: [],
    searchHistory: readLS(STORAGE.searchHistory, []),
    discoverResults: readLS(STORAGE.discoverCache, []),
    searchRequestId: 0,
    libraryFilter: "all",
    activePlaylistId: null,
    playlistModalTrackId: null,

    queue: [],
    queueIndex: -1,
    currentTrack: null,
    isPlaying: false,
    shuffle: false,
    repeat: "off", // off | all | one
    speedIndex: 1, // 1x
    sleepIndex: 0,
    sleepTimerId: null,
    sleepEndOnTrack: false,

    activeObjectUrl: null,
    ytPlayer: null,
    ytApiReady: false,
    ytPollTimer: null,
    isSeeking: false,
    currentDuration: 0,
  };

  // ---------- DOM Cache ----------
  const $ = (id) => document.getElementById(id);
  const els = {
    topTitle: $("topTitle"),
    views: Array.from(document.querySelectorAll(".view")),
    navBtns: Array.from(document.querySelectorAll(".nav-btn")),
    localFileInput: $("localFileInput"),
    audio: $("audioEngine"),
    toast: $("toast"),

    countLiked: $("countLiked"),
    countLocal: $("countLocal"),
    countDrive: $("countDrive"),
    countYT: $("countYT"),
    recentSection: $("recentSection"),
    recentList: $("recentList"),
    homeTrackList: $("homeTrackList"),

    searchForm: $("searchForm"),
    searchInput: $("searchInput"),
    searchClear: $("searchClear"),
    searchFilters: $("searchFilters"),
    searchStatus: $("searchStatus"),
    searchResults: $("searchResults"),
    searchSuggestions: $("searchSuggestions"),
    discoverList: $("discoverList"),
    discoverChips: $("discoverChips"),
    btnRefreshDiscover: $("btnRefreshDiscover"),

    playlistGrid: $("playlistGrid"),
    activePlaylistView: $("activePlaylistView"),
    activePlaylistName: $("activePlaylistName"),
    activePlaylistTracks: $("activePlaylistTracks"),
    libraryTracksSection: $("libraryTracksSection"),
    libraryFilters: $("libraryFilters"),
    libraryTrackList: $("libraryTrackList"),

    localStatus: $("localStatus"),
    driveClientId: $("driveClientId"),
    driveStatus: $("driveStatus"),
    btnConnectDrive: $("btnConnectDrive"),
    btnDisconnectDrive: $("btnDisconnectDrive"),
    ytApiKey: $("ytApiKey"),
    ytStatus: $("ytStatus"),
    btnVerifyYtKey: $("btnVerifyYtKey"),
    ytPlaylistUrl: $("ytPlaylistUrl"),
    btnImportYtPlaylist: $("btnImportYtPlaylist"),

    miniPlayer: $("miniPlayer"),
    miniProgress: $("miniProgress"),
    miniArt: $("miniArt"),
    miniTitle: $("miniTitle"),
    miniBadge: $("miniBadge"),
    miniArtist: $("miniArtist"),
    miniPlayBtn: $("miniPlayBtn"),
    miniNextBtn: $("miniNextBtn"),

    nowPlaying: $("nowPlaying"),
    npBadge: $("npBadge"),
    npArt: $("npArt"),
    npArtGlyph: $("npArtGlyph"),
    ytFrameWrap: $("ytFrameWrap"),
    npTitle: $("npTitle"),
    npArtist: $("npArtist"),
    npLikeBtn: $("npLikeBtn"),
    seekBar: $("seekBar"),
    timeCurrent: $("timeCurrent"),
    timeDuration: $("timeDuration"),
    btnShuffle: $("btnShuffle"),
    btnPlayPause: $("btnPlayPause"),
    btnRepeat: $("btnRepeat"),
    repeatOneDot: $("repeatOneDot"),
    btnSpeed: $("btnSpeed"),
    btnSleep: $("btnSleep"),
    ytOpenBar: $("ytOpenBar"),
    ytOpenMusic: $("ytOpenMusic"),
    ytOpenVideo: $("ytOpenVideo"),
    ytNote: $("ytNote"),

    queueSheet: $("queueSheet"),
    queueList: $("queueList"),
    playlistSheet: $("playlistSheet"),
    playlistSheetTitle: $("playlistSheetTitle"),
    createPlaylistForm: $("createPlaylistForm"),
    newPlaylistName: $("newPlaylistName"),
    playlistPickerList: $("playlistPickerList"),
    ytModal: $("ytModal"),
    addYtForm: $("addYtForm"),
    ytUrlInput: $("ytUrlInput"),
    ytTitleInput: $("ytTitleInput"),
    ytArtistInput: $("ytArtistInput"),
  };

  let toastTimer = null;
  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("is-visible"), 2200);
  }

  // ---------- Helpers ----------
  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function sourceLabel(source) {
    if (source === "drive") return "DRIVE";
    if (source === "youtube") return "YT";
    return "LOCAL";
  }

  function sourceGlyph(source) {
    if (source === "drive") return "☁";
    if (source === "youtube") return "▶";
    return "♫";
  }

  function sourceGlow(source) {
    if (source === "drive") return "rgba(59, 130, 246, 0.36)";
    if (source === "youtube") return "rgba(239, 68, 68, 0.34)";
    return "rgba(124, 92, 255, 0.36)";
  }

  function getAllTracks() {
    return [
      ...state.localTracks,
      ...state.driveTracks,
      ...state.ytTracks,
      ...state.demoTracks,
    ];
  }

  function findTrackById(id) {
    return (
      getAllTracks().find((t) => t.id === id) ||
      state.searchRemoteResults.find((t) => t.id === id) ||
      null
    );
  }

  function cleanFilename(name) {
    return name.replace(/\.[^/.]+$/, "").replace(/[_]+/g, " ").trim();
  }

  function extractYouTubeId(raw) {
    const input = raw.trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;
    try {
      const url = new URL(input.startsWith("http") ? input : `https://${input}`);
      if (url.hostname === "youtu.be") {
        const id = url.pathname.slice(1).split("/")[0];
        return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }
      if (url.hostname.includes("youtube.com")) {
        const v = url.searchParams.get("v");
        if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
        const match = url.pathname.match(/\/(?:shorts|embed|live)\/([a-zA-Z0-9_-]{11})/);
        if (match) return match[1];
      }
    } catch {
      return null;
    }
    return null;
  }

  // ---------- Persistence ----------
  function saveCollections() {
    writeLS(STORAGE.ytTracks, state.ytTracks);
    writeLS(STORAGE.driveTracks, state.driveTracks);
    writeLS(STORAGE.playlists, state.playlists);
    writeLS(STORAGE.liked, Array.from(state.likedIds));
    writeLS(STORAGE.recent, state.recentIds);
    writeLS(STORAGE.settings, state.settings);
  }

  // ---------- Media Session (Lock-screen Controls) ----------
  function updateMediaSession(track) {
    if (!("mediaSession" in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist || "Unknown Artist",
        album: sourceLabel(track.source),
        artwork: track.coverUrl
          ? [{ src: track.coverUrl, sizes: "512x512", type: "image/jpeg" }]
          : [],
      });
      navigator.mediaSession.setActionHandler("play", () => togglePlayPause(true));
      navigator.mediaSession.setActionHandler("pause", () => togglePlayPause(false));
      navigator.mediaSession.setActionHandler("previoustrack", playPrev);
      navigator.mediaSession.setActionHandler("nexttrack", playNext);
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (typeof details.seekTime === "number") seekTo(details.seekTime);
      });
    } catch {
      // Unsupported action handler.
    }
  }

  // ---------- YouTube IFrame API ----------
  function loadYouTubeAPI() {
    return new Promise((resolve) => {
      if (state.ytApiReady && window.YT && window.YT.Player) {
        resolve();
        return;
      }
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prev === "function") prev();
        state.ytApiReady = true;
        resolve();
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const s = document.createElement("script");
        s.src = "https://www.youtube.com/iframe_api";
        s.async = true;
        document.head.appendChild(s);
      }
    });
  }

  function startYtPolling() {
    stopYtPolling();
    state.ytPollTimer = setInterval(() => {
      if (!state.ytPlayer || !state.currentTrack || state.currentTrack.source !== "youtube") return;
      if (state.isSeeking) return;
      try {
        const cur = state.ytPlayer.getCurrentTime() || 0;
        const dur = state.ytPlayer.getDuration() || 0;
        updateProgressUI(cur, dur);
      } catch {
        // Player not ready yet.
      }
    }, 350);
  }

  function stopYtPolling() {
    clearInterval(state.ytPollTimer);
    state.ytPollTimer = null;
  }

  function showYouTubeFallback(message, track) {
    stopYtPolling();
    state.isPlaying = false;
    syncPlayStateUI();
    const mount = $("ytPlayerMount");
    if (!mount) return;
    mount.innerHTML = "";
    const box = document.createElement("div");
    box.className = "yt-file-notice";
    const strong = document.createElement("strong");
    strong.textContent = "Cannot embed YouTube here";
    const p = document.createElement("p");
    p.textContent = message;
    const link = document.createElement("a");
    link.className = "pill-btn pill-primary";
    link.href = `https://music.youtube.com/watch?v=${encodeURIComponent(track.playbackRef)}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "↗ Open in YT Music";
    box.append(strong, p, link);
    mount.appendChild(box);
  }

  async function playYouTubeTrack(track) {
    els.audio.pause();

    // YouTube rejects embeds from file:// with Error 153 (missing HTTP Referer/origin).
    if (location.protocol === "file:") {
      showYouTubeFallback(
        "YouTube Error 153 happens when opened from file://. Run Akash! Music on http://localhost or HTTPS for in-app playback, or open directly in YT Music.",
        track
      );
      showToast("Open via localhost/HTTPS to fix Error 153");
      return;
    }

    await loadYouTubeAPI();

    if (state.ytPlayer && typeof state.ytPlayer.loadVideoById === "function") {
      state.ytPlayer.loadVideoById(track.playbackRef);
      state.ytPlayer.setPlaybackRate(SPEEDS[state.speedIndex]);
      startYtPolling();
      return;
    }

    // Create the iframe manually so referrerpolicy="strict-origin-when-cross-origin"
    // is present on the initial request (prevents YouTube Error 153).
    const mount = $("ytPlayerMount");
    mount.innerHTML = "";
    const iframe = document.createElement("iframe");
    iframe.id = "ytEmbeddedIframe";
    const params = new URLSearchParams({
      enablejsapi: "1",
      autoplay: "1",
      playsinline: "1",
      rel: "0",
      modestbranding: "1",
      origin: location.origin,
      widget_referrer: location.href,
    });
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(track.playbackRef)}?${params}`;
    iframe.title = track.title || "YouTube Player";
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    iframe.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture; fullscreen");
    iframe.setAttribute("allowfullscreen", "");
    mount.appendChild(iframe);

    state.ytPlayer = new window.YT.Player(iframe, {
      events: {
        onReady: (ev) => {
          ev.target.setPlaybackRate(SPEEDS[state.speedIndex]);
          ev.target.playVideo();
          startYtPolling();
        },
        onStateChange: (ev) => {
          const YTState = window.YT.PlayerState;
          if (ev.data === YTState.PLAYING) {
            state.isPlaying = true;
            syncPlayStateUI();
          } else if (ev.data === YTState.PAUSED) {
            state.isPlaying = false;
            syncPlayStateUI();
          } else if (ev.data === YTState.ENDED) {
            handleTrackEnded();
          }
        },
        onError: (ev) => {
          const code = ev.data;
          state.ytPlayer = null;
          if (code === 153) {
            showYouTubeFallback(
              "YouTube Error 153: your browser or host blocked the Referer header. Serve over HTTPS/localhost or tap below.",
              track
            );
          } else if (code === 101 || code === 150) {
            showYouTubeFallback(
              "The uploader disabled embedded playback for this song. Tap below to play it in YT Music.",
              track
            );
          } else {
            showYouTubeFallback(
              `YouTube embed error (${code}). Tap below to open directly in YT Music.`,
              track
            );
          }
        },
      },
    });
  }

  function pauseYouTube() {
    stopYtPolling();
    try {
      if (state.ytPlayer && typeof state.ytPlayer.pauseVideo === "function") {
        state.ytPlayer.pauseVideo();
      }
    } catch {
      // Ignore unmounted state.
    }
  }

  // ---------- Unified Playback Engine ----------
  async function playTrack(track, queueList = null) {
    if (!track) return;

    if (queueList && queueList.length) {
      state.queue = [...queueList];
      state.queueIndex = state.queue.findIndex((t) => t.id === track.id);
      if (state.queueIndex === -1) {
        state.queue.unshift(track);
        state.queueIndex = 0;
      }
    } else if (state.queue.length === 0) {
      state.queue = [track];
      state.queueIndex = 0;
    } else {
      const idx = state.queue.findIndex((t) => t.id === track.id);
      if (idx !== -1) state.queueIndex = idx;
      else {
        state.queue.push(track);
        state.queueIndex = state.queue.length - 1;
      }
    }

    state.currentTrack = track;
    state.recentIds = [track.id, ...state.recentIds.filter((id) => id !== track.id)].slice(0, 12);
    saveCollections();

    updateNowPlayingMeta(track);
    updateMediaSession(track);
    updateProgressUI(0, track.duration || 0);
    renderAll();

    if (track.source === "youtube") {
      state.isPlaying = true;
      syncPlayStateUI();
      if (els.nowPlaying.hidden) openNowPlaying();
      await playYouTubeTrack(track);
      return;
    }

    pauseYouTube();
    if (state.activeObjectUrl) {
      URL.revokeObjectURL(state.activeObjectUrl);
      state.activeObjectUrl = null;
    }

    try {
      let srcUrl = "";
      if (track.isDemo) {
        srcUrl = buildDemoWavUrl(track.demoFreqs, track.duration || 12);
        state.activeObjectUrl = srcUrl;
      } else if (track.source === "local") {
        const record = await idbGet(track.id);
        if (!record || !record.blob) {
          showToast("Local file missing — please re-import it.");
          return;
        }
        srcUrl = URL.createObjectURL(record.blob);
        state.activeObjectUrl = srcUrl;
      } else if (track.source === "drive") {
        if (!state.driveAccessToken) {
          showToast("Connect Google Drive in Sources to play.");
          switchView("sources");
          return;
        }
        showToast("Buffering from Google Drive...");
        const resp = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(track.playbackRef)}?alt=media`,
          { headers: { Authorization: `Bearer ${state.driveAccessToken}` } }
        );
        if (!resp.ok) {
          if (resp.status === 401) {
            state.driveAccessToken = null;
            updateSourceStatuses();
            showToast("Drive session expired — reconnect in Sources.");
          } else {
            showToast("Could not stream file from Drive.");
          }
          return;
        }
        const blob = await resp.blob();
        srcUrl = URL.createObjectURL(blob);
        state.activeObjectUrl = srcUrl;
      }

      els.audio.src = srcUrl;
      els.audio.playbackRate = SPEEDS[state.speedIndex];
      await els.audio.play();
      state.isPlaying = true;
      syncPlayStateUI();
    } catch {
      state.isPlaying = false;
      syncPlayStateUI();
      showToast("Playback blocked — tap Play to start.");
    }
  }

  function togglePlayPause(forcePlay) {
    if (!state.currentTrack) {
      const all = getAllTracks();
      if (all.length) playTrack(all[0], all);
      return;
    }

    const shouldPlay = typeof forcePlay === "boolean" ? forcePlay : !state.isPlaying;

    if (state.currentTrack.source === "youtube") {
      try {
        if (state.ytPlayer) {
          if (shouldPlay) state.ytPlayer.playVideo();
          else state.ytPlayer.pauseVideo();
        }
      } catch {
        // Ignore player not ready.
      }
      state.isPlaying = shouldPlay;
      syncPlayStateUI();
      return;
    }

    if (shouldPlay) {
      els.audio.play().then(() => {
        state.isPlaying = true;
        syncPlayStateUI();
      }).catch(() => {});
    } else {
      els.audio.pause();
      state.isPlaying = false;
      syncPlayStateUI();
    }
  }

  function seekTo(seconds) {
    if (!state.currentTrack) return;
    if (state.currentTrack.source === "youtube") {
      try {
        if (state.ytPlayer) state.ytPlayer.seekTo(seconds, true);
      } catch {
        // Ignore.
      }
    } else {
      els.audio.currentTime = seconds;
    }
  }

  function handleTrackEnded() {
    if (state.sleepEndOnTrack) {
      state.sleepEndOnTrack = false;
      state.sleepIndex = 0;
      els.btnSleep.textContent = "Sleep Off";
      els.btnSleep.classList.remove("is-active");
      state.isPlaying = false;
      syncPlayStateUI();
      showToast("Sleep timer stopped playback");
      return;
    }

    if (state.repeat === "one" && state.currentTrack) {
      playTrack(state.currentTrack, state.queue);
      return;
    }
    playNext(true);
  }

  function playNext(fromEnded = false) {
    if (!state.queue.length) return;
    if (state.shuffle && state.queue.length > 1) {
      let nextIdx = state.queueIndex;
      while (nextIdx === state.queueIndex) {
        nextIdx = Math.floor(Math.random() * state.queue.length);
      }
      state.queueIndex = nextIdx;
      playTrack(state.queue[nextIdx], state.queue);
      return;
    }

    let nextIdx = state.queueIndex + 1;
    if (nextIdx >= state.queue.length) {
      if (state.repeat === "all" || !fromEnded) {
        nextIdx = 0;
      } else {
        state.isPlaying = false;
        syncPlayStateUI();
        return;
      }
    }
    state.queueIndex = nextIdx;
    playTrack(state.queue[nextIdx], state.queue);
  }

  function playPrev() {
    if (!state.currentTrack) return;
    if (state.currentTrack.source !== "youtube" && els.audio.currentTime > 3) {
      els.audio.currentTime = 0;
      return;
    }
    if (!state.queue.length) return;
    const prevIdx = (state.queueIndex - 1 + state.queue.length) % state.queue.length;
    state.queueIndex = prevIdx;
    playTrack(state.queue[prevIdx], state.queue);
  }

  function cycleSpeed() {
    state.speedIndex = (state.speedIndex + 1) % SPEEDS.length;
    const rate = SPEEDS[state.speedIndex];
    els.btnSpeed.textContent = `${rate}× Speed`;
    els.btnSpeed.classList.toggle("is-active", rate !== 1);
    els.audio.playbackRate = rate;
    try {
      if (state.ytPlayer && typeof state.ytPlayer.setPlaybackRate === "function") {
        state.ytPlayer.setPlaybackRate(rate);
      }
    } catch {
      // Ignore.
    }
  }

  function cycleSleepTimer() {
    clearTimeout(state.sleepTimerId);
    state.sleepTimerId = null;
    state.sleepEndOnTrack = false;

    state.sleepIndex = (state.sleepIndex + 1) % SLEEP_OPTIONS.length;
    const opt = SLEEP_OPTIONS[state.sleepIndex];
    els.btnSleep.textContent = opt.minutes === 0 ? "Sleep Off" : `Sleep: ${opt.label}`;
    els.btnSleep.classList.toggle("is-active", opt.minutes !== 0);

    if (opt.minutes === -1) {
      state.sleepEndOnTrack = true;
      showToast("Will pause after this track");
    } else if (opt.minutes > 0) {
      state.sleepTimerId = setTimeout(() => {
        togglePlayPause(false);
        state.sleepIndex = 0;
        els.btnSleep.textContent = "Sleep Off";
        els.btnSleep.classList.remove("is-active");
        showToast("Sleep timer paused playback");
      }, opt.minutes * 60 * 1000);
      showToast(`Sleep timer set for ${opt.minutes} min`);
    }
  }

  // ---------- Audio Engine Events ----------
  els.audio.addEventListener("timeupdate", () => {
    if (state.isSeeking || !state.currentTrack || state.currentTrack.source === "youtube") return;
    updateProgressUI(els.audio.currentTime, els.audio.duration || state.currentTrack.duration || 0);
  });

  els.audio.addEventListener("play", () => {
    state.isPlaying = true;
    syncPlayStateUI();
  });

  els.audio.addEventListener("pause", () => {
    if (state.currentTrack && state.currentTrack.source !== "youtube") {
      state.isPlaying = false;
      syncPlayStateUI();
    }
  });

  els.audio.addEventListener("ended", handleTrackEnded);

  els.seekBar.addEventListener("input", () => {
    state.isSeeking = true;
    const dur = state.currentDuration || 0;
    els.timeCurrent.textContent = formatTime((Number(els.seekBar.value) / 100) * dur);
  });

  els.seekBar.addEventListener("change", () => {
    let dur = 0;
    if (state.currentTrack && state.currentTrack.source === "youtube") {
      try { dur = state.ytPlayer?.getDuration() || 0; } catch { dur = 0; }
    } else {
      dur = els.audio.duration || 0;
    }
    const target = (Number(els.seekBar.value) / 100) * dur;
    if (dur > 0) seekTo(target);
    state.isSeeking = false;
  });

  // ---------- Local File Import ----------
  async function importLocalFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    let added = 0;
    for (const file of files) {
      const id = `local:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const title = cleanFilename(file.name) || "Untitled Track";
      const record = {
        id,
        source: "local",
        title,
        artist: "Local Audio",
        duration: 0,
        coverUrl: "",
        playbackRef: id,
        blob: file,
        addedAt: Date.now(),
      };
      try {
        await idbPut(record);
        state.localTracks.unshift({
          id: record.id,
          source: "local",
          title: record.title,
          artist: record.artist,
          duration: 0,
          coverUrl: "",
          playbackRef: record.id,
        });
        added++;
      } catch {
        showToast("Could not save file offline.");
      }
    }

    if (added > 0) {
      state.demoTracks = [];
      writeLS(STORAGE.demoDisabled, true);
      showToast(`Added ${added} local track${added > 1 ? "s" : ""}`);
      renderAll();
      updateSourceStatuses();
    }
  }

  async function hydrateLocalTracks() {
    try {
      const records = await idbGetAll();
      records.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
      state.localTracks = records.map((r) => ({
        id: r.id,
        source: "local",
        title: r.title,
        artist: r.artist || "Local Audio",
        duration: r.duration || 0,
        coverUrl: "",
        playbackRef: r.id,
      }));
    } catch {
      state.localTracks = [];
    }
  }

  // ---------- Google Drive Integration ----------
  function loadGoogleIdentityScript() {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts && window.google.accounts.oauth2) {
        resolve();
        return;
      }
      const existing = document.querySelector('script[src*="accounts.google.com/gsi/client"]');
      if (existing) {
        existing.addEventListener("load", resolve, { once: true });
        existing.addEventListener("error", reject, { once: true });
        return;
      }
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.defer = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Failed to load Google Sign-In"));
      document.head.appendChild(s);
    });
  }

  async function connectGoogleDrive() {
    const clientId = els.driveClientId.value.trim();
    if (!clientId) {
      showToast("Enter your Google OAuth Client ID first.");
      els.driveClientId.focus();
      return;
    }

    state.settings.driveClientId = clientId;
    saveCollections();
    els.driveStatus.textContent = "Connecting...";

    try {
      await loadGoogleIdentityScript();
      const tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: "https://www.googleapis.com/auth/drive.readonly",
        callback: async (tokenResp) => {
          if (tokenResp.error || !tokenResp.access_token) {
            els.driveStatus.textContent = "Auth failed";
            showToast("Google Drive sign-in canceled.");
            return;
          }
          state.driveAccessToken = tokenResp.access_token;
          await syncDriveAudioFiles();
        },
      });
      tokenClient.requestAccessToken({ prompt: "consent" });
    } catch {
      els.driveStatus.textContent = "Connection error";
      showToast("Could not load Google Sign-In.");
    }
  }

  async function syncDriveAudioFiles() {
    if (!state.driveAccessToken) return;
    els.driveStatus.textContent = "Syncing audio files...";
    try {
      const q = encodeURIComponent("mimeType contains 'audio/' and trashed = false");
      const fields = encodeURIComponent("files(id,name,mimeType,size)");
      const resp = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=100&fields=${fields}`,
        { headers: { Authorization: `Bearer ${state.driveAccessToken}` } }
      );
      if (!resp.ok) throw new Error("Drive API error");
      const data = await resp.json();
      const files = data.files || [];
      state.driveTracks = files.map((f) => ({
        id: `drive:${f.id}`,
        source: "drive",
        title: cleanFilename(f.name) || f.name,
        artist: "Google Drive",
        duration: 0,
        coverUrl: "",
        playbackRef: f.id,
      }));
      saveCollections();
      updateSourceStatuses();
      renderAll();
      showToast(`Synced ${files.length} Drive audio file${files.length === 1 ? "" : "s"}`);
    } catch {
      els.driveStatus.textContent = "Sync failed";
      showToast("Failed to list Google Drive files.");
    }
  }

  // ---------- YouTube Data API v3 ----------
  function decodeHtmlEntities(str) {
    if (!str) return "";
    const doc = new DOMParser().parseFromString(str, "text/html");
    return doc.documentElement.textContent || str;
  }

  function parseIsoDuration(iso) {
    if (!iso || typeof iso !== "string") return 0;
    const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!match) return 0;
    const h = Number(match[1] || 0);
    const m = Number(match[2] || 0);
    const s = Number(match[3] || 0);
    return h * 3600 + m * 60 + s;
  }

  function extractYouTubePlaylistId(raw) {
    const input = raw.trim();
    if (/^(PL|OLAK5uy_|UU|FL|RD)[a-zA-Z0-9_-]+$/.test(input)) return input;
    try {
      const url = new URL(input.startsWith("http") ? input : `https://${input}`);
      if (url.hostname.includes("youtube.com")) {
        const list = url.searchParams.get("list");
        if (list && /^[a-zA-Z0-9_-]+$/.test(list)) return list;
      }
    } catch {
      return null;
    }
    return null;
  }

  async function ytApiFetch(endpoint, params) {
    const key = state.settings.ytApiKey.trim();
    if (!key) throw new Error("Add your YouTube Data API v3 key in Sources first.");

    const query = new URLSearchParams({ ...params, key });
    const resp = await fetch(`https://www.googleapis.com/youtube/v3/${endpoint}?${query}`);
    const data = await resp.json().catch(() => ({}));

    if (!resp.ok) {
      const reason = data?.error?.errors?.[0]?.reason || "";
      if (reason === "keyInvalid") throw new Error("Invalid YouTube API key.");
      if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
        throw new Error("Daily YouTube API quota exceeded.");
      }
      if (reason === "accessNotConfigured") {
        throw new Error("Enable YouTube Data API v3 in Google Cloud.");
      }
      if (reason === "playlistNotFound") {
        throw new Error("Playlist not found (make sure it is Public or Unlisted).");
      }
      throw new Error(data?.error?.message || `YouTube API error (${resp.status}).`);
    }
    return data;
  }

  async function verifyYouTubeApiKey() {
    const key = els.ytApiKey.value.trim();
    if (!key) {
      showToast("Paste your YouTube Data API v3 key first.");
      els.ytApiKey.focus();
      return;
    }
    state.settings.ytApiKey = key;
    saveCollections();
    els.ytStatus.textContent = "Verifying...";
    try {
      // Uses only 1 quota unit (vs. 100 for search).
      await ytApiFetch("videos", { part: "id", id: "dQw4w9WgXcQ" });
      els.ytStatus.textContent = "API key verified ✓";
      showToast("YouTube Data API v3 key works!");
    } catch (err) {
      els.ytStatus.textContent = "Key check failed";
      showToast(err.message);
    }
  }

  async function fetchYouTubeVideoDetails(videoIds) {
    const unique = Array.from(new Set(videoIds.filter(Boolean))).slice(0, 50);
    if (!unique.length) return new Map();
    const data = await ytApiFetch("videos", {
      part: "snippet,contentDetails",
      id: unique.join(","),
    });
    const map = new Map();
    for (const item of data.items || []) {
      map.set(item.id, {
        title: decodeHtmlEntities(item.snippet?.title || ""),
        artist: decodeHtmlEntities(item.snippet?.channelTitle || "YouTube"),
        duration: parseIsoDuration(item.contentDetails?.duration),
        coverUrl:
          item.snippet?.thumbnails?.high?.url ||
          item.snippet?.thumbnails?.medium?.url ||
          `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
      });
    }
    return map;
  }

  async function searchYouTubeAPI(query) {
    const data = await ytApiFetch("search", {
      part: "snippet",
      type: "video",
      videoCategoryId: "10",
      maxResults: "12",
      q: query,
    });
    const items = data.items || [];
    const ids = items.map((i) => i.id?.videoId).filter(Boolean);
    let detailsMap = new Map();
    try {
      detailsMap = await fetchYouTubeVideoDetails(ids);
    } catch {
      // Still return search snippets even if secondary details lookup fails.
    }

    return items
      .filter((item) => item.id?.videoId)
      .map((item) => {
        const vid = item.id.videoId;
        const d = detailsMap.get(vid);
        return {
          id: `youtube:${vid}`,
          source: "youtube",
          title: d?.title || decodeHtmlEntities(item.snippet?.title || vid),
          artist: d?.artist || decodeHtmlEntities(item.snippet?.channelTitle || "YouTube"),
          duration: d?.duration || 0,
          coverUrl:
            d?.coverUrl ||
            item.snippet?.thumbnails?.medium?.url ||
            `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          playbackRef: vid,
        };
      });
  }

  function rememberSearch(query) {
    const clean = query.trim().replace(/\s+/g, " ");
    if (!clean) return;
    state.searchHistory = [clean, ...state.searchHistory.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
    writeLS(STORAGE.searchHistory, state.searchHistory);
  }

  function renderSearchSuggestions(query = "") {
    const q = query.trim().toLowerCase();
    const popular = ["Arijit Singh", "A.R. Rahman", "Shreya Ghoshal", "Punjabi hits", "Hindi romantic songs", "English pop", "lofi chill"];
    const source = q
      ? [...state.searchHistory, ...popular].filter((x) => x.toLowerCase().includes(q))
      : state.searchHistory;
    const suggestions = [...new Set(source)].slice(0, 6);
    els.searchSuggestions.innerHTML = "";
    if (!suggestions.length) {
      els.searchSuggestions.hidden = true;
      return;
    }
    suggestions.forEach((value) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "suggestion-chip";
      button.textContent = `⌕  ${value}`;
      button.addEventListener("click", () => {
        els.searchInput.value = value;
        els.searchSuggestions.hidden = true;
        els.searchForm.requestSubmit();
      });
      els.searchSuggestions.appendChild(button);
    });
    els.searchSuggestions.hidden = false;
  }

  async function discoverYouTube(query) {
    if (!state.settings.ytApiKey.trim()) {
      showToast("Add your YouTube API key in Sources to discover music.");
      return;
    }
    els.discoverList.innerHTML = '<div class="empty-state">Finding music for you…</div>';
    try {
      const results = await searchYouTubeAPI(query);
      state.discoverResults = results;
      writeLS(STORAGE.discoverCache, results);
      renderList(els.discoverList, results, "No recommendations found. Try another category.");
    } catch (err) {
      els.discoverList.innerHTML = "";
      const message = document.createElement("div");
      message.className = "empty-state";
      message.textContent = err.message || "Could not load recommendations.";
      els.discoverList.appendChild(message);
    }
  }

  function refreshPersonalDiscover() {
    const seed = state.currentTrack || state.recentIds.map(findTrackById).find(Boolean);
    const query = seed
      ? `${seed.artist || seed.title} similar songs`
      : "popular Hindi music hits";
    discoverYouTube(query);
  }

  async function importYouTubePlaylist(rawInput) {
    const playlistId = extractYouTubePlaylistId(rawInput);
    if (!playlistId) {
      showToast("Enter a valid YouTube playlist URL or ID.");
      return;
    }
    if (!state.settings.ytApiKey.trim()) {
      showToast("Save your YouTube Data API v3 key first.");
      els.ytApiKey.focus();
      return;
    }

    els.ytStatus.textContent = "Importing playlist...";
    try {
      const [plData, itemsData] = await Promise.all([
        ytApiFetch("playlists", { part: "snippet", id: playlistId }),
        ytApiFetch("playlistItems", {
          part: "snippet",
          playlistId,
          maxResults: "50",
        }),
      ]);

      const plTitle =
        decodeHtmlEntities(plData.items?.[0]?.snippet?.title || "") ||
        `YouTube Playlist`;
      const rawItems = (itemsData.items || []).filter((it) => {
        const vid = it.snippet?.resourceId?.videoId;
        const t = it.snippet?.title || "";
        return vid && t !== "Deleted video" && t !== "Private video";
      });

      if (!rawItems.length) {
        els.ytStatus.textContent = "Playlist empty";
        showToast("No playable videos found in that playlist.");
        return;
      }

      const ids = rawItems.map((it) => it.snippet.resourceId.videoId);
      let detailsMap = new Map();
      try {
        detailsMap = await fetchYouTubeVideoDetails(ids);
      } catch {
        // Proceed with playlist item snippets.
      }

      const importedTracks = rawItems.map((it) => {
        const vid = it.snippet.resourceId.videoId;
        const d = detailsMap.get(vid);
        return {
          id: `youtube:${vid}`,
          source: "youtube",
          title: d?.title || decodeHtmlEntities(it.snippet.title || vid),
          artist:
            d?.artist ||
            decodeHtmlEntities(it.snippet.videoOwnerChannelTitle || "YouTube"),
          duration: d?.duration || 0,
          coverUrl:
            d?.coverUrl ||
            it.snippet.thumbnails?.medium?.url ||
            `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          playbackRef: vid,
        };
      });

      // Merge into ytTracks without duplicating existing IDs.
      const existingIds = new Set(importedTracks.map((t) => t.id));
      state.ytTracks = [
        ...importedTracks,
        ...state.ytTracks.filter((t) => !existingIds.has(t.id)),
      ];

      const newPl = {
        id: `pl-yt-${Date.now()}`,
        name: plTitle.slice(0, 40),
        trackIds: importedTracks.map((t) => t.id),
      };
      state.playlists.unshift(newPl);
      state.activePlaylistId = newPl.id;

      saveCollections();
      updateSourceStatuses();
      renderAll();
      switchView("library");
      els.ytPlaylistUrl.value = "";
      showToast(`Imported ${importedTracks.length} songs into "${newPl.name}"`);
    } catch (err) {
      els.ytStatus.textContent = "Import failed";
      showToast(err.message);
    }
  }

  // ---------- UI Updates ----------
  function updateNowPlayingMeta(track) {
    const isYT = track.source === "youtube";
    els.miniPlayer.hidden = false;
    els.miniTitle.textContent = track.title;
    els.miniArtist.textContent = track.artist;
    els.miniBadge.textContent = sourceLabel(track.source);
    els.miniBadge.className = `badge badge-${track.source}`;

    els.miniArt.className = `mini-art art-${track.source}`;
    els.miniArt.style.backgroundImage = track.coverUrl ? `url("${track.coverUrl}")` : "";
    els.miniArt.textContent = track.coverUrl ? "" : sourceGlyph(track.source);

    els.npTitle.textContent = track.title;
    els.npArtist.textContent = track.artist;
    els.npBadge.textContent = sourceLabel(track.source);
    els.npBadge.className = `badge badge-${track.source}`;
    els.nowPlaying.style.setProperty("--glow-color", sourceGlow(track.source));

    els.npArt.hidden = isYT;
    els.ytFrameWrap.hidden = !isYT;
    els.ytOpenBar.hidden = !isYT;
    els.ytNote.hidden = !isYT;

    if (isYT) {
      const vid = encodeURIComponent(track.playbackRef);
      els.ytOpenMusic.href = `https://music.youtube.com/watch?v=${vid}`;
      els.ytOpenVideo.href = `https://www.youtube.com/watch?v=${vid}`;
    } else {
      els.npArt.className = `np-art art-${track.source}`;
      els.npArt.style.backgroundImage = track.coverUrl ? `url("${track.coverUrl}")` : "";
      els.npArtGlyph.textContent = track.coverUrl ? "" : sourceGlyph(track.source);
    }

    const liked = state.likedIds.has(track.id);
    els.npLikeBtn.classList.toggle("is-liked", liked);
  }

  function updateProgressUI(current, duration) {
    state.currentDuration = duration > 0 ? duration : 0;
    els.timeCurrent.textContent = formatTime(current);
    els.timeDuration.textContent = formatTime(duration);
    const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
    els.seekBar.value = String(pct);
    els.miniProgress.style.width = `${pct}%`;
  }

  function syncPlayStateUI() {
    els.miniPlayer.classList.toggle("is-playing-state", state.isPlaying);
    els.nowPlaying.classList.toggle("is-playing-state", state.isPlaying);
  }

  function updateSourceStatuses() {
    els.localStatus.textContent = `${state.localTracks.length} imported`;
    els.driveClientId.value = state.settings.driveClientId || "";
    els.ytApiKey.value = state.settings.ytApiKey || "";

    if (state.driveAccessToken) {
      els.driveStatus.textContent = `Connected (${state.driveTracks.length} files)`;
      els.btnDisconnectDrive.hidden = false;
    } else if (state.driveTracks.length > 0) {
      els.driveStatus.textContent = `${state.driveTracks.length} cached (reconnect to play)`;
      els.btnDisconnectDrive.hidden = true;
    } else {
      els.driveStatus.textContent = "Not connected";
      els.btnDisconnectDrive.hidden = true;
    }

    els.ytStatus.textContent = state.settings.ytApiKey
      ? "API search + URL mode"
      : "URL mode active";
  }

  // ---------- Safe DOM Track Row Builder ----------
  function createTrackRow(track, queueContext, options = {}) {
    const row = document.createElement("div");
    row.className = "track-row";
    if (state.currentTrack && state.currentTrack.id === track.id) {
      row.classList.add("is-playing");
    }

    const mainBtn = document.createElement("button");
    mainBtn.type = "button";
    mainBtn.className = "track-main";
    mainBtn.addEventListener("click", () => {
      // Save remote YT search results into user's YT list when played so they can be liked/queued.
      if (track.source === "youtube" && !state.ytTracks.some((t) => t.id === track.id)) {
        state.ytTracks.unshift(track);
        saveCollections();
      }
      playTrack(track, queueContext);
    });

    const art = document.createElement("div");
    art.className = `track-art art-${track.source}`;
    if (track.coverUrl) {
      art.style.backgroundImage = `url("${track.coverUrl}")`;
    } else {
      art.textContent = sourceGlyph(track.source);
    }

    const meta = document.createElement("div");
    meta.className = "track-meta";

    const title = document.createElement("span");
    title.className = "track-title";
    title.textContent = track.title;

    const sub = document.createElement("span");
    sub.className = "track-sub";

    const badge = document.createElement("span");
    badge.className = `badge badge-${track.source}`;
    badge.textContent = sourceLabel(track.source);

    const subText = document.createElement("span");
    subText.className = "track-sub-text";
    const artistText = track.artist || sourceLabel(track.source);
    subText.textContent = track.duration > 0
      ? `${artistText} · ${formatTime(track.duration)}`
      : artistText;

    sub.append(badge, subText);
    meta.append(title, sub);
    mainBtn.append(art, meta);

    const actions = document.createElement("div");
    actions.className = "track-actions";

    const likeBtn = document.createElement("button");
    likeBtn.type = "button";
    const isLiked = state.likedIds.has(track.id);
    likeBtn.className = `track-action-btn${isLiked ? " is-liked" : ""}`;
    likeBtn.setAttribute("aria-label", isLiked ? "Unlike" : "Like");
    likeBtn.textContent = isLiked ? "♥" : "♡";
    likeBtn.addEventListener("click", () => toggleLike(track.id));
    actions.appendChild(likeBtn);

    if (options.onRemove) {
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "track-action-btn";
      rmBtn.setAttribute("aria-label", "Remove");
      rmBtn.textContent = "×";
      rmBtn.addEventListener("click", options.onRemove);
      actions.appendChild(rmBtn);
    } else {
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "track-action-btn";
      addBtn.setAttribute("aria-label", "Add to playlist");
      addBtn.textContent = "+";
      addBtn.addEventListener("click", () => openPlaylistSheet(track.id));
      actions.appendChild(addBtn);
    }

    row.append(mainBtn, actions);
    return row;
  }

  function renderList(container, tracks, emptyText, options = {}) {
    container.innerHTML = "";
    if (!tracks.length) {
      const div = document.createElement("div");
      div.className = "empty-state";
      div.textContent = emptyText;
      container.appendChild(div);
      return;
    }
    tracks.forEach((t, idx) => {
      const opts = options.makeOptions ? options.makeOptions(t, idx) : {};
      container.appendChild(createTrackRow(t, tracks, opts));
    });
  }

  function renderHome() {
    const all = getAllTracks();
    els.countLiked.textContent = String(state.likedIds.size);
    els.countLocal.textContent = String(state.localTracks.length + state.demoTracks.length);
    els.countDrive.textContent = String(state.driveTracks.length);
    els.countYT.textContent = String(state.ytTracks.length);
    if (state.discoverResults.length) {
      renderList(els.discoverList, state.discoverResults, "Choose a category to discover music.");
    }

    const recent = state.recentIds.map(findTrackById).filter(Boolean).slice(0, 4);
    els.recentSection.hidden = recent.length === 0;
    if (recent.length) renderList(els.recentList, recent, "");

    renderList(
      els.homeTrackList,
      all,
      "No tracks yet. Import Local audio files, connect Google Drive, or paste a YouTube URL."
    );
  }

  function renderSearch() {
    const q = els.searchInput.value.trim().toLowerCase();
    els.searchClear.hidden = !q;

    let pool = getAllTracks();
    if (state.searchFilter !== "all") {
      pool = pool.filter((t) => t.source === state.searchFilter);
    }

    const localMatches = q
      ? pool.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            (t.artist || "").toLowerCase().includes(q)
        )
      : pool;

    const remoteMatches =
      state.searchFilter === "all" || state.searchFilter === "youtube"
        ? state.searchRemoteResults.filter(
            (r) => !localMatches.some((m) => m.id === r.id)
          )
        : [];

    const combined = [...localMatches, ...remoteMatches];
    renderList(
      els.searchResults,
      combined,
      q
        ? `No matches for "${els.searchInput.value.trim()}". Add a YouTube API key in Sources for online YT search.`
        : "Type to search across your Local, Drive, and YouTube tracks."
    );
  }

  function renderLibrary() {
    els.playlistGrid.innerHTML = "";
    for (const pl of state.playlists) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "playlist-card";
      const name = document.createElement("strong");
      name.textContent = pl.name;
      const count = document.createElement("span");
      count.textContent = `${pl.trackIds.length} track${pl.trackIds.length === 1 ? "" : "s"}`;
      card.append(name, count);
      card.addEventListener("click", () => {
        state.activePlaylistId = pl.id;
        renderLibrary();
      });
      els.playlistGrid.appendChild(card);
    }

    const activePl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (activePl) {
      els.activePlaylistView.hidden = false;
      els.libraryTracksSection.hidden = true;
      els.activePlaylistName.textContent = activePl.name;
      const plTracks = activePl.trackIds.map(findTrackById).filter(Boolean);
      renderList(
        els.activePlaylistTracks,
        plTracks,
        "Empty playlist — tap + on any track to add it here.",
        {
          makeOptions: (t) => ({
            onRemove: () => {
              activePl.trackIds = activePl.trackIds.filter((id) => id !== t.id);
              saveCollections();
              renderLibrary();
            },
          }),
        }
      );
      return;
    }

    els.activePlaylistView.hidden = true;
    els.libraryTracksSection.hidden = false;

    let tracks = getAllTracks();
    if (state.libraryFilter === "liked") {
      tracks = tracks.filter((t) => state.likedIds.has(t.id));
    } else if (state.libraryFilter !== "all") {
      tracks = tracks.filter((t) => t.source === state.libraryFilter);
    }

    renderList(
      els.libraryTrackList,
      tracks,
      state.libraryFilter === "liked"
        ? "No liked tracks yet. Tap ♡ on songs you love."
        : "No tracks in this category yet."
    );
  }

  function renderQueue() {
    renderList(els.queueList, state.queue, "Queue is empty.", {
      makeOptions: (_, idx) => ({
        onRemove: () => {
          state.queue.splice(idx, 1);
          if (idx < state.queueIndex) state.queueIndex--;
          renderQueue();
        },
      }),
    });
  }

  function renderAll() {
    renderHome();
    renderSearch();
    renderLibrary();
    if (!els.queueSheet.hidden) renderQueue();
    if (state.currentTrack) {
      els.npLikeBtn.classList.toggle("is-liked", state.likedIds.has(state.currentTrack.id));
    }
  }

  // ---------- Actions ----------
  function toggleLike(trackId) {
    if (state.likedIds.has(trackId)) state.likedIds.delete(trackId);
    else state.likedIds.add(trackId);
    saveCollections();
    renderAll();
  }

  function switchView(name) {
    state.activeView = name;
    els.views.forEach((v) => v.classList.toggle("is-active", v.dataset.view === name));
    els.navBtns.forEach((b) => {
      const active = b.dataset.nav === name;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-current", active ? "page" : "false");
    });
    const titles = { home: "Akash! Music", search: "Search", library: "Library", sources: "Sources" };
    els.topTitle.textContent = titles[name] || "Akash! Music";
  }

  function openNowPlaying() {
    if (!state.currentTrack) return;
    els.nowPlaying.hidden = false;
  }

  function openPlaylistSheet(trackId = null) {
    state.playlistModalTrackId = trackId;
    els.playlistSheetTitle.textContent = trackId ? "Add to Playlist" : "Playlists";
    els.playlistPickerList.innerHTML = "";

    for (const pl of state.playlists) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "track-row";
      row.style.cursor = "pointer";
      row.style.width = "100%";
      row.style.justifyContent = "space-between";
      row.style.padding = "12px 14px";

      const label = document.createElement("strong");
      label.textContent = pl.name;
      const meta = document.createElement("span");
      meta.className = "meta-label";
      const alreadyIn = trackId && pl.trackIds.includes(trackId);
      meta.textContent = alreadyIn ? "Added" : `${pl.trackIds.length} tracks`;

      row.append(label, meta);
      row.addEventListener("click", () => {
        if (!trackId) {
          state.activePlaylistId = pl.id;
          els.playlistSheet.hidden = true;
          switchView("library");
          renderLibrary();
          return;
        }
        if (!pl.trackIds.includes(trackId)) {
          pl.trackIds.push(trackId);
          saveCollections();
          showToast(`Added to ${pl.name}`);
        } else {
          showToast(`Already in ${pl.name}`);
        }
        els.playlistSheet.hidden = true;
        renderLibrary();
      });
      els.playlistPickerList.appendChild(row);
    }

    els.playlistSheet.hidden = false;
  }

  // ---------- Event Wiring ----------
  els.navBtns.forEach((btn) =>
    btn.addEventListener("click", () => switchView(btn.dataset.nav))
  );

  document.querySelectorAll("[data-jump-filter]").forEach((tile) => {
    tile.addEventListener("click", () => {
      state.activePlaylistId = null;
      state.libraryFilter = tile.dataset.jumpFilter;
      document
        .querySelectorAll("#libraryFilters .chip")
        .forEach((c) => c.classList.toggle("is-active", c.dataset.libFilter === state.libraryFilter));
      switchView("library");
      renderLibrary();
    });
  });

  const triggerImport = () => els.localFileInput.click();
  $("btnQuickImport").addEventListener("click", triggerImport);
  $("heroImportLocal").addEventListener("click", triggerImport);
  $("srcImportLocal").addEventListener("click", triggerImport);

  els.localFileInput.addEventListener("change", async (e) => {
    await importLocalFiles(e.target.files);
    e.target.value = "";
  });

  const openYtModal = () => {
    els.ytModal.hidden = false;
    setTimeout(() => els.ytUrlInput.focus(), 50);
  };
  $("btnQuickAddYT").addEventListener("click", openYtModal);
  $("heroAddYT").addEventListener("click", openYtModal);
  $("srcAddYT").addEventListener("click", openYtModal);
  $("closeYtModal").addEventListener("click", () => (els.ytModal.hidden = true));
  els.ytModal.addEventListener("click", (e) => {
    if (e.target === els.ytModal) els.ytModal.hidden = true;
  });

  els.addYtForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = els.ytUrlInput.value.trim();
    const id = extractYouTubeId(raw);
    const playlistId = extractYouTubePlaylistId(raw);

    if (!id && playlistId) {
      els.ytModal.hidden = true;
      els.addYtForm.reset();
      await importYouTubePlaylist(raw);
      return;
    }

    if (!id) {
      showToast("Enter a valid YouTube URL, playlist link, or video ID.");
      return;
    }

    let title = els.ytTitleInput.value.trim();
    let artist = els.ytArtistInput.value.trim();
    let duration = 0;
    let coverUrl = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

    if (state.settings.ytApiKey.trim() && (!title || !artist)) {
      try {
        showToast("Fetching track details...");
        const details = await fetchYouTubeVideoDetails([id]);
        const d = details.get(id);
        if (d) {
          if (!title) title = d.title;
          if (!artist) artist = d.artist;
          duration = d.duration || 0;
          coverUrl = d.coverUrl || coverUrl;
        }
      } catch {
        // Fallback to user input / defaults if lookup fails.
      }
    }

    const track = {
      id: `youtube:${id}`,
      source: "youtube",
      title: title || `YouTube Track (${id})`,
      artist: artist || "YouTube",
      duration,
      coverUrl,
      playbackRef: id,
    };
    state.ytTracks = [track, ...state.ytTracks.filter((t) => t.id !== track.id)];
    saveCollections();
    els.addYtForm.reset();
    els.ytModal.hidden = true;
    renderAll();
    updateSourceStatuses();
    playTrack(track, getAllTracks());
  });

  $("btnShuffleAll").addEventListener("click", () => {
    const all = getAllTracks();
    if (!all.length) return;
    state.shuffle = true;
    els.btnShuffle.classList.add("is-active");
    const pick = all[Math.floor(Math.random() * all.length)];
    playTrack(pick, all);
  });

  // Search
  els.searchInput.addEventListener("input", () => {
    state.searchRemoteResults = [];
    els.searchStatus.hidden = true;
    renderSearch();
    renderSearchSuggestions(els.searchInput.value);
  });
  els.searchInput.addEventListener("focus", () => renderSearchSuggestions(els.searchInput.value));
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#searchForm") && !event.target.closest("#searchSuggestions")) {
      els.searchSuggestions.hidden = true;
    }
  });

  els.searchClear.addEventListener("click", () => {
    els.searchInput.value = "";
    state.searchRemoteResults = [];
    els.searchStatus.hidden = true;
    els.searchSuggestions.hidden = true;
    renderSearch();
  });

  async function runYouTubeSearch(q) {
    if (
      !q ||
      !state.settings.ytApiKey.trim() ||
      (state.searchFilter !== "all" && state.searchFilter !== "youtube")
    ) {
      return;
    }
    const requestId = ++state.searchRequestId;
    els.searchStatus.hidden = false;
    els.searchStatus.textContent = "Searching YouTube...";
    try {
      const results = await searchYouTubeAPI(q);
      if (requestId !== state.searchRequestId) return;
      state.searchRemoteResults = results;
      els.searchStatus.textContent = `Showing ${results.length} YouTube results`;
      renderSearch();
    } catch (err) {
      if (requestId !== state.searchRequestId) return;
      els.searchStatus.textContent = err.message || "YouTube search failed — check your API key.";
    }
  }

  els.searchForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = els.searchInput.value.trim();
    if (!q) return;
    rememberSearch(q);
    els.searchSuggestions.hidden = true;
    renderSearch();
    await runYouTubeSearch(q);
  });

  els.discoverChips.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-discover]");
    if (chip) discoverYouTube(chip.dataset.discover);
  });
  els.btnRefreshDiscover.addEventListener("click", refreshPersonalDiscover);

  els.searchFilters.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    state.searchFilter = chip.dataset.source;
    els.searchFilters.querySelectorAll(".chip").forEach((c) => {
      const active = c === chip;
      c.classList.toggle("is-active", active);
      c.setAttribute("aria-selected", String(active));
    });
    renderSearch();
    const q = els.searchInput.value.trim();
    if (q && !state.searchRemoteResults.length) {
      runYouTubeSearch(q);
    }
  });

  // Library & Playlists
  $("btnNewPlaylist").addEventListener("click", () => openPlaylistSheet(null));
  $("closePlaylistSheet").addEventListener("click", () => (els.playlistSheet.hidden = true));
  els.playlistSheet.addEventListener("click", (e) => {
    if (e.target === els.playlistSheet) els.playlistSheet.hidden = true;
  });

  els.createPlaylistForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = els.newPlaylistName.value.trim();
    if (!name) return;
    const pl = { id: `pl-${Date.now()}`, name, trackIds: [] };
    if (state.playlistModalTrackId) pl.trackIds.push(state.playlistModalTrackId);
    state.playlists.unshift(pl);
    saveCollections();
    els.newPlaylistName.value = "";
    els.playlistSheet.hidden = true;
    showToast(`Created "${name}"`);
    renderLibrary();
  });

  els.libraryFilters.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    state.libraryFilter = chip.dataset.libFilter;
    els.libraryFilters.querySelectorAll(".chip").forEach((c) =>
      c.classList.toggle("is-active", c === chip)
    );
    renderLibrary();
  });

  $("btnBackLibrary").addEventListener("click", () => {
    state.activePlaylistId = null;
    renderLibrary();
  });

  $("btnPlayPlaylist").addEventListener("click", () => {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (!pl) return;
    const tracks = pl.trackIds.map(findTrackById).filter(Boolean);
    if (tracks.length) playTrack(tracks[0], tracks);
  });

  $("btnDeletePlaylist").addEventListener("click", () => {
    state.playlists = state.playlists.filter((p) => p.id !== state.activePlaylistId);
    state.activePlaylistId = null;
    saveCollections();
    renderLibrary();
    showToast("Playlist deleted");
  });

  // Mini-Player & Full-Screen Player
  $("miniExpand").addEventListener("click", openNowPlaying);
  els.miniPlayBtn.addEventListener("click", () => togglePlayPause());
  els.miniNextBtn.addEventListener("click", () => playNext(false));
  $("npClose").addEventListener("click", () => (els.nowPlaying.hidden = true));
  els.btnPlayPause.addEventListener("click", () => togglePlayPause());
  $("btnNext").addEventListener("click", () => playNext(false));
  $("btnPrev").addEventListener("click", playPrev);

  els.npLikeBtn.addEventListener("click", () => {
    if (state.currentTrack) toggleLike(state.currentTrack.id);
  });

  $("npAddToPlaylist").addEventListener("click", () => {
    if (state.currentTrack) openPlaylistSheet(state.currentTrack.id);
  });

  els.btnShuffle.addEventListener("click", () => {
    state.shuffle = !state.shuffle;
    els.btnShuffle.classList.toggle("is-active", state.shuffle);
    showToast(state.shuffle ? "Shuffle on" : "Shuffle off");
  });

  els.btnRepeat.addEventListener("click", () => {
    const modes = ["off", "all", "one"];
    state.repeat = modes[(modes.indexOf(state.repeat) + 1) % modes.length];
    els.btnRepeat.classList.toggle("is-active", state.repeat !== "off");
    els.repeatOneDot.hidden = state.repeat !== "one";
    showToast(`Repeat: ${state.repeat}`);
  });

  els.btnSpeed.addEventListener("click", cycleSpeed);
  els.btnSleep.addEventListener("click", cycleSleepTimer);

  $("btnQueueToggle").addEventListener("click", () => {
    renderQueue();
    els.queueSheet.hidden = false;
  });
  els.ytOpenMusic.addEventListener("click", () => {
    pauseYouTube();
    state.isPlaying = false;
    syncPlayStateUI();
  });
  els.ytOpenVideo.addEventListener("click", () => {
    pauseYouTube();
    state.isPlaying = false;
    syncPlayStateUI();
  });
  $("closeQueue").addEventListener("click", () => (els.queueSheet.hidden = true));
  els.queueSheet.addEventListener("click", (e) => {
    if (e.target === els.queueSheet) els.queueSheet.hidden = true;
  });

  // Sources / Settings
  els.btnConnectDrive.addEventListener("click", connectGoogleDrive);
  els.btnDisconnectDrive.addEventListener("click", () => {
    state.driveAccessToken = null;
    state.driveTracks = [];
    saveCollections();
    updateSourceStatuses();
    renderAll();
    showToast("Google Drive disconnected");
  });

  $("btnSaveYtKey").addEventListener("click", () => {
    state.settings.ytApiKey = els.ytApiKey.value.trim();
    saveCollections();
    updateSourceStatuses();
    showToast(state.settings.ytApiKey ? "YouTube API key saved" : "YouTube API key cleared");
  });

  els.btnVerifyYtKey.addEventListener("click", verifyYouTubeApiKey);

  els.btnImportYtPlaylist.addEventListener("click", () => {
    importYouTubePlaylist(els.ytPlaylistUrl.value);
  });

  $("btnResetDemo").addEventListener("click", () => {
    state.demoTracks = createDemoTracks();
    writeLS(STORAGE.demoDisabled, false);
    renderAll();
    showToast("Demo tracks restored");
  });

  $("btnClearData").addEventListener("click", async () => {
    try { await idbClear(); } catch { /* ignore */ }
    Object.values(STORAGE).forEach((k) => {
      try { localStorage.removeItem(k); } catch { /* ignore */ }
    });
    state.localTracks = [];
    state.driveTracks = [];
    state.ytTracks = [];
    state.demoTracks = createDemoTracks();
    state.playlists = [{ id: "pl-mix", name: "Daily Mix", trackIds: [] }];
    state.likedIds.clear();
    state.recentIds = [];
    state.driveAccessToken = null;
    state.settings = { driveClientId: "", ytApiKey: "" };
    updateSourceStatuses();
    renderAll();
    showToast("Local data cleared");
  });

  // ---------- Boot ----------
  async function init() {
    await hydrateLocalTracks();
    updateSourceStatuses();
    renderAll();

    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  init();
})();
