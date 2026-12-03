// Recurring mistakes: the same kind of mistake across many games. Pure, from the stored games
// (analysis, findings, tactic tags); no new engine runs and nothing here changes how a single game
// is coached.
//
// Every one of your mistakes and blunders gets a signature:
//   1. the tactic behind it (PatternTag + side), the same tags the Tactics card and "seen before" use;
//   2. otherwise the finding's category (missed_threat, king_safety, …);
// then context qualifiers from the board at the time: the phase, whether your king had castled, and
// the square the tactic names. A group is split by a qualifier only when the split part still has
// 3+ games, so rows read "Walked into a pin · king not castled · opening" instead of 40 one-offs.
// Games are counted, not moves: a game counts once per row.
import type { CategoryId, Color, StoredGame } from '../domain/types';
import { CATEGORIES } from '../domain/categories';
import { userOutcome } from '../chess/outcome';
import { verdictOf } from './engineReview';
import { patternsOf } from './patternStats';
import { gamePlayedAt } from './pipeline';
import { PATTERN_PHRASE, PATTERN_RULE, PATTERN_RULE_MISSED, type PatternTag } from './patterns';
import { phaseBounds, phaseOf, type Phase } from './phases';
import { myOpenings } from './gameList';
import { MIN_GAMES } from './insights';

/** A signature is recurring from this many games. */
export const RECURRING_MIN_GAMES = 3;

export type SigBase = { kind: 'pattern'; tag: PatternTag; side: 'refutation' | 'better' } | { kind: 'category'; category: CategoryId };

/** Context qualifiers. `notCastled` is only ever set to true: castled is the normal case, not a context. */
export interface Quals {
  phase?: Phase;
  notCastled?: true;
  square?: string;
}

export interface MistakeInstance {
  game: StoredGame;
  ply: number;
  /** "11.Bh5" / "8...Nf6". */
  label: string;
  base: SigBase;
  phase: Phase;
  castled: boolean;
  square?: string;
  /** Eval before and after the move, from your side (capped at ±10). */
  before: number;
  after: number;
  winDrop: number;
}

const cap = (cp: number) => Math.max(-1000, Math.min(1000, cp));
/** The first square the tactic's evidence names, inside a move too ("Nxf2 forks…" → f2). */
const SQUARE = /(?:^|[^a-z])(?:[KQRBN]?[a-h]?[1-8]?x)?([a-h][1-8])(?![0-9])/;

/**
 * The square a tactic is about: the stored one if any, the pinned piece for a pin ("…pins the
 * pawn on f2 to the king"), else the first square named (a fork's landing square, the loose piece).
 */
export function targetSquare(hit: { tag: PatternTag; evidence: string; square?: string }): string | undefined {
  if (hit.square) return hit.square;
  if (hit.tag === 'pin') {
    const pinned = /pins the \w+ on ([a-h][1-8])/.exec(hit.evidence)?.[1];
    if (pinned) return pinned;
  }
  return SQUARE.exec(hit.evidence)?.[1];
}

export const baseKey = (b: SigBase) => (b.kind === 'pattern' ? `p:${b.tag}:${b.side}` : `c:${b.category}`);

