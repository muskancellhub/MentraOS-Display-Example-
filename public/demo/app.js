const $ = (id) => document.getElementById(id);

const els = {
  linePrimary: $("line-primary"),
  lineSecondary: $("line-secondary"),
  lineTertiary: $("line-tertiary"),
  mirrorCard: $("mirror-card"),
  bridgePill: $("bridge-pill"),
  bridgeStatus: $("bridge-status"),
  phaseGrid: $("phase-grid"),
  seconds: $("seconds"),
  points: $("points"),
  rank: $("rank"),
  lobbyPlayers: $("lobby-players"),
  lobbyCapacity: $("lobby-capacity"),
  delta: $("delta"),
  name1: $("name-1"),
  score1: $("score-1"),
  name2: $("name-2"),
  score2: $("score-2"),
  name3: $("name-3"),
  score3: $("score-3"),
  toastPlus: $("toast-plus"),
  toastWinner: $("toast-winner"),
  toastReconnect: $("toast-reconnect"),
  customToastText: $("custom-toast-text"),
  toastCustom: $("toast-custom"),
  autoplayStart: $("autoplay-start"),
  autoplayStop: $("autoplay-stop"),
  bridgeUrl: $("bridge-url"),
  bridgeConnect: $("bridge-connect"),
  bridgeDisconnect: $("bridge-disconnect"),
};

const state = {
  phase: "submit",
  secondsRemaining: 18,
  points: 120,
  rank: 2,
  pointsDelta: 40,
  connected: true,
  lobbyPlayers: 6,
  lobbyCapacity: 8,
  leaderboard: [
    { name: "Sam", score: 180, rank: 1, isSelf: false },
    { name: "You", score: 120, rank: 2, isSelf: true },
    { name: "Ari", score: 100, rank: 3, isSelf: false },
  ],
  toast: null,
  lastBridgeEventAt: Date.now(),
};

let bridgeSocket = null;
let bridgeMode = "local";
let autoplayTimer = null;
let autoplayStep = 0;

const autoplayScript = [
  () =>
    updateState({
      phase: "lobby",
      connected: true,
      points: 0,
      rank: 4,
      lobbyPlayers: 6,
      lobbyCapacity: 8,
      leaderboard: [
        { name: "Sam", score: 0, rank: 1, isSelf: false },
        { name: "Ari", score: 0, rank: 2, isSelf: false },
        { name: "You", score: 0, rank: 3, isSelf: true },
      ],
      toast: null,
    }),
  () => updateState({ phase: "submit", secondsRemaining: 18 }),
  () => {
    updateState({ phase: "submit", secondsRemaining: 9, points: 80, rank: 3 });
    showToast("+40 PTS");
  },
  () => updateState({ phase: "watch", points: 120, rank: 2 }),
  () => updateState({ phase: "vote", secondsRemaining: 9, points: 120, rank: 2 }),
  () => {
    updateState({ phase: "results", pointsDelta: 40, points: 160, rank: 2 });
    showToast("ROUND WINNER!");
  },
  () =>
    updateState({
      phase: "final",
      points: 240,
      rank: 2,
      leaderboard: [
        { name: "Sam", score: 280, rank: 1, isSelf: false },
        { name: "You", score: 240, rank: 2, isSelf: true },
        { name: "Ari", score: 210, rank: 3, isSelf: false },
      ],
    }),
];

function n(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : fallback;
}

function parsePhase(raw) {
  if (typeof raw !== "string") return state.phase;
  const p = raw.trim().toLowerCase();
  if (p === "disconnected" || p === "offline") return "disconnected";
  if (p === "lobby") return "lobby";
  if (p === "submit") return "submit";
  if (p === "watch" || p === "wait" || p === "reveal") return "watch";
  if (p === "vote") return "vote";
  if (p === "results" || p === "result") return "results";
  if (p === "final" || p === "game_end" || p === "end") return "final";
  return state.phase;
}

