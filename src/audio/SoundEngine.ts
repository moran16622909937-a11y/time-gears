export type SoundMode = 'real' | 'synth';
export type MechanismId = 'stirring' | 'striking' | 'rolling' | 'ratchet';

export interface ChannelState {
  stirring: boolean;
  striking: boolean;
  rolling: boolean;
  ratchet: boolean;
}

export class TimeGearsSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private waveformBuffer: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(256 * 4));

  // Real audio buffer mode
  private realBuffer: AudioBuffer | null = null;
  private realSource: AudioBufferSourceNode | null = null;
  private realGain: GainNode | null = null;
  private realLoading = false;

  // Synth continuous motor/stirring state
  private stirringTimer = 0;
  private motorOsc: OscillatorNode | null = null;
  private motorGain: GainNode | null = null;

  private mode: SoundMode = 'real';
  private isRunning = false;
  private rpm = 8;
  private volume = 0.78;
  private channels: ChannelState = {
    stirring: true,
    striking: true,
    rolling: true,
    ratchet: true,
  };

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.78;
      this.waveformBuffer = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));

      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.realGain = this.ctx.createGain();
      this.realGain.gain.value = 0;
      this.realGain.connect(this.masterGain);

      // Subtle stepper motor mechanical hum for synth mode
      this.motorOsc = this.ctx.createOscillator();
      this.motorOsc.type = 'triangle';
      this.motorOsc.frequency.value = 110;
      const motorFilter = this.ctx.createBiquadFilter();
      motorFilter.type = 'lowpass';
      motorFilter.frequency.value = 260;
      this.motorGain = this.ctx.createGain();
      this.motorGain.gain.value = 0;
      this.motorOsc.connect(motorFilter);
      motorFilter.connect(this.motorGain);
      this.motorGain.connect(this.masterGain);
      this.motorOsc.start();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public async preloadRealAudio(): Promise<void> {
    if (this.realBuffer || this.realLoading) return;
    this.realLoading = true;
    try {
      const ctx = this.ensureContext();
      const res = await fetch('/audio/time_gears_real.mp3');
      if (!res.ok) throw new Error('Audio fetch failed');
      const arr = await res.arrayBuffer();
      this.realBuffer = await ctx.decodeAudioData(arr);
      if (this.isRunning && this.mode === 'real') {
        this.startRealLoop();
      }
    } catch (e) {
      console.warn('Could not load real audio track, falling back to synth mode.', e);
    } finally {
      this.realLoading = false;
    }
  }

  private startRealLoop(): void {
    if (!this.ctx || !this.realBuffer || !this.realGain) return;
    this.stopRealLoop(false);

    const src = this.ctx.createBufferSource();
    src.buffer = this.realBuffer;
    src.loop = true;
    src.playbackRate.value = this.rpmToRate(this.rpm);
    src.connect(this.realGain);
    src.start(0);
    this.realSource = src;

    const now = this.ctx.currentTime;
    this.realGain.gain.cancelScheduledValues(now);
    this.realGain.gain.setTargetAtTime(1.0, now, 0.08);
  }

  private stopRealLoop(fade = true): void {
    if (!this.ctx || !this.realGain) return;
    const now = this.ctx.currentTime;
    if (fade) {
      this.realGain.gain.cancelScheduledValues(now);
      this.realGain.gain.setTargetAtTime(0.0, now, 0.06);
      const oldSrc = this.realSource;
      this.realSource = null;
      if (oldSrc) {
        setTimeout(() => {
          try {
            oldSrc.stop();
            oldSrc.disconnect();
          } catch {
            // already stopped
          }
        }, 220);
      }
    } else if (this.realSource) {
      try {
        this.realSource.stop();
        this.realSource.disconnect();
      } catch {
        // ignore
      }
      this.realSource = null;
    }
  }

  private rpmToRate(rpm: number): number {
    // Map 2..15 RPM smoothly to 0.50x..1.65x around nominal ~8.5 RPM = 1.0x
    const t = (rpm - 2) / 13;
    return 0.5 + t * 1.15;
  }

  public setRunning(running: boolean): void {
    this.isRunning = running;
    if (running) {
      this.ensureContext();
      if (this.mode === 'real') {
        if (this.realBuffer) {
          this.startRealLoop();
        } else {
          void this.preloadRealAudio();
        }
      }
    } else {
      this.stopRealLoop(true);
    }
    this.updateMotorHum();
  }

  public setMode(mode: SoundMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (this.isRunning) {
      this.ensureContext();
      if (mode === 'real') {
        if (this.realBuffer) {
          this.startRealLoop();
        } else {
          void this.preloadRealAudio();
        }
      } else {
        this.stopRealLoop(true);
      }
    }
    this.updateMotorHum();
  }

  public setRpm(rpm: number): void {
    this.rpm = Math.max(2, Math.min(15, rpm));
    if (this.realSource && this.ctx) {
      this.realSource.playbackRate.setTargetAtTime(this.rpmToRate(this.rpm), this.ctx.currentTime, 0.06);
    }
    this.updateMotorHum();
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

  private updateMotorHum(): void {
    if (!this.ctx || !this.motorGain || !this.motorOsc) return;
    const now = this.ctx.currentTime;
    if (this.isRunning && this.mode === 'synth') {
      const freq = 58 + (this.rpm / 15) * 95;
      this.motorOsc.frequency.setTargetAtTime(freq, now, 0.05);
      this.motorGain.gain.setTargetAtTime(0.018, now, 0.08);
    } else {
      this.motorGain.gain.setTargetAtTime(0, now, 0.06);
    }
  }

  // Called every animation frame for continuous stirring bells texture
  public step(dt: number): void {
    if (!this.isRunning || this.mode !== 'synth' || !this.channels.stirring || !this.ctx || !this.masterGain) {
      return;
    }
    const speedFactor = this.rpm / 8;
    this.stirringTimer += dt * speedFactor;
    // Emit tiny crystalline bell agitation grains at irregular organic intervals
    const interval = 0.055 + Math.random() * 0.065;
    if (this.stirringTimer >= interval) {
      this.stirringTimer = 0;
      this.triggerStirringGrain(0.45 + 0.45 * Math.min(1, speedFactor));
    }
  }

  private triggerStirringGrain(intensity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    // Small metal brass/steel bell partials
    const base = 2700 + Math.random() * 2400;
    osc.type = 'sine';
    osc.frequency.value = base;
    osc2.type = 'sine';
    osc2.frequency.value = base * (1.41 + Math.random() * 0.25);

    const amp = (0.014 + Math.random() * 0.022) * intensity;
    const dur = 0.09 + Math.random() * 0.14;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(gain);
    osc2.connect(gain);
    gain.connect(this.masterGain);

    osc.start(now);
    osc2.start(now);
    osc.stop(now + dur + 0.02);
    osc2.stop(now + dur + 0.02);
  }

  // 1x per revolution: Top-right rotating arm metal ring hits bottom metal plate
  public triggerStrikingPlate(): void {
    if (!this.isRunning || this.mode !== 'synth' || !this.channels.striking) return;
    const ctx = this.ensureContext();
    if (!this.masterGain) return;

    const now = ctx.currentTime;
    const vel = 0.65 + (this.rpm / 15) * 0.35;
    const partials = [
      { freq: 587, gain: 0.22, decay: 1.55 },
      { freq: 1126, gain: 0.16, decay: 1.15 },
      { freq: 1842, gain: 0.11, decay: 0.78 },
      { freq: 2790, gain: 0.07, decay: 0.45 },
      { freq: 4120, gain: 0.04, decay: 0.22 },
    ];

    for (const p of partials) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = p.freq;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(p.gain * vel, now + 0.0025);
      g.gain.exponentialRampToValueAtTime(0.0001, now + p.decay);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + p.decay + 0.03);
    }
  }

  // 2x per revolution: Steel ball slides down glass tube and taps glass cap
  public triggerRollingTube(): void {
    if (!this.isRunning || this.mode !== 'synth' || !this.channels.rolling) return;
    const ctx = this.ensureContext();
    if (!this.masterGain) return;

    const now = ctx.currentTime;
    const tap = (offset: number, amp: number, pitchShift: number) => {
      const t = now + offset;
      const freqs = [2980 * pitchShift, 4860 * pitchShift, 6420 * pitchShift];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = f;
        const a = amp * (idx === 0 ? 0.16 : idx === 1 ? 0.10 : 0.05);
        const d = idx === 0 ? 0.22 : 0.12;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(a, t + 0.0015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        osc.connect(g);
        g.connect(this.masterGain!);
        osc.start(t);
        osc.stop(t + d + 0.02);
      });
    };

    // Main glass impact + realistic tiny secondary bounce
    tap(0, 1.0, 1.0);
    tap(0.068, 0.34, 1.02);
  }

  // 8x per revolution: Star ratchet lifts and releases 3-bell cluster
  public triggerRatchetBell(): void {
    if (!this.isRunning || this.mode !== 'synth' || !this.channels.ratchet) return;
    const ctx = this.ensureContext();
    if (!this.masterGain) return;

    const now = ctx.currentTime;

    // 1. Crisp mechanical ratchet release tick
    const clickOsc = ctx.createOscillator();
    const clickGain = ctx.createGain();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(1400, now);
    clickOsc.frequency.exponentialRampToValueAtTime(220, now + 0.018);
    clickGain.gain.setValueAtTime(0.075, now);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
    clickOsc.connect(clickGain);
    clickGain.connect(this.masterGain);
    clickOsc.start(now);
    clickOsc.stop(now + 0.03);

    // 2. Three small bouncing bells chime
    const bellFreqs = [3420, 4680, 5890];
    bellFreqs.forEach((f, idx) => {
      const t = now + idx * 0.012;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f + (Math.random() - 0.5) * 90;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.055, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t);
      osc.stop(t + 0.18);
    });
  }

  public getWaveformData(): Float32Array {
    if (this.analyser && this.isRunning) {
      this.analyser.getFloatTimeDomainData(this.waveformBuffer);
      return this.waveformBuffer;
    }
    this.waveformBuffer.fill(0);
    return this.waveformBuffer;
  }

  public dispose(): void {
    this.stopRealLoop(false);
    if (this.motorOsc) {
      try {
        this.motorOsc.stop();
      } catch {
        // ignore
      }
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
