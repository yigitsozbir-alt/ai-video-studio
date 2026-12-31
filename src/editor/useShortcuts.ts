import { useEffect } from 'react';
import { runCommand, type CommandId } from './commands';
import type { Editor } from './editor';

interface ShortcutActions {
  toggleFullscreen: () => void;
  showHelp: () => void;
}

const LETTERS: Record<string, CommandId> = { s: 'split', q: 'trimStart', w: 'trimEnd', t: 'addTitle', n: 'snap' };

/** Text fields keep every key, sliders keep the ones that move them. */
function belongsToField(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  if (target.type === 'range' || target.type === 'radio') {
    return /^(Arrow|Home|End|Page)/.test(event.key) || (target.type === 'radio' && event.key === ' ');
  }
  return target.type !== 'checkbox' || event.key === ' ';
}

export function useShortcuts(editor: Editor, { toggleFullscreen, showHelp }: ShortcutActions): void {
  useEffect(() => {
    const { playback } = editor;

    /** Returns true when the key did something here. */
    function handle(event: KeyboardEvent): boolean {
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const step = event.shiftKey ? editor.document.settings.fps : 1;
      if (event.ctrlKey || event.metaKey) {
        if (event.altKey) return false;
        if (key === 'z') runCommand(editor, event.shiftKey ? 'redo' : 'undo');
        else if (key === 'y') runCommand(editor, 'redo');
        else if (key === 'd') runCommand(editor, 'duplicate');
        else if (key === 'b') runCommand(editor, 'split');
        else if (key === 's') void editor.save();
        else return false;
        return true;
      }
      if (event.altKey) return false;
      switch (key) {
        case ' ':
          if (event.repeat) return true;
          playback.toggle();
          return true;
        case 'ArrowLeft':
          playback.seek(playback.frame - step);
          return true;
        case 'ArrowRight':
          playback.seek(playback.frame + step);
          return true;
        case 'ArrowUp':
          runCommand(editor, 'previousCut');
          return true;
        case 'ArrowDown':
          runCommand(editor, 'nextCut');
          return true;
        case 'Home':
          playback.seek(0);
          return true;
        case 'End':
          playback.seek(playback.duration);
          return true;
        case 'Delete':
        case 'Backspace':
          runCommand(editor, event.shiftKey ? 'removeAndClose' : 'remove');
          return true;
        case 'Escape':
          editor.cancelPreview();
          editor.select(null);
          return true;
        case '+':
        case '=':
          runCommand(editor, 'zoomIn');
          return true;
        case '-':
          runCommand(editor, 'zoomOut');
          return true;
        case 'f':
          toggleFullscreen();
          return true;
        case '?':
          showHelp();
          return true;
        case 'z':
          if (event.shiftKey) runCommand(editor, 'zoomToFit');
          return event.shiftKey;
        default: {
          const command = LETTERS[key];
          if (command && !event.repeat) runCommand(editor, command);
          return command !== undefined;
        }
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      // Saving works from everywhere, or the browser would offer to save the page.
      const isSave = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's';
      if (event.defaultPrevented || (belongsToField(event) && !isSave) || document.querySelector('dialog[open]')) return;
      // A button reached with the Tab key still reacts to space.
      if (event.key === ' ' && event.target instanceof HTMLElement && event.target.matches('button:focus-visible')) return;
      if (handle(event)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editor, toggleFullscreen, showHelp]);
}

export const SHORTCUTS: Array<{ keys: string; label: string }> = [
  { keys: 'Boşluk', label: 'Oynat veya duraklat' },
  { keys: 'S', label: 'Oynatma çizgisinden böl' },
  { keys: 'Q', label: 'Çizginin öncesini sil' },
  { keys: 'W', label: 'Çizginin sonrasını sil' },
  { keys: 'T', label: 'Yazı ekle' },
  { keys: 'Delete', label: 'Klibi sil' },
  { keys: 'Shift+Delete', label: 'Klibi sil ve boşluğu kapat' },
  { keys: 'Ctrl+D', label: 'Klibi çoğalt' },
  { keys: 'Ctrl+Z', label: 'Geri al' },
  { keys: 'Ctrl+Shift+Z', label: 'Yinele' },
  { keys: 'Sol, sağ ok', label: 'Bir kare geri veya ileri' },
  { keys: 'Shift+Sol, sağ ok', label: 'Bir saniye geri veya ileri' },
  { keys: 'Yukarı, aşağı ok', label: 'Önceki veya sonraki kesim' },
  { keys: 'Home, End', label: 'Başa veya sona git' },
  { keys: '+, −', label: 'Timeline yakınlığı' },
  { keys: 'Shift+Z', label: 'Tümünü göster' },
  { keys: 'N', label: 'Kenarlara yapışmayı aç veya kapat' },
  { keys: 'F', label: 'Tam ekran önizleme' },
  { keys: '?', label: 'Kısayolları göster' },
];
