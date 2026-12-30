/** All timeline positions are whole frames at the project frame rate. */

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * How many whole frames a source of `seconds` can supply at `fps`.
 * The small epsilon absorbs durations such as 7.9999996 reported by ffprobe.
 */
export function sourceFrameCount(seconds: number, fps: number): number {
  return Math.max(1, Math.floor(seconds * fps + 0.01));
}

/** 00:12:08 (mm:ss:ff), with an hour field once it is needed. */
export function formatTimecode(frame: number, fps: number): string {
  const safeFrame = Number.isFinite(frame) ? Math.max(0, Math.round(frame)) : 0;
  const totalSeconds = Math.floor(safeFrame / fps);
  const parts = [Math.floor(totalSeconds / 60) % 60, totalSeconds % 60, safeFrame % fps];
  const hours = Math.floor(totalSeconds / 3600);
  const text = parts.map((part) => String(part).padStart(2, '0')).join(':');
  return hours > 0 ? `${hours}:${text}` : text;
}

/** 0:08, 1:02:30 */
export function formatDuration(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}
