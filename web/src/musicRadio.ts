// 100% Original & Copyright-Free Multi-Station Car Radio for Open Grid.
// Sample-accurate Web Audio lookahead synthesizer with 5 distinct motorsport stations
// and 15 multi-section original tracks (zero copyrighted samples, works offline & on itch.io).

export type RadioStationId = 'off' | 'phonk' | 'outrun' | 'dnb' | 'techno' | 'lofi';

export interface RadioTrack {
  title: string;
  artist: string;
  bpm: number;
  /** Root MIDI note */
  root: number;
  /** 4-bar chord root offsets in semitones */
  prog: [number, number, number, number];
  /** Scale intervals in semitones */
  scale: number[];
  /** 16-step lead motif (index into scale, or -1 for rest) */
  motif: number[];
  /** 16-step bass pattern (0 = rest, 1 = root, 2 = octave/fifth, 3 = accent slide) */
  bassPat: number[];
  /** 16-step kick pattern */
  kickPat: number[];
  /** 16-step snare/clap pattern */
  snarePat: number[];
  /** 16-step hi-hat pattern (0 = off, 1 = closed, 2 = open/accent) */
  hatPat: number[];
}

export interface RadioStation {
  id: RadioStationId;
  freq: string;
  name: string;
  genre: string;
  accent: string;
  tracks: RadioTrack[];
}

