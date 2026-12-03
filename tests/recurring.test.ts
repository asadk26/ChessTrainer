// "How these losses happened" buckets and recurring mistakes across games.
import { describe, expect, it } from 'vitest';
import { storedFromPgn } from './helpers';
import type { Finding, MoveEval, StoredGame, TeachingMoment } from '../src/domain/types';
import { LOSS_THRESHOLDS, decidingMove, lossBucket, lossBuckets } from '../src/analysis/lossBuckets';
import { CATEGORY_RULE, baseRule, targetSquare, matchesRow, mistakesIn, qualifierClause, recurringDelta, recurringMistakes, rowGames } from '../src/analysis/recurring';
import { PATTERN_RULE, PATTERN_RULE_MISSED } from '../src/analysis/patterns';
import { deltaTone } from '../src/analysis/insights';

const ME = 'chunkmonkey420';
// 40 plies; you are White. 6.O-O is ply 11; the opening ends at ply 24; queens come off at ply 37.
const AA = '1. c4 e5 2. g3 Nc6 3. Bg2 Nf6 4. Nc3 Bc5 5. Nf3 O-O 6. O-O d6 7. Qb3 Nd4 8. Nxd4 Bxd4 9. e3 Bxc3 10. dxc3 c6 11. e4 Ng4 12. h3 Nf6 13. Bg5 h6 14. Be3 Be6 15. Qxb7 Bxc4 16. Rfd1 Rb8 17. Qxc6 Bb5 18. Qxd6 Qxd6 19. Rxd6 Bd7 20. Bxa7 Rxb2';
const UNCASTLED = 9; // 5.Nf3, before castling, in the opening
const CASTLED = 13; // 7.Qb3, castled, in the opening
const MIDDLE = 27; // 14.Be3
const ENDGAME = 39; // 20.Bxa7

type Hit = { tag: 'pin' | 'fork' | 'hanging_piece'; side: 'refutation' | 'better'; evidence: string };
interface Opts {
  result?: string;
  /** Your eval after each ply (your side, centipawns). */
  you?: (ply: number) => number;
  /** Win% drop for your moves; a drop ≥ 12 is a mistake, ≥ 22 a blunder. */
  drops?: Record<number, number>;
  patterns?: Record<number, Hit>;
  findings?: Partial<Finding>[];
  moments?: Partial<TeachingMoment>[];
  analysed?: boolean;
}
let n = 0;
function game(o: Opts = {}): StoredGame {
  const result = o.result ?? '0-1';
  const g = storedFromPgn(`[White "${ME}"]\n[Black "x"]\n[Result "${result}"]\n[UTCDate "2026.11.${String(1 + (n % 28)).padStart(2, '0')}"]\n\n${AA} ${result}`, 'w', `r${n++}`);
  if (o.analysed === false) return g;
  const you = o.you ?? (() => 0);
  const moves = g.plies.map((p) => {
    const mine = p.color === 'w';
    const after = mine ? you(p.ply) : -you(p.ply);
    const before = mine ? you(p.ply - 1) : -you(p.ply - 1);
    return { ply: p.ply, color: p.color, san: p.san, uci: p.uci, winDrop: o.drops?.[p.ply] ?? 0, cpAfter: after, cpBefore: before, isBest: false } as unknown as MoveEval;
  });
  return {
    ...g,
    status: 'analyzed',
    analysis: { depth: 12, engine: 'test', analyzedAt: 0, positions: [], moves },
    patterns: o.patterns ?? {},
    findings: (o.findings ?? []).map((f) => ({ kind: 'weakness', severity: 2, evidence: '', facts: {}, ...f }) as Finding),
    moments: (o.moments ?? []).map((m, i) => ({ id: `m${i}`, kind: 'mistake', ...m }) as TeachingMoment),
  };
}

