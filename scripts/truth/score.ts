// npm run truth — score the app's analysis against the hand-verified ground truth (tests/truth).
// Runs the app's own coaching (detectors, patterns, moments, report) on the cached engine output,
// labels each ground-truth move the way the app explains it, and scores it per README-ground-truth.md:
// 1 for the primary label, 0.5 for a secondary one, 0 otherwise, and a hard fail for a must_not label.
//   --verbose            every moment, with the app's evidence and lesson
//   --holdout-details    also list holdout moments one by one (by default only their score is shown,
//                        so detectors are tuned on the tune split alone)
import type { Finding, StoredGame } from '../../src/domain/types.ts';
import { coachFromPositions } from '../../src/analysis/pipeline.ts';
import { primaryFinding } from '../../src/analysis/moments.ts';
import { isStateFinding } from '../../src/coach/report.ts';
import { THEMES } from '../../src/domain/categories.ts';
import { cachedPositions, loadTruth, storedGame, type TruthGame, type TruthMoment } from './data.ts';

const verbose = process.argv.includes('--verbose');
const holdoutDetails = process.argv.includes('--holdout-details');
const truth = loadTruth();

// ------------------------------------------------------------ the app's label for a move

/** The app's explanation of a finding, in the ground truth's words. `unclassified`: it names no mechanism. */
function appLabel(f: Finding): string {
  const pattern = f.facts.pattern as string | undefined;
  const better = f.facts.patternSide === 'better';
  if (f.facts.mate) return pattern === 'back_rank' ? 'back_rank_mate_allowed' : 'mate_allowed';
  if (f.facts.mateIn) return 'mate_missed';
  if (pattern) {
    const map: Record<string, [string, string]> = {
      knight_fork: ['fork_allowed', 'fork_missed'],
      fork: ['fork_allowed', 'fork_missed'],
      pawn_fork: ['pawn_fork_allowed', 'pawn_fork_missed'],
      bigger_capture: ['missed_bigger_capture', 'missed_bigger_capture'],
      skewer: ['skewer_allowed', 'skewer_missed'],
      greedy_queen: ['greedy_queen_raid', 'greedy_queen_raid_missed'],
      stuck_deep: ['trapped_piece_risk', 'trap_missed'],
      blocked_with_tempo: ['check_blocked_with_tempo', 'block_with_tempo_missed'],
      incomplete_exchange: ['incomplete_exchange', 'incomplete_exchange'],
      discovered_attack: ['discovered_attack_allowed', 'discovered_attack_missed'],
      in_between_move: ['in_between_move', 'in_between_move_missed'],
      capture_with_check: ['in_between_move', 'in_between_move_missed'],
      pin: ['pin_allowed', 'pin_exploit_missed'],
      trapped_piece: ['trapped_piece', 'trap_missed'],
      opened_line: ['opened_line_to_own_king', 'opened_line_missed'],
      back_rank: ['back_rank_mate_allowed', 'mate_missed'],
      hanging_piece: ['hanging_piece', 'free_capture_missed'],
      threat_ignored: ['threat_ignored', 'threat_ignored'],
      removed_defender: ['removed_defender', 'removed_defender_missed'],
      unblocked_queen: ['opened_line_to_own_queen', 'opened_line_to_queen_missed'],
      queen_chased: ['queen_chased', 'queen_chase_missed'],
    };
    if (map[pattern]) return map[pattern][better ? 1 : 0];
  }
  // A category with its own mechanism (a defended pawn grab…) is what the app teaches, even when the
  // piece also ended up "hanging" in the material sense.
  const byCategory: Record<string, string> = {
    defended_grab: 'defended_target_grab',
    piece_to_rim: 'piece_to_rim',
    king_pawns: 'kingside_weakening',
    pawn_storm: 'pawn_storm',
    stranded_piece: 'trapped_piece',
    development: 'development',
    king_safety: 'king_safety',
    // "Moved an already-developed piece again" (v4 clean game: must not be taught on rushikeshdantakale).
    inefficient_moves: 'moved_piece_twice',
    premature_attack: 'moved_piece_twice',
    // "Your rook had almost no squares" (v10 clean game: must not be taught on aa12359).
    passive_piece: 'passive_piece',
  };
  if (byCategory[f.category]) return byCategory[f.category];
  // "Your X was already under attack, and your move didn't deal with it" (v2, sir-Deniy 17...Qb6+).
  if (f.category === 'missed_threat' && f.facts.threatFrom !== undefined) return 'threat_ignored';
  // "It could just be taken" is what these say when the board shows the piece simply lost; other
  // categories (counterplay against your king…) keep their own text whatever was captured.
  // A piece already under attack before the move, and the move didn't deal with it (v4 fix 8): the
  // label is the ignored threat; "hanging" is for a piece the move put en prise or left defenceless.
  if (f.facts.hanging === 'already' && ['blunder', 'missed_threat', 'gave_back_material'].includes(f.category)) return 'threat_ignored';
  if (f.facts.hanging && ['blunder', 'missed_threat', 'gave_back_material'].includes(f.category)) return 'hanging_piece';
  return 'unclassified';
}

