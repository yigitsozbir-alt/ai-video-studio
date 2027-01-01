import type { ComponentProps } from 'react';
import type { ModelChoice as server } from '../../../film/ModelChoice.tsx';
import { BEST, THRIFTY } from '../../../site/protocol.ts';
import { Select } from '../../../ui/Select.tsx';
import { isInClaude } from '../../capability.ts';
import { chooseModel, useModel, type Model } from '../../site/model.ts';

const MODELS: Array<{ value: Model; label: string }> = [
  { value: BEST, label: 'En iyi' },
  { value: THRIFTY, label: 'Ekonomik' },
];

/** The owner of a site pays for every film, and the cheaper model takes a fraction of the money. */
export function ModelChoice({ disabled, className }: ComponentProps<typeof server>) {
  const model = useModel((state) => state.model);
  // Claude’s app chooses itself.
  if (isInClaude()) return null;
  return <Select label="Yapay zekâ" disabled={disabled} value={model} options={MODELS} onChange={chooseModel} className={className} />;
}
