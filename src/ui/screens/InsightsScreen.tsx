import { useEffect, useMemo, useState } from 'react';
import type { Color, StoredGame } from '../../domain/types';
import { aggregateProfile, describeFrequency } from '../../profile/profile';
import { gamePlayedAt, isRealGame } from '../../analysis/pipeline';
import { gameStats, trend } from '../../analysis/engineReview';
import { byColor, byTimeOfDay, resultsBy, startedAt, TIME_OF_DAY, type ResultRow } from '../../analysis/results';
import { patternStats, type PatternStat } from '../../analysis/patternStats';
import { PATTERN_RULE, PATTERN_RULE_MISSED } from '../../analysis/patterns';
import {
  MIN_GAMES,
  PERIODS,
  THRESHOLD_STEP,
  clampThreshold,
  filterSummary,
  matchesOpponents,
  opponentsLabel,
  filterInsights,
  openingDetail,
  openingGroups,
  variationLabel,
  periodDelta,
  previousPeriod,
  scoreOf,
  type InsightFilter,
  type OpeningSide,
  type Opponents,
  type Period,
} from '../../analysis/insights';
import { phaseStats, type Phase, type PhaseStats } from '../../analysis/phases';
import { CLOCK_MOVE, CLOCK_TARGET_SECONDS, clockStats, mmss } from '../../analysis/clock';
import { navigate, useApp, useRoute } from '../store';
import { Delta, LossBucketsSection, RecurringCard, RecurringSection, parseSheet, type SheetTarget } from './InsightsMistakes';
import { gameOpening, myOpenings } from '../../analysis/gameList';
import { ScreenHeader } from '../components/AppShell';
import { BottomSheet } from '../components/ReviewShell';

const TREND: Record<string, string> = { improving: '↘ improving', worsening: '↗ more often', stable: '→ stable', new: 'new', insufficient: '' };
const PERIOD_LABEL: Record<Period, string> = { '7d': '7D', '30d': '30D', '90d': '90D', all: 'All' };
const PERIOD_TEXT: Record<Period, string> = { '7d': 'in the last 7 days', '30d': 'in the last 30 days', '90d': 'in the last 90 days', all: 'so far' };
const PREF = 'chesscoach:insights:filter';
const OPPONENTS_ALL: Opponents[] = ['all', 'higher', 'above'];
/** " against higher-rated opponents" / " against opponents rated 1150+" / "". */
const opponentsText = (f: InsightFilter) =>
  f.opponents === 'higher' ? ' against higher-rated opponents' : f.opponents === 'above' ? ` against opponents rated ${f.threshold}+` : '';

function readFilter(): InsightFilter {
  try {
    const v = JSON.parse(localStorage.getItem(PREF) ?? '{}');
    return { period: PERIODS.includes(v.period) ? v.period : 'all', opponents: OPPONENTS_ALL.includes(v.opponents) ? v.opponents : 'all', threshold: clampThreshold(v.threshold) };
  } catch {
    return { period: 'all', opponents: 'all', threshold: clampThreshold(undefined) };
  }
}
function saveFilter(f: InsightFilter) {
  try {
    localStorage.setItem(PREF, JSON.stringify(f));
  } catch {
    /* private mode: the filter still works for this visit */
  }
}

