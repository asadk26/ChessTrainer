// The Analyze board's rules, kept apart from the UI so they're easy to test: where it opens, the
// verdict for a move you try, and the "Moves tried here" list.
import type { Color, PositionEval, TeachingMoment } from '../../domain/types';
import { positionCp, scoreToCp } from '../../analysis/evaluation';
import { QUALITY_LABEL, gapBetween, qualityOfGap, type MoveClass, type Quality } from '../../analysis/moveQuality';
import { evalText } from '../../coach/momentContext';

export type AnalyzeSide = 'before' | 'after';

/**
 * Where Analyze opens from a move in the game: before it when it was your move and rated an
 * inaccuracy or worse (so you can look for the better move), otherwise after it.
 */
export function analyzeStartSide(moveIsMine: boolean, cls: MoveClass | undefined): AnalyzeSide {
  return moveIsMine && (cls === 'inaccuracy' || cls === 'mistake' || cls === 'blunder') ? 'before' : 'after';
}

/**
 * Arrows start hidden only where they'd spoil a stop-and-think lesson you haven't done: a teaching
 * moment of tier 'lesson' (moments from before tiers existed count as lessons, as elsewhere) on the
 * move about to be played from this position. An untried mistake isn't hidden: opening Analyze on
 * it is a deliberate choice to look.
 */
export function lessonPendingAt(ply: number, moments: Pick<TeachingMoment, 'ply' | 'id' | 'tier'>[], doneIds: Set<string>): boolean {
  return moments.some((m) => m.ply === ply && (m.tier ?? 'lesson') === 'lesson' && !doneIds.has(m.id));
}

export interface Verdict {
  quality: Quality;
  /** Evals from your side: the best you could get before the move, and what the move got. */
  beforeYou: number;
  afterYou: number;
  bestSan?: string;
  /** "Nf3 — Good, but less precise · +0.4 → +0.3" / "Qxb7 — Blunder · +0.5 → −2.6 (best was Bd2)". */
  text: string;
}

/**
 * The verdict on a move: what it kept compared with the best move from the same position, on the
 * app's own scale (gapBetween / qualityOfGap). `parent` is the engine's view of the position the
 * move was played from, `child` of the position after it; both are from the side to move.
 */
export function verdictFor(opts: { parent: PositionEval; child: PositionEval; uci: string; san: string; mover: Color; you: Color; bestSan?: string }): Verdict | undefined {
  const best = opts.parent.lines[0];
  if (!best) return undefined;
  if (!opts.child.terminal && !opts.child.lines.length) return undefined;
  const bestCp = scoreToCp(best.score);
  const playedCp = -positionCp(opts.child);
  const isTop = best.pv[0] === opts.uci;
  const quality = qualityOfGap(gapBetween(bestCp, playedCp), isTop);
  const view = (cp: number) => (opts.mover === opts.you ? cp : -cp);
  const beforeYou = view(bestCp);
  const afterYou = view(isTop ? bestCp : playedCp);
  const showBest = quality !== 'best' && quality !== 'equal' && opts.bestSan;
  return {
    quality,
    beforeYou,
    afterYou,
    bestSan: opts.bestSan,
    text: `${opts.san} — ${QUALITY_LABEL[quality]} · ${evalText(beforeYou)} → ${evalText(afterYou)}${showBest ? ` (best was ${opts.bestSan})` : ''}`,
  };
}

export interface TriedMove {
  uci: string;
  san: string;
  /** For sorting best-first: the eval for the side that played it. */
  moverCp: number;
  /** For showing: the eval from your side. */
  youCp: number;
  quality: Quality;
}

/** Moves tried from each position (keyed by FEN), each with its latest verdict. */
export type TriedMoves = Record<string, Record<string, TriedMove>>;

export function recordTry(tried: TriedMoves, fen: string, move: TriedMove): TriedMoves {
  const here = tried[fen]?.[move.uci];
  if (here && here.moverCp === move.moverCp && here.quality === move.quality) return tried;
  return { ...tried, [fen]: { ...tried[fen], [move.uci]: move } };
}

/** The moves tried from `fen`, best first. */
export function triedHere(tried: TriedMoves, fen: string): TriedMove[] {
  return Object.values(tried[fen] ?? {}).sort((a, b) => b.moverCp - a.moverCp || a.san.localeCompare(b.san));
}

/**
 * Where the current branch starts after a move is played at `index` (the number of moves shown
 * when it was played): a new branch where the line diverged or began, the same branch when the
 * move just extends the line.
 */
export function nextBranchStart(prevStart: number, index: number, lineLength: number, sameAsNext: boolean): number {
  if (sameAsNext) return prevStart;
  if (index === 0 || index < lineLength) return index;
  return prevStart;
}
