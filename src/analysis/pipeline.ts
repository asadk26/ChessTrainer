// Orchestrates: engine facts -> findings -> teaching moments -> report -> drills.
import type { Color, Drill, Finding, MoveEval, PieceType, PlyRecord, PositionEval, StoredGame } from '../domain/types';
import type { Engine } from '../engine/types';
import { analyzeWithEngine, buildMoveEvals } from './analyzeGame';
import { detectFindings } from './detectors';
import { buildContexts } from './context';
import { explainMove } from './explain';
import type { MoveExplanation } from '../domain/types';
import { buildMoments, isStateFinding, type PriorGameFindings } from './moments';
import { buildReport } from '../coach/report';
import { endingNote } from '../coach/ending';
import { resultFor, userOutcome } from '../chess/outcome';
import { generateDrills } from '../drills/generate';
import { moveLabel, pgnStartTimeFromText } from '../chess/pgn';
import { COLOR_NAME, PIECE_NAME, playLine } from '../chess/board';
import { PATTERN_PHRASE, backRankStands, detectPattern, withLuft, type PatternHit } from './patterns';
import { positionCp } from './evaluation';
import { missedLine, unpunished } from '../coach/turningPoints';
import { verdictOf } from './engineReview';
import { findLuckyEscapes } from './luckyEscapes';
import { decisiveDrop } from './rootCause';
import { HEURISTIC_CATEGORIES } from './heuristic';
import { PLAN_WINDOW, plansToExtend } from './planDiff';

const startTimes = new Map<string, number | undefined>();

/**
 * Chronological key: when the game was played. The PGN's UTC start time when it has one (also
 * read from the stored PGN of games imported before it was kept); otherwise the PGN date, with the
 * import time of day as a tie-break; otherwise the import time.
 */
export function gamePlayedAt(g: Pick<StoredGame, 'headers' | 'importedAt'> & { pgn?: string }): number {
  if (g.headers.playedAt) return g.headers.playedAt;
  if (g.pgn) {
    if (!startTimes.has(g.pgn)) startTimes.set(g.pgn, pgnStartTimeFromText(g.pgn));
    const t = startTimes.get(g.pgn);
    if (t) return t;
  }
  const d = g.headers.date?.replace(/\./g, '-');
  const t = d ? Date.parse(d) : NaN;
  return Number.isFinite(t) ? t + (g.importedAt % 86_400_000) : g.importedAt;
}

export function gameLabel(g: StoredGame): string {
  return `vs ${g.opponentName}${g.headers.date ? ` (${g.headers.date})` : ''}`;
}

/** The pattern tag of each of the player's mistakes and blunders (empty when none applies). */
export function gamePatterns(game: Pick<StoredGame, 'plies' | 'userColor' | 'findings' | 'analysis'>): NonNullable<StoredGame['patterns']> {
  const out: NonNullable<StoredGame['patterns']> = {};
  const a = game.analysis;
  if (!a) return out;
  a.moves.forEach((e, i) => {
    const v = verdictOf(e);
    const p = game.plies[i];
    // Every move the coach teaches gets its mechanism, even when the position was already lost and
    // the verdict is milder (allowing mate from -5 is still a back-rank lesson).
    const taught = game.findings.some((f) => f.ply === p.ply && f.kind === 'weakness' && f.severity >= 2);
    if (e.color !== game.userColor || (v !== 'mistake' && v !== 'blunder' && !taught)) return;
    const cats = game.findings.filter((f) => f.ply === p.ply).map((f) => f.category as string);
    let hit = detectPattern(p.fenBefore, p.uci, a.positions[i + 1]?.lines[0]?.pv ?? [], a.positions[i]?.lines[0]?.pv ?? [], cats);
    if (hit?.tag === 'hanging_piece' && hit.side === 'better') hit = unfinishedTrade(game.plies, i, a.positions[i]?.lines[0]?.pv[0]) ?? hit;
    // The luft counterfactual (from the engine pass): if an escape square wouldn't have saved the
    // game, the back rank isn't why the move lost — look for the real mechanism instead.
    const after = a.positions[i + 1];
    if (hit?.tag === 'back_rank' && hit.side === 'refutation' && after?.luft && after.lines[0] && !backRankStands(positionCp(after), after.luft.cp))
      hit = detectPattern(p.fenBefore, p.uci, after.lines[0].pv, a.positions[i]?.lines[0]?.pv ?? [], cats, ['back_rank']);
    // The reply moves before the one the tactic is about, so the reveal starts from the first reply.
    // While the line still follows the game, a move of yours in it that isn't what you played is
    // Stockfish's sample, and is said so (once the opponent's moves differ, it's all a different line).
    let onGame = true;
    const lead =
      hit && hit.side === 'refutation' && hit.at > 1
        ? playLine(p.fenAfter, a.positions[i + 1]?.lines[0]?.pv ?? [], hit.at - 1).map((f, k) => {
            const actual = game.plies[i + 1 + k];
            const sample = onGame && k % 2 === 1 && !!actual && actual.san !== f.san;
            if (!actual || actual.san !== f.san) onGame = false;
            return sample ? `${f.san} (a sample move — you played ${actual.san})` : f.san;
          })
        : [];
    if (hit) out[p.ply] = { tag: hit.tag, side: hit.side, evidence: hit.evidence, ...(hit.hanging ? { hanging: hit.hanging } : {}), ...(lead.length ? { lead } : {}), ...(hit.square ? { square: hit.square } : {}) };
  });
  return out;
}