interface Labelled {
  label: string;
  finding?: Finding;
  lesson?: string;
  /** The ply became one of the game's teaching moments. */
  moment: boolean;
}

function labelAt(game: StoredGame, ply: number): Labelled {
  const fs = game.findings.filter((f) => f.ply === ply && f.kind === 'weakness' && !isStateFinding(f));
  const moment = game.moments.find((m) => m.ply === ply && m.kind === 'mistake');
  const f = primaryFinding(fs) ?? [...fs].sort((a, b) => b.severity - a.severity)[0];
  if (!f) return { label: 'not_flagged', moment: !!moment };
  // The app flagged the move but isn't confident why: no lesson, no claim.
  if (f.confidence === 'low') return { label: 'unclassified', finding: f, moment: !!moment };
  return { label: appLabel(f), finding: f, lesson: moment?.text.lesson, moment: !!moment };
}

// ------------------------------------------------------------ run

const coached = new Map<string, StoredGame>();
const missing: string[] = [];
for (const g of truth.games) {
  const positions = cachedPositions(g.game);
  if (!positions) {
    missing.push(g.game);
    continue;
  }
  coached.set(g.game, coachFromPositions(storedGame(g), positions, []).game);
}
if (missing.length) {
  console.error(`No cached engine output for ${missing.length} game(s) — run \`npm run truth:engine\` first:\n  ${missing.join('\n  ')}`);
  process.exit(2);
}

interface Scored {
  m: TruthMoment;
  got: Labelled;
  score: number;
  hardFail: boolean;
  problem?: string;
}

const results: Scored[] = truth.moments.map((m) => {
  const game = coached.get(m.game)!;
  const p = game.plies[m.ply - 1];
  // The ground truth is keyed by ply; make sure it is the same move.
  const sameFen = p && p.fenBefore.split(' ').slice(0, 4).join(' ') === m.fen_before.split(' ').slice(0, 4).join(' ');
  if (!p || p.san !== m.played || !sameFen) return { m, got: { label: 'not_flagged', moment: false }, score: 0, hardFail: false, problem: `ply ${m.ply} is ${p?.san ?? 'missing'}, not ${m.played}${sameFen ? '' : ' (FEN differs)'}` };
  const got = labelAt(game, m.ply);
  const score = got.label === m.primary_label ? 1 : m.secondary_labels.includes(got.label) ? 0.5 : 0;
  return { m, got, score, hardFail: m.must_not_label.includes(got.label) };
});

