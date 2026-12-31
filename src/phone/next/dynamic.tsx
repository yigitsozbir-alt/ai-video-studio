import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';

/** Loads a part of the app when it is needed for the first time. */
export default function dynamic<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> } | ComponentType<Props>>,
  { loading }: { ssr?: boolean; loading?: () => ReactNode } = {},
): ComponentType<Props> {
  const Part = lazy(async () => {
    const loaded = await load();
    return 'default' in loaded ? loaded : { default: loaded };
  }) as unknown as ComponentType<Props>;
  return function Loaded(props: Props) {
    return (
      <Suspense fallback={loading?.()}>
        <Part {...props} />
      </Suspense>
    );
  };
}
