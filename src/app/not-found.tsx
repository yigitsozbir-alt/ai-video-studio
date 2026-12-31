import Link from 'next/link';
import { buttonClass } from '@/ui/Button';

export default function NotFound() {
  return (
    <main className="grid h-dvh place-content-center justify-items-center gap-2 px-6 text-center">
      <h1 className="text-lg font-medium">Bu sayfa bulunamadı</h1>
      <p className="max-w-sm text-sm text-soft">Silinmiş ya da adresi yanlış yazılmış olabilir</p>
      <Link href="/" className={buttonClass('secondary', 'mt-4')}>
        Videolarınıza dönün
      </Link>
    </main>
  );
}
