import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  durationSeconds,
  formatDuration,
  isCarePlanPattern,
  secondsSinceLastFinish,
  type Contraction,
  type ContractionReminderPlan,
} from '../lib/contractions';

type PipState = {
  current: Contraction | null;
  sessionContractions: Contraction[];
  carePlan: ContractionReminderPlan;
};

/**
 * Browser picture-in-picture mini timer (web only; native Olive hides it).
 * Renders the timer into a canvas and shows it through a video element.
 */
export function usePictureInPicture(state: PipState) {
  // The PiP draw loop outlives the render that started it, so it reads live
  // state from this ref instead of the closure (which would go stale after
  // Start/Stop while the window is open).
  const pipStateRef = useRef(state);
  useEffect(() => { pipStateRef.current = state; });
  const [pipOpen, setPipOpen] = useState(false);

  const canUsePip = !Capacitor.isNativePlatform() && !!document.pictureInPictureEnabled;
  const togglePip = async () => {
    if (!canUsePip) return;
    let rafId: number | null = null;
    let video: HTMLVideoElement | null = null;
    const cleanup = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
      setPipOpen(false);
      try { video?.srcObject && (video.srcObject as MediaStream).getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
      video = null;
    };
    try {
      // If we already have a PiP window open, exit
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        return;
      }
      // Create a canvas, render the timer to it, then PiP via a video element
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 120;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      // Live-render the timer into the canvas while PiP is open.
      // Display adapts to the current state so the window is never blank:
      //   - Active contraction: huge MM:SS countdown, rose tint
      //   - Between contractions: "since last" gap (the most important number)
      //   - Saved care-plan reminder: amber background, reminder text
      const draw = () => {
        if (!ctx) return;
        const { current, sessionContractions, carePlan } = pipStateRef.current;
        const inProgress = current && !current.end;
        const carePlanMatch = isCarePlanPattern(sessionContractions, carePlan, Date.now());
        // Background — amber when the saved reminder matches, otherwise dark plum
        ctx.fillStyle = carePlanMatch ? '#3a2410' : '#26382C';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        // Top status row
        ctx.fillStyle = carePlanMatch ? '#fbbf24' : '#E8AD8B';
        ctx.font = '500 14px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(
          carePlanMatch ? 'CARE-PLAN REMINDER' : (inProgress ? 'CONTRACTION' : 'SINCE LAST'),
          20, 28,
        );
        // Big number — different per state
        ctx.fillStyle = carePlanMatch ? '#fef3c7' : '#F5F1E7';
        ctx.font = '64px Fraunces, Georgia, serif';
        ctx.textAlign = 'center';
        let bigText = '0:00';
        if (inProgress) {
          bigText = formatDuration(durationSeconds(current!, Date.now()));
        } else {
          const gap = secondsSinceLastFinish(sessionContractions, Date.now());
          if (gap !== null) bigText = formatDuration(gap);
        }
        ctx.fillText(bigText, canvas.width / 2, 84);
        // Subtitle for the since-last case
        if (!inProgress && !carePlanMatch) {
          const finished = sessionContractions.filter((c) => c.end);
          if (finished.length > 0) {
            ctx.fillStyle = '#B8C5A2';
            ctx.font = '500 11px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`${finished.length} contraction${finished.length === 1 ? '' : 's'} so far`, canvas.width / 2, 105);
          }
        }
        rafId = requestAnimationFrame(draw);
      };
      draw();
      // Create a video from canvas stream
      const stream = canvas.captureStream(30);
      video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      await video.requestPictureInPicture();
      setPipOpen(true);
      // Stop the rAF loop and free the stream once PiP closes.
      video.addEventListener('leavepictureinpicture', cleanup, { once: true });
    } catch {
      cleanup();
    }
  };

  return { canUsePip, pipOpen, togglePip };
}
