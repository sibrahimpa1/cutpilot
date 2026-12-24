"use client";

import { useSyncExternalStore } from "react";

/** The playhead moves 60 times a second. It lives outside React; components subscribe to what they show of it. */
export class Playhead {
  time = 0;
  playing = false;
  private subs = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  };
  private emit() {
    this.subs.forEach((f) => f());
  }
  /** Moved by the player as it plays. */
  tick(t: number) {
    this.time = t;
    this.emit();
  }
  /** Moved by a person: the player has to follow. */
  seeks = 0;
  seek(t: number) {
    this.time = Math.max(0, t);
    this.seeks++;
    this.emit();
  }
  play(on = !this.playing) {
    this.playing = on;
    this.emit();
  }
}

export function usePlayhead<T extends string | number | boolean | null>(p: Playhead, select: (p: Playhead) => T): T {
  return useSyncExternalStore(p.subscribe, () => select(p), () => select(p));
}
