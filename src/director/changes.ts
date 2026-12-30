import { z } from 'zod';
import { PLAN_LISTS, type Plan, type PlanList } from './plan.ts';

/** Changes to a plan by the ids of its items, so nobody has to write the whole plan again for one shot. */

const place = {
  before: z.string().optional().describe('Id of the item of the same list that comes right after.'),
  after: z.string().optional().describe('Id of the item of the same list that comes right before.'),
};

export const changeSchema = z.discriminatedUnion('action', [
  z
    .strictObject({
      action: z.literal('set'),
      id: z.string(),
      fields: z.record(z.string(), z.unknown()).describe('Fields with their new values. null removes a field.'),
    })
    .describe('Changes some fields of an item and leaves the others as they are.'),
  z.strictObject({ action: z.literal('remove'), ids: z.array(z.string()).min(1) }),
  z
    .strictObject({
      action: z.literal('insert'),
      list: z.enum(PLAN_LISTS),
      item: z.looseObject({ id: z.string() }).describe('A complete item, as in submit_plan.'),
      ...place,
    })
    .describe('Adds an item. Without a place it goes to the end of the list.'),
  z.strictObject({ action: z.literal('move'), ids: z.array(z.string()).min(1), ...place }).describe('Puts items in another place of their list, in the order given.'),
  z
    .strictObject({
      action: z.literal('plan'),
      fields: z.record(z.string(), z.unknown()),
    })
    .describe('Replaces fields of the plan itself, such as look, captions, format, story or a whole list. null removes a field.'),
]);
export type Change = z.infer<typeof changeSchema>;

type Item = { id: string };
type Draft = Omit<Record<string, unknown>, PlanList> & { [List in PlanList]?: Item[] };

/** The changed plan, still unchecked, and what could not be done. The plan that is given stays as it is. */
export function changePlan(plan: object, changes: readonly Change[]): { plan: unknown; problems: string[] } {
  const draft = structuredClone(plan) as Draft;
  const problems: string[] = [];
  const listOf = (id: string) => PLAN_LISTS.find((list) => draft[list]?.some((item) => item.id === id));
  const missing = (id: string) => problems.push(`there is no item "${id}"`);

  /** Where new items go in a list, or null when the neighbour is not there. */
  const indexIn = (items: Item[], { before, after }: { before?: string; after?: string }): number | null => {
    const neighbour = before ?? after;
    if (neighbour === undefined) return items.length;
    const index = items.findIndex(({ id }) => id === neighbour);
    if (index !== -1) return before === undefined ? index + 1 : index;
    problems.push(`there is no "${neighbour}" in this list to go ${before === undefined ? 'after' : 'before'}`);
    return null;
  };

  for (const change of changes) {
    if (change.action === 'plan') {
      Object.assign(draft, change.fields);
    } else if (change.action === 'set') {
      const list = listOf(change.id);
      if (!list) missing(change.id);
      else draft[list] = draft[list]!.map((item) => (item.id === change.id ? { ...item, ...change.fields } : item));
    } else if (change.action === 'remove') {
      for (const id of change.ids) {
        const list = listOf(id);
        if (!list) missing(id);
        else draft[list] = draft[list]!.filter((item) => item.id !== id);
      }
    } else if (change.action === 'insert') {
      const items = (draft[change.list] ??= []);
      const index = indexIn(items, change);
      if (index !== null) items.splice(index, 0, change.item);
    } else {
      const list = listOf(change.ids[0]!);
      if (!list) {
        missing(change.ids[0]!);
        continue;
      }
      const items = draft[list]!;
      const moved = change.ids.flatMap((id) => {
        const item = items.find((one) => one.id === id);
        if (!item) problems.push(`there is no "${id}" among the ${list}`);
        return item ? [item] : [];
      });
      const rest = items.filter((item) => !moved.includes(item));
      const index = indexIn(rest, change);
      if (index !== null) draft[list] = rest.toSpliced(index, 0, ...moved);
    }
  }
  return { plan: draft, problems };
}

/** Ids of the items that are new or different in the second plan. */
export function changedItems(before: Plan, after: Plan): Set<string> {
  const known = new Map(PLAN_LISTS.flatMap((list) => (before[list] ?? []).map((item) => [item.id, JSON.stringify(item)] as const)));
  return new Set(
    PLAN_LISTS.flatMap((list) => (after[list] ?? []).filter((item) => known.get(item.id) !== JSON.stringify(item)).map(({ id }) => id)),
  );
}
