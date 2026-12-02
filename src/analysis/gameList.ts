// What the Games list shows and filters on, from the stored game alone (no engine needed).
import type { StoredGame } from '../domain/types';
import { userOutcome } from '../chess/outcome';
import { openingName } from '../training/diagnosis';
import { gamePlayedAt } from './pipeline';

const header = (pgn: string, tag: string) => new RegExp(`^\\s*\\[${tag}\\s+"([^"]*)"\\s*\\]`, 'm').exec(pgn)?.[1];
const FAMILY_END = /\b(Defen[cs]e|Opening|Game|Gambit|Attack|System|Variation)\b/;

/**
 * The opening: its family (for filtering, from the first moves — same name for every game of it)
 * and, when the PGN names it (Chess.com's ECOUrl, Lichess's Opening tag), the fuller name.
 */
export function gameOpening(g: Pick<StoredGame, 'pgn' | 'plies'>): { family: string; name: string } {
  const family = openingName(g as StoredGame).name;
  const lichess = header(g.pgn, 'Opening');
  if (lichess) return { family, name: lichess };
  const url = header(g.pgn, 'ECOUrl');
  const slug = url ? decodeURIComponent(url.split('/openings/')[1] ?? '') : '';
  if (!slug) return { family, name: family };
  // "Caro-Kann-Defense-Advance-Variation-3...Bf5" → "Caro-Kann Defense: Advance Variation"
  let words = slug.replace(/-\d+\..*$/, '').replace(/-/g, ' ').trim();
  words = words.replace(/\bCaro Kann\b/, 'Caro-Kann').replace(/\bKings\b/, "King's").replace(/\bQueens\b/, "Queen's").replace(/\bBishops\b/, "Bishop's");
  const m = FAMILY_END.exec(words);
  const name = m && m.index + m[0].length < words.length ? `${words.slice(0, m.index + m[0].length)}: ${words.slice(m.index + m[0].length).trim()}` : words;
  return { family, name: name || family };
}

/** Opening families that are Black's choice (a defence); the rest of the named ones are White's. */
const BLACK_FAMILIES = new Set([
  'Sicilian Defence', 'Philidor Defence', 'Petrov Defence', 'French Defence', 'Caro-Kann Defence', 'Scandinavian Defence', 'Alekhine Defence',
  'Pirc Defence', 'Modern Defence', 'Nimzowitsch Defence', "King's Indian / Grünfeld", 'Nimzo/Queen’s Indian', 'Indian Defence', 'Dutch Defence',
]);
/** Named by White's play (a system or gambit White chose, whatever Black did). */
const WHITE_FAMILIES = new Set(['Ruy Lopez', 'Italian Game', 'Three/Four Knights', 'Scotch Game', 'Vienna Game', "King's Gambit", "Queen's Gambit", 'London System', 'English Opening', 'Réti Opening']);
const FIRST_MOVE: Record<string, string> = { e4: "King's Pawn (1.e4)", d4: "Queen's Pawn (1.d4)", c4: 'English Opening', Nf3: 'Réti Opening' };

/**
 * Each side's opening, so the Games list can filter by yours and by your opponent's: a defence
 * belongs to Black (Caro-Kann, Sicilian, King's Indian…), a system or gambit to White (London,
 * Ruy Lopez, English…). The side without a named choice is called by its first move: White's
 * "King's Pawn (1.e4)", Black's "Open Game (1...e5)" or "1...Nf6 vs 1.c4" (rare first moves share
 * "1...c6 vs other first moves", so the list doesn't splinter).
 */
