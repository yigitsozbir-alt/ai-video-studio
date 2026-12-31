/** What the app needs of Node's `os`. */
export const availableParallelism = (): number => navigator.hardwareConcurrency || 2;

/** Browsers do not say it. This much makes the app draw one part after another. */
const totalmem = (): number => 2 * 2 ** 30;

const os = { availableParallelism, totalmem };
export default os;