export const RADIO_STATIONS: RadioStation[] = [
  {
    id: 'phonk',
    freq: '98.4',
    name: 'PHONK FM',
    genre: 'Drift Phonk · 808',
    accent: '#ff1111',
    tracks: [
      {
        title: 'Midnight Cowbell',
        artist: 'Open Grid Originals (CC0)',
        bpm: 132,
        root: 42, // F#2
        prog: [0, 0, -2, -4],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [0, -1, 3, 2, 0, -1, 4, 3, 5, -1, 4, 3, 2, 0, -1, 2],
        bassPat: [1, 0, 0, 1, 0, 0, 2, 0, 1, 0, 1, 0, 0, 3, 0, 2],
        kickPat: [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1],
        hatPat: [1, 1, 2, 1, 1, 1, 1, 2, 1, 1, 2, 1, 1, 1, 2, 1],
      },
      {
        title: 'Touge Ghost',
        artist: 'Open Grid Originals (CC0)',
        bpm: 136,
        root: 38, // D2
        prog: [0, 3, -2, -4],
        scale: [0, 1, 3, 5, 7, 8, 10, 12],
        motif: [4, -1, 3, -1, 2, 1, 0, -1, 5, 4, 3, -1, 2, -1, 1, 0],
        bassPat: [1, 0, 1, 0, 0, 2, 0, 1, 1, 0, 0, 3, 0, 1, 2, 0],
        kickPat: [1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 2, 2],
      },
      {
        title: 'Asphalt Drift',
        artist: 'Open Grid Originals (CC0)',
        bpm: 128,
        root: 43, // G2
        prog: [0, -2, -4, -5],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [0, 2, 3, -1, 4, 3, 2, -1, 7, -1, 5, 4, 3, 2, 0, -1],
        bassPat: [1, 0, 0, 0, 2, 0, 1, 0, 1, 0, 0, 2, 0, 0, 3, 0],
        kickPat: [1, 0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0],
        hatPat: [2, 1, 1, 1, 2, 1, 1, 2, 1, 1, 2, 1, 1, 1, 2, 1],
      },
    ],
  },
  {
    id: 'outrun',
    freq: '104.7',
    name: 'OUTRUN SYNTH',
    genre: 'Tokyo Night Synthwave',
    accent: '#e879f9',
    tracks: [
      {
        title: 'Neon Expressway',
        artist: 'Open Grid Originals (CC0)',
        bpm: 118,
        root: 45, // A2
        prog: [0, -4, -2, -5],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [0, -1, 4, 3, 2, -1, 0, 2, 4, -1, 5, 4, 3, -1, 2, -1],
        bassPat: [1, 1, 2, 1, 1, 1, 2, 1, 1, 1, 2, 1, 1, 1, 2, 1],
        kickPat: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0],
      },
      {
        title: 'Wangan Horizon',
        artist: 'Open Grid Originals (CC0)',
        bpm: 122,
        root: 40, // E2
        prog: [0, -5, -2, -4],
        scale: [0, 2, 3, 5, 7, 9, 10, 12],
        motif: [7, -1, 5, 4, 2, -1, 4, -1, 5, 4, 2, 0, 2, -1, 4, -1],
        bassPat: [1, 1, 1, 2, 1, 1, 1, 2, 1, 1, 1, 2, 1, 2, 1, 2],
        kickPat: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [1, 0, 1, 0, 1, 0, 2, 0, 1, 0, 1, 0, 1, 0, 2, 1],
      },
      {
        title: 'Rain on Shinjuku',
        artist: 'Open Grid Originals (CC0)',
        bpm: 114,
        root: 48, // C3
        prog: [0, -2, -4, -7],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [4, -1, -1, 3, 2, -1, 0, -1, 5, -1, 4, 3, 2, -1, 0, -1],
        bassPat: [1, 0, 1, 1, 2, 0, 1, 1, 1, 0, 1, 1, 2, 0, 1, 2],
        kickPat: [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 2, 0],
      },
    ],
  },
  {
    id: 'dnb',
    freq: '101.9',
    name: 'PURSUIT DNB',
    genre: 'High-Speed Drum & Bass',
    accent: '#22d3ee',
    tracks: [
      {
        title: 'Redline Interceptor',
        artist: 'Open Grid Originals (CC0)',
        bpm: 170,
        root: 41, // F2
        prog: [0, 0, 3, -2],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [0, -1, 2, 3, -1, 5, 4, -1, 3, -1, 2, 0, 4, -1, 3, 2],
        bassPat: [1, 0, 0, 0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 1, 0, 0],
        kickPat: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0],
        hatPat: [1, 0, 1, 1, 2, 0, 1, 0, 1, 0, 1, 1, 2, 0, 1, 1],
      },
      {
        title: 'Code Three',
        artist: 'Open Grid Originals (CC0)',
        bpm: 174,
        root: 43, // G2
        prog: [0, -2, 3, -4],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [7, -1, 4, -1, 5, 3, 2, -1, 4, -1, 3, 2, 0, -1, 2, 3],
        bassPat: [1, 0, 0, 2, 0, 0, 1, 0, 0, 0, 3, 0, 0, 0, 2, 0],
        kickPat: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        hatPat: [1, 1, 1, 0, 2, 1, 1, 0, 1, 1, 1, 0, 2, 1, 1, 1],
      },
      {
        title: 'No Roadblock Holds',
        artist: 'Open Grid Originals (CC0)',
        bpm: 168,
        root: 38, // D2
        prog: [0, 5, 3, -2],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [0, 3, 4, -1, 7, -1, 5, 4, 3, -1, 4, 5, 7, -1, 4, -1],
        bassPat: [1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 3, 0, 0, 0, 2, 0],
        kickPat: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1],
        hatPat: [1, 0, 2, 1, 1, 0, 1, 1, 1, 0, 2, 1, 1, 0, 1, 1],
      },
    ],
  },
  {
    id: 'techno',
    freq: '94.2',
    name: 'EURO TECHNO',
    genre: 'Autobahn Warehouse Techno',
    accent: '#f59e0b',
    tracks: [
      {
        title: 'Autobahn Pulse',
        artist: 'Open Grid Originals (CC0)',
        bpm: 135,
        root: 45, // A2
        prog: [0, 0, -2, 0],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [0, 0, 3, 0, 4, 0, 2, 0, 0, 0, 5, 0, 4, 3, 2, 0],
        bassPat: [0, 1, 2, 1, 0, 1, 2, 1, 0, 1, 3, 1, 0, 1, 2, 1],
        kickPat: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 1],
      },
      {
        title: 'Black Tarmac',
        artist: 'Open Grid Originals (CC0)',
        bpm: 138,
        root: 36, // C2
        prog: [0, 0, 1, -2],
        scale: [0, 1, 3, 5, 7, 8, 10, 12],
        motif: [0, -1, 1, -1, 3, -1, 1, 0, 4, -1, 3, -1, 1, 0, -1, 0],
        bassPat: [1, 0, 1, 2, 1, 0, 1, 2, 1, 0, 3, 2, 1, 0, 1, 2],
        kickPat: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1],
        snarePat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 1, 1, 0, 2, 0],
      },
      {
        title: 'Apex Velocity',
        artist: 'Open Grid Originals (CC0)',
        bpm: 133,
        root: 40, // E2
        prog: [0, -4, -2, -5],
        scale: [0, 2, 3, 5, 7, 8, 10, 12],
        motif: [0, 2, 4, 7, 4, 2, 0, 2, 5, 4, 2, 4, 7, 5, 4, 2],
        bassPat: [0, 1, 1, 2, 0, 1, 1, 2, 0, 1, 1, 3, 0, 1, 2, 1],
        kickPat: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [0, 1, 2, 1, 0, 1, 2, 1, 0, 1, 2, 1, 0, 1, 2, 1],
      },
    ],
  },
  {
    id: 'lofi',
    freq: '88.9',
    name: 'GARAGE LO-FI',
    genre: '3AM Wrenching & Cruise',
    accent: '#4ade80',
    tracks: [
      {
        title: '3AM Turntable',
        artist: 'Open Grid Originals (CC0)',
        bpm: 86,
        root: 41, // F2
        prog: [0, -3, -5, -7],
        scale: [0, 2, 4, 5, 7, 9, 11, 12],
        motif: [4, -1, -1, 2, 0, -1, 4, -1, 6, -1, 4, -1, 2, -1, 0, -1],
        bassPat: [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0],
        kickPat: [1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 2, 0],
      },
      {
        title: 'Rainy Pit Lane',
        artist: 'Open Grid Originals (CC0)',
        bpm: 88,
        root: 48, // C3
        prog: [0, -3, -7, -5],
        scale: [0, 2, 4, 5, 7, 9, 11, 12],
        motif: [2, -1, 4, -1, 6, -1, 4, 2, 0, -1, -1, 2, 4, -1, 2, -1],
        bassPat: [1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0],
        kickPat: [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 0],
      },
      {
        title: 'After Hours Build',
        artist: 'Open Grid Originals (CC0)',
        bpm: 92,
        root: 43, // G2
        prog: [0, -2, -4, -5],
        scale: [0, 2, 3, 5, 7, 9, 10, 12],
        motif: [0, -1, 3, -1, 4, -1, 2, -1, 5, -1, 4, 3, 2, -1, 0, -1],
        bassPat: [1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0],
        kickPat: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0],
        snarePat: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hatPat: [1, 0, 1, 0, 2, 0, 1, 0, 1, 0, 1, 0, 2, 0, 1, 0],
      },
    ],
  },
];

