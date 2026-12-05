// "Review these in a row": stepping through Insights positions in Guided Review.
import { describe, expect, it } from 'vitest';
import { loadRun, nextInRun, runAt, runHref, saveRun, type ReviewRun } from '../../src/ui/reviewRun';
import { parseSheet, sheetHref } from '../../src/ui/screens/InsightsMistakes';

const run: ReviewRun = {
  title: 'Walked into a pin · opening',
  back: sheetHref({ r: 'row-1' }),
  items: [
    { gameId: 'a', ply: 15, label: 'vs Rolozy · 8.Qb3' },
    { gameId: 'b', ply: 21, label: 'vs DapperBlimp · 11.Bh5' },
    { gameId: 'a', ply: 31, label: 'vs Rolozy · 16.Nxd6' },
  ],
};

describe('review these in a row', () => {
  it('Next steps through the positions in order, then back to the list', () => {
    const visited: string[] = [runHref(run, 0)];
    let i = 0;
    for (;;) {
      const next = nextInRun(run, i);
      visited.push(next.href);
      if (next.done) break;
      i++;
    }
    expect(visited).toEqual(['/game/a/review?ply=15&run=0', '/game/b/review?ply=21&run=1', '/game/a/review?ply=31&run=2', run.back]);
  });
  it('the bar only shows when the open game is that position of the run', () => {
    expect(runAt(run, 1, 'b')?.label).toBe('vs DapperBlimp · 11.Bh5');
    expect(runAt(run, 1, 'a')).toBeUndefined();
    expect(runAt(run, 7, 'a')).toBeUndefined();
    expect(runAt(run, NaN, 'a')).toBeUndefined();
    expect(runAt(undefined, 0, 'a')).toBeUndefined();
  });
  it('the run is kept for the visit, and the list link reopens the sheet it came from', () => {
    saveRun(run);
    expect(loadRun()).toEqual(run);
    expect(parseSheet(new URLSearchParams(run.back.split('?')[1]).get('sheet'))).toEqual({ r: 'row-1' });
    expect(parseSheet('{nope')).toBeUndefined();
    expect(parseSheet(null)).toBeUndefined();
  });
});