/** Your mistakes and blunders in one analysed game, each with its signature and context. */
export function mistakesIn(g: StoredGame): MistakeInstance[] {
  const moves = g.analysis?.moves;
  if (g.status !== 'analyzed' || !moves?.length) return [];
  const pats = patternsOf(g);
  const bounds = phaseBounds(g.plies);
  const out: MistakeInstance[] = [];
  let castled = false;
  moves.forEach((e, i) => {
    const p = g.plies[i];
    if (!p || e.color !== g.userColor) return;
    // Whether your king had castled before this move.
    const castledBefore = castled;
    if (/^O-O/.test(p.san)) castled = true;
    const v = verdictOf(e);
    if (v !== 'mistake' && v !== 'blunder') return;
    const hit = pats[p.ply];
    let base: SigBase | undefined;
    if (hit) base = { kind: 'pattern', tag: hit.tag, side: hit.side };
    else {
      // The category the coach taught at this move: the teaching moment's, else the most serious finding.
      const moment = g.moments.find((m) => m.ply === p.ply && m.kind === 'mistake');
      const weak = g.findings.filter((f) => f.ply === p.ply && f.kind === 'weakness');
      const f = (moment && weak.find((x) => x.category === moment.category)) ?? [...weak].sort((a, b) => b.severity - a.severity)[0];
      if (f) base = { kind: 'category', category: f.category as CategoryId };
    }
    if (!base) return;
    const square = hit ? targetSquare(hit) : undefined;
    out.push({
      game: g,
      ply: p.ply,
      label: `${p.moveNumber}${p.color === 'w' ? '.' : '...'}${p.san}`,
      base,
      phase: phaseOf(p.ply, bounds),
      castled: castledBefore,
      square,
      before: cap(e.cpBefore),
      after: cap(e.cpAfter),
      winDrop: e.winDrop,
    });
  });
  return out;
}

// ------------------------------------------------------------ labels and rules

const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const PHASE_WORD: Record<Phase, string> = { opening: 'opening', middlegame: 'middlegame', endgame: 'endgame' };

/** A short, plain rule per category, for mistakes without a detected tactic. */
export const CATEGORY_RULE: Record<CategoryId, string> = {
  blunder: 'Before every move, check which of your pieces it leaves undefended.',
  defended_grab: 'Count attackers and defenders before taking a pawn.',
  king_pawns: 'Leave the pawns in front of your castled king where they are.',
  pawn_storm: 'When their pawns march at your king, open the centre or the other wing.',
  piece_to_rim: 'Keep pieces off the edge unless they have a clear job there.',
  missed_threat: 'After every opponent move, ask what it attacks.',
  tactical_blindness: 'Look at every check, capture and threat you have before moving.',
  inefficient_moves: "Don't move the same piece twice without a reason.",
  premature_attack: 'Before attacking, bring your other pieces in.',
  pointless_check: 'Only check when it gains something.',
  development: 'Develop knights and bishops before anything else.',
  king_safety: 'Get your king safe before starting operations.',
  early_queen: 'Keep the queen home until your minor pieces are out.',
  central_tension: 'Keep central tension until releasing it gains something.',
  premature_capture: "Don't capture just because you can: ask what it gives them.",
  missed_king_attack: 'When their king is exposed, look for checks and sacrifices first.',
  poor_trade: 'Trade your bad pieces, not your good ones.',
  failure_to_simplify: 'When ahead, trade pieces.',
  time_management: 'Spend time on critical moves, play the obvious ones fast.',
  endgame: 'In endgames, activate your king and push passed pawns.',
  calculation: "Before moving, check your opponent's strongest reply.",
  gave_back_material: 'When ahead in material, defend first and trade down.',
  unnecessary_complications: 'When winning, choose the simple move.',
  hunting_material: 'When ahead, consolidate before grabbing more.',
  allowed_counterplay: 'When ahead, take away their active ideas first.',
  pawn_structure: 'Think twice before a pawn move you cannot take back.',
  passive_piece: 'Give every piece a useful square.',
  stranded_piece: 'Before grabbing with a piece, check it can get back.',
  let_edge_slip: 'When better, keep improving your pieces instead of drifting.',
};

/** What the row is called: "Walked into a pin" / "Missed a fork" / the category's label. */
export function baseLabel(b: SigBase): string {
  return b.kind === 'pattern' ? cap1(PATTERN_PHRASE[b.tag][b.side]) : CATEGORIES[b.category].label;
}

export function baseRule(b: SigBase): string {
  return b.kind === 'pattern' ? (b.side === 'better' && PATTERN_RULE_MISSED[b.tag]) || PATTERN_RULE[b.tag] : CATEGORY_RULE[b.category];
}

