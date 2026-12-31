import { Download, Share } from 'lucide-react';
import { useEffect, useState, type ComponentProps } from 'react';
import type { SaveVideo as server } from '../../../ui/SaveVideo.tsx';
import { fileAt } from '../../addresses.ts';
import { capability } from '../../capability.ts';

/** Part of what Claude’s app offers. */
interface Downloads {
  save(file: { filename: string; data: Blob }): Promise<unknown>;
}

const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

/**
 * Hands the video over to the phone. A page may not write into the photo
 * library itself, but the sheet for sharing has “Videoyu Kaydet”.
 */
export function SaveVideo({ url, className }: ComponentProps<typeof server>) {
  const [downloads, setDownloads] = useState<Downloads | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Asked for beforehand, because a click only counts for a moment.
  useEffect(() => {
    let isThere = true;
    void capability<Downloads>('downloads').then((found) => isThere && setDownloads(found));
    return () => {
      isThere = false;
    };
  }, []);

  const save = async () => {
    const found = fileAt(url);
    if (!found) return;
    setProblem(null);
    try {
      if (downloads) {
        await downloads.save({ filename: found.name, data: found.blob });
        return;
      }
      const files = [new File([found.blob], found.name, { type: 'video/mp4' })];
      if (isTouch() && navigator.canShare?.({ files })) {
        await navigator.share({ files });
        return;
      }
      const link = Object.assign(document.createElement('a'), { href: url, download: found.name });
      link.click();
    } catch (error) {
      // Closing the sheet counts as an error as well.
      const { name, code } = error as { name?: string; code?: string };
      if (name === 'AbortError' || code === 'declined') return;
      console.error('Could not hand over the video:', error);
      setProblem('Video kaydedilemedi. Yeniden deneyin.');
    }
  };

  const Icon = downloads || !isTouch() ? Download : Share;
  return (
    <>
      <button type="button" className={className} onClick={() => void save()}>
        <Icon size={16} strokeWidth={1.75} aria-hidden />
        Kaydet
      </button>
      {problem && (
        <p role="alert" className="text-sm text-bad">
          {problem}
        </p>
      )}
    </>
  );
}
