import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { PsychoacousticMetrics } from '../../api/types';
import { type CompareSeries, type CompareSeriesApi, SeriesPicker } from './compareSeries';

/** Psychoacoustic Annoyance only, mics top (+90°) to bottom (−90°) as rows, one column per
 *  series, computed on the band-limited audio (default 500 Hz – 24 kHz: the chamber's rated
 *  range up to Nyquist). Each cell is the mean PA over that series' repeats at that mic. */

const DEFAULT_BAND = { low_hz: 500, high_hz: 24000 };
// +72° and +90° scatter 1.5–4 dB between repeats in the whole-cage runs; the arc summary
// in compare_runs.py and the wc- reports uses −90…+54°.
const CORE_MAX_ELEV = 54;

interface Capture {
  keySlug: string;
  id: string;
  elevation: number;
}

type Result = { metrics: PsychoacousticMetrics } | { error: string };

function capturesOf(s: CompareSeries): Capture[] {
  const seen = new Set<string>();
  const out: Capture[] = [];
  const all = [...(s.underlying ?? []).flatMap((u) => u.acoustic), ...s.acoustic];
  for (const a of all) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    out.push({ keySlug: s.keySlug, id: a.id, elevation: a.elevation_deg });
  }
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NaN);

export function PaAcrossSeries({ compare }: { compare: CompareSeriesApi }) {
  const { series, keys, labelForKey, addSeries, removeSeries } = compare;
  const [band, setBand] = useState(DEFAULT_BAND);
  const [draft, setDraft] = useState({ low: String(DEFAULT_BAND.low_hz), high: String(DEFAULT_BAND.high_hz) });
  const [results, setResults] = useState<Record<string, Result>>({});

  const bandTag = `${band.low_hz}-${band.high_hz}`;
  const rk = (id: string) => `${id}|${bandTag}`;

  const capturesBySeries = useMemo(() => new Map(series.map((s) => [s.id, capturesOf(s)])), [series]);
  const allCaptures = useMemo(() => [...capturesBySeries.values()].flat(), [capturesBySeries]);
  const allKey = allCaptures.map((c) => c.id).join(',');

  useEffect(() => {
    let cancelled = false;
    // Fetch only what this band has not got yet; the server computes on a process pool and
    // caches per band, so a second visit is instant.
    for (const c of allCaptures) {
      const key = `${c.id}|${band.low_hz}-${band.high_hz}`;
      api.getPsychoacoustics(c.keySlug, c.id, band).then(
        (m) => !cancelled && setResults((prev) => (prev[key] ? prev : { ...prev, [key]: { metrics: m } })),
        (e: Error | ApiError) => !cancelled && setResults((prev) => ({ ...prev, [key]: { error: e.message } })),
      );
    }
    return () => { cancelled = true; };
    // allKey stands in for allCaptures (a new array every render of the parent).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allKey, band]);

  const elevations = useMemo(
    () => [...new Set(allCaptures.map((c) => c.elevation))].sort((a, b) => b - a),
    [allCaptures],
  );

  const cell = (s: CompareSeries, elev: number) => {
    const caps = (capturesBySeries.get(s.id) ?? []).filter((c) => c.elevation === elev);
    const done = caps.map((c) => results[rk(c.id)]).filter((r): r is { metrics: PsychoacousticMetrics } => !!r && 'metrics' in r);
    const errors = caps.map((c) => results[rk(c.id)]).filter((r) => r && 'error' in r).length;
    const pas = done.map((r) => r.metrics.annoyance);
    return {
      total: caps.length,
      done: done.length,
      errors,
      pa: mean(pas),
      spread: pas.length > 1 ? Math.max(...pas) - Math.min(...pas) : 0,
      relative: done.some((r) => !r.metrics.absolute),
    };
  };

  const table = elevations.map((e) => ({ elev: e, cells: series.map((s) => cell(s, e)) }));
  const totalCaps = allCaptures.length;
  const doneCaps = allCaptures.filter((c) => results[rk(c.id)]).length;
  const anyRelative = table.some((r) => r.cells.some((c) => c.relative));
  const anyError = table.some((r) => r.cells.some((c) => c.errors > 0));

  const seriesMean = (si: number, maxElev: number) =>
    mean(table.filter((r) => r.elev <= maxElev && r.cells[si].done > 0).map((r) => r.cells[si].pa));

  const apply = () => {
    const low = Number(draft.low);
    const high = Number(draft.high);
    if (Number.isFinite(low) && Number.isFinite(high) && low >= 0 && high > low) setBand({ low_hz: low, high_hz: high });
  };
  const draftValid = (() => {
    const low = Number(draft.low), high = Number(draft.high);
    return Number.isFinite(low) && Number.isFinite(high) && low >= 0 && high > low;
  })();

  return (
    <div className="space-y-4">
      <SeriesPicker
        keys={keys}
        series={series}
        baseId={series[0]?.id}
        labelForKey={labelForKey}
        onAdd={addSeries}
        onRemove={removeSeries}
      />

      <div className="flex items-center gap-3 flex-wrap text-xs text-gray-400">
        <span>Band</span>
        <input
          className="input w-24 font-mono"
          value={draft.low}
          onChange={(e) => setDraft((d) => ({ ...d, low: e.target.value }))}
          onKeyDown={(e) => e.key === 'Enter' && apply()}
          aria-label="low edge Hz"
        />
        <span>–</span>
        <input
          className="input w-24 font-mono"
          value={draft.high}
          onChange={(e) => setDraft((d) => ({ ...d, high: e.target.value }))}
          onKeyDown={(e) => e.key === 'Enter' && apply()}
          aria-label="high edge Hz"
        />
        <span>Hz</span>
        <button
          type="button"
          onClick={apply}
          disabled={!draftValid}
          className="px-3 py-1.5 rounded-md bg-gray-800 border border-gray-700 text-gray-200 hover:bg-gray-700 disabled:opacity-40"
        >
          Apply
        </button>
        <span className="text-gray-500">
          PA of the band-limited sound (8th-order zero-phase Butterworth before mosqito). Mean over repeats; small
          grey number = spread between repeats.
        </span>
        <span className="ml-auto font-mono">
          {doneCaps < totalCaps ? `computing ${doneCaps} / ${totalCaps} captures…` : `${totalCaps} captures`}
        </span>
      </div>

      <div className="bg-gray-800 border border-gray-700 rounded-md overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-900/40">
            <tr className="text-left text-gray-400 border-b border-gray-700">
              <th className="py-2 px-3 font-medium">Elev.</th>
              {series.map((s) => (
                <th key={s.id} className="py-2 px-3 font-medium text-right" style={{ color: s.color }}>
                  PA · {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.map((row) => {
              const vals = row.cells.filter((c) => c.done > 0).map((c) => c.pa);
              const lo = Math.min(...vals), hi = Math.max(...vals);
              return (
                <tr key={row.elev} className="border-b border-gray-700/50">
                  <td className="py-2 px-3 font-mono text-gray-200">
                    {row.elev > 0 ? '+' : ''}{row.elev}°
                  </td>
                  {row.cells.map((c, i) => (
                    <td key={series[i].id} className="py-2 px-3 font-mono text-right">
                      {c.total === 0 ? (
                        <span className="text-gray-600">–</span>
                      ) : c.done === 0 ? (
                        <span className="text-gray-500 italic text-xs">{c.errors ? 'error' : 'computing…'}</span>
                      ) : (
                        <>
                          <span
                            className={`font-semibold ${c.relative ? 'text-gray-500' : ''}`}
                            style={!c.relative && vals.length > 1 && hi > lo ? { color: rowColor(c.pa, lo, hi) } : undefined}
                          >
                            {c.pa.toFixed(2)}
                          </span>
                          {c.done > 1 && <span className="text-gray-500 text-xs ml-1.5">±{(c.spread / 2).toFixed(2)}</span>}
                          {c.done < c.total && <span className="text-gray-500 text-xs ml-1.5">{c.done}/{c.total}</span>}
                        </>
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
          <tfoot className="bg-gray-900/40 text-gray-300">
            <tr className="border-t border-gray-600">
              <td className="py-2 px-3 text-xs whitespace-nowrap">mean −90…+{CORE_MAX_ELEV}°</td>
              {series.map((s, i) => (
                <td key={s.id} className="py-2 px-3 font-mono text-right font-semibold">
                  {Number.isNaN(seriesMean(i, CORE_MAX_ELEV)) ? '–' : seriesMean(i, CORE_MAX_ELEV).toFixed(2)}
                </td>
              ))}
            </tr>
            <tr>
              <td className="py-2 px-3 text-xs whitespace-nowrap">mean, all mics</td>
              {series.map((s, i) => (
                <td key={s.id} className="py-2 px-3 font-mono text-right">
                  {Number.isNaN(seriesMean(i, 90)) ? '–' : seriesMean(i, 90).toFixed(2)}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>

      <p className="text-xs text-gray-500 max-w-4xl">
        Colour runs across each row: green = lowest PA of the series at that mic, red = highest. The −90…+{CORE_MAX_ELEV}°
        mean leaves out +72° and +90°, whose levels scatter 1.5–4 dB between repeats in the whole-cage runs. ±value = half the
        range between repeats. PA is level-dependent and nonlinear, so compare series at the same ESC signal.
      </p>
      {anyRelative && (
        <div className="p-3 rounded-md border border-amber-700/60 bg-amber-900/20 text-amber-300 text-xs">
          ⓘ Grey cells have no Sens Factor calibration: their PA is relative-only and not comparable with calibrated cells.
        </div>
      )}
      {anyError && <div className="text-xs text-red-400">Some captures failed to compute; their cells average the rest.</div>}
    </div>
  );
}

function rowColor(value: number, lo: number, hi: number): string {
  const t = (value - lo) / (hi - lo);
  return `hsl(${(140 * (1 - t)).toFixed(0)}, 75%, 62%)`;
}