function parseLeaderboard(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry, idx) => {
      if (!entry || typeof entry !== "object") return null;
      const name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : `P${idx + 1}`;
      return {
        name,
        score: n(entry.score ?? entry.points ?? 0, 0),
        rank: n(entry.rank ?? entry.position ?? idx + 1, idx + 1),
        isSelf: Boolean(entry.isSelf) || name.toLowerCase() === "you",
      };
    })
    .filter(Boolean);
}

function updateState(patch, touch = true) {
  Object.assign(state, patch);
  if (touch) {
    state.lastBridgeEventAt = Date.now();
  }
  render();
}

function showToast(message, durationMs = 2000) {
  if (!message) return;
  state.toast = {
    text: String(message).slice(0, 42),
    expiresAt: Date.now() + Math.min(2500, Math.max(1500, n(durationMs, 2000))),
  };
  render();
}

function buildPrimary() {
  if (!state.connected || state.phase === "disconnected") return "OFFLINE";
  if (state.phase === "lobby") return "LOBBY";
  if (state.phase === "submit") return `SUBMIT • ${state.secondsRemaining}s`;
  if (state.phase === "watch") return "WATCH";
  if (state.phase === "vote") return `VOTE • ${state.secondsRemaining}s`;
  if (state.phase === "results") return "RESULTS";
  if (state.phase === "final") return "FINAL";
  return "OFFLINE";
}

function buildSecondary() {
  if (!state.connected || state.phase === "disconnected") return "Reconnecting...";
  if (state.phase === "lobby") return `Players: ${state.lobbyPlayers}/${state.lobbyCapacity}`;
  if (state.phase === "results") return `${state.pointsDelta >= 0 ? "+" : ""}${state.pointsDelta} PTS`;
  if (state.phase === "final") return `RANK #${state.rank} • ${state.points} PTS`;
  return `PTS: ${state.points}   RANK: #${state.rank}`;
}

function shortLabel(name, isSelf) {
  if (isSelf) return "YOU";
  return name.length > 8 ? name.slice(0, 8) : name;
}

function buildTertiary() {
  if (state.toast && Date.now() < state.toast.expiresAt) return state.toast.text;

  const inGame = ["submit", "watch", "vote", "results"].includes(state.phase);
  if (inGame && Date.now() - state.lastBridgeEventAt > 5000) return "SYNC...";

  const top = [...state.leaderboard]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 3)
    .map((entry) => `#${entry.rank} ${shortLabel(entry.name, entry.isSelf)}:${entry.score}`)
    .join("  ");
  return top ? `LEAD ${top}` : "";
}

function render() {
  const primary = buildPrimary();
  const secondary = buildSecondary();
  const tertiary = buildTertiary();

  els.linePrimary.textContent = primary;
  els.lineSecondary.textContent = secondary;
  els.lineTertiary.textContent = tertiary;
  els.lineTertiary.style.opacity = tertiary ? "1" : "0";
  els.linePrimary.classList.toggle(
    "urgent",
    (state.phase === "submit" || state.phase === "vote") && state.secondsRemaining <= 10,
  );

  els.mirrorCard.textContent = `${primary}\n${secondary}\n${tertiary || " "}`.trimEnd();

  const buttons = els.phaseGrid.querySelectorAll("button[data-phase]");
  buttons.forEach((button) => {
    button.classList.toggle("active", button.dataset.phase === state.phase);
  });

  els.seconds.value = String(state.secondsRemaining);
  els.points.value = String(state.points);
  els.rank.value = String(state.rank);
  els.lobbyPlayers.value = String(state.lobbyPlayers);
  els.lobbyCapacity.value = String(state.lobbyCapacity);
  els.delta.value = String(state.pointsDelta);

  const lb = [...state.leaderboard].sort((a, b) => a.rank - b.rank);
  if (lb[0]) {
    els.name1.value = lb[0].name;
    els.score1.value = String(lb[0].score);
  }
  if (lb[1]) {
    els.name2.value = lb[1].name;
    els.score2.value = String(lb[1].score);
  }
  if (lb[2]) {
    els.name3.value = lb[2].name;
    els.score3.value = String(lb[2].score);
  }
}

