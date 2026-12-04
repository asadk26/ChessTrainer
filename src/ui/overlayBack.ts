// "Back closes the overlay first": while something sits on top of a screen (Analyze, a line, a
// sheet), the header back arrow and the phone / browser back gesture close it instead of leaving
// the screen. Each open overlay owns one history entry (same URL), so the back gesture pops that
// entry and we close the overlay; an overlay closed some other way (its ✕) gives its entry back.
import { useEffect, useRef } from 'react';

/** The bits of `window.history` the stack needs (injectable for tests). */
export interface HistoryLike {
  pushState(state: unknown, unused: string): void;
  back(): void;
  readonly state: unknown;
}

interface Entry {
  id: number;
  close: () => void;
}

export class OverlayStack {
  private entries: Entry[] = [];
  private nextId = 1;
  /** popstate events we caused ourselves (giving an entry back), to ignore. */
  private ignore = 0;

  constructor(private readonly history: HistoryLike) {}

  get depth() {
    return this.entries.length;
  }

  /** An overlay opened: it gets a history entry. Returns `release`, for when it closes by other means. */
  open(close: () => void): () => void {
    const id = this.nextId++;
    this.entries.push({ id, close });
    this.history.pushState({ overlay: id }, '');
    return () => this.release(id);
  }

  /** The overlay closed on its own (✕, Done…): drop it and give back its history entry. */
  private release(id: number) {
    const k = this.entries.findIndex((e) => e.id === id);
    if (k < 0) return;
    const top = k === this.entries.length - 1;
    this.entries.splice(k, 1);
    // Only the top entry can be given back without disturbing the ones under it.
    if (top && (this.history.state as { overlay?: number } | null)?.overlay === id) {
      this.ignore++;
      this.history.back();
    }
  }

  /** The browser went back (gesture, back button, or our own `back()`): close the top overlay. */
  onPopState() {
    if (this.ignore > 0) {
      this.ignore--;
      return;
    }
    const top = this.entries.pop();
    top?.close();
  }

  /**
   * The header back arrow: close the top overlay (through history, so the gesture and the arrow
   * stay in step) and say so; false when nothing is open and the arrow should navigate as usual.
   */
  back(): boolean {
    if (!this.entries.length) return false;
    this.history.back();
    return true;
  }
}

let shared: OverlayStack | undefined;
/** The app's one stack, bound to the real history (created on first use). */
export function overlays(): OverlayStack {
  if (!shared) {
    shared = new OverlayStack(window.history);
    window.addEventListener('popstate', () => shared!.onPopState());
  }
  return shared;
}

/** While `open`, the overlay is on the back stack: back (arrow or gesture) calls `close`. */
export function useOverlayBack(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    return overlays().open(() => closeRef.current());
  }, [open]);
}

/** The header back arrow: closes the top overlay if there is one, otherwise goes to `fallback()`. */
export function backOr(fallback: () => void) {
  if (!overlays().back()) fallback();
}
