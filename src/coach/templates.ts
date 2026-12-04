// Deterministic coaching language. This is the voice the app uses when no LLM
// is configured, and the fallback for any field an LLM response leaves out.
// Tone: a calm human coach talking to a ~850 player. Engine numbers stay out.
import { PATTERN_LABEL, PATTERN_PHRASE, PATTERN_RULE, PATTERN_RULE_MISSED, forkedOnRim, patternLesson, type PatternTag } from '../analysis/patterns';
import type { Color, Finding, MomentText, MoveExplanation, PlyRecord } from '../domain/types';
import { gerundPhrase } from '../analysis/movePurpose';
import { betterSentence } from '../analysis/explain';
import { COLOR_NAME, PIECE_NAME, attackedEnemyPieces, isCheckMove, materialPhrase, other, pieceAt, squareName, undevelopedMinors } from '../chess/board';

type F = Finding['facts'];

const s = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const list = (v: unknown) => {
  const arr = Array.isArray(v) ? v.map(String) : [];
  if (arr.length <= 1) return arr[0] ?? '';
  return arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];
};

/** Best guess at what the player wanted from a move, from board facts only. */
export function guessIntent(p: PlyRecord): string {
  const piece = PIECE_NAME[p.piece];
  if (p.san.startsWith('O-O')) return 'getting your king to safety';
  if (p.captured) return `winning the ${PIECE_NAME[p.captured]} on ${p.to}`;
  const targets = attackedEnemyPieces(p.fenAfter, p.to).filter((t) => t.type !== 'p');
  if (isCheckMove(p.san)) return 'giving check to keep the initiative';
  if (targets.length) return `attacking the ${targets.map((t) => squareName(t.type, t.square)).join(' and ')}`;
  const homeRank = p.color === 'w' ? '1' : '8';
  if ((p.piece === 'n' || p.piece === 'b') && p.from[1] === homeRank) return `developing your ${piece}`;
  if (p.piece === 'p') return 'gaining space with a pawn';
  return `finding a better square for your ${piece}`;
}

export interface MomentTextInput {
  primary: Finding;
  all: Finding[];
  played: PlyRecord;
  reply?: PlyRecord;
  mover: Color;
  bestSan?: string;
  betterPly: PlyRecord;
  explain?: MoveExplanation;
}

export function momentTitle(f: Finding, played: PlyRecord): string {
  const mv = `${played.moveNumber}${played.color === 'w' ? '.' : '...'}${played.san}`;
  // A specific tactic decided it: name it.
  if (f.facts.pattern) return `${mv} — ${PATTERN_PHRASE[f.facts.pattern as PatternTag][f.facts.patternSide === 'better' ? 'better' : 'refutation']}`;
  switch (f.category) {
    case 'premature_attack':
      return `${mv} — active, but what's the follow-up?`;
    case 'pointless_check':
      return `${mv} — a check that helped your opponent`;
    case 'inefficient_moves':
      return `${mv} — there and back again`;
    case 'tactical_blindness':
      return f.facts.mateIn ? `${mv} — there was checkmate` : `${mv} — a chance to win material`;
    case 'blunder':
      if (f.facts.mate) return `${mv} — allowed checkmate`;
      // "Left unprotected" only when the board shows it simply hanging; otherwise just say what it cost.
      if (!f.facts.hanging) return `${mv} — it lost material`;
      if (f.facts.hanging === 'already') return `${mv} — a piece already under attack`;
      return f.facts.victimPiece === 'pawn' ? `${mv} — a pawn that could just be taken` : `${mv} — a piece left unprotected`;
    case 'missed_threat':
      return f.facts.grab ? `${mv} — grabbing while your ${s(f.facts.victimPiece) || 'piece'} was attacked` : `${mv} — what was your opponent threatening?`;
    case 'defended_grab':
      return `${mv} — that pawn was defended`;
    case 'piece_to_rim':
      return `${mv} — a ${s(f.facts.piece) || 'piece'} on the rim`;
    case 'king_pawns':
      return `${mv} — loosening your king's pawns`;
    case 'pawn_storm':
      return `${mv} — a pawn storm at your king`;
    case 'calculation':
      return f.facts.decisiveDrop ? `${mv} — the move that decided the game` : `${mv} — check the opponent's reply`;
    case 'early_queen':
      return `${mv} — the queen comes out early`;
    case 'missed_king_attack':
      return `${mv} — their king is still in the center`;
    case 'king_safety':
      return `${mv} — careful with your king's pawns`;
    case 'opened_vs_king':
      return `${mv} — good idea: open the center`;
    case 'punished_mistake':
      return `${mv} — you took what was offered`;
    case 'allowed_counterplay':
      return f.facts.perpetual ? `${mv} — a winning game turned into a draw` : `${mv} — letting your opponent back into the game`;
    case 'gave_back_material':
      return `${mv} — giving material back`;
    case 'hunting_material':
      return `${mv} — one pawn too many`;
    case 'premature_capture':
    case 'poor_trade':
      return `${mv} — a capture that helped your opponent`;
    case 'pawn_structure':
      return `${mv} — a weaker pawn structure`;
    case 'stranded_piece':
      return `${mv} — free material, but no way back`;
    case 'unnecessary_complications':
      return `${mv} — keep it simple when ahead`;
    case 'failure_to_simplify':
      return `${mv} — trade when you're ahead`;
    case 'endgame':
      return f.facts.passedPawn ? `${mv} — help your passed pawn` : `${mv} — an endgame decision`;
    default:
      return mv;
  }
}