function pullControlsIntoState() {
  const leaderboard = [
    { name: els.name1.value.trim() || "P1", score: n(els.score1.value, 0), rank: 1, isSelf: false },
    { name: els.name2.value.trim() || "You", score: n(els.score2.value, 0), rank: 2, isSelf: true },
    { name: els.name3.value.trim() || "P3", score: n(els.score3.value, 0), rank: 3, isSelf: false },
  ];

  updateState({
    secondsRemaining: Math.max(0, n(els.seconds.value, state.secondsRemaining)),
    points: n(els.points.value, state.points),
    rank: Math.max(1, n(els.rank.value, state.rank)),
    lobbyPlayers: Math.max(0, n(els.lobbyPlayers.value, state.lobbyPlayers)),
    lobbyCapacity: Math.max(1, n(els.lobbyCapacity.value, state.lobbyCapacity)),
    pointsDelta: n(els.delta.value, state.pointsDelta),
    leaderboard,
  });
}

function applyStatusPayload(payload) {
  const parsedLeaderboard = parseLeaderboard(payload.leaderboard);
  updateState({
    phase: parsePhase(payload.phase),
    secondsRemaining: n(
      payload.secondsRemaining ?? payload.timeRemainingSec ?? payload.timeLeftSec ?? state.secondsRemaining,
      state.secondsRemaining,
    ),
    points: n(payload.points ?? payload.score ?? state.points, state.points),
    rank: Math.max(1, n(payload.rank ?? payload.position ?? state.rank, state.rank)),
    pointsDelta: n(payload.pointsDelta ?? payload.delta ?? state.pointsDelta, state.pointsDelta),
    lobbyPlayers: n(payload.playersInLobby ?? payload.players ?? state.lobbyPlayers, state.lobbyPlayers),
    lobbyCapacity: n(payload.lobbyCapacity ?? payload.maxPlayers ?? state.lobbyCapacity, state.lobbyCapacity),
    connected:
      typeof payload.connected === "boolean" ? payload.connected : String(payload.connected).toLowerCase() !== "false",
    leaderboard: parsedLeaderboard.length ? parsedLeaderboard : state.leaderboard,
  });

  if (typeof payload.toast === "string" && payload.toast.trim()) {
    showToast(payload.toast.trim());
  }
}

function applyScorePayload(payload) {
  const parsed = parseLeaderboard(payload.leaderboard);
  updateState({
    points: n(payload.points ?? payload.score ?? state.points, state.points),
    rank: Math.max(1, n(payload.rank ?? payload.position ?? payload.currentRank ?? state.rank, state.rank)),
    pointsDelta: n(payload.pointsDelta ?? payload.delta ?? state.pointsDelta, state.pointsDelta),
    leaderboard: parsed.length ? parsed : state.leaderboard,
  });
}

function applyBridgeEnvelope(envelope) {
  if (!envelope || typeof envelope !== "object" || typeof envelope.type !== "string") return;
  const payload = envelope.payload && typeof envelope.payload === "object" ? envelope.payload : {};

  if (envelope.type === "status_update") applyStatusPayload(payload);
  if (envelope.type === "score_update" || envelope.type === "leaderboard_update") applyScorePayload(payload);
  if (envelope.type === "toast") showToast(payload.message, payload.durationMs);
  if (envelope.type === "connection_state") {
    const connected = typeof payload.connected === "boolean" ? payload.connected : false;
    updateState({ connected, phase: connected ? state.phase : "disconnected" });
    if (typeof payload.message === "string" && payload.message.trim()) showToast(payload.message.trim());
  }
}

function setBridgeStatus(text, isError = false) {
  els.bridgeStatus.textContent = text;
  els.bridgeStatus.classList.toggle("danger", isError);
}

