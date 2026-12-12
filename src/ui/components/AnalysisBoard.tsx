// Analyze: one free-analysis board for Guided Review. You move for BOTH sides; the eval bar follows
// every position; Stockfish's best move (and its top 3) shows as arrows, on by default — except on a
// lesson you haven't tried yet. Every move you try gets a one-line verdict against the best move
// from that position, and the moves tried from the same position are listed best-first so several
// candidates can be compared. "Opponent replies" (off by default) lets Stockfish answer each move.
// Always marked as not your game.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { Arrow, Color, PositionEval } from '../../domain/types';
import { positionCp, scoreToCp } from '../../analysis/evaluation';
import { evalText } from '../../coach/momentContext';
import { sideEvalText } from '../../coach/moveCard';
import { analyseLive } from '../actions';
import type { Panels } from './reviewParts';
import { lineLabels, moveLabelAt, playInLine, sanOf, type ExploreMove } from './exploreLine';
import { nextBranchStart, recordTry, triedHere, verdictFor, type AnalyzeSide, type TriedMoves } from './analysisLogic';

export const EXPLORE_DEPTH = 16;
/** Partial results shallower than this jump around too much to show. */
export const SHOW_FROM_DEPTH = 8;
const PREF_BEST = 'chesscoach:analyze:showBest';
const PREF_TOP = 'chesscoach:explore:top3';
/** A beat before Stockfish's reply appears, so you see your own move land first. */
const REPLY_DELAY_MS = 350;

const readPref = (k: string, fallback: boolean) => {
  try {
    const v = localStorage.getItem(k);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
};
const writePref = (k: string, on: boolean) => {
  try {
    localStorage.setItem(k, on ? '1' : '0');
  } catch {
    /* private mode: the toggle still works for this visit */
  }
};

export interface AnalyzePosition {
  fen: string;
  /** "before 20.Bxa7" / "after 20.Bxa7": names the position in the header toggle and the hint. */
  label: string;
  /** A lesson you haven't tried starts from here: arrows start hidden. */
  spoiler?: boolean;
  /** "Show the plan": Stockfish's moves for your side, drawn as numbered arrows here, with the words. */
  plan?: { moves: { uci: string; label: string }[]; text: string };
}

export interface AnalyzeStart {
  /** Changes when a different start is opened (restarts the line and the tried moves). */
  key: string;
  before?: AnalyzePosition;
  after?: AnalyzePosition;
  initial: AnalyzeSide;
}

export interface AnalyzeOptions {
  start: AnalyzeStart | null;
  orientation: Color;
  /** Whose numbers: evals are said from this side ("you +0.8"). */
  you: Color;
  onClose: () => void;
}

interface Played extends ExploreMove {
  by: 'you' | 'engine';
}
interface EvalEntry {
  pos?: PositionEval;
  done: boolean;
  multiPv: number;
}

const arrowOf = (uci: string, color: Arrow['color']): Arrow => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), color });
/** One marker per target square: "2" or, when two steps land on the same square, "1·3". */
export function planNumbers(moves: { uci: string }[]): { square: string; n: string }[] {
  const by = new Map<string, number[]>();
  moves.forEach((m, i) => by.set(m.uci.slice(2, 4), [...(by.get(m.uci.slice(2, 4)) ?? []), i + 1]));
  return [...by].map(([square, ns]) => ({ square, n: ns.join('·') }));
}

const turnOf = (fen: string): Color => (fen.split(' ')[1] === 'b' ? 'b' : 'w');
const usable = (e: EvalEntry | undefined) => !!e?.pos && (e.done || e.pos.depth >= SHOW_FROM_DEPTH) && (!!e.pos.terminal || e.pos.lines.length > 0);

function moveFrom(fen: string, uci: string): ExploreMove | undefined {
  const c = new Chess(fen);
  try {
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return { uci, san: m.san, fen: c.fen(), from: m.from, to: m.to };
  } catch {
    return undefined;
  }
}

