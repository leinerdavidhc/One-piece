/**
 * Zero-asset procedural Web Audio API soundscape & foley for Isla Dawn.
 * - Pre-generates 1 seamless pink/brown noise loop (~4 s) and 1 short white noise buffer (~0.45 s) once on unlock.
 * - Zero `new`, zero AudioBuffer allocations, and zero array allocations inside `update(dt)`.
 * - Master chain: masterGain (~0.75) -> DynamicsCompressorNode -> destination.
 */

export type DawnSurfaceType = 'grass' | 'dirt' | 'sand' | 'rock';
export type DawnStepMode = 'crouch' | 'walk' | 'run';

export interface DawnAudioFrameInput {
  windStrength: number; // 0..1 normalized (calm ~0.2..0.35, gust up to 1.0)
  gustIntensity: number; // 0..1 surge above base breeze
  coastDist: number; // >= 0 inland distance from ocean shore (0 at shore/sea)
  altitude: number; // player height above sea level
  nightFactor: number; // 0..1 (matches firefly visibility curve)
  isFlying: boolean;
  flySpeed3D: number; // total 3D flight speed (u/s)
  isSliding: boolean;
  slideSpeedNorm: number; // 0..1
  slideSurface: DawnSurfaceType;
  paused: boolean;
}

const MASTER_NOMINAL_GAIN = 0.75;
const CRICKET_FREQS = [3850, 4210, 4560, 4890];
const CRICKET_PANS = [-0.68, 0.55, -0.28, 0.74];

interface CricketVoice {
  osc: OscillatorNode;
  gain: GainNode;
  cooldown: number;
  chirpsLeft: number;
  chirpPhase: number;
  chirpRate: number;
  chirpDur: number;
  gapDur: number;
  inGap: boolean;
  baseAmp: number;
  freqBase: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export class DawnAudioSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseLong: AudioBuffer | null = null;
  private noiseShort: AudioBuffer | null = null;

  // Ambient continuous nodes
  private seaMasterGain: GainNode | null = null;
  private seaLowGain: GainNode | null = null;
  private seaFoamGain: GainNode | null = null;
  private seaLowFilter: BiquadFilterNode | null = null;
  private seaFoamFilter: BiquadFilterNode | null = null;
  private seaLfo1Phase = 0;
  private seaLfo2Phase = 1.9;

  private windBedGain: GainNode | null = null;
  private windGustGain: GainNode | null = null;
  private windGustFilter: BiquadFilterNode | null = null;

  private nightBedGain: GainNode | null = null;
  private crickets: CricketVoice[] = [];

  private flyGain: GainNode | null = null;
  private flyFilter: BiquadFilterNode | null = null;

  private slideGain: GainNode | null = null;
  private slideFilter: BiquadFilterNode | null = null;

  private loopSources: AudioBufferSourceNode[] = [];

  // Lifecycle & state
  private unlocked = false;
  private disposed = false;
  private muted = false;
  private paused = false;
  private tabHidden = false;
  private lastGeppoAtMs = 0;
  private activeOneShots = 0;
  private readonly maxOneShots = 14;
  private rngState = 0x51c9a2e7;

  private readonly onGestureBound: () => void;
  private readonly onVisibilityBound: () => void;

  constructor() {
    this.onGestureBound = () => this.unlock();
    this.onVisibilityBound = () => {
      if (typeof document !== 'undefined') {
        this.tabHidden = document.hidden;
        this.applyMasterGain(0.08);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.onGestureBound, { passive: true });
      window.addEventListener('touchstart', this.onGestureBound, { passive: true });
      window.addEventListener('keydown', this.onGestureBound, { passive: true });
    }
    if (typeof document !== 'undefined') {
      this.tabHidden = document.hidden;
      document.addEventListener('visibilitychange', this.onVisibilityBound);
    }
  }