// ------------------------------------------------------------ report

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(0)}%` : '—');
const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));

/** exact / half / wrong / unclassified / not flagged, and precision: of the moments the app labels, how many are right. */
function counts(rs: Scored[]) {
  const exact = rs.filter((r) => r.score === 1).length;
  const half = rs.filter((r) => r.score === 0.5).length;
  const unflagged = rs.filter((r) => r.got.label === 'not_flagged').length;
  const unclassified = rs.filter((r) => r.got.label === 'unclassified').length;
  const wrong = rs.length - exact - half - unflagged - unclassified;
  return { exact, half, wrong, unclassified, unflagged, labelled: exact + half + wrong };
}

function splitSummary(split: 'tune' | 'holdout') {
  const rs = results.filter((r) => r.m.split === split);
  const pts = rs.reduce((s, r) => s + r.score, 0);
  const exact = rs.filter((r) => r.score === 1).length;
  const half = rs.filter((r) => r.score === 0.5).length;
  const fails = rs.filter((r) => r.hardFail).length;
  const unflagged = rs.filter((r) => r.got.label === 'not_flagged').length;
  const unclassified = rs.filter((r) => r.got.label === 'unclassified').length;
  const wrong = rs.length - exact - half - unflagged - unclassified;
  console.log(
    `${pad(split, 8)} ${pts.toFixed(1)}/${rs.length} = ${pct(pts, rs.length)}   exact ${exact} · secondary ${half} · wrong label ${wrong} · unclassified ${unclassified} · not flagged ${unflagged} · HARD FAILS ${fails}`,
  );
}

/** Of the moments where the app gives a label, how many are right (exact or secondary). */
function precisionLine(split: 'tune' | 'holdout') {
  const c = counts(results.filter((r) => r.m.split === split));
  const right = c.exact + c.half;
  console.log(`${pad(split, 8)} precision ${right}/${c.labelled} = ${pct(right, c.labelled)} right when it labels (exact ${c.exact} + secondary ${c.half}; wrong ${c.wrong})`);
}

console.log(`\nGround truth v${truth.version} — the app vs hand-verified labels\n`);
splitSummary('tune');
splitSummary('holdout');
console.log('');
precisionLine('tune');
precisionLine('holdout');
// By the app's own confidence in the label (aggregate): where would a stricter cut help?
for (const split of ['tune', 'holdout'] as const) {
  const parts = (['high', 'medium'] as const).map((c) => {
    const rs = results.filter((r) => r.m.split === split && r.got.finding?.confidence === c && !['unclassified', 'not_flagged'].includes(r.got.label));
    const right = rs.filter((r) => r.score > 0).length;
    return `${c} ${right}/${rs.length}`;
  });
  console.log(`${pad(split, 8)} right when labelled, by confidence: ${parts.join(' · ')}`);
}

// Holdout per-label totals (labels with 3+ holdout moments only — no per-moment detail).
{
  const hold = results.filter((r) => r.m.split === 'holdout');
  const byLabel = new Map<string, Scored[]>();
  for (const r of hold) byLabel.set(r.m.primary_label, [...(byLabel.get(r.m.primary_label) ?? []), r]);
  const rows = [...byLabel.entries()].filter(([, rs]) => rs.length >= 3).sort((a, b) => b[1].length - a[1].length);
  console.log(`\nholdout by label (3+ moments, aggregates only)\n${pad('label', 22)}${pad('n', 4)}${pad('exact', 7)}${pad('half', 6)}${pad('wrong', 7)}${pad('unclass', 9)}${pad('unflagged', 11)}${pad('precision', 11)}score`);
  for (const [l, rs] of rows) {
    const pts = rs.reduce((a, r) => a + r.score, 0);
    const c = counts(rs);
    console.log(
      `${pad(l, 22)}${pad(String(rs.length), 4)}${pad(String(c.exact), 7)}${pad(String(c.half), 6)}${pad(String(c.wrong), 7)}${pad(String(c.unclassified), 9)}${pad(String(c.unflagged), 11)}${pad(c.labelled ? `${c.exact + c.half}/${c.labelled}` : '—', 11)}${pts.toFixed(1)}/${rs.length}`,
    );
  }
  const bad = hold.filter((r) => r.problem).length;
  if (bad) console.log(`!! ${bad} holdout moment(s) don't match their game at the given ply (check the truth file)`);
}

// --holdout-wrong: for each holdout wrong label, only what the app said and which detector said it
// (no position, game or truth mechanism).
if (process.argv.includes('--holdout-wrong')) {
  console.log('\nholdout wrong labels (app label · confidence · detector)');
  for (const r of results.filter((x) => x.m.split === 'holdout' && x.score === 0 && !['unclassified', 'not_flagged'].includes(x.got.label))) {
    const f = r.got.finding!;
    const detector = f.facts.pattern ? `pattern ${f.facts.pattern} (${f.facts.patternSide}) on ${f.category}` : `category ${f.category}${f.facts.hanging ? ` (hanging: ${f.facts.hanging})` : ''}`;
    console.log(`  ${pad(r.got.label, 26)} ${pad(f.confidence ?? 'unset', 7)} ${detector}`);
  }
}

