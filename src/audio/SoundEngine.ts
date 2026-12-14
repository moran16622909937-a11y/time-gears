export type MechanismId = 'stirring' | 'striking' | 'rolling' | 'ratchet';

export interface ChannelState {
  stirring: boolean;
  striking: boolean;
  rolling: boolean;
  ratchet: boolean;
}

/**
 * Pure mechanical Foley & real-spectrum-calibrated sound engine for
 * "Sound System — Time Gears".
 *
 * Key design guarantees:
 * 1. ZERO background noise / ZERO human voice: every sound is physically
 *    synthesized and tuned directly to the real prototype's measured mechanical
 *    spectral peaks (1520, 1800, 2120, 2480, 2880, 3520, 4120, 4920, 7840, 13280 Hz)
 *    with crisp transient impact bursts and subtle gallery ambience.
 * 2. 100% locked to 3D physics & speed:
 *    - Continuous 28BYJ-48 stepper + PLA gear mesh tracks actual `smoothRpm`
 *      every animation frame (smoothly decelerates to exact 0 silence on stop).
 *    - Top-Left Stirring Bells fire directly on real ball-to-blade & ball-to-ball impacts.
 *    - Top-Right Striking Plate fires on exact striker-ring-to-plate impact (1x/rev).
 *    - Bottom-Left Rolling Tube blends real rolling glass friction + glass-cap clink (2x/rev).
 *    - Bottom-Right Ratcheted Bells fire on exact tooth-drop valley impact (9x/rev).
 */
