import path from 'node:path';

/** Settings come from the environment and are read on use, so tests can change them. */

function positiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export const config = {
  get dataDir() {
    return path.resolve(/* turbopackIgnore: true */ process.env.DATA_DIR || 'data');
  },
  get maxUploadBytes() {
    return positiveInteger('MAX_UPLOAD_MB', 4096) * 1024 * 1024;
  },
  /** Files prepared at the same time. FFmpeg itself uses several threads. */
  get mediaConcurrency() {
    return positiveInteger('MEDIA_CONCURRENCY', 2);
  },
  get ffmpegPath() {
    return process.env.FFMPEG_PATH || null;
  },
  get ffprobePath() {
    return process.env.FFPROBE_PATH || null;
  },
  /** Browser tabs drawing frames side by side. Null lets Remotion choose. */
  get renderConcurrency() {
    return process.env.RENDER_CONCURRENCY ? positiveInteger('RENDER_CONCURRENCY', 1) : null;
  },
  /** Null makes Remotion download its own Chrome Headless Shell. */
  get renderBrowser() {
    return process.env.RENDER_BROWSER_EXECUTABLE || null;
  },
  get remotionLicenseKey() {
    return process.env.REMOTION_LICENSE_KEY || null;
  },
};
