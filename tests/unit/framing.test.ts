import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, type ImageClip } from '../../src/core/document.ts';
import { neededSize, scaledDown } from '../../src/core/framing.ts';
import { createClip } from '../../src/core/timeline.ts';
import { media, PHOTO } from './helpers.ts';

const CANVAS = { width: 1920, height: 1080 };
const photo = (change: Partial<ImageClip>): ImageClip => ({ ...(createClip(PHOTO, media[PHOTO]!, 30) as ImageClip), ...change });

describe('the pixels a clip needs of its picture', () => {
  const tall = { width: 3000, height: 4000 };

  it('are those it fills on the screen', () => {
    expect(neededSize(photo({ layout: { ...DEFAULT_LAYOUT, fit: 'contain' } }), tall, CANVAS)).toEqual({ width: 810, height: 1080 });
    expect(neededSize(photo({ layout: { ...DEFAULT_LAYOUT, fit: 'cover' } }), tall, CANVAS)).toEqual({ width: 1920, height: 2560 });
    const pane = { x: 0, y: 0, width: 0.25, height: 0.5, radius: 0 };
    expect(neededSize(photo({ pane, layout: { ...DEFAULT_LAYOUT, fit: 'cover' } }), tall, CANVAS)).toEqual({ width: 480, height: 640 });
  });

  it('are those of the closest the camera gets', () => {
    const keys = [1, 1.5, 1.2].map((scale, index) => ({ at: index * 10, x: 0, y: 0, scale }));
    const clip = photo({ layout: { ...DEFAULT_LAYOUT, fit: 'contain', scale: 2 }, motion: { easing: 'smooth', keys } });
    expect(neededSize(clip, tall, CANVAS)).toEqual({ width: 2430, height: 3240 });
  });

  it('are never more than there are, and never none', () => {
    const small = { width: 641, height: 427 };
    expect(neededSize(photo({ layout: { ...DEFAULT_LAYOUT, scale: 5 } }), small, CANVAS)).toEqual(small);
    expect(scaledDown({ width: 4000, height: 3000 }, 0.0001)).toEqual({ width: 1, height: 1 });
  });
});