  /** Fast allocation-free Mulberry32/xorshift PRNG in [0, 1). */
  private rand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState & 0x0fffffff) / 0x10000000;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain(0.05);
  }

  public setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.applyMasterGain(paused ? 0.08 : 0.14);
  }

  private applyMasterGain(timeConst: number): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this.muted || this.paused || this.tabHidden ? 0.0001 : MASTER_NOMINAL_GAIN;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, timeConst);
  }

  public unlock(): void {
    if (this.disposed || typeof window === 'undefined') return;
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 20;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.006;
      compressor.release.value = 0.18;
      compressor.connect(ctx.destination);
      this.compressor = compressor;

      const masterGain = ctx.createGain();
      masterGain.gain.value =
        this.muted || this.paused || this.tabHidden ? 0.0001 : MASTER_NOMINAL_GAIN;
      masterGain.connect(compressor);
      this.masterGain = masterGain;

      // Pre-generate 2 reusable buffers ONCE (zero runtime buffer allocations)
      this.noiseLong = this.createSeamlessPinkNoise(ctx, 4.0);
      this.noiseShort = this.createWhiteNoise(ctx, 0.45);

      this.buildAmbientGraph(ctx, masterGain);
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      this.unlocked = true;
    } catch {
      // Ignore audio init errors in restricted environments
    }
  }

  private createSeamlessPinkNoise(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.max(1024, Math.floor(ctx.sampleRate * seconds));
    const fadeLen = Math.floor(ctx.sampleRate * 0.35);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);

    // Paul Kellet pink noise filter with gentle brownian warmth
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    let maxAbs = 0.001;
    const totalGen = length + fadeLen;

    // Generate raw extra tail into fade region via ring mix (no extra typed arrays!)
    for (let i = 0; i < totalGen; i++) {
      const white = this.rand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
      b6 = white * 0.115926;

      if (i < length) {
        data[i] = pink;
        const a = Math.abs(pink);
        if (a > maxAbs) maxAbs = a;
      } else {
        const k = i - length;
        const w = 0.5 - 0.5 * Math.cos((k / fadeLen) * Math.PI);
        const mixed = pink * (1 - w) + data[k] * w;
        data[k] = mixed;
        const a = Math.abs(mixed);
        if (a > maxAbs) maxAbs = a;
      }
    }

    const norm = 0.82 / maxAbs;
    for (let i = 0; i < length; i++) data[i] *= norm;
    return buf;
  }

  private createWhiteNoise(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.max(512, Math.floor(ctx.sampleRate * seconds));
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = this.rand() * 2 - 1;
    }
    return buf;
  }

  private startLoopSource(ctx: AudioContext, offsetRatio: number): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseLong;
    src.loop = true;
    const offset = this.noiseLong ? this.noiseLong.duration * offsetRatio : 0;
    src.start(ctx.currentTime, offset);
    this.loopSources.push(src);
    return src;
  }

  private buildAmbientGraph(ctx: AudioContext, master: GainNode): void {
    // A. Sea surf (2 layers modulated by 2 out-of-phase slow LFOs inside update())
    const seaMaster = ctx.createGain();
    seaMaster.gain.value = 0.0001;
    seaMaster.connect(master);
    this.seaMasterGain = seaMaster;

    const seaLowSrc = this.startLoopSource(ctx, 0.05);
    const seaLowFilter = ctx.createBiquadFilter();
    seaLowFilter.type = 'lowpass';
    seaLowFilter.frequency.value = 240;
    seaLowFilter.Q.value = 0.7;
    const seaLowGain = ctx.createGain();
    seaLowGain.gain.value = 0.16;
    seaLowSrc.connect(seaLowFilter);
    seaLowFilter.connect(seaLowGain);
    seaLowGain.connect(seaMaster);
    this.seaLowFilter = seaLowFilter;
    this.seaLowGain = seaLowGain;

    const seaFoamSrc = this.startLoopSource(ctx, 0.37);
    const seaFoamFilter = ctx.createBiquadFilter();
    seaFoamFilter.type = 'bandpass';
    seaFoamFilter.frequency.value = 1480;
    seaFoamFilter.Q.value = 0.85;
    const seaFoamGain = ctx.createGain();
    seaFoamGain.gain.value = 0.04;
    seaFoamSrc.connect(seaFoamFilter);
    seaFoamFilter.connect(seaFoamGain);
    seaFoamGain.connect(seaMaster);
    this.seaFoamFilter = seaFoamFilter;
    this.seaFoamGain = seaFoamGain;

    // B. Wind bed + gust band (synced directly to windStrength / gustIntensity)
    const windBedSrc = this.startLoopSource(ctx, 0.61);
    const windBedFilter = ctx.createBiquadFilter();
    windBedFilter.type = 'lowpass';
    windBedFilter.frequency.value = 260;
    const windBedGain = ctx.createGain();
    windBedGain.gain.value = 0.025;
    windBedSrc.connect(windBedFilter);
    windBedFilter.connect(windBedGain);
    windBedGain.connect(master);
    this.windBedGain = windBedGain;

    const windGustSrc = this.startLoopSource(ctx, 0.83);
    const windGustFilter = ctx.createBiquadFilter();
    windGustFilter.type = 'bandpass';
    windGustFilter.frequency.value = 260;
    windGustFilter.Q.value = 1.45;
    const windGustGain = ctx.createGain();
    windGustGain.gain.value = 0.0001;
    windGustSrc.connect(windGustFilter);
    windGustFilter.connect(windGustGain);
    windGustGain.connect(master);
    this.windGustFilter = windGustFilter;
    this.windGustGain = windGustGain;

    // C. Warm low night bed + 4 asynchronous crickets
    const nightBedSrc = this.startLoopSource(ctx, 0.22);
    const nightBedFilter = ctx.createBiquadFilter();
    nightBedFilter.type = 'lowpass';
    nightBedFilter.frequency.value = 340;
    const nightBedGain = ctx.createGain();
    nightBedGain.gain.value = 0.0001;
    nightBedSrc.connect(nightBedFilter);
    nightBedFilter.connect(nightBedGain);
    nightBedGain.connect(master);
    this.nightBedGain = nightBedGain;

    this.crickets.length = 0;
    for (let i = 0; i < CRICKET_FREQS.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = CRICKET_FREQS[i];
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      osc.connect(gain);
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.value = CRICKET_PANS[i];
        gain.connect(panner);
        panner.connect(master);
      } else {
        gain.connect(master);
      }
      osc.start(ctx.currentTime);
      this.crickets.push({
        osc,
        gain,
        cooldown: 0.4 + this.rand() * 2.8,
        chirpsLeft: 0,
        chirpPhase: 0,
        chirpRate: 30 + this.rand() * 14,
        chirpDur: 0.08 + this.rand() * 0.07,
        gapDur: 0.055 + this.rand() * 0.04,
        inGap: false,
        baseAmp: 0.011 + this.rand() * 0.006,
        freqBase: CRICKET_FREQS[i],
      });
    }

    // E. Flight wind whoosh (active only when isFlying)
    const flySrc = this.startLoopSource(ctx, 0.49);
    const flyFilter = ctx.createBiquadFilter();
    flyFilter.type = 'bandpass';
    flyFilter.frequency.value = 320;
    flyFilter.Q.value = 0.9;
    const flyGain = ctx.createGain();
    flyGain.gain.value = 0.0001;
    flySrc.connect(flyFilter);
    flyFilter.connect(flyGain);
    flyGain.connect(master);
    this.flyFilter = flyFilter;
    this.flyGain = flyGain;

    // Ground slide scrape (modulated smoothly while sliding)
    const slideSrc = this.startLoopSource(ctx, 0.74);
    const slideFilter = ctx.createBiquadFilter();
    slideFilter.type = 'bandpass';
    slideFilter.frequency.value = 820;
    slideFilter.Q.value = 1.6;
    const slideGain = ctx.createGain();
    slideGain.gain.value = 0.0001;
    slideSrc.connect(slideFilter);
    slideFilter.connect(slideGain);
    slideGain.connect(master);
    this.slideFilter = slideFilter;
    this.slideGain = slideGain;
  }

  /** Continuous ambient update (zero allocations). */
  public update(dt: number, state: DawnAudioFrameInput): void {
    if (this.disposed) return;
    this.setPaused(state.paused);
    if (!this.unlocked || !this.ctx || this.ctx.state !== 'running') return;
    if (this.muted || this.paused || this.tabHidden) return;

    const now = this.ctx.currentTime;

    // A. Sea surf (full 0–15 u inland, smooth quadratic fade to 0 at 220 u)
    const seaDist = Math.max(0, state.coastDist);
    const seaLinear = 1.0 - smoothstep(15.0, 220.0, seaDist);
    const seaAtten = seaLinear * seaLinear;
    this.seaLfo1Phase += dt * 0.11 * Math.PI * 2;
    this.seaLfo2Phase += dt * 0.17 * Math.PI * 2;
    if (this.seaLfo1Phase > Math.PI * 2) this.seaLfo1Phase -= Math.PI * 2;
    if (this.seaLfo2Phase > Math.PI * 2) this.seaLfo2Phase -= Math.PI * 2;
    const wave1 = 0.5 + 0.5 * Math.sin(this.seaLfo1Phase);
    const wave2 = 0.5 + 0.5 * Math.sin(this.seaLfo2Phase + 0.8);
    if (this.seaMasterGain && this.seaLowGain && this.seaFoamGain && this.seaLowFilter && this.seaFoamFilter) {
      this.seaMasterGain.gain.setTargetAtTime(seaAtten * 0.85, now, 0.18);
      if (seaAtten > 0.005) {
        this.seaLowFilter.frequency.setTargetAtTime(160 + wave1 * 260, now, 0.16);
        this.seaLowGain.gain.setTargetAtTime(0.11 + wave1 * 0.18, now, 0.16);
        this.seaFoamFilter.frequency.setTargetAtTime(1100 + wave2 * 1050, now, 0.16);
        this.seaFoamGain.gain.setTargetAtTime(0.015 + wave2 * wave1 * 0.075, now, 0.14);
      }
    }

    // B. Wind & irregular gusts (exact match to Tarea 1 windStrength/gustIntensity)
    const ws = clamp01(state.windStrength);
    const gi = clamp01(state.gustIntensity);
    const altAir = smoothstep(20.0, 120.0, Math.max(0, state.altitude));
    if (this.windBedGain && this.windGustGain && this.windGustFilter) {
      const bedLevel = 0.016 + ws * 0.052 + altAir * 0.032;
      const gustFreq = 180 + ws * 520 + gi * 380 + altAir * 260;
      const gustLevel = gi * gi * 0.17 + Math.max(0, ws - 0.30) * 0.07 + altAir * 0.03;
      this.windBedGain.gain.setTargetAtTime(bedLevel, now, 0.12);
      this.windGustFilter.frequency.setTargetAtTime(gustFreq, now, 0.10);
      this.windGustGain.gain.setTargetAtTime(gustLevel, now, 0.10);
    }

    // C. Night bed + asynchronous cricket choir
    const nf = clamp01(state.nightFactor);
    if (this.nightBedGain) {
      this.nightBedGain.gain.setTargetAtTime(nf * 0.038, now, 0.30);
    }
    for (let i = 0; i < this.crickets.length; i++) {
      const cr = this.crickets[i];
      if (nf < 0.02) {
        cr.gain.gain.setTargetAtTime(0.0001, now, 0.18);
        continue;
      }
      if (cr.chirpsLeft <= 0) {
        cr.gain.gain.setTargetAtTime(0.0001, now, 0.025);
        cr.cooldown -= dt;
        if (cr.cooldown <= 0) {
          cr.chirpsLeft = 2 + Math.floor(this.rand() * 4); // 2..5 chirps per phrase
          cr.inGap = false;
          cr.chirpPhase = 0;
          cr.chirpRate = 28 + this.rand() * 18;
          cr.chirpDur = 0.075 + this.rand() * 0.06;
          cr.gapDur = 0.05 + this.rand() * 0.045;
          cr.osc.frequency.setTargetAtTime(
            cr.freqBase * (0.985 + this.rand() * 0.03),
            now,
            0.03,
          );
        }
      } else {
        cr.chirpPhase += dt;
        if (cr.inGap) {
          cr.gain.gain.setTargetAtTime(0.0001, now, 0.012);
          if (cr.chirpPhase >= cr.gapDur) {
            cr.chirpPhase = 0;
            cr.inGap = false;
          }
        } else {
          const u = clamp01(cr.chirpPhase / cr.chirpDur);
          const env = Math.sin(u * Math.PI);
          const trem = 0.5 + 0.5 * Math.sin(cr.chirpPhase * cr.chirpRate * Math.PI * 2);
          const amp = cr.baseAmp * nf * env * (0.35 + 0.65 * trem);
          cr.gain.gain.setTargetAtTime(amp, now, 0.008);
          if (cr.chirpPhase >= cr.chirpDur) {
            cr.chirpPhase = 0;
            cr.chirpsLeft--;
            if (cr.chirpsLeft <= 0) {
              cr.cooldown = 0.85 + this.rand() * 4.2; // irregular natural silence between phrases
            } else {
              cr.inGap = true;
            }
          }
        }
      }
    }

    // E. Flying rushing air (active strictly while isFlying)
    if (this.flyGain && this.flyFilter) {
      if (!state.isFlying) {
        this.flyGain.gain.setTargetAtTime(0.0001, now, 0.08);
      } else {
        const sp = clamp01(state.flySpeed3D / 65.0);
        const fFreq = 260 + sp * 1290;
        const fVol = 0.008 + sp * sp * 0.24;
        this.flyFilter.frequency.setTargetAtTime(fFreq, now, 0.08);
        this.flyGain.gain.setTargetAtTime(fVol, now, 0.08);
      }
    }

    // Ground slide continuous scrape
    if (this.slideGain && this.slideFilter) {
      if (!state.isSliding || state.isFlying) {
        this.slideGain.gain.setTargetAtTime(0.0001, now, 0.035);
      } else {
        const ss = clamp01(state.slideSpeedNorm);
        const sFreq =
          state.slideSurface === 'rock'
            ? 1450
            : state.slideSurface === 'sand'
              ? 880
              : state.slideSurface === 'dirt'
                ? 760
                : 1050;
        this.slideFilter.frequency.setTargetAtTime(sFreq * (0.85 + ss * 0.35), now, 0.04);
        this.slideGain.gain.setTargetAtTime(0.02 + ss * 0.11, now, 0.04);
      }
    }
  }

  private canSpawnOneShot(): boolean {
    if (this.disposed || !this.unlocked || !this.ctx || !this.masterGain || !this.noiseShort) {
      return false;
    }
    if (this.muted || this.paused || this.tabHidden || this.ctx.state !== 'running') {
      return false;
    }
    return this.activeOneShots < this.maxOneShots;
  }

  private trackOneShot(node: AudioScheduledSourceNode): void {
    this.activeOneShots++;
    node.onended = () => {
      if (this.activeOneShots > 0) this.activeOneShots--;
    };
  }

  /** Surface-aware footsteps synced to real gait phase crossings. */
  public triggerFootstep(
    surface: DawnSurfaceType,
    mode: DawnStepMode,
    speedNorm: number,
    side: -1 | 1,
  ): void {
    if (!this.canSpawnOneShot()) return;
    const ctx = this.ctx!;
    const master = this.masterGain!;
    const now = ctx.currentTime;
    const jitter = 0.92 + this.rand() * 0.16; // ±8%
    const sideShift = side > 0 ? 1.03 : 0.97;

    const modeVol = mode === 'crouch' ? 0.36 : mode === 'run' ? 1.48 : 0.95;
    const modeBright = mode === 'crouch' ? 0.72 : mode === 'run' ? 1.28 : 1.0;
    const vol = (0.055 + clamp01(speedNorm) * 0.055) * modeVol;

    let freq = 1150;
    let q = 1.4;
    let dur = 0.085;
    let thumpFreq = 85;
    let thumpVol = vol * 0.55;

    if (surface === 'dirt') {
      freq = 860;
      q = 1.9;
      dur = 0.078;
      thumpFreq = 105;
      thumpVol = vol * 0.65;
    } else if (surface === 'sand') {
      freq = 980;
      q = 0.95;
      dur = 0.125;
      thumpFreq = 72;
      thumpVol = vol * 0.42;
    } else if (surface === 'rock') {
      freq = 1850;
      q = 2.9;
      dur = 0.055;
      thumpFreq = 180;
      thumpVol = vol * 0.78;
    }

    const src = ctx.createBufferSource();
    src.buffer = this.noiseShort;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(freq * jitter * sideShift * modeBright, now);
    bp.Q.setValueAtTime(q, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.exponentialRampToValueAtTime(Math.max(0.001, vol), now + 0.009);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(bp);
    bp.connect(nGain);
    nGain.connect(master);
    this.trackOneShot(src);
    src.start(now, this.rand() * 0.18, dur + 0.02);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(thumpFreq * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(36, thumpFreq * 0.45), now + 0.055);
    const tGain = ctx.createGain();
    tGain.gain.setValueAtTime(Math.max(0.0005, thumpVol), now);
    tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.062);
    osc.connect(tGain);
    tGain.connect(master);
    this.trackOneShot(osc);
    osc.start(now);
    osc.stop(now + 0.068);
  }

  public triggerJump(): void {
    if (!this.canSpawnOneShot()) return;
    const ctx = this.ctx!;
    const master = this.masterGain!;
    const now = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseShort;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(520, now);
    bp.frequency.exponentialRampToValueAtTime(1450, now + 0.11);
    bp.Q.setValueAtTime(1.1, now);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.065, now + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    src.connect(bp);
    bp.connect(g);
    g.connect(master);
    this.trackOneShot(src);
    src.start(now, this.rand() * 0.15, 0.14);
  }

  public triggerLand(intensity: number, surface: DawnSurfaceType): void {
    if (!this.canSpawnOneShot()) return;
    const ctx = this.ctx!;
    const master = this.masterGain!;
    const now = ctx.currentTime;
    const k = clamp01(intensity);
    const vol = 0.075 + k * 0.14;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime((surface === 'rock' ? 165 : 120) + k * 38, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.13);
    const oGain = ctx.createGain();
    oGain.gain.setValueAtTime(vol, now);
    oGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.145);
    osc.connect(oGain);
    oGain.connect(master);
    this.trackOneShot(osc);
    osc.start(now);
    osc.stop(now + 0.155);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseShort;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(
      surface === 'rock' ? 1550 : surface === 'sand' ? 760 : surface === 'dirt' ? 680 : 940,
      now,
    );
    bp.Q.setValueAtTime(surface === 'rock' ? 2.1 : 1.2, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(vol * 0.65, now);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12 + k * 0.05);
    src.connect(bp);
    bp.connect(nGain);
    nGain.connect(master);
    this.trackOneShot(src);
    src.start(now, this.rand() * 0.14, 0.19);
  }

  /**
   * 3-layer Geppo (Sky Walk) air kick triggered strictly when a shockwave cone spawns:
   * (1) punchy low thump 135->40 Hz, (2) compressed air whip 2400->320 Hz, (3) short ethereal tail.
   */
  public triggerGeppo(speedRatio = 0.4): void {
    const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (perfNow - this.lastGeppoAtMs < 55) return; // soft polyphony guard
    if (!this.canSpawnOneShot()) return;
    this.lastGeppoAtMs = perfNow;

    const ctx = this.ctx!;
    const master = this.masterGain!;
    const now = ctx.currentTime;
    const jitter = 0.94 + this.rand() * 0.12;
    const power = 0.85 + clamp01(speedRatio) * 0.35;

    // Layer 1: punchy low kick (135 -> 40 Hz in ~0.14 s)
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(135 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(40, now + 0.14);
    const punchGain = ctx.createGain();
    punchGain.gain.setValueAtTime(0.0001, now);
    punchGain.gain.exponentialRampToValueAtTime(0.20 * power, now + 0.008);
    punchGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.155);
    osc.connect(punchGain);
    punchGain.connect(master);
    this.trackOneShot(osc);
    osc.start(now);
    osc.stop(now + 0.165);

    // Layer 2: compressed air whip (2400 -> 320 Hz in ~0.16 s)
    const whip = ctx.createBufferSource();
    whip.buffer = this.noiseShort;
    const whipBp = ctx.createBiquadFilter();
    whipBp.type = 'bandpass';
    whipBp.frequency.setValueAtTime(2400 * jitter, now);
    whipBp.frequency.exponentialRampToValueAtTime(320, now + 0.16);
    whipBp.Q.setValueAtTime(2.0, now);
    const whipGain = ctx.createGain();
    whipGain.gain.setValueAtTime(0.0001, now);
    whipGain.gain.exponentialRampToValueAtTime(0.16 * power, now + 0.01);
    whipGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.175);
    whip.connect(whipBp);
    whipBp.connect(whipGain);
    whipGain.connect(master);
    this.trackOneShot(whip);
    whip.start(now, this.rand() * 0.12, 0.19);

    // Layer 3: short ethereal air tail (~0.26 s)
    const tail = ctx.createBufferSource();
    tail.buffer = this.noiseShort;
    const tailBp = ctx.createBiquadFilter();
    tailBp.type = 'bandpass';
    tailBp.frequency.setValueAtTime(1450 * jitter, now);
    tailBp.frequency.exponentialRampToValueAtTime(620, now + 0.26);
    tailBp.Q.setValueAtTime(1.0, now);
    const tailGain = ctx.createGain();
    tailGain.gain.setValueAtTime(0.0001, now);
    tailGain.gain.exponentialRampToValueAtTime(0.06 * power, now + 0.025);
    tailGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
    tail.connect(tailBp);
    tailBp.connect(tailGain);
    tailGain.connect(master);
    this.trackOneShot(tail);
    tail.start(now, this.rand() * 0.10, 0.28);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.onGestureBound);
      window.removeEventListener('touchstart', this.onGestureBound);
      window.removeEventListener('keydown', this.onGestureBound);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityBound);
    }
    for (let i = 0; i < this.loopSources.length; i++) {
      try {
        this.loopSources[i].stop();
      } catch {
        // Ignore already-stopped source
      }
    }
    this.loopSources.length = 0;
    for (let i = 0; i < this.crickets.length; i++) {
      try {
        this.crickets[i].osc.stop();
      } catch {
        // Ignore already-stopped oscillator
      }
    }
    this.crickets.length = 0;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.masterGain = null;
    this.compressor = null;
    this.noiseLong = null;
    this.noiseShort = null;
    this.unlocked = false;
  }
}