// hanging_piece precision per split: the label the app falls back on, so it should rise as specific detectors take over.
for (const split of ['tune', 'holdout'] as const) {
  const rs = results.filter((r) => r.m.split === split);
  const app = rs.filter((r) => r.got.label === 'hanging_piece').length;
  const hit = rs.filter((r) => r.got.label === 'hanging_piece' && r.m.primary_label === 'hanging_piece').length;
  console.log(`hanging_piece precision (${split}): ${hit}/${app} = ${pct(hit, app)}`);
}

// Per-label precision / recall on the primary label (tune only unless --holdout-details).
const shown = holdoutDetails ? results : results.filter((r) => r.m.split === 'tune');
const labels = new Set<string>([...shown.map((r) => r.m.primary_label), ...shown.map((r) => r.got.label)]);
labels.delete('not_flagged');
labels.delete('unclassified');
console.log(`\n${holdoutDetails ? 'all moments' : 'tune moments'}\n${pad('label', 28)} ${pad('truth', 6)}${pad('app', 5)}${pad('hit', 5)}${pad('precision', 11)}recall`);
for (const l of [...labels].sort()) {
  const truthN = shown.filter((r) => r.m.primary_label === l).length;
  const appN = shown.filter((r) => r.got.label === l).length;
  const hit = shown.filter((r) => r.m.primary_label === l && r.got.label === l).length;
  console.log(`${pad(l, 28)} ${pad(String(truthN), 6)}${pad(String(appN), 5)}${pad(String(hit), 5)}${pad(pct(hit, appN), 11)}${pct(hit, truthN)}`);
}

console.log('\nEvery moment (✓ exact · ½ secondary · ✗ wrong · ? unclassified · – not flagged · ‼ hard fail):');
for (const split of holdoutDetails ? (['tune', 'holdout'] as const) : (['tune'] as const)) {
  console.log(`  ${split}`);
  for (const r of results.filter((x) => x.m.split === split)) {
    const mark = r.hardFail ? '‼' : r.score === 1 ? '✓' : r.score === 0.5 ? '½' : r.got.label === 'unclassified' ? '?' : r.got.label === 'not_flagged' ? '–' : '✗';
    const cat = r.got.finding ? ` [${r.got.finding.category}${r.got.moment ? ', moment' : ''}]` : '';
    console.log(`  ${mark} ${pad(r.m.id, 34)} want ${pad(r.m.primary_label, 26)} got ${r.got.label}${cat}${r.problem ? `  !! ${r.problem}` : ''}`);
    if (verbose) {
      if (r.got.finding) console.log(`      conf:   ${r.got.finding.confidence}, severity ${r.got.finding.severity}${r.got.finding.facts.pattern ? `, pattern ${r.got.finding.facts.pattern}` : ''}`);
      if (r.got.finding) console.log(`      app:    ${r.got.finding.evidence}`);
      if (r.got.lesson) console.log(`      lesson: ${r.got.lesson}`);
      console.log(`      truth:  ${r.m.mechanism}`);
    }
  }
}

// Clean games: no invented "hanging pieces" / "develop faster" lesson.
console.log('\nClean games (must not teach these):');
let cleanFails = 0;
for (const c of truth.clean_games) {
  const g = coached.get(c.game)!;
  const taught = new Set<string>();
  // Every finding behind a teaching moment, not only its primary one: each shapes what the moment says.
  for (const m of g.moments.filter((x) => x.kind === 'mistake')) {
    taught.add(labelAt(g, m.ply).label);
    for (const f of g.findings.filter((x) => x.ply === m.ply && x.kind === 'weakness')) taught.add(appLabel(f));
  }
  for (const f of g.findings.filter((x) => x.kind === 'weakness' && x.confidence !== 'low')) {
    if (g.report?.hurt.some((h) => h.plies?.includes(f.ply) && (!h.category || h.category === f.category))) taught.add(appLabel(f));
  }
  if (g.report?.focus.theme === 'opening_development') taught.add('development');
  if (g.report?.focus.theme === 'loose_pieces') taught.add('hanging_piece');
  const bad: string[] = c.must_not_lesson.filter((l) => taught.has(l));
  // A clean game has nothing to fix: its focus must be the default advice, not a mistake's lesson.
  if (g.report && (!g.report.focus.generic || g.report.focus.title !== THEMES.opponent_threats.focusTitle)) bad.push('a mistake lesson as the focus');
  cleanFails += bad.length ? 1 : 0;
  console.log(`  ${bad.length ? '‼' : '✓'} ${pad(c.game, 38)} ${bad.length ? `teaches ${bad.join(', ')}` : 'ok'}   (focus: ${g.report?.focus.title})`);
}

