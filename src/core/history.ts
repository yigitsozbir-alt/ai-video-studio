import { isSameJson } from './equal.ts';

/** Undo history over immutable snapshots. */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
}

const LIMIT = 200;

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

/** A change that comes out the same, such as a slider that is moved and put back, is no step. */
export function commit<T>(history: History<T>, next: T): History<T> {
  if (isSameJson(next, history.present)) return history;
  return { past: [...history.past, history.present].slice(-LIMIT), present: next, future: [] };
}

export function undo<T>(history: History<T>): History<T> {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] };
}

export function redo<T>(history: History<T>): History<T> {
  const next = history.future[0];
  if (next === undefined) return history;
  return { past: [...history.past, history.present], present: next, future: history.future.slice(1) };
}

/** Rewrites every snapshot, for changes that undo must not bring back. */
export function rewrite<T>(history: History<T>, change: (snapshot: T) => T): History<T> {
  return { past: history.past.map(change), present: change(history.present), future: history.future.map(change) };
}
