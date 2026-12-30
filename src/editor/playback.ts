import type { PlayerRef } from '@remotion/player';
import type { MouseEvent } from 'react';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { clamp } from '@/core/time';

export interface PlaybackState {
  /** Playhead position, from 0 up to and including the end of the project. */
  frame: number;
  isPlaying: boolean;
  /** Playing, but waiting for media to load. */
  isWaiting: boolean;
}

/**
 * The playhead, and the only place that talks to the Remotion player.
 *
 * The player can show frames 0 to duration - 1, the playhead can also stand
 * behind the last one. While playing the player leads, otherwise it follows.
 */
export class Playback {
  readonly store: StoreApi<PlaybackState> = createStore(() => ({ frame: 0, isPlaying: false, isWaiting: false }));
  #player: PlayerRef | null = null;
  #duration = 0;
  #peek: number | null = null;
  #isMoving = false;

  get frame(): number {
    return this.store.getState().frame;
  }

  get duration(): number {
    return this.#duration;
  }

  /** Connects the player. Returns the function that disconnects it. */
  attach(player: PlayerRef): () => void {
    this.#player = player;
    const abort = new AbortController();
    const on: PlayerRef['addEventListener'] = (name, listener) => {
      player.addEventListener(name, listener);
      abort.signal.addEventListener('abort', () => player.removeEventListener(name, listener));
    };
    on('play', () => this.store.setState({ isPlaying: true }));
    on('pause', () => this.store.setState({ isPlaying: false, isWaiting: false }));
    on('waiting', () => this.store.setState({ isWaiting: true }));
    on('resume', () => this.store.setState({ isWaiting: false }));
    on('frameupdate', ({ detail }) => {
      if (player.isPlaying()) this.store.setState({ frame: detail.frame });
    });
    on('ended', () => {
      // Moving to the last frame reports the end as well.
      if (!this.#isMoving) this.store.setState({ frame: this.#duration });
    });
    this.#follow();
    return () => {
      abort.abort();
      this.#player = null;
    };
  }

  /** Call after every change to the length of the project. */
  setDuration(duration: number): void {
    this.#duration = duration;
    if (this.frame > duration) this.store.setState({ frame: duration });
    this.#follow();
  }

  /** Keeps the playhead at the same time when the frame rate changes. */
  convert(ratio: number): void {
    this.store.setState(({ frame }) => ({ frame: Math.round(frame * ratio) }));
  }

  /** Pass the click event along: browsers only allow sound that a click started. */
  play(event?: MouseEvent): void {
    if (this.#duration === 0 || !this.#player) return;
    this.#peek = null;
    if (this.frame >= this.#duration) this.seek(0);
    this.#player.play(event);
  }

  pause(): void {
    this.#player?.pause();
  }

  toggle(event?: MouseEvent): void {
    if (this.store.getState().isPlaying) this.pause();
    else this.play(event);
  }

  /** Moves the playhead. Stops playback first. */
  seek(frame: number): void {
    this.pause();
    const target = clamp(Math.round(frame), 0, this.#duration);
    if (target !== this.frame) this.store.setState({ frame: target });
    this.#follow();
  }

  /** Shows another frame without moving the playhead, for example a trimmed edge. */
  peek(frame: number | null): void {
    if (frame !== null) this.pause();
    this.#peek = frame;
    this.#follow();
  }

  #follow(): void {
    const player = this.#player;
    if (!player || player.isPlaying()) return;
    const target = clamp(this.#peek ?? this.frame, 0, Math.max(0, this.#duration - 1));
    if (player.getCurrentFrame() === target) return;
    this.#isMoving = true;
    player.seekTo(target);
    this.#isMoving = false;
  }
}
