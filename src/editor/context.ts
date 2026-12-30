import { createContext, use } from 'react';
import { useStore } from 'zustand';
import type { ProjectDocument } from '@/core/document';
import { documentOf, type Editor, type EditorState } from './editor';
import type { PlaybackState } from './playback';

export const EditorContext = createContext<Editor | null>(null);

export function useEditor(): Editor {
  const editor = use(EditorContext);
  if (!editor) throw new Error('useEditor needs an EditorContext');
  return editor;
}

/** Reads a part of the editor state and re-renders when it changes. */
export function useEditorState<T>(selector: (state: EditorState) => T): T {
  return useStore(useEditor().store, selector);
}

export function useDocument(): ProjectDocument {
  return useEditorState(documentOf);
}

/** Select something coarse here: the frame itself changes many times a second. */
export function usePlayback<T>(selector: (state: PlaybackState) => T): T {
  return useStore(useEditor().playback.store, selector);
}
