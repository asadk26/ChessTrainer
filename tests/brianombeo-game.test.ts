// chunkmonkey420 vs BrianOmbeo (truth v11, tune): 14.Qh5?? decided the game (+0.2 -> about -4.1); from
// move 15 on White was already lost. The lesson is 14.Qh5, not a later slip (19.Bg5 at -3.2).
import { describe, expect, it } from 'vitest';
import { coachFromPositions } from '../src/analysis/pipeline';
import { detectPattern } from '../src/analysis/patterns';
import { ALREADY_LOST_CP } from '../src/analysis/evaluation';
import { cachedPositions, loadTruth, storedGame } from '../scripts/truth/data';

const g = loadTruth().games.find((x) => x.game === 'chunkmonkey420 vs BrianOmbeo')!;
const { game } = coachFromPositions(storedGame(g), cachedPositions(g.game)!, []);
const r = game.report!;
const lessons = game.moments.filter((m) => m.kind === 'mistake' && m.tier === 'lesson');

describe('BrianOmbeo', () => {
  it('teaches 14.Qh5 as the queen being chased with tempo', () => {
    expect(game.patterns?.[27]).toMatchObject({ tag: 'queen_chased', side: 'refutation', square: 'f2' });
    expect(lessons.map((m) => m.ply)).toEqual([27]);
    expect(r.focus.title).toBe('Before moving your queen, check which pawns and pieces can attack it there.');
    expect(r.story).toMatch(/^The decisive mistake: 14\.Qh5 put your queen where it could be chased with tempo/);
    expect(r.story).toMatch(/lost on time on move 41/);
    expect(r.hurt[0].keyPlies).toContain(27);
  });
  it('keeps the moves from the lost position out of the lessons and "What hurt you"', () => {
    const later = game.moments.filter((m) => m.kind === 'mistake' && m.ply >= 29);
    expect(later.every((m) => m.tier === 'note')).toBe(true);
    expect(later.every((m) => game.analysis!.moves[m.ply - 1].cpBefore <= ALREADY_LOST_CP)).toBe(true);
    expect(r.hurt.map((h) => h.text).join(' ')).not.toMatch(/19\.Bg5/);
  });
});

describe('queen chased with tempo', () => {
  // After 13...Ng4 (the d8 queen now hits h4): 14.Qh5 g6 15.Qh3 Nxf2 16.Qh4 Ng4.
  const before = 'r2q1rk1/p1pb1pp1/1pn4p/2b1p3/6nQ/2NP1NP1/PP1BPPBP/R4RK1 w - - 4 14';
  it('needs two kicks in a row and material won while the queen runs', () => {
    const hit = detectPattern(before, 'h4h5', ['g7g6', 'h5h3', 'g4f2', 'h3h4', 'f2g4', 'g1h1'], [], []);
    expect(hit).toMatchObject({ tag: 'queen_chased', side: 'refutation', square: 'f2' });
    expect(hit!.evidence).toBe('...g6 attacked your queen, then ...Nxf2 took the pawn on f2 and hit it again');
  });
  it('is not a chase when the queen is only kicked once', () => {
    const hit = detectPattern(before, 'h4h5', ['g7g6', 'h5h3', 'a7a5', 'a2a3', 'a8a7', 'b2b3'], [], []);
    expect(hit?.tag).not.toBe('queen_chased');
  });
  it('is not a chase when nothing is won', () => {
    const hit = detectPattern(before, 'h4h5', ['g7g6', 'h5h3', 'c5e7', 'h3h4', 'a7a5', 'a2a3'], [], []);
    expect(hit?.tag).not.toBe('queen_chased');
  });
});
