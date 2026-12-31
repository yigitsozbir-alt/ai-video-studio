import type * as server from '../../../analysis/models.ts';

export type { ModelName, ModelOptions, ModelSource } from '../../../analysis/models.ts';

export class ModelError extends Error {}

/** There is nothing here yet that listens to what is said, see config.ts. */
export const fetchModels: typeof server.fetchModels = async () => {
  throw new ModelError('Konuşmalar bu cihazda yazıya dökülemiyor.');
};