/**
 * The free piece you didn't take had just captured one of yours (in the last few moves, and hasn't
 * moved since): not a gift — a trade you left unfinished.
 */
function unfinishedTrade(plies: PlyRecord[], i: number, bestUci: string | undefined): PatternHit | undefined {
  if (!bestUci) return;
  const sqr = bestUci.slice(2, 4);
  const me = plies[i].color;
  // The last move that touched the square decides: an opponent capture landing there, and nothing since.
  for (let k = i - 1; k >= Math.max(0, i - 4); k--) {
    const q = plies[k];
    if (q.from === sqr) return;
    if (q.to !== sqr) continue;
    if (q.color === me || !q.captured) return;
    const best = playLine(plies[i].fenBefore, [bestUci], 1)[0];
    return { tag: 'incomplete_exchange', side: 'better', at: 0, evidence: `${moveLabel(q)} took your ${PIECE_NAME[q.captured as PieceType]}, and ${best?.san ?? bestUci} would have taken back` };
  }
}

/** Findings about a missed chance of your own: a better-line tactic is what they're about. */
const MISSED: string[] = ['tactical_blindness'];

/**
 * Attach the tactic that decided a move to the findings about it, so the takeaway comes from what
 * the board shows (a discovered attack, a fork…) rather than from the generic category text.
 * A plain hanging piece isn't a named tactic: it only records how the piece was lost.
 */
export function annotatePatterns(findings: Finding[], patterns: NonNullable<StoredGame['patterns']>, plies: PlyRecord[]) {
  for (const f of findings) {
    const hit = patterns[f.ply];
    if (f.kind !== 'weakness' || !hit || isStateFinding(f)) continue;
    if ((hit.tag === 'hanging_piece' || hit.tag === 'threat_ignored') && hit.side === 'refutation') {
      // Allowing mate is about the checks, not about the pawn the first check happens to take.
      if (hit.hanging && !f.facts.mate) f.facts = { ...f.facts, hanging: hit.hanging };
      continue;
    }
    // A free piece you didn't take is a named chance like any other (below: missed wins only).
    // The opponent's tactic explains any mistake on that move except a missed win of your own;
    // a tactic in the better line only explains a missed win.
    if (hit.side === 'refutation' ? MISSED.includes(f.category) : !MISSED.includes(f.category)) continue;
    const p = plies[f.ply - 1];
    f.facts = { ...f.facts, pattern: hit.tag, patternSide: hit.side, patternEvidence: hit.evidence, ...(hit.lead ? { patternLead: hit.lead } : {}), ...(hit.square ? { patternSquare: hit.square } : {}) };
    f.evidence = `${moveLabel(p)} ${PATTERN_PHRASE[hit.tag][hit.side]}: ${hit.lead ? `after ${hit.lead.join(' ')}, ` : ''}${hit.evidence}.`;
  }
}

/**
 * A mistake whose only explanation is a tactic in the opponent's line (no detector saw material
 * go within the short look): the tactic becomes its finding, at medium confidence. 22.Qd2 exf3
 * Rxf3 Nfe4 Nxe4 Nxe4: the material only falls on the 8th half-move, so nothing else flagged it.
 */
