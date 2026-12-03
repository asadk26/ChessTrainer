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
export type Opponents = 'all' | 'higher' | 'above';
export const OPPONENTS: Opponents[] = ['all', 'higher', 'above'];
export interface InsightFilter {
  period: Period;
  opponents: Opponents;
  /** For 'above': the opponent's rating in that game must be at least this ("1150+"). */
  threshold?: number;
}
export const DEFAULT_THRESHOLD = 1150;
export const THRESHOLD_STEP = 25;
export const THRESHOLD_MIN = 100;
export const THRESHOLD_MAX = 3000;
/** A threshold from storage or a stepper, snapped to the step and kept in range. */
export function clampThreshold(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : DEFAULT_THRESHOLD;
  return Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, Math.round(v / THRESHOLD_STEP) * THRESHOLD_STEP));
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

/** The opponent was rated `threshold` or higher in that game, as "1150+" reads (games without the rating are left out). */
export function ratedAtLeast(g: Pick<StoredGame, 'headers' | 'userColor'>, threshold: number): boolean {
  const them = opponentRating(g);
  return them !== undefined && them >= threshold;
}

/** Whether a game passes the opponents filter. */
export function matchesOpponents(g: Pick<StoredGame, 'headers' | 'userColor'>, f: Pick<InsightFilter, 'opponents' | 'threshold'>): boolean {
  if (f.opponents === 'higher') return higherRated(g);
  if (f.opponents === 'above') return ratedAtLeast(g, f.threshold ?? DEFAULT_THRESHOLD);
  return true;
}

/** "Opponents: All" / "Opponents: Higher-rated" / "Opponents: 1150+". */
export function opponentsLabel(f: Pick<InsightFilter, 'opponents' | 'threshold'>): string {
  if (f.opponents === 'higher') return 'Higher-rated';
  if (f.opponents === 'above') return `${f.threshold ?? DEFAULT_THRESHOLD}+`;
  return 'All';
}

const PERIOD_SUMMARY: Record<Period, string> = { '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', all: 'All time' };
/** "Last 30 days · vs 1150+ · 42 games" when a filter is on; undefined with the defaults. */
export function filterSummary(f: InsightFilter, games: number): string | undefined {
  if (f.period === 'all' && f.opponents === 'all') return undefined;
  const parts: string[] = [];
  if (f.period !== 'all') parts.push(PERIOD_SUMMARY[f.period]);
  if (f.opponents === 'higher') parts.push('vs higher-rated');
  if (f.opponents === 'above') parts.push(`vs ${f.threshold ?? DEFAULT_THRESHOLD}+`);
  parts.push(`${games} game${games === 1 ? '' : 's'}`);
  return parts.join(' · ');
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
    if (!matchesOpponents(g, f)) return false;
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

/** Whether a change is good or bad news: up is good for a score, down is good for a count of mistakes. */
export const deltaTone = (value: number, higherIsBetter = true): 'good' | 'bad' => ((higherIsBetter ? value > 0 : value < 0) ? 'good' : 'bad');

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

/** One opening's games (as one colour), or only one variation of it (its fuller name). */
export function openingDetail(games: StoredGame[], side: OpeningSide, color: Color, name: string, variation?: string): OpeningDetail {
  const matched = games.filter((g) => g.userColor === color && myOpenings(g)[side] === name && (variation === undefined || gameOpening(g).name === variation));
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
