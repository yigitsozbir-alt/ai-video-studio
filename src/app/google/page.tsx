import type { Metadata } from 'next';
import { SIGN_IN_ERRORS, type SignInError } from '@/core/drive';
import { localPath } from '@/core/local-path';
import { SignInResult } from '@/drive/SignInResult';

export const metadata: Metadata = { title: 'Google hesabı' };

/** Where the browser lands after Google's consent page. */
export default async function GooglePage({ searchParams }: PageProps<'/google'>) {
  const { error, returnTo } = await searchParams;
  const isKnown = typeof error === 'string' && Object.hasOwn(SIGN_IN_ERRORS, error);
  return (
    <SignInResult
      error={isKnown ? SIGN_IN_ERRORS[error as SignInError] : null}
      returnTo={localPath(typeof returnTo === 'string' ? returnTo : null)}
    />
  );
}
