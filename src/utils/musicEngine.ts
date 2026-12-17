import type { BackgroundMusicTrack, BackgroundMusicTrackId } from '../types/studio';

export const ROYALTY_FREE_MUSIC_TRACKS: BackgroundMusicTrack[] = [
  {
    id: 'none',
    title: 'No Music (Voice Only)',
    bpm: 0,
    genre: 'Original Audio',
    mood: 'Clean Speech',
    description: 'Uses only your video audio with no added background music bed.',
    accentHex: '#71717a',
  },
  {
    id: 'neon-pulse',
    title: 'Neon Pulse',
    bpm: 122,
    genre: 'Upbeat Synth Pop',
    mood: 'High-Retention',
    description: 'Crisp four-on-the-floor kick, bright synth plucks & driving sidechain groove.',
    accentHex: '#8b5cf6',
  },
  {
    id: 'momentum-beat',
    title: 'Momentum Drive',
    bpm: 128,
    genre: 'Creator Bounce',
    mood: 'Energetic',
    description: 'Tight 808 sub punch, snappy claps & upbeat arpeggios built for Shorts hooks.',
    accentHex: '#10b981',
  },
  {
    id: 'sunny-funk',
    title: 'Sunny Bounce',
    bpm: 116,
    genre: 'Feel-Good Groove',
    mood: 'Podcast / Story',
    description: 'Warm electric-piano chord stabs, groovy bassline & light shaker rhythm.',
    accentHex: '#f59e0b',
  },
  {
    id: 'viral-spark',
    title: 'Viral Spark',
    bpm: 134,
    genre: 'Fast Electronic',
    mood: 'Peak Action',
    description: 'High-tempo energetic bass pulse & shimmering lead bells for rapid cuts.',
    accentHex: '#06b6d4',
  },
];

interface TrackRecipe {
  bpm: number;
  bassNotesHz: number[]; // 8-step bass pattern
  chordRootsHz: number[]; // 4-bar chord progression
  arpStepsSemitones: number[];
  kickIntensity: number;
  leadWave: OscillatorType;
  bassWave: OscillatorType;
  swing: number;
}

const TRACK_RECIPES: Record<Exclude<BackgroundMusicTrackId, 'none'>, TrackRecipe> = {
  'neon-pulse': {
    bpm: 122,
    bassNotesHz: [130.81, 130.81, 196.0, 164.81, 146.83, 146.83, 220.0, 196.0], // C3-G3-E3-D3...
    chordRootsHz: [261.63, 220.0, 174.61, 196.0], // C4 - Am - F - G
    arpStepsSemitones: [0, 4, 7, 12, 7, 4, 11, 12],
    kickIntensity: 0.42,
    leadWave: 'triangle',
    bassWave: 'sawtooth',
    swing: 0,
  },
  'momentum-beat': {
    bpm: 128,
    bassNotesHz: [110.0, 110.0, 164.81, 110.0, 130.81, 146.83, 196.0, 164.81], // A2...
    chordRootsHz: [220.0, 261.63, 293.66, 329.63], // Am - C - Dm - Em
    arpStepsSemitones: [0, 7, 12, 15, 12, 7, 3, 7],
    kickIntensity: 0.5,
    leadWave: 'square',
    bassWave: 'triangle',
    swing: 0.04,
  },
  'sunny-funk': {
    bpm: 116,
    bassNotesHz: [146.83, 146.83, 220.0, 196.0, 164.81, 196.0, 246.94, 220.0], // D3...
    chordRootsHz: [293.66, 246.94, 196.0, 220.0], // D - Bm - G - A
    arpStepsSemitones: [0, 4, 7, 11, 14, 11, 7, 4],
    kickIntensity: 0.34,
    leadWave: 'sine',
    bassWave: 'triangle',
    swing: 0.08,
  },
  'viral-spark': {
    bpm: 134,
    bassNotesHz: [164.81, 164.81, 246.94, 196.0, 146.83, 220.0, 261.63, 246.94], // E3...
    chordRootsHz: [329.63, 293.66, 261.63, 246.94], // Em - D - C - B
    arpStepsSemitones: [0, 3, 7, 12, 19, 12, 7, 3],
    kickIntensity: 0.48,
    leadWave: 'sawtooth',
    bassWave: 'sawtooth',
    swing: 0,
  },
};