// Expected summaries: the story's root cause.
console.log('\nExpected summaries:');
for (const g of truth.games.filter((x): x is TruthGame & { expected_summary: NonNullable<TruthGame['expected_summary']> } => !!x.expected_summary)) {
  const r = coached.get(g.game)!.report!;
  console.log(`  ${g.game}`);
  console.log(`    want:     ${g.expected_summary.story.join(' → ')}`);
  console.log(`    story:    ${r.story ?? '(none)'}`);
  console.log(`    headline: ${r.headline}`);
}

// Side attribution: the summary may say you allowed a mate or a back-rank attack only when one of
// your own moves has that finding (a mate you delivered is never one you "allowed").
console.log('\nSummary attribution (mate / back-rank claims need a finding on your own move):');
let attributionFails = 0;
for (const g of truth.games) {
  const cg = coached.get(g.game)!;
  const r = cg.report!;
  const text = [r.headline, ...r.hurt.map((h) => h.text), r.focus.title, r.focus.detail, r.story ?? '', ...cg.moments.filter((m) => m.kind === 'mistake').map((m) => `${m.text.title} ${m.text.lesson}`)].join(' ');
  const mine = cg.findings.filter((f) => f.kind === 'weakness' && f.ply > 0 && cg.plies[f.ply - 1]?.color === cg.userColor);
  const claimsBackRank = /back[- ]rank|luft|king an escape square/i.test(text);
  const claimsMate = /allowed (a )?(forced )?(check)?mate/i.test(text);
  const bad = [
    claimsBackRank && !mine.some((f) => f.facts.pattern === 'back_rank' && f.facts.patternSide !== 'better') ? 'back-rank' : '',
    claimsMate && !mine.some((f) => f.facts.mate) ? 'allowed mate' : '',
  ].filter(Boolean);
  if (bad.length) {
    attributionFails++;
    console.log(`  ‼ ${g.game}: claims ${bad.join(' and ')} with no such finding on your moves`);
  }
}
if (!attributionFails) console.log('  ✓ all games');

// Decisive moments: the move that decided a lost game is the one the app calls decisive, it is a
// lesson, and nothing played after the game was already lost is a lesson or leads "What hurt you".
console.log('\nDecisive moments (the app must name this move, and nothing after the game was lost):');
let decisiveFails = 0;
for (const g of truth.games.filter((x) => x.decisive_moment)) {
  const cg = coached.get(g.game)!;
  const { ply, lost_from_ply } = g.decisive_moment!;
  const p = cg.plies[ply - 1];
  const name = (k: number) => {
    const q = cg.plies[k - 1];
    return q ? `${q.moveNumber}${q.color === 'w' ? '.' : '...'}${q.san}` : `ply ${k}`;
  };
  const lessons = cg.moments.filter((m) => m.kind === 'mistake' && m.tier === 'lesson').map((m) => m.ply);
  const firstHurt = cg.report?.hurt[0]?.keyPlies ?? cg.report?.hurt[0]?.plies ?? [];
  const bad = [
    !lessons.includes(ply) ? `${name(ply)} is not a lesson` : '',
    !(cg.report?.story ?? '').includes(`decisive mistake: ${name(ply)}`) ? `the story doesn't call ${name(ply)} the decisive mistake` : '',
    ...lessons.filter((k) => k >= lost_from_ply).map((k) => `${name(k)} (already lost) is a lesson`),
    firstHurt.length && firstHurt.every((k) => k >= lost_from_ply) ? `"What hurt you" leads with ${name(firstHurt[0])} (already lost)` : '',
  ].filter(Boolean);
  decisiveFails += bad.length ? 1 : 0;
  console.log(`  ${bad.length ? '‼' : '✓'} ${pad(g.game, 38)} ${bad.length ? bad.join('; ') : `${name(ply)} is the decisive lesson`}   (lessons: ${lessons.map(name).join(', ') || 'none'}; ${p?.san ?? '?'})`);
}

const hardFails = results.filter((r) => r.hardFail).length + cleanFails + attributionFails + decisiveFails;
console.log(`\n${hardFails ? `${hardFails} hard fail(s)` : 'No hard fails'}.`);
process.exit(hardFails ? 1 : 0);
