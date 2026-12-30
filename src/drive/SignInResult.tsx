'use client';

import { CircleAlert, CircleCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { announceGoogleChange } from '@/client/google';

const LINK =
  'inline-flex h-11 items-center justify-center rounded-lg px-4 text-sm font-medium transition-colors md:h-9 md:px-3.5';

/** `returnTo` is missing when the sign-in ran in a window of its own. */
export function SignInResult({ error, returnTo }: { error: string | null; returnTo: string | null }) {
  const router = useRouter();

  useEffect(() => {
    if (error !== null) return;
    announceGoogleChange();
    if (returnTo !== null) router.replace(returnTo);
    // Browsers ignore this for windows they did not open for us, so the text below stays.
    else window.close();
  }, [error, returnTo, router]);

  const Icon = error === null ? CircleCheck : CircleAlert;
  const retry = `/api/google/connect${returnTo === null ? '' : `?${new URLSearchParams({ returnTo })}`}`;
  return (
    <main className="mx-auto grid min-h-dvh max-w-sm content-center justify-items-center gap-2 px-6 py-16 text-center">
      <Icon size={28} strokeWidth={1.5} className={error === null ? 'text-sound' : 'text-bad'} aria-hidden />
      <h1 className="mt-2 text-lg font-medium">{error === null ? 'Google hesabı bağlandı' : 'Google hesabı bağlanamadı'}</h1>
      <p className="text-sm text-soft">
        {error ?? (returnTo === null ? 'Bu pencereyi kapatıp videonuza dönebilirsiniz' : 'Projenize dönülüyor')}
      </p>
      {error !== null && (
        <div className="mt-4 flex gap-2">
          {/* A plain link: the address leads out of this app. */}
          <a href={retry} className={`${LINK} bg-mark text-mark-ink hover:bg-[#ffcb55]`}>
            Yeniden dene
          </a>
          {returnTo !== null && (
            <Link href={returnTo} className={`${LINK} bg-raised hover:bg-lifted`}>
              Projeye dön
            </Link>
          )}
        </div>
      )}
    </main>
  );
}
