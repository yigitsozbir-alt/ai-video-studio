import type { config as server } from '../../../server/config.ts';

/** The settings in a browser. Nobody has to set anything there. */
export const config = {
  dataDir: '/data',
  // The browser says itself when it has no room left.
  maxUploadBytes: Number.POSITIVE_INFINITY,
  mediaConcurrency: 1,
  modelDir: '/data/models',
  transcriber: null,
  claudeModel: 'claude',
  claudeEffort: 'high',
  claudeConcurrency: 2,
  claudePictures: 300,
  editConcurrency: 1,
  renderConcurrency: 1,
  renderBrowser: null,
  // For people and small teams Remotion is free: https://remotion.dev/license
  remotionLicenseKey: 'free-license',
  appUrl: null,
} satisfies Partial<typeof server>;
