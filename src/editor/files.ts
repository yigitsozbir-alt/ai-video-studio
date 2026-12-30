/** File types offered in the picker. The server decides what it can really read. */
const VIDEO = 'video/*,.mkv,.mov,.m4v,.avi,.webm,.mts,.m2ts';
const AUDIO = 'audio/*,.mp3,.m4a,.wav,.flac,.ogg,.opus,.aac';
const IMAGE = 'image/*';

export const ACCEPT_ALL = [VIDEO, AUDIO, IMAGE].join(',');
export const ACCEPT_AUDIO = AUDIO;

/** Opens the system file picker. Resolves with nothing when it is dismissed. */
export function pickFiles(accept: string): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = accept;
    input.hidden = true;
    const finish = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => finish([...(input.files ?? [])]));
    input.addEventListener('cancel', () => finish([]));
    // Safari ignores inputs that are not part of the page.
    document.body.append(input);
    input.click();
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / 1024 ** 2;
  const [value, unit] = megabytes < 1024 ? [megabytes, 'MB'] : [megabytes / 1024, 'GB'];
  return `${value.toLocaleString('tr-TR', { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`;
}

export function formatPercent(fraction: number): string {
  return `%${Math.floor(Math.min(1, Math.max(0, fraction)) * 100)}`;
}
