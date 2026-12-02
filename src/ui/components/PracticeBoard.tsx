// The practice board inside Guided Review: one decision, explored properly.
//   1. the position before the move, with the move played and Stockfish's choice;
//   2. which other moves are just as good (no single "right" move when there isn't one);
//   3. the line after each, cut to the shortest stretch that shows the difference;
//   4. "Try your own move" opens the Analyze board on this position (move both sides freely).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Arrow, PositionEval, StoredGame } from '../../domain/types';
import { playLine } from '../../chess/board';
import { moveLabel } from '../../chess/pgn';
import { positionCp, scoreToCp } from '../../analysis/evaluation';
import { compareLines } from '../../analysis/compareLines';
import { QUALITY_LABEL, gapBetween, qualityOf, qualityOfGap, rankCandidates, type Quality } from '../../analysis/moveQuality';
import { DEEP_DEPTH } from '../../analysis/pipeline';
import { analysePosition } from '../actions';
import { CoachText } from './CoachText';
import type { Panels } from './reviewParts';
import { AiExplain } from './AiExplain';

const arrow = (uci: string, color: Arrow['color']): Arrow => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), color });

/** Evaluation for the side that just moved, from the position after the move. */
const cpForMover = (after: PositionEval | undefined) => (after ? -positionCp(after) : 0);

interface Decision {
  fen: string;
  played: StoredGame['plies'][number];
  before: PositionEval;
  after?: PositionEval;
}

function decisionAt(game: StoredGame, ply: number, deep?: { before?: PositionEval; after?: PositionEval }): Decision | undefined {
  const played = game.plies[ply - 1];
  const before = deep?.before ?? game.analysis?.positions[ply - 1];
  if (!played || !before?.lines[0]) return undefined;
  return { fen: played.fenBefore, played, before, after: deep?.after ?? game.analysis?.positions[ply] };
}

/** How the move played compares with Stockfish's choice, and why — from the stored analysis. */
export function gameMoveComparison(game: StoredGame, ply: number, deep?: { before?: PositionEval; after?: PositionEval }) {
  const d = decisionAt(game, ply, deep);
  if (!d) return undefined;
  const best = d.before.lines[0];
  const bestCp = scoreToCp(best.score);
  const playedCp = cpForMover(d.after);
  const quality: Quality =
    qualityOf(d.before, d.played.uci, playedCp) ?? qualityOfGap(gapBetween(bestCp, playedCp), d.played.uci === best.pv[0]);
  const ranked = rankCandidates(d.before);
  const sanOf = (uci: string) => playLine(d.fen, [uci])[0]?.san ?? uci;
  const alternatives = ranked.filter((r) => r.quality === 'equal' && r.uci !== d.played.uci).map((r) => sanOf(r.uci));
  const isUser = d.played.color === game.userColor;
  const comparison =
    isUser && quality !== 'best' && quality !== 'equal'
      ? compareLines({
          fen: d.fen,
          mover: d.played.color,
          preferred: { ucis: best.pv, cp: bestCp },
          other: { ucis: [d.played.uci, ...(d.after?.lines[0]?.pv ?? [])], cp: playedCp },
        })
      : undefined;
  return { decision: d, bestUci: best.pv[0], bestSan: sanOf(best.pv[0]), bestCp, playedCp, quality, alternatives, comparison, isUser };
}

type Mode = 'overview' | 'line';

/**
 * `onAnalyze`: open the Analyze board (free analysis, both sides) on a position — the decision
 * itself ("Try your own move") or a step of a line. Without it those buttons aren't shown.
 */