/** The f-pawn square next to your king's start: guarded only by the king early on. */
const weakSquare = (c: Color) => (c === 'w' ? 'f2' : 'f7');

/**
 * One deterministic clause for the row's context, from the first template that matches; undefined
 * when none does. `you` is the colour you played in most of the row's games.
 */
export function qualifierClause(b: SigBase, q: Quals, you: Color): string | undefined {
  const f = weakSquare(you);
  if (q.square === f && b.kind === 'pattern' && b.tag === 'pin') return "Check what's pinned to your king before moving the pawn in front of it.";
  if (q.square === f) return `Watch ${f}: early on only your king guards it.`;
  if (q.notCastled && q.phase === 'opening') return 'Castle first when their pieces aim at your king.';
  if (q.notCastled) return 'Get your king to safety before going after anything else.';
  return undefined;
}

export function qualsLabel(q: Quals): string[] {
  const out: string[] = [];
  if (q.square) out.push(`on ${q.square}`);
  if (q.notCastled) out.push('king not castled');
  if (q.phase) out.push(PHASE_WORD[q.phase]);
  return out;
}

// ------------------------------------------------------------ grouping

type QualKey = 'phase' | 'notCastled' | 'square';
const QUAL_ORDER: QualKey[] = ['phase', 'notCastled', 'square'];
const qualOf = (m: MistakeInstance, k: QualKey): string | undefined => (k === 'phase' ? m.phase : k === 'notCastled' ? (m.castled ? undefined : 'yes') : m.square);
const withQual = (q: Quals, k: QualKey, v: string): Quals => (k === 'phase' ? { ...q, phase: v as Phase } : k === 'notCastled' ? { ...q, notCastled: true } : { ...q, square: v });

/** Which instances a row stands for: its signature, its qualifiers, and none of the more specific rows split off it. */
export interface RowMatch {
  base: string;
  quals: Quals;
  exclude: Quals[];
}

const fits = (m: MistakeInstance, q: Quals) => (!q.phase || m.phase === q.phase) && (!q.notCastled || !m.castled) && (!q.square || m.square === q.square);
export const matchesRow = (m: MistakeInstance, r: RowMatch) => baseKey(m.base) === r.base && fits(m, r.quals) && !r.exclude.some((x) => fits(m, x));

const gameCount = (ms: MistakeInstance[]) => new Set(ms.map((m) => m.game.id)).size;

interface Group {
  base: SigBase;
  match: RowMatch;
  items: MistakeInstance[];
}

/**
 * Split one signature's instances by the qualifiers in turn. A qualifier value becomes its own group
 * only if it keeps 3+ games; what's left keeps the broader label if it still has 3+ games.
 */
export function splitGroup(base: SigBase, items: MistakeInstance[], quals: Quals = {}, keys: QualKey[] = QUAL_ORDER): Group[] {
  const key = baseKey(base);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const byValue = new Map<string, MistakeInstance[]>();
    for (const m of items) {
      const v = qualOf(m, k);
      if (v !== undefined) byValue.set(v, [...(byValue.get(v) ?? []), m]);
    }
    const kept = [...byValue.entries()].filter(([, ms]) => gameCount(ms) >= RECURRING_MIN_GAMES).sort(([a], [b]) => a.localeCompare(b));
    if (!kept.length) continue;
    const rest = keys.slice(i + 1);
    const children = kept.flatMap(([v, ms]) => splitGroup(base, ms, withQual(quals, k, v), rest));
    const keptQuals = kept.map(([v]) => withQual(quals, k, v));
    const leftover = items.filter((m) => !keptQuals.some((q) => fits(m, q)));
    const out = [...children];
    if (gameCount(leftover) >= RECURRING_MIN_GAMES) out.push({ base, match: { base: key, quals, exclude: keptQuals }, items: leftover });
    return out;
  }
  return [{ base, match: { base: key, quals, exclude: [] }, items }];
}

export interface RecurringPosition {
  game: StoredGame;
  ply: number;
  label: string;
  before: number;
  after: number;
  lost: boolean;
}

