import React, { useEffect, useRef } from 'react';
import type { MechanismId, TimeGearsSoundEngine } from '../audio/SoundEngine';

interface LiveWaveformProps {
  mechanism: MechanismId;
  soundEngine: TimeGearsSoundEngine;
  label: string;
}

// Fixed 9.0-second real-time scrolling window (360 samples at 40 Hz -> 25ms per column)
// Using a fixed real-time clock means changing the speed slider visibly compresses or
// stretches peak spacing and dynamically scales amplitude in real time.
const SAMPLE_RATE_HZ = 40;
const WINDOW_SECONDS = 9;
const HISTORY_LEN = SAMPLE_RATE_HZ * WINDOW_SECONDS; // 360 columns
const SAMPLE_INTERVAL = 1 / SAMPLE_RATE_HZ;

const MECHANISM_GAIN: Record<MechanismId, number> = {
  stirring: 3.3,
  rolling: 2.35,
  striking: 1.85,
  ratchet: 2.45,
};

export const LiveWaveform: React.FC<LiveWaveformProps> = ({
  mechanism,
  soundEngine,
  label,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Ring buffers storing upper & lower envelope amplitudes (0..1)
    const upperBuf = new Float32Array(HISTORY_LEN);
    const lowerBuf = new Float32Array(HISTORY_LEN);
    let writeIdx = 0;

    let cssW = 300;
    let cssH = 112;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        cssW = rect.width;
        cssH = rect.height;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let rafId = 0;
    let lastTime = performance.now();
    let accum = 0;
    let bucketPeak = 0;
    let bucketRms = 0;

    const gain = MECHANISM_GAIN[mechanism];

    const draw = () => {
      ctx.save();
      ctx.scale(dpr, dpr);

      const w = cssW;
      const h = cssH;
      const midY = Math.round(h * 0.5) + 0.5;
      const maxAmp = h * 0.44;

      // Pure white background
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);

      // Two subtle vertical dashed grid lines at 1/3 (-6s) and 2/3 (-3s), matching Figma Slide 4:3 - 8
      ctx.save();
      ctx.strokeStyle = '#c8c8c8';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      const x1 = Math.round(w / 3) + 0.5;
      const x2 = Math.round((w * 2) / 3) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x1, 0);
      ctx.lineTo(x1, h - 1);
      ctx.moveTo(x2, 0);
      ctx.lineTo(x2, h - 1);
      ctx.stroke();
      ctx.restore();

      // Solid black horizontal center zero-line
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.stroke();

      // Live scrolling solid black symmetric waveform (oldest on left -> newest Live on right)
      ctx.fillStyle = '#000000';
      const stepX = w / (HISTORY_LEN - 1);

      ctx.beginPath();
      // Upper contour left -> right
      for (let i = 0; i < HISTORY_LEN; i++) {
        const idx = (writeIdx + i) % HISTORY_LEN;
        const x = i * stepX;
        const y = midY - upperBuf[idx] * maxAmp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      // Lower contour right -> left
      for (let i = HISTORY_LEN - 1; i >= 0; i--) {
        const idx = (writeIdx + i) % HISTORY_LEN;
        const x = i * stepX;
        const y = midY + lowerBuf[idx] * maxAmp;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();

      // Crisp 1px vertical spike accents for sharp single-sample metallic/glass transients
      ctx.lineWidth = Math.max(1, stepX * 0.9);
      ctx.beginPath();
      for (let i = 0; i < HISTORY_LEN; i++) {
        const idx = (writeIdx + i) % HISTORY_LEN;
        const up = upperBuf[idx];
        const dn = lowerBuf[idx];
        if (up > 0.012 || dn > 0.012) {
          const x = i * stepX;
          ctx.moveTo(x, midY - up * maxAmp);
          ctx.lineTo(x, midY + dn * maxAmp);
        }
      }
      ctx.stroke();

      // Crisp bottom axis baseline matching Figma Slide 4:3 - 8
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h - 0.5);
      ctx.lineTo(w, h - 0.5);
      ctx.stroke();

      ctx.restore();
    };

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.08, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      // Sample isolated live channel amplitude every animation frame so fast peaks are captured
      const { peak, rms } = soundEngine.getMechanismLevel(mechanism);
      if (peak > bucketPeak) bucketPeak = peak;
      if (rms > bucketRms) bucketRms = rms;

      accum += dt;
      while (accum >= SAMPLE_INTERVAL) {
        accum -= SAMPLE_INTERVAL;

        // Blend instantaneous peak + RMS for rich graphic silhouette (sharp spikes + smooth tails)
        const raw = bucketPeak * 0.86 + bucketRms * 0.55;
        const shaped = raw > 0.0025 ? Math.tanh(raw * gain) * 0.95 : 0;

        // Slight organic upper/lower needle asymmetry matching acoustic recordings
        const asym = shaped > 0.02 ? 0.9 + ((writeIdx * 37) % 19) * 0.01 : 1;
        upperBuf[writeIdx] = Math.min(0.98, shaped * asym);
        lowerBuf[writeIdx] = Math.min(0.98, shaped * (2 - asym));

        writeIdx = (writeIdx + 1) % HISTORY_LEN;
        bucketPeak = 0;
        bucketRms = 0;
      }

      draw();
    };

    draw();
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [mechanism, soundEngine]);

  return (
    <canvas
      ref={canvasRef}
      className="s8-wave-canvas"
      aria-label={`${label} live waveform`}
    />
  );
};
