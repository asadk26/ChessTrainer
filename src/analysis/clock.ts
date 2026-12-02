// Clock management for the Insights "Clock" card, from the %clk times stored on each ply.
import type { StoredGame } from '../domain/types';
import { userOutcome } from '../chess/outcome';
import { hasClock, lostOnTime, myClockAfterMove } from './phases';

/** The goal shown under "time left at move 20": keep about 10 minutes for the second half of a rapid game. */
export const CLOCK_TARGET_SECONDS = 600;
export const CLOCK_MOVE = 20;

export interface ClockStats {
  /** Games with %clk data (only these count). */
  withClock: number;
  /** Average of your clock right after your 20th move, over games that reached it. */
  avgAtMove?: number;
  atMoveGames: number;
  /** Losses (with clock data and analysis) whose deciding move — your biggest drop — was played with under a minute left. */
  underMinute: number;
  decidedLosses: number;
  /** Losses on time (with clock data). */
  timeLosses: number;
}

export function clockStats(games: StoredGame[]): ClockStats {
  const timed = games.filter(hasClock);
  const at = timed.map((g) => myClockAfterMove(g, CLOCK_MOVE)).filter((x): x is number => x !== undefined);
  let underMinute = 0;
  let decidedLosses = 0;
  let timeLosses = 0;
  for (const g of timed) {
    if (userOutcome(g) !== 'loss') continue;
    if (lostOnTime(g)) timeLosses++;
    const mine = g.analysis?.moves.filter((e) => e.color === g.userColor) ?? [];
    const worst = mine.reduce<(typeof mine)[number] | undefined>((a, e) => (!a || e.winDrop > a.winDrop ? e : a), undefined);
    const clock = worst ? g.plies[worst.ply - 1]?.clockSeconds : undefined;
    if (clock === undefined) continue;
    decidedLosses++;
    if (clock < 60) underMinute++;
  }
  return { withClock: timed.length, avgAtMove: at.length ? at.reduce((a, b) => a + b, 0) / at.length : undefined, atMoveGames: at.length, underMinute, decidedLosses, timeLosses };
}

/** "8:05" from seconds. */
export function mmss(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
