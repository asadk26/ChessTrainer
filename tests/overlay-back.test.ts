// Back closes the overlay first (Analyze, a line, a sheet) and never leaves the game while one is open.
import { describe, expect, it, vi } from 'vitest';
import { OverlayStack, type HistoryLike } from '../src/ui/overlayBack';

/** A history like the browser's: pushState drops forward entries; back() pops later, then fires popstate. */
function fakeHistory() {
  const entries: unknown[] = [null];
  let at = 0;
  const queued: number[] = [];
  let stack: OverlayStack;
  const h: HistoryLike & { flush(): void; length(): number; index(): number } = {
    pushState(state) {
      entries.splice(at + 1);
      entries.push(state);
      at++;
    },
    back() {
      queued.push(-1);
    },
    get state() {
      return entries[at];
    },
    flush() {
      while (queued.length) {
        queued.shift();
        if (at === 0) continue;
        at--;
        stack.onPopState();
      }
    },
    length: () => entries.length,
    index: () => at,
  };
  stack = new OverlayStack(h);
  return { h, stack };
}

describe('overlay back stack', () => {
  it('the header arrow closes the open overlay instead of navigating', () => {
    const { h, stack } = fakeHistory();
    const closeAnalyze = vi.fn();
    stack.open(closeAnalyze);
    const navigate = vi.fn();
    if (!stack.back()) navigate();
    h.flush();
    expect(closeAnalyze).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    expect(stack.depth).toBe(0);
    expect(h.index()).toBe(0);
    // Nothing open any more: the arrow navigates as usual.
    if (!stack.back()) navigate();
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('the back gesture closes the top overlay only: Analyze over a line closes Analyze first', () => {
    const { h, stack } = fakeHistory();
    const closeLine = vi.fn();
    const closeAnalyze = vi.fn();
    stack.open(closeLine);
    stack.open(closeAnalyze);
    h.back(); // gesture
    h.flush();
    expect(closeAnalyze).toHaveBeenCalledOnce();
    expect(closeLine).not.toHaveBeenCalled();
    h.back();
    h.flush();
    expect(closeLine).toHaveBeenCalledOnce();
    expect(h.index()).toBe(0);
  });

  it('closing with ✕ gives the history entry back, so the next back leaves normally', () => {
    const { h, stack } = fakeHistory();
    const close = vi.fn();
    const release = stack.open(close);
    release(); // ✕
    h.flush();
    expect(close).not.toHaveBeenCalled();
    expect(h.index()).toBe(0);
    expect(stack.back()).toBe(false);
  });

  it('closing one overlay and opening another in the same moment keeps one entry per open overlay', () => {
    const { h, stack } = fakeHistory();
    const closeSheet = vi.fn();
    const closeAnalyze = vi.fn();
    const releaseSheet = stack.open(closeSheet);
    // "Analyze" inside the sheet: the sheet closes and Analyze opens before the browser catches up.
    releaseSheet();
    stack.open(closeAnalyze);
    h.flush();
    expect(stack.depth).toBe(1);
    expect(h.index()).toBe(1);
    stack.back();
    h.flush();
    expect(closeAnalyze).toHaveBeenCalledOnce();
    expect(closeSheet).not.toHaveBeenCalled();
    expect(h.index()).toBe(0);
  });

  it('a released overlay that is not on top is just dropped', () => {
    const { h, stack } = fakeHistory();
    const releaseLine = stack.open(vi.fn());
    const closeAnalyze = vi.fn();
    stack.open(closeAnalyze);
    releaseLine();
    expect(stack.depth).toBe(1);
    stack.back();
    h.flush();
    expect(closeAnalyze).toHaveBeenCalledOnce();
  });
});
