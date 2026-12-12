// Plan explanations for small positional inaccuracies, without AI.
//
// Two short lines from the same position, both with Stockfish's best play for both sides:
//   - the best line: Stockfish's move and its continuation;
//   - your line: the move you played and Stockfish's continuation after it.
// We compare what YOUR side does in each line (the moves, not the final positions), and only state
// a contrast that holds both ways inside the same window: "the best line castles" only when your
// line doesn't castle within those half-moves. Four features: tempo (the same pawn or piece moved
// twice to get where one move gets it), a central pawn reached, a minor piece developed, castling.
// When nothing clears the bar, the honest fallback says so. Tactics never come through here: a
// move with a trusted tactical finding keeps its own explanation.
import type { Color, Finding, MoveEval, PieceType, PlyRecord, PositionEval, SequenceFrame } from '../domain/types';
import { Chess } from 'chess.js';
import { PIECE_NAME, materialBalance, pawnWeaknesses, pieceAt, playLine } from '../chess/board';
import { isStateFinding } from '../coach/report';
import { alreadyLost, MATE_CP, scoreToCp } from './evaluation';
import { verdictOf } from './engineReview';
import { HEURISTIC_CATEGORIES } from './heuristic';

// ------------------------------------------------------------ thresholds and weights (one place)

/** Half-moves compared in each line (about five moves for each side). */
export const PLAN_WINDOW = 10;
/**
 * What the best line does must happen soon (within your first three moves of it) to be told as the
 * reason for this move; your line not doing it is still checked over the whole window.
 */
export const PLAN_SOON = 6;
/** Shorter than this after any extension, and the lines can't show a plan: fallback. */
export const PLAN_MIN_WINDOW = 6;
/** Your move must be at least this much worse than Stockfish's (centipawns, stored depth). */
export const PLAN_MIN_GAP_CP = 40;
/** "Small mistake": a mistake by the verdict, but no bigger than this (centipawns). */
export const PLAN_SMALL_MISTAKE_MAX_CP = 150;
/** How much each contrast counts; a reason needs PLAN_MIN_WEIGHT, and at most two are said. */
export const PLAN_WEIGHTS = { tempo: 3, centerPawn: 2, sidePawn: 1, development: 2, longDiagonal: 1, prepares: 1, castle: 2, structure: 2 } as const;
export const PLAN_MIN_WEIGHT = 2;
/** Material difference (points) between the lines that makes it a material question, not a plan. */
export const PLAN_MATERIAL_DIFF = 1;
export const PLAN_MAX_REASONS = 2;
/**
 * These are opening and early-middlegame ideas: central pawns, tempo and castling stop meaning much
 * later on (a pawn reaching e4 on move 40 is an endgame detail). The decision's move number must be
 * at most this.
 */
export const PLAN_LAST_MOVE = { center: 15, tempo: 15, development: 20, castle: 20 } as const;
/** Moves of yours from Stockfish's line drawn as numbered arrows in "Show the plan". */
export const PLAN_ARROWS = 4;

export type PlanFeature = 'tempo' | 'center' | 'development' | 'castle' | 'structure';

export interface PlanReason {
  feature: PlanFeature;
  weight: number;
  /** Clause after "it" ("gets the d-pawn to d4 in one move (9.d4), …"). */
  clause: string;
  /** Moves the reason is about, as numbered labels from the lines. */
  moves: string[];
  squares: string[];
}

export interface PlanExplanation {
  kind: 'plan' | 'fallback';
  reasons: PlanReason[];
  /** "8.b3" */
  bestLabel: string;
  /** "8.d3" */
  playedLabel: string;
  /** Half-moves actually compared. */
  window: number;
  /** Your moves in Stockfish's line, for the numbered arrows. */
  planMoves: { uci: string; label: string }[];
  /** The best line, numbered ("8.b3 Ng6 9.d4 O-O …"), cut at the window. */
  bestLine: string;
  /** Your line, numbered, cut at the window. */
  playedLine: string;
  /** Centipawns, your side: Stockfish's move and yours. */
  bestCp: number;
  playedCp: number;
  /** Why it is the fallback (for tests and the AI context). */
  fallbackWhy?: 'small_gap' | 'near_equal' | 'short_lines' | 'no_contrast' | 'material';
}