function patternOnlyFindings(findings: Finding[], patterns: NonNullable<StoredGame['patterns']>, plies: PlyRecord[], moves: MoveEval[], userColor: Color): Finding[] {
  const out: Finding[] = [];
  for (const [k, hit] of Object.entries(patterns)) {
    const ply = Number(k);
    const p = plies[ply - 1];
    const e = moves[ply - 1];
    if (!p || !e || p.color !== userColor || hit.side !== 'refutation' || hit.tag === 'hanging_piece' || hit.tag === 'threat_ignored') continue;
    if (findings.some((f) => f.ply === ply && f.kind === 'weakness' && !isStateFinding(f))) continue;
    const v = verdictOf(e);
    if (v !== 'mistake' && v !== 'blunder') continue;
    out.push({
      kind: 'weakness',
      category: 'calculation',
      ply,
      severity: v === 'blunder' ? 3 : 2,
      confidence: 'medium',
      evidence: `${moveLabel(p)} ${PATTERN_PHRASE[hit.tag].refutation}: ${hit.lead ? `after ${hit.lead.join(' ')}, ` : ''}${hit.evidence}.`,
      facts: {
        pattern: hit.tag,
        patternSide: hit.side,
        patternEvidence: hit.evidence,
        ...(hit.lead ? { patternLead: hit.lead } : {}),
        ...(hit.square ? { patternSquare: hit.square } : {}),
        tacticForOpponent: true,
        replyLine: e.replyLineSan.slice(0, 8),
        bestSan: e.bestSan,
      },
    });
  }
  return out;
}

/**
 * Tempo, structure and style reasons: plausible for a small slip, but not checked on the board.
 * A move that loses a mistake's worth or more needs a concrete reason (a tactic, a lost piece);
 * one of these on its own would be a guess, and a wrong lesson is worse than none.
 */
const HEURISTIC = HEURISTIC_CATEGORIES;

/**
 * When the only reason found for a mistake or blunder (on the app's own scale) is a heuristic one,
 * it isn't trusted: low confidence, so it shows no lesson and makes no claim (unclassified).
 */
export function markUnexplained(findings: Finding[], moves: MoveEval[]) {
  const concrete = new Set(findings.filter((f) => f.kind === 'weakness' && (!HEURISTIC.includes(f.category) || f.facts.pattern)).map((f) => f.ply));
  for (const f of findings) {
    if (f.kind !== 'weakness' || f.ply <= 0 || !HEURISTIC.includes(f.category) || f.facts.pattern || concrete.has(f.ply)) continue;
    const e = moves[Number(f.facts.worsePly ?? f.ply) - 1];
    const v = e && verdictOf(e);
    if (v !== 'mistake' && v !== 'blunder') continue;
    f.facts = { ...f.facts, unexplained: true };
    f.confidence = 'low';
  }
}

const fmtCp = (cp: number) => `${cp > 0 ? '+' : cp < 0 ? '−' : ''}${(Math.abs(cp) / 100).toFixed(1)}`;

/** Engine moves written out with move numbers, the first one played by `color` at move `moveNumber`. */
export function numberedLine(sans: string[], moveNumber: number, color: Color): string {
  let n = moveNumber;
  let c = color;
  return sans
    .map((san, k) => {
      const label = c === 'w' ? `${n}.${san}` : k === 0 ? `${n}...${san}` : san;
      if (c === 'b') n++;
      c = c === 'w' ? 'b' : 'w';
      return label;
    })
    .join(' ');
}

/**
 * The move that decided a loss, when nothing trusted explains it (no finding, or only a heuristic
 * guess): it is still the game's lesson, in honest words — what it cost, Stockfish's line and the
 * move it preferred — and no claimed tactic. Scored as unclassified: it names no mechanism.
 */