/** Moment text, with the board-based "what you were going for" and "why the better move is better" woven in. */
export function buildMomentText(input: MomentTextInput): MomentText {
  const t = withTactic(buildCategoryText(input), input);
  const why = input.explain ? betterSentence(input.explain) : undefined;
  if (!why) return t;
  return { ...t, why, betterOther: `Not quite. ${why}` };
}

/**
 * When a specific tactic decided the move, it is the lesson: the question, the reveal and the
 * takeaway all come from what the board showed, whatever category the finding has.
 */
function withTactic(t: MomentText, input: MomentTextInput): MomentText {
  const { primary: f, played, mover, bestSan } = input;
  const tag = f.facts.pattern as PatternTag | undefined;
  if (!tag) return t;
  const ev = s(f.facts.patternEvidence);
  const opp = COLOR_NAME[other(mover)];
  const label = PATTERN_LABEL[tag].toLowerCase();
  if (f.facts.patternSide === 'better') {
    // A free capture you missed may be defended on paper: ask about a free piece, not a hanging one.
    const ask = `There's ${article(tag === 'hanging_piece' ? 'free piece' : label)} for you here. Can you find it?`;
    return {
      ...t,
      question: ask,
      betterPrompt: ask,
      betterCorrect: `Yes! ${bestSan ? `${bestSan}: ` : ''}${ev}.`,
      betterOther: `Not quite. ${capitalise(ev)}.`,
      reveal: `${capitalise(ev)}.`,
      lesson: PATTERN_RULE_MISSED[tag] ?? PATTERN_RULE[tag],
    };
  }
  const hint = tag === 'knight_fork' || tag === 'fork' || tag === 'pawn_fork' || tag === 'discovered_attack' ? ' Look for a move that makes two threats at once.' : tag === 'back_rank' || tag === 'skewer' ? ' Look at the checks.' : '';
  return {
    ...t,
    question: `After ${played.san}, what can ${opp} do?${hint} Play ${opp}'s strongest reply.`,
    predictCorrect: `Exactly — ${ev}.`,
    predictOther: `Look again: ${ev}.`,
    // When the line is forced mate, say so and show it: that's the whole point.
    // Start from the opponent's first reply: "Qh1+ Ke2, then Qxh2+ checks the king…".
    reveal: `${Array.isArray(f.facts.patternLead) ? `${(f.facts.patternLead as string[]).join(' ')}, then ${ev}` : capitalise(ev)} — ${article(label)}.${Array.isArray(f.facts.mateLine) ? ` It's forced mate: ${(f.facts.mateLine as string[]).join(' ')}.` : ''}`,
    betterPrompt: `Find a move that doesn't allow that.`,
    betterCorrect: `Good — that takes the sting out of it.`,
    lesson: patternLesson(tag, 'refutation', forkedOnRim(played, ev)),
  };
}

