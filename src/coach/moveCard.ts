// The one-line card for a move of yours that Stockfish rates below its choice.
import { formatCp } from '../analysis/evaluation';
import { attackersOf, playLine } from '../chess/board';
import type { Color } from '../domain/types';
import { SWING_KEYS, type LineComparison } from '../analysis/compareLines';
import { planText, type PlanExplanation } from '../analysis/planDiff';

/** Evaluations everywhere in the review are from your side; this is said once, in a legend. */
export const EVAL_LEGEND = 'Numbers are from your side: + means you’re better, − worse (1.0 ≈ a pawn).';

/** "5.Qb3 — Inaccuracy. Bxb7 was stronger: it leaves you a pawn better off. (+2.5 vs +1.2)" */
export function moveCardLine(c: { move: string; label: string; bestSan: string; why?: string; bestCp: number; playedCp: number }): string {
  return `${c.move} — ${c.label}. ${betterLine(c.bestSan, c.why)} (${formatCp(c.bestCp)} vs ${formatCp(c.playedCp)})`;
}

/** "Bxb7 was stronger: it leaves you a pawn better off." */
export function betterLine(bestSan: string, why?: string): string {
  return `${bestSan} was stronger${why ? `: ${why}` : ''}.`;
}

/** Plain words for how good a position is for one side, from that side's (positive) number. */
function band(cp: number): string {
  return cp >= 300 ? 'winning' : cp >= 120 ? 'clearly better' : 'slightly better';
}

/**
 * An evaluation that names the side, with your number: "Black slightly better (you −0.5)".
 * For lines about the opponent's moves, where "you're slightly worse" would be ambiguous.
 */
export function sideEvalText(cpForYou: number, you: 'w' | 'b'): string {
  const mine = `you ${formatCp(cpForYou)}`;
  if (Math.abs(cpForYou) < 40) return `about equal (${mine})`;
  const better = cpForYou > 0 ? you : you === 'w' ? 'b' : 'w';
  return `${better === 'w' ? 'White' : 'Black'} ${band(Math.abs(cpForYou))} (${mine})`;
}

/**
 * When the move removed a guard (removed_defender on `square`) and Stockfish's move keeps that square
 * at least as well guarded: "it keeps d5 guarded". Otherwise undefined (say nothing rather than guess).
 */
export function keepsGuardWhy(fenBefore: string, bestUci: string | undefined, square: string | undefined, mover: Color): string | undefined {
  if (!bestUci || !square) return undefined;
  const after = playLine(fenBefore, [bestUci], 1)[0]?.fen;
  if (!after) return undefined;
  return attackersOf(after, square, mover).length >= attackersOf(fenBefore, square, mover).length ? `it keeps ${square} guarded` : undefined;
}

/**
 * The card for a small positional slip of yours (planFor): Stockfish's plan in words when the two
 * lines show a clear contrast; otherwise a concrete reason from the line comparison (material, king
 * safety…) when it has one; otherwise the honest fallback. Never needs the AI coach.
 */
export function positionalCardLine(c: {
  move: string;
  label: string;
  plan: PlanExplanation;
  /** The existing comparison's reason, only when it is concrete (SWING_KEYS). */
  concreteWhy?: string;
  bestSan: string;
  bestCp: number;
  playedCp: number;
}): { text: string; source: 'plan' | 'concrete' | 'fallback' } {
  const evals = `(${formatCp(c.bestCp)} vs ${formatCp(c.playedCp)})`;
  if (c.plan.kind === 'plan') return { text: `${c.move} — ${c.label}. ${planText(c.plan)} ${evals}`, source: 'plan' };
  if (c.concreteWhy) return { text: moveCardLine({ move: c.move, label: c.label, bestSan: c.bestSan, why: c.concreteWhy, bestCp: c.bestCp, playedCp: c.playedCp }), source: 'concrete' };
  return { text: `${c.move} — ${c.label}. ${planText(c.plan)} ${evals}`, source: 'fallback' };
}

/**
 * The bubble's one sentence for the same move, so it never contradicts the card: the plan's main
 * reason, else the concrete reason, else an honest "small difference".
 */
export function positionalBubbleLine(c: { plan: PlanExplanation; concreteWhy?: string; bestSan: string }): string {
  const best = `${c.bestSan} (green arrow)`;
  if (c.plan.kind === 'plan' && c.plan.reasons[0]) return betterLine(best, `it ${c.plan.reasons[0].clause}`);
  if (c.concreteWhy) return betterLine(best, c.concreteWhy);
  return `Stockfish preferred ${best} — a small difference, with no simple reason.`;
}

/** The comparison's "why", only when it rests on something concrete (material, king, a piece lost…). */
export function concreteWhy(cmp: LineComparison | undefined): string | undefined {
  if (!cmp?.clear || !cmp.why) return undefined;
  return cmp.reasons.some((r) => r.favors === 'preferred' && SWING_KEYS.includes(r.key)) ? cmp.why : undefined;
}
