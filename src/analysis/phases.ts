// Game phases, for the Insights "By game phase" card and the opening detail. Pure: from the stored
// plies and the stored engine pass (no new engine runs).
//   Opening:    moves 1–12 (plies 1–24), or until the endgame starts, whichever comes first.
//   Endgame:    from the first position where the queens are off the board, or each side has no
//               more than 13 points of non-pawn material (Q=9, R=5, B=N=3).
//   Middlegame: everything in between.
import type { PlyRecord, StoredGame } from '../domain/types';
import { userOutcome } from '../chess/outcome';

export type Phase = 'opening' | 'middlegame' | 'endgame';
export const PHASES: Phase[] = ['opening', 'middlegame', 'endgame'];
export const OPENING_PLIES = 24;
const VALUE: Record<string, number> = { q: 9, r: 5, b: 3, n: 3 };

/** Non-pawn material per side, and whether any queen is on the board, from a FEN. */
function material(fen: string): { w: number; b: number; queens: number } {
  const out = { w: 0, b: 0, queens: 0 };
  for (const ch of fen.split(' ')[0]) {
    const v = VALUE[ch.toLowerCase()];
    if (!v) continue;
    if (ch.toLowerCase() === 'q') out.queens++;
    out[ch === ch.toUpperCase() ? 'w' : 'b'] += v;
  }
  return out;
}

/** An endgame position: no queens on the board, or both sides at 13 points of pieces or less. */
export function isEndgamePosition(fen: string): boolean {
  const m = material(fen);
  return m.queens === 0 || (m.w <= 13 && m.b <= 13);
}

export interface PhaseBounds {
  /** The last ply of the opening. */
  openingEnd: number;
  /** The first ply played in the endgame (the move after the first endgame position), if any. */
  endgameStart?: number;
}

export function phaseBounds(plies: Pick<PlyRecord, 'ply' | 'fenAfter'>[]): PhaseBounds {
  const first = plies.find((p) => isEndgamePosition(p.fenAfter));
  const openingEnd = Math.min(OPENING_PLIES, first?.ply ?? Infinity, plies.length);
  return { openingEnd, endgameStart: first ? first.ply + 1 : undefined };
}

export function phaseOf(ply: number, b: PhaseBounds): Phase {
  if (ply <= b.openingEnd) return 'opening';
  if (b.endgameStart !== undefined && ply >= b.endgameStart) return 'endgame';
  return 'middlegame';
}

/** Mate scores would swamp an average: evals are capped at ±10 pawns. */
const cap = (cp: number) => Math.max(-1000, Math.min(1000, cp));

/** The stored eval of the position at the end of the opening, from your side (centipawns), or undefined. */
export function evalAfterOpening(g: Pick<StoredGame, 'plies' | 'analysis' | 'userColor'>): number | undefined {
  const moves = g.analysis?.moves;
  if (!moves?.length) return undefined;
  const { openingEnd } = phaseBounds(g.plies);
  const e = moves[openingEnd - 1];
  if (!e) return undefined;
  return cap(e.color === g.userColor ? e.cpAfter : -e.cpAfter);
}

const lostOnTime = (g: Pick<StoredGame, 'headers' | 'outcome' | 'userColor'>) => userOutcome(g) === 'loss' && /on time|timeout/i.test(g.headers.termination ?? '');
/** A drop this big (win%) is a real mistake; a time loss without one was lost on the clock. */
export const BIG_DROP = 10;

export type Decided = Phase | 'clock';

/**
 * Where a game was decided, for your losses (and draws from a winning position, +2 or better at some
 * point): the phase of your single biggest drop. A loss on time with no big drop counts as clock.
 * Undefined for wins, other draws, and games without analysis.
 */
export function decidedIn(g: StoredGame): Decided | undefined {
  const moves = g.analysis?.moves;
  if (!moves?.length) return undefined;
  const o = userOutcome(g);
  const mine = moves.filter((e) => e.color === g.userColor);
  const wasWinning = mine.some((e) => cap(e.cpAfter) >= 200);
  if (o !== 'loss' && !(o === 'draw' && wasWinning)) return undefined;
  const worst = mine.reduce<(typeof mine)[number] | undefined>((a, e) => (!a || e.winDrop > a.winDrop ? e : a), undefined);
  if (lostOnTime(g) && (!worst || worst.winDrop < BIG_DROP)) return 'clock';
  if (!worst) return undefined;
  return phaseOf(worst.ply, phaseBounds(g.plies));
}

export interface PhaseRow {
  phase: Phase;
  /** Your average win% drop per move in this phase (lower is better); undefined if no moves there. */
  avgLoss?: number;
  moves: number;
  /** Games decided in this phase. */
  decided: number;
}

export interface PhaseStats {
  analysed: number;
  rows: PhaseRow[];
  /** Losses and draws-from-winning that were decided (the "decided here" denominator, clock included). */
  decidedGames: number;
  /** Lost on time with no big mistake. */
  clock: number;
}

export function phaseStats(games: StoredGame[]): PhaseStats {
  const sum: Record<Phase, { loss: number; moves: number; decided: number }> = { opening: { loss: 0, moves: 0, decided: 0 }, middlegame: { loss: 0, moves: 0, decided: 0 }, endgame: { loss: 0, moves: 0, decided: 0 } };
  let analysed = 0;
  let clock = 0;
  let decidedGames = 0;
  for (const g of games) {
    const moves = g.analysis?.moves;
    if (g.status !== 'analyzed' || !moves?.length) continue;
    analysed++;
    const b = phaseBounds(g.plies);
    for (const e of moves) {
      if (e.color !== g.userColor) continue;
      const s = sum[phaseOf(e.ply, b)];
      s.loss += e.winDrop;
      s.moves++;
    }
    const d = decidedIn(g);
    if (!d) continue;
    decidedGames++;
    if (d === 'clock') clock++;
    else sum[d].decided++;
  }
  return {
    analysed,
    decidedGames,
    clock,
    rows: PHASES.map((phase) => ({ phase, moves: sum[phase].moves, decided: sum[phase].decided, avgLoss: sum[phase].moves ? sum[phase].loss / sum[phase].moves : undefined })),
  };
}

/** Your clock (seconds) right after your move number `n`, if the PGN had %clk. */
export function myClockAfterMove(g: Pick<StoredGame, 'plies' | 'userColor'>, n: number): number | undefined {
  return g.plies.find((p) => p.color === g.userColor && p.moveNumber === n)?.clockSeconds;
}

export const hasClock = (g: Pick<StoredGame, 'plies'>) => g.plies.some((p) => p.clockSeconds !== undefined);
export { lostOnTime };
