import { fetchModels, type ModelName } from '../src/analysis/models.ts';
import { config } from '../src/server/config.ts';

/** Fetches the speech models ahead of time, so the first project does not have to wait for them. */

const { transcriber, modelDir } = config;
if (transcriber === null) {
  console.info('SPEECH_MODEL is off, there is nothing to fetch.');
} else {
  const names: ModelName[] = ['events', 'words', `whisper-${transcriber}`];
  let last = -1;
  await fetchModels(names, {
    directory: modelDir,
    signal: new AbortController().signal,
    onProgress: (fraction) => {
      const percent = Math.floor(fraction * 20) * 5;
      if (percent !== last) console.info(`Speech models: ${percent}%`);
      last = percent;
    },
  });
  console.info(`Speech models are in ${modelDir}`);
}