export class TimeGearsSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private dryBus: GainNode | null = null;
  private wetBus: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private waveformBuffer: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(256 * 4));

  // Shared pre-generated white noise buffer for crisp zero-allocation transients & gear mesh
  private noiseBuffer: AudioBuffer | null = null;

  // Stereo panners positioned to match the 4 mechanisms on the sculpture
  private panStirring: AudioNode | null = null;
  private panRolling: AudioNode | null = null;
  private panStriking: AudioNode | null = null;
  private panRatchet: AudioNode | null = null;
  private panMotor: AudioNode | null = null;

  // Dedicated isolated analysers for each of the 4 sound mechanisms (zero cross-talk)
  private mechAnalysers: Record<MechanismId, AnalyserNode | null> = {
    stirring: null,
    rolling: null,
    striking: null,
    ratchet: null,
  };
  private mechBuffers: Record<MechanismId, Float32Array<ArrayBuffer>> = {
    stirring: new Float32Array(new ArrayBuffer(256 * 4)),
    rolling: new Float32Array(new ArrayBuffer(256 * 4)),
    striking: new Float32Array(new ArrayBuffer(256 * 4)),
    ratchet: new Float32Array(new ArrayBuffer(256 * 4)),
  };
  // Brief peak-capture latch per mechanism so ultra-fast <6ms impact transients
  // are never missed between animation frames
  private mechPulse: Record<MechanismId, number> = {
    stirring: 0,
    rolling: 0,
    striking: 0,
    ratchet: 0,
  };

  // Continuous mechanical drive (28BYJ-48 stepper + meshed polymer gears)
  private motorOsc1: OscillatorNode | null = null;
  private motorOsc2: OscillatorNode | null = null;
  private motorFilter: BiquadFilterNode | null = null;
  private motorGain: GainNode | null = null;

  private gearNoiseSrc: AudioBufferSourceNode | null = null;
  private gearFilter: BiquadFilterNode | null = null;
  private gearGain: GainNode | null = null;

  // Continuous glass-tube ball rolling friction
  private rollNoiseSrc: AudioBufferSourceNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;
  private rollGain: GainNode | null = null;

  private hasStarted = false;
  private isRunning = false;
  private currentSmoothRpm = 0;
  private volume = 0.82;
  private lastStirringTime = 0;
  private channels: ChannelState = {
    stirring: true,
    striking: true,
    rolling: true,
    ratchet: true,
  };

  // Measured mechanical spectral peaks from the physical prototype (>1500 Hz, voice-free)
  private static readonly BELL_PEAKS = [2880, 3520, 3800, 4120, 4480, 4920];

  private createPanner(ctx: AudioContext, pan: number): AudioNode {
    if (typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      return p;
    }
    return ctx.createGain();
  }

  private createNoiseBuffer(ctx: AudioContext, seconds = 1.6): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  /**
   * Subtle 0.32s dry gallery air impulse (high-passed so it adds realistic physical
   * space around metallic bells/plates without any muddy low-frequency rumble).
   */
  private createGalleryImpulse(ctx: AudioContext): AudioBuffer {
    const duration = 0.32;
    const length = Math.floor(ctx.sampleRate * duration);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let prev = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const decay = Math.pow(1 - t, 3.2);
        const white = Math.random() * 2 - 1;
        // One-pole high-pass (~500 Hz) to keep reflections airy & crisp
        const hp = white - prev * 0.82;
        prev = white;
        data[i] = hp * decay * 0.24;
      }
    }
    return impulse;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      this.ctx = ctx;

      this.noiseBuffer = this.createNoiseBuffer(ctx, 1.6);

      // Master dynamics chain -> analyser -> output
      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.12;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.78;
      this.waveformBuffer = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));

      this.dryBus = ctx.createGain();
      this.dryBus.gain.value = 0.88;

      this.wetBus = ctx.createGain();
      this.wetBus.gain.value = 0.16;
      const convolver = ctx.createConvolver();
      convolver.buffer = this.createGalleryImpulse(ctx);

      this.dryBus.connect(this.compressor);
      this.wetBus.connect(convolver);
      convolver.connect(this.compressor);
      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.analyser);
      this.analyser.connect(ctx.destination);

      // Mechanism stereo panners + isolated per-channel analysers
      const wireMechanism = (id: MechanismId, pan: number): AudioNode => {
        const panner = this.createPanner(ctx, pan);
        const an = ctx.createAnalyser();
        an.fftSize = 256;
        an.smoothingTimeConstant = 0.0;
        panner.connect(an);
        an.connect(this.dryBus!);
        an.connect(this.wetBus!);
        this.mechAnalysers[id] = an;
        this.mechBuffers[id] = new Float32Array(new ArrayBuffer(an.fftSize * 4));
        return panner;
      };

      this.panStirring = wireMechanism('stirring', -0.28);
      this.panRolling = wireMechanism('rolling', -0.22);
      this.panStriking = wireMechanism('striking', 0.28);
      this.panRatchet = wireMechanism('ratchet', 0.22);
      this.panMotor = this.createPanner(ctx, 0.0);
      this.panMotor.connect(this.dryBus);

      // 1. Continuous 28BYJ-48 stepper motor (subtle warm micro-step whirr)
      this.motorOsc1 = ctx.createOscillator();
      this.motorOsc1.type = 'triangle';
      this.motorOsc1.frequency.value = 60;

      this.motorOsc2 = ctx.createOscillator();
      this.motorOsc2.type = 'sine';
      this.motorOsc2.frequency.value = 180;

      const osc2Gain = ctx.createGain();
      osc2Gain.gain.value = 0.28;

      this.motorFilter = ctx.createBiquadFilter();
      this.motorFilter.type = 'lowpass';
      this.motorFilter.frequency.value = 340;
      this.motorFilter.Q.value = 1.1;

      this.motorGain = ctx.createGain();
      this.motorGain.gain.value = 0;

      this.motorOsc1.connect(this.motorFilter);
      this.motorOsc2.connect(osc2Gain);
      osc2Gain.connect(this.motorFilter);
      this.motorFilter.connect(this.motorGain);
      this.motorGain.connect(this.panMotor);

      this.motorOsc1.start();
      this.motorOsc2.start();

      // 2. Continuous 3D-printed PLA gear-tooth mesh whisper
      this.gearNoiseSrc = ctx.createBufferSource();
      this.gearNoiseSrc.buffer = this.noiseBuffer;
      this.gearNoiseSrc.loop = true;

      const gearHp = ctx.createBiquadFilter();
      gearHp.type = 'highpass';
      gearHp.frequency.value = 720;

      this.gearFilter = ctx.createBiquadFilter();
      this.gearFilter.type = 'bandpass';
      this.gearFilter.frequency.value = 1200;
      this.gearFilter.Q.value = 2.6;

      this.gearGain = ctx.createGain();
      this.gearGain.gain.value = 0;

      this.gearNoiseSrc.connect(gearHp);
      gearHp.connect(this.gearFilter);
      this.gearFilter.connect(this.gearGain);
      this.gearGain.connect(this.panMotor);
      this.gearNoiseSrc.start();

      // 3. Continuous glass-tube steel-ball rolling friction
      this.rollNoiseSrc = ctx.createBufferSource();
      this.rollNoiseSrc.buffer = this.noiseBuffer;
      this.rollNoiseSrc.loop = true;

      const rollHp = ctx.createBiquadFilter();
      rollHp.type = 'highpass';
      rollHp.frequency.value = 2400;

      this.rollFilter = ctx.createBiquadFilter();
      this.rollFilter.type = 'bandpass';
      this.rollFilter.frequency.value = 4400;
      this.rollFilter.Q.value = 3.2;

      this.rollGain = ctx.createGain();
      this.rollGain.gain.value = 0;

      this.rollNoiseSrc.connect(rollHp);
      rollHp.connect(this.rollFilter);
      this.rollFilter.connect(this.rollGain);
      this.rollGain.connect(this.panRolling);
      this.rollNoiseSrc.start();
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  /** Call synchronously inside a user pointer/key gesture to unlock Web Audio. */
  public unlock(): void {
    this.hasStarted = true;
    this.ensureContext();
  }

  public setRunning(running: boolean): void {
    this.isRunning = running;
    if (running) {
      this.hasStarted = true;
      this.ensureContext();
    }
  }

  public setRpm(rpm: number): void {
    if (rpm <= 0.01) {
      this.isRunning = false;
    }
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    }
  }

  public setChannels(ch: ChannelState): void {
    this.channels = { ...ch };
  }

  private isMechanismActive(): boolean {
    return this.hasStarted && (this.isRunning || this.currentSmoothRpm > 0.04);
  }

  private canPlayAudio(): boolean {
    return this.isMechanismActive() && !!this.ctx && this.ctx.state === 'running';
  }

  /**
   * Called every animation frame with the actual smoothed rotation speed (0..15 RPM)
   * so stepper motor pulse and gear-tooth mesh track visual motion 1:1 and fade to
   * complete silence as gears come to rest.
   */
  public updateMotion(smoothRpm: number): void {
    this.currentSmoothRpm = smoothRpm;
    if (!this.ctx || !this.motorGain || !this.motorOsc1 || !this.motorOsc2 || !this.motorFilter) {
      return;
    }

    const now = this.ctx.currentTime;
    if (!this.hasStarted || smoothRpm < 0.03) {
      this.motorGain.gain.setTargetAtTime(0, now, 0.035);
      if (this.gearGain) this.gearGain.gain.setTargetAtTime(0, now, 0.035);
      if (this.rollGain) this.rollGain.gain.setTargetAtTime(0, now, 0.025);
      return;
    }

    const speedNorm = Math.min(1, Math.max(0, smoothRpm / 15));
    const stepFreq = 56 + speedNorm * 148;

    this.motorOsc1.frequency.setTargetAtTime(stepFreq, now, 0.04);
    this.motorOsc2.frequency.setTargetAtTime(stepFreq * 3.0, now, 0.04);
    this.motorFilter.frequency.setTargetAtTime(300 + speedNorm * 460, now, 0.05);
    this.motorGain.gain.setTargetAtTime(0.005 + speedNorm * 0.013, now, 0.05);

    if (this.gearFilter && this.gearGain) {
      this.gearFilter.frequency.setTargetAtTime(980 + speedNorm * 1250, now, 0.05);
      this.gearGain.gain.setTargetAtTime(0.002 + speedNorm * 0.010, now, 0.05);
    }
  }

  /**
   * Called every animation frame with the steel ball's instantaneous sliding speed
   * inside the bottom-left borosilicate glass tube.
   */
  public updateTubeRoll(absVel: number): void {
    if (!this.ctx || !this.rollGain || !this.rollFilter) return;
    const now = this.ctx.currentTime;

    if (!this.canPlayAudio() || !this.channels.rolling || absVel < 0.045) {
      this.rollGain.gain.setTargetAtTime(0, now, 0.02);
      return;
    }

    const velNorm = Math.min(1, (absVel - 0.045) / 0.85);
    this.rollFilter.frequency.setTargetAtTime(3300 + velNorm * 2300, now, 0.03);
    this.rollGain.gain.setTargetAtTime(velNorm * 0.018, now, 0.02);
  }

  /** Short filtered noise burst helper for realistic metallic / glass / plastic impact attacks. */
  private playNoiseBurst(
    destination: AudioNode,
    time: number,
    duration: number,
    centerFreq: number,
    q: number,
    peakGain: number
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    // Start at a random offset so consecutive hits never phase-lock or sound mechanical
    const maxOffset = Math.max(0.01, this.noiseBuffer.duration - duration - 0.05);
    const offset = Math.random() * maxOffset;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = centerFreq;
    filter.Q.value = q;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peakGain, time + 0.0012);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(destination);

    src.start(time, offset, duration + 0.02);
  }

  /**
   * Top-Left Stirring Bells: fired directly by real rigid-body collisions
   * between the 12 steel bell spheres, the 3 curved stirring blades, and the drum.
   */
  public triggerStirringCollision(impactSpeed: number, isBladeHit = false): void {
    if (!this.isMechanismActive() || !this.channels.stirring) return;

    const nowSec = performance.now() / 1000;
    // Graceful polyphony throttle so dense cascades sound crisp and natural
    const minGap = impactSpeed > 0.45 ? 0.028 : 0.044;
    if (nowSec - this.lastStirringTime < minGap) return;
    this.lastStirringTime = nowSec;

    const vel = Math.min(1.0, Math.max(0.16, impactSpeed / 0.72));
    this.mechPulse.stirring = Math.max(this.mechPulse.stirring, vel * (isBladeHit ? 0.88 : 0.68));

    if (!this.canPlayAudio() || !this.ctx || !this.panStirring) return;
    const now = this.ctx.currentTime;
    const base =
      TimeGearsSoundEngine.BELL_PEAKS[
        Math.floor(Math.random() * TimeGearsSoundEngine.BELL_PEAKS.length)
      ] *
      (0.97 + Math.random() * 0.06);

    const overtone = Math.min(13400, base * (1.56 + Math.random() * 0.24));
    const dur = (isBladeHit ? 0.13 : 0.10) + Math.random() * 0.07;

    // 1. Miniature crisp metallic contact clink
    this.playNoiseBurst(
      this.panStirring,
      now,
      0.011,
      isBladeHit ? 4800 : 6200,
      3.5,
      0.032 * vel
    );

    // 2. Two inharmonic small-bell metallic partials
    const partials = [
      { freq: base, amp: 0.034 * vel, decay: dur },
      { freq: overtone, amp: 0.019 * vel, decay: dur * 0.62 },
    ];

    for (const p of partials) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = p.freq;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(p.amp, now + 0.0018);
      g.gain.exponentialRampToValueAtTime(0.0001, now + p.decay);
      osc.connect(g);
      g.connect(this.panStirring);
      osc.start(now);
      osc.stop(now + p.decay + 0.02);
    }
  }

  /**
   * Top-Right Striking Plate (1x per revolution):
   * Fired at the exact physics collision when the hinged metal ring slams into
   * the angled stainless-steel plate.
   */
  public triggerStrikingPlate(impactSpeed = 7.0): void {
    if (!this.isMechanismActive() || !this.channels.striking) return;

    const vel = Math.min(1.15, Math.max(0.35, impactSpeed / 9.0));
    this.mechPulse.striking = Math.max(this.mechPulse.striking, Math.min(1, vel * 0.92));

    if (!this.canPlayAudio() || !this.ctx || !this.panStriking) return;
    const now = this.ctx.currentTime;
    const jitter = 0.994 + Math.random() * 0.012;

    // 1. Crisp metal-ring-on-steel-plate strike transient
    this.playNoiseBurst(this.panStriking, now, 0.022, 4120, 1.8, 0.11 * vel);
    this.playNoiseBurst(this.panStriking, now, 0.009, 8200, 2.4, 0.065 * vel);

    // 2. Thin steel plate modal resonance tuned to the physical device's measured peaks
    const partials = [
      { freq: 760, gain: 0.095, decay: 0.92 },
      { freq: 1520, gain: 0.165, decay: 0.85 },
      { freq: 2120, gain: 0.13, decay: 0.66 },
      { freq: 2880, gain: 0.092, decay: 0.46 },
      { freq: 4120, gain: 0.062, decay: 0.27 },
      { freq: 4920, gain: 0.04, decay: 0.17 },
      { freq: 7840, gain: 0.024, decay: 0.085 },
    ];

    for (const p of partials) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = p.freq * jitter;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(p.gain * vel, now + 0.0018);
      g.gain.exponentialRampToValueAtTime(0.0001, now + p.decay);
      osc.connect(g);
      g.connect(this.panStriking);
      osc.start(now);
      osc.stop(now + p.decay + 0.03);
    }
  }

  /**
   * Bottom-Left Rolling Tube (2x per revolution):
   * Fired at the exact collision frame when the steel ball strikes either glass end-cap.
   */
  public triggerRollingTube(impactSpeed = 0.45): void {
    if (!this.isMechanismActive() || !this.channels.rolling) return;

    const vel = Math.min(1.15, Math.max(0.28, impactSpeed / 0.62));
    this.mechPulse.rolling = Math.max(this.mechPulse.rolling, Math.min(1, vel * 0.88));

    if (!this.canPlayAudio() || !this.ctx || !this.panRolling) return;
    const now = this.ctx.currentTime;

    const glassTap = (offset: number, amp: number, pitchShift: number) => {
      if (!this.ctx || !this.panRolling) return;
      const t = now + offset;

      // Crisp borosilicate glass click attack
      this.playNoiseBurst(this.panRolling, t, 0.012, 6200 * pitchShift, 2.8, 0.085 * amp);

      // High-Q glassy bell partials calibrated to measured upper device peaks
      const modes = [
        { freq: 2880 * pitchShift, gain: 0.135, decay: 0.16 },
        { freq: 4920 * pitchShift, gain: 0.092, decay: 0.10 },
        { freq: 7840 * pitchShift, gain: 0.052, decay: 0.06 },
        { freq: 12800 * pitchShift, gain: 0.022, decay: 0.032 },
      ];

      for (const m of modes) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = m.freq;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(m.gain * amp, t + 0.0012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + m.decay);
        osc.connect(g);
        g.connect(this.panRolling);
        osc.start(t);
        osc.stop(t + m.decay + 0.02);
      }
    };

    const basePitch = 0.985 + Math.random() * 0.03;
    // Main glass impact + subtle physical micro-rebound matching visual 0.22 restitution
    glassTap(0, vel, basePitch);
    glassTap(0.056, vel * 0.3, basePitch * 1.018);
  }

  /**
   * Bottom-Right Ratcheted Bells (9x per revolution):
   * Fired at the exact frame the spring-wire striker drops off a star-ratchet tooth
   * and lands on the valley floor.
   */
  public triggerRatchetBell(impactSpeed = 8.0): void {
    if (!this.isMechanismActive() || !this.channels.ratchet) return;

    const vel = Math.min(1.15, Math.max(0.32, impactSpeed / 12.0));
    this.mechPulse.ratchet = Math.max(this.mechPulse.ratchet, Math.min(1, vel * 0.85));

    if (!this.canPlayAudio() || !this.ctx || !this.panRatchet) return;
    const now = this.ctx.currentTime;

    // 1. Crisp mechanical tooth-drop snap/clack (wire striking PLA ratchet valley)
    this.playNoiseBurst(this.panRatchet, now, 0.015, 1950, 2.2, 0.11 * vel);

    const clickOsc = this.ctx.createOscillator();
    const clickGain = this.ctx.createGain();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(1520, now);
    clickOsc.frequency.exponentialRampToValueAtTime(340, now + 0.014);
    clickGain.gain.setValueAtTime(0.068 * vel, now);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
    clickOsc.connect(clickGain);
    clickGain.connect(this.panRatchet);
    clickOsc.start(now);
    clickOsc.stop(now + 0.025);

    // 2. Three small bouncing metal bells jingling on impact
    const bellFreqs = [3520, 4480, 7840];
    bellFreqs.forEach((f, idx) => {
      if (!this.ctx || !this.panRatchet) return;
      const t = now + idx * 0.013;
      const freq = f * (0.985 + Math.random() * 0.03);

      this.playNoiseBurst(this.panRatchet, t, 0.008, 6800, 3.2, 0.024 * vel);

      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const decay = 0.12 + idx * 0.018;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.046 * vel, t + 0.0016);
      g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
      osc.connect(g);
      g.connect(this.panRatchet);
      osc.start(t);
      osc.stop(t + decay + 0.02);
    });
  }

  public getCurrentSmoothRpm(): number {
    return this.currentSmoothRpm;
  }

  /**
   * Returns isolated real-time instantaneous audio peak and RMS (0..1) for a single
   * mechanism channel, combining live AnalyserNode audio with a sub-frame transient
   * peak latch so fast metallic clicks are never dropped between animation frames.
   */
  public getMechanismLevel(id: MechanismId): { peak: number; rms: number } {
    const pulse = this.mechPulse[id];
    // Rapidly release latched transient so subsequent frames follow true AnalyserNode decay
    this.mechPulse[id] = pulse > 0.005 ? pulse * 0.42 : 0;

    const an = this.mechAnalysers[id];
    if (!an || !this.ctx || this.ctx.state !== 'running') {
      return { peak: pulse, rms: pulse * 0.45 };
    }
    const buf = this.mechBuffers[id];
    an.getFloatTimeDomainData(buf);
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < buf.length; i++) {
      const a = Math.abs(buf[i]);
      if (a > peak) peak = a;
      sumSq += a * a;
    }
    const rms = Math.sqrt(sumSq / buf.length);
    return { peak: Math.max(peak, pulse * 0.45), rms };
  }

  public getWaveformData(): Float32Array {
    if (this.analyser && (this.isRunning || this.currentSmoothRpm > 0.04)) {
      this.analyser.getFloatTimeDomainData(this.waveformBuffer);
      return this.waveformBuffer;
    }
    this.waveformBuffer.fill(0);
    return this.waveformBuffer;
  }

  public dispose(): void {
    const stopNode = (n: AudioScheduledSourceNode | null) => {
      if (!n) return;
      try {
        n.stop();
        n.disconnect();
      } catch {
        // already stopped
      }
    };
    stopNode(this.motorOsc1);
    stopNode(this.motorOsc2);
    stopNode(this.gearNoiseSrc);
    stopNode(this.rollNoiseSrc);
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
