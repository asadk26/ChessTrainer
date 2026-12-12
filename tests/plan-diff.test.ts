// Plan explanations for small positional slips: compare what your side does in Stockfish's line and
// in yours, and say a contrast only when it holds both ways inside the same window.
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import {
  PLAN_MAX_REASONS,
  PLAN_MIN_GAP_CP,
  numbered,
  pickReasons,
  planDiff,
  planFacts,
  planFor,
  planText,
  type PlanExplanation,
  type PlanReason,
} from '../src/analysis/planDiff';
import { coachFromPositions } from '../src/analysis/pipeline';
import { playLine } from '../src/chess/board';
import { positionalBubbleLine, positionalCardLine } from '../src/coach/moveCard';
import type { Finding, MoveEval, PlyRecord, PositionEval } from '../src/domain/types';
import { fixtureGame } from './helpers';

const START = new Chess().fen();
const fenAfter = (sans: string[]) => {
  const c = new Chess();
  for (const s of sans) c.move(s);
  return c.fen();
};
/** SAN moves from a position to UCI. */
const ucis = (fen: string, sans: string[]) => {
  const c = new Chess(fen);
  return sans.map((s) => {
    const m = c.move(s);
    return m.from + m.to + (m.promotion ?? '');
  });
};
const diff = (fen: string, best: string[], played: string[], game?: string[]) =>
  planDiff({ fen, mover: new Chess(fen).turn(), best: ucis(fen, best), played: ucis(fen, played), game: game && ucis(fen, game) });
const features = (rs: PlanReason[]) => rs.map((r) => r.feature);