// ------------------------------------------------------------ the two lines, from your side

interface Step {
  /** Index in the line (0 = the first move). */
  k: number;
  /** Identity of the piece: the square it stood on at the start of the line. */
  id: string;
  piece: PieceType;
  from: string;
  to: string;
  san: string;
  label: string;
  castle: boolean;
}

interface Walk {
  frames: SequenceFrame[];
  /** Your moves only. */
  mine: Step[];
  /** Position before each half-move and after the last (length frames + 1). */
  fens: string[];
  /** Where each of your pieces (by id) stands after each half-move k (index k + 1; index 0 = start). */
  squares: Map<string, string>[];
}

/** "9.d4", "9...Nf6": numbered from the line's starting position. */
function labelAt(fen: string, san: string): string {
  const [, turn, , , , full] = fen.split(' ');
  return `${full}${turn === 'w' ? '.' : '...'}${san}`;
}

export function numbered(frames: SequenceFrame[], startFen: string): string {
  return frames
    .map((f, k) => {
      const before = k === 0 ? startFen : frames[k - 1].fen;
      const turn = before.split(' ')[1];
      return turn === 'w' || k === 0 ? labelAt(before, f.san) : f.san;
    })
    .join(' ');
}

/** Play a line and follow your pieces through it (by where each started), castling rook included. */
export function walk(fen: string, ucis: string[], mover: Color, max: number): Walk {
  const frames = playLine(fen, ucis, max);
  const fens = [fen, ...frames.map((f) => f.fen)];
  const ids = new Map<string, string>(); // current square -> id
  const mine: Step[] = [];
  const squares: Map<string, string>[] = [];
  const snap = () => {
    const m = new Map<string, string>();
    for (const [sq, id] of ids) m.set(id, sq);
    return m;
  };
  for (const row of new Chess(fen).board()) for (const p of row) if (p && p.color === mover) ids.set(p.square, p.square);
  squares.push(snap());
  for (let k = 0; k < frames.length; k++) {
    const f = frames[k];
    const before = fens[k];
    const p = pieceAt(before, f.from);
    if (!p) continue;
    if (p.color === mover) {
      const id = ids.get(f.from) ?? f.from;
      ids.delete(f.from);
      ids.set(f.to, id);
      const castle = p.type === 'k' && Math.abs(f.from.charCodeAt(0) - f.to.charCodeAt(0)) === 2;
      if (castle) {
        const rank = f.from[1];
        const [rf, rt] = f.to[0] === 'g' ? [`h${rank}`, `f${rank}`] : [`a${rank}`, `d${rank}`];
        const rid = ids.get(rf) ?? rf;
        ids.delete(rf);
        ids.set(rt, rid);
      }
      mine.push({ k, id, piece: p.type, from: f.from, to: f.to, san: f.san, label: labelAt(before, f.san), castle });
    } else {
      ids.delete(f.to); // one of yours taken there (en passant aside)
    }
    squares.push(snap());
  }
  return { frames, mine, fens, squares };
}

/** The piece is on `sq` at the end of the window (after half-move w). */
const standsAtEnd = (x: Walk, id: string, sq: string, w: number) => x.squares[Math.min(w, x.squares.length - 1)]?.get(id) === sq;
/** The piece still exists at the end of the window. */
const aliveAtEnd = (x: Walk, id: string, w: number) => !!x.squares[Math.min(w, x.squares.length - 1)]?.get(id);

/** One of your pawns on that square's file, on it or further up the board. */
const pawnAtOrBeyond = (fen: string, sq: string, mover: Color) => {
  const r = Number(sq[1]);
  for (let k = 0; k < 8; k++) {
    const rank = mover === 'w' ? r + k : r - k;
    if (rank < 1 || rank > 8) break;
    if (myPawnOn(fen, `${sq[0]}${rank}`, mover)) return true;
  }
  return false;
};

const myPawnOn = (fen: string, sq: string, mover: Color) => {
  const p = pieceAt(fen, sq);
  return !!p && p.type === 'p' && p.color === mover;
};