export function decisiveFallback(findings: Finding[], e: MoveEval, plies: PlyRecord[]): Finding[] {
  const p = plies[e.ply - 1];
  if (!p || findings.some((f) => f.kind === 'weakness' && f.ply === e.ply && f.confidence !== 'low' && !isStateFinding(f))) return [];
  const replyNumber = p.color === 'w' ? p.moveNumber : p.moveNumber + 1;
  const replyColor: Color = p.color === 'w' ? 'b' : 'w';
  const line = e.replyLineSan.length ? numberedLine(e.replyLineSan.slice(0, 4), replyNumber, replyColor) : '';
  const forced = e.cpAfter <= -900;
  const cost = forced ? 'turned the game into a forced loss' : `lost about ${((e.cpBefore - e.cpAfter) / 100).toFixed(1)} pawns (${fmtCp(e.cpBefore)} → ${fmtCp(e.cpAfter)})`;
  const best = e.bestSan && !e.isBest ? `${p.moveNumber}${p.color === 'w' ? '.' : '...'}${e.bestSan}` : undefined;
  return [
    {
      kind: 'weakness',
      category: 'calculation',
      ply: e.ply,
      severity: 3,
      confidence: 'medium',
      evidence: `${moveLabel(p)} ${cost}, and you never got back to where you were.${line ? ` Stockfish's line: ${line}.` : ''}${best ? ` It preferred ${best}.` : ''} No tactic I can name explains it, so open it in Analyze to see the reply you missed.`,
      facts: {
        decisiveDrop: true,
        move: moveLabel(p),
        lostPawns: forced ? undefined : Number(((e.cpBefore - e.cpAfter) / 100).toFixed(1)),
        cpBefore: e.cpBefore,
        cpAfter: e.cpAfter,
        replyLine: e.replyLineSan.slice(0, 4),
        line,
        bestSan: e.bestSan,
        best,
      },
    },
  ];
}

/** Games from real play. Adaptive Coach games record training results, never real-game weaknesses. */
export const isRealGame = (g: Pick<StoredGame, 'adaptive'>) => !g.adaptive;

/**
 * Real games still waiting for analysis, oldest first. 'analyzing' counts too unless it is
 * running right now (a reload interrupted it).
 */
export function waitingForAnalysis(games: StoredGame[], isRunning: (id: string) => boolean = () => false): StoredGame[] {
  return games
    .filter((g) => isRealGame(g) && (g.status === 'imported' || (g.status === 'analyzing' && !isRunning(g.id))))
    .sort((a, b) => gamePlayedAt(a) - gamePlayedAt(b));
}

/** Analyzed games played before `game`, as coaching history. */
export function priorGames(game: StoredGame, all: StoredGame[]): PriorGameFindings[] {
  const at = gamePlayedAt(game);
  return all
    .filter((g) => g.id !== game.id && g.status === 'analyzed' && isRealGame(g) && gamePlayedAt(g) < at)
    .map((g) => ({ gameId: g.id, label: gameLabel(g), playedAt: gamePlayedAt(g), findings: g.findings }));
}

