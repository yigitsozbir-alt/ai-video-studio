import type { ClipEffect, ClipLayout, FontId, TextAnimation, TextStyle, Transition } from '@/core/document';
import type { SlowMove } from '@/core/slow-move';

/** Words for everything that can be chosen. */

export const FONT_NAMES: Record<FontId, string> = {
  plex: 'IBM Plex Sans',
  montserrat: 'Montserrat',
  oswald: 'Oswald',
  bebas: 'Bebas Neue',
  playfair: 'Playfair',
  caveat: 'Caveat',
  mono: 'Space Mono',
};

export const BACKING_NAMES: Record<TextStyle['backing'], string> = {
  none: 'Yok',
  shadow: 'Gölge',
  outline: 'Kontur',
  box: 'Kutu',
};

export const FIT_NAMES: Record<ClipLayout['fit'], string> = {
  contain: 'Sığdır',
  cover: 'Doldur',
  blur: 'Bulanık',
};

export const ANIMATION_NAMES: Record<TextAnimation, string> = {
  none: 'Hemen görünür',
  fade: 'Belirir',
  rise: 'Yükselerek gelir',
  words: 'Kelime kelime gelir',
  typing: 'Harf harf yazılır',
  wipe: 'Soldan açılır',
  pop: 'Büyüyerek gelir',
  tracking: 'Harfleri toplanır',
};

export const TRANSITION_NAMES: Record<Transition['kind'], string> = {
  dissolve: 'Erime',
  black: 'Siyah üzerinden',
  white: 'Beyaz parlama',
  push: 'İtme',
  wipe: 'Silme',
  zoom: 'Yakınlaşma',
  whip: 'Savrulma',
  blur: 'Bulanıklaşma',
};

export const EFFECT_NAMES: Record<ClipEffect['kind'], string> = {
  shake: 'Sarsıntı',
  glitch: 'Dijital bozulma',
  glow: 'Yumuşak parıltı',
  leak: 'Işık sızması',
};

export const MOVE_NAMES: Record<SlowMove['kind'] | 'still' | 'free', string> = {
  still: 'Sabit durur',
  free: 'Kendi yolunu izler',
  in: 'Yavaşça yaklaşır',
  out: 'Yavaşça uzaklaşır',
  left: 'Sola kayar',
  right: 'Sağa kayar',
  up: 'Yukarı kayar',
  down: 'Aşağı kayar',
};