/** Squares a central pawn advance aims for, by weight. */
function centralTargets(mover: Color): { square: string; weight: number }[] {
  const r = mover === 'w' ? '4' : '5';
  return [
    { square: `d${r}`, weight: PLAN_WEIGHTS.centerPawn },
    { square: `e${r}`, weight: PLAN_WEIGHTS.centerPawn },
    { square: `c${r}`, weight: PLAN_WEIGHTS.sidePawn },
    { square: `f${r}`, weight: PLAN_WEIGHTS.sidePawn },
  ];
}

const LONG_DIAGONAL = (sq: string) => {
  const f = sq.charCodeAt(0) - 97;
  const r = Number(sq[1]) - 1;
  return f === r || f + r === 7;
};

/** Squares a bishop passes through from `from` to `to` (excluding `from`, including `to`). */
function diagonalPath(from: string, to: string): string[] {
  const df = Math.sign(to.charCodeAt(0) - from.charCodeAt(0));
  const dr = Math.sign(Number(to[1]) - Number(from[1]));
  const out: string[] = [];
  let f = from.charCodeAt(0);
  let r = Number(from[1]);
  for (let i = 0; i < 8; i++) {
    f += df;
    r += dr;
    out.push(`${String.fromCharCode(f)}${r}`);
    if (out.at(-1) === to) break;
  }
  return out;
}

const backRank = (mover: Color) => (mover === 'w' ? '1' : '8');
const canCastle = (fen: string, mover: Color) => {
  const rights = fen.split(' ')[2] ?? '-';
  return mover === 'w' ? /[KQ]/.test(rights) : /[kq]/.test(rights);
};

// ------------------------------------------------------------ the four contrasts

export interface PlanLines {
  /** Position before your move. */
  fen: string;
  mover: Color;
  /** Stockfish's move and its continuation (UCI). */
  best: string[];
  /** Your move and Stockfish's continuation after it (UCI). */
  played: string[];
  /** What you actually played next in the game, from your move on (UCI), for tempo across the game. */
  game?: string[];
  window?: number;
}

export interface PlanDiff {
  reasons: PlanReason[];
  window: number;
  best: Walk;
  played: Walk;
  /** The lines differ in material: the move is about material, not a plan. */
  materialDiffers: boolean;
}