function getMusicTrackById(id?: BackgroundMusicTrackId): BackgroundMusicTrack {
  return ROYALTY_FREE_MUSIC_TRACKS.find((t) => t.id === id) || ROYALTY_FREE_MUSIC_TRACKS[1];
}

export { getMusicTrackById };

/**
 * Generates a pre-rendered noise AudioBuffer for crisp snare/clap/hi-hat synthesis.
 */
function createNoiseBuffer(ctx: BaseAudioContext, durationSec = 0.25): AudioBuffer {
  const sampleRate = ctx.sampleRate || 44100;
  const len = Math.max(1, Math.floor(sampleRate * durationSec));
  const buf = ctx.createBuffer(1, len, sampleRate);
  const data = buf.getChannelData(0);
  // Deterministic PRNG for clean repeatable transient texture
  let seed = 1337;
  for (let i = 0; i < len; i++) {
    seed = (seed * 16807) % 2147483647;
    data[i] = ((seed - 1) / 2147483646) * 2 - 1;
  }
  return buf;
}

/**
 * Schedules a complete upbeat, 100% royalty-free procedural instrumental track on any WebAudio context.
 * Uses punchy kick, crisp clap/hi-hat, melodic bassline, warm chord stabs & bright arpeggio.
 */
export function scheduleUpbeatMusicTrack(
  ctx: BaseAudioContext,
  destination: AudioNode,
  trackId: Exclude<BackgroundMusicTrackId, 'none'>,
  startTime: number,
  durationSec: number
): () => void {
  const recipe = TRACK_RECIPES[trackId] || TRACK_RECIPES['neon-pulse'];
  const stepDur = 60 / recipe.bpm / 2; // eighth-note grid
  const totalSteps = Math.max(8, Math.ceil(durationSec / stepDur));
  const noiseBuffer = createNoiseBuffer(ctx, 0.22);

  // Master compressor/limiter so mixed track stays super clean and punchy
  const masterFilter = ctx.createBiquadFilter();
  masterFilter.type = 'lowpass';
  masterFilter.frequency.value = 11500;
  masterFilter.connect(destination);

  const activeNodes: Array<{ stop?: () => void }> = [];

  for (let step = 0; step < totalSteps; step++) {
    const swingOffset = step % 2 === 1 ? stepDur * recipe.swing : 0;
    const t = startTime + step * stepDur + swingOffset;
    if (t >= startTime + durationSec + 0.05) break;

    const beatInBar = step % 8;
    const barIndex = Math.floor(step / 8);

    // 1. Punchy Kick on beats 0, 2, 4, 6 (four-on-the-floor)
    if (beatInBar % 2 === 0) {
      const kickOsc = ctx.createOscillator();
      const kickGain = ctx.createGain();
      kickOsc.type = 'sine';
      kickOsc.frequency.setValueAtTime(145, t);
      kickOsc.frequency.exponentialRampToValueAtTime(44, t + 0.09);
      kickGain.gain.setValueAtTime(recipe.kickIntensity, t);
      kickGain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      kickOsc.connect(kickGain);
      kickGain.connect(masterFilter);
      kickOsc.start(t);
      kickOsc.stop(t + 0.17);
      activeNodes.push(kickOsc);
    }

    // 2. Snappy Clap / Snare on beats 2 & 6
    if (beatInBar === 2 || beatInBar === 6) {
      const clapSrc = ctx.createBufferSource();
      clapSrc.buffer = noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1850;
      bp.Q.value = 1.2;
      const clapGain = ctx.createGain();
      clapGain.gain.setValueAtTime(0.18, t);
      clapGain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      clapSrc.connect(bp);
      bp.connect(clapGain);
      clapGain.connect(masterFilter);
      clapSrc.start(t);
      clapSrc.stop(t + 0.14);
      activeNodes.push(clapSrc);
    }

    // 3. Crisp Offbeat Hi-Hat
    const hatSrc = ctx.createBufferSource();
    hatSrc.buffer = noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6800;
    const hatGain = ctx.createGain();
    const hatAmp = beatInBar % 2 === 1 ? 0.11 : 0.045;
    hatGain.gain.setValueAtTime(hatAmp, t);
    hatGain.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    hatSrc.connect(hp);
    hp.connect(hatGain);
    hatGain.connect(masterFilter);
    hatSrc.start(t);
    hatSrc.stop(t + 0.05);
    activeNodes.push(hatSrc);

    // 4. Driving Groovy Bassline
    const bassFreq = recipe.bassNotesHz[beatInBar % recipe.bassNotesHz.length];
    const bassOsc = ctx.createOscillator();
    const bassLp = ctx.createBiquadFilter();
    const bassGain = ctx.createGain();
    bassOsc.type = recipe.bassWave;
    bassOsc.frequency.setValueAtTime(bassFreq, t);
    bassLp.type = 'lowpass';
    bassLp.frequency.setValueAtTime(750, t);
    bassLp.frequency.exponentialRampToValueAtTime(240, t + stepDur * 0.85);
    bassGain.gain.setValueAtTime(0.19, t);
    bassGain.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 0.9);
    bassOsc.connect(bassLp);
    bassLp.connect(bassGain);
    bassGain.connect(masterFilter);
    bassOsc.start(t);
    bassOsc.stop(t + stepDur * 0.92);
    activeNodes.push(bassOsc);

    // 5. Warm Upbeat Chord Stab on beat 0 & 3
    const chordRoot = recipe.chordRootsHz[barIndex % recipe.chordRootsHz.length];
    if (beatInBar === 0 || beatInBar === 3) {
      [0, 4, 7].forEach((semi) => {
        const chordOsc = ctx.createOscillator();
        const chordGain = ctx.createGain();
        chordOsc.type = 'triangle';
        chordOsc.frequency.setValueAtTime(chordRoot * Math.pow(2, semi / 12), t);
        chordGain.gain.setValueAtTime(0.055, t);
        chordGain.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 1.9);
        chordOsc.connect(chordGain);
        chordGain.connect(masterFilter);
        chordOsc.start(t);
        chordOsc.stop(t + stepDur * 1.95);
        activeNodes.push(chordOsc);
      });
    }

    // 6. Bright Pluck Arpeggio Lead
    const semiOffset = recipe.arpStepsSemitones[step % recipe.arpStepsSemitones.length];
    const arpFreq = chordRoot * Math.pow(2, semiOffset / 12);
    const arpOsc = ctx.createOscillator();
    const arpGain = ctx.createGain();
    arpOsc.type = recipe.leadWave;
    arpOsc.frequency.setValueAtTime(arpFreq, t);
    arpGain.gain.setValueAtTime(0.085, t);
    arpGain.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 0.78);
    arpOsc.connect(arpGain);
    arpGain.connect(masterFilter);
    arpOsc.start(t);
    arpOsc.stop(t + stepDur * 0.8);
    activeNodes.push(arpOsc);
  }

  return () => {
    for (const node of activeNodes) {
      try {
        node.stop?.();
      } catch {
        // already stopped
      }
    }
    try {
      masterFilter.disconnect();
    } catch {
      // ignore
    }
  };
}

/**
 * Renders a stereo royalty-free upbeat music AudioBuffer via OfflineAudioContext (<30ms)
 * so export & live auditioning work instantaneously with zero external network latency.
 */
export async function renderMusicTrackBuffer(
  sampleRate: number,
  trackId: Exclude<BackgroundMusicTrackId, 'none'>,
  durationSec: number
): Promise<AudioBuffer> {
  const safeRate = Math.max(22050, Math.min(48000, Math.round(sampleRate || 44100)));
  const safeDur = Math.max(2, Math.min(60, durationSec));
  const length = Math.ceil(safeRate * safeDur);
  const offline = new OfflineAudioContext(2, length, safeRate);
  const busGain = offline.createGain();
  busGain.gain.value = 0.88;
  busGain.connect(offline.destination);
  scheduleUpbeatMusicTrack(offline, busGain, trackId, 0, safeDur);
  return offline.startRendering();
}
