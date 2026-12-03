// Insights aggregation: period/opponent filters and deltas, openings by side, game phases, clock.
import { describe, expect, it } from 'vitest';
import { storedFromPgn } from './helpers';
import type { MoveEval, StoredGame } from '../src/domain/types';
import { filterInsights, higherRated, MIN_GAMES, openingDetail, openingGroups, periodDelta, previousPeriod, scoreOf, variationLabel, ratedAtLeast, matchesOpponents, clampThreshold, opponentsLabel, filterSummary, DEFAULT_THRESHOLD } from '../src/analysis/insights';
import { decidedIn, evalAfterOpening, phaseBounds, phaseOf, phaseStats } from '../src/analysis/phases';
import { clockStats, mmss } from '../src/analysis/clock';
import { filterGames, myOpenings } from '../src/analysis/gameList';

const ME = 'chunkmonkey420';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 2, 12);
// chunkmonkey420 vs aa12359 (Nov 23): queens come off with 19.Rxd6 (ply 37).
const AA = '1. c4 e5 2. g3 Nc6 3. Bg2 Nf6 4. Nc3 Bc5 5. Nf3 O-O 6. O-O d6 7. Qb3 Nd4 8. Nxd4 Bxd4 9. e3 Bxc3 10. dxc3 c6 11. e4 Ng4 12. h3 Nf6 13. Bg5 h6 14. Be3 Be6 15. Qxb7 Bxc4 16. Rfd1 Rb8 17. Qxc6 Bb5 18. Qxd6 Qxd6 19. Rxd6 Bd7 20. Bxa7 Rxb2';
const AA_NO_ENDGAME = AA.split(' 18. ')[0]; // stops before the queens come off
const QUEEN_TRADE = '1. e4 e5 2. Nf3 Nc6 3. d4 exd4 4. Nxd4 Nxd4 5. Qxd4 Qf6 6. Qxf6 Nxf6 7. Nc3 Bb4 8. Bd2 O-O 9. O-O-O Re8 10. f3 d6 11. Bc4 Be6 12. Bxe6 Rxe6 13. a3 Bc5';
const CARO = '1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nf3 e6';

interface Opts {
  white?: string;
  black?: string;
  result?: string;
  daysAgo?: number;
  whiteElo?: number | null;
  blackElo?: number | null;
  moves?: string;
  termination?: string;
  extra?: string;
}
let n = 0;
function game(o: Opts = {}): StoredGame {
  const t = new Date(NOW - (o.daysAgo ?? 1) * DAY);
  const d = `${t.getUTCFullYear()}.${String(t.getUTCMonth() + 1).padStart(2, '0')}.${String(t.getUTCDate()).padStart(2, '0')}`;
  const white = o.white ?? ME;
  const black = o.black ?? 'x';
  const pgn = [
    `[White "${white}"]`,
    `[Black "${black}"]`,
    `[Result "${o.result ?? '1-0'}"]`,
    `[UTCDate "${d}"]`,
    `[UTCTime "12:00:00"]`,
    o.whiteElo === null ? '' : `[WhiteElo "${o.whiteElo ?? 1000}"]`,
    o.blackElo === null ? '' : `[BlackElo "${o.blackElo ?? 1000}"]`,
    o.termination ? `[Termination "${o.termination}"]` : '',
    o.extra ?? '',
    '',
    `${o.moves ?? CARO} ${o.result ?? '1-0'}`,
  ].join('\n');
  return storedFromPgn(pgn, white === ME ? 'w' : 'b', `g${n++}`);
}
/** Fake stored analysis: a win% drop per ply (default 0) and an eval after each ply (mover's view). */
function analysed(g: StoredGame, drops: Record<number, number> = {}, cpAfter: (ply: number) => number = () => 0): StoredGame {
  const moves = g.plies.map((p) => ({ ply: p.ply, color: p.color, san: p.san, uci: p.uci, winDrop: drops[p.ply] ?? 0, cpAfter: cpAfter(p.ply), cpBefore: 0 }) as unknown as MoveEval);
  return { ...g, status: 'analyzed', analysis: { depth: 12, engine: 'test', analyzedAt: 0, positions: [], moves } };
}

