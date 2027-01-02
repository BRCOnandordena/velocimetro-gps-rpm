"use strict";

/* Velocímetro: velocidad por GPS + rpm estimadas desde el micrófono.
   Muestreo cada 1 segundo; el valor mostrado es la media de las últimas
   3 muestras, tanto en velocidad como en frecuencia dominante. */

const SAMPLE_MS = 1000;          // una muestra por segundo
const WINDOW = 3;                // media de las últimas 3 muestras
const SPEED_MAX_KMH = 200;       // fondo de escala del reloj de velocidad
const RPM_MAX = 8000;            // fondo de escala del reloj de rpm
const FREQ_MIN_HZ = 500;         // filtro de sonido: solo se coge entre 500 y 7000 Hz
const FREQ_MAX_HZ = 7000;
const MIN_LEVEL_DB = -75;        // por debajo, se considera silencio

/* ---------- Funciones puras (probables sin sensores) ---------- */

function averageLast(values, windowSize = WINDOW) {
  const slice = values.slice(-windowSize);
  if (slice.length === 0) return 0;
  return slice.reduce((sum, v) => sum + v, 0) / slice.length;
}

function pushSample(samples, value, windowSize = WINDOW) {
  samples.push(value);
  while (samples.length > windowSize) samples.shift();
  return averageLast(samples, windowSize);
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/* Velocidad en km/h entre dos posiciones GPS consecutivas. */
function speedKmhFromPositions(prev, next) {
  const dtSeconds = (next.timestamp - prev.timestamp) / 1000;
  if (!(dtSeconds > 0)) return 0;
  const meters = haversineMeters(prev.latitude, prev.longitude, next.latitude, next.longitude);
  return (meters / dtSeconds) * 3.6;
}

/* Frecuencia con más volumen en el espectro (dB por bin), con
   interpolación parabólica entre bins vecinos para afinar el pico. */
function findPeakFrequency(freqDb, sampleRate, fftSize, minHz = FREQ_MIN_HZ, maxHz = FREQ_MAX_HZ) {
  const binHz = sampleRate / fftSize;
  const firstBin = Math.max(1, Math.ceil(minHz / binHz));
  const lastBin = Math.min(freqDb.length - 2, Math.floor(maxHz / binHz));
  let peakBin = -1;
  let peakDb = -Infinity;
  for (let i = firstBin; i <= lastBin; i += 1) {
    if (freqDb[i] > peakDb) {
      peakDb = freqDb[i];
      peakBin = i;
    }
  }
  if (peakBin < 0) return { frequencyHz: 0, levelDb: -Infinity };
  const alpha = freqDb[peakBin - 1];
  const beta = freqDb[peakBin];
  const gamma = freqDb[peakBin + 1];
  const denominator = alpha - 2 * beta + gamma;
  const offset = denominator !== 0 ? 0.5 * (alpha - gamma) / denominator : 0;
  return { frequencyHz: (peakBin + offset) * binHz, levelDb: peakDb };
}

function hzToRpm(frequencyHz, pulsesPerRev = 1) {
  if (!(pulsesPerRev > 0)) return 0;
  return (frequencyHz * 60) / pulsesPerRev;
}

/* Ángulo de la aguja: -120° (mínimo) a +120° (máximo), como un tablero. */
function needleAngle(value, max) {
  const ratio = Math.min(1, Math.max(0, value / max));
  return -120 + ratio * 240;
}

/* Inclinación desde DeviceOrientation: beta (cabeceo) y gamma (balanceo),
   girados según la orientación de la pantalla para que ↔ sea siempre el
   balanceo lateral del vehículo y ↕ el cabeceo, se monte como se monte. */
function tiltFromOrientation(beta, gamma, screenAngle = 0) {
  const rad = ((screenAngle || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    roll: gamma * cos + beta * sin,
    pitch: -gamma * sin + beta * cos,
  };
}

/* Resta el cero calibrado (doble toque): a partir de ahí, 0° es la
   posición en la que estaba el móvil al calibrar. */
function applyTiltZero(tilt, zero) {
  return { roll: tilt.roll - zero.roll, pitch: tilt.pitch - zero.pitch };
}

/* Desplazamiento de la burbuja en % del radio: fondo de escala 35°,
   la burbuja va hacia el lado alto, como en un nivel de burbuja. */
const LEVEL_MAX_DEG = 35;
function bubbleOffset(tilt, maxDeg = LEVEL_MAX_DEG) {
  const clamp = (v) => Math.min(1, Math.max(-1, v));
  return {
    x: clamp(-tilt.roll / maxDeg),
    y: clamp(tilt.pitch / maxDeg),
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    averageLast, pushSample, haversineMeters, speedKmhFromPositions,
    findPeakFrequency, hzToRpm, needleAngle,
    tiltFromOrientation, applyTiltZero, bubbleOffset,
  };
}

/* ---------- Interfaz (solo en el navegador) ---------- */

if (typeof document !== "undefined") {
  const $ = (id) => document.getElementById(id);
  const els = {
    start: $("startBtn"), stop: $("stopBtn"), demo: $("demoBtn"),
    pulses: $("pulsesPerRev"), message: $("message"),
    gpsStatus: $("gpsStatus"), micStatus: $("micStatus"),
    speedValue: $("speedValue"), rpmValue: $("rpmValue"),
    view: $("viewBtn"), hud: $("hudBtn"), fullscreen: $("fullscreenBtn"),
    level: $("levelBtn"), levelPanel: $("levelPanel"),
    levelBubble: $("levelBubble"),
    rollValue: $("rollValue"), pitchValue: $("pitchValue"),
    digitalPanel: $("digitalPanel"),
    digitalSpeed: $("digitalSpeed"), digitalRpm: $("digitalRpm"),
    gauges: document.querySelector(".gauges"),
    speedNeedle: document.querySelector("#speedGauge [data-needle]"),
    rpmNeedle: document.querySelector("#rpmGauge [data-needle]"),
  };

  function buildTicks(gaugeId, max, majorStep, minorStep, labelDivisor, redFrom) {
    const group = document.querySelector(`#${gaugeId} [data-ticks]`);
    const NS = "http://www.w3.org/2000/svg";
    for (let v = 0; v <= max; v += minorStep) {
      const major = v % majorStep === 0;
      const angle = ((needleAngle(v, max) - 90) * Math.PI) / 180;
      const rOuter = 132;
      const rInner = major ? 112 : 122;
      const line = document.createElementNS(NS, "line");
      line.setAttribute("x1", 150 + rInner * Math.cos(angle));
      line.setAttribute("y1", 150 + rInner * Math.sin(angle));
      line.setAttribute("x2", 150 + rOuter * Math.cos(angle));
      line.setAttribute("y2", 150 + rOuter * Math.sin(angle));
      line.setAttribute("stroke-width", major ? 3 : 1.5);
      if (!major) line.classList.add("minor");
      if (redFrom !== null && v >= redFrom) line.classList.add("red");
      group.appendChild(line);
      if (major) {
        const text = document.createElementNS(NS, "text");
        const rText = 92;
        text.setAttribute("x", 150 + rText * Math.cos(angle));
        text.setAttribute("y", 150 + rText * Math.sin(angle));
        if (redFrom !== null && v >= redFrom) text.classList.add("red");
        text.textContent = String(v / labelDivisor);
        group.appendChild(text);
      }
    }
  }

  buildTicks("speedGauge", SPEED_MAX_KMH, 20, 10, 1, null);
  buildTicks("rpmGauge", RPM_MAX, 1000, 500, 1000, 6000);

  const state = {
    running: false,
    demo: false,
    timer: null,
    watchId: null,
    stream: null,
    audioCtx: null,
    analyser: null,
    wakeLock: null,
    latestPosition: null,   // última posición GPS recibida
    sampledPosition: null,  // posición usada en la muestra anterior
    speedSamples: [],
    freqSamples: [],
    demoTick: 0,
    levelOn: false,
    tiltRaw: null,      // última inclinación sin calibrar
    tiltZero: { roll: 0, pitch: 0 },
  };
  try {
    const savedZero = JSON.parse(localStorage.getItem("nivel-cero") || "null");
    if (savedZero && isFinite(savedZero.roll) && isFinite(savedZero.pitch)) {
      state.tiltZero = savedZero;
    }
  } catch { /* sin almacenamiento: el cero dura la sesión */ }

  /* Los estados son iconos: el texto va en title/aria-label. */
  function setStatus(el, text, kind) {
    el.className = `pill ${kind}`;
    el.title = text;
    el.setAttribute("aria-label", text);
  }

  /* Sin textos explicativos en pantalla: el mensaje solo aparece si hay error. */
  function setMessage(text, isError = false) {
    els.message.textContent = isError ? text : "";
    els.message.classList.toggle("error", isError);
    els.message.hidden = !isError;
  }

  function render(speedKmh, rpm, freqHz) {
    els.speedValue.textContent = String(Math.round(speedKmh));
    els.rpmValue.textContent = String(Math.round(rpm / 10) * 10);
    els.digitalSpeed.textContent = els.speedValue.textContent;
    els.digitalRpm.textContent = els.rpmValue.textContent;
    els.speedNeedle.style.transform = `rotate(${needleAngle(speedKmh, SPEED_MAX_KMH)}deg)`;
    els.rpmNeedle.style.transform = `rotate(${needleAngle(rpm, RPM_MAX)}deg)`;
    void freqHz;
  }

  /* Una muestra por segundo: velocidad GPS y frecuencia dominante. */
  function takeSample() {
    let speedKmh = null;

    if (state.demo) {
      state.demoTick += 1;
      const t = state.demoTick;
      speedKmh = Math.max(0, 55 + 45 * Math.sin(t / 6) + (Math.random() - 0.5) * 4);
      const demoHz = 45 + 35 * (0.5 + 0.5 * Math.sin(t / 4)) + (Math.random() - 0.5) * 2;
      const avgSpeed = pushSample(state.speedSamples, speedKmh);
      const avgHz = pushSample(state.freqSamples, demoHz);
      render(avgSpeed, hzToRpm(avgHz, Number(els.pulses.value)), avgHz);
      if (state.levelOn && !state.tiltRaw) {
        renderTilt({
          roll: 14 * Math.sin(t / 5),
          pitch: 10 * Math.sin(t / 7 + 1),
        });
      }
      return;
    }

    if (state.latestPosition) {
      const pos = state.latestPosition;
      if (typeof pos.speed === "number" && pos.speed >= 0) {
        speedKmh = pos.speed * 3.6; // el GPS ya da m/s
      } else if (state.sampledPosition) {
        speedKmh = speedKmhFromPositions(state.sampledPosition, pos);
      }
      state.sampledPosition = pos;
    }

    let avgHz = null;
    if (state.analyser) {
      const freqDb = new Float32Array(state.analyser.frequencyBinCount);
      state.analyser.getFloatFrequencyData(freqDb);
      const peak = findPeakFrequency(freqDb, state.audioCtx.sampleRate, state.analyser.fftSize);
      const hz = peak.levelDb >= MIN_LEVEL_DB ? peak.frequencyHz : 0;
      avgHz = pushSample(state.freqSamples, hz);
    }

    const avgSpeed = speedKmh === null
      ? averageLast(state.speedSamples)
      : pushSample(state.speedSamples, speedKmh);
    const rpm = avgHz === null ? 0 : hzToRpm(avgHz, Number(els.pulses.value));
    render(avgSpeed, rpm, avgHz);
  }

  async function start() {
    if (state.running) return;
    if (!window.isSecureContext) {
      setMessage("Esta página no está en un contexto seguro: sírvela por HTTPS (o ábrela en localhost) para poder pedir GPS y micrófono.", true);
      return;
    }
    state.demo = false;
    state.speedSamples = [];
    state.freqSamples = [];
    state.latestPosition = null;
    state.sampledPosition = null;
    els.start.disabled = true;
    setMessage("Pidiendo permisos de ubicación y micrófono…");

    let gpsOk = false;
    let micOk = false;

    if ("geolocation" in navigator) {
      state.watchId = navigator.geolocation.watchPosition(
        (position) => {
          gpsOk = true;
          state.latestPosition = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            speed: position.coords.speed,
            accuracy: position.coords.accuracy,
            timestamp: position.timestamp,
          };
          setStatus(els.gpsStatus, "GPS: activo", "on");
        },
        (error) => {
          setStatus(els.gpsStatus, "GPS: sin permiso", "error");
          setMessage(`GPS no disponible (${error.message}). Revisa el permiso de ubicación del navegador.`, true);
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
      );
    } else {
      setStatus(els.gpsStatus, "GPS: no soportado", "error");
    }

    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const source = state.audioCtx.createMediaStreamSource(state.stream);
      // Filtro paso banda 500-7000 Hz: fuera de esa banda el sonido no llega
      // al analizador (ni graves por debajo de 500 ni agudos por encima de 7000).
      const highpass = state.audioCtx.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = FREQ_MIN_HZ;
      highpass.Q.value = Math.SQRT1_2;
      const lowpass = state.audioCtx.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = FREQ_MAX_HZ;
      lowpass.Q.value = Math.SQRT1_2;
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = 8192; // ~5,4 Hz por bin a 44,1 kHz
      state.analyser.smoothingTimeConstant = 0.4;
      source.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(state.analyser);
      micOk = true;
      setStatus(els.micStatus, "Micrófono: activo", "on");
    } catch (error) {
      setStatus(els.micStatus, "Micrófono: sin permiso", "error");
      setMessage(`Micrófono no disponible (${error.message}). Revisa el permiso del navegador.`, true);
    }

    state.running = true;
    els.stop.disabled = false;
    if ("wakeLock" in navigator) {
      try { state.wakeLock = await navigator.wakeLock.request("screen"); } catch { /* opcional */ }
    }
    if (micOk) {
      setMessage("En marcha: cada segundo se toma una muestra de GPS y de sonido y se muestra la media de las últimas 3. Acerca el móvil al motor para las rpm.");
    }
    takeSample();
    state.timer = setInterval(takeSample, SAMPLE_MS);
    void gpsOk;
  }

  function stop() {
    state.running = false;
    state.demo = false;
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    if (state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
    if (state.stream) state.stream.getTracks().forEach((track) => track.stop());
    state.stream = null;
    if (state.audioCtx) state.audioCtx.close();
    state.audioCtx = null;
    state.analyser = null;
    if (state.wakeLock) state.wakeLock.release().catch(() => {});
    state.wakeLock = null;
    els.start.disabled = false;
    els.stop.disabled = true;
    setStatus(els.gpsStatus, "GPS: parado", "off");
    setStatus(els.micStatus, "Micrófono: parado", "off");
    setMessage("Detenido. Pulsa «Iniciar» para volver a pedir GPS y micrófono, o prueba el modo demo.");
  }

  function startDemo() {
    stop();
    state.demo = true;
    state.running = true;
    state.demoTick = 0;
    state.speedSamples = [];
    state.freqSamples = [];
    els.start.disabled = true;
    els.stop.disabled = false;
    setStatus(els.gpsStatus, "GPS: demo", "on");
    setStatus(els.micStatus, "Micrófono: demo", "on");
    setMessage("Modo demo: velocidad y frecuencia simuladas, con la misma media de 3 muestras cada segundo.");
    takeSample();
    state.timer = setInterval(takeSample, SAMPLE_MS);
  }

  /* ---------- Nivel todoterreno ---------- */
  function renderTilt(tilt) {
    const offset = bubbleOffset(tilt);
    // La burbuja se mueve sobre el radio útil del dial (con su propio
    // tamaño descontado para que no se salga del círculo).
    const travel = 42.5;
    els.levelBubble.style.transform =
      `translate(calc(-50% + ${offset.x * travel}cqw), calc(-50% + ${offset.y * travel}cqw))`;
    els.rollValue.textContent = `${Math.round(tilt.roll)}°`;
    els.pitchValue.textContent = `${Math.round(tilt.pitch)}°`;
  }

  function onOrientation(event) {
    if (event.beta === null || event.gamma === null) return;
    const angle = (window.screen.orientation && window.screen.orientation.angle) || 0;
    state.tiltRaw = tiltFromOrientation(event.beta, event.gamma, angle);
    if (state.levelOn) renderTilt(applyTiltZero(state.tiltRaw, state.tiltZero));
  }

  /* Doble toque o doble clic sobre el nivel: la posición actual pasa a
     ser el cero, monte el móvil como se monte. */
  function zeroLevel() {
    if (!state.tiltRaw) return;
    state.tiltZero = { ...state.tiltRaw };
    try { localStorage.setItem("nivel-cero", JSON.stringify(state.tiltZero)); } catch { /* opcional */ }
    renderTilt({ roll: 0, pitch: 0 });
  }

  let lastTapAt = 0;
  els.levelPanel.addEventListener("dblclick", zeroLevel);
  els.levelPanel.addEventListener("touchend", (event) => {
    const now = Date.now();
    if (now - lastTapAt < 350) {
      event.preventDefault();
      zeroLevel();
      lastTapAt = 0;
    } else {
      lastTapAt = now;
    }
  });

  els.level.addEventListener("click", async () => {
    state.levelOn = !state.levelOn;
    els.levelPanel.hidden = !state.levelOn;
    els.level.setAttribute("aria-pressed", String(state.levelOn));
    setButtonLabel(els.level, state.levelOn ? "Ocultar nivel todoterreno" : "Nivel todoterreno (inclinación)");
    if (!state.levelOn) return;
    // iOS pide permiso explícito para el sensor de orientación.
    if (typeof DeviceOrientationEvent !== "undefined" &&
        typeof DeviceOrientationEvent.requestPermission === "function") {
      try {
        const permission = await DeviceOrientationEvent.requestPermission();
        if (permission !== "granted") {
          setMessage("Sin permiso del sensor de orientación: el nivel no puede medir la inclinación.", true);
          return;
        }
      } catch {
        setMessage("No se pudo pedir permiso del sensor de orientación.", true);
        return;
      }
    }
    window.addEventListener("deviceorientation", onOrientation);
    if (state.tiltRaw) renderTilt(applyTiltZero(state.tiltRaw, state.tiltZero));
    els.levelPanel.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  const ICON_DIGITAL = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><text x="12" y="16.5" text-anchor="middle" font-size="10.5" font-weight="700" font-family="ui-monospace, monospace">123</text></svg>';
  const ICON_ANALOG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 15a8 8 0 1 1 16 0"/><path d="M12 15 16.5 9.5"/><circle cx="12" cy="15" r="1.6" fill="currentColor" stroke="none"/></svg>';
  const ICON_EXPAND = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  const ICON_COMPRESS = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';

  function setButtonLabel(btn, label) {
    btn.setAttribute("aria-label", label);
    btn.title = label;
  }

  /* Versión digital: números grandes en vez de los relojes. */
  els.view.addEventListener("click", () => {
    const digital = els.digitalPanel.hidden;
    els.digitalPanel.hidden = !digital;
    els.gauges.style.display = digital ? "none" : "";
    els.view.innerHTML = digital ? ICON_ANALOG : ICON_DIGITAL;
    setButtonLabel(els.view, digital ? "Versión analógica" : "Versión digital");
    els.view.setAttribute("aria-pressed", String(digital));
    document.body.classList.toggle("digital-view", digital);
    if (digital) els.digitalPanel.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  /* Modo espejo HUD: pantalla invertida para el parabrisas. */
  els.hud.addEventListener("click", () => {
    const hud = document.body.classList.toggle("hud");
    if (hud) els.digitalPanel.hidden = false;
    setButtonLabel(els.hud, hud ? "Salir del modo espejo" : "Modo espejo (HUD parabrisas)");
    els.hud.setAttribute("aria-pressed", String(hud));
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  /* Pantalla completa: el mismo botón entra y sale. */
  function syncFullscreenBtn() {
    const active = Boolean(document.fullscreenElement);
    els.fullscreen.innerHTML = active ? ICON_COMPRESS : ICON_EXPAND;
    setButtonLabel(els.fullscreen, active ? "Salir de pantalla completa" : "Pantalla completa");
    els.fullscreen.setAttribute("aria-pressed", String(active));
  }
  els.fullscreen.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else {
        setMessage("Este navegador no permite pantalla completa.", true);
      }
    } catch {
      setMessage("No se pudo activar la pantalla completa.", true);
    }
    syncFullscreenBtn();
  });
  document.addEventListener("fullscreenchange", syncFullscreenBtn);

  els.start.addEventListener("click", start);
  els.stop.addEventListener("click", stop);
  els.demo.addEventListener("click", startDemo);
  els.pulses.addEventListener("change", () => {
    const avgHz = averageLast(state.freqSamples);
    render(averageLast(state.speedSamples), hzToRpm(avgHz, Number(els.pulses.value)), avgHz || null);
  });

  render(0, 0, null);
}