describe('how these losses happened', () => {
  it('collapsed early: −3 or worse at the end of the opening and never +1.5 afterwards', () => {
    const g = game({ you: (p) => (p >= 20 ? -400 : 0), drops: { 19: 30 } });
    expect(lossBucket(g)).toBe('collapsed');
  });
  it('collapsed but later reached +1.5 is not a collapse', () => {
    expect(lossBucket(game({ you: (p) => (p >= 20 && p < 30 ? -400 : p === 30 ? LOSS_THRESHOLDS.recoveredAt : 0) }))).toBe('close');
    expect(lossBucket(game({ you: (p) => (p >= 20 && p < 30 ? -400 : p === 30 ? LOSS_THRESHOLDS.recoveredAt - 1 : -300) }))).toBe('collapsed');
  });
  it('was winning: +3 or better at any point, then lost', () => {
    expect(lossBucket(game({ you: (p) => (p === 30 ? 300 : 0) }))).toBe('thrown');
    expect(lossBucket(game({ you: (p) => (p === 30 ? 299 : 0) }))).toBe('close');
    // Collapsed, then recovered all the way to winning: a won position thrown away.
    expect(lossBucket(game({ you: (p) => (p >= 20 && p < 30 ? -400 : p === 31 ? 500 : 0) }))).toBe('thrown');
  });
  it('draws from a winning position count; other draws and wins do not', () => {
    expect(lossBucket(game({ result: '1/2-1/2', you: (p) => (p === 25 ? 350 : 0) }))).toBe('thrown');
    expect(lossBucket(game({ result: '1/2-1/2', you: (p) => (p === 25 ? 250 : 0) }))).toBe('close');
    expect(lossBucket(game({ result: '1/2-1/2', you: (p) => (p === 25 ? 150 : 0) }))).toBeUndefined();
    expect(lossBucket(game({ result: '1-0', you: () => -500 }))).toBeUndefined();
    expect(lossBucket(game({ analysed: false }))).toBeUndefined();
  });
  it('counts per bucket, the analysed total, and the deciding move (your biggest drop)', () => {
    const lb = lossBuckets([
      game({ you: (p) => (p >= 19 ? -400 : 0), drops: { 15: 5, 19: 30 } }),
      game({ you: (p) => (p === 30 ? 400 : 0) }),
      game({ result: '1-0' }),
      game({ analysed: false }),
    ]);
    expect(lb.analysed).toBe(3);
    expect(lb.counts).toEqual({ collapsed: 1, thrown: 1, close: 0 });
    const c = lb.games.find((x) => x.bucket === 'collapsed')!;
    expect([c.ply, c.san, c.before, c.after]).toEqual([19, 'dxc3', 0, -400]);
    expect(decidingMove(game({ drops: { 9: 20, 13: 25, 12: 90 } }))!.ply).toBe(13); // ply 12 is Black's
  });
});

const pin = (sq = 'f2'): Hit => ({ tag: 'pin', side: 'refutation', evidence: `Bc5: the bishop on c5 pins the pawn on ${sq} to the king` });

