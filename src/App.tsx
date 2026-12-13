import React, { useEffect, useMemo, useState } from 'react';
import { TimeGearsSoundEngine } from './audio/SoundEngine';
import { TimeGearsViewport } from './components/TimeGearsViewport';
import { SpeedSlider } from './components/SpeedSlider';

const LEFT_MECHANISMS = [
  {
    title: 'Stirring Bells',
    description:
      'Continuous sound produced by three stirring rods agitating the internal bells.',
    waveform: '/images/figma/wave_stirring.png',
  },
  {
    title: 'Rolling Tube',
    description:
      'The metal balls inside collide with the glass tube as it rotates, moving up and down under gravity to produce sound',
    waveform: '/images/figma/wave_rolling.png',
  },
];

const RIGHT_MECHANISMS = [
  {
    title: 'Striking Plate',
    description:
      'Sound is produced when the metal ring attached to the rotating arm strikes the metal plate at the bottom.',
    waveform: '/images/figma/wave_striking.png',
  },
  {
    title: 'Ratcheted Bells',
    description:
      'Sound is produced as the ratchet mechanism drives several small bells to bounce up and down.',
    waveform: '/images/figma/wave_ratchet.png',
  },
];

export default function App() {
  const soundEngine = useMemo(() => new TimeGearsSoundEngine(), []);
  // Normalized bottom slider position: 0 (stopped, leftmost as in Figma) -> 1 (15 RPM)
  const [speedNorm, setSpeedNorm] = useState(0);

  // Map 0 -> 0 RPM (stopped); >0 -> 2..15 RPM matching Arduino map(potValue, 0, 1023, 2, 15)
  const rpm = speedNorm <= 0.005 ? 0 : 2 + speedNorm * 13;

  useEffect(() => {
    return () => {
      soundEngine.dispose();
    };
  }, [soundEngine]);

  const handleSpeedChange = (next: number) => {
    setSpeedNorm(next);
    if (next <= 0.005) {
      soundEngine.setRpm(0);
      soundEngine.setRunning(false);
    } else {
      const targetRpm = 2 + next * 13;
      soundEngine.unlock();
      soundEngine.setRpm(targetRpm);
      soundEngine.setRunning(true);
    }
  };

  return (
    <main className="s8-page">
      {/* FIXED HEADER (matching Slide 4:3 - 8 top center) */}
      <header className="s8-header">
        <h1 className="s8-title-bold">Sound System</h1>
        <p className="s8-title-regular">Time Gears</p>
      </header>

      {/* FIXED 3-COLUMN STAGE: LEFT TEXT/WAVEFORMS | INTERACTIVE 3D | RIGHT TEXT/WAVEFORMS */}
      <section className="s8-stage">
        <div className="s8-col s8-col-left">
          {LEFT_MECHANISMS.map((m) => (
            <article key={m.title} className="s8-mech">
              <h2 className="s8-mech-title">{m.title}</h2>
              <p className="s8-mech-desc">{m.description}</p>
              <div className="s8-wave-wrap">
                <img src={m.waveform} alt={`${m.title} waveform`} className="s8-wave-img" />
                <div className="s8-rev-axis">
                  <span>Start</span>
                  <span>1st Rev</span>
                  <span>2nd Rev</span>
                  <span>3rd Rev</span>
                </div>
              </div>
            </article>
          ))}
        </div>

        <div className="s8-center-3d">
          <TimeGearsViewport rpm={rpm} soundEngine={soundEngine} />
        </div>

        <div className="s8-col s8-col-right">
          {RIGHT_MECHANISMS.map((m) => (
            <article key={m.title} className="s8-mech">
              <h2 className="s8-mech-title">{m.title}</h2>
              <p className="s8-mech-desc">{m.description}</p>
              <div className="s8-wave-wrap">
                <img src={m.waveform} alt={`${m.title} waveform`} className="s8-wave-img" />
                <div className="s8-rev-axis">
                  <span>Start</span>
                  <span>1st Rev</span>
                  <span>2nd Rev</span>
                  <span>3rd Rev</span>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* BOTTOM SPEED SLIDER (exact Figma Slide 4:3 - 8 control) */}
      <footer className="s8-footer">
        <SpeedSlider value={speedNorm} onChange={handleSpeedChange} />
      </footer>
    </main>
  );
}