export function usePracticeBoard(game: StoredGame, ply: number | null, onClose: () => void, onAnalyze?: (fen: string, label: string) => void): Panels | null {
  const [mode, setMode] = useState<Mode>('overview');
  const [lineView, setLineView] = useState<'preferred' | 'other'>('preferred');
  const [lineStep, setLineStep] = useState(0);
  const [longLine, setLongLine] = useState(false);
  const [deep, setDeep] = useState<{ before?: PositionEval; after?: PositionEval }>({});
  const [deepening, setDeepening] = useState(false);
  const token = useRef(0);

  // Reset whenever a different decision is opened, and look deeper if this one wasn't analysed deeply.
  useEffect(() => {
    token.current++;
    const my = token.current;
    setMode('overview');
    setLineView('preferred');
    setLineStep(0);
    setLongLine(false);
    setDeep({});
    if (ply === null) return;
    const played = game.plies[ply - 1];
    const before = game.analysis?.positions[ply - 1];
    const after = game.analysis?.positions[ply];
    if (!played || !before || before.depth >= DEEP_DEPTH) return;
    setDeepening(true);
    void Promise.all([
      analysePosition(played.fenBefore, DEEP_DEPTH, 3),
      after && !after.terminal ? analysePosition(played.fenAfter, DEEP_DEPTH, 1) : Promise.resolve(undefined),
    ]).then(([b, a]) => {
      if (token.current !== my) return;
      setDeep({ before: b?.lines.length ? b : undefined, after: a?.lines.length ? a : undefined });
      setDeepening(false);
    });
  }, [ply, game]);

  const info = useMemo(() => (ply === null ? undefined : gameMoveComparison(game, ply, deep)), [game, ply, deep]);

  if (ply === null || !info) return null;
  const { decision: d, bestUci, bestSan, quality, alternatives, comparison, isUser } = info;
  const who = isUser ? 'your move' : `${game.opponentName}'s move`;
  const btn = (label: string, onClick: () => void, kind: 'primary' | 'ghost' = 'ghost', disabled = false) => (
    <button key={label} className={`btn ${kind}`} onClick={onClick} disabled={disabled}>
      {label}
    </button>
  );
  const qChip = (q: Quality) => <span className={`q-chip q-${q}`}>{QUALITY_LABEL[q]}</span>;
  const back = (
    <button className="btn ghost" onClick={() => setMode('overview')}>
      Back
    </button>
  );

  // ------------------------------------------------------------- overview
  if (mode === 'overview') {
    const arrows: Arrow[] = [arrow(bestUci, 'best')];
    if (d.played.uci !== bestUci) arrows.unshift(arrow(d.played.uci, 'played'));
    return {
      board: { fen: d.fen, orientation: game.userColor, arrows },
      prompt: (
        <>
          <p className="move-caption">
            <b>{moveLabel(d.played)}</b> <span className="muted">— {who}</span> {qChip(quality)}
          </p>
          {quality === 'best' ? (
            <p>This was Stockfish's first choice.</p>
          ) : quality === 'equal' ? (
            <p>
              As good as Stockfish's first choice (<b>{bestSan}</b>) — nothing to fix here.
            </p>
          ) : (
            <p className="best-move">
              Stockfish's choice: <b>{bestSan}</b> <span className="muted small">(green arrow; orange is what was played)</span>
            </p>
          )}
          {alternatives.length > 0 && (
            <p className="muted small">
              Just as good: <b>{alternatives.join(', ')}</b> — there isn't one single right move here.
            </p>
          )}
          {comparison && (
            <div className="why-box">
              <span className="eyebrow">Why {bestSan} leads to a better position</span>
              <CoachText text={comparison.summary} />
            </div>
          )}
          {deepening && <p className="muted small">Checking this position more deeply…</p>}
          {isUser && quality !== 'best' && <AiExplain game={game} ply={ply} bestSan={bestSan} compact />}
        </>
      ),
      banner: (
        <div className="actions practice-actions">
          {btn(`See the lines`, () => (setMode('line'), setLineStep(0), setLineView('preferred')), 'primary')}
          {isUser && onAnalyze && btn('Try your own move', () => onAnalyze(d.fen, `before ${moveLabel(d.played)}`))}
          {btn('Back to the game', onClose)}
        </div>
      ),
      details: null,
      stateKey: `practice:${ply}:overview`,
    };
  }

  // ----------------------------------------------------------------- lines
  if (mode === 'line') {
    const prefFull = playLine(d.fen, d.before.lines[0].pv, 10);
    const otherFull = playLine(d.fen, [d.played.uci, ...(d.after?.lines[0]?.pv ?? [])], 10);
    const prefShort = comparison?.preferredFrames.length ? comparison.preferredFrames : prefFull.slice(0, 4);
    const otherShort = comparison?.otherFrames.length ? comparison.otherFrames : otherFull.slice(0, 4);
    const frames = lineView === 'preferred' ? (longLine ? prefFull : prefShort) : longLine ? otherFull : otherShort;
    const step = Math.min(lineStep, frames.length);
    const at = step ? frames[step - 1] : undefined;
    const showOther = d.played.uci !== bestUci;
    return {
      board: {
        fen: at ? at.fen : d.fen,
        orientation: game.userColor,
        lastMove: at ? { from: at.from, to: at.to } : undefined,
        arrows: step === 0 && frames[0] ? [arrow(frames[0].from + frames[0].to, lineView === 'preferred' ? 'best' : 'played')] : [],
      },
      prompt: (
        <>
          {showOther && (
            <div className="seg small-seg">
              <button className={`seg-btn ${lineView === 'preferred' ? 'on' : ''}`} onClick={() => (setLineView('preferred'), setLineStep(0))}>
                After {bestSan} (Stockfish)
              </button>
              <button className={`seg-btn ${lineView === 'other' ? 'on' : ''}`} onClick={() => (setLineView('other'), setLineStep(0))}>
                After {d.played.san} ({isUser ? 'you' : 'game'})
              </button>
            </div>
          )}
          <div className="line-moves">
            <button className={`ms-move ${step === 0 ? 'on' : ''}`} onClick={() => setLineStep(0)}>
              start
            </button>
            {frames.map((f, i) => (
              <button key={i} className={`ms-move ${step === i + 1 ? 'on' : ''} ${i === 0 ? (lineView === 'preferred' ? 'best' : 'played') : ''}`} onClick={() => setLineStep(i + 1)}>
                {f.san}
              </button>
            ))}
          </div>
          <p className="muted small">
            {longLine ? "Stockfish's full continuation — it shows the idea, not the only way to play. " : 'Only as many moves as it takes to see the difference. '}
            <button className="link small" onClick={() => (setLongLine(!longLine), setLineStep(0))}>
              {longLine ? 'Show the short version' : 'Show the longer line'}
            </button>
          </p>
          {comparison && step === frames.length && <CoachText text={comparison.summary} className="ply-note" />}
        </>
      ),
      banner: (
        <div className="board-controls">
          <button className="icon" onClick={() => setLineStep(Math.max(0, step - 1))} aria-label="Previous move in line">
            ‹
          </button>
          <button className="btn primary next-btn" onClick={() => setLineStep(Math.min(frames.length, step + 1))} disabled={step >= frames.length}>
            Next ›
          </button>
          {onAnalyze && (
            <button className="btn ghost" onClick={() => onAnalyze(at ? at.fen : d.fen, at ? `after ${at.san} in this line` : `before ${moveLabel(d.played)}`)}>
              Analyze
            </button>
          )}
          {back}
        </div>
      ),
      details: null,
      stateKey: `practice:${ply}:line:${lineView}:${step}`,
    };
  }

  return null;
}
