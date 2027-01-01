import { create } from 'zustand';
import { BEST, THRIFTY } from '../../site/protocol.ts';

/** Which of the two models of the site makes the films of this device. */

export type Model = typeof BEST | typeof THRIFTY;

const KNOWN = 'ai-video-studio:model';

function remembered(): Model {
  try {
    return localStorage.getItem(KNOWN) === THRIFTY ? THRIFTY : BEST;
  } catch {
    return BEST;
  }
}

export const useModel = create<{ model: Model }>(() => ({ model: remembered() }));

export function chooseModel(model: Model): void {
  useModel.setState({ model });
  try {
    localStorage.setItem(KNOWN, model);
  } catch {
    // Then it counts until the page is closed.
  }
}