/** All contrasts between the two lines, strongest first (not yet cut to the top two). */
export function planDiff(input: PlanLines): PlanDiff {
  const max = input.window ?? PLAN_WINDOW;
  const n = Math.min(max, input.best.length, input.played.length);
  const A = walk(input.fen, input.best, input.mover, n);
  const B = walk(input.fen, input.played, input.mover, n);
  const G = input.game ? walk(input.fen, input.game, input.mover, n) : undefined;
  const w = Math.min(A.frames.length, B.frames.length);
  const reasons: PlanReason[] = [];
  const movesIn = (x: Walk, id: string) => x.mine.filter((s) => s.id === id && s.k < w);
  const halfMoves = Math.ceil(w / 2);
  const inMoves = `in the next ${halfMoves} moves`;

  // 1. Tempo: your move starts a two-move trip (in your line, or in the game) that Stockfish's line
  // makes in one move with the same pawn or piece.
  const moveNo = Number(input.fen.split(' ')[5] ?? '1');
  const first = B.mine[0];
  if (first && !first.castle && ['p', 'n', 'b'].includes(first.piece) && moveNo <= PLAN_LAST_MOVE.tempo) {
    for (const trip of [B, G].filter((x): x is Walk => !!x)) {
      const again = movesIn(trip, first.id);
      if (again.length < 2) continue;
      const dest = again[1].to;
      const oneMove = movesIn(A, first.id);
      // …and it is still there at the end of the window (not traded off straight away).
      if (oneMove.length !== 1 || oneMove[0].k >= PLAN_SOON || oneMove[0].to !== dest || !standsAtEnd(A, first.id, dest, w)) continue;
      const what = first.piece === 'p' ? `the ${first.from[0]}-pawn` : `the ${PIECE_NAME[first.piece]}`;
      const where = trip === G ? `${again[1].label} in the game` : again[1].label;
      reasons.push({
        feature: 'tempo',
        weight: PLAN_WEIGHTS.tempo,
        clause: `gets ${what} to ${dest} in one move (${oneMove[0].label}), where you spend two (${again[0].label}, then ${where})`,
        moves: [oneMove[0].label, again[0].label, again[1].label],
        squares: [dest],
      });
      break;
    }
  }

  // 2. A central pawn reached in the best line, never in yours (within the window).
  const tempoSquares = new Set(reasons.flatMap((r) => r.squares));
  for (const t of moveNo <= PLAN_LAST_MOVE.center ? centralTargets(input.mover) : []) {
    if (tempoSquares.has(t.square) || myPawnOn(input.fen, t.square, input.mover)) continue;
    const step = A.mine.find((s) => s.k < Math.min(w, PLAN_SOON) && s.piece === 'p' && s.to === t.square);
    // A pawn that is taken straight back (14.d4 Bxd4) didn't get there in any useful sense; one that
    // went on (e4, later e5) did.
    if (!step || !pawnAtOrBeyond(A.fens[w], t.square, input.mover)) continue;
    if (B.fens.slice(0, w + 1).some((f) => myPawnOn(f, t.square, input.mover))) continue;
    reasons.push({ feature: 'center', weight: t.weight, clause: `gets a pawn to ${t.square} (${step.label}); your line doesn't ${inMoves}`, moves: [step.label], squares: [t.square] });
  }

  // 3. Development: a knight or bishop still at home goes out in the best line and stays at home in yours.
  const home = backRank(input.mover);
  const developed = new Set<string>();
  for (const step of moveNo <= PLAN_LAST_MOVE.development ? A.mine : []) {
    if (step.k >= Math.min(w, PLAN_SOON) || (step.piece !== 'n' && step.piece !== 'b') || step.id[1] !== home || step.from !== step.id || developed.has(step.id)) continue;
    if (movesIn(B, step.id).length || !aliveAtEnd(A, step.id, w)) continue;
    developed.add(step.id);
    const long = step.piece === 'b' && LONG_DIAGONAL(step.to);
    // The best move itself is the pawn move that opens the way (b3 for Bb2, g3 for Bg2).
    const opener = A.mine[0];
    const prepares = step.piece === 'b' && opener && opener.piece === 'p' && opener.k === 0 && diagonalPath(step.from, step.to).includes(opener.from);
    const piece = PIECE_NAME[step.piece];
    const where = long ? `, putting the ${piece} on the long diagonal` : '';
    reasons.push({
      feature: 'development',
      weight: PLAN_WEIGHTS.development + (long ? PLAN_WEIGHTS.longDiagonal : 0) + (prepares ? PLAN_WEIGHTS.prepares : 0),
      clause: prepares
        ? `prepares ${step.label}${where}; your line leaves that ${piece} on ${step.from} ${inMoves}`
        : `develops the ${piece} to ${step.to} (${step.label})${where}; your line leaves it on ${step.from} ${inMoves}`,
      moves: [step.label],
      squares: [step.to],
    });
  }

  // 4. Castling in the best line, not in yours.
  if (canCastle(input.fen, input.mover) && moveNo <= PLAN_LAST_MOVE.castle) {
    const c = A.mine.find((s) => s.k < Math.min(w, PLAN_SOON) && s.castle);
    if (c && !B.mine.some((s) => s.k < w && s.castle)) {
      reasons.push({ feature: 'castle', weight: PLAN_WEIGHTS.castle, clause: `castles (${c.label}); your line leaves your king in the centre ${inMoves}`, moves: [c.label], squares: [c.to] });
    }
  }

  // 5. Pawn structure: your move itself leaves doubled or isolated pawns on a file, still there at the
  // end of your line, while the best line doesn't have them on that file.
  const weakFiles = (f: string) => {
    const pw = pawnWeaknesses(f, input.mover);
    return { doubled: new Set(pw.doubled.map((q) => q[0])), isolated: new Set(pw.isolated.map((q) => q[0])) };
  };
  if (B.fens.length > 1 && first) {
    const start = weakFiles(input.fen);
    const now = weakFiles(B.fens[1]);
    const endB = weakFiles(B.fens[w]);
    // "Avoids" only if the best line never has that weakness on that file along the way.
    const alongA = A.fens.slice(1, w + 1).map(weakFiles);
    for (const kind of ['doubled', 'isolated'] as const) {
      const file = [...now[kind]].find((f) => !start[kind].has(f) && endB[kind].has(f) && !alongA.some((x) => x[kind].has(f)));
      if (!file) continue;
      reasons.push({
        feature: 'structure',
        weight: PLAN_WEIGHTS.structure,
        clause: `avoids the ${kind} pawn${kind === 'doubled' ? 's' : ''} on the ${file}-file that ${first.label} leaves you with`,
        moves: [first.label],
        squares: [],
      });
      break;
    }
  }

  reasons.sort((a, b) => b.weight - a.weight);
  // When material differs between the lines, that is what the move is about: no positional reason
  // then. Judged where the captures are over (past the window if a trade is still going on), on the
  // full stored lines, so 12.exd5 with …Nxd5 still to come doesn't count as a pawn won.
  const settled = (ucis: string[]) => {
    const fs = playLine(input.fen, ucis);
    let k = Math.min(w, fs.length);
    while (k < fs.length && (fs[k - 1]?.san.includes('x') || fs[k]?.san.includes('x'))) k++;
    return materialBalance(k === 0 ? input.fen : fs[k - 1].fen, input.mover);
  };
  // Only when it points the same way as the evaluation (the best line ahead in material): your line
  // a pawn up and still worse is compensation, not "a material question" (as in compareLines).
  const materialDiffers = settled(input.best) - settled(input.played) >= PLAN_MATERIAL_DIFF;
  return { reasons: materialDiffers ? [] : reasons, window: w, best: A, played: B, materialDiffers };
}

