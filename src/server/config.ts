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
  /** Public address of the app, when a proxy hides it. */
  get appUrl() {
    return process.env.APP_URL || null;
  },
  get googleApiKey() {
    return process.env.GOOGLE_API_KEY || null;
  },
  get googleClient() {
    const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = process.env;
    return id && secret ? { id, secret } : null;
  },
  /** Encrypts stored Google tokens. */
  get tokenSecret() {
    return process.env.TOKEN_SECRET || null;
  },
  /** Google's addresses. The tests put their own server here. */
  get googleApiUrl() {
    return process.env.GOOGLE_API_URL || 'https://www.googleapis.com';
  },
  get googleTokenUrl() {
    return process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com';
  },
  get googleSignInUrl() {
    return process.env.GOOGLE_SIGN_IN_URL || 'https://accounts.google.com';
  },
  /** Milliseconds before the first repeat of a failed request to Google. */
  get googleRetryDelay() {
    return positiveInteger('GOOGLE_RETRY_DELAY', 500);
  },
};
