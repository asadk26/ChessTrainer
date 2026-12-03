// Insights: "How these losses happened" and "Recurring mistakes" (in the opening sheet and as a
// page-wide card), with drill-through lists and "Review these in a row". Layout only: the numbers
// come from src/analysis/lossBuckets.ts and recurring.ts.
import { useMemo, useState } from 'react';
import type { Color, StoredGame } from '../../domain/types';
import { LOSS_BUCKETS, LOSS_BUCKET_LABEL, lossBuckets, type LossBucket } from '../../analysis/lossBuckets';
import { recurringDelta, recurringMistakes, type RecurringRow } from '../../analysis/recurring';
import { MIN_GAMES, deltaTone, type OpeningSide } from '../../analysis/insights';
import { gamePlayedAt } from '../../analysis/pipeline';
import { userOutcome } from '../../chess/outcome';
import { navigate } from '../store';
import { BottomSheet } from '../components/ReviewShell';
import { runHref, saveRun } from '../reviewRun';

/** "↑4" / "↓3" against the previous period: green when better, red when worse. */
export function Delta({ value, format = (v) => String(Math.round(Math.abs(v))), higherIsBetter = true }: { value?: number; format?: (v: number) => string; higherIsBetter?: boolean }) {
  if (value === undefined || Math.round(value) === 0) return null;
  return (
    <span className={`delta ${deltaTone(value, higherIsBetter) === 'good' ? 'good-h' : 'bad-h'}`} title="Change against the previous period of the same length">
      {value > 0 ? '↑' : '↓'}
      {format(value)}
    </span>
  );
}

// ------------------------------------------------------------ reopening a sheet from a link

/** Which Insights sheet (and list in it) to open: how "Back to the list" finds its way back. */
export interface SheetTarget {
  /** The opening sheet: side, colour, name, and the variation when narrowed to one. */
  o?: [OpeningSide, Color, string] | [OpeningSide, Color, string, string];
  /** A loss bucket opened in the opening sheet. */
  b?: LossBucket;
  /** A recurring-mistake row (its key), in the opening sheet or the page-wide card. */
  r?: string;
}
export const sheetHref = (t: SheetTarget) => `/insights?sheet=${encodeURIComponent(JSON.stringify(t))}`;
export function parseSheet(raw: string | null): SheetTarget | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------ position lists

