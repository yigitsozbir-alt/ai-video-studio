import type { config as server } from '../../../server/config.ts';
import { ROOT } from '../../../site/protocol.ts';
import { isInClaude } from '../../capability.ts';
import { useModel } from '../../site/model.ts';

/** The settings in a browser. Nobody has to set anything there. */
export const config = {
  dataDir: '/data',
  // The browser says itself when it has no room left.
  maxUploadBytes: Number.POSITIVE_INFINITY,
  mediaConcurrency: 1,
  modelDir: '/data/models',
  transcriber: null,
  /** Not a name, but what the site knows a model by. Claude’s app chooses itself. */
  get claudeModel() {
    return useModel.getState().model;
  },
  claudeEffort: 'high',
  /** Claude’s app answers two questions at a time. */
  get claudeConcurrency() {
    return isInClaude() ? 2 : 4;
  },
  claudePictures: 300,
  editConcurrency: 1,
  renderConcurrency: 1,
  renderBrowser: null,
  // For people and small teams Remotion is free: https://remotion.dev/license
  remotionLicenseKey: 'free-license',
  appUrl: null,
  /** The site asks Google, because Google does not answer pages. */
  get googleApiUrl() {
    return new URL(ROOT, document.baseURI).href;
  },
  googleRetryDelay: 500,
} satisfies Partial<typeof server>;
