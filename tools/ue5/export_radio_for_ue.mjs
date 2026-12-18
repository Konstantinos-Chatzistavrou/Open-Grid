#!/usr/bin/env node
// Apache-2.0 — Offline CC0 Radio Stem & DataTable Exporter for Unreal Engine 5.8.
// Reads data/radio.json (single source of truth shared with web/src/musicRadio.ts),
// writes data/ue5/radio_catalog_dt.csv (for DT_RadioCatalog / FOpenGridRadioTrackRow),
// and optionally synthesizes seamless 16-bit 44.1 kHz stereo WAV loops into
// ue5/Import/Audio/Radio/<station>/<slug>.wav for UE 5.8 SoundWave / MetaSound import.
//
// Usage:
//   node tools/ue5/export_radio_for_ue.mjs --csv-only   # writes DT CSV only (fast, CI-safe)
//   node tools/ue5/export_radio_for_ue.mjs              # writes DT CSV + all 15 CC0 WAV loops
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const radioJsonPath = path.join(root, 'data', 'radio.json');
const csvOutPath = path.join(root, 'data', 'ue5', 'radio_catalog_dt.csv');
const wavRoot = path.join(root, 'ue5', 'Import', 'Audio', 'Radio');

const CSV_ONLY = process.argv.includes('--csv-only');
const SAMPLE_RATE = 44100;
const BARS = 8; // 8-bar seamless loop per track (2 full 4-bar chord progressions)

const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function synthesizeTrackStereo(stationId, track) {
  const stepDur = 60 / track.bpm / 4; // 16th note seconds
  const totalSteps = BARS * 16;
  const totalSamples = Math.round(totalSteps * stepDur * SAMPLE_RATE);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let step = 0; step < totalSteps; step++) {
    const bar = Math.floor(step / 16);
    const s16 = step % 16;
    const chordSemi = track.prog[bar % 4];
    const startIdx = Math.floor(step * stepDur * SAMPLE_RATE);

    // 1. Kick drum
    if (track.kickPat[s16]) {
      const dur = Math.min(0.24, stepDur * 2.2);
      const len = Math.floor(dur * SAMPLE_RATE);
      let phase = 0;
      for (let i = 0; i < len && startIdx + i < totalSamples; i++) {
        const t = i / SAMPLE_RATE;
        const f = 44 + 105 * Math.exp(-t * 32);
        phase += (2 * Math.PI * f) / SAMPLE_RATE;
        const env = Math.exp(-t * 14) * (1 - Math.exp(-t * 400));
        const sig = Math.tanh(Math.sin(phase) * 1.6) * env * 0.42;
        left[startIdx + i] += sig;
        right[startIdx + i] += sig;
      }
    }

    // 2. Snare / clap
    if (track.snarePat[s16]) {
      const len = Math.floor(0.16 * SAMPLE_RATE);
      let phase = 0;
      for (let i = 0; i < len && startIdx + i < totalSamples; i++) {
        const t = i / SAMPLE_RATE;
        phase += (2 * Math.PI * 195) / SAMPLE_RATE;
        const env = Math.exp(-t * 22);
        const body = Math.sin(phase) * Math.exp(-t * 35) * 0.14;
        const noise = rand() * env * 0.16;
        left[startIdx + i] += body + noise * 0.95;
        right[startIdx + i] += body + noise * 1.05;
      }
    }

    // 3. Hi-hat
    const hat = track.hatPat[s16];
    if (hat) {
      const len = Math.floor((hat === 2 ? 0.11 : 0.045) * SAMPLE_RATE);
      let prev = 0;
      for (let i = 0; i < len && startIdx + i < totalSamples; i++) {
        const t = i / SAMPLE_RATE;
        const n = rand();
        const hp = n - prev * 0.85;
        prev = n;
        const env = Math.exp(-t * (hat === 2 ? 24 : 58)) * (hat === 2 ? 0.10 : 0.065);
        left[startIdx + i] += hp * env * 0.9;
        right[startIdx + i] += hp * env * 1.1;
      }
    }

    // 4. Bass
    const bassCode = track.bassPat[s16];
    if (bassCode) {
      const extra = bassCode === 2 ? 12 : bassCode === 3 ? 7 : 0;
      const hz = midiToHz(track.root + chordSemi + extra);
      const len = Math.floor(stepDur * 1.8 * SAMPLE_RATE);
      let phase = 0;
      for (let i = 0; i < len && startIdx + i < totalSamples; i++) {
        const t = i / SAMPLE_RATE;
        phase += (2 * Math.PI * hz) / SAMPLE_RATE;
        const env = Math.exp(-t * 5.5) * Math.min(1, t * 220);
        const saw = (2 * ((phase / (2 * Math.PI)) % 1) - 1) * 0.45 + Math.sin(phase) * 0.75;
        const sig = Math.tanh(saw * (stationId === 'phonk' ? 1.8 : 1.1)) * env * 0.24;
        left[startIdx + i] += sig;
        right[startIdx + i] += sig;
      }
    }

    // 5. Lead / cowbell / synth motif (enters on bars 0..7)
    const noteDeg = track.motif[s16];
    if (noteDeg >= 0) {
      const deg = track.scale[noteDeg % track.scale.length] ?? 0;
      const hz = midiToHz(track.root + 24 + chordSemi + deg);
      const len = Math.floor(stepDur * 1.6 * SAMPLE_RATE);
      let phL = 0;
      let phR = 0;
      for (let i = 0; i < len && startIdx + i < totalSamples; i++) {
        const t = i / SAMPLE_RATE;
        phL += (2 * Math.PI * hz * 0.998) / SAMPLE_RATE;
        phR += (2 * Math.PI * hz * 1.002) / SAMPLE_RATE;
        const env = Math.exp(-t * (stationId === 'phonk' ? 13 : 6.5)) * Math.min(1, t * 260);
        const lSig = (stationId === 'phonk'
          ? Math.sign(Math.sin(phL)) * 0.5 + Math.sin(phL * 1.498) * 0.5
          : Math.sin(phL) * 0.65 + (2 * ((phL / (2 * Math.PI)) % 1) - 1) * 0.35) * env * 0.16;
        const rSig = (stationId === 'phonk'
          ? Math.sign(Math.sin(phR)) * 0.5 + Math.sin(phR * 1.498) * 0.5
          : Math.sin(phR) * 0.65 + (2 * ((phR / (2 * Math.PI)) % 1) - 1) * 0.35) * env * 0.16;
        left[startIdx + i] += lSig;
        right[startIdx + i] += rSig;
      }
    }
  }

  // Soft limiter + 15 ms loop edge crossfade safety
  const fadeSamples = Math.min(660, Math.floor(totalSamples / 8));
  for (let i = 0; i < totalSamples; i++) {
    let gain = 1;
    if (i < fadeSamples) gain = i / fadeSamples;
    else if (i > totalSamples - fadeSamples) gain = (totalSamples - i) / fadeSamples;
    left[i] = Math.tanh(left[i] * 1.15) * 0.88 * gain;
    right[i] = Math.tanh(right[i] * 1.15) * 0.88 * gain;
  }
  return { left, right, totalSamples };
}

