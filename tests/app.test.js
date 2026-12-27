"use strict";
/* Pruebas de la lógica sin sensores: node tests/app.test.js */
const assert = require("node:assert");
const {
  averageLast, pushSample, haversineMeters, speedKmhFromPositions,
  findPeakFrequency, hzToRpm, needleAngle,
} = require("../app.js");

// Media de las últimas 3 muestras
assert.strictEqual(averageLast([10, 20, 30, 40]), 30);
assert.strictEqual(averageLast([]), 0);
const samples = [];
assert.strictEqual(pushSample(samples, 30), 30);
assert.strictEqual(pushSample(samples, 60), 45);
assert.strictEqual(pushSample(samples, 90), 60);
assert.strictEqual(pushSample(samples, 120), 90); // 30 sale de la ventana
assert.deepStrictEqual(samples, [60, 90, 120]);

// Distancia y velocidad GPS: 0,001° de latitud ≈ 111,2 m en 10 s ≈ 40 km/h
const d = haversineMeters(42.18, 2.49, 42.181, 2.49);
assert.ok(Math.abs(d - 111.2) < 1, `distancia ${d}`);
const kmh = speedKmhFromPositions(
  { latitude: 42.18, longitude: 2.49, timestamp: 0 },
  { latitude: 42.181, longitude: 2.49, timestamp: 10000 }
);
assert.ok(Math.abs(kmh - 40) < 1, `velocidad ${kmh}`);
assert.strictEqual(speedKmhFromPositions(
  { latitude: 0, longitude: 0, timestamp: 5 },
  { latitude: 0, longitude: 0, timestamp: 5 }
), 0);

// Frecuencia dominante: pico sintético a 50 Hz (muestreo 44100, FFT 8192)
const sampleRate = 44100;
const fftSize = 8192;
const binHz = sampleRate / fftSize;
const spectrum = new Float32Array(fftSize / 2).fill(-100);
const peakBin = Math.round(50 / binHz);
spectrum[peakBin - 1] = -40;
spectrum[peakBin] = -20;
spectrum[peakBin + 1] = -40;
spectrum[Math.round(2000 / binHz)] = -5; // fuera de banda: debe ignorarse
const peak = findPeakFrequency(spectrum, sampleRate, fftSize);
assert.ok(Math.abs(peak.frequencyHz - 50) < binHz, `pico ${peak.frequencyHz} Hz`);
assert.strictEqual(peak.levelDb, -20);

// Conversión a rpm y ángulo de aguja
assert.strictEqual(hzToRpm(50, 1), 3000);
assert.strictEqual(hzToRpm(100, 2), 3000);
assert.strictEqual(needleAngle(0, 200), -120);
assert.strictEqual(needleAngle(100, 200), 0);
assert.strictEqual(needleAngle(999, 200), 120);

console.log("OK: todas las pruebas pasan");