describe('period and opponent filters', () => {
  const games = [
    game({ daysAgo: 2 }), // win
    game({ daysAgo: 5, result: '0-1' }), // loss
    game({ daysAgo: 20 }),
    game({ daysAgo: 40, result: '1/2-1/2' }),
    game({ daysAgo: 100 }),
  ];
  it('keeps the games in the period, and the previous period of the same length', () => {
    expect(filterInsights(games, { period: '7d', opponents: 'all' }, NOW)).toHaveLength(2);
    expect(filterInsights(games, { period: '30d', opponents: 'all' }, NOW)).toHaveLength(3);
    expect(previousPeriod(games, { period: '30d', opponents: 'all' }, NOW)).toHaveLength(1); // 30–60 days ago
    expect(filterInsights(games, { period: 'all', opponents: 'all' }, NOW)).toHaveLength(5);
    expect(previousPeriod(games, { period: 'all', opponents: 'all' }, NOW)).toHaveLength(0);
  });
  it('gives a delta only when the previous period has enough games', () => {
    expect(periodDelta(56, 52, MIN_GAMES)).toBe(4);
    expect(periodDelta(56, 52, MIN_GAMES - 1)).toBeUndefined();
    expect(periodDelta(undefined, 52, 10)).toBeUndefined();
    const cur = Array.from({ length: 5 }, (_, i) => game({ daysAgo: 1 + i, result: i < 3 ? '1-0' : '0-1' }));
    const prev = Array.from({ length: 5 }, (_, i) => game({ daysAgo: 8 + i, result: i < 2 ? '1-0' : '0-1' }));
    const all = [...cur, ...prev];
    const f = { period: '7d' as const, opponents: 'all' as const };
    const a = scoreOf(filterInsights(all, f, NOW))!;
    const b = scoreOf(previousPeriod(all, f, NOW))!;
    expect([a.score, b.score]).toEqual([60, 40]);
    expect(periodDelta(a.score, b.score, b.n)).toBe(20);
  });
  it('"Higher-rated" uses the ratings in that game', () => {
    const asWhiteUp = game({ whiteElo: 1000, blackElo: 1100 }); // you White, opponent higher
    const asBlackUp = game({ white: 'y', black: ME, whiteElo: 1150, blackElo: 1080 });
    const asBlackDown = game({ white: 'y', black: ME, whiteElo: 1000, blackElo: 1080 });
    const level = game({ whiteElo: 1000, blackElo: 1000 });
    expect([asWhiteUp, asBlackUp, asBlackDown, level].map(higherRated)).toEqual([true, true, false, false]);
    expect(filterInsights([asWhiteUp, asBlackUp, asBlackDown, level], { period: 'all', opponents: 'higher' }, NOW)).toEqual([asWhiteUp, asBlackUp]);
  });
  it('"Rated 1150+" uses the opponent\'s rating in that game, the threshold included', () => {
    const at = game({ blackElo: 1150 }); // you White: opponent exactly at the threshold
    const above = game({ blackElo: 1151 });
    const below = game({ blackElo: 1149 });
    const asBlack = game({ white: 'y', black: ME, whiteElo: 1175, blackElo: 900 }); // opponent is White
    const myRatingHigh = game({ whiteElo: 1400, blackElo: 1100 }); // only the opponent's rating counts
    const noOpp = game({ blackElo: null });
    const noMine = game({ whiteElo: null, blackElo: 1300 }); // your rating missing doesn't matter here
    expect([at, above, below, asBlack, myRatingHigh, noOpp, noMine].map((g) => ratedAtLeast(g, 1150))).toEqual([true, true, false, true, false, false, true]);
    const f = { period: 'all' as const, opponents: 'above' as const, threshold: 1150 };
    expect(filterInsights([at, above, below, asBlack, myRatingHigh, noOpp, noMine], f, NOW)).toEqual([at, above, asBlack, noMine]);
    expect(ratedAtLeast(above, 1175)).toBe(false);
    expect(ratedAtLeast(asBlack, 1175)).toBe(true);
    // Missing ratings are left out of Higher-rated too.
    expect(matchesOpponents(noMine, { opponents: 'higher' })).toBe(false);
    expect(matchesOpponents(noOpp, { opponents: 'all' })).toBe(true);
    // No threshold stored: the default.
    expect(matchesOpponents(game({ blackElo: DEFAULT_THRESHOLD }), { opponents: 'above' })).toBe(true);
  });
  it('thresholds snap to steps of 25 and stay in range; labels and the summary line', () => {
    expect([clampThreshold(1150), clampThreshold(1162), clampThreshold(1163), clampThreshold(-5), clampThreshold(9999), clampThreshold('x'), clampThreshold(undefined)]).toEqual([1150, 1150, 1175, 100, 3000, 1150, 1150]);
    expect(opponentsLabel({ opponents: 'all' })).toBe('All');
    expect(opponentsLabel({ opponents: 'higher' })).toBe('Higher-rated');
    expect(opponentsLabel({ opponents: 'above', threshold: 1200 })).toBe('1200+');
    expect(filterSummary({ period: 'all', opponents: 'all' }, 190)).toBeUndefined();
    expect(filterSummary({ period: '30d', opponents: 'above', threshold: 1150 }, 42)).toBe('Last 30 days · vs 1150+ · 42 games');
    expect(filterSummary({ period: 'all', opponents: 'higher' }, 1)).toBe('vs higher-rated · 1 game');
  });
});

