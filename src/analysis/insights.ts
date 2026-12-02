// The Insights tab's filters and groupings: period and opponent filters (applied to every card), the
// change against the previous period, and openings by side (yours and your opponents', the same
// classification the Games list filters use).
import type { Color, StoredGame } from '../domain/types';
import { gameOpening, myOpenings, opponentRating } from './gameList';
import { gamePlayedAt, isRealGame } from './pipeline';
import { resultsBy, type ResultRow } from './results';
import { evalAfterOpening, phaseStats, type PhaseStats } from './phases';

export type Period = '7d' | '30d' | '90d' | 'all';
export const PERIODS: Period[] = ['7d', '30d', '90d', 'all'];
export const PERIOD_DAYS: Record<Exclude<Period, 'all'>, number> = { '7d': 7, '30d': 30, '90d': 90 };
export type Opponents = 'all' | 'higher';
export interface InsightFilter {
  period: Period;
  opponents: Opponents;
}
/** Below this many games, percentages (and changes) mean little. */
export const MIN_GAMES = 5;
const DAY = 86_400_000;

/** Your rating in that game. */
export const myRating = (g: Pick<StoredGame, 'headers' | 'userColor'>) => (g.userColor === 'w' ? g.headers.whiteElo : g.headers.blackElo);
/** The opponent was rated above you in that game (both ratings known). */
export function higherRated(g: Pick<StoredGame, 'headers' | 'userColor'>): boolean {
  const me = myRating(g);
  const them = opponentRating(g);
  return me !== undefined && them !== undefined && them > me;
}

const periodWindow = (period: Period, now: number, back: number) => {
  if (period === 'all') return undefined;
  const len = PERIOD_DAYS[period] * DAY;
  return { from: now - len * (back + 1), to: now - len * back };
};

function select(games: StoredGame[], f: InsightFilter, now: number, back: number): StoredGame[] {
  const w = periodWindow(f.period, now, back);
  return games.filter((g) => {
    if (!isRealGame(g)) return false;
    if (f.opponents === 'higher' && !higherRated(g)) return false;
    if (!w) return true;
    const t = gamePlayedAt(g);
    return t > w.from && t <= w.to;
  });
}

/** The games every Insights card uses. */
export const filterInsights = (games: StoredGame[], f: InsightFilter, now = Date.now()) => select(games, f, now, 0);
/** The same filter one period earlier (empty for All). */
export const previousPeriod = (games: StoredGame[], f: InsightFilter, now = Date.now()) => (f.period === 'all' ? [] : select(games, f, now, 1));

/** Change of a headline number against the previous period; undefined when there's nothing fair to compare. */
export function periodDelta(current: number | undefined, previous: number | undefined, previousGames: number): number | undefined {
  if (current === undefined || previous === undefined || previousGames < MIN_GAMES) return undefined;
  return current - previous;
}

/** Overall score (0–100) of a set of games, or undefined without any result. */
export const scoreOf = (games: StoredGame[]) => resultsBy(games, () => ({ key: 'all', label: 'All' }))[0];

export type OpeningSide = 'mine' | 'theirs';

export interface OpeningGroup {
  /** The colour you played in these games. */
  color: Color;
  label: string;
  rows: ResultRow[];
}

/**
 * Openings by side, grouped by the colour you played. Mine: "As White" / "As Black". Theirs: what
 * your opponents chose — "When I'm Black" (White's opening) and "When I'm White" (Black's reply).
 */
export function openingGroups(games: StoredGame[], side: OpeningSide): OpeningGroup[] {
  const order: Color[] = side === 'mine' ? ['w', 'b'] : ['b', 'w'];
  return order
    .map((color) => ({
      color,
      label: side === 'mine' ? (color === 'w' ? 'As White' : 'As Black') : color === 'b' ? "When I'm Black" : "When I'm White",
      rows: resultsBy(
        games.filter((g) => g.userColor === color),
        (g) => {
          const name = myOpenings(g)[side];
          return { key: name, label: name };
        },
      ),
    }))
    .filter((grp) => grp.rows.length > 0);
}

export interface OpeningDetail {
  games: StoredGame[];
  /** W/D/L by the fuller variation name (Chess.com's ECOUrl or the Lichess Opening tag). */
  variations: ResultRow[];
  /** Average eval at the end of the opening, from your side (centipawns), over analysed games. */
  avgAfterOpening?: number;
  analysedForEval: number;
  phases: PhaseStats;
}

const norm = (s: string) => s.toLowerCase().replace(/defence/g, 'defense');
/** "English Opening: Four Knights" under "English Opening" reads "Four Knights"; anything else stays whole. */
export function variationLabel(full: string, opening: string): string {
  const i = full.indexOf(': ');
  return i > 0 && norm(full.slice(0, i)) === norm(opening) ? full.slice(i + 2) : full;
}

export function openingDetail(games: StoredGame[], side: OpeningSide, color: Color, name: string): OpeningDetail {
  const matched = games.filter((g) => g.userColor === color && myOpenings(g)[side] === name);
  const evals = matched.filter((g) => g.status === 'analyzed').map(evalAfterOpening).filter((x): x is number => x !== undefined);
  return {
    games: matched,
    variations: resultsBy(matched, (g) => {
      const v = gameOpening(g).name;
      return { key: v, label: variationLabel(v, name) };
    }),
    avgAfterOpening: evals.length ? evals.reduce((a, b) => a + b, 0) / evals.length : undefined,
    analysedForEval: evals.length,
    phases: phaseStats(matched),
  };
}