function buildCategoryText(input: MomentTextInput): MomentText {
  const { primary: f, played, reply, mover, bestSan, betterPly } = input;
  // What the move visibly does, from the board ("attacking the loose queen on e6").
  const doing = input.explain?.intent ? gerundPhrase(input.explain.intent) : guessIntent(played);
  const opp = COLOR_NAME[other(mover)];
  const facts: F = f.facts;
  const piece = s(facts.piece) || PIECE_NAME[played.piece];
  const title = momentTitle(f, played);
  const oppBehind = Number(facts.oppUndeveloped ?? 0) > 0;
  const tempoNote = oppBehind
    ? ` Since ${opp} was still behind in development${facts.oppKingInCenter ? ' with the king in the center' : ''}, those tempi were valuable.`
    : '';
  const betterIsSecond = betterPly.ply !== played.ply;
  const lead = materialPhrase(Number(facts.material ?? facts.materialBefore ?? 0));

  const base: MomentText = {
    title,
    intent: input.explain?.intent ? `You played ${played.san}, which ${input.explain.intent}.` : `You played ${played.san}, probably ${doing}.`,
    question: `What would you play here instead of ${played.san}?`,
    predictCorrect: `Yes — that's ${opp}'s most natural answer.`,
    predictOther: `That's possible, but ${opp}'s simplest answer is ${reply?.san ?? 'shown on the board'}.`,
    reveal: '',
    betterPrompt: `What would you play instead of ${betterPly.san}?`,
    betterCorrect: 'Good — that keeps things under control.',
    betterOther: `Not quite. ${bestSan ? `${bestSan} was the cleaner choice.` : ''}`,
    lesson: '',
  };

  switch (f.category) {
    case 'premature_attack': {
      const roundTrip = !!facts.secondSan;
      return {
        ...base,
        intent: `You played ${played.san}. It looks active: the ${piece} attacks ${list((facts.targets as string[] | undefined)?.map((t) => 'the ' + t))}.`,
        question: `Before playing ${played.san}, what is ${opp}'s simplest response? Play ${opp}'s move on the board.`,
        predictCorrect: `Exactly. ${opp} can just play ${reply?.san ?? facts.replySan}.`,
        predictOther: `That's possible, but there's a simpler answer: ${reply?.san ?? facts.replySan}.`,
        reveal: roundTrip
          ? `${opp} simply plays ${s(facts.replySan)}${facts.replyMovedTarget ? ' — the attacked piece just steps away' : ''}. Now the ${piece} has no useful follow-up, and it went back with ${s(facts.secondSan)}. You spent ${facts.tempiLost === 2 ? 'two moves' : 'an extra move'} and the ${piece} ended up ${facts.returned ? 'where it started' : 'no better placed'}.${tempoNote}`
          : `${opp} can simply answer with ${s(facts.engineReplySan || facts.replySan)}. The attack goes nowhere, and you've used your move without improving your position.`,
        betterPrompt: betterIsSecond
          ? `${opp} played ${s(facts.replySan)}. Instead of ${betterPly.san}, what would you do with this move?`
          : `What would you play here instead of ${played.san}?`,
        betterCorrect: `Good — that uses your move for something lasting instead of chasing.`,
        betterOther: `Not quite. ${bestSan ? `${bestSan} is a more useful way to spend the move.` : ''}`,
        lesson: facts.firstMove
          ? 'An attack the target can just step away from gains nothing. Before an active-looking move, find your opponent’s simplest reply — if it leaves your piece with nothing to do, play a useful move instead.'
          : "Don't move an already-developed piece again unless it achieves something concrete. Before an active-looking move, find your opponent's simplest reply — if it leaves your piece with nothing to do, play a useful move instead.",
      };
    }
    case 'pointless_check':
      return {
        ...base,
        intent: `You played ${played.san}. A check feels forcing — your opponent has to respond.`,
        question: `Before giving check, what is ${opp}'s most natural reply? Play it on the board.`,
        predictCorrect: `Right. ${reply?.san ?? s(facts.replySan)} answers the check${facts.replyAttacksPiece ? ' and attacks your ' + piece : ''}.`,
        predictOther: `That's legal, but ${opp}'s natural reply is ${reply?.san ?? s(facts.replySan)}${facts.replyAttacksPiece ? ', which blocks and attacks your ' + piece + ' at the same time' : ''}.`,
        reveal: facts.secondSan
          ? `${opp} answers with ${s(facts.replySan)}${facts.replyAttacksPiece ? ', and that move also attacks your ' + piece : ''}. The check gained nothing: the ${piece} had to move again with ${s(facts.secondSan)}. ${opp} got a useful move for free while you spent ${facts.tempiLost === 2 ? 'two moves' : 'an extra move'}.${tempoNote}`
          : `${opp} answers with ${s(facts.replySan)} and the check leads nowhere. Meanwhile, ${bestSan ?? 'a quiet improving move'} would have kept your advantage.`,
        betterPrompt: betterIsSecond
          ? `What would you play instead of ${betterPly.san}?`
          : `Instead of the check, what's a more useful move here?`,
        betterCorrect: 'Good — a quiet move that improves your position beats a check that helps your opponent.',
        lesson:
          'A check is only useful if it gains something. If the natural reply blocks with tempo or improves their position, the check just helps your opponent.',
      };
    case 'inefficient_moves':
      return {
        ...base,
        intent: `You moved the ${piece} from ${s(facts.from)} to ${s(facts.via)}, probably looking for a better square.`,
        question: `What will ${opp} do after ${played.san}? Play ${opp}'s natural reply.`,
        reveal: `After ${s(facts.replySan)}, the ${piece} moved again with ${s(facts.secondSan)}. ${facts.returned ? 'It ended up right where it started' : `It could have reached ${s(facts.to)} in one move`}, so ${facts.tempiLost === 2 ? 'two moves' : 'a move'} went nowhere.${tempoNote}`,
        lesson: 'Every move should improve something. If a piece goes there and back, those moves bought nothing — use them to develop or improve another piece.',
      };
    case 'tactical_blindness': {
      if (facts.mateIn) {
        const ask = facts.mateIn === 1 ? `There's checkmate in one here. Can you find it?` : `There's a forced checkmate here. Can you find the first move?`;
        return {
          ...base,
          intent: `You played ${played.san}, ${doing}. But there was something much stronger.`,
          question: ask,
          betterPrompt: ask,
          betterCorrect: facts.mateIn === 1 ? `Yes! ${bestSan} is checkmate.` : `Yes! ${bestSan} starts the mating attack.`,
          betterOther: `Not this time. ${bestSan} forces mate: ${list(facts.bestLine)}.`,
          reveal: `${bestSan} leads to mate: ${list(facts.bestLine)}.`,
          lesson: 'Always check every check. Forcing moves against the king come first in your search.',
        };
      }
      const target = facts.targetPiece ? `the ${s(facts.targetPiece)} on ${s(facts.targetSquare)}` : 'material';
      const by = facts.attackerPiece ? ` with your ${s(facts.attackerPiece)}` : '';
      return {
        ...base,
        intent: `You played ${played.san}, ${doing}. It's a natural move — but there was something better on the board.`,
        question: `There's a way to win material right now. Can you find it?`,
        betterPrompt: `There's a way to win material right now. Can you find it?`,
        betterCorrect: `Yes! ${bestSan} wins ${target}.`,
        betterOther: `Not quite. Look at ${target}: you can take it${by} — ${bestSan}.`,
        reveal: `${bestSan} wins ${target}${facts.targetLoose ? ' because it was attacked by something cheaper' : ''}. After ${list(facts.bestLine)}, you are clearly ahead.`,
        lesson:
          facts.attackerPiece === 'pawn'
            ? 'Before an active-looking move, scan every capture first — especially your pawns attacking bigger pieces. A free piece beats an attack.'
            : 'Before an active-looking move, scan every capture you have first. A free piece beats an attack.',
      };
    }
    case 'blunder': {
      const replyLine = Array.isArray(facts.replyLine) ? (facts.replyLine as string[]) : [];
      if (facts.mate)
        return {
          ...base,
          question: `After ${played.san}, what can ${opp} do? Look at every check. Play ${opp}'s strongest reply.`,
          predictCorrect: `Exactly — ${replyLine[0]} starts a forced mate.`,
          predictOther: `Look at the checks: ${replyLine[0]} starts a forced mate.`,
          reveal: `This allows a forced mate: ${Array.isArray(facts.mateLine) ? (facts.mateLine as string[]).join(' ') : list(replyLine)}.`,
          betterPrompt: `Find a move that keeps your king safe.`,
          betterCorrect: 'Good — no mate after that.',
          lesson: "Before every move, look at the checks your opponent would have next — especially queen and rook checks near your king.",
        };
      if (facts.hanging === 'moved' || facts.hanging === 'left')
        return {
          ...base,
          question: `After ${played.san}, what can ${opp} do? Play ${opp}'s strongest reply.`,
          predictCorrect: `Exactly — ${s(facts.captureSan) || reply?.san} wins material.`,
          predictOther: `Look again: ${s(facts.captureSan) || replyLine[0]} wins material.`,
          reveal: `${s(facts.captureSan)} simply takes the ${s(facts.victimPiece)} on ${s(facts.victimSquare)}. ${facts.hanging === 'moved' ? 'The piece you just moved' : 'That piece'} wasn't protected well enough.`,
          betterPrompt: `Find a move that doesn't leave anything loose.`,
          betterCorrect: 'Good — nothing hangs after that.',
          lesson: 'Before you let go of a piece, ask: can it be captured for free on its new square — and did moving it leave something else unprotected?',
        };
      if (facts.hanging === 'already')
        return {
          ...base,
          question: `Your ${s(facts.victimPiece)} on ${s(facts.victimSquare)} was already under attack. What does ${opp} do after ${played.san}? Play it on the board.`,
          predictCorrect: `Yes — ${s(facts.captureSan)} takes it.`,
          predictOther: `${s(facts.captureSan)} takes the ${s(facts.victimPiece)} — it was already attacked.`,
          reveal: `The ${s(facts.victimPiece)} on ${s(facts.victimSquare)} was attacked more times than it was defended, and ${played.san} didn't change that. ${s(facts.captureSan)} wins it.`,
          betterPrompt: `Find a move that saves the ${s(facts.victimPiece)}.`,
          betterCorrect: 'Good — the threat is handled.',
          lesson: "After every opponent move, ask: what does that move attack? Deal with threats before following your own plan.",
        };
      // Material was lost, but not to a simple capture of a loose piece and not to a tactic we can
      // name: teach the search, not a "blunder check" that wouldn't have found it.
      return {
        ...base,
        question: `After ${played.san}, what is ${opp}'s strongest reply? Play it on the board.`,
        predictCorrect: `Exactly — that's the problem with ${played.san}.`,
        predictOther: `${opp}'s strongest answer is ${replyLine[0] ?? ''}.`,
        reveal: `After ${list(replyLine.slice(0, 4))}, ${opp} wins material.`,
        betterPrompt: `What's a safer move here?`,
        lesson: "Before you commit, look at your opponent's checks, captures and attacks after your move.",
      };
    }
    case 'defended_grab': {
      const defenders = Array.isArray(facts.defenders) ? (facts.defenders as string[]) : [];
      return {
        ...base,
        intent: `You took the ${s(facts.captured)} on ${s(facts.square)} with your ${s(facts.piece)}.`,
        question: `Before ${played.san}: who defends the ${s(facts.captured)} on ${s(facts.square)}? Play ${opp}'s reply to ${played.san}.`,
        predictCorrect: `Exactly — ${s(facts.takenBy)} takes your ${s(facts.piece)} back.`,
        predictOther: `Count the defenders: ${s(facts.takenBy)} takes your ${s(facts.piece)} back.`,
        reveal: `The ${s(facts.captured)} on ${s(facts.square)} was defended by the ${defenders.join(' and the ')}, so ${s(facts.takenBy)} won your ${s(facts.piece)} for a ${s(facts.captured)}.`,
        betterPrompt: `What would you play instead of ${played.san}?`,
        betterCorrect: 'Good — no piece goes for a pawn.',
        lesson: 'Before you capture, count the defenders: if the pawn is defended and your piece is worth more, the recapture wins your piece.',
      };
    }
    case 'piece_to_rim':
      return {
        ...base,
        intent: `Your ${s(facts.piece)} was attacked${facts.chasedBy ? ` by ${s(facts.chasedBy)}` : ''}, and you moved it to ${s(facts.square)}.`,
        question: `Your ${s(facts.piece)} is attacked. Where should it go? Find a better square than ${played.san}.`,
        betterPrompt: `Your ${s(facts.piece)} is attacked. Where should it go instead of ${played.san}?`,
        betterCorrect: 'Yes — toward the centre, where it keeps its squares.',
        reveal: `On ${s(facts.square)} the ${s(facts.piece)} had ${Number(facts.safe) === 0 ? 'no safe squares' : Number(facts.safe) === 1 ? 'only one safe square' : 'only two safe squares'}${bestSan ? `; ${bestSan} kept it in the game` : ''}.`,
        lesson: 'When a pawn chases a knight or bishop, bring it back toward the centre, not to the edge — on the rim it has few squares and gets trapped or exchanged.',
      };
    case 'missed_threat':
      if (facts.grab)
        return {
          ...base,
          intent: `Your ${s(facts.victimPiece)} on ${s(facts.victimSquare)} was already attacked. You played ${played.san}, grabbing material instead.`,
          question: `After ${played.san}, what can ${opp} take back? Play it on the board.`,
          predictCorrect: `Yes — ${s(facts.captureSan)} wins it back.`,
          predictOther: `${s(facts.captureSan)} wins it back: your ${s(facts.victimPiece)} on ${s(facts.victimSquare)} was already attacked.`,
          reveal: `Your ${s(facts.victimPiece)} on ${s(facts.victimSquare)} was already under attack, and ${s(facts.captureSan)} takes it.`,
          betterPrompt: `Find a move that deals with the attacked ${s(facts.victimPiece)} first.`,
          betterCorrect: 'Good — nothing of yours is left hanging.',
          lesson: 'Before grabbing a pawn, check what of yours is already attacked.',
        };
      return {
        ...base,
        intent: `${opp}'s last move${facts.threatMove ? `, ${s(facts.threatMove)},` : ''} created a threat. You played ${played.san}, ${doing}.`,
        question: `What was ${opp} threatening? Play ${opp}'s threat on the board.`,
        predictCorrect: `Yes — ${s(facts.captureSan)} was the threat.`,
        predictOther: `The real threat was ${s(facts.captureSan)}, winning the ${s(facts.victimPiece)}.`,
        reveal: `Your ${s(facts.victimPiece)} on ${s(facts.victimSquare)} was already under attack, and ${s(facts.captureSan)} takes it.`,
        betterPrompt: `Find a move that deals with the threat.`,
        betterCorrect: 'Good — the threat is handled.',
        lesson: "After every opponent move, ask: what does that move attack? Deal with threats before following your own plan.",
      };
    case 'calculation':
      // The move that decided a loss, with no tactic to name: what it cost and the engine's line, no guess.
      if (facts.decisiveDrop) {
        const cost = facts.lostPawns !== undefined ? `This move lost about ${s(facts.lostPawns)} pawns` : 'This move turned the game into a forced loss';
        return {
          ...base,
          question: `This is the move that decided the game. After ${played.san}, what is ${opp}'s strongest reply? Play it on the board.`,
          predictCorrect: `Exactly — that's the reply that decided the game.`,
          predictOther: `${opp}'s strongest answer is ${s(Array.isArray(facts.replyLine) ? facts.replyLine[0] : '')}.`,
          reveal: `${cost}, and you never got back to where you were.${facts.line ? ` Stockfish's line: ${s(facts.line)}.` : ''}${facts.best ? ` It preferred ${s(facts.best)}.` : ''} I can't name a tactic for it, so open it in Analyze to see the reply you missed.`,
          betterPrompt: `What would you play instead of ${played.san}?`,
          lesson: "Before you commit, look at your opponent's strongest reply: checks, captures and attacks first.",
        };
      }
      return {
        ...base,
        question: `After ${played.san}, what is ${opp}'s strongest reply? Play it on the board.`,
        predictCorrect: `Exactly — that's the problem with ${played.san}.`,
        predictOther: `${opp}'s strongest answer is ${s(Array.isArray(facts.replyLine) ? facts.replyLine[0] : '')}.`,
        reveal: `After ${list(facts.replyLine)}, ${opp} comes out ahead.`,
        betterPrompt: `What's a safer move here?`,
        lesson: "Before you commit, look at your opponent's checks, captures and attacks after your move.",
      };
    case 'early_queen':
      return {
        ...base,
        intent: `You moved your queen with ${played.san}, probably looking for an attack.`,
        reveal: `${facts.chasedBy ? `${opp} answered ${s(facts.chasedBy)}, developing with tempo on your queen. ` : ''}Your ${list(facts.undeveloped)} were still at home.`,
        betterPrompt: 'What developing move would you play instead?',
        lesson: 'In the opening, develop knights and bishops before the queen. An early queen gets chased and your opponent develops with tempo.',
      };
    case 'missed_king_attack':
      return {
        ...base,
        intent: `You played ${played.san}. ${opp}'s king was still on ${s(facts.oppKing)}.`,
        betterPrompt: `${opp}'s king is still in the center. How can you open lines toward it?`,
        betterCorrect: `Yes — opening the position while the king is stuck is exactly right.`,
        reveal: `${bestSan} keeps prying the position open while ${opp}'s king can't castle safely: ${list(facts.bestLine)}.`,
        lesson: "When the enemy king is stuck in the center, open lines quickly — pawn breaks and checks — before it escapes.",
      };
    case 'king_safety':
      return {
        ...base,
        reveal: `Moving those pawns opens lines toward your own king on ${s(facts.king)}.`,
        lesson: 'Pawns in front of your castled king are its shield. Move them only for a concrete reason.',
      };
    case 'premature_capture':
    case 'poor_trade':
      return {
        ...base,
        intent: `You captured with ${played.san}.`,
        reveal: `After ${s(facts.replySan)} the material is level again, and ${bestSan} would have kept more pressure.`,
        lesson: 'Before capturing, ask what the trade does for you. If it only helps your opponent develop or relieves their position, keep the tension.',
      };
    case 'failure_to_simplify':
      return {
        ...base,
        intent: `You were up ${lead}. You played ${played.san}, ${doing}.`,
        betterPrompt: `You're well ahead. Is there a way to trade pieces — ideally queens — here?`,
        betterCorrect: 'Yes — trades make a material lead easier to convert.',
        reveal: Array.isArray(facts.tradeLine) && facts.tradeLine.length
          ? `${list(facts.tradeLine)}: the queens come off and your extra material does the work.`
          : `${bestSan} trades down and makes your extra material count.`,
        lesson: 'When ahead, trade pieces (especially queens) and keep everything protected. Fewer pieces means fewer chances for counterplay.',
      };
    case 'endgame':
      return {
        ...base,
        intent: facts.passedPawn
          ? `This is an endgame where your passed pawn on ${s(facts.passedPawn)} is the most important thing on the board. You played ${played.san}.`
          : base.intent,
        betterPrompt: facts.passedPawn ? `How can you help your passed pawn here?` : base.betterPrompt,
        betterCorrect: facts.passedPawn ? 'Yes — every move should help the passed pawn.' : base.betterCorrect,
        reveal: `${bestSan} was the key move: ${list(facts.bestLine)}.`,
        lesson: facts.passedPawn
          ? 'In endgames, passed pawns must be pushed — and every piece should help them, by guarding the squares in front or blocking the opponent.'
          : 'In the endgame, activate your king and push passed pawns.',
      };
    case 'allowed_counterplay': {
      const line = Array.isArray(facts.replyLine) ? (facts.replyLine as string[]) : [];
      return {
        ...base,
        intent: `${facts.perpetual ? 'You were winning' : `You were up ${lead}`}. You played ${played.san}, ${doing}.`,
        question: `After ${played.san}, what is ${opp}'s most dangerous reply? Look for checks. Play it on the board.`,
        predictCorrect: `Exactly — ${line[0] ?? 'that'} starts ${opp}'s counterplay.`,
        predictOther: `Look for checks first: ${line[0] ?? ''} is the dangerous one.`,
        reveal: facts.drawish
          ? `${list(line.slice(0, 4))}: ${opp} can keep checking your king, and your extra material doesn't help — it's suddenly a draw.`
          : `${list(line.slice(0, 4))}: ${opp}'s pieces become active around your king, and your lead starts to matter less.`,
        betterPrompt: `What would keep everything under control here?`,
        betterCorrect: 'Yes — that keeps your king safe and your lead intact.',
        lesson: facts.perpetual
          ? "When you're winning and your opponent only has a queen left to check with, every king move matters. Before moving your king, follow the checks: pick the square where they run out."
          : "When you're well ahead, the main way to throw it away is counterplay. Before each move, check your opponent's checks and captures, keep your king covered, and trade off attacking pieces.",
      };
    }
    case 'gave_back_material':
      return {
        ...base,
        intent: `You were up ${lead}. You played ${played.san}, ${doing}.`,
        question: `After ${played.san}, what can ${opp} take? Play it on the board.`,
        predictCorrect: `Exactly — ${s(facts.captureSan)} wins material.`,
        predictOther: `Look again: ${s(facts.captureSan) || s(Array.isArray(facts.replyLine) ? facts.replyLine[0] : '')} wins material.`,
        reveal: `${list(facts.replyLine)}: your lead shrinks${facts.victimPiece ? ` because the ${s(facts.victimPiece)} ${facts.victimSquare ? `on ${s(facts.victimSquare)} ` : ''}wasn't safe` : ''}.`,
        betterPrompt: `Find a move that keeps all of your material.`,
        betterCorrect: 'Good — nothing hangs and the lead stays.',
        lesson: 'When ahead, every piece you keep makes the win easier. Blunder-check each move: what can now be taken?',
      };
    case 'hunting_material':
      return {
        ...base,
        intent: `You were already up ${lead}, and ${played.san} grabs another pawn.`,
        question: `What would consolidate your position instead?`,
        betterPrompt: `What would consolidate your position instead?`,
        betterCorrect: 'Yes — finishing development matters more than one more pawn.',
        reveal: `${Array.isArray(facts.undeveloped) && facts.undeveloped.length ? `${list(facts.undeveloped)} were still at home` : 'Your pieces were not coordinated'}${facts.kingStuck ? ' and your king was still in the center' : ''}. Another pawn hardly matters when you're already up ${lead}; safety does.`,
        lesson: "When you're far ahead, stop collecting material. Finish development, castle, and trade pieces — then the extra material wins by itself.",
      };
    case 'stranded_piece': {
      const esc = Array.isArray(facts.escapes) ? (facts.escapes as string[]) : [];
      const meanwhile = Array.isArray(facts.meanwhile) ? (facts.meanwhile as string[]) : [];
      return {
        ...base,
        intent: `You played ${played.san}, going after the ${s(facts.captured)} on ${s(facts.square)}.`,
        question: `The ${s(facts.captured)} on ${s(facts.square)} looks free. But after ${s(facts.grabSan)}, where does your ${s(facts.piece)} go next? Find a better move.`,
        betterPrompt: `The ${s(facts.captured)} looks free — but can your ${s(facts.piece)} get back out afterwards? Find a better move.`,
        betterCorrect: `Yes — ${bestSan} keeps your pieces working instead of sending one ${s(facts.where)}.`,
        reveal: `After ${s(facts.grabSan)} your ${s(facts.piece)} was stuck ${s(facts.where)}${esc.length ? `: ${list(esc)} ${esc.length > 1 ? 'were' : 'was'} covered` : ''}. ${opp} won it back with ${s(facts.lostSan)}${meanwhile.length ? `, and used the time for ${list(meanwhile)}` : ''}.`,
        lesson:
          "A knight or bishop that captures in a corner or on the edge often can't get back out. Before grabbing, look at the piece's escape squares after the capture — if they can all be covered, the material isn't really free.",
      };
    }
    case 'unnecessary_complications':
      return {
        ...base,
        intent: `You were up ${lead}. ${played.san} gives material back to start an attack.`,
        question: `After ${played.san}, what is ${opp}'s natural reply? Play it on the board.`,
        reveal: `${list(facts.replyLine)}: you've given back part of your lead, and the position is messier than it needed to be.`,
        betterPrompt: 'What is a simpler, safer move here?',
        betterCorrect: 'Good — simple and safe.',
        lesson: "When ahead, don't sacrifice material for complications. Simple, safe moves convert.",
      };
    default:
      return { ...base, lesson: base.lesson || 'Check the opponent\'s best reply before committing.' };
  }
}

export function goodIdeaText(f: Finding, played: PlyRecord, mover: Color): {
  text: MomentText;
  choice: { prompt: string; options: string[]; correct: number; explanation: string };
} {
  const opp = COLOR_NAME[other(mover)];
  const title = momentTitle(f, played);
  const undeveloped = undevelopedMinors(played.fenBefore, other(mover));
  const k = s(f.facts.oppKing);
  const text: MomentText = {
    title,
    intent: `You played ${played.san}. ${opp}'s king is still on ${k}${undeveloped.length ? ` and ${opp} still has pieces at home` : ''}.`,
    question: `Why is ${played.san} a good idea here?`,
    predictCorrect: '',
    predictOther: '',
    reveal: '',
    betterPrompt: '',
    betterCorrect: '',
    betterOther: '',
    lesson:
      "When your king is safe and your opponent's isn't, open the center. Pawn breaks like this create lines for your rooks and bishops to reach the king.",
  };
  const pawn = pieceAt(played.fenAfter, played.to);
  return {
    text,
    choice: {
      prompt: `Why is ${played.san} a good idea here?`,
      options: [
        'It wins material immediately.',
        `${opp}'s king is still in the center, so opening lines helps your pieces reach it.`,
        'It protects your own king.',
        'It prepares to trade queens.',
      ],
      correct: 1,
      explanation: `Your king is castled; ${opp}'s is on ${k}. ${played.san} attacks the center${pawn ? '' : ''} and starts opening lines while ${opp} is behind. That's exactly the right plan — it doesn't need to win material right away.`,
    },
  };
}

// A sentence that starts with a pawn move ("g4 attacks…", "exf3…") keeps its lowercase SAN.
const capitalise = (t: string) => (/^[a-h](x[a-h])?[1-8]/.test(t) ? t : t.charAt(0).toUpperCase() + t.slice(1));
const article = (noun: string) => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`);
