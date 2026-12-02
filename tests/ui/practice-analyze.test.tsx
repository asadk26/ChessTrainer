// @vitest-environment jsdom
// The practice board's "Try your own move" opens the Analyze board on the decision position — the
// hook-up the AI Coach tab and Guided Review both use. Without an Analyze opener the button is hidden.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ui/actions', async (orig) => ({
  ...(await orig<typeof import('../../src/ui/actions')>()),
  analysePosition: vi.fn(async () => undefined),
  aiReady: vi.fn(async () => false),
}));

const { usePracticeBoard } = await import('../../src/ui/components/PracticeBoard');
const { coachFromPositions } = await import('../../src/analysis/pipeline');
const { fixtureGame } = await import('../helpers');
const { moveLabel } = await import('../../src/chess/pgn');

const { game: g, positions } = fixtureGame('queen-blunder-game');
const game = coachFromPositions(g, positions, []).game;
// One of your own moves that wasn't Stockfish's choice.
const ply = game.analysis!.moves.findIndex((e, i) => game.plies[i].color === game.userColor && !e.isBest) + 1;

function Harness({ onAnalyze }: { onAnalyze?: (fen: string, label: string) => void }) {
  const p = usePracticeBoard(game, ply, () => {}, onAnalyze);
  return p ? <div>{p.banner}</div> : null;
}

let root: Root;
let host: HTMLDivElement;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const tryButton = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try your own move');

describe('practice board → Analyze', () => {
  it('"Try your own move" opens Analyze on the position before your move', async () => {
    const onAnalyze = vi.fn();
    await act(async () => root.render(<Harness onAnalyze={onAnalyze} />));
    act(() => tryButton()!.click());
    const p = game.plies[ply - 1];
    expect(onAnalyze).toHaveBeenCalledWith(p.fenBefore, `before ${moveLabel(p)}`);
  });
  it('is hidden when there is no Analyze board to open', async () => {
    await act(async () => root.render(<Harness />));
    expect(tryButton()).toBeUndefined();
  });
});
