import { Download } from 'lucide-react';

interface SaveVideoProps {
  /** Where the video is. */
  url: string;
  className: string;
}

/** Hands a finished video over. The app for phones has another one, because there it is no download: src/phone/instead/ui/SaveVideo.tsx. */
export function SaveVideo({ url, className }: SaveVideoProps) {
  return (
    <a href={`${url}?download`} download className={className}>
      <Download size={16} strokeWidth={1.75} aria-hidden />
      İndir
    </a>
  );
}
