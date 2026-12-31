import { briefSchema, type Brief } from '@/core/edit';

/** Remembers a wish while it is being written, so that a reload does not lose it. */

const keyOf = (projectId: string) => `wish:${projectId}`;

export function keepDraft(projectId: string, wish: Brief): void {
  try {
    if (wish.request.trim() === '') localStorage.removeItem(keyOf(projectId));
    else localStorage.setItem(keyOf(projectId), JSON.stringify(wish));
  } catch {
    // Storage may be full or not allowed. The wish is still on the page.
  }
}

export function readDraft(projectId: string): Brief | null {
  try {
    return briefSchema.safeParse(JSON.parse(localStorage.getItem(keyOf(projectId)) ?? 'null')).data ?? null;
  } catch {
    return null;
  }
}