/** Deterministic coaching from stored engine output (no engine needed). */
export function coachFromPositions(game: StoredGame, positions: PositionEval[], prior: PriorGameFindings[]): { game: StoredGame; drills: Drill[] } {
  const moves = buildMoveEvals(game.plies, positions);
  const contexts = buildContexts(game.plies, moves, game.userColor);
  const findings = detectFindings(
    { plies: game.plies, evals: moves, positions, userColor: game.userColor, result: resultFor(userOutcome(game), game.userColor, game.headers.result), contexts },
    game.headers.timeControl,
  );
  // The tactic behind each mistake, from the board. When a specific one decided it (a discovered
  // attack, a fork…), the finding says so instead of the generic "left unprotected".
  const patterns = gamePatterns({ ...game, findings, analysis: { positions, moves } as StoredGame['analysis'] });
  annotatePatterns(findings, patterns, game.plies);
  findings.push(...patternOnlyFindings(findings, patterns, game.plies, moves, game.userColor));
  markUnexplained(findings, moves);
  // In a loss, the move that decided it is always taught, even when no tactic explains it.
  const lost = userOutcome(game) === 'loss';
  const decided = lost ? decisiveDrop(moves, game.userColor) : undefined;
  if (decided) findings.push(...decisiveFallback(findings, decided, game.plies));
  // Three-part explanations for every credible mistake / missed chance of the user.
  const explanations: Record<number, MoveExplanation> = {};
  for (const f of findings) {
    // An unexplained finding (a heuristic label on a big swing) still gets the move's explanation,
    // which comes from the engine lines, not from the label.
    if (f.kind !== 'weakness' || f.ply <= 0 || (f.confidence === 'low' && !f.facts.unexplained) || explanations[f.ply]) continue;
    // Findings about the state of the game (development by move 10, a passive piece, the clock)
    // aren't about one move, so they don't get a move explanation.
    if (isStateFinding(f)) continue;
    if (game.plies[f.ply - 1]?.color !== game.userColor) continue;
    const betterPly = Number(f.facts.worsePly ?? f.ply);
    explanations[f.ply] = explainMove({ plies: game.plies, evals: moves, positions, contexts, ply: f.ply, betterPly, findings });
  }
  // Inaccuracies that allowed a clear tactic the opponent missed: notes only (not findings).
  const taughtPlies = new Set(findings.filter((f) => f.kind === 'weakness' && f.confidence !== 'low' && f.ply > 0).map((f) => f.ply));
  const luckyEscapes = findLuckyEscapes(game.plies, moves, positions, game.userColor, taughtPlies);
  const built = buildMoments({ gameId: game.id, plies: game.plies, evals: moves, positions, findings, userColor: game.userColor, prior, explanations, decisivePly: decided?.ply });
  // A blunder the opponent didn't punish says so, after the reveal.
  const moments = built.map((m) => {
    const esc = m.kind === 'mistake' ? unpunished(game.plies, moves, m.ply) : undefined;
    if (!esc) return m;
    const missed = missedLine(esc);
    return { ...m, text: { ...m.text, missed, reveal: `${m.text.reveal} In the game, ${missed}` } };
  });
  const report = buildReport({ plies: game.plies, findings, userColor: game.userColor, prior, contexts, ending: endingNote(game, positions), won: userOutcome(game) === 'win', lost, evals: moves, termination: game.headers.termination });
  const drills = generateDrills(game.id, moments);
  return {
    game: {
      ...game,
      status: 'analyzed',
      error: undefined,
      analysis: {
        depth: positions[0]?.depth ?? 0,
        engine: game.analysis?.engine ?? 'Stockfish',
        analyzedAt: Date.now(),
        positions,
        moves,
        deepPositions: game.analysis?.deepPositions?.filter((i) => (positions[i]?.depth ?? 0) >= DEEP_DEPTH),
      },
      findings,
      explanations,
      moments,
      report,
      patterns,
      luckyEscapes: luckyEscapes.length ? luckyEscapes : undefined,
      drillIds: drills.map((d) => d.id),
      completedMomentIds: game.completedMomentIds.filter((id) => moments.some((m) => m.id === id)),
    },
    drills,
  };
}

export async function analyzeGame(
  game: StoredGame,
  engine: Engine,
  opts: { depth: number; prior: PriorGameFindings[]; onProgress?: (done: number, total: number) => void },
): Promise<{ game: StoredGame; drills: Drill[] }> {
  const { positions } = await analyzeWithEngine(game.plies, engine, { depth: opts.depth, onProgress: opts.onProgress });
  const base = { ...game, analysis: game.analysis ?? { depth: opts.depth, engine: engine.name, analyzedAt: 0, positions: [], moves: [] } };
  const res = await deepenCritical(base, positions, engine, opts.prior, opts.onProgress);
  await extendPlanLines(res.game, engine);
  res.game.analysis!.engine = engine.name;
  return res;
}

/** Depth of the quick search that lengthens a short line for the plan comparison. */
export const PLAN_EXT_DEPTH = 10;

/**
 * Small positional slips are explained by comparing about ten half-moves of each line (planDiff).
 * Where the stored line is shorter, one quick search from its last position continues it (stored as
 * `planExt`, read only by that comparison). A handful of positions per game at most.
 */
export async function extendPlanLines(game: StoredGame, engine: Engine): Promise<number> {
  const positions = game.analysis?.positions;
  if (!positions) return 0;
  let n = 0;
  for (const { index } of plansToExtend(game)) {
    const pos = positions[index];
    const pv = [...(pos?.lines[0]?.pv ?? []), ...(pos?.planExt ?? [])];
    if (!pos || !pv.length) continue;
    const frames = playLine(pos.fen, pv);
    if (frames.length !== pv.length) continue;
    try {
      const more = await engine.analyse(frames[frames.length - 1].fen, { depth: PLAN_EXT_DEPTH, multiPv: 1 });
      const ext = more.lines[0]?.pv ?? [];
      if (ext.length) {
        pos.planExt = [...(pos.planExt ?? []), ...ext].slice(0, PLAN_WINDOW);
        n++;
      }
    } catch {
      // No extension: the comparison uses the shorter lines (or says it can't tell).
    }
  }
  return n;
}

