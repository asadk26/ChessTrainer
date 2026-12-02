import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { storedFromPgn } from './helpers';
import { filterGames, gameOpening, myOpenings, openingCounts, opponentRating, shortDate, sideOpeningCounts } from '../src/analysis/gameList';
import type { StoredGame } from '../src/domain/types';

const pgn = (white: string, black: string, result: string, date: string, moves: string, extra = '') =>
  `[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n[Date "${date}"]\n[WhiteElo "900"]\n[BlackElo "1010"]\n${extra}\n${moves} ${result}`;
const me = 'chunkmonkey420';
const mk = (id: string, p: string, status: StoredGame['status'] = 'imported') => {
  const color = p.includes(`[White "${me}"]`) ? 'w' : 'b';
  return { ...storedFromPgn(p, color, id), status };
};

const games = [
  mk('a', pgn(me, 'x', '1-0', '2026.10.20', '1. e4 c6 2. d4 d5 3. e5 Bf5', '[ECOUrl "https://www.chess.com/openings/Caro-Kann-Defense-Advance-Variation-3...Bf5"]'), 'analyzed'),
  mk('b', pgn('y', me, '1-0', '2026.10.25', '1. e4 c6 2. Nc3 d5')),
  mk('c', pgn(me, 'z', '0-1', '2026.10.27', '1. c4 e5 2. g3 Nf6')),
  mk('d', pgn('w', me, '0-1', '2026.10.22', '1. d4 Nf6 2. Bf4 d5', '[Opening "London System"]'), 'analyzed'),
];

describe('Games list', () => {
  it('names the opening from the PGN when it can, with a family for filtering', () => {
    expect(gameOpening(games[0])).toEqual({ family: 'Caro-Kann Defence', name: 'Caro-Kann Defense: Advance Variation' });
    expect(gameOpening(games[1])).toEqual({ family: 'Caro-Kann Defence', name: 'Caro-Kann Defence' });
    expect(gameOpening(games[3]).name).toBe('London System');
    expect(openingCounts(games)[0]).toEqual({ family: 'Caro-Kann Defence', count: 2 });
  });
  it('lists newest first; chips widen within a group and narrow across groups', () => {
    const ids = (f: string[], o?: string) => filterGames(games, new Set(f as never[]), o).map((g) => g.id);
    expect(ids([])).toEqual(['c', 'b', 'd', 'a']);
    expect(ids(['wins'])).toEqual(['d', 'a']);
    expect(ids(['wins', 'losses'])).toEqual(['c', 'b', 'd', 'a']);
    expect(ids(['losses', 'black'])).toEqual(['b']);
    expect(ids(['unanalyzed'])).toEqual(['c', 'b']);
    expect(ids([], 'Caro-Kann Defence')).toEqual(['b', 'a']);
  });
  it("splits each game's opening into yours and your opponent's, by the side you played", () => {
    expect(myOpenings(games[0])).toEqual({ mine: "King's Pawn (1.e4)", theirs: 'Caro-Kann Defence' }); // you were White
    expect(myOpenings(games[1])).toEqual({ mine: 'Caro-Kann Defence', theirs: "King's Pawn (1.e4)" }); // you were Black
    expect(myOpenings(games[2])).toEqual({ mine: 'English Opening', theirs: '1...e5 vs 1.c4' });
    expect(myOpenings(games[3])).toEqual({ mine: '1...Nf6 vs 1.d4', theirs: 'London System' }); // London is White's choice
    const qga = mk('e', pgn('v', me, '0-1', '2026.10.21', '1. d4 d5 2. c4 dxc4'));
    expect(myOpenings(qga)).toEqual({ mine: "Queen's Gambit Accepted", theirs: "Queen's Gambit" });
    const rare = mk('f', pgn('u', me, '0-1', '2026.10.21', '1. g4 c6 2. Bg2 d5'));
    expect(myOpenings(rare).mine).toBe('1...c6 vs other first moves');
  });
  it('filters by my opening, my opponent’s, or both', () => {
    const ids = (o: { mine?: string; theirs?: string }) => filterGames(games, new Set(), o).map((g) => g.id);
    expect(ids({ mine: 'Caro-Kann Defence' })).toEqual(['b']);
    expect(ids({ theirs: 'Caro-Kann Defence' })).toEqual(['a']);
    expect(ids({ mine: "King's Pawn (1.e4)", theirs: 'Caro-Kann Defence' })).toEqual(['a']);
    expect(ids({ mine: "King's Pawn (1.e4)", theirs: 'London System' })).toEqual([]);
    expect(ids({})).toEqual(['c', 'b', 'd', 'a']);
    expect(sideOpeningCounts(games).mine.find((x) => x.name === 'Caro-Kann Defence')?.count).toBe(1);
  });
  it("shows the opponent's rating and a short date", () => {
    expect(opponentRating(games[0])).toBe(1010);
    expect(opponentRating(games[1])).toBe(900);
    expect(shortDate(games[2], new Date(Date.UTC(2026, 9, 28)))).toBe('Oct 27');
    expect(shortDate(games[2], new Date(Date.UTC(2027, 0, 2)))).toBe('Oct 27, 2026');
  });
  it('falls back to the move-based name when a pasted PGN has no opening header', () => {
    const g = storedFromPgn(readFileSync(join(__dirname, 'fixtures', 'atayan-game.pgn'), 'utf8'), 'w');
    expect(gameOpening(g)).toEqual({ family: 'English Opening', name: 'English Opening' });
  });
});
