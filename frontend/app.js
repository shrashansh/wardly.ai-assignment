const API_BASE = window.location.origin;
const GREETING = "Hi, I'm your intake assistant. What brings you in today?";

const chatEl = document.getElementById("chat");
const summaryEl = document.getElementById("summary");
const summaryTextEl = document.getElementById("summary-text");
const statusEl = document.getElementById("status");
const composerEl = document.getElementById("composer");
const voicePanelEl = document.getElementById("voice-panel");
const inputEl = document.getElementById("message");
const sendBtn = document.getElementById("send-btn");
const orbEl = document.getElementById("mic-btn");
const orbBarsEl = document.getElementById("orb-bars");
const orbBarSpans = orbBarsEl.querySelectorAll("span");
const voiceHintEl = document.getElementById("voice-hint");
const finalizeBtn = document.getElementById("finalize-btn");
const resetBtn = document.getElementById("reset-btn");
const modeBtns = Array.from(document.querySelectorAll(".mode-btn"));

// ---------- Mode ----------
let mode = localStorage.getItem("intake-mode") || "text";
applyMode(mode);

modeBtns.forEach((btn) =>
  btn.addEventListener("click", () => switchMode(btn.dataset.mode))
);

function switchMode(next) {
  if (next === mode) return;
  endVoiceSession();
  mode = next;
  localStorage.setItem("intake-mode", mode);
  applyMode(mode);
}

function applyMode(m) {
  modeBtns.forEach((b) => b.classList.toggle("active", b.dataset.mode === m));
  if (m === "voice") {
    composerEl.classList.add("hidden");
    voicePanelEl.classList.remove("hidden");
    setOrbState("idle");
    setVoiceHint("Tap the orb to begin the call");
  } else {
    voicePanelEl.classList.add("hidden");
    composerEl.classList.remove("hidden");
    inputEl.focus();
  }
  setStatus("");
}

// ---------- Chat rendering ----------
function addMessage(text, role) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.textContent = text;
  chatEl.appendChild(div);
  chatEl.scrollTop = chatEl.scrollHeight;
}

function setStatus(text, kind = "") {
  statusEl.textContent = text;
  statusEl.className = "status" + (kind ? " " + kind : "");
}

function setBusy(busy) {
  sendBtn.disabled = busy;
  inputEl.disabled = busy;
}

function setOrbState(state) {
  orbEl.className = "voice-orb " + (state || "idle");
  if (state !== "listening") resetOrbBars();
}

function setVoiceHint(text) {
  voiceHintEl.textContent = text;
}

function resetOrbBars() {
  orbBarSpans.forEach((b) => (b.style.height = ""));
}

