import React, { useCallback, useRef } from 'react';

interface SpeedSliderProps {
  /** Normalized speed 0..1 */
  value: number;
  onChange: (nextValue: number) => void;
}

/**
 * Exact visual implementation of Figma Slide 4:3 - 8 bottom slider:
 * - Track (4114:83): 528x13px, 1px solid #000, radius 15.5px, white fill
 * - Thumb (4114:84): 69x31px, #BFBFBF fill, 1px solid #000, radius 15.5px
 * - 6 grip lines (4114:86..91): 1x13px #D9D9D9 spaced 6px apart
 */
export const SpeedSlider: React.FC<SpeedSliderProps> = ({ value, onChange }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const THUMB_W = 69;

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const usableWidth = Math.max(1, rect.width - THUMB_W);
      const raw = (clientX - rect.left - THUMB_W / 2) / usableWidth;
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
      <div className="s8-slider-track" />
      <div
        className="s8-slider-thumb"
        style={{
          left: `calc(${value} * (100% - 69px))`,
        }}
      >
        <span className="s8-thumb-groove" />
        <span className="s8-thumb-groove" />
        <span className="s8-thumb-groove" />
        <span className="s8-thumb-groove" />
        <span className="s8-thumb-groove" />
        <span className="s8-thumb-groove" />
      </div>
    </div>
  );
};