const STORAGE_KEY = 'og.radio.v1';

interface SavedRadio {
  stationId: RadioStationId;
  trackIdx: number;
  volume: number;
  muted: boolean;
}

export interface RadioStateSnapshot {
  stationId: RadioStationId;
  station: RadioStation | null;
  track: RadioTrack | null;
  trackIdx: number;
  volume: number;
  muted: boolean;
  playing: boolean;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export class MusicRadio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private toneFilter: BiquadFilterNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private delayWet: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;

  private stationId: RadioStationId = 'phonk';
  private trackIdx = 0;
  private volume = 0.52;
  private muted = false;
  private enabled = true;

  private timer: number | null = null;
  private nextNoteTime = 0;
  private step = 0;
  private bar = 0;
  private chaseIntensity = 0;
  private duckAmount = 0;
  private listeners: Array<(s: RadioStateSnapshot) => void> = [];

  constructor() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SavedRadio>;
        if (parsed.stationId && (parsed.stationId === 'off' || RADIO_STATIONS.some((s) => s.id === parsed.stationId))) {
          this.stationId = parsed.stationId;
        }
        if (typeof parsed.trackIdx === 'number' && parsed.trackIdx >= 0) this.trackIdx = parsed.trackIdx;
        if (typeof parsed.volume === 'number') this.volume = Math.max(0, Math.min(1, parsed.volume));
        if (typeof parsed.muted === 'boolean') this.muted = parsed.muted;
      }
    } catch { /* ignore storage error */ }
  }

  private save(): void {
    try {
      const payload: SavedRadio = {
        stationId: this.stationId,
        trackIdx: this.trackIdx,
        volume: this.volume,
        muted: this.muted,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch { /* ignore */ }
  }

  private emit(): void {
    const snap = this.snapshot();
    for (const fn of this.listeners) fn(snap);
  }

  onChange(fn: (s: RadioStateSnapshot) => void): void {
    this.listeners.push(fn);
    fn(this.snapshot());
  }

  private currentStation(): RadioStation | null {
    if (this.stationId === 'off') return null;
    return RADIO_STATIONS.find((s) => s.id === this.stationId) ?? RADIO_STATIONS[0];
  }

  snapshot(): RadioStateSnapshot {
    const st = this.currentStation();
    const track = st ? st.tracks[this.trackIdx % st.tracks.length] : null;
    return {
      stationId: this.stationId,
      station: st,
      track,
      trackIdx: st ? this.trackIdx % st.tracks.length : 0,
      volume: this.volume,
      muted: this.muted,
      playing: Boolean(st && !this.muted && this.enabled),
    };
  }

  private ensureAudio(): boolean {
    if (typeof window === 'undefined') return false;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return false;
      this.ctx = new Ctor();

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 4.5;
      comp.attack.value = 0.005;
      comp.release.value = 0.14;

      this.toneFilter = this.ctx.createBiquadFilter();
      this.toneFilter.type = 'lowpass';
      this.toneFilter.frequency.value = 13500;
      this.toneFilter.Q.value = 0.7;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0;

      // Subtle stereo slap/echo bus for synth leads & cowbells
      this.delayNode = this.ctx.createDelay(0.6);
      this.delayNode.delayTime.value = 0.22;
      this.delayFeedback = this.ctx.createGain();
      this.delayFeedback.gain.value = 0.28;
      this.delayWet = this.ctx.createGain();
      this.delayWet.gain.value = 0.22;
      this.delayNode.connect(this.delayFeedback);
      this.delayFeedback.connect(this.delayNode);
      this.delayNode.connect(this.delayWet);
      this.delayWet.connect(this.toneFilter);

      this.toneFilter.connect(comp);
      comp.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      // Shared white noise buffer for snare & hi-hats
      const len = Math.floor(this.ctx.sampleRate * 0.4);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    this.updateGain();
    return true;
  }

  private updateGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const active = this.enabled && !this.muted && this.stationId !== 'off';
    const duckMul = 1 - this.duckAmount * 0.55;
    const target = active ? this.volume * 0.42 * duckMul : 0;
    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(target, now, 0.06);
  }

  unlock(): void {
    if (!this.ensureAudio()) return;
    this.ensureLoop();
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.updateGain();
    if (on && this.stationId !== 'off') this.ensureLoop();
    this.emit();
  }

  toggleMute(): void {
    this.muted = !this.muted;
    this.save();
    if (!this.muted && this.stationId === 'off') this.stationId = 'phonk';
    this.ensureAudio();
    this.ensureLoop();
    this.updateGain();
    this.emit();
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.volume > 0 && this.muted) this.muted = false;
    this.save();
    this.updateGain();
    this.emit();
  }

  stepVolume(delta: number): void {
    this.setVolume(Math.round((this.volume + delta) * 20) / 20);
  }

  setStation(id: RadioStationId): void {
    this.stationId = id;
    this.trackIdx = 0;
    this.step = 0;
    this.bar = 0;
    if (id !== 'off') this.muted = false;
    this.save();
    if (id !== 'off') {
      this.ensureAudio();
      this.ensureLoop();
    }
    this.updateGain();
    this.emit();
  }

  nextStation(): void {
    const order: RadioStationId[] = [...RADIO_STATIONS.map((s) => s.id), 'off'];
    const idx = order.indexOf(this.stationId);
    this.setStation(order[(idx + 1) % order.length]);
  }

  prevStation(): void {
    const order: RadioStationId[] = [...RADIO_STATIONS.map((s) => s.id), 'off'];
    const idx = order.indexOf(this.stationId);
    this.setStation(order[(idx - 1 + order.length) % order.length]);
  }

  nextTrack(): void {
    const st = this.currentStation();
    if (!st) {
      this.setStation('phonk');
      return;
    }
    this.trackIdx = (this.trackIdx + 1) % st.tracks.length;
    this.step = 0;
    this.bar = 0;
    this.save();
    this.ensureAudio();
    this.ensureLoop();
    this.emit();
  }

  prevTrack(): void {
    const st = this.currentStation();
    if (!st) {
      this.setStation('phonk');
      return;
    }
    this.trackIdx = (this.trackIdx - 1 + st.tracks.length) % st.tracks.length;
    this.step = 0;
    this.bar = 0;
    this.save();
    this.ensureAudio();
    this.ensureLoop();
    this.emit();
  }

  /** Sync dynamic filter brightness & voice ducking from driving/chase/comms state. */
  setContext(opts: { speedKmh?: number; chase?: boolean; duck?: boolean; inGarage?: boolean }): void {
    this.chaseIntensity = opts.chase ? 1.0 : Math.min(0.6, (opts.speedKmh ?? 0) / 300);
    const nextDuck = opts.duck ? 1.0 : 0.0;
    if (nextDuck !== this.duckAmount) {
      this.duckAmount = nextDuck;
      this.updateGain();
    }
    if (this.ctx && this.toneFilter) {
      const targetHz = this.stationId === 'lofi'
        ? (opts.inGarage ? 4200 : 5400)
        : (opts.inGarage ? 8200 : 10800 + this.chaseIntensity * 4800);
      this.toneFilter.frequency.setTargetAtTime(targetHz, this.ctx.currentTime, 0.2);
    }
  }

  private ensureLoop(): void {
    if (this.timer !== null || !this.ctx) return;
    this.nextNoteTime = this.ctx.currentTime + 0.05;
    this.timer = window.setInterval(() => this.scheduler(), 28);
  }

  private scheduler(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (!this.enabled || this.muted || this.stationId === 'off') {
      this.nextNoteTime = this.ctx.currentTime + 0.06;
      return;
    }
    const st = this.currentStation();
    if (!st) return;
    const track = st.tracks[this.trackIdx % st.tracks.length];
    const stepDur = 60 / track.bpm / 4; // 16th note

    while (this.nextNoteTime < this.ctx.currentTime + 0.14) {
      this.scheduleStep(st.id, track, this.step, this.bar, this.nextNoteTime, stepDur);
      this.nextNoteTime += stepDur;
      this.step++;
      if (this.step >= 16) {
        this.step = 0;
        this.bar++;
        // Auto-advance to next song after 32 bars (~50..75 seconds)
        if (this.bar >= 32) {
          this.bar = 0;
          this.trackIdx = (this.trackIdx + 1) % st.tracks.length;
          this.save();
          this.emit();
        }
      }
    }
  }

  private scheduleStep(
    genre: RadioStationId,
    track: RadioTrack,
    step: number,
    bar: number,
    t: number,
    stepDur: number,
  ): void {
    if (!this.ctx || !this.toneFilter) return;

    // 4-part song arrangement (bars 0..3 intro, 4..11 groove, 12..15 break/build, 16..27 full drop, 28..31 outro/resolve)
    const section = bar < 4 ? 'intro' : bar < 12 ? 'verse' : bar < 16 ? 'break' : bar < 28 ? 'drop' : 'outro';
    const progIdx = bar % 4;
    const chordRoot = track.root + track.prog[progIdx];

    if (this.delayNode) {
      this.delayNode.delayTime.setValueAtTime(stepDur * 3, t);
    }

    // 1. Kick
    const kickHit = track.kickPat[step];
    if (kickHit && (section !== 'break' || step === 0)) {
      this.playKick(t, genre === 'phonk' ? 1.15 : genre === 'lofi' ? 0.65 : 0.95, genre === 'lofi' ? 48 : 54);
    }

    // 2. Snare / Clap
    const snareHit = track.snarePat[step];
    if (snareHit && section !== 'intro') {
      this.playSnare(t, genre === 'dnb' ? 0.85 : genre === 'lofi' ? 0.45 : 0.72, genre === 'outrun');
    }

    // 3. Hi-Hats (extra 16th excitement during chase or drop)
    let hat = track.hatPat[step];
    if (!hat && this.chaseIntensity > 0.75 && section === 'drop' && step % 2 === 1) hat = 1;
    if (hat && (section !== 'intro' || step % 2 === 0)) {
      this.playHat(t, hat === 2, genre === 'lofi' ? 0.16 : 0.24);
    }

    // 4. Driving Bass / 808
    const bassHit = track.bassPat[step];
    if (bassHit && section !== 'break') {
      const note = bassHit === 2 ? chordRoot + 12 : bassHit === 3 ? chordRoot + 7 : chordRoot;
      this.playBass(t, midiToHz(note), stepDur * (genre === 'phonk' || genre === 'dnb' ? 3.2 : 1.5), genre);
    }

    // 5. Lush Pad / Rhodes Chords on bar downbeat (and beat 3 in Lo-Fi/Outrun)
    if (step === 0 || (step === 8 && (genre === 'lofi' || genre === 'outrun'))) {
      const chordNotes = [chordRoot + 12, chordRoot + 12 + track.scale[2], chordRoot + 12 + track.scale[4]];
      if (genre === 'lofi') chordNotes.push(chordRoot + 12 + track.scale[6]);
      this.playChord(t, chordNotes.map(midiToHz), stepDur * (genre === 'lofi' ? 7.5 : 14), genre);
    }

    // 6. Lead Melody / Phonk Cowbell / Arpeggio
    const motifDeg = track.motif[step];
    if (motifDeg >= 0 && (section === 'drop' || section === 'verse' || (section === 'intro' && step % 2 === 0))) {
      const oct = genre === 'phonk' ? 24 : genre === 'lofi' ? 24 : 24;
      const deg = track.scale[motifDeg % track.scale.length];
      const leadMidi = chordRoot + oct + deg + (section === 'drop' && bar % 2 === 1 && step === 0 ? 12 : 0);
      if (genre === 'phonk') {
        this.playCowbell(t, midiToHz(leadMidi), stepDur * 1.6, section === 'drop' ? 0.42 : 0.30);
      } else {
        this.playLead(t, midiToHz(leadMidi), stepDur * (genre === 'lofi' ? 2.4 : 1.7), genre, section === 'drop' ? 0.30 : 0.22);
      }
    }
  }

  private playKick(t: number, gainAmt: number, endHz: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, t);
    osc.frequency.exponentialRampToValueAtTime(endHz, t + 0.07);
    osc.frequency.exponentialRampToValueAtTime(34, t + 0.24);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.68 * gainAmt, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(g);
    g.connect(this.toneFilter!);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  private playSnare(t: number, gainAmt: number, gated: boolean): void {
    const ctx = this.ctx!;
    if (this.noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = gated ? 1400 : 2100;
      bp.Q.value = 0.8;
      const g = ctx.createGain();
      const dur = gated ? 0.26 : 0.16;
      g.gain.setValueAtTime(0.42 * gainAmt, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.toneFilter!);
      src.start(t);
      src.stop(t + dur + 0.02);
    }
    const body = ctx.createOscillator();
    const bg = ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(210, t);
    body.frequency.exponentialRampToValueAtTime(115, t + 0.08);
    bg.gain.setValueAtTime(0.28 * gainAmt, t);
    bg.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    body.connect(bg);
    bg.connect(this.toneFilter!);
    body.start(t);
    body.stop(t + 0.1);
  }

  private playHat(t: number, open: boolean, gainAmt: number): void {
    if (!this.ctx || !this.noiseBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7200;
    const g = this.ctx.createGain();
    const dur = open ? 0.14 : 0.042;
    g.gain.setValueAtTime(gainAmt, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.toneFilter!);
    src.start(t);
    src.stop(t + dur + 0.01);
  }

  private playBass(t: number, hz: number, dur: number, genre: RadioStationId): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const flt = ctx.createBiquadFilter();
    const g = ctx.createGain();

    osc.type = genre === 'phonk' ? 'triangle' : genre === 'lofi' ? 'sine' : 'sawtooth';
    osc2.type = genre === 'dnb' || genre === 'techno' ? 'sawtooth' : 'sine';
    osc.frequency.setValueAtTime(hz, t);
    osc2.frequency.setValueAtTime(hz * (genre === 'dnb' ? 1.008 : 0.5), t);

    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(genre === 'techno' ? 980 : genre === 'dnb' ? 760 : 480, t);
    flt.frequency.exponentialRampToValueAtTime(160, t + dur);
    flt.Q.value = genre === 'techno' ? 4.5 : 1.4;

    const amp = genre === 'lofi' ? 0.24 : 0.34;
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(amp, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(flt);
    osc2.connect(flt);
    flt.connect(g);
    g.connect(this.toneFilter!);
    osc.start(t);
    osc2.start(t);
    osc.stop(t + dur + 0.02);
    osc2.stop(t + dur + 0.02);
  }

  private playChord(t: number, freqs: number[], dur: number, genre: RadioStationId): void {
    const ctx = this.ctx!;
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = genre === 'lofi' ? 1400 : genre === 'outrun' ? 2400 : 1800;
    const g = ctx.createGain();
    const peak = genre === 'lofi' ? 0.14 : genre === 'outrun' ? 0.13 : 0.085;
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    flt.connect(g);
    g.connect(this.toneFilter!);

    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = genre === 'lofi' ? 'triangle' : 'sawtooth';
      osc.frequency.setValueAtTime(f, t);
      osc.detune.value = (Math.random() - 0.5) * 10;
      osc.connect(flt);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    }
  }

  /** Classic Memphis drift-phonk cowbell: dual detuned square waves at ~1:1.49 ratio through bandpass. */
  private playCowbell(t: number, hz: number, dur: number, gainAmt: number): void {
    const ctx = this.ctx!;
    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    const bp = ctx.createBiquadFilter();
    const g = ctx.createGain();
    o1.type = 'square';
    o2.type = 'square';
    o1.frequency.setValueAtTime(hz, t);
    o2.frequency.setValueAtTime(hz * 1.495, t);
    bp.type = 'bandpass';
    bp.frequency.value = Math.min(3400, hz * 1.8);
    bp.Q.value = 2.4;

    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(gainAmt, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    o1.connect(bp);
    o2.connect(bp);
    bp.connect(g);
    g.connect(this.toneFilter!);
    if (this.delayNode) g.connect(this.delayNode);
    o1.start(t);
    o2.start(t);
    o1.stop(t + dur + 0.02);
    o2.stop(t + dur + 0.02);
  }

  private playLead(t: number, hz: number, dur: number, genre: RadioStationId, gainAmt: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const flt = ctx.createBiquadFilter();
    const g = ctx.createGain();
    osc.type = genre === 'lofi' ? 'triangle' : genre === 'outrun' ? 'sawtooth' : 'square';
    osc.frequency.setValueAtTime(hz, t);
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(genre === 'lofi' ? 2200 : 4200, t);
    flt.frequency.exponentialRampToValueAtTime(900, t + dur);

    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(gainAmt, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(flt);
    flt.connect(g);
    g.connect(this.toneFilter!);
    if (this.delayNode) g.connect(this.delayNode);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  dispose(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
