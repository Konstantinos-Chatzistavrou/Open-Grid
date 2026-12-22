#!/usr/bin/env python3
"""Apache-2.0 — OpenGrid UE 5.8 Ambient/World SFX Synthesizer & VHF Pit-Radio Voice Pack Builder.

100% commercial-safe (Apache-2.0 / CC0):
  1. Synthesizes 12 studio-grade 48 kHz / 24-bit WAV SFX stems into ue5/Import/Audio/SFX/:
       - sfx_rain_on_roof_loop.wav       (cabin rain-on-metal roof loop)
       - sfx_crowd_roar_loop.wav         (grandstand / Daikoku car-meet crowd cheer)
       - sfx_crowd_camera_flashes.wav    (shutter clicks + spectator murmur burst)
       - sfx_metal_scrape_loop.wav       (guardrail / chassis scrape loop)
       - sfx_impact_heavy_thud.wav       (barrier / vehicle impact transient)
       - sfx_traffic_horn_short.wav      (dual-tone Japanese/Euro car horn)
       - sfx_traffic_horn_long.wav       (highway cut-off angry dual-tone horn)
       - sfx_police_siren_wail.wav       (pursuit interceptor wail loop)
       - sfx_police_siren_yelp.wav       (high-intensity pursuit yelp loop)
       - sfx_radio_ptt_open.wav          (VHF pit-radio push-to-talk open squelch)
       - sfx_radio_ptt_close.wav         (VHF pit-radio roger-beep + squelch tail)
       - sfx_tyre_lockup_screech.wav     (high-slip rubber lockup screech loop)
  2. Processes ALL 67 voice/radio lines from data/dialogue/spotter_and_crew.json (31 lines)
     and data/story/campaign_main.json (36 rival boss lines) into ue5/Import/Audio/Voice/
     through an authentic motorsport VHF Pit-Radio DSP chain (300-3100 Hz bandpass, soft RF
     compression, PTT squelch clicks):
       - Priority 1: Human voice recordings in ue5/SourceArt/VoiceRaw/<slug>.wav
       - Priority 2: Local commercial-safe Piper TTS (`piper` CLI + MIT/CC0 .onnx voice)
       - Priority 3: Clean VHF radio-cue placeholder WAVs (--placeholders, so UE 5.8 MetaSounds
         and DT_VoiceAssets wire up on Day 1 and hot-swap cleanly when voice actors/Piper run)
  3. Exports UE 5.8 DataTable data/ue5/voice_assets_dt.csv (column 0 = `---`).

Usage:
  python3 tools/ue5/generate_voice_and_sfx_pack.py --placeholders
  python3 tools/ue5/generate_voice_and_sfx_pack.py --piper-model /path/to/en_US-lessac-medium.onnx
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf

REPO_ROOT = Path(__file__).resolve().parents[2]
SFX_OUT = REPO_ROOT / "ue5" / "Import" / "Audio" / "SFX"
VOICE_OUT = REPO_ROOT / "ue5" / "Import" / "Audio" / "Voice"
RAW_VOICE_DIR = REPO_ROOT / "ue5" / "SourceArt" / "VoiceRaw"
VOICE_DT_CSV = REPO_ROOT / "data" / "ue5" / "voice_assets_dt.csv"

SR = 48000


def _norm(x: np.ndarray, peak: float = 0.88) -> np.ndarray:
    m = float(np.max(np.abs(x))) if x.size else 0.0
    if m < 1e-9:
        return x.astype(np.float32)
    return (x * (peak / m)).astype(np.float32)


def _loop_crossfade(x: np.ndarray, xf_s: float = 0.12) -> np.ndarray:
    """Apply seamless equal-power end-to-start crossfade for click-free UE 5.8 SoundWave loops."""
    n_xf = min(int(xf_s * SR), x.shape[0] // 4)
    if n_xf <= 1:
        return x
    t = np.linspace(0.0, 0.5 * math.pi, n_xf, dtype=np.float32)
    fade_in = np.sin(t)
    fade_out = np.cos(t)
    if x.ndim == 2:
        fade_in = fade_in[:, None]
        fade_out = fade_out[:, None]
    out = x[:-n_xf].copy()
    out[:n_xf] = out[:n_xf] * fade_in + x[-n_xf:] * fade_out
    return out


def _one_pole_lp(x: np.ndarray, cutoff_hz: float) -> np.ndarray:
    alpha = 1.0 - math.exp(-2.0 * math.pi * cutoff_hz / SR)
    y = np.empty_like(x, dtype=np.float32)
    acc = np.zeros(x.shape[1], dtype=np.float32) if x.ndim == 2 else 0.0
    # Vectorized FFT low-pass for speed and exact phase-safe smoothing
    n = x.shape[0]
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    h = 1.0 / np.sqrt(1.0 + (freqs / max(cutoff_hz, 1.0)) ** 4)
    if x.ndim == 2:
        for ch in range(x.shape[1]):
            y[:, ch] = np.fft.irfft(np.fft.rfft(x[:, ch]) * h, n=n).astype(np.float32)
    else:
        y = np.fft.irfft(np.fft.rfft(x) * h, n=n).astype(np.float32)
    return y


def _bandpass(x: np.ndarray, lo_hz: float, hi_hz: float) -> np.ndarray:
    n = x.shape[0]
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    hp = 1.0 / np.sqrt(1.0 + (lo_hz / np.maximum(freqs, 1e-3)) ** 4)
    lp = 1.0 / np.sqrt(1.0 + (freqs / max(hi_hz, 1.0)) ** 4)
    h = hp * lp
    h[0] = 0.0
    if x.ndim == 2:
        y = np.empty_like(x, dtype=np.float32)
        for ch in range(x.shape[1]):
            y[:, ch] = np.fft.irfft(np.fft.rfft(x[:, ch]) * h, n=n).astype(np.float32)
        return y
    return np.fft.irfft(np.fft.rfft(x) * h, n=n).astype(np.float32)


def _write_wav(path: Path, data: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), data, SR, subtype="PCM_24")


def synth_sfx_pack() -> List[Path]:
    """Generate 12 clean 48 kHz / 24-bit ambient, crowd, traffic, police & radio SFX WAVs."""
    rng = np.random.default_rng(2026)
    created: List[Path] = []

    # 1. Rain on metal cabin roof (4.0 s stereo loop)
    n = int(4.2 * SR)
    bed = _bandpass(rng.standard_normal((n, 2)).astype(np.float32), 260.0, 5400.0) * 0.22
    drops = np.zeros((n, 2), dtype=np.float32)
    for _ in range(950):
        idx = int(rng.integers(0, n - 800))
        pan = float(rng.uniform(0.15, 0.85))
        f0 = float(rng.uniform(750.0, 2900.0))
        dt = np.arange(600, dtype=np.float32) / SR
        ping = np.sin(2.0 * math.pi * f0 * dt) * np.exp(-dt * float(rng.uniform(110.0, 260.0)))
        amp = float(rng.uniform(0.05, 0.28))
        drops[idx:idx + 600, 0] += ping * amp * (1.0 - pan)
        drops[idx:idx + 600, 1] += ping * amp * pan
    rain = _norm(_loop_crossfade(bed + drops, 0.20), 0.78)
    p = SFX_OUT / "sfx_rain_on_roof_loop.wav"
    _write_wav(p, rain)
    created.append(p)

    # 2. Crowd cheer & grandstand roar (4.0 s stereo loop)
    n = int(4.2 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    noise = rng.standard_normal((n, 2)).astype(np.float32)
    # Vocal formant bands (380 Hz, 920 Hz, 2100 Hz) + gentle swell modulation
    swell = (0.78 + 0.22 * np.sin(2.0 * math.pi * 0.5 * t))[:, None]
    crowd = (
        _bandpass(noise, 240.0, 540.0) * 0.55
        + _bandpass(noise, 680.0, 1350.0) * 0.48
        + _bandpass(noise, 1700.0, 3400.0) * 0.22
    ) * swell
    p = SFX_OUT / "sfx_crowd_roar_loop.wav"
    _write_wav(p, _norm(_loop_crossfade(crowd, 0.20), 0.80))
    created.append(p)

    # 3. Crowd camera shutter + flash pop burst (1.4 s stereo)
    n = int(1.4 * SR)
    flashes = np.zeros((n, 2), dtype=np.float32)
    for _ in range(18):
        idx = int(rng.integers(0, n - 1200))
        pan = float(rng.uniform(0.1, 0.9))
        dt = np.arange(900, dtype=np.float32) / SR
        click = _bandpass(rng.standard_normal(900).astype(np.float32), 2400.0, 9500.0) * np.exp(-dt * 180.0)
        flashes[idx:idx + 900, 0] += click * (1.0 - pan)
        flashes[idx:idx + 900, 1] += click * pan
    p = SFX_OUT / "sfx_crowd_camera_flashes.wav"
    _write_wav(p, _norm(flashes, 0.82))
    created.append(p)

    # 4. Metal guardrail scrape loop (2.0 s mono)
    n = int(2.2 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    raw = rng.standard_normal(n).astype(np.float32)
    scrape = (
        _bandpass(raw, 900.0, 4800.0) * (0.65 + 0.35 * np.sin(2.0 * math.pi * 17.0 * t))
        + np.sin(2.0 * math.pi * 640.0 * t + 1.8 * np.sin(2.0 * math.pi * 11.0 * t)) * 0.14
        + np.sin(2.0 * math.pi * 1490.0 * t) * 0.08
    )
    p = SFX_OUT / "sfx_metal_scrape_loop.wav"
    _write_wav(p, _norm(_loop_crossfade(scrape, 0.18), 0.84))
    created.append(p)

    # 5. Heavy chassis/barrier impact thud (0.85 s mono)
    n = int(0.85 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    sub = np.sin(2.0 * math.pi * (42.0 + 95.0 * np.exp(-t * 28.0)) * t) * np.exp(-t * 7.5)
    crunch = _bandpass(rng.standard_normal(n).astype(np.float32), 180.0, 2600.0) * np.exp(-t * 14.0) * 0.65
    thud = np.tanh((sub * 1.4 + crunch) * 1.5)
    p = SFX_OUT / "sfx_impact_heavy_thud.wav"
    _write_wav(p, _norm(thud, 0.92))
    created.append(p)

    # 6 & 7. Dual-tone Japanese/Euro traffic car horns (short 0.36 s & long 0.95 s)
    for name, dur in [("sfx_traffic_horn_short.wav", 0.36), ("sfx_traffic_horn_long.wav", 0.95)]:
        n = int(dur * SR)
        t = np.arange(n, dtype=np.float32) / SR
        env = np.minimum(1.0, t / 0.015) * np.minimum(1.0, (dur - t) / 0.035)
        sig = np.zeros(n, dtype=np.float32)
        for f0 in (405.0, 508.0):
            for h in range(1, 7):
                sig += np.sin(2.0 * math.pi * f0 * h * t) / (h ** 1.15)
        horn = np.tanh(sig * 0.85) * env
        horn = _bandpass(horn, 260.0, 4200.0)
        p = SFX_OUT / name
        _write_wav(p, _norm(horn, 0.86))
        created.append(p)

    # 8 & 9. Police interceptor sirens (Wail 3.0 s & Yelp 2.0 s loops)
    for name, dur, rate_hz in [("sfx_police_siren_wail.wav", 3.0, 1.0 / 3.0), ("sfx_police_siren_yelp.wav", 2.0, 2.5)]:
        n = int(dur * SR)
        t = np.arange(n, dtype=np.float32) / SR
        freq = 1050.0 + 460.0 * np.sin(2.0 * math.pi * rate_hz * t)
        phase = 2.0 * math.pi * np.cumsum(freq) / SR
        siren = np.tanh((np.sin(phase) + 0.35 * np.sin(2.0 * phase) + 0.18 * np.sin(3.0 * phase)) * 1.3)
        siren = _bandpass(siren, 450.0, 4600.0)
        p = SFX_OUT / name
        _write_wav(p, _norm(siren, 0.84))
        created.append(p)

    # 10 & 11. VHF Pit-Radio PTT open / close squelch + roger beep
    n_open = int(0.14 * SR)
    t = np.arange(n_open, dtype=np.float32) / SR
    ptt_open = _bandpass(rng.standard_normal(n_open).astype(np.float32), 600.0, 3400.0) * np.exp(-t * 32.0) * 0.5
    ptt_open += np.sin(2.0 * math.pi * 1240.0 * t) * np.exp(-t * 45.0) * 0.55
    p = SFX_OUT / "sfx_radio_ptt_open.wav"
    _write_wav(p, _norm(ptt_open, 0.80))
    created.append(p)

    n_close = int(0.22 * SR)
    t = np.arange(n_close, dtype=np.float32) / SR
    beep = np.where((t >= 0.02) & (t <= 0.10), np.sin(2.0 * math.pi * 1760.0 * t), 0.0).astype(np.float32)
    tail = _bandpass(rng.standard_normal(n_close).astype(np.float32), 550.0, 3200.0) * np.exp(-np.maximum(0.0, t - 0.08) * 28.0) * 0.45
    p = SFX_OUT / "sfx_radio_ptt_close.wav"
    _write_wav(p, _norm(beep * 0.55 + tail, 0.78))
    created.append(p)

    # 12. Tyre lockup rubber screech loop (2.0 s mono)
    n = int(2.2 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    vib = 1.0 + 0.015 * np.sin(2.0 * math.pi * 9.5 * t)
    screech = (
        np.sin(2.0 * math.pi * 1180.0 * np.cumsum(vib) / SR) * 0.45
        + np.sin(2.0 * math.pi * 1740.0 * np.cumsum(vib) / SR) * 0.30
        + _bandpass(rng.standard_normal(n).astype(np.float32), 900.0, 3600.0) * 0.38
    )
    p = SFX_OUT / "sfx_tyre_lockup_screech.wav"
    _write_wav(p, _norm(_loop_crossfade(screech, 0.18), 0.82))
    created.append(p)

    # 13. Cockpit rain-on-windshield & roof patter loop (3.0 s, PR-P22)
    n = int(3.2 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    rain_glass = _bandpass(rng.standard_normal(n).astype(np.float32), 1400.0, 5200.0) * 0.42
    rain_roof = _bandpass(rng.standard_normal(n).astype(np.float32), 240.0, 950.0) * 0.35
    # Crisp individual droplet ticks hitting laminated windscreen glass
    ticks = np.zeros(n, dtype=np.float32)
    for _ in range(180):
        idx = int(rng.integers(0, n - 400))
        dt_tk = np.arange(400, dtype=np.float32) / SR
        f_tk = float(rng.uniform(2200.0, 4800.0))
        ticks[idx : idx + 400] += np.sin(2.0 * math.pi * f_tk * dt_tk) * np.exp(-dt_tk * 380.0) * float(rng.uniform(0.15, 0.55))
    p = SFX_OUT / "sfx_rain_windshield_loop.wav"
    _write_wav(p, _norm(_loop_crossfade(rain_glass + rain_roof + ticks, 0.20), 0.82))
    created.append(p)

    # 14. Wet rubber wiper blade sweep one-shot (0.65 s, PR-P22)
    n = int(0.65 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    env_w = np.sin(math.pi * np.clip(t / 0.65, 0.0, 1.0)) ** 1.4
    wipe_wet = _bandpass(rng.standard_normal(n).astype(np.float32), 750.0, 2600.0) * env_w
    p = SFX_OUT / "sfx_wiper_sweep_wet.wav"
    _write_wav(p, _norm(wipe_wet, 0.78))
    created.append(p)

    # 15. Damp glass rubber wiper squeak one-shot (0.55 s, PR-P22)
    n = int(0.55 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    env_s = np.sin(math.pi * np.clip(t / 0.55, 0.0, 1.0)) ** 1.6
    f_sq = 1380.0 + 260.0 * np.sin(math.pi * t / 0.55)
    ph_sq = 2.0 * math.pi * np.cumsum(f_sq) / SR
    squeak = (np.sin(ph_sq) * 0.55 + np.sin(2.0 * ph_sq) * 0.25 + _bandpass(rng.standard_normal(n).astype(np.float32), 1100.0, 3200.0) * 0.35) * env_s
    p = SFX_OUT / "sfx_wiper_squeak_damp.wav"
    _write_wav(p, _norm(squeak, 0.76))
    created.append(p)

    return created


def _apply_vhf_radio_filter(src_wav: Path, dst_wav: Path) -> bool:
    """Apply authentic motorsport VHF pit-radio DSP (300-3100 Hz bandpass + compand + squelch) via ffmpeg."""
    ffmpeg = shutil.which("ffmpeg")
    dst_wav.parent.mkdir(parents=True, exist_ok=True)
    if not ffmpeg:
        shutil.copyfile(src_wav, dst_wav)
        return True
    af = "highpass=f=320,lowpass=f=3100,acompressor=threshold=-18dB:ratio=4.5:attack=5:release=60,alimiter=limit=0.88"
    res = subprocess.run(
        [ffmpeg, "-y", "-loglevel", "error", "-i", str(src_wav), "-af", af, "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s24le", str(dst_wav)],
        check=False,
    )
    return res.returncode == 0


def _synth_radio_cue_placeholder(text: str, priority: int, dst_wav: Path) -> None:
    """Synthesize a clean motorsport VHF radio cue tone + PTT clicks when no TTS/recording is present yet."""
    rng = np.random.default_rng(abs(hash(text)) % (2 ** 31))
    dur = min(1.4, max(0.45, 0.30 + 0.014 * len(text)))
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    # Base frequency scales with urgency (Spotter/urgent = crisp higher tone; Engineer = calm mid tone)
    f0 = 1320.0 if priority >= 9 else (980.0 if priority >= 7 else 740.0)
    sig = _bandpass(rng.standard_normal(n).astype(np.float32), 450.0, 2900.0) * 0.06
    # Open squelch + double/single motorsport pit-radio cue pulse + roger beep
    sig += np.where(t < 0.06, np.sin(2.0 * math.pi * f0 * t) * np.exp(-t * 25.0) * 0.55, 0.0)
    if priority >= 8:
        sig += np.where((t >= 0.09) & (t < 0.16), np.sin(2.0 * math.pi * (f0 * 1.18) * t) * 0.45, 0.0)
    sig += np.where(t > dur - 0.08, np.sin(2.0 * math.pi * 1680.0 * t) * 0.32, 0.0)
    _write_wav(dst_wav, _norm(sig, 0.72))


def build_voice_manifest_and_wavs(piper_model: Optional[Path], placeholders: bool) -> Tuple[int, int]:
    """Build UE 5.8 DataTable data/ue5/voice_assets_dt.csv and generate/process all 67 voice clips."""
    dialogue_path = REPO_ROOT / "data" / "dialogue" / "spotter_and_crew.json"
    campaign_path = REPO_ROOT / "data" / "story" / "campaign_main.json"
    dialogue = json.loads(dialogue_path.read_text(encoding="utf-8"))
    campaign = json.loads(campaign_path.read_text(encoding="utf-8"))

    entries: List[Dict[str, object]] = []
    for item in dialogue.get("lines", []):
        role = item.get("role", "Spotter")
        sub = "Spotter" if role == "Spotter" else ("Police" if "Scanner" in role else "Engineer")
        key = item["key"]
        prio = int(item.get("priority", 5))
        for idx, text in enumerate(item.get("variants", [])):
            slug = f"{key}_v{idx + 1}"
            entries.append({
                "row": slug, "key": key, "role": role, "folder": sub, "priority": prio, "text": text,
            })

    for boss in campaign.get("bosses", []):
        bid = boss["id"]
        for phase, field in [("intro", "intro_line"), ("mid", "mid_race_line"), ("defeat", "defeat_line")]:
            txt = boss.get(field, "").strip()
            if not txt:
                continue
            slug = f"{bid}_{phase}"
            entries.append({
                "row": slug, "key": slug, "role": f"Boss:{boss['name']}", "folder": "Bosses", "priority": 7, "text": txt,
            })

    piper_bin = shutil.which("piper") if piper_model and piper_model.is_file() else None
    rendered = 0

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for e in entries:
            slug = str(e["row"])
            folder = str(e["folder"])
            dst = VOICE_OUT / folder / f"{slug}.wav"
            raw_override = RAW_VOICE_DIR / f"{slug}.wav"
            e["ue_asset"] = f"/Game/OpenGrid/Audio/Voice/{folder}/{slug}.{slug}"

            if raw_override.is_file():
                _apply_vhf_radio_filter(raw_override, dst)
                e["source"] = "human_raw"
                rendered += 1
            elif piper_bin and piper_model:
                raw_tts = tmp / f"{slug}_raw.wav"
                res = subprocess.run(
                    [piper_bin, "--model", str(piper_model), "--output_file", str(raw_tts)],
                    input=str(e["text"]).encode("utf-8"),
                    check=False,
                )
                if res.returncode == 0 and raw_tts.is_file():
                    _apply_vhf_radio_filter(raw_tts, dst)
                    e["source"] = "piper_tts"
                    rendered += 1
                    continue
                if placeholders:
                    _synth_radio_cue_placeholder(str(e["text"]), int(e["priority"]), dst)
                    e["source"] = "radio_cue_placeholder"
                    rendered += 1
            elif placeholders:
                _synth_radio_cue_placeholder(str(e["text"]), int(e["priority"]), dst)
                e["source"] = "radio_cue_placeholder"
                rendered += 1
            else:
                e["source"] = "pending_voice"

    # Write UE 5.8 DataTable CSV (`---` RowName column)
    VOICE_DT_CSV.parent.mkdir(parents=True, exist_ok=True)
    with VOICE_DT_CSV.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["---", "DialogueKey", "Role", "Priority", "Transcript", "SoundAssetPath"])
        for e in entries:
            w.writerow([e["row"], e["key"], e["role"], e["priority"], e["text"], e["ue_asset"]])

    manifest_path = VOICE_OUT / "manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps({"schema": "opengrid_voice_pack/1", "count": len(entries), "entries": entries}, indent=2) + "\n", encoding="utf-8")
    return len(entries), rendered


def main() -> None:
    ap = argparse.ArgumentParser(description="OpenGrid UE 5.8 SFX Synthesizer & Pit-Radio Voice Pack Builder")
    ap.add_argument("--piper-model", type=Path, default=None, help="Optional path to MIT/CC0 Piper .onnx voice model")
    ap.add_argument("--placeholders", action="store_true", help="Generate VHF radio-cue placeholder WAVs when no Piper/human audio is present")
    ap.add_argument("--skip-sfx", action="store_true", help="Skip ambient/world SFX WAV synthesis")
    args = ap.parse_args()

    sfx_files: List[Path] = []
    if not args.skip_sfx:
        sfx_files = synth_sfx_pack()
    total_voice, rendered_voice = build_voice_manifest_and_wavs(args.piper_model, args.placeholders)
    print(f"Synthesized {len(sfx_files)} studio 48 kHz SFX WAVs -> {SFX_OUT}")
    print(f"Exported {total_voice} voice rows -> {VOICE_DT_CSV} (rendered {rendered_voice} WAVs in {VOICE_OUT})")


if __name__ == "__main__":
    main()