// ---------- HTTP ----------
async function postJSON(path, body) {
  const res = await fetch(API_BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : "{}",
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} ${text}`);
  }
  return res.json();
}

// ---------- Conversation core ----------
async function sendMessage(text, { autoListen = false } = {}) {
  const message = (text ?? "").trim();
  if (!message) return;

  addMessage(message, "user");
  if (mode === "text") inputEl.value = "";
  setBusy(true);
  if (mode === "voice") {
    setOrbState("thinking");
    setVoiceHint("Thinking…");
  }
  setStatus("Thinking…");

  try {
    const data = await postJSON("/chat", { message });
    addMessage(data.reply, "agent");
    setStatus("");

    if (mode === "voice") {
      await speak(data.reply);
      const completed = !!data.state?.meta?.completed;
      if (!completed && autoListen && voiceSession) {
        startListenLoop();
      } else if (completed) {
        setOrbState("idle");
        setVoiceHint("Conversation complete — tap Finalize for the summary");
      } else {
        setOrbState("idle");
      }
    } else {
      inputEl.focus();
    }
  } catch (err) {
    addMessage(`⚠ ${err.message}`, "system");
    setStatus("");
    if (mode === "voice") {
      setOrbState("idle");
      setVoiceHint("Something went wrong — tap the orb to retry");
    }
  } finally {
    setBusy(false);
  }
}

composerEl.addEventListener("submit", (e) => {
  e.preventDefault();
  if (mode !== "text") return;
  sendMessage(inputEl.value);
});

finalizeBtn.addEventListener("click", async () => {
  setBusy(true);
  finalizeBtn.disabled = true;
  endVoiceSession();
  setStatus("Generating summary…");
  try {
    const data = await postJSON("/finalize");
    const text = `CC:\n${data.cc}\n\nHPI:\n${data.hpi}\n\nROS:\n${data.ros}`;
    summaryTextEl.textContent = text;
    summaryEl.classList.remove("hidden");
    addMessage("Clinical summary generated.", "system");
    setStatus("");
  } catch (err) {
    addMessage(`⚠ ${err.message}`, "system");
    setStatus("");
  } finally {
    setBusy(false);
    finalizeBtn.disabled = false;
  }
});

resetBtn.addEventListener("click", async () => {
  setBusy(true);
  endVoiceSession();
  try {
    const data = await postJSON("/reset");
    chatEl.innerHTML = "";
    summaryEl.classList.add("hidden");
    summaryTextEl.textContent = "";
    addMessage(data.reply || GREETING, "agent");
    setStatus("");
    if (mode === "voice") setVoiceHint("Tap the orb to begin the call");
  } catch (err) {
    addMessage(`⚠ ${err.message}`, "system");
  } finally {
    setBusy(false);
  }
});

// =====================================================================
// VOICE MODE — VAD-driven realtime loop, ChatGPT-style
// =====================================================================

const canRecord =
  !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

const VAD_RMS_THRESHOLD = 0.018;
const VAD_SILENCE_MS = 1100;
const VAD_MIN_SPEECH_MS = 350;
const VAD_MAX_UTTERANCE_MS = 15000;

let voiceSession = false;
let audioCtx = null;
let analyser = null;
let micStream = null;
let micSource = null;
let mediaRecorder = null;
let audioChunks = [];

let vadActive = false;
let speechStarted = false;
let speechStartedAt = 0;
let lastVoiceAt = 0;
let vadRafId = null;

let visualizerRafId = null;

let currentAudio = null;

orbEl.addEventListener("click", async () => {
  if (mode !== "voice") return;
  if (!voiceSession) {
    await startVoiceSession();
  } else {
    endVoiceSession();
  }
});

async function startVoiceSession() {
  if (!canRecord) {
    addMessage("⚠ Voice not supported in this browser.", "system");
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    addMessage(`⚠ Microphone blocked: ${err.message}`, "system");
    return;
  }

  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  micSource = audioCtx.createMediaStreamSource(micStream);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.5;
  micSource.connect(analyser);

  voiceSession = true;
  await speak(GREETING);
  if (voiceSession) startListenLoop();
}

function endVoiceSession() {
  voiceSession = false;
  vadActive = false;
  speechStarted = false;
  if (vadRafId) cancelAnimationFrame(vadRafId);
  vadRafId = null;
  stopMicVisualizer();
  stopRecorder(true);
  if (micSource) {
    try { micSource.disconnect(); } catch {}
    micSource = null;
  }
  if (audioCtx) {
    try { audioCtx.close(); } catch {}
    audioCtx = null;
  }
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
  stopSpeaking();
  setOrbState("idle");
  setVoiceHint("Tap the orb to begin the call");
  setStatus("");
}

function startListenLoop() {
  if (!voiceSession) return;
  audioChunks = [];
  speechStarted = false;
  vadActive = true;

  mediaRecorder = new MediaRecorder(micStream, { mimeType: "audio/webm" });
  mediaRecorder.ondataavailable = (e) => {
    if (e.data.size > 0) audioChunks.push(e.data);
  };
  mediaRecorder.onstop = onUtteranceEnd;
  mediaRecorder.start();

  setOrbState("listening");
  setVoiceHint("Listening… speak naturally");
  setStatus("Listening…", "listening");
  startMicVisualizer();
  vadTick();
}

function vadTick() {
  if (!vadActive) return;
  const buf = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = (buf[i] - 128) / 128;
    sum += x * x;
  }
  const rms = Math.sqrt(sum / buf.length);
  const now = performance.now();

  if (rms > VAD_RMS_THRESHOLD) {
    if (!speechStarted) {
      speechStarted = true;
      speechStartedAt = now;
    }
    lastVoiceAt = now;
  } else if (
    speechStarted &&
    now - lastVoiceAt > VAD_SILENCE_MS &&
    now - speechStartedAt > VAD_MIN_SPEECH_MS
  ) {
    finishUtterance();
    return;
  }

  if (speechStarted && now - speechStartedAt > VAD_MAX_UTTERANCE_MS) {
    finishUtterance();
    return;
  }

  vadRafId = requestAnimationFrame(vadTick);
}

function finishUtterance() {
  vadActive = false;
  if (vadRafId) cancelAnimationFrame(vadRafId);
  vadRafId = null;
  stopMicVisualizer();
  stopRecorder(false);
}

function stopRecorder(silent) {
  if (mediaRecorder && mediaRecorder.state === "recording") {
    if (silent) mediaRecorder.onstop = null;
    try { mediaRecorder.stop(); } catch {}
  }
}

async function onUtteranceEnd() {
  setOrbState("thinking");
  setVoiceHint("Transcribing…");
  setStatus("Transcribing…");

  const blob = new Blob(audioChunks, { type: "audio/webm" });
  audioChunks = [];

  if (!speechStarted || blob.size < 1000) {
    if (voiceSession) startListenLoop();
    return;
  }

  try {
    const fd = new FormData();
    fd.append("audio", blob, "audio.webm");
    const res = await fetch(API_BASE + "/voice/transcribe", {
      method: "POST",
      body: fd,
    });
    if (!res.ok) throw new Error(`transcribe ${res.status}`);
    const { text } = await res.json();
    if (text && text.length > 1) {
      sendMessage(text, { autoListen: true });
    } else if (voiceSession) {
      startListenLoop();
    }
  } catch (err) {
    addMessage(`⚠ ${err.message}`, "system");
    if (voiceSession) startListenLoop();
  }
}

// ---------- Live mic-reactive bar visualizer ----------
function startMicVisualizer() {
  stopMicVisualizer();
  if (!analyser) return;
  const freq = new Uint8Array(analyser.frequencyBinCount);
  const numBars = orbBarSpans.length;
  // Sample low-mid frequencies (voice band), skip high freq noise
  const usableBins = Math.floor(analyser.frequencyBinCount * 0.5);
  const bucket = Math.max(1, Math.floor(usableBins / numBars));

  function tick() {
    if (!orbEl.classList.contains("listening")) {
      visualizerRafId = null;
      return;
    }
    analyser.getByteFrequencyData(freq);
    for (let i = 0; i < numBars; i++) {
      let sum = 0;
      const start = i * bucket;
      for (let j = 0; j < bucket; j++) sum += freq[start + j] || 0;
      const avg = sum / bucket / 255;
      // Boost slightly so quiet voice still moves bars
      const boosted = Math.min(1, avg * 1.6);
      const height = 6 + boosted * 38;
      orbBarSpans[i].style.height = height + "px";
    }
    visualizerRafId = requestAnimationFrame(tick);
  }
  tick();
}

function stopMicVisualizer() {
  if (visualizerRafId) cancelAnimationFrame(visualizerRafId);
  visualizerRafId = null;
  resetOrbBars();
}

// ---------- TTS via streaming GET endpoint ----------
async function speak(text) {
  if (mode !== "voice") return;
  stopSpeaking();
  setOrbState("speaking");
  setVoiceHint("Speaking…");
  setStatus("Speaking…", "speaking");

  const url = API_BASE + "/voice/speak?text=" + encodeURIComponent(text);
  currentAudio = new Audio();
  currentAudio.preload = "auto";
  currentAudio.src = url;

  await new Promise((resolve) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    currentAudio.onended = done;
    currentAudio.onerror = done;
    currentAudio.play().catch(done);
  });

  currentAudio = null;
  setStatus("");
}

function stopSpeaking() {
  if (currentAudio) {
    try { currentAudio.pause(); } catch {}
    try { currentAudio.removeAttribute("src"); currentAudio.load(); } catch {}
    currentAudio = null;
  }
}

// ---------- Greeting ----------
addMessage(GREETING, "agent");
if (mode !== "voice") inputEl.focus();