describe('recurring mistakes', () => {
  it('a tactic beats the category; otherwise the taught category; moves that are not mistakes are ignored', () => {
    const g = game({
      drops: { [CASTLED]: 30, [MIDDLE]: 15, 15: 8 },
      patterns: { [CASTLED]: pin() },
      findings: [
        { ply: CASTLED, category: 'king_safety' },
        { ply: MIDDLE, category: 'pawn_structure', severity: 1 },
        { ply: MIDDLE, category: 'missed_threat', severity: 3 },
        { ply: 15, category: 'development' },
      ],
    });
    const ms = mistakesIn(g);
    expect(ms.map((m) => [m.ply, m.base])).toEqual([
      [CASTLED, { kind: 'pattern', tag: 'pin', side: 'refutation' }],
      [MIDDLE, { kind: 'category', category: 'missed_threat' }],
    ]);
    // The teaching moment's category wins over a more severe finding.
    const taught = game({ drops: { [MIDDLE]: 15 }, findings: [{ ply: MIDDLE, category: 'missed_threat', severity: 3 }, { ply: MIDDLE, category: 'calculation', severity: 2 }], moments: [{ ply: MIDDLE, category: 'calculation' }] });
    expect(mistakesIn(taught)[0].base).toEqual({ kind: 'category', category: 'calculation' });
  });
  it('context: phase, castled, and the square the tactic names (inside a move too)', () => {
    const g = game({ drops: { [UNCASTLED]: 30, [CASTLED]: 30, [ENDGAME]: 30 }, patterns: { [UNCASTLED]: { tag: 'fork', side: 'refutation', evidence: 'Nxf2 forks the queen on d1 and the rook on h1' }, [CASTLED]: pin('e3'), [ENDGAME]: pin('b2') } });
    expect(mistakesIn(g).map((m) => [m.phase, m.castled, m.square])).toEqual([
      ['opening', false, 'f2'],
      ['opening', true, 'e3'],
      ['endgame', true, 'b2'],
    ]);
  });
  it('the target square per tactic', () => {
    expect(targetSquare({ tag: 'pin', evidence: 'Bxg7: the bishop on g7 pins the knight on f6 to the queen on e5' })).toBe('f6');
    expect(targetSquare({ tag: 'knight_fork', evidence: 'Nxf2 forks the queen on d1 and the rook on h1' })).toBe('f2');
    expect(targetSquare({ tag: 'hanging_piece', evidence: 'the bishop on f2 was undefended after your move, and Kxf2 took it' })).toBe('f2');
    expect(targetSquare({ tag: 'trapped_piece', evidence: 'the rook on a1 has no safe square left after Bxb2', square: 'a1' })).toBe('a1');
    expect(targetSquare({ tag: 'in_between_move', evidence: 'instead of taking back on c5 at once, Qxa2+ comes first' })).toBe('c5');
  });
  it('counts games, not moves; wins count but the losses are counted apart; 3+ games to recur', () => {
    const twice = game({ drops: { [MIDDLE]: 30, 29: 30 }, patterns: { [MIDDLE]: pin('c3'), 29: pin('d4') } });
    const won = game({ result: '1-0', drops: { [MIDDLE]: 30 }, patterns: { [MIDDLE]: pin('e5') } });
    const lost = game({ drops: { [MIDDLE]: 30 }, patterns: { [MIDDLE]: pin('a1') } });
    const r = recurringMistakes([twice, won, lost]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ label: 'Walked into a pin', qualifiers: ['middlegame'], games: 3, lost: 2 });
    expect(recurringMistakes([twice, lost]).rows).toHaveLength(0);
  });
  it('splits by a qualifier only when the split keeps 3+ games', () => {
    // 3 games: pin on f2 before castling in the opening → fully qualified.
    const f2 = [0, 1, 2].map(() => game({ drops: { [UNCASTLED]: 30 }, patterns: { [UNCASTLED]: pin('f2') } }));
    const row = recurringMistakes(f2).rows[0];
    expect([row.label, ...row.qualifiers]).toEqual(['Walked into a pin', 'on f2', 'king not castled', 'opening']);
    expect(row.rule).toBe(`${PATTERN_RULE.pin} Check what's pinned to your king before moving the pawn in front of it.`);
    // 2 + 2: no part reaches 3 games, so the group stays broad.
    const mixed = [
      ...[0, 1].map(() => game({ drops: { [UNCASTLED]: 30 }, patterns: { [UNCASTLED]: pin('f2') } })),
      ...[0, 1].map((i) => game({ drops: { [MIDDLE]: 30 }, patterns: { [MIDDLE]: pin(`c${i + 3}`) } })),
    ];
    const broad = recurringMistakes(mixed).rows;
    expect(broad.map((r) => [r.qualifiers, r.games])).toEqual([[[], 4]]);
    expect(broad[0].rule).toBe(PATTERN_RULE.pin);
  });
  it('what is left after a split keeps the broader label if it still has 3+ games', () => {
    const opening = [3, 4, 5].map((i) => game({ drops: { [CASTLED]: 30 }, patterns: { [CASTLED]: pin(`e${i}`) } }));
    const rest = [MIDDLE, MIDDLE, ENDGAME].map((p) => game({ drops: { [p]: 30 }, patterns: { [p]: pin(p === ENDGAME ? 'b2' : 'c3') } }));
    const rows = recurringMistakes([...opening, ...rest]).rows;
    expect(rows.map((r) => [r.qualifiers, r.games]).sort()).toEqual([[[], 3], [['opening'], 3]].sort());
    const leftover = rows.find((r) => !r.qualifiers.length)!;
    // The broad row stands for the games not split off: none of the opening ones.
    expect(rowGames([...opening, ...rest], leftover.match)).toBe(3);
    expect(mistakesIn(opening[0]).some((m) => matchesRow(m, leftover.match))).toBe(false);
  });
  it('rows sort by games lost, then games; "mostly in" names your opening when it has half the games', () => {
    const forks = [0, 1, 2, 3].map((i) => game({ result: i < 2 ? '0-1' : '1-0', drops: { [MIDDLE]: 30 }, patterns: { [MIDDLE]: { tag: 'fork', side: 'refutation', evidence: `Ne${i + 2} forks` } } }));
    const pins = [0, 1, 2].map(() => game({ drops: { [MIDDLE]: 30 }, patterns: { [MIDDLE]: pin('c3') } }));
    const rows = recurringMistakes([...forks, ...pins]).rows;
    expect(rows.map((r) => [r.label, r.games, r.lost])).toEqual([
      ['Walked into a pin', 3, 3],
      ['Walked into a fork', 4, 2],
    ]);
    expect(rows[0].mostlyIn).toBe('English Opening (as White)');
  });
  it('rule text: the pattern tables, the category table, and the qualifier templates', () => {
    expect(baseRule({ kind: 'pattern', tag: 'pin', side: 'better' })).toBe(PATTERN_RULE_MISSED.pin);
    expect(baseRule({ kind: 'pattern', tag: 'skewer', side: 'better' })).toBe(PATTERN_RULE.skewer); // no "missed" text: the defensive rule
    expect(baseRule({ kind: 'category', category: 'missed_threat' })).toBe(CATEGORY_RULE.missed_threat);
    for (const rule of Object.values(CATEGORY_RULE)) expect(rule.split(/\s+/).length).toBeLessThan(15);
    const cat = { kind: 'category', category: 'king_safety' } as const;
    expect(qualifierClause(cat, { notCastled: true, phase: 'opening' }, 'w')).toBe('Castle first when their pieces aim at your king.');
    expect(qualifierClause(cat, { notCastled: true, phase: 'middlegame' }, 'w')).toBe('Get your king to safety before going after anything else.');
    expect(qualifierClause(cat, { square: 'f7' }, 'b')).toBe('Watch f7: early on only your king guards it.');
    expect(qualifierClause(cat, { square: 'f7' }, 'w')).toBeUndefined();
    expect(qualifierClause(cat, { phase: 'middlegame' }, 'w')).toBeUndefined();
    const fallback = recurringMistakes([0, 1, 2].map(() => game({ drops: { [MIDDLE]: 15 }, findings: [{ ply: MIDDLE, category: 'missed_threat' }] }))).rows[0];
    expect([fallback.label, fallback.rule]).toEqual(['Missed opponent threats', CATEGORY_RULE.missed_threat]);
  });
  it('trend against the previous period: fewer games is better, and needs 5+ analysed games before', () => {
    const cur = [0, 1, 2].map(() => game({ drops: { [MIDDLE]: 30 }, patterns: { [MIDDLE]: pin('c3') } }));
    const row = recurringMistakes(cur).rows[0];
    expect(row.qualifiers).toEqual(['on c3', 'middlegame']);
    const hit = () => game({ drops: { [MIDDLE]: 30 }, patterns: { [MIDDLE]: pin('c3') } });
    const prevMore = [hit(), hit(), hit(), hit(), game()];
    const prevFewer = [hit(), game(), game(), game(), game()];
    expect(recurringDelta(row.games, prevMore, row.match)).toBe(-1);
    expect(recurringDelta(row.games, prevFewer, row.match)).toBe(2);
    expect(recurringDelta(row.games, [hit(), game(), game(), game()], row.match)).toBeUndefined();
    expect(deltaTone(-1, false)).toBe('good');
    expect(deltaTone(2, false)).toBe('bad');
    expect(deltaTone(4, true)).toBe('good');
  });
});