describe('openings by side', () => {
  const games = [
    game({ moves: '1. c4 e5 2. g3 Nf6' }),
    game({ moves: '1. c4 Nf6 2. g3 g6' }),
    game({ moves: '1. c4 e5 2. Nc3 Nf6', result: '0-1' }),
    game({ white: 'y', black: ME, moves: CARO, result: '0-1' }),
    game({ white: 'y', black: ME, moves: '1. e4 c6 2. Nc3 d5' }),
    game({ white: 'y', black: ME, moves: '1. d4 Nf6 2. c4 g6 3. Nc3 Bg7' }),
  ];
  it('groups by the same classification as the Games list, by the colour you played', () => {
    const mine = openingGroups(games, 'mine');
    expect(mine.map((g) => g.label)).toEqual(['As White', 'As Black']);
    for (const grp of mine) for (const r of grp.rows) expect(games.filter((g) => g.userColor === grp.color && myOpenings(g).mine === r.key)).toHaveLength(r.n);
    expect(mine[0].rows).toEqual([expect.objectContaining({ key: 'English Opening', n: 3, w: 2, l: 1 })]);
    const theirs = openingGroups(games, 'theirs');
    expect(theirs.map((g) => g.label)).toEqual(["When I'm Black", "When I'm White"]);
    expect(theirs[1].rows.map((r) => `${r.key}:${r.n}`)).toEqual(['1...e5 vs 1.c4:2', '1...Nf6 vs 1.c4:1']);
  });
  it('row counts equal the Games list counts for the same filter', () => {
    for (const side of ['mine', 'theirs'] as const)
      for (const grp of openingGroups(games, side))
        for (const r of grp.rows) expect(filterGames(games, new Set([grp.color === 'w' ? 'white' : 'black']), { [side]: r.key })).toHaveLength(r.n);
  });
  it('the detail lists variations by their fuller name and averages the eval after the opening', () => {
    const adv = game({ white: 'y', black: ME, moves: CARO, extra: '[ECOUrl "https://www.chess.com/openings/Caro-Kann-Defense-Advance-Variation-3...Bf5"]' });
    const d = openingDetail([adv, ...games], 'mine', 'b', 'Caro-Kann Defence');
    expect(d.games).toHaveLength(3);
    expect(d.variations.map((v) => v.key).sort()).toEqual(['Caro-Kann Defence', 'Caro-Kann Defense: Advance Variation']);
    expect(d.variations.map((v) => v.label).sort()).toEqual(['Advance Variation', 'Caro-Kann Defence']);
    expect(variationLabel('Sicilian Defense: Najdorf', "King's Pawn (1.e4)")).toBe('Sicilian Defense: Najdorf');
  });
});

describe('game phases', () => {
  it('an early queen trade starts the endgame before move 12', () => {
    const g = game({ moves: QUEEN_TRADE });
    const b = phaseBounds(g.plies);
    expect(b).toEqual({ openingEnd: 12, endgameStart: 13 }); // queens off after 6...Nxf6 (ply 12)
    expect(phaseOf(12, b)).toBe('opening');
    expect(phaseOf(13, b)).toBe('endgame');
  });
  it('a game without an endgame has only opening and middlegame', () => {
    const g = game({ moves: AA_NO_ENDGAME });
    const b = phaseBounds(g.plies);
    expect(b.endgameStart).toBeUndefined();
    expect([phaseOf(24, b), phaseOf(25, b), phaseOf(g.plies.length, b)]).toEqual(['opening', 'middlegame', 'middlegame']);
  });
  it('opening to ply 24, middlegame, then the endgame once the queens are off', () => {
    const b = phaseBounds(game({ moves: AA }).plies);
    expect(b).toEqual({ openingEnd: 24, endgameStart: 38 }); // 19.Rxd6 took the last queen at ply 37
  });
  it('the eval after the opening is read from the last opening ply, from your side', () => {
    // You are Black; the eval after ply N is stored from the mover's view (N here, signed by mover).
    const evalAt = (ply: number) => (ply % 2 ? -ply : ply); // Black's view: +ply on every ply
    expect(evalAfterOpening(analysed(game({ white: 'y', black: ME, moves: AA, result: '0-1' }), {}, evalAt))).toBe(24);
    expect(evalAfterOpening(analysed(game({ white: 'y', black: ME, moves: QUEEN_TRADE, result: '0-1' }), {}, evalAt))).toBe(12);
  });
});