export function useAnalysisBoard({ start, orientation, you, onClose }: AnalyzeOptions) {
  const [side, setSide] = useState<AnalyzeSide>('after');
  const [line, setLine] = useState<Played[]>([]);
  const [cursor, setCursor] = useState(0);
  const [branchStart, setBranchStart] = useState(0);
  const [tried, setTried] = useState<TriedMoves>({});
  const [evals, setEvals] = useState<Record<string, EvalEntry>>({});
  const [showBest, setShowBest] = useState(() => readPref(PREF_BEST, true));
  const [top3, setTop3] = useState(() => readPref(PREF_TOP, false));
  const [spoilerHidden, setSpoilerHidden] = useState(false);
  const [replies, setReplies] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [pendingReply, setPendingReply] = useState<{ fen: string; at: number } | null>(null);

  const origin = start ? (side === 'before' ? start.before : start.after) ?? start.after ?? start.before : undefined;
  const rootFen = origin?.fen ?? '';

  // A different start, or the other side of the move: a fresh line and a fresh tried-moves list.
  const startKey = start?.key;
  useEffect(() => {
    setSide(start ? (start[start.initial] ? start.initial : start.after ? 'after' : 'before') : 'after');
  }, [startKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setLine([]);
    setCursor(0);
    setBranchStart(0);
    setTried({});
    setPendingReply(null);
    setSpoilerHidden(!!origin?.spoiler);
  }, [startKey, rootFen]); // eslint-disable-line react-hooks/exhaustive-deps

  const fen = cursor > 0 ? line[cursor - 1]?.fen ?? rootFen : rootFen;
  const parentFen = cursor > 1 ? line[cursor - 2].fen : rootFen;
  const last = cursor > 0 ? line[cursor - 1] : undefined;
  const arrowsOn = showBest && !spoilerHidden;
  const multiPv = arrowsOn && top3 ? 3 : 1;

  // One search at a time: the position on the board first; once that's done, the position the last
  // move was played from, if its verdict still needs it. Moving again cancels the old search, so the
  // numbers on screen always belong to the position they're shown for.
  const here = evals[fen];
  const parent = evals[parentFen];
  const target = !fen ? undefined : !here?.done || here.multiPv < multiPv ? { fen, multiPv } : last && !parent?.done ? { fen: parentFen, multiPv: 1 } : undefined;
  const seq = useRef(0);
  useEffect(() => {
    if (!start || !target) return;
    const my = ++seq.current;
    const ctl = new AbortController();
    const put = (pos: PositionEval | undefined, done: boolean) =>
      setEvals((m) => {
        const old = m[target.fen];
        // Never replace a finished, deeper answer with a partial one.
        if (old?.done && old.multiPv >= target.multiPv && !done) return m;
        return { ...m, [target.fen]: { pos: pos ?? old?.pos, done, multiPv: target.multiPv } };
      });
    void analyseLive(target.fen, EXPLORE_DEPTH, target.multiPv, {
      signal: ctl.signal,
      onUpdate: (pos) => seq.current === my && pos.depth >= SHOW_FROM_DEPTH && put(pos, false),
    }).then((pos) => {
      if (seq.current === my && !ctl.signal.aborted) put(pos, true);
    });
    return () => ctl.abort();
  }, [start ? target?.fen : undefined, target?.multiPv]); // eslint-disable-line react-hooks/exhaustive-deps

  const pos = here?.pos;
  const thinking = !!start && !here?.done;
  const turn = turnOf(fen || 'w w');
  const whiteCp = pos && (pos.lines.length || pos.terminal) ? (turn === 'w' ? positionCp(pos) : -positionCp(pos)) : undefined;
  const labels = useMemo(() => (origin ? lineLabels(origin.fen, line) : []), [origin, line]);

  // The verdict on the move that led here, refined as the searches deepen.
  const verdict = useMemo(() => {
    if (!last || !usable(parent) || !usable(here)) return undefined;
    const bestUci = parent!.pos!.lines[0]?.pv[0];
    return verdictFor({ parent: parent!.pos!, child: here!.pos!, uci: last.uci, san: last.san, mover: turnOf(parentFen), you, bestSan: bestUci ? sanOf(parentFen, bestUci) : undefined });
  }, [last, parent, here, parentFen, you]);

  // Every verdict goes into the list of moves tried from that position.
  useEffect(() => {
    if (!last || !verdict) return;
    const mover = turnOf(parentFen);
    setTried((t) =>
      recordTry(t, parentFen, { uci: last.uci, san: last.san, moverCp: mover === you ? verdict.afterYou : -verdict.afterYou, youCp: verdict.afterYou, quality: verdict.quality }),
    );
  }, [verdict, last, parentFen, you]);

  // "Opponent replies": once the position after your move is analysed, Stockfish plays its move.
  useEffect(() => {
    if (!pendingReply || !replies) return;
    if (cursor !== pendingReply.at || fen !== pendingReply.fen) return setPendingReply(null);
    const e = evals[pendingReply.fen];
    if (!e?.done) return;
    const uci = e.pos?.lines[0]?.pv[0];
    const timer = window.setTimeout(() => {
      setPendingReply(null);
      const mv = uci && !e.pos?.terminal ? moveFrom(pendingReply.fen, uci) : undefined;
      if (mv) apply(pendingReply.at, mv, 'engine');
    }, REPLY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (!start || !origin) return { active: false as const, panels: null, whiteCp: undefined, undo: () => {}, redo: () => {} };

  function apply(at: number, mv: ExploreMove, by: Played['by']) {
    const sameAsNext = line[at]?.uci === mv.uci;
    const next = playInLine(line, at, { ...mv, by } as Played);
    setLine(next.line as Played[]);
    setCursor(next.cursor);
    if (by === 'you') setBranchStart((b) => nextBranchStart(b, at, line.length, sameAsNext));
    if (by === 'you' && replies) setPendingReply({ fen: mv.fen, at: next.cursor });
  }

  const undo = () => setCursor((c) => Math.max(0, c - 1));
  const redo = () => setCursor((c) => Math.min(line.length, c + 1));
  const reset = () => setCursor(0);
  const tryAnother = () => setCursor(branchStart);
  const play = (at: number, uci: string) => {
    const from = at > 0 ? line[at - 1].fen : rootFen;
    const mv = moveFrom(from, uci);
    if (mv) apply(at, mv, 'you');
  };

  const onMove = (uci: string, san: string, fenAfter: string) => {
    apply(cursor, { uci, san, fen: fenAfter, from: uci.slice(0, 2), to: uci.slice(2, 4) }, 'you');
    return true;
  };

  // Stockfish's top move(s) for the side to move, with the eval after each (from your side).
  const tops = (arrowsOn && pos ? pos.lines.slice(0, top3 ? 3 : 1) : [])
    .map((l) => {
      const uci = l.pv[0];
      const san = uci ? sanOf(fen, uci) : '';
      const cpMover = scoreToCp(l.score);
      return san ? { uci, label: moveLabelAt(fen, san), cpYou: turn === you ? cpMover : -cpMover } : undefined;
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  const colors: Arrow['color'][] = ['best', 'best2', 'best3'];
  const sideName = turn === 'w' ? 'White' : 'Black';
  const gameOver = pos?.terminal;
  const branchFen = branchStart > 0 ? line[branchStart - 1]?.fen ?? rootFen : rootFen;
  const triedList = triedHere(tried, branchFen);
  const waitingForReply = !!pendingReply;

  const spinner = thinking ? <span className="spinner" role="status" aria-label="Stockfish is thinking" /> : null;
  const evalNow =
    gameOver === 'checkmate'
      ? `Checkmate — ${turn === 'w' ? 'Black' : 'White'} wins.`
      : gameOver
        ? 'Draw.'
        : whiteCp !== undefined
          ? `${sideEvalText(you === 'w' ? whiteCp : -whiteCp, you)} · ${sideName} to move`
          : `${sideName} to move`;
  const both = !!start.before && !!start.after;
  const planHere = cursor === 0 && origin.plan?.moves.length ? origin.plan : undefined;

  const panels: Panels = {
    board: {
      fen,
      orientation,
      movable: gameOver || waitingForReply ? undefined : turn,
      onMove,
      lastMove: last ? { from: last.from, to: last.to } : undefined,
      // At the start of a plan, the plan's arrows (numbered) instead of Stockfish's top move.
      arrows: planHere ? planHere.moves.map((m) => arrowOf(m.uci, 'guess')) : tops.map((t, i) => arrowOf(t.uci, colors[i])),
      numbers: planHere ? planNumbers(planHere.moves) : undefined,
      badge: last && verdict ? { square: last.to, cls: verdict.quality } : undefined,
    },
    prompt: (
      <div className="explore-prompt">
        <div className="explore-head">
          <span className="explore-tag">Exploring — not your game</span>
          {spinner}
          <button className="explore-close" onClick={onClose} aria-label="Close Analyze">
            ✕
          </button>
        </div>
        {planHere && (
          <div className="plan-box">
            <p className="plan-text">{planHere.text}</p>
            <ol className="plan-moves" aria-label="Stockfish's plan for you">
              {planHere.moves.map((m, i) => (
                <li key={m.uci + i}>
                  <span className="plan-num">{i + 1}</span> {m.label}
                </li>
              ))}
            </ol>
          </div>
        )}
        {verdict ? (
          <p className={`analyze-verdict qb-text-${verdict.quality}`} role="status">
            {verdict.text}
          </p>
        ) : last ? (
          <p className="analyze-verdict muted">{last.san} — checking…</p>
        ) : (
          <p className="explore-eval">
            {evalNow}
            {thinking && pos ? <span className="explore-depth"> · depth {pos.depth}</span> : null}
          </p>
        )}
        {spoilerHidden && showBest ? (
          <p className="explore-hint">Arrows hidden until you've tried this lesson.</p>
        ) : (
          arrowsOn &&
          !gameOver && (
            <p className="explore-best">
              {tops.length === 0 ? (
                <span className="muted">Best move: thinking…</span>
              ) : (
                tops.map((t, i) => (
                  <span key={t.uci} className={`explore-top top-${i + 1}`}>
                    {i === 0 ? 'Best: ' : ''}
                    <button className="top-play" onClick={() => play(cursor, t.uci)} disabled={waitingForReply} aria-label={`Play ${t.label}`}>
                      <b>{t.label}</b> → {evalText(t.cpYou)}
                    </button>
                    {i < tops.length - 1 ? ' · ' : ''}
                  </span>
                ))
              )}
            </p>
          )
        )}
        {!line.length && !arrowsOn && !spoilerHidden && <p className="explore-hint">From the position {origin.label}. Move pieces for both sides.</p>}
      </div>
    ),
    banner: (
      <div className="explore-dock analyze-dock">
        <div className="explore-nav">
          <button className="icon" onClick={undo} disabled={cursor === 0} aria-label="Undo">
            ‹
          </button>
          <div className="explore-line" aria-label="Moves on the board">
            <button className={`ms-move ${cursor === 0 ? 'on' : ''}`} onClick={reset}>
              start
            </button>
            {line.map((m, i) => (
              <button key={i} className={`ms-move ${cursor === i + 1 ? 'on' : ''} ${i >= cursor ? 'ahead' : ''} ${m.by === 'engine' ? 'engine' : ''}`} onClick={() => setCursor(i + 1)}>
                {labels[i] ?? m.san}
              </button>
            ))}
            {!line.length && <span className="muted small">Your moves appear here</span>}
          </div>
          <button className="icon" onClick={redo} disabled={cursor >= line.length} aria-label="Redo">
            ›
          </button>
          <button className={`icon options-btn ${optionsOpen ? 'on' : ''}`} onClick={() => setOptionsOpen(!optionsOpen)} aria-expanded={optionsOpen} aria-controls="analyze-options" aria-label="Options" title="Options">
            ⚙
          </button>
        </div>
        <button className="btn analyze-back" onClick={onClose}>
          ← Back to review
        </button>
        {optionsOpen && (
          <div className="analyze-options" id="analyze-options" role="group" aria-label="Analyze options">
            {both && (
              <div className="seg analyze-side" role="group" aria-label="Start from">
                {(['before', 'after'] as const).map((sd) => (
                  <button key={sd} className={`seg-btn ${side === sd ? 'on' : ''}`} aria-pressed={side === sd} aria-label={`Start ${start[sd]!.label}`} title={`Start ${start[sd]!.label}`} onClick={() => setSide(sd)}>
                    {sd === 'before' ? 'Before' : 'After'}
                  </button>
                ))}
              </div>
            )}
            <button
              className={`chip toggle ${arrowsOn ? 'on' : ''}`}
              aria-pressed={arrowsOn}
              onClick={() => {
                const on = !arrowsOn;
                setSpoilerHidden(false);
                setShowBest(on);
                writePref(PREF_BEST, on);
              }}
            >
              Show best move
            </button>
            {arrowsOn && (
              <button
                className={`chip toggle ${top3 ? 'on' : ''}`}
                aria-pressed={top3}
                title="Show Stockfish's top 3 moves"
                onClick={() => {
                  setTop3(!top3);
                  writePref(PREF_TOP, !top3);
                }}
              >
                Top 3
              </button>
            )}
            <button className={`chip toggle ${replies ? 'on' : ''}`} aria-pressed={replies} title="Stockfish plays the reply after each of your moves" onClick={() => (setReplies(!replies), setPendingReply(null))}>
              Opponent replies
            </button>
            <button className="chip toggle" onClick={reset} disabled={cursor === 0} title="Back to game position">
              ↺ Game position
            </button>
          </div>
        )}
        {triedList.length > 0 && (
          <div className="tried-chips" aria-label="Moves tried here">
            {/* With a few candidates listed, the button shrinks to its icon so they share one row. */}
            <button className="chip try-another" onClick={tryAnother} disabled={cursor === branchStart} aria-label="Try another" title="Try another">
              {triedList.length >= 3 ? '↩' : '↩ Try another'}
            </button>
            {triedList.map((t) => (
              <button key={t.uci} className={`chip tried q-${t.quality}`} onClick={() => play(branchStart, t.uci)} disabled={waitingForReply}>
                {t.san} <span className="tried-eval">{evalText(t.youCp)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    ),
    details: null,
    stateKey: `analyze:${start.key}:${side}:${cursor}:${line.length}`,
  };

  return { active: true as const, panels, whiteCp, undo, redo };
}