/** The reasons worth saying: weight PLAN_MIN_WEIGHT or more, at most PLAN_MAX_REASONS. */
export function pickReasons(rs: PlanReason[]): PlanReason[] {
  return rs.filter((r) => r.weight >= PLAN_MIN_WEIGHT).slice(0, PLAN_MAX_REASONS);
}

// ------------------------------------------------------------ which moves, and the gate

interface GameLike {
  plies: PlyRecord[];
  userColor: Color;
  findings: Finding[];
  analysis?: { positions: PositionEval[]; moves: MoveEval[] };
}

/** A finding that explains the move concretely (a tactic, a lost piece…): those keep their own coaching. */
const trustedTactic = (f: Finding) => f.kind === 'weakness' && f.confidence !== 'low' && !isStateFinding(f) && (!HEURISTIC_CATEGORIES.includes(f.category) || !!f.facts.pattern);

/** Whether this move of yours is a small positional slip the plan comparison is for. */
export function planEligible(game: GameLike, ply: number): boolean {
  const p = game.plies[ply - 1];
  const e = game.analysis?.moves[ply - 1];
  if (!p || !e || p.color !== game.userColor || e.isBest || !e.bestSan) return false;
  const v = verdictOf(e);
  if (v !== 'inaccuracy' && !(v === 'mistake' && e.cpBefore - e.cpAfter <= PLAN_SMALL_MISTAKE_MAX_CP)) return false;
  if (alreadyLost(e) || Math.abs(e.cpBefore) >= MATE_CP - 1000 || Math.abs(e.cpAfter) >= MATE_CP - 1000) return false;
  return !game.findings.some((f) => f.ply === ply && trustedTactic(f));
}

/**
 * The plan explanation for one of your moves, or undefined when the move isn't a small positional
 * slip (tactics, blunders, lost positions keep their own coaching). Pure: from the stored lines.
 */