const fmtEval = (cp: number) => `${cp > 0 ? '+' : cp < 0 ? '−' : ''}${(Math.abs(cp) / 100).toFixed(1)}`;
const fmtDate = (g: StoredGame) => new Date(gamePlayedAt(g)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const RESULT_WORD = { win: 'won', loss: 'lost', draw: 'drew' } as const;

export interface PositionItem {
  game: StoredGame;
  ply?: number;
  /** "8.Qb3". */
  move?: string;
  before?: number;
  after?: number;
}

/** A list of positions (game, move, eval swing) with Open, and "Review these in a row". */
export function PositionList({ items, title, back }: { items: PositionItem[]; title: string; back: SheetTarget }) {
  const steppable = items.filter((it) => it.ply !== undefined);
  const reviewAll = () => {
    const run = { title, back: sheetHref(back), items: steppable.map((it) => ({ gameId: it.game.id, ply: it.ply!, label: `vs ${it.game.opponentName ?? '?'} · ${it.move ?? ''}` })) };
    saveRun(run);
    navigate(runHref(run, 0));
  };
  return (
    <div className="position-list">
      <ul>
        {items.map((it) => {
          const o = userOutcome(it.game);
          return (
            <li key={`${it.game.id}:${it.ply}`}>
              <div className="pl-text">
                <div className="pl-top">
                  vs <b>{it.game.opponentName ?? '?'}</b>{' '}
                  <span className="muted small">
                    · {fmtDate(it.game)}
                    {o ? ` · ${RESULT_WORD[o]}` : ''}
                  </span>
                </div>
                {it.move && (
                  <div className="small">
                    {it.move}
                    {it.before !== undefined && it.after !== undefined && (
                      <span className="muted">
                        {' '}
                        · {fmtEval(it.before)} → <span className={it.after - it.before <= -150 ? 'bad-h' : ''}>{fmtEval(it.after)}</span>
                      </span>
                    )}
                  </div>
                )}
              </div>
              {it.ply !== undefined && (
                <button className="btn small" onClick={() => navigate(`/game/${it.game.id}/review?ply=${it.ply}`)}>
                  Open
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {steppable.length > 1 && (
        <button className="btn primary small" onClick={reviewAll}>
          Review these in a row ({steppable.length})
        </button>
      )}
    </div>
  );
}

const fromAnalysed = (n: number) => `from ${n} analysed game${n === 1 ? '' : 's'}`;
function SampleNote({ n }: { n: number }) {
  return (
    <span className="muted small">
      {fromAnalysed(n)}
      {n > 0 && n < MIN_GAMES && <span className="few-tag">few games</span>}
    </span>
  );
}

// ------------------------------------------------------------ how these losses happened

export function LossBucketsSection({ games, back, initial }: { games: StoredGame[]; back: Omit<SheetTarget, 'b' | 'r'>; initial?: LossBucket }) {
  const lb = useMemo(() => lossBuckets(games), [games]);
  const [open, setOpen] = useState<LossBucket | undefined>(initial);
  const total = LOSS_BUCKETS.reduce((a, b) => a + lb.counts[b], 0);
  return (
    <div className={`mistake-section ${lb.analysed < MIN_GAMES ? 'few' : ''}`}>
      <div className="section-head">
        <h4>How these losses happened</h4>
        <SampleNote n={lb.analysed} />
      </div>
      {!lb.analysed ? (
        <p className="muted small">Analyse these games to see how the losses happened.</p>
      ) : !total ? (
        <p className="muted small">No analysed losses here.</p>
      ) : (
        <ul className="bucket-list">
          {LOSS_BUCKETS.map((b) => {
            const items = lb.games.filter((x) => x.bucket === b);
            return (
              <li key={b}>
                <button className="bucket-row" aria-expanded={open === b} disabled={!items.length} onClick={() => setOpen(open === b ? undefined : b)}>
                  <span>{LOSS_BUCKET_LABEL[b]}</span>
                  <b>{items.length}</b>
                </button>
                {open === b && items.length > 0 && (
                  <PositionList
                    title={LOSS_BUCKET_LABEL[b]}
                    back={{ ...back, b }}
                    items={items.map((x) => ({ game: x.game, ply: x.ply, move: x.ply !== undefined ? moveName(x.game, x.ply) : undefined, before: x.before, after: x.after }))}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** "8.Qb3" for a ply of a game. */
function moveName(g: StoredGame, ply: number): string | undefined {
  const p = g.plies[ply - 1];
  return p && `${p.moveNumber}${p.color === 'w' ? '.' : '...'}${p.san}`;
}

// ------------------------------------------------------------ recurring mistakes

function RecurringRowView({ row, delta, onSelect, open }: { row: RecurringRow; delta?: number; onSelect: () => void; open?: boolean }) {
  return (
    <button className="rec-row" aria-expanded={open} onClick={onSelect}>
      <div className="rec-head">
        <span className="rec-label">
          {row.label}
          {row.qualifiers.length > 0 && <span className="muted"> · {row.qualifiers.join(' · ')}</span>}
        </span>
        <span className="rec-count small">
          <b>{row.games}</b> games <span className="muted">({row.lost} lost)</span> <Delta value={delta} higherIsBetter={false} />
        </span>
      </div>
      <p className="rec-rule small">{row.rule}</p>
      {row.mostlyIn && <p className="muted small rec-where">mostly in: {row.mostlyIn}</p>}
    </button>
  );
}

const rowItems = (row: RecurringRow): PositionItem[] => row.positions.map((p) => ({ game: p.game, ply: p.ply, move: p.label, before: p.before, after: p.after }));
const rowTitle = (row: RecurringRow) => [row.label, ...row.qualifiers].join(' · ');

/** Recurring mistakes inside the opening sheet: the top 3, each opening into its positions in place. */
export function RecurringSection({ games, prev, compare, back, initial }: { games: StoredGame[]; prev: StoredGame[]; compare: boolean; back: Omit<SheetTarget, 'b' | 'r'>; initial?: string }) {
  const stats = useMemo(() => recurringMistakes(games), [games]);
  const [open, setOpen] = useState<string | undefined>(initial);
  const rows = stats.rows.slice(0, 3);
  return (
    <div className={`mistake-section ${stats.analysed < MIN_GAMES ? 'few' : ''}`}>
      <div className="section-head">
        <h4>Recurring mistakes</h4>
        <SampleNote n={stats.analysed} />
      </div>
      {!rows.length ? (
        <p className="muted small">{stats.analysed ? 'No kind of mistake came up in 3 or more of these games.' : 'Analyse these games to see your recurring mistakes.'}</p>
      ) : (
        <ul className="rec-list">
          {rows.map((row) => (
            <li key={row.key}>
              <RecurringRowView row={row} open={open === row.key} delta={compare ? recurringDelta(row.games, prev, row.match) : undefined} onSelect={() => setOpen(open === row.key ? undefined : row.key)} />
              {open === row.key && <PositionList title={rowTitle(row)} back={{ ...back, r: row.key }} items={rowItems(row)} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The page-wide card: the top 5 across all filtered games; a row opens its positions in a sheet. */
export function RecurringCard({ games, prev, compare, initial }: { games: StoredGame[]; prev: StoredGame[]; compare: boolean; initial?: string }) {
  const stats = useMemo(() => recurringMistakes(games), [games]);
  const rows = stats.rows.slice(0, 5);
  const [selected, setSelected] = useState<string | undefined>(initial);
  const sel = stats.rows.find((r) => r.key === selected);
  return (
    <section className={`card results-card recurring-card ${stats.analysed < MIN_GAMES ? 'few' : ''}`}>
      <div className="card-head">
        <h3>Recurring mistakes</h3>
        <SampleNote n={stats.analysed} />
      </div>
      <p className="muted small card-sub">The same kind of mistake in 3 or more games, most games lost first.</p>
      {!rows.length ? (
        <p className="muted small">{stats.analysed ? 'No kind of mistake has come up in 3 or more of these games.' : 'Analyse some games to see your recurring mistakes.'}</p>
      ) : (
        <ul className="rec-list">
          {rows.map((row) => (
            <li key={row.key}>
              <RecurringRowView row={row} delta={compare ? recurringDelta(row.games, prev, row.match) : undefined} onSelect={() => setSelected(row.key)} />
            </li>
          ))}
        </ul>
      )}
      <BottomSheet open={!!sel} onClose={() => setSelected(undefined)} title={sel ? rowTitle(sel) : ''}>
        {sel && (
          <div className="opening-detail">
            <p className="small">{sel.rule}</p>
            <p className="muted small">
              {sel.games} games ({sel.lost} lost) · your biggest slip of this kind in each
            </p>
            <PositionList title={rowTitle(sel)} back={{ r: sel.key }} items={rowItems(sel)} />
          </div>
        )}
      </BottomSheet>
    </section>
  );
}