function encodeWav16Stereo(left, right, sampleRate) {
  const numFrames = left.length;
  const dataBytes = numFrames * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  let off = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), off);
    buf.writeInt16LE(Math.round(r * 32767), off + 2);
    off += 4;
  }
  return buf;
}

const catalog = JSON.parse(fs.readFileSync(radioJsonPath, 'utf8'));
const rows = [
  '---,StationId,Frequency,StationName,Genre,AccentHex,TrackIndex,Title,Artist,Bpm,SoundAssetPath',
];

let wavCount = 0;
for (const st of catalog.stations) {
  for (let idx = 0; idx < st.tracks.length; idx++) {
    const tr = st.tracks[idx];
    const rowName = `${st.id}_${tr.slug}`;
    const ueAsset = `/Game/OpenGrid/Audio/Radio/${st.id}/${tr.slug}.${tr.slug}`;
    rows.push(
      [rowName, st.id, st.freq, st.name, st.genre, st.accent, idx, tr.title, tr.artist, tr.bpm, ueAsset]
        .map(csvCell)
        .join(','),
    );

    if (!CSV_ONLY) {
      const outDir = path.join(wavRoot, st.id);
      fs.mkdirSync(outDir, { recursive: true });
      const { left, right } = synthesizeTrackStereo(st.id, tr);
      const wavBuf = encodeWav16Stereo(left, right, SAMPLE_RATE);
      fs.writeFileSync(path.join(outDir, `${tr.slug}.wav`), wavBuf);
      wavCount++;
    }
  }
}

fs.mkdirSync(path.dirname(csvOutPath), { recursive: true });
fs.writeFileSync(csvOutPath, rows.join('\n') + '\n', 'utf8');
console.log(
  `Exported ${rows.length - 1} radio tracks to data/ue5/radio_catalog_dt.csv` +
    (CSV_ONLY ? ' (--csv-only)' : ` and synthesized ${wavCount} CC0 WAV loops in ue5/Import/Audio/Radio/`),
);
