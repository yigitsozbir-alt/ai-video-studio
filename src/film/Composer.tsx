import { ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { HOST } from '@/core/host';
import { cx } from '@/ui/cx';

/** Footage on one side, the wish on the other. */
export function Composer({ footage, wish, isDropping }: { footage: ReactNode; wish: ReactNode; isDropping: boolean }) {
  return (
    <div
      className={cx(
        'grid overflow-hidden rounded-2xl bg-panel ring-1 ring-inset lg:grid-cols-2',
        isDropping ? 'ring-mark' : 'ring-line',
      )}
    >
      <div className="min-w-0 border-b border-line p-4 sm:p-6 lg:border-r lg:border-b-0">{footage}</div>
      <div className="min-w-0 p-4 sm:p-6">
        {wish}
        <p className="mt-4 flex gap-2 text-xs leading-5 text-faint">
          <ShieldCheck size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" aria-hidden />
          {HOST.words.privacy}
        </p>
      </div>
    </div>
  );
}

export const WISH_PLACEHOLDER =
  'Bir dakikalık, sıcak bir düğün filmi. Gelinle damadın sözleri duyulsun, altında sakin bir müzik çalsın.';

export const WISH_EXAMPLES = [
  {
    name: 'Düğün',
    text: 'Bir dakikalık, sıcak bir düğün filmi. Gelinle damadın sözleri duyulsun, altında sakin bir müzik çalsın.',
  },
  {
    name: 'Gezi',
    text: 'Gezimizin en güzel anlarından hareketli bir özet. Sahneler müziğin vuruşunda değişsin, renkler canlı olsun.',
  },
  {
    name: 'Reels',
    text: '20 saniyelik dikey bir Reels. En çarpıcı an başta gelsin, kısa ve büyük yazılar olsun.',
  },
  ...(HOST.hearsWords
    ? [
        {
          name: 'Konuşma',
          text: 'Konuşmadaki duraksamaları ve tekrarları çıkar, en önemli cümleleri bırak. Türkçe altyazı ekle.',
        },
      ]
    : []),
];
