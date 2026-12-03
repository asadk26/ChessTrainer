// "Review these in a row": a list of positions from Insights stepped through one after another in
// the normal Guided Review screen. The run lives in memory, with a sessionStorage copy so a reload
// keeps it (wrapped in try/catch: private mode just loses it on reload).

export interface RunItem {
  gameId: string;
  ply: number;
  /** "vs Rolozy · 8.Qb3". */
  label: string;
}

export interface ReviewRun {
  /** "Walked into a pin · opening". */
  title: string;
  items: RunItem[];
  /** Where "Back to the list" goes (the Insights sheet the run came from). */
  back: string;
}

/** The Guided Review link for position `i` of a run. */
export const runHref = (run: ReviewRun, i: number) => {
  const it = run.items[i];
  return it ? `/game/${it.gameId}/review?ply=${it.ply}&run=${i}` : run.back;
};

/** Where Next goes from position `i`: the next position, or back to the list after the last one. */
export function nextInRun(run: ReviewRun, i: number): { href: string; done: boolean } {
  return i + 1 < run.items.length ? { href: runHref(run, i + 1), done: false } : { href: run.back, done: true };
}

/** The run position `i` belongs to, if the open game and ply really are that position. */
export function runAt(run: ReviewRun | undefined, i: number | undefined, gameId: string): RunItem | undefined {
  if (!run || i === undefined || !Number.isInteger(i)) return undefined;
  const it = run.items[i];
  return it && it.gameId === gameId ? it : undefined;
}

const KEY = 'chesscoach:review-run';
let current: ReviewRun | undefined;

export function saveRun(run: ReviewRun) {
  current = run;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(run));
  } catch {
    /* kept in memory for this visit */
  }
}

export function loadRun(): ReviewRun | undefined {
  if (current) return current;
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    if (v && typeof v.title === 'string' && Array.isArray(v.items) && typeof v.back === 'string') current = v;
  } catch {
    /* nothing saved */
  }
  return current;
}
