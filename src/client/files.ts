/** File types offered in the picker. The server decides what it can really read. */
const VIDEO = 'video/*,.mkv,.mov,.m4v,.avi,.webm,.mts,.m2ts';
const AUDIO = 'audio/*,.mp3,.m4a,.wav,.flac,.ogg,.opus,.aac';
// Not every system knows the photos of iPhones as pictures.
const IMAGE = 'image/*,.heic,.heif,.avif';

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

/** Hands a text over as a file. */
export function saveText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Safari still reads it after the click.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function formatPercent(fraction: number): string {
  return `%${Math.floor(Math.min(1, Math.max(0, fraction)) * 100)}`;
}