describe('the contrasts', () => {
  it('tempo: the same pawn twice (d3, then d4) where one move gets there', () => {
    const d = diff(START, ['d4', 'Nf6', 'Nf3', 'e6', 'Nc3', 'Be7'], ['d3', 'Nf6', 'Nf3', 'e6', 'd4', 'Be7']);
    const t = d.reasons.find((r) => r.feature === 'tempo')!;
    expect(t.clause).toBe('gets the d-pawn to d4 in one move (1.d4), where you spend two (1.d3, then 3.d4)');
    // d4 is the tempo point, so it isn't also told as a central pawn reached.
    expect(features(d.reasons)).not.toContain('center');
  });
  it('tempo across the game: your line does not go on, but you did', () => {
    const d = diff(START, ['d4', 'Nf6', 'Nf3', 'e6', 'Nc3', 'Be7'], ['d3', 'Nf6', 'Nf3', 'e6', 'Nc3', 'Be7'], ['d3', 'Nf6', 'Nf3', 'e6', 'd4', 'Be7']);
    expect(d.reasons.find((r) => r.feature === 'tempo')?.clause).toMatch(/then 3\.d4 in the game\)$/);
  });
  it('a central pawn reached in the best line and never in yours', () => {
    const d = diff(START, ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'], ['Nf3', 'd5', 'g3', 'Nf6', 'Bg2', 'e6']);
    expect(d.reasons.find((r) => r.feature === 'center')?.clause).toBe("gets a pawn to e4 (1.e4); your line doesn't in the next 3 moves");
  });
  it('a central pawn that is taken straight back did not get there', () => {
    // 3.d4 exd4: the pawn is gone at the end of the window.
    const d = diff(START, ['e4', 'e5', 'Nf3', 'Nc6', 'd4', 'exd4'], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']);
    expect(d.reasons.filter((r) => r.feature === 'center').map((r) => r.squares[0])).not.toContain('d4');
  });
  it('development: b3 prepares Bb2 on the long diagonal', () => {
    const d = diff(START, ['b3', 'e5', 'Bb2', 'Nc6', 'Nf3', 'Nf6'], ['d3', 'e5', 'Nf3', 'Nc6', 'g3', 'Nf6']);
    const dev = d.reasons.find((r) => r.feature === 'development')!;
    expect(dev.clause).toBe('prepares 2.Bb2, putting the bishop on the long diagonal; your line leaves that bishop on c1 in the next 3 moves');
    expect(dev.weight).toBeGreaterThan(2);
  });
  it('development only when your line leaves that same piece at home', () => {
    const d = diff(START, ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'], ['e3', 'd5', 'Nf3', 'Nc6', 'Bd3', 'Nf6']);
    expect(features(d.reasons)).not.toContain('development');
  });
  it('castling in the best line, not in yours (same window)', () => {
    const fen = fenAfter(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']);
    const castled = diff(fen, ['O-O', 'Nf6', 'd3', 'd6', 'c3', 'O-O'], ['d3', 'Nf6', 'c3', 'd6', 'h3', 'O-O']);
    expect(castled.reasons.find((r) => r.feature === 'castle')?.clause).toBe('castles (4.O-O); your line leaves your king in the centre in the next 3 moves');
    // Both lines castle within the window: no contrast.
    const both = diff(fen, ['O-O', 'Nf6', 'd3', 'd6', 'c3', 'O-O'], ['d3', 'Nf6', 'O-O', 'd6', 'h3', 'O-O']);
    expect(features(both.reasons)).not.toContain('castle');
  });
  it('pawn structure: your move leaves a weak pawn the best line never has (dxc3 doubles the c-pawns too)', () => {
    const fen = fenAfter(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nf6', 'Nc3', 'Bb4', 'O-O', 'Bxc3']);
    const d = diff(fen, ['dxc3', 'O-O', 'Bg5', 'd6', 'Re1', 'h6'], ['bxc3', 'O-O', 'd3', 'd6', 'Bg5', 'h6']);
    expect(d.reasons.find((r) => r.feature === 'structure')?.clause).toBe('avoids the isolated pawn on the a-file that 6.bxc3 leaves you with');
  });
  it('no positional reason when the lines end with different material', () => {
    // Your line drops the e5 pawn for nothing.
    const fen = fenAfter(['e4', 'e5', 'Nf3']);
    const d = diff(fen, ['Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3'], ['Bc5', 'Nxe5', 'Nf6', 'd4', 'Bb6', 'Bd3']);
    expect(d.materialDiffers).toBe(true);
    expect(d.reasons).toEqual([]);
  });
  it('moves are numbered from the position', () => {
    const fen = fenAfter(['e4']);
    expect(numbered(playLine(fen, ucis(fen, ['e5', 'Nf3', 'Nc6'])), fen)).toBe('1...e5 2.Nf3 Nc6');
  });
});

describe('picking what to say', () => {
  const r = (feature: PlanReason['feature'], weight: number): PlanReason => ({ feature, weight, clause: feature, moves: [], squares: [] });
  it('the strongest one or two that clear the bar', () => {
    expect(features(pickReasons([r('tempo', 3), r('development', 3), r('castle', 2)]))).toEqual(['tempo', 'development']);
    expect(pickReasons([r('center', 1)])).toEqual([]);
    expect(PLAN_MAX_REASONS).toBe(2);
  });
});

// ------------------------------------------------------------ the gate, on small made-up games

function tinyGame(opts: { bestCp: number; playedCp: number; listed?: number; findings?: Finding[]; cpBefore?: number }) {
  // 1.d3 (yours) where Stockfish wanted 1.d4.
  const fen = START;
  const p: PlyRecord = { ply: 1, moveNumber: 1, color: 'w', san: 'd3', uci: 'd2d3', from: 'd2', to: 'd3', fenBefore: fen, fenAfter: fenAfter(['d3']) } as PlyRecord;
  const best = ucis(fen, ['d4', 'Nf6', 'Nf3', 'e6', 'Nc3', 'Be7', 'Bf4', 'O-O', 'e3', 'd5']);
  const after = ucis(p.fenAfter, ['Nf6', 'Nf3', 'e6', 'd4', 'Be7', 'Bf4', 'O-O', 'e3', 'd5']);
  const lines = [{ depth: 12, score: { type: 'cp' as const, value: opts.bestCp }, pv: best }];
  if (opts.listed !== undefined) lines.push({ depth: 12, score: { type: 'cp', value: opts.listed }, pv: ['d2d3', ...after] });
  const positions: PositionEval[] = [
    { fen, depth: 12, lines },
    { fen: p.fenAfter, depth: 12, lines: [{ depth: 12, score: { type: 'cp', value: -opts.playedCp }, pv: after }] },
  ];
  const cpBefore = opts.cpBefore ?? opts.bestCp;
  const e = { ply: 1, color: 'w', cpBefore, cpAfter: cpBefore - (opts.bestCp - opts.playedCp), isBest: false, bestSan: 'd4', bestUci: 'd2d4', winBefore: 0, winAfter: 0, winDrop: 0 } as unknown as MoveEval;
  // Verdict: the app's own scale from the win-percentage drop.
  const win = (cp: number) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  e.winBefore = win(e.cpBefore);
  e.winAfter = win(e.cpAfter);
  e.winDrop = e.winBefore - e.winAfter;
  return { plies: [p], userColor: 'w' as const, findings: opts.findings ?? [], analysis: { positions, moves: [e] } };
}

describe('which moves get a plan', () => {
  it('an inaccuracy with a clear contrast: the plan', () => {
    const x = planFor(tinyGame({ bestCp: 60, playedCp: -20 }), 1)!;
    expect(x.kind).toBe('plan');
    expect(planText(x)).toBe(
      'Stockfish preferred 1.d4: it gets the d-pawn to d4 in one move (1.d4), where you spend two (1.d3, then 3.d4). It also develops the knight to c3 (3.Nc3); your line leaves it on b1 in the next 5 moves.',
    );
  });
  it('less than 0.4 pawns worse, or among the near-equal alternatives: the fallback', () => {
    const near = planFor(tinyGame({ bestCp: 60, playedCp: -20, listed: 60 - PLAN_MIN_GAP_CP + 10 }), 1)!;
    expect(near.kind).toBe('fallback');
    expect(near.fallbackWhy).toBe('near_equal');
    expect(planText(near)).toBe("Stockfish preferred 1.d4. Small difference — nothing simple explains it within the next 5 moves. See Stockfish's plan on the board.");
  });
  it('a trusted tactical finding keeps its own coaching; a heuristic guess does not block the plan', () => {
    const tactic = { kind: 'weakness', category: 'blunder', ply: 1, severity: 2, confidence: 'high', evidence: '', facts: {} } as Finding;
    expect(planFor(tinyGame({ bestCp: 60, playedCp: -20, findings: [tactic] }), 1)).toBeUndefined();
    const guess = { ...tactic, category: 'premature_attack', confidence: 'medium' } as Finding;
    expect(planFor(tinyGame({ bestCp: 60, playedCp: -20, findings: [guess] }), 1)?.kind).toBe('plan');
  });
  it('nothing from an already lost position, and not for blunders', () => {
    expect(planFor(tinyGame({ bestCp: -350, playedCp: -450 }), 1)).toBeUndefined();
    expect(planFor(tinyGame({ bestCp: 60, playedCp: -400 }), 1)).toBeUndefined();
  });
});

// ------------------------------------------------------------ the words on the card

describe('the card', () => {
  const base: PlanExplanation = {
    kind: 'plan',
    reasons: [
      { feature: 'center', weight: 2, clause: "gets a pawn to d4 (9.d4); your line doesn't in the next 5 moves", moves: ['9.d4'], squares: ['d4'] },
      { feature: 'castle', weight: 2, clause: 'castles (10.O-O); your line leaves your king in the centre in the next 5 moves', moves: ['10.O-O'], squares: ['g1'] },
    ],
    bestLabel: '8.b3',
    playedLabel: '8.d3',
    window: 10,
    planMoves: [],
    bestLine: '',
    playedLine: '',
    bestCp: 101,
    playedCp: 0,
  };
  it('one or two reasons, then the numbers; no AI involved', () => {
    expect(positionalCardLine({ move: '8.d3', label: 'Inaccuracy', plan: base, bestSan: 'b3', bestCp: 101, playedCp: 0 })).toEqual({
      source: 'plan',
      text: "8.d3 — Inaccuracy. Stockfish preferred 8.b3: it gets a pawn to d4 (9.d4); your line doesn't in the next 5 moves. It also castles (10.O-O); your line leaves your king in the centre in the next 5 moves. (+1.0 vs 0.0)",
    });
  });
  it('a concrete reason beats the fallback; the fallback never invents one', () => {
    const fb: PlanExplanation = { ...base, kind: 'fallback', reasons: [], fallbackWhy: 'material' };
    expect(positionalCardLine({ move: '8.d3', label: 'Inaccuracy', plan: fb, concreteWhy: 'it leaves you a pawn better off', bestSan: 'b3', bestCp: 101, playedCp: 0 })).toEqual({
      source: 'concrete',
      text: '8.d3 — Inaccuracy. b3 was stronger: it leaves you a pawn better off. (+1.0 vs 0.0)',
    });
    expect(positionalCardLine({ move: '8.d3', label: 'Inaccuracy', plan: fb, bestSan: 'b3', bestCp: 101, playedCp: 0 }).text).toBe(
      "8.d3 — Inaccuracy. Stockfish preferred 8.b3. Small difference — nothing simple explains it within the next 5 moves. See Stockfish's plan on the board. (+1.0 vs 0.0)",
    );
  });
  it("the bubble above the board says the same thing as the card, in one sentence", () => {
    expect(positionalBubbleLine({ plan: base, bestSan: 'b3' })).toBe("b3 (green arrow) was stronger: it gets a pawn to d4 (9.d4); your line doesn't in the next 5 moves.");
    const fb: PlanExplanation = { ...base, kind: 'fallback', reasons: [], fallbackWhy: 'no_contrast' };
    expect(positionalBubbleLine({ plan: fb, concreteWhy: 'it wins a pawn', bestSan: 'b3' })).toBe('b3 (green arrow) was stronger: it wins a pawn.');
    expect(positionalBubbleLine({ plan: fb, bestSan: 'b3' })).toBe('Stockfish preferred b3 (green arrow) — a small difference, with no simple reason.');
  });
  it('the AI coach gets the same facts, never the source of them', () => {
    const f = planFacts(base);
    expect(f.reasons.map((r) => r.feature)).toEqual(['center', 'castle']);
    expect(f.builtInText).toBe(planText(base));
  });
});

describe('alex-y0675, 8.d3 (stored depth-12 lines)', () => {
  const { game, positions } = fixtureGame('alex-game');
  const coached = coachFromPositions(game, positions, []).game;
  const x = planFor(coached, 15)!;
  it('says what the stored lines show, and no tactic', () => {
    expect(coached.plies[14].san).toBe('d3');
    expect(x.kind).toBe('plan');
    expect(planText(x)).toBe("Stockfish preferred 8.b3: it gets a pawn to d4 (9.d4); your line doesn't in the next 5 moves.");
    expect(x.planMoves.map((m) => m.label)).toEqual(['8.b3', '9.d4', '10.e4', '11.Re1']);
    expect(coached.findings.filter((f) => f.ply === 15 && f.confidence !== 'low' && f.facts.pattern)).toEqual([]);
  });
});