function connectBridge() {
  if (bridgeSocket && (bridgeSocket.readyState === WebSocket.OPEN || bridgeSocket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const url = els.bridgeUrl.value.trim();
  if (!url) {
    setBridgeStatus("Bridge URL is required.", true);
    return;
  }

  setBridgeStatus("Connecting to bridge...");
  bridgeSocket = new WebSocket(url);

  bridgeSocket.addEventListener("open", () => {
    bridgeMode = "live";
    els.bridgePill.textContent = "Mode: Live Bridge";
    setBridgeStatus(`Connected to ${url}`);
  });

  bridgeSocket.addEventListener("message", (event) => {
    try {
      const message = JSON.parse(String(event.data));
      if (message.type) {
        applyBridgeEnvelope(message);
        setBridgeStatus(`Last event: ${message.type}`);
      } else if (message.ok === false) {
        setBridgeStatus(`Bridge rejected event: ${message.error || "unknown"}`, true);
      } else if (message.message) {
        setBridgeStatus(message.message);
      }
    } catch {
      setBridgeStatus("Received non-JSON message from bridge.", true);
    }
  });

  bridgeSocket.addEventListener("close", () => {
    bridgeMode = "local";
    els.bridgePill.textContent = "Mode: Local Simulation";
    setBridgeStatus("Bridge disconnected.");
  });

  bridgeSocket.addEventListener("error", () => {
    setBridgeStatus("Bridge connection error.", true);
  });
}

function disconnectBridge() {
  if (bridgeSocket) {
    bridgeSocket.close();
    bridgeSocket = null;
  }
}

function startAutoplay() {
  if (autoplayTimer) return;
  bridgeMode = "local";
  els.bridgePill.textContent = "Mode: Local Simulation";
  autoplayStep = 0;
  autoplayTimer = setInterval(() => {
    autoplayScript[autoplayStep % autoplayScript.length]();
    autoplayStep += 1;
  }, 2400);
  autoplayScript[0]();
  setBridgeStatus("Auto demo is running.");
}

function stopAutoplay() {
  if (!autoplayTimer) return;
  clearInterval(autoplayTimer);
  autoplayTimer = null;
  setBridgeStatus("Auto demo stopped.");
}

function wireUI() {
  els.phaseGrid.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target ? target.closest("button[data-phase]") : null;
    if (!button) return;
    const phase = button.dataset.phase;
    updateState({
      phase,
      connected: phase !== "disconnected",
    });
  });

  [els.seconds, els.points, els.rank, els.lobbyPlayers, els.lobbyCapacity, els.delta].forEach((input) => {
    input.addEventListener("input", pullControlsIntoState);
  });

  [els.name1, els.score1, els.name2, els.score2, els.name3, els.score3].forEach((input) => {
    input.addEventListener("input", pullControlsIntoState);
  });

  els.toastPlus.addEventListener("click", () => showToast("+40 PTS"));
  els.toastWinner.addEventListener("click", () => showToast("ROUND WINNER!"));
  els.toastReconnect.addEventListener("click", () => showToast("RECONNECTED"));
  els.toastCustom.addEventListener("click", () => showToast(els.customToastText.value || "PLOT TWIST!"));
  els.autoplayStart.addEventListener("click", startAutoplay);
  els.autoplayStop.addEventListener("click", stopAutoplay);
  els.bridgeConnect.addEventListener("click", connectBridge);
  els.bridgeDisconnect.addEventListener("click", disconnectBridge);
}

setInterval(() => {
  if (state.toast && Date.now() >= state.toast.expiresAt) {
    state.toast = null;
  }

  if (
    state.connected &&
    (state.phase === "submit" || state.phase === "vote") &&
    Number.isFinite(state.secondsRemaining) &&
    state.secondsRemaining > 0
  ) {
    state.secondsRemaining -= 1;
    els.seconds.value = String(state.secondsRemaining);
  }

  render();
}, 1000);

wireUI();
render();
setBridgeStatus("Use controls for local demo, or connect to ws://localhost:8787 for live data.");
els.bridgePill.textContent = bridgeMode === "live" ? "Mode: Live Bridge" : "Mode: Local Simulation";
