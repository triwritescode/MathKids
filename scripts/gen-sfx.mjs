#!/usr/bin/env node
// Codegen: synthesize the app's sound effects → assets/sounds/*.wav.
//
// Tiny additive-synth chimes, generated here so there is no third-party audio
// (no licensing to track) and they are trivially tweakable. Run with
// `pnpm build:sfx` and commit the .wav files — they ship in the app bundle.
// Kept soft and short on purpose: kid-friendly, never a harsh buzzer (specs §14).

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'assets', 'sounds');
const RATE = 22050;

// Note frequencies (Hz).
const N = { E4: 329.63, G4: 392.0, C5: 523.25, E5: 659.25, G5: 783.99, B5: 987.77, C6: 1046.5, E6: 1318.51, A6: 1760.0 };

/**
 * One bell-like note: fundamental + soft overtones, 5 ms attack, exponential
 * decay. `at`/`length` in seconds.
 */
function note(freq, at, length, { gain = 1, decay = 6, overtones = [0.35, 0.12] } = {}) {
  return { freq, at, length, gain, decay, overtones };
}

function render(notes, volume) {
  const total = Math.max(...notes.map((n) => n.at + n.length));
  const samples = new Float32Array(Math.ceil(total * RATE));
  for (const n of notes) {
    const start = Math.floor(n.at * RATE);
    const len = Math.floor(n.length * RATE);
    for (let i = 0; i < len; i++) {
      const t = i / RATE;
      const attack = Math.min(1, t / 0.005);
      const env = attack * Math.exp(-n.decay * t);
      let v = Math.sin(2 * Math.PI * n.freq * t);
      n.overtones.forEach((g, k) => {
        v += g * Math.sin(2 * Math.PI * n.freq * (k + 2) * t);
      });
      samples[start + i] += v * env * n.gain;
    }
  }
  // Normalize the peak to `volume` and fade the tail to avoid a click.
  const peak = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
  const fade = Math.floor(0.01 * RATE);
  for (let i = 0; i < samples.length; i++) {
    const tail = Math.min(1, (samples.length - i) / fade);
    samples[i] = (samples[i] / peak) * volume * tail;
  }
  return samples;
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const SOUNDS = {
  // Bright two-note "ding-ding".
  correct: render([note(N.E6, 0, 0.25, { decay: 12 }), note(N.A6, 0.09, 0.3, { decay: 10 })], 0.7),
  // Soft, low "boop-boop" — gentle, not a buzzer.
  wrong: render(
    [
      note(N.G4, 0, 0.22, { decay: 10, overtones: [0.1] }),
      note(N.E4, 0.14, 0.3, { decay: 9, overtones: [0.1] }),
    ],
    0.4
  ),
  // Rising arpeggio for mastery / exam pass.
  levelup: render(
    [
      note(N.C5, 0, 0.3, { decay: 8 }),
      note(N.E5, 0.1, 0.3, { decay: 8 }),
      note(N.G5, 0.2, 0.3, { decay: 8 }),
      note(N.C6, 0.3, 0.7, { decay: 4 }),
    ],
    0.75
  ),
  // Coin-like blip for buying a sticker.
  buy: render([note(N.B5, 0, 0.08, { decay: 20 }), note(N.E6, 0.06, 0.4, { decay: 8 })], 0.65),
};

mkdirSync(outDir, { recursive: true });
for (const [name, samples] of Object.entries(SOUNDS)) {
  const file = join(outDir, `${name}.wav`);
  writeFileSync(file, wav(samples));
  console.log(`wrote ${file} (${(samples.length / RATE).toFixed(2)}s)`);
}
