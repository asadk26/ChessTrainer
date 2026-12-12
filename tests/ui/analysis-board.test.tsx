// @vitest-environment jsdom
// The Analyze board (Guided Review): where it opens, arrows and the spoiler rule, the verdict for a
// tried move, "Try another" with the tried-moves list, and "Opponent replies". The engine is faked.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Chess } from 'chess.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PositionEval } from '../../src/domain/types';
import { gapBetween, qualityOfGap, QUALITY_LABEL } from '../../src/analysis/moveQuality';

// Before 10.dxc3 in chunkmonkey420 vs aa12359 (White to move).
const START = 'r1bq1rk1/ppp2ppp/3p1n2/4p3/2P5/1Qb1P1P1/PP1P1PBP/R1B2RK1 w - - 0 10';
const after = (uci: string, from = START) => {
  const c = new Chess(from);
  c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4) });
  return c.fen();
};
/** Engine scores (side to move) and best moves for the positions the tests visit. */
const BOOK: Record<string, { cp: number; pv: string[] }[]> = {
  [START]: [
    { cp: 40, pv: ['b3c3'] },
    { cp: -20, pv: ['b2c3'] },
    { cp: -100, pv: ['d2c3'] },
  ],
  [after('b3c3')]: [{ cp: -40, pv: ['a7a5'] }],
  [after('b2c3')]: [{ cp: 50, pv: ['f6e4'] }],
  [after('d2c3')]: [{ cp: 120, pv: ['e5e4'] }],
  [after('b3b7')]: [{ cp: 570, pv: ['c8b7'] }],
};
const calls: string[] = [];
vi.mock('../../src/ui/actions', () => ({
  analyseLive: vi.fn(async (fen: string, depth: number, multiPv: number) => {
    calls.push(fen);
    const book = BOOK[fen];
    // Anything else: level, and the first legal move as the "best" one.
    const first = new Chess(fen).moves({ verbose: true })[0];
    const lines = book ?? [{ cp: 0, pv: first ? [first.from + first.to] : [] }];
    return { fen, depth, lines: lines.slice(0, multiPv).map((l) => ({ depth, score: { type: 'cp', value: l.cp }, pv: l.pv })) } satisfies PositionEval;
  }),
}));

const { useAnalysisBoard } = await import('../../src/ui/components/AnalysisBoard');
const { analyzeStartSide, lessonPendingAt } = await import('../../src/ui/components/analysisLogic');
type Start = Parameters<typeof useAnalysisBoard>[0]['start'];

let latest: ReturnType<typeof useAnalysisBoard>;
function Harness({ start }: { start: Start }) {
  latest = useAnalysisBoard({ start, orientation: 'w', you: 'w', onClose: () => {} });
  return latest.panels ? (
    <div>
      {latest.panels.prompt}
      {latest.panels.banner}
    </div>
  ) : null;
}

let root: Root;
let host: HTMLDivElement;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const settle = async (ms = 20) => {
  for (let k = 0; k < 4; k++) await act(async () => void (await new Promise((r) => setTimeout(r, ms))));
};
const open = async (start: Start) => {
  act(() => root.render(<Harness start={start} />));
  await settle();
};
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  act(() => (el as HTMLElement).click());
  await settle();
};
const button = (text: string | RegExp) => [...host.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? '')));
const move = async (uci: string) => {
  const fen = latest.panels!.board.fen;
  const c = new Chess(fen);
  const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4) });
  act(() => void latest.panels!.board.onMove!(uci, m.san, c.fen()));
  await settle();
};
/** A toggle in the Options row (opened first if it's closed). */
const option = async (name: string) => {
  if (!button(name)) await click(host.querySelector('.options-btn'));
  await click(button(name));
};
const verdict = () => host.querySelector('.analyze-verdict')?.textContent ?? '';
const startAt = (spoiler = false): Start => ({ key: `t${Math.random()}`, initial: 'after', after: { fen: START, label: 'before 10.dxc3', spoiler } });