export function InsightsScreen() {
  const { games } = useApp();
  const real = useMemo(() => games.filter(isRealGame), [games]);
  const [filter, setFilterState] = useState<InsightFilter>(readFilter);
  const setFilter = (f: InsightFilter) => (setFilterState(f), saveFilter(f));
  const now = useMemo(() => Date.now(), [games]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = useMemo(() => filterInsights(games, filter, now), [games, filter, now]);
  const prev = useMemo(() => previousPeriod(games, filter, now), [games, filter, now]);
  const analyzed = useMemo(() => cur.filter((g) => g.status === 'analyzed'), [cur]);
  // "Back to the list" from Guided Review reopens the sheet it came from (then the link is tidied away).
  const { query } = useRoute();
  const [target] = useState<SheetTarget | undefined>(() => parseSheet(query.get('sheet')));
  useEffect(() => {
    if (target) window.history.replaceState(null, '', '#/insights');
  }, [target]);

  if (!real.length)
    return (
      <div className="narrow insights-screen">
        <ScreenHeader title="Insights" />
        <section className="card">
          <p className="muted">Sync or import some games and your results, openings, strengths, recurring weaknesses and trends show up here.</p>
        </section>
      </div>
    );

  const next = PERIODS[PERIODS.indexOf(filter.period) + 1];
  return (
    <div className="narrow insights-screen">
      <ScreenHeader title="Insights" />
      <Filters filter={filter} onChange={setFilter} games={games} now={now} count={cur.length} />
      {cur.length < MIN_GAMES ? (
        <section className="card insights-empty">
          <p>
            Only {cur.length} game{cur.length === 1 ? '' : 's'}
            {opponentsText(filter)} {PERIOD_TEXT[filter.period]}.{' '}
            {next ? (
              <button className="link" onClick={() => setFilter({ ...filter, period: next })}>
                Try {PERIOD_LABEL[next]}.
              </button>
            ) : filter.opponents !== 'all' ? (
              <button className="link" onClick={() => setFilter({ ...filter, opponents: 'all' })}>
                Try all opponents.
              </button>
            ) : null}
          </p>
        </section>
      ) : (
        <>
          <ResultsCard games={cur} prev={prev} compare={filter.period !== 'all'} />
          <OpeningsCard games={cur} prev={prev} compare={filter.period !== 'all'} initial={target?.o ? target : undefined} />
          <PhaseCard games={cur} />
          <RecurringCard games={cur} prev={prev} compare={filter.period !== 'all'} initial={!target?.o ? target?.r : undefined} />
          <ClockCard games={cur} prev={prev} compare={filter.period !== 'all'} />
          <TimeOfDayCard games={cur} />
          <AccuracyCard games={cur} />
          {analyzed.length > 0 ? (
            <>
              <ProfileCards games={cur} />
              <TacticsCard games={cur} />
            </>
          ) : (
            <section className="card">
              <p className="muted">Analyze some games (Games tab) to see your strengths, recurring weaknesses and the tactics that cost you.</p>
            </section>
          )}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------ filters

function Filters({ filter, onChange, games, now, count }: { filter: InsightFilter; onChange: (f: InsightFilter) => void; games: StoredGame[]; now: number; count: number }) {
  const [sheet, setSheet] = useState(false);
  const summary = filterSummary(filter, count);
  return (
    <>
      <div className="insights-filters">
        <div className="filter-controls">
          <div className="segmented" role="group" aria-label="Period">
            {PERIODS.map((p) => (
              <button key={p} className={filter.period === p ? 'on' : ''} aria-pressed={filter.period === p} onClick={() => onChange({ ...filter, period: p })}>
                {PERIOD_LABEL[p]}
              </button>
            ))}
          </div>
          <button className={`filter-pill ${filter.opponents !== 'all' ? 'on' : ''}`} aria-haspopup="dialog" onClick={() => setSheet(true)}>
            Opponents: <b>{opponentsLabel(filter)}</b>
            <span className="caret" aria-hidden>
              ▾
            </span>
          </button>
        </div>
        {summary && <p className="filter-summary muted small">{summary}</p>}
      </div>
      <OpponentsSheet open={sheet} onClose={() => setSheet(false)} filter={filter} onChange={onChange} games={games} now={now} />
    </>
  );
}

function OpponentsSheet({ open, onClose, filter, onChange, games, now }: { open: boolean; onClose: () => void; filter: InsightFilter; onChange: (f: InsightFilter) => void; games: StoredGame[]; now: number }) {
  const threshold = filter.threshold ?? clampThreshold(undefined);
  // How many games each choice leaves in the current period.
  const inPeriod = useMemo(() => (open ? filterInsights(games, { period: filter.period, opponents: 'all' }, now) : []), [open, games, filter.period, now]);
  const count = (o: Opponents, t = threshold) => inPeriod.filter((g) => matchesOpponents(g, { opponents: o, threshold: t })).length;
  const pick = (o: Opponents) => {
    onChange({ ...filter, opponents: o });
    if (o !== 'above') onClose();
  };
  const step = (d: number) => onChange({ ...filter, opponents: 'above', threshold: clampThreshold(threshold + d) });
  const n = (k: number) => `${k} game${k === 1 ? '' : 's'}`;
  return (
    <BottomSheet open={open} onClose={onClose} title="Opponents">
      <div className="opp-options" role="radiogroup" aria-label="Opponents">
        <label className={`opp-option ${filter.opponents === 'all' ? 'on' : ''}`}>
          <input type="radio" name="opponents" checked={filter.opponents === 'all'} onChange={() => pick('all')} />
          <span className="opp-text">All opponents</span>
          <span className="muted small">{n(count('all'))}</span>
        </label>
        <label className={`opp-option ${filter.opponents === 'higher' ? 'on' : ''}`}>
          <input type="radio" name="opponents" checked={filter.opponents === 'higher'} onChange={() => pick('higher')} />
          <span className="opp-text">
            Higher-rated than me
            <span className="muted small">rated above you in that game</span>
          </span>
          <span className="muted small">{n(count('higher'))}</span>
        </label>
        <div className={`opp-option ${filter.opponents === 'above' ? 'on' : ''}`}>
          <label className="opp-radio">
            <input type="radio" name="opponents" checked={filter.opponents === 'above'} onChange={() => pick('above')} />
            <span className="opp-text">
              Rated at least
              <span className="muted small">{n(count('above'))}</span>
            </span>
          </label>
          <div className="stepper" role="group" aria-label="Rating threshold">
            <button aria-label={`Lower by ${THRESHOLD_STEP}`} onClick={() => step(-THRESHOLD_STEP)}>
              −
            </button>
            <output aria-live="polite">{threshold}</output>
            <button aria-label={`Raise by ${THRESHOLD_STEP}`} onClick={() => step(THRESHOLD_STEP)}>
              +
            </button>
          </div>
        </div>
        <p className="muted small">Games without the opponent&apos;s rating are left out of the rating filters.</p>
        <button className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------ results

function ResultsCard({ games, prev, compare }: { games: StoredGame[]; prev: StoredGame[]; compare: boolean }) {
  const overall = useMemo(() => scoreOf(games), [games]);
  const before = useMemo(() => (compare ? scoreOf(prev) : undefined), [prev, compare]);
  const colors = useMemo(() => resultsBy(games, byColor), [games]);
  if (!overall) return null;
  const delta = compare ? periodDelta(overall.score, before?.score, before?.n ?? 0) : undefined;
  return (
    <section className="card results-card">
      <h3>Results</h3>
      <div className="record">
        <span className="record-main">
          <b className="w">{overall.w}W</b> <b className="d">{overall.d}D</b> <b className="l">{overall.l}L</b>
        </span>
        <span className="muted small">
          {overall.score}% score <Delta value={delta} /> · {overall.n} game{overall.n === 1 ? '' : 's'}
        </span>
      </div>
      <ResultBar r={overall} />

      <h4>By colour</h4>
      <ResultTable rows={colors} />
    </section>
  );
}

function TimeOfDayCard({ games }: { games: StoredGame[] }) {
  const times = useMemo(() => {
    const rows = resultsBy(games, byTimeOfDay());
    return TIME_OF_DAY.flatMap((t) => rows.filter((r) => r.key === t.key));
  }, [games]);
  const untimed = useMemo(() => games.filter((g) => !startedAt(g)).length, [games]);
  return (
    <section className="card results-card">
      <h3>By time of day</h3>
      {times.length ? <ResultTable rows={times} /> : <p className="muted small">Your PGNs don't say what time the games were played (Chess.com games synced here do).</p>}
      {times.length > 0 && untimed > 0 && (
        <p className="muted small">
          {untimed} game{untimed === 1 ? '' : 's'} without a start time {untimed === 1 ? "isn't" : "aren't"} counted here.
        </p>
      )}
    </section>
  );
}

function ResultTable({ rows, onSelect, fadeSmall = false }: { rows: ResultRow[]; onSelect?: (r: ResultRow) => void; fadeSmall?: boolean }) {
  return (
    <ul className="result-table">
      {rows.map((r) => {
        const few = fadeSmall && r.n < MIN_GAMES;
        const body = (
          <>
            <div className="rt-head">
              <span className="rt-label rt-label-tagged">
                <span className="rt-name">{r.label}</span>
                {few && <span className="few-tag">few games</span>}
              </span>
              <span className="muted small rt-nums">
                {r.w}–{r.d}–{r.l} · <b className={r.score >= 55 ? 'good-h' : r.score <= 45 ? 'bad-h' : ''}>{r.score}%</b>
              </span>
            </div>
            <ResultBar r={r} />
          </>
        );
        return (
          <li key={r.key} className={few ? 'few' : undefined}>
            {onSelect ? (
              <button className="rt-row" onClick={() => onSelect(r)}>
                {body}
              </button>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ResultBar({ r }: { r: ResultRow }) {
  const pct = (x: number) => `${(x / Math.max(1, r.n)) * 100}%`;
  return (
    <div className="result-bar" role="img" aria-label={`${r.w} wins, ${r.d} draws, ${r.l} losses`}>
      <span className="w" style={{ width: pct(r.w) }} />
      <span className="d" style={{ width: pct(r.d) }} />
      <span className="l" style={{ width: pct(r.l) }} />
    </div>
  );
}

// ------------------------------------------------------------ openings

type DetailKey = { side: OpeningSide; color: Color; name: string; variation?: string };

function OpeningsCard({ games, prev, compare, initial }: { games: StoredGame[]; prev: StoredGame[]; compare: boolean; initial?: SheetTarget }) {
  const [side, setSide] = useState<OpeningSide>(initial?.o?.[0] ?? 'mine');
  const [open, setOpen] = useState<Set<Color>>(new Set());
  const [detail, setDetail] = useState<DetailKey | null>(initial?.o ? { side: initial.o[0], color: initial.o[1], name: initial.o[2], variation: initial.o[3] } : null);
  const groups = useMemo(() => openingGroups(games, side), [games, side]);
  return (
    <section className="card results-card">
      <div className="card-head">
        <h3>By opening</h3>
        <div className="segmented compact" role="group" aria-label="Whose opening">
          {(['mine', 'theirs'] as const).map((s) => (
            <button key={s} className={side === s ? 'on' : ''} aria-pressed={side === s} onClick={() => (setSide(s), setOpen(new Set()))}>
              {s === 'mine' ? 'Mine' : 'Theirs'}
            </button>
          ))}
        </div>
      </div>
      {groups.map((grp) => {
        const all = open.has(grp.color);
        const rows = all ? grp.rows : grp.rows.slice(0, 5);
        return (
          <div key={grp.color} className="opening-group">
            <h4>{grp.label}</h4>
            <ResultTable rows={rows} fadeSmall onSelect={(r) => setDetail({ side, color: grp.color, name: r.key })} />
            {grp.rows.length > 5 && (
              <button className="link small" onClick={() => setOpen((s) => (s.has(grp.color) ? new Set([...s].filter((c) => c !== grp.color)) : new Set([...s, grp.color])))}>
                {all ? 'Show fewer' : `Show all ${grp.rows.length}`}
              </button>
            )}
          </div>
        );
      })}
      <OpeningSheet games={games} prev={prev} compare={compare} detail={detail} onClose={() => setDetail(null)} initial={initial} />
    </section>
  );
}

const fmtEval = (cp: number) => `${cp > 0 ? '+' : cp < 0 ? '−' : ''}${(Math.abs(cp) / 100).toFixed(1)}`;

function OpeningSheet({ games, prev, compare, detail, onClose, initial }: { games: StoredGame[]; prev: StoredGame[]; compare: boolean; detail: DetailKey | null; onClose: () => void; initial?: SheetTarget }) {
  const [variation, setVariation] = useState<string | undefined>(detail?.variation);
  useEffect(() => setVariation(detail?.variation), [detail]);
  const d = useMemo(() => (detail ? openingDetail(games, detail.side, detail.color, detail.name, variation) : undefined), [games, detail, variation]);
  const prevHere = useMemo(
    () => (detail ? prev.filter((g) => g.userColor === detail.color && myOpenings(g)[detail.side] === detail.name && (variation === undefined || gameOpening(g).name === variation)) : []),
    [prev, detail, variation],
  );
  // The list to reopen applies only to the opening (and variation) it was opened from.
  const same = !!(detail && initial?.o && initial.o[0] === detail.side && initial.o[1] === detail.color && initial.o[2] === detail.name && initial.o[3] === variation);
  const back: SheetTarget = detail ? { o: variation ? [detail.side, detail.color, detail.name, variation] : [detail.side, detail.color, detail.name] } : {};
  const vKey = `${detail?.side}:${detail?.color}:${detail?.name}:${variation ?? ''}`;
  return (
    <BottomSheet open={!!detail} onClose={onClose} title={detail ? `${detail.name} · ${detail.color === 'w' ? 'you as White' : 'you as Black'}` : ''}>
      {d && detail && (
        <div className="opening-detail">
          {variation ? (
            <div className="variation-head">
              <p className="small">
                Only <b>{variationLabel(variation, detail.name)}</b> · {d.games.length} game{d.games.length === 1 ? '' : 's'}
              </p>
              <button className="link small" onClick={() => setVariation(undefined)}>
                ‹ All variations
              </button>
            </div>
          ) : (
            <>
              <h4>Variations</h4>
              <ResultTable rows={d.variations} fadeSmall onSelect={(r) => setVariation(r.key)} />
            </>
          )}
          <h4>After the opening</h4>
          {d.analysedForEval ? (
            <p>
              Avg after opening: <b className={d.avgAfterOpening! >= 30 ? 'good-h' : d.avgAfterOpening! <= -30 ? 'bad-h' : ''}>{fmtEval(d.avgAfterOpening!)}</b>{' '}
              <span className="muted small">
                · from {d.analysedForEval} analysed game{d.analysedForEval === 1 ? '' : 's'}
              </span>
            </p>
          ) : (
            <p className="muted small">None of these games is analysed yet.</p>
          )}
          <h4>Where these games were decided</h4>
          <PhaseRows stats={d.phases} />
          <LossBucketsSection key={`b:${vKey}`} games={d.games} back={back} initial={same ? initial?.b : undefined} />
          <RecurringSection key={`r:${vKey}`} games={d.games} prev={prevHere} compare={compare} back={back} initial={same ? initial?.r : undefined} />
          <button
            className="btn primary small"
            onClick={() => navigate(`/games?${detail.side}=${encodeURIComponent(detail.name)}&color=${detail.color}`)}
          >
            {variation ? `See all ${detail.name} games` : `See these games (${d.games.length})`}
          </button>
        </div>
      )}
    </BottomSheet>
  );
}

// ------------------------------------------------------------ game phases

const PHASE_LABEL: Record<Phase, string> = { opening: 'Opening', middlegame: 'Middlegame', endgame: 'Endgame' };

function PhaseRows({ stats }: { stats: PhaseStats }) {
  if (!stats.analysed) return <p className="muted small">Analyse these games to see where they were decided.</p>;
  const share = (n: number) => (stats.decidedGames ? Math.round((n / stats.decidedGames) * 100) : 0);
  return (
    <>
      <ul className="result-table phase-table">
        {stats.rows.map((r) => (
          <li key={r.phase}>
            <div className="rt-head">
              <span className="rt-label">{PHASE_LABEL[r.phase]}</span>
              <span className="muted small rt-nums">
                {r.avgLoss !== undefined ? `avg loss ${r.avgLoss.toFixed(1)}` : 'not reached'} · decided here <b>{share(r.decided)}%</b>
              </span>
            </div>
            <div className="result-bar meter-bar" role="img" aria-label={`${share(r.decided)}% of decided games`}>
              <span className="meter" style={{ width: `${share(r.decided)}%` }} />
            </div>
          </li>
        ))}
      </ul>
      {stats.decidedGames === 0 && <p className="muted small">No losses to look at here.</p>}
      {stats.clock > 0 && (
        <p className="muted small">
          {stats.clock} lost on time with no big mistake ({share(stats.clock)}%) — see Clock.
        </p>
      )}
    </>
  );
}

function PhaseCard({ games }: { games: StoredGame[] }) {
  const stats = useMemo(() => phaseStats(games), [games]);
  return (
    <section className="card results-card">
      <div className="card-head">
        <h3>By game phase</h3>
        <span className="muted small">
          {stats.analysed} analysed game{stats.analysed === 1 ? '' : 's'}
        </span>
      </div>
      {stats.analysed ? (
        <>
          <p className="muted small card-sub">avg loss: win% lost per move (lower is better) · decided here: where your losses were decided</p>
          <PhaseRows stats={stats} />
        </>
      ) : (
        <p className="muted small">This needs analysed games: analyse some on the Games tab and the split shows up here.</p>
      )}
    </section>
  );
}

// ------------------------------------------------------------ clock

function ClockCard({ games, prev, compare }: { games: StoredGame[]; prev: StoredGame[]; compare: boolean }) {
  const s = useMemo(() => clockStats(games), [games]);
  const before = useMemo(() => (compare ? clockStats(prev) : undefined), [prev, compare]);
  if (!s.withClock) return null;
  const delta = compare ? periodDelta(s.avgAtMove, before?.avgAtMove, before?.atMoveGames ?? 0) : undefined;
  const share = s.decidedLosses ? Math.round((s.underMinute / s.decidedLosses) * 100) : undefined;
  return (
    <section className="card results-card clock-card">
      <div className="card-head">
        <h3>Clock</h3>
        <span className="muted small">
          {s.withClock} game{s.withClock === 1 ? '' : 's'} with clock data
        </span>
      </div>
      <ul className="result-table">
        <li>
          <div className="rt-head">
            <span className="rt-label">Time left at move {CLOCK_MOVE}</span>
            <span className="small rt-nums">
              {s.avgAtMove !== undefined ? <b>{mmss(s.avgAtMove)}</b> : <span className="muted">no games that long</span>} <Delta value={delta} format={(v) => mmss(Math.abs(v))} />
            </span>
          </div>
          <p className="muted small card-sub">target: {mmss(CLOCK_TARGET_SECONDS)} · average over {s.atMoveGames} game{s.atMoveGames === 1 ? '' : 's'}</p>
        </li>
        <li>
          <div className="rt-head">
            <span className="rt-label">Under 1 min at the deciding move</span>
            <span className="small rt-nums">{share !== undefined ? <b className={share >= 25 ? 'bad-h' : ''}>{share}% of losses</b> : <span className="muted">no analysed losses</span>}</span>
          </div>
          {share !== undefined && (
            <p className="muted small card-sub">
              {s.underMinute} of {s.decidedLosses} analysed loss{s.decidedLosses === 1 ? '' : 'es'}
            </p>
          )}
        </li>
        <li>
          <div className="rt-head">
            <span className="rt-label">Lost on time</span>
            <span className="small rt-nums">
              <b>{s.timeLosses}</b>
            </span>
          </div>
        </li>
      </ul>
    </section>
  );
}

// ------------------------------------------------------------ accuracy

function AccuracyCard({ games }: { games: StoredGame[] }) {
  const analyzed = useMemo(() => games.filter((g) => g.status === 'analyzed' && isRealGame(g)), [games]);
  const accTrend = useMemo(
    () =>
      trend(
        analyzed.flatMap((g) => {
          const s = gameStats(g);
          return s ? [{ at: gamePlayedAt(g), s }] : [];
        }),
      ),
    [analyzed],
  );
  if (!analyzed.length) return null;
  return (
    <section className="card trend-card">
      <h3>Accuracy</h3>
      {accTrend ? (
        <p>
          <b>{accTrend.recent}</b> over your last {accTrend.n} games vs {accTrend.earlier} over the {accTrend.n} before
          {accTrend.recent - accTrend.earlier >= 3 ? ' — improving.' : accTrend.earlier - accTrend.recent >= 3 ? ' — a dip; check the recurring weaknesses below.' : ' — about the same.'}{' '}
          Blunders per game: <b>{accTrend.recentBlunders}</b> vs {accTrend.earlierBlunders}.
        </p>
      ) : (
        <p className="muted">Once you have 6 analyzed games, I'll compare your recent games with earlier ones ({analyzed.length}/6 so far).</p>
      )}
      <p className="muted small">Accuracy is a rough measure — short or one-sided games swing it a lot. It's not a rating estimate.</p>
    </section>
  );
}

// ------------------------------------------------------------ strengths and weaknesses

function ProfileCards({ games }: { games: StoredGame[] }) {
  const profile = useMemo(
    () =>
      aggregateProfile(
        games
          .filter((g) => g.status === 'analyzed' && isRealGame(g))
          .map((g) => ({ gameId: g.id, playedAt: gamePlayedAt(g), findings: g.findings, sanByPly: Object.fromEntries(g.plies.map((p) => [p.ply, p.san])) })),
      ),
    [games],
  );
  return (
    <div className="grid-2">
      <section className="card">
        <h3>Strengths</h3>
        {profile.strengths.length === 0 && profile.improving.length === 0 && <p className="muted">Nothing yet.</p>}
        <ul className="plain">
          {profile.strengths.slice(0, 4).map((s) => (
            <li key={s.id}>
              <span className="ok-dot" /> {s.label} <span className="muted small">· {s.recentGames} of last {s.recentWindow}</span>
            </li>
          ))}
          {profile.improving.slice(0, 2).map((c) => (
            <li key={c.category}>
              <span className="ok-dot" /> Fewer {c.label.toLowerCase()} <span className="muted small">· improving</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="card">
        <h3>Recurring weaknesses</h3>
        {profile.categories.length === 0 && <p className="muted">No weaknesses flagged yet.</p>}
        <ul className="plain weak-list">
          {profile.categories.slice(0, 6).map((c) => (
            <li key={c.category}>
              <div className="weak-row">
                <span>{c.label}</span>
                <span className="count">{c.occurrences}</span>
              </div>
              <div className="muted small">
                {describeFrequency(c)}
                {TREND[c.trend] ? ` · ${TREND[c.trend]}` : ''}
                {c.lastOccurrence?.san ? ` · last: ${c.lastOccurrence.san}` : ''}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// ------------------------------------------------------------ tactics (pattern tags)

function TacticsCard({ games }: { games: StoredGame[] }) {
  const against = useMemo(() => patternStats(games, 'refutation'), [games]);
  const missed = useMemo(() => patternStats(games, 'better'), [games]);
  const months = useMemo(() => lastMonths(4), []);
  if (!against.length && !missed.length) return null;
  return (
    <section className="card tactics-card">
      <h3>Tactics</h3>
      <p className="muted small">From the board in your analyzed mistakes. Bars: the last four months.</p>
      {against.length > 0 && (
        <>
          <h4>That cost you</h4>
          <TacticList stats={against} months={months} side="refutation" />
        </>
      )}
      {missed.length > 0 && (
        <>
          <h4>You missed</h4>
          <TacticList stats={missed} months={months} side="better" />
        </>
      )}
    </section>
  );
}

const TACTIC_TREND: Record<PatternStat['trend'], string> = { improving: '↘ less often', worsening: '↗ more often', stable: '→ steady', insufficient: '' };

function TacticList({ stats, months, side }: { stats: PatternStat[]; months: string[]; side: 'refutation' | 'better' }) {
  const max = Math.max(1, ...stats.flatMap((s) => months.map((m) => s.byMonth[m] ?? 0)));
  return (
    <ul className="tactic-list">
      {stats.slice(0, 6).map((s) => (
        <li key={s.tag}>
          <div className="tl-head">
            <span className="pattern-tag">{s.label}</span>
            <span className="muted small">
              {s.total}× in {s.games} game{s.games === 1 ? '' : 's'}
              {TACTIC_TREND[s.trend] ? ` · ${TACTIC_TREND[s.trend]}` : ''}
            </span>
          </div>
          <div className="tl-body">
            <div className="month-bars" aria-label={months.map((m) => `${monthLabel(m)}: ${s.byMonth[m] ?? 0}`).join(', ')}>
              {months.map((m) => (
                <span key={m} title={`${monthLabel(m)}: ${s.byMonth[m] ?? 0}`}>
                  <span className="mb-track">
                    <i style={{ height: `${((s.byMonth[m] ?? 0) / max) * 100}%` }} />
                  </span>
                  <em>{monthLabel(m)[0]}</em>
                </span>
              ))}
            </div>
            <div className="tl-text small">
              <p className="muted">{(side === 'better' && PATTERN_RULE_MISSED[s.tag]) || PATTERN_RULE[s.tag]}</p>
              {s.examples[0] && (
                <button className="link small" onClick={() => navigate(`/game/${s.examples[0].gameId}/review?ply=${s.examples[0].ply}`)}>
                  See an example
                </button>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function lastMonths(n: number, now = new Date()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return out;
}
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