/** Critical teaching moments get a deeper look; ordinary moves keep the fast analysis. */
export const DEEP_DEPTH = 18;

/**
 * Re-analyse the positions around each teaching moment (before the move, and after
 * it) at depth 18 with three candidate moves, then coach again from those better
 * evaluations. Only a handful of positions, so imports stay fast.
 */
export async function deepenCritical(
  game: StoredGame,
  positions: PositionEval[],
  engine: Engine,
  prior: PriorGameFindings[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ game: StoredGame; drills: Drill[] }> {
  // Before any lesson is shown, the move it is about is re-checked at DEEP_DEPTH (both sides of it),
  // so the near-best rule ("best or within 0.3 of best: no lesson") is judged on the deep numbers.
  // Moments can change after re-scoring, so new ones get a second round.
  let result = coachFromPositions(game, positions, prior);
  const deep = [...positions];
  let done = 0;
  for (let round = 0; round < 2; round++) {
    const wanted = new Set<number>();
    for (const m of result.game.moments) {
      wanted.add(m.betterPly - 1); // before the decision
      wanted.add(m.ply - 1); // before the move played
      wanted.add(m.ply); // after the move played
      for (const f of result.game.findings) {
        if (f.ply !== m.ply || f.facts.worsePly == null) continue;
        const w = Number(f.facts.worsePly);
        wanted.add(w - 1);
        wanted.add(w);
      }
    }
    const todo = [...wanted].filter((i) => deep[i] && !deep[i].terminal && deep[i].depth < DEEP_DEPTH).sort((a, b) => a - b);
    if (!todo.length) break;
    const total = positions.length + done + todo.length;
    for (const i of todo) {
      deep[i] = await engine.analyse(deep[i].fen, { depth: DEEP_DEPTH, multiPv: 3 });
      onProgress?.(positions.length + ++done, total);
    }
    const deepPositions = deep.map((p, i) => (p.depth >= DEEP_DEPTH ? i : -1)).filter((i) => i >= 0);
    result = coachFromPositions({ ...game, analysis: { ...(game.analysis ?? { depth: 0, engine: engine.name, analyzedAt: 0, positions: [], moves: [] }), deepPositions } }, deep, prior);
  }
  if (await addLuftChecks(result.game, deep, engine)) {
    const deepPositions = deep.map((p, i) => (p.depth >= DEEP_DEPTH ? i : -1)).filter((i) => i >= 0);
    result = coachFromPositions({ ...game, analysis: { ...(game.analysis ?? { depth: 0, engine: engine.name, analyzedAt: 0, positions: [], moves: [] }), deepPositions } }, deep, prior);
  }
  return result;
}

/**
 * The luft counterfactual for every move the coach would teach as a back-rank attack: evaluate the
 * position after it again with the mover's king given an escape square (one pawn pushed), and store
 * that on the position (`luft`). Mutates `positions`; true if anything was added. Coaching again
 * afterwards keeps the back-rank lesson only where luft would have changed the outcome.
 */
export async function addLuftChecks(coached: StoredGame, positions: PositionEval[], engine: Engine): Promise<boolean> {
  let added = false;
  for (const [ply, hit] of Object.entries(coached.patterns ?? {})) {
    if (hit.tag !== 'back_rank' || hit.side !== 'refutation') continue;
    const p = coached.plies[Number(ply) - 1];
    const at = positions[Number(ply)];
    if (!p || !at || at.luft || at.terminal) continue;
    const fen = withLuft(at.fen, p.color);
    if (!fen) continue;
    const res = await engine.analyse(fen, { depth: DEEP_DEPTH, multiPv: 1 });
    positions[Number(ply)] = { ...at, luft: { cp: positionCp(res), depth: DEEP_DEPTH } };
    added = true;
  }
  return added;
}

export function describePly(game: StoredGame, ply: number): string {
  const p = game.plies[ply - 1];
  return p ? `${moveLabel(p)} (${COLOR_NAME[p.color]})` : '';
}
