// A loss whose decisive move (largest unrecovered drop) has no trusted explanation: it is still the
// lesson, the focus and the first "What hurt you" item, in honest words (no guessed pattern), and
// nothing smaller or later outranks it.
import { describe, expect, it } from 'vitest';
import { coachFromPositions, decisiveFallback, numberedLine } from '../src/analysis/pipeline';
import { decisiveDrop } from '../src/analysis/rootCause';
import { cachedPositions, loadTruth, storedGame } from '../scripts/truth/data';
import type { Finding, MoveEval, PlyRecord } from '../src/domain/types';

const coach = (name: string) => {
  const g = loadTruth().games.find((x) => x.game === name)!;
  return coachFromPositions(storedGame(g), cachedPositions(g.game)!, []).game;
};

describe('decided-here fallback (jnhbleachie: 10...Nb4, nothing named it)', () => {
  const game = coach('jnhbleachie vs chunkmonkey420');
  const d = decisiveDrop(game.analysis!.moves, game.userColor)!;
  const m = game.moments.find((x) => x.ply === d.ply)!;
  const r = game.report!;
  it('is the lesson, with no claimed tactic', () => {
    expect(game.plies[d.ply - 1].san).toBe('Nb4');
    expect(m.tier).toBe('lesson');
    expect(m.tactic).toBeUndefined();
    expect(m.text.title).toBe('10...Nb4 — the move that decided the game');
    expect(m.text.reveal).toMatch(/^This move lost about 3\.1 pawns, and you never got back to where you were\. Stockfish's line: 11\.Qb3 /);
    expect(m.text.reveal).toMatch(/It preferred 10\.\.\.Bd6\. I can't name a tactic for it, so open it in Analyze to see the reply you missed\.$/);
  });
  it('is the focus, the first "What hurt you" item and the decisive mistake in the story', () => {
    expect(r.focus.title).toBe("Before you commit to a move, look for your opponent's strongest reply");
    expect(r.focus.detail).toMatch(/^10\.\.\.Nb4 lost about 3\.1 pawns and decided this game\. Stockfish's line: /);
    expect(r.focus.generic).toBeUndefined();
    expect(r.hurt[0].keyPlies).toEqual([d.ply]);
    expect(r.hurt[0].text).toMatch(/^10\.\.\.Nb4 lost about 3\.1 pawns \(−0\.5 → −3\.7\)/);
    expect(r.hurt.map((h) => h.text).join(' ')).not.toMatch(/10\.\.\.Nb4 cost about/); // not repeated as "unexplained"
    expect(r.story).toMatch(/^The decisive mistake: 10\.\.\.Nb4 lost about 3\.1 pawns/);
    expect(r.headline).toMatch(/^10\.\.\.Nb4 lost about 3\.1 pawns, and that decided the game\. The key lesson from this game: before you commit/);
  });
});

describe('nothing smaller or later outranks the decisive move', () => {
  it('zyw_8: 25...Rd1+ leads even though 3...c5 has a named tactic', () => {
    const game = coach('zyw_8 vs chunkmonkey420');
    const d = decisiveDrop(game.analysis!.moves, game.userColor)!;
    expect(game.plies[d.ply - 1].san).toBe('Rd1+');
    expect(game.moments.find((m) => m.ply === d.ply)?.tier).toBe('lesson');
    expect(game.report!.hurt[0].keyPlies).toEqual([d.ply]);
    expect(game.report!.focus.detail).toMatch(/^25\.\.\.Rd1\+ lost about 1\.9 pawns/);
  });
  it('a trusted decisive move stays as it was (BrianOmbeo: the queen chase is still the lesson)', () => {
    const game = coach('chunkmonkey420 vs BrianOmbeo');
    expect(game.findings.some((f) => f.facts.decisiveDrop)).toBe(false);
    expect(game.moments.filter((m) => m.tier === 'lesson').map((m) => m.ply)).toEqual([27]);
  });
});

describe('decisiveFallback', () => {
  const ply = { ply: 20, moveNumber: 10, color: 'b', san: 'Nb4' } as PlyRecord;
  const plies = Array.from({ length: 20 }, (_, i) => (i === 19 ? ply : ({ ply: i + 1 } as PlyRecord)));
  const e = { ply: 20, cpBefore: -50, cpAfter: -370, replyLineSan: ['Qb3', 'dxc4', 'Bxc4'], bestSan: 'Bd6', isBest: false } as unknown as MoveEval;
  it('says what it cost, the engine line and the better move, and names no tactic', () => {
    const [f] = decisiveFallback([], e, plies);
    expect(f).toMatchObject({ category: 'calculation', confidence: 'medium', ply: 20 });
    expect(f.facts.pattern).toBeUndefined();
    expect(f.evidence).toBe(
      "10...Nb4 lost about 3.2 pawns (−0.5 → −3.7), and you never got back to where you were. Stockfish's line: 11.Qb3 dxc4 12.Bxc4. It preferred 10...Bd6. No tactic I can name explains it, so open it in Analyze to see the reply you missed.",
    );
  });
  it('says "forced loss" for a mate score, and steps aside for a trusted finding', () => {
    expect(decisiveFallback([], { ...e, cpAfter: -10000 }, plies)[0].evidence).toMatch(/^10\.\.\.Nb4 turned the game into a forced loss, /);
    const trusted = { kind: 'weakness', category: 'blunder', ply: 20, confidence: 'high', severity: 3, evidence: '', facts: {} } as Finding;
    expect(decisiveFallback([trusted], e, plies)).toEqual([]);
    expect(decisiveFallback([{ ...trusted, confidence: 'low' }], e, plies)).toHaveLength(1);
  });
  it('numbers engine lines from either side', () => {
    expect(numberedLine(['Qb3', 'dxc4', 'Bxc4'], 11, 'w')).toBe('11.Qb3 dxc4 12.Bxc4');
    expect(numberedLine(['Kd6', 'Ne8+', 'Kc5'], 43, 'b')).toBe('43...Kd6 44.Ne8+ Kc5');
  });
});