describe('where games were decided', () => {
  it('the phase of your biggest drop', () => {
    const g = analysed(game({ moves: AA, result: '0-1' }), { 19: 18, 39: 30, 51: 5 }); // 20.Bxa7 (ply 39) is the biggest
    expect(decidedIn(g)).toBe('endgame');
    const mid = analysed(game({ moves: AA, result: '0-1' }), { 19: 18, 27: 25 });
    expect(decidedIn(mid)).toBe('middlegame');
    expect(decidedIn(analysed(game({ moves: AA }), { 39: 30 }))).toBeUndefined(); // a win isn't "decided" against you
  });
  it('a loss on time with no big drop counts as clock', () => {
    const t = analysed(game({ moves: AA, result: '0-1', termination: 'x won on time' }), { 19: 4 });
    expect(decidedIn(t)).toBe('clock');
    const tBig = analysed(game({ moves: AA, result: '0-1', termination: 'x won on time' }), { 19: 25 });
    expect(decidedIn(tBig)).toBe('opening');
    const s = phaseStats([t, tBig, analysed(game({ moves: AA, result: '0-1' }), { 39: 30 })]);
    expect(s.decidedGames).toBe(3);
    expect(s.clock).toBe(1);
    expect(s.rows.map((r) => r.decided)).toEqual([1, 0, 1]);
  });
  it('a draw from a winning position counts; your average loss per phase is per move', () => {
    const d = analysed(game({ moves: AA, result: '1/2-1/2' }), { 39: 20 }, (ply) => (ply === 29 ? 350 : 0));
    expect(decidedIn(d)).toBe('endgame');
    const s = phaseStats([analysed(game({ moves: AA, result: '0-1' }), { 1: 12, 3: 0, 27: 6 })]);
    expect(s.rows[0].avgLoss).toBeCloseTo(12 / 12); // 12 of your moves in the opening
  });
});

describe('clock', () => {
  const clk = (moves: string, secondsAt: (ply: number) => number) =>
    moves
      .split(/\s+/)
      .filter((t) => !/^\d+\.$/.test(t))
      .map((san, i) => `${i % 2 === 0 ? `${i / 2 + 1}. ` : ''}${san} {[%clk 0:${String(Math.floor(secondsAt(i + 1) / 60)).padStart(2, '0')}:${String(secondsAt(i + 1) % 60).padStart(2, '0')}]}`)
      .join(' ');
  const LONG = `${AA} 21. Bc5 Rc8 22. Ba3 Rc2 23. Bb4 Bb5 24. a4 Bc4`;
  it('time left after your 20th move, the under-a-minute share, and games without %clk left out', () => {
    // Your clock after your 20th move (ply 39): 500s in one game, 300s in the other.
    const a = analysed(game({ moves: clk(LONG, (p) => (p === 39 ? 500 : 400)), result: '0-1' }), { 41: 30 }); // deciding move at 400s
    const b = analysed(game({ moves: clk(LONG, (p) => (p === 39 ? 300 : p === 45 ? 40 : 200)), result: '0-1' }), { 45: 30 }); // at 40s
    const c = game({ moves: clk(LONG, () => 30), result: '0-1', termination: 'x won on time' });
    const none = analysed(game({ moves: LONG, result: '0-1' }), { 41: 30 });
    const s = clockStats([a, b, c, none]);
    expect(s.withClock).toBe(3);
    expect(s.avgAtMove).toBe((500 + 300 + 30) / 3);
    expect([s.underMinute, s.decidedLosses]).toEqual([1, 2]); // c has no analysis, none has no clock
    expect(s.timeLosses).toBe(1);
    expect(mmss(605)).toBe('10:05');
  });
});
