import React, { useCallback, useRef } from 'react';

interface SpeedSliderProps {
  /** Normalized speed 0..1 */
  value: number;
  onChange: (nextValue: number) => void;
}

/**
 * Minimalist solid-fill pill speed slider:
 * - Light neutral gray rounded track (#EAEAEA)
 * - Solid black filled progress bar (#000000) with matching rounded corners
 * - Crisp white vertical indicator line inset near the right edge of the black fill
 */
export const SpeedSlider: React.FC<SpeedSliderProps> = ({ value, onChange }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  // Minimum black pill width at value = 0 so the white indicator remains cleanly framed
  const MIN_FILL_PX = 28;
  const TICK_OFFSET_FROM_RIGHT = 13; // Center of 3px tick inset ~11.5px from right edge

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const usableWidth = Math.max(1, rect.width - MIN_FILL_PX);
      const tickZeroX = MIN_FILL_PX - TICK_OFFSET_FROM_RIGHT;
      const raw = (clientX - rect.left - tickZeroX) / usableWidth;
      const clamped = Math.max(0, Math.min(1, raw));
      onChange(clamped);
    },
    [onChange]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromClientX(e.clientX);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = 0.05;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      onChange(Math.min(1, value + step));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      onChange(Math.max(0, value - step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(1);
    }
  };

  return (
    <div
      ref={trackRef}
      className="s8-slider-hit"
      role="slider"
      tabIndex={0}
      aria-label="Rotation speed control"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
    >
      <div className="s8-slider-track">
        <div
          className="s8-slider-fill"
          style={{
            width: `calc(${MIN_FILL_PX}px + ${value} * (100% - ${MIN_FILL_PX}px))`,
          }}
        >
          <span className="s8-slider-tick" />
        </div>
      </div>
    </div>
  );
};