describe('Analyze board', () => {
  it('opens before your inaccurate move, after an opponent’s or a good move', () => {
    expect(analyzeStartSide(true, 'inaccuracy')).toBe('before');
    expect(analyzeStartSide(true, 'mistake')).toBe('before');
    expect(analyzeStartSide(true, 'blunder')).toBe('before');
    expect(analyzeStartSide(true, 'good')).toBe('after');
    expect(analyzeStartSide(true, 'best')).toBe('after');
    expect(analyzeStartSide(false, 'blunder')).toBe('after');
    expect(analyzeStartSide(false, undefined)).toBe('after');
  });

  it('shows the best-move arrow by default, and Top 3 behind the chip', async () => {
    await open(startAt());
    expect(latest.panels!.board.arrows).toEqual([{ from: 'b3', to: 'c3', color: 'best' }]);
    expect(host.querySelector('.explore-best')?.textContent).toMatch(/Best: 10\.Qxc3 → \+0\.4/);
    await option('Top 3');
    expect(latest.panels!.board.arrows!.map((a) => a.color)).toEqual(['best', 'best2', 'best3']);
  });

  it('hides arrows only before an unfinished stop-and-think lesson, not before an untried mistake', () => {
    const moments = [
      { id: 'L', ply: 19, tier: 'lesson' as const },
      { id: 'N', ply: 25, tier: 'note' as const },
      { id: 'old', ply: 31 }, // a moment from before tiers existed counts as a lesson
    ];
    expect(lessonPendingAt(19, moments, new Set())).toBe(true);
    expect(lessonPendingAt(19, moments, new Set(['L']))).toBe(false); // done
    expect(lessonPendingAt(25, moments, new Set())).toBe(false); // a note
    expect(lessonPendingAt(31, moments, new Set())).toBe(true);
    expect(lessonPendingAt(39, moments, new Set())).toBe(false); // an untried mistake has no lesson: arrows show
  });

  it('hides arrows on an unfinished lesson position, and says why', async () => {
    await open(startAt(true));
    expect(latest.panels!.board.arrows).toEqual([]);
    expect(host.textContent).toMatch(/Arrows hidden until you've tried this lesson/);
    await option('Show best move');
    expect(latest.panels!.board.arrows).toHaveLength(1);
  });

  it('gives each tried move a verdict on the app’s own scale, with a badge on its square', async () => {
    await open(startAt());
    await move('b2c3');
    const q = qualityOfGap(gapBetween(40, -50));
    expect(verdict()).toBe(`bxc3 — ${QUALITY_LABEL[q]} · +0.4 → -0.5 (best was Qxc3)`);
    expect(latest.panels!.board.badge).toEqual({ square: 'c3', cls: q });
    await click(button('start'));
    await move('b3b7');
    expect(verdict()).toBe(`Qxb7 — ${QUALITY_LABEL[qualityOfGap(gapBetween(40, -570))]} · +0.4 → -5.7 (best was Qxc3)`);
    expect(verdict()).toMatch(/Blunder/);
  });

  it('tapping a suggestion plays it', async () => {
    await open(startAt());
    await click(host.querySelector('.top-play'));
    expect(latest.panels!.board.fen).toBe(after('b3c3'));
    expect(verdict()).toBe('Qxc3 — Best move · +0.4 → +0.4');
  });

  it('"Try another" returns to the branch start; the tried list keeps every candidate, best first', async () => {
    await open(startAt());
    await move('d2c3');
    await click(host.querySelector('.try-another'));
    expect(latest.panels!.board.fen).toBe(START);
    await move('b3c3');
    await click(host.querySelector('.try-another'));
    await move('b2c3');
    await click(host.querySelector('.try-another'));
    expect(latest.panels!.board.fen).toBe(START);
    const chips = [...host.querySelectorAll('.chip.tried')].map((c) => c.textContent?.replace(/\s+/g, ' ').trim());
    expect(chips).toEqual(['Qxc3 +0.4', 'bxc3 -0.5', 'dxc3 -1.2']);
    // Tapping a chip replays that move.
    await click([...host.querySelectorAll('.chip.tried')][1]);
    expect(latest.panels!.board.fen).toBe(after('b2c3'));
  });

  it('never plays an engine move with "Opponent replies" off; exactly one reply per move with it on', async () => {
    await open(startAt());
    await move('b3c3');
    await settle(120);
    expect(latest.panels!.board.fen).toBe(after('b3c3')); // still Black to move: nothing was played for Black
    expect(host.querySelectorAll('.explore-line .ms-move.engine')).toHaveLength(0);

    await click(button('start'));
    await option('Opponent replies');
    await move('b3c3');
    await settle(150);
    const line = () => [...host.querySelectorAll('.explore-line .ms-move')].map((b) => b.textContent);
    expect(line()).toEqual(['start', '10.Qxc3', 'a5']);
    expect(host.querySelectorAll('.explore-line .ms-move.engine')).toHaveLength(1);
    await settle(150);
    expect(line()).toEqual(['start', '10.Qxc3', 'a5']); // no second reply, no reply to the reply
    await move('a2a3'); // your next move gets its one reply too
    await settle(150);
    expect(host.querySelectorAll('.explore-line .ms-move.engine')).toHaveLength(2);
    expect(line()).toHaveLength(5);
  });

  it('"Show the plan": your moves from Stockfish\'s line as numbered arrows, with the words, until you move', async () => {
    const { planNumbers } = await import('../../src/ui/components/AnalysisBoard');
    const plan = {
      text: 'Stockfish preferred 10.Qxc3: it castles…',
      moves: [
        { uci: 'b3c3', label: '10.Qxc3' },
        { uci: 'c1b2', label: '11.Bb2' },
        { uci: 'c3e5', label: '12.Qe5' },
        { uci: 'b2e5', label: '13.Bxe5' },
      ],
    };
    await open({ key: 'plan', initial: 'before', before: { fen: START, label: 'before 10.dxc3', plan }, after: { fen: after('d2c3'), label: 'after 10.dxc3' } });
    expect(host.querySelector('.plan-text')?.textContent).toBe(plan.text);
    expect([...host.querySelectorAll('.plan-moves li')].map((li) => li.textContent?.trim())).toEqual(['1 10.Qxc3', '2 11.Bb2', '3 12.Qe5', '4 13.Bxe5']);
    expect(latest.panels!.board.arrows?.map((a) => `${a.from}${a.to}:${a.color}`)).toEqual(['b3c3:guess', 'c1b2:guess', 'c3e5:guess', 'b2e5:guess']);
    // Two steps ending on e5 share one marker.
    expect(latest.panels!.board.numbers).toEqual([
      { square: 'c3', n: '1' },
      { square: 'b2', n: '2' },
      { square: 'e5', n: '3·4' },
    ]);
    expect(planNumbers([{ uci: 'e2e4' }])).toEqual([{ square: 'e4', n: '1' }]);
    // Once you move, it's your analysis again: no plan arrows.
    await move('b3c3');
    expect(host.querySelector('.plan-text')).toBeNull();
    expect(latest.panels!.board.numbers).toBeUndefined();
  });
});
