import path from 'node:path';
import { TRANSCRIBERS, type Transcriber } from '../core/analysis.ts';
import { EFFORTS, type Effort } from '../core/edit.ts';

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
  /** Folder of the open models that listen to footage. */
  get modelDir() {
    return path.resolve(/* turbopackIgnore: true */ process.env.MODEL_DIR || path.join(config.dataDir, 'models'));
  },
  /** Which size of Whisper writes down speech. Null leaves the sound of footage unheard. */
  get transcriber(): Transcriber | null {
    const wanted = process.env.SPEECH_MODEL || 'turbo';
    if (wanted === 'off') return null;
    return TRANSCRIBERS.find((name) => name === wanted) ?? 'turbo';
  },
  /** The model that watches the footage and makes the edit. Its key is read by the client of the API itself. */
  get claudeModel() {
    return process.env.AI_MODEL || 'claude-opus-5-6';
  },
  get claudeEffort(): Effort {
    return EFFORTS.find((effort) => effort === process.env.AI_EFFORT) ?? 'high';
  },
  /** Requests to Claude at the same time, for each edit. */
  get claudeConcurrency() {
    return positiveInteger('AI_CONCURRENCY', 4);
  },
  /** Milliseconds for one answer of Claude. */
  get claudeTimeout() {
    return positiveInteger('AI_TIMEOUT', 600) * 1000;
  },
  /** Pictures of all footage together that Claude watches before it edits. */
  get claudePictures() {
    return positiveInteger('AI_PICTURES', 1000);
  },
  /** Edits at the same time. They mostly wait for Claude. */
  get editConcurrency() {
    return positiveInteger('EDIT_CONCURRENCY', 2);
  },
  /** Browsers that draw a video side by side. Null means as many as this computer has room for. */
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
  /** Public address of the app. It is only answered under a name of its own when that is written here. */
  get appUrl(): URL | null {
    const address = process.env.APP_URL ?? '';
    return /^https?:/.test(address) && URL.canParse(address) ? new URL(address) : null;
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
  /** Where a browser gets files that everybody with the link may see. */
  get googleDownloadUrl() {
    return process.env.GOOGLE_DOWNLOAD_URL || 'https://drive.usercontent.google.com';
  },
  /** Where a browser looks at folders that everybody with the link may see. */
  get googleDriveUrl() {
    return process.env.GOOGLE_DRIVE_URL || 'https://drive.google.com';
  },
  /** Milliseconds before the first repeat of a failed request to Google. */
  get googleRetryDelay() {
    return positiveInteger('GOOGLE_RETRY_DELAY', 500);
  },
};