export function planFor(game: GameLike, ply: number): PlanExplanation | undefined {
  if (!planEligible(game, ply)) return undefined;
  const p = game.plies[ply - 1];
  const before = game.analysis!.positions[ply - 1];
  const after = game.analysis!.positions[ply];
  if (!before?.lines[0]?.pv.length) return undefined;
  const bestPv = [...before.lines[0].pv, ...(before.planExt ?? [])];
  const playedPv = [p.uci, ...(after?.lines[0]?.pv ?? []), ...(after?.planExt ?? [])];
  const bestCp = scoreToCp(before.lines[0].score);
  // Your move's own score when Stockfish listed it among its candidates (same search), else the
  // evaluation after it.
  const listed = before.lines.find((l) => l.pv[0] === p.uci);
  const playedCp = listed ? scoreToCp(listed.score) : game.analysis!.moves[ply - 1].cpAfter;
  const game_ = game.plies.slice(ply - 1, ply - 1 + PLAN_WINDOW).map((q) => q.uci);
  const d = planDiff({ fen: p.fenBefore, mover: p.color, best: bestPv, played: playedPv, game: game_ });
  const planMoves = d.best.mine.slice(0, PLAN_ARROWS).map((s) => ({ uci: `${s.from}${s.to}`, label: s.label }));
  const base = {
    bestLabel: labelAt(p.fenBefore, d.best.frames[0]?.san ?? game.analysis!.moves[ply - 1].bestSan!),
    playedLabel: labelAt(p.fenBefore, p.san),
    window: d.window,
    planMoves,
    bestLine: numbered(d.best.frames.slice(0, d.window), p.fenBefore),
    playedLine: numbered(d.played.frames.slice(0, d.window), p.fenBefore),
    bestCp,
    playedCp,
  };
  const fallback = (why: PlanExplanation['fallbackWhy']): PlanExplanation => ({ ...base, kind: 'fallback', reasons: [], fallbackWhy: why });
  if (bestCp - playedCp < PLAN_MIN_GAP_CP) return fallback(listed ? 'near_equal' : 'small_gap');
  if (d.window < PLAN_MIN_WINDOW) return fallback('short_lines');
  if (d.materialDiffers) return fallback('material');
  const reasons = pickReasons(d.reasons);
  return reasons.length ? { ...base, kind: 'plan', reasons } : fallback('no_contrast');
}

/** Plies whose stored lines are too short for the plan comparison (to extend with a quick search). */
export function plansToExtend(game: GameLike): { ply: number; index: number }[] {
  const out: { ply: number; index: number }[] = [];
  for (let ply = 1; ply <= game.plies.length; ply++) {
    if (!planEligible(game, ply)) continue;
    const before = game.analysis!.positions[ply - 1];
    const after = game.analysis!.positions[ply];
    if ((before?.lines[0]?.pv.length ?? 0) + (before?.planExt?.length ?? 0) < PLAN_WINDOW) out.push({ ply, index: ply - 1 });
    if (after && (after.lines[0]?.pv.length ?? 0) + (after.planExt?.length ?? 0) < PLAN_WINDOW - 1) out.push({ ply, index: ply });
  }
  return out.filter((x, k) => out.findIndex((y) => y.index === x.index) === k);
}

// ------------------------------------------------------------ the words

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Stockfish preferred 8.b3: it prepares 11.Bb2, …. It also gets …" (or the honest fallback). */
export function planText(x: PlanExplanation): string {
  if (x.kind === 'fallback') {
    return `Stockfish preferred ${x.bestLabel}. Small difference — nothing simple explains it within the next ${Math.max(1, Math.ceil(x.window / 2))} moves. See Stockfish's plan on the board.`;
  }
  const [a, b] = x.reasons;
  return `Stockfish preferred ${x.bestLabel}: it ${a.clause}.${b ? ` It also ${b.clause}.` : ''}`;
}

/** The facts the AI coach may use for this move (and nothing else positional). */
export function planFacts(x: PlanExplanation) {
  return {
    kind: x.kind,
    stockfishMove: x.bestLabel,
    yourMove: x.playedLabel,
    halfMovesCompared: x.window,
    stockfishLine: x.bestLine,
    yourLine: x.playedLine,
    reasons: x.reasons.map((r) => ({ feature: r.feature, text: cap(r.clause), moves: r.moves, squares: r.squares })),
    builtInText: planText(x),
  };
}
