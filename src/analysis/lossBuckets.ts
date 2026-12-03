// "How these losses happened": each analysed loss (and draw from a winning position, as the phase
// card counts them) sorted into one bucket, from the stored evals only (no new engine runs).
//   Collapsed early:  −3.0 or worse (your side) at the end of the opening, and never +1.5 after it.
//   Was winning:      +3.0 or better at some point, then lost (or drew).
//   Close game:       everything else.
import type { MoveEval, StoredGame } from '../domain/types';
import { userOutcome } from '../chess/outcome';
import { evalAfterOpening, phaseBounds } from './phases';

/** All thresholds in centipawns, from your side. */
export const LOSS_THRESHOLDS = {
  /** At the end of the opening, this bad or worse counts as an early collapse… */
  collapsedAt: -300,
  /** …unless you got back to this much afterwards. */
  recoveredAt: 150,
  /** Reaching this much at any point makes a loss a won position thrown away. */
  winningAt: 300,
  /** A draw counts (as in the phase card) only if you had this much at some point. */
  drawFromWinningAt: 200,
} as const;

export type LossBucket = 'collapsed' | 'thrown' | 'close';
export const LOSS_BUCKETS: LossBucket[] = ['collapsed', 'thrown', 'close'];
export const LOSS_BUCKET_LABEL: Record<LossBucket, string> = {
  collapsed: 'Collapsed early (lost by move 12)',
  thrown: 'Was winning (+3 or better), then lost',
  close: 'Close game, lost',
};

const cap = (cp: number) => Math.max(-1000, Math.min(1000, cp));
/** The eval after each ply, from your side (capped at ±10 so mates don't swamp anything). */
export function evalsForYou(g: Pick<StoredGame, 'analysis' | 'userColor'>): number[] {
  return (g.analysis?.moves ?? []).map((e) => cap(e.color === g.userColor ? e.cpAfter : -e.cpAfter));
}

/** Your move with the biggest win% drop: the move that decided the game (the phase card's definition). */
export function decidingMove(g: Pick<StoredGame, 'analysis' | 'userColor'>): MoveEval | undefined {
  return (g.analysis?.moves ?? []).filter((e) => e.color === g.userColor).reduce<MoveEval | undefined>((a, e) => (!a || e.winDrop > a.winDrop ? e : a), undefined);
}

/** Whether the game is one of the "how these losses happened" games: an analysed loss, or a draw from a winning position. */
export function countsAsLoss(g: StoredGame): boolean {
  if (g.status !== 'analyzed' || !g.analysis?.moves.length) return false;
  const o = userOutcome(g);
  if (o === 'loss') return true;
  if (o !== 'draw') return false;
  return g.analysis.moves.some((e) => e.color === g.userColor && cap(e.cpAfter) >= LOSS_THRESHOLDS.drawFromWinningAt);
}

export function lossBucket(g: StoredGame): LossBucket | undefined {
  if (!countsAsLoss(g)) return undefined;
  const evals = evalsForYou(g);
  const end = evalAfterOpening(g);
  const { openingEnd } = phaseBounds(g.plies);
  const bestAfter = Math.max(-Infinity, ...evals.slice(openingEnd));
  if (end !== undefined && end <= LOSS_THRESHOLDS.collapsedAt && bestAfter < LOSS_THRESHOLDS.recoveredAt) return 'collapsed';
  if (evals.some((cp) => cp >= LOSS_THRESHOLDS.winningAt)) return 'thrown';
  return 'close';
}

export interface LossGame {
  game: StoredGame;
  bucket: LossBucket;
  /** The deciding move, with the eval before and after it from your side. */
  ply?: number;
  san?: string;
  before?: number;
  after?: number;
}

export interface LossBuckets {
  /** Analysed games in the set (the "from N analysed games" denominator). */
  analysed: number;
  counts: Record<LossBucket, number>;
  games: LossGame[];
}

export function lossBuckets(games: StoredGame[]): LossBuckets {
  const counts: Record<LossBucket, number> = { collapsed: 0, thrown: 0, close: 0 };
  const out: LossGame[] = [];
  let analysed = 0;
  for (const g of games) {
    if (g.status !== 'analyzed' || !g.analysis?.moves.length) continue;
    analysed++;
    const bucket = lossBucket(g);
    if (!bucket) continue;
    counts[bucket]++;
    const d = decidingMove(g);
    out.push({ game: g, bucket, ply: d?.ply, san: d?.san, before: d && cap(d.cpBefore), after: d && cap(d.cpAfter) });
  }
  return { analysed, counts, games: out };
}
