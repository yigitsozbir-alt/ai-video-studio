import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/ui/Button';
import { Message } from './Message.tsx';
import { enter, hasCode, takeCode, useVisit, visit, wasLetIn } from './site/visit.ts';

/** Where the page comes from a site that asks Claude, only those get in who know its code. */
export function Door({ children }: { children: ReactNode }) {
  const state = useVisit((now) => now.visit?.state);
  // Taken out before anything else reads the address.
  const [code] = useState(takeCode);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const wrong = code && (await enter(code));
      setProblem(wrong);
      if (code === null || wrong) await visit();
    })();
    // Somebody opens the link with the code where the app is open already.
    const again = () => hasCode() && window.location.reload();
    window.addEventListener('hashchange', again);
    return () => window.removeEventListener('hashchange', again);
  }, [code]);

  if (state === 'locked') return <Lock problem={problem} />;
  return state || wasLetIn() ? children : null;
}

function Lock({ problem: first }: { problem: string | null }) {
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState(first);
  const [isBusy, setIsBusy] = useState(false);

  const knock = async () => {
    setIsBusy(true);
    setProblem(await enter(code));
    setIsBusy(false);
  };
  return (
    <Message
      title="Erişim kodu"
      action={
        <form
          className="grid w-72 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (code.trim() && !isBusy) void knock();
          }}
        >
          <input
            value={code}
            aria-label="Erişim kodu"
            aria-invalid={problem !== null}
            aria-describedby="door-problem"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            onChange={(event) => {
              setCode(event.target.value);
              setProblem(null);
            }}
            className="h-12 w-full rounded-lg bg-raised px-3 text-center text-base outline-offset-0"
          />
          <Button type="submit" tone="primary" disabled={isBusy || !code.trim()} className="h-12 md:h-12">
            Devam et
          </Button>
          <p id="door-problem" role="alert" className="min-h-5 text-sm text-bad">
            {problem}
          </p>
        </form>
      }
    >
      Bu uygulama yalnızca kodu bilenlere açık. Kodu bu cihazda bir kez yazmanız yeter.
    </Message>
  );
}