export function sideOpenings(g: Pick<StoredGame, 'pgn' | 'plies'>): { white: string; black: string } {
  const family = gameOpening(g).family;
  const san = g.plies.slice(0, 4).map((p) => p.san.replace(/[+#]$/, ''));
  const [w1, b1, w2, b2] = san;
  const white = WHITE_FAMILIES.has(family) ? family : (w1 && FIRST_MOVE[w1]) || (w1 ? `1.${w1}` : family);
  let black: string;
  if (BLACK_FAMILIES.has(family)) black = family;
  else if (!b1) black = family;
  else if (w1 === 'd4' && b1 === 'd5' && w2 === 'c4')
    black = b2 === 'dxc4' ? "Queen's Gambit Accepted" : b2 === 'e6' ? "Queen's Gambit Declined" : b2 === 'c6' ? 'Slav Defence' : 'Closed Game (1...d5)';
  else if (w1 === 'e4' && b1 === 'e5') black = 'Open Game (1...e5)';
  else if (w1 === 'd4' && b1 === 'd5') black = 'Closed Game (1...d5)';
  else black = `1...${b1} vs ${FIRST_MOVE[w1 ?? ''] ? `1.${w1}` : 'other first moves'}`;
  return { white, black };
}

/** Your opening and your opponent's, by the side you played. */
export function myOpenings(g: Pick<StoredGame, 'pgn' | 'plies' | 'userColor'>): { mine: string; theirs: string } {
  const { white, black } = sideOpenings(g);
  return g.userColor === 'w' ? { mine: white, theirs: black } : { mine: black, theirs: white };
}

/** "Oct 27" (with the year when it isn't this year). */
export function shortDate(g: Pick<StoredGame, 'headers' | 'importedAt'>, now = new Date()): string {
  const d = new Date(gamePlayedAt(g));
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', ...(d.getUTCFullYear() !== now.getUTCFullYear() ? { year: 'numeric' } : {}), timeZone: 'UTC' };
  return d.toLocaleDateString('en-US', opts);
}

export const opponentRating = (g: Pick<StoredGame, 'headers' | 'userColor'>) => (g.userColor === 'w' ? g.headers.blackElo : g.headers.whiteElo);

export type GameFilter = 'wins' | 'losses' | 'white' | 'black' | 'unanalyzed';
/** Filter by your opening, your opponent's, or both. */
export interface OpeningFilter {
  mine?: string;
  theirs?: string;
}

/**
 * Games newest first, narrowed by the chips: within a group (result, colour) chips widen it,
 * across groups they narrow it. `opening` matches the family.
 */
export function filterGames(games: StoredGame[], on: Set<GameFilter>, opening?: string | OpeningFilter): StoredGame[] {
  const byOpening = (g: StoredGame) => {
    if (!opening) return true;
    if (typeof opening === 'string') return gameOpening(g).family === opening;
    const o = myOpenings(g);
    return (!opening.mine || o.mine === opening.mine) && (!opening.theirs || o.theirs === opening.theirs);
  };
  const result = (g: StoredGame) => {
    if (!on.has('wins') && !on.has('losses')) return true;
    const o = userOutcome(g);
    return (on.has('wins') && o === 'win') || (on.has('losses') && o === 'loss');
  };
  const color = (g: StoredGame) => (!on.has('white') && !on.has('black')) || (on.has('white') && g.userColor === 'w') || (on.has('black') && g.userColor === 'b');
  return games
    .filter((g) => result(g) && color(g) && (!on.has('unanalyzed') || g.status !== 'analyzed') && byOpening(g))
    .sort((a, b) => gamePlayedAt(b) - gamePlayedAt(a));
}

/** Each side's openings among the games (yours and your opponents'), most played first. */
export function sideOpeningCounts(games: StoredGame[]): { mine: { name: string; count: number }[]; theirs: { name: string; count: number }[] } {
  const mine = new Map<string, number>();
  const theirs = new Map<string, number>();
  for (const g of games) {
    const o = myOpenings(g);
    mine.set(o.mine, (mine.get(o.mine) ?? 0) + 1);
    theirs.set(o.theirs, (theirs.get(o.theirs) ?? 0) + 1);
  }
  const sorted = (m: Map<string, number>) => [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { mine: sorted(mine), theirs: sorted(theirs) };
}

/** Opening families among the games, most played first. */
export function openingCounts(games: StoredGame[]): { family: string; count: number }[] {
  const m = new Map<string, number>();
  for (const g of games) {
    const f = gameOpening(g).family;
    m.set(f, (m.get(f) ?? 0) + 1);
  }
  return [...m].map(([family, count]) => ({ family, count })).sort((a, b) => b.count - a.count || a.family.localeCompare(b.family));
}