export interface RecurringRow {
  key: string;
  label: string;
  /** "Walked into a pin · on f2 · king not castled · opening": base label then the qualifiers. */
  qualifiers: string[];
  rule: string;
  games: number;
  lost: number;
  /** One position per game (your biggest drop of this kind there), newest game first. */
  positions: RecurringPosition[];
  match: RowMatch;
  /** "English Opening (as White)" when half or more of the games share one of your openings. */
  mostlyIn?: string;
}

export interface RecurringStats {
  analysed: number;
  rows: RecurringRow[];
}

const rowKey = (r: RowMatch) => JSON.stringify(r);

export function recurringMistakes(games: StoredGame[]): RecurringStats {
  const analysedGames = games.filter((g) => g.status === 'analyzed' && g.analysis?.moves.length);
  const all = analysedGames.flatMap(mistakesIn);
  const byBase = new Map<string, MistakeInstance[]>();
  for (const m of all) byBase.set(baseKey(m.base), [...(byBase.get(baseKey(m.base)) ?? []), m]);
  const rows: RecurringRow[] = [];
  for (const items of byBase.values()) {
    if (gameCount(items) < RECURRING_MIN_GAMES) continue;
    for (const grp of splitGroup(items[0].base, items)) rows.push(toRow(grp));
  }
  rows.sort((a, b) => b.lost - a.lost || b.games - a.games || a.label.localeCompare(b.label));
  return { analysed: analysedGames.length, rows };
}

function toRow(grp: Group): RecurringRow {
  const byGame = new Map<string, MistakeInstance>();
  for (const m of grp.items) {
    const cur = byGame.get(m.game.id);
    if (!cur || m.winDrop > cur.winDrop) byGame.set(m.game.id, m);
  }
  const picked = [...byGame.values()];
  const positions = picked
    .map((m) => ({ game: m.game, ply: m.ply, label: m.label, before: m.before, after: m.after, lost: userOutcome(m.game) === 'loss' }))
    .sort((a, b) => gamePlayedAt(b.game) - gamePlayedAt(a.game) || a.game.id.localeCompare(b.game.id));
  const whites = picked.filter((m) => m.game.userColor === 'w').length;
  const you: Color = whites * 2 >= picked.length ? 'w' : 'b';
  const clause = qualifierClause(grp.base, grp.match.quals, you);
  const rule = clause ? `${baseRule(grp.base)} ${clause}` : baseRule(grp.base);
  // Where it happens most: one of your openings (as one colour) in half or more of the games.
  const opening = new Map<string, number>();
  for (const m of picked) {
    const k = `${myOpenings(m.game).mine} (as ${m.game.userColor === 'w' ? 'White' : 'Black'})`;
    opening.set(k, (opening.get(k) ?? 0) + 1);
  }
  const top = [...opening.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return {
    key: rowKey(grp.match),
    label: baseLabel(grp.base),
    qualifiers: qualsLabel(grp.match.quals),
    rule,
    games: picked.length,
    lost: positions.filter((p) => p.lost).length,
    positions,
    match: grp.match,
    mostlyIn: top && top[1] * 2 >= picked.length ? top[0] : undefined,
  };
}

/** Games in `games` that a row stands for (for the trend against the previous period). */
export function rowGames(games: StoredGame[], match: RowMatch): number {
  return new Set(games.flatMap(mistakesIn).filter((m) => matchesRow(m, match)).map((m) => m.game.id)).size;
}

/**
 * Change in games against the previous period: undefined when that period had too few analysed
 * games to compare. Fewer is better, so a negative change is good.
 */
export function recurringDelta(current: number, previousGames: StoredGame[], match: RowMatch): number | undefined {
  const analysedBefore = previousGames.filter((g) => g.status === 'analyzed' && g.analysis?.moves.length).length;
  if (analysedBefore < MIN_GAMES) return undefined;
  return current - rowGames(previousGames, match);
}
