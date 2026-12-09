"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ApiStatus } from "@/components/api-status";
import { CircuitPositionComparison, CircuitPositionPoint, Comparison, DriverComparison, DriverOption, EstimatedDistanceComparison, EstimatedDistancePoint, LapOptionsResponse, MeetingOption, SessionsResponse, TelemetryPoint, formatLapTime } from "@/lib/comparison";

type ApiFailure = { detail?: { code?: string; message?: string } };
type SpeedTelemetryPoint = TelemetryPoint & { speed_kph: number };

function maxElapsedTime(comparison: Comparison): number {
  const all = [comparison.driver_a, comparison.driver_b].flatMap((driver) => driver.telemetry);
  return Math.max(1, ...all.map((point) => point.elapsed_seconds));
}

function driverLabel(driver: DriverOption): string {
  const identity = [driver.acronym, driver.full_name].filter(Boolean).join(" · ") || `Driver ${driver.driver_number ?? driver.identifier}`;
  return driver.team_name ? `${identity} — ${driver.team_name}` : identity;
}

function hasSpeed(point: TelemetryPoint): point is SpeedTelemetryPoint {
  return point.speed_kph !== null;
}

function explainLapTimeDifference(comparison: Comparison): { finding: string; evidence: string } {
  const { driver_a: a, driver_b: b, lap_time_comparison: timing } = comparison;
  const aTime = a.lap.lap_time_seconds;
  const bTime = b.lap.lap_time_seconds;
  const delta = timing.delta_seconds;
  const unavailable = { finding: "The lap-time comparison is unavailable.", evidence: "A reliable difference could not be confirmed from the returned timing fields." };
  if (![aTime, bTime, delta].every(Number.isFinite)) return unavailable;

  const calculated = bTime - aTime;
  if (Math.abs(calculated - delta) > 0.000001) return unavailable;
  const signed = `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${Math.abs(delta).toFixed(3)} s`;
  const selection = (mode: "automatic" | "manual") => mode === "manual" ? "manually selected" : "automatically selected";
  const evidence = `${a.acronym} lap ${a.lap.lap_number} (${formatLapTime(aTime)}, ${selection(a.lap.selection_mode)}); ${b.acronym} lap ${b.lap.lap_number} (${formatLapTime(bTime)}, ${selection(b.lap.selection_mode)}). Signed difference (${b.acronym} − ${a.acronym}): ${signed}.`;

  if (delta === 0) {
    return timing.faster_driver === "equal"
      ? { finding: "The two recorded candidate laps have the same time.", evidence }
      : unavailable;
  }
  const faster = delta > 0 ? a : b;
  const other = delta > 0 ? b : a;
  if (timing.faster_driver !== faster.acronym) return unavailable;
  return {
    finding: `${faster.acronym}'s recorded candidate lap is ${Math.abs(delta).toFixed(3)} seconds shorter than ${other.acronym}'s.`,
    evidence,
  };
}

function explainSample(point: TelemetryPoint): string {
  const speed = point.speed_kph === null ? "speed unavailable" : `speed ${point.speed_kph.toFixed(0)} km/h`;
  const throttle = point.throttle_percent === null ? "throttle unavailable" : `throttle reading ${point.throttle_percent}%`;
  const brake = point.brake_percent === null
    ? "brake reading unavailable"
    : point.brake_percent === 0
      ? "brake reading 0% (not pressed)"
      : point.brake_percent === 100
        ? "brake reading 100% (pressed)"
        : `brake reading ${point.brake_percent}%`;
  const gear = point.gear === null ? "gear unavailable" : `gear ${point.gear}`;
  const rpm = point.rpm === null ? "engine speed unavailable" : `engine speed ${point.rpm.toLocaleString()} RPM`;
  return `At ${point.elapsed_seconds.toFixed(2)} seconds in this trace: ${speed}; ${throttle}; ${brake}; ${gear}; ${rpm}.`;
}

function explainUnavailableSpeedGap(reason: string | null): string {
  const normalized = reason?.toLowerCase() ?? "";
  if (normalized.includes("no shared elapsed-time range")) return "The traces do not overlap in elapsed time, so there is no speed comparison to show.";
  if (normalized.includes("no timestamped samples")) return "One or both traces have no usable timestamped samples.";
  if (normalized.includes("no speed-valid samples")) return "The overlapping part of the traces does not contain usable speed readings for both drivers.";
  if (normalized.includes("no speed-valid sample pairs")) return "No speed readings were close enough in elapsed time to compare.";
  return "A speed comparison could not be made from the available samples.";
}

function explainSpeedGap(comparison: Comparison): string | null {
  const insight = comparison.speed_difference_insight;
  const values = [insight.driver_a_speed_kph, insight.driver_b_speed_kph, insight.driver_a_elapsed_seconds,
    insight.driver_b_elapsed_seconds, insight.time_separation_seconds, insight.absolute_difference_kph];
  if (!insight.available || !values.every((value) => value !== null && Number.isFinite(value))) return null;
  const aSpeed = insight.driver_a_speed_kph!;
  const bSpeed = insight.driver_b_speed_kph!;
  const gap = insight.absolute_difference_kph!;
  const result = gap === 0
    ? "The closest compared samples recorded the same speed; no speed gap was observed."
    : bSpeed > aSpeed
      ? `The largest observed gap was ${gap.toFixed(0)} km/h: ${comparison.driver_b.acronym} recorded more than ${comparison.driver_a.acronym} at these samples.`
      : `The largest observed gap was ${gap.toFixed(0)} km/h: ${comparison.driver_a.acronym} recorded more than ${comparison.driver_b.acronym} at these samples.`;
  const separation = insight.time_separation_seconds! < 0.0005
    ? "Their elapsed-time offsets matched."
    : `Their elapsed-time offsets were ${insight.time_separation_seconds!.toFixed(3)} seconds apart.`;
  return `${result} ${comparison.driver_a.acronym}: ${aSpeed.toFixed(0)} km/h at ${insight.driver_a_elapsed_seconds!.toFixed(2)} s; ${comparison.driver_b.acronym}: ${bSpeed.toFixed(0)} km/h at ${insight.driver_b_elapsed_seconds!.toFixed(2)} s. ${separation}`;
}

function SpeedChart({ comparison, targetElapsed, onTargetElapsedChange }: {
  comparison: Comparison;
  targetElapsed: number | null;
  onTargetElapsedChange: (elapsed: number) => void;
}) {
  const width = 1000;
  const height = 360;
  const margins = { top: 20, right: 28, bottom: 48, left: 58 };
  const chartWidth = width - margins.left - margins.right;
  const chartHeight = height - margins.top - margins.bottom;
  const driversToPlot = [comparison.driver_a, comparison.driver_b];
  const all = driversToPlot.flatMap((driver) => driver.telemetry);
  const speedPoints = all.filter(hasSpeed);
  const maxX = maxElapsedTime(comparison);
  const maxSpeed = Math.max(100, ...speedPoints.map((point) => point.speed_kph));
  const yMax = Math.ceil(maxSpeed / 50) * 50;
  const x = (value: number) => margins.left + (value / maxX) * chartWidth;
  const y = (value: number) => margins.top + chartHeight - (value / yMax) * chartHeight;
  const ticks = Array.from({ length: 5 }, (_, index) => (yMax * index) / 4);
  const pointAt = (driver: DriverComparison, elapsed: number) => driver.telemetry.reduce<TelemetryPoint | null>(
    (nearest, point) => !nearest || Math.abs(point.elapsed_seconds - elapsed) < Math.abs(nearest.elapsed_seconds - elapsed) ? point : nearest,
    null,
  );
  const samples = targetElapsed === null ? null : driversToPlot.map((driver) => pointAt(driver, targetElapsed));
  const selectedX = targetElapsed === null ? null : x(targetElapsed);
  const setTargetFromPointer = (event: React.PointerEvent<SVGRectElement>) => {
    const bounds = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!bounds) return;
    const chartX = ((event.clientX - bounds.left) / bounds.width) * width;
    onTargetElapsedChange(Math.max(0, Math.min(maxX, ((chartX - margins.left) / chartWidth) * maxX)));
  };
  const sampledOffset = samples?.[0] && samples[1]
    ? Math.abs(samples[0].elapsed_seconds - samples[1].elapsed_seconds)
    : null;

  return (
    <div className="chart-wrap">
      <svg className="speed-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Speed in kilometres per hour over elapsed time from the first returned telemetry sample">
        {ticks.map((tick) => <g key={tick}>
          <line x1={margins.left} x2={width - margins.right} y1={y(tick)} y2={y(tick)} className="chart-grid" />
          <text x={margins.left - 12} y={y(tick) + 4} className="chart-tick" textAnchor="end">{Math.round(tick)}</text>
        </g>)}
        {[0, maxX / 4, maxX / 2, (maxX * 3) / 4, maxX].map((tick) => <g key={tick}>
          <line x1={x(tick)} x2={x(tick)} y1={margins.top} y2={height - margins.bottom} className="chart-grid vertical" />
          <text x={x(tick)} y={height - margins.bottom + 22} className="chart-tick" textAnchor="middle">{tick.toFixed(1)}s</text>
        </g>)}
        {driversToPlot.map((driver, driverIndex) => {
          const color = driverIndex === 0 ? "#c6f36a" : "#8eb9ff";
          const segments: SpeedTelemetryPoint[][] = [];
          let activeSegment: SpeedTelemetryPoint[] = [];
          driver.telemetry.forEach((point) => {
            if (!hasSpeed(point)) {
              if (activeSegment.length) segments.push(activeSegment);
              activeSegment = [];
              return;
            }
            activeSegment.push(point);
          });
          if (activeSegment.length) segments.push(activeSegment);
          const selected = samples?.[driverIndex];
          return <g key={driver.acronym}>
            {segments.filter((segment) => segment.length > 1).map((segment, index) => <polyline
              key={`${driver.acronym}-segment-${index}`}
              points={segment.map((point) => `${x(point.elapsed_seconds)},${y(point.speed_kph)}`).join(" ")}
              fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round"
            />)}
            {driver.telemetry.filter(hasSpeed).map((point, pointIndex) => <circle key={`${driver.acronym}-${pointIndex}`} cx={x(point.elapsed_seconds)} cy={y(point.speed_kph)} r="2.2" fill={color} opacity=".72" />)}
            {selected?.speed_kph !== null && selected && <circle cx={x(selected.elapsed_seconds)} cy={y(selected.speed_kph)} r="5" fill={color} stroke="#101211" strokeWidth="2" />}
          </g>;
        })}
        <text transform={`translate(17 ${margins.top + chartHeight / 2}) rotate(-90)`} className="chart-axis" textAnchor="middle">Speed (km/h)</text>
        <text x={margins.left + chartWidth / 2} y={height - 8} className="chart-axis" textAnchor="middle">Elapsed time from first returned sample</text>
        <rect x={margins.left} y={margins.top} width={chartWidth} height={chartHeight} fill="transparent" onPointerMove={setTargetFromPointer} onClick={setTargetFromPointer} />
        {selectedX !== null && <line x1={selectedX} x2={selectedX} y1={margins.top} y2={height - margins.bottom} className="hover-line" pointerEvents="none" />}
      </svg>
      <label className="scrubber-label" htmlFor="telemetry-scrubber">Inspect velocity-time graph <span>{targetElapsed === null ? "Move over chart or use slider" : `${targetElapsed.toFixed(2)} s`}</span></label>
      <input id="telemetry-scrubber" className="chart-scrubber" type="range" min="0" max={maxX} step="0.01" value={targetElapsed ?? 0} aria-label="Inspect nearest velocity telemetry samples at elapsed time" onChange={(event) => onTargetElapsedChange(Number(event.target.value))} />
      {samples && <div className="sample-inspection" aria-live="polite">
        <div className="inspection-heading"><span className="field-label">NEAREST RETURNED SAMPLES</span>
          {sampledOffset !== null && <span>{sampledOffset < 0.0005 ? "Same elapsed time" : `${sampledOffset.toFixed(3)} s apart in elapsed time`}</span>}
        </div>
        <div className="sample-grid">{driversToPlot.map((driver, index) => {
          const point = samples[index];
          return <div className={`sample-card ${index === 0 ? "sample-lime" : "sample-blue"}`} key={driver.acronym}>
            <div className="sample-card-head"><strong>{driver.acronym}</strong><span>{point ? `${point.elapsed_seconds.toFixed(3)} s offset` : "No sample"}</span></div>
            {point ? <>
              <div className="sample-speed">{point.speed_kph === null ? "—" : `${point.speed_kph.toFixed(0)} km/h`}</div>
              <p className="sample-explanation">{explainSample(point)}</p>
              <time dateTime={point.timestamp}>{new Date(point.timestamp).toISOString().replace("T", " ").replace("Z", " UTC")}</time>
            </> : <p>No returned sample is available for this driver.</p>}
          </div>;
        })}</div>
        {sampledOffset !== null && <p className="sample-caveat">{sampledOffset < 0.0005 ? "The elapsed offsets match; that does not establish matching wall-clock timestamps or circuit position." : "These nearest samples are not at exactly the same elapsed time or circuit position."} Throttle readings alone do not show whether the car was accelerating.</p>}
      </div>}
    </div>
  );
}

type PositionLayout = {
  point: (sample: CircuitPositionPoint) => [number, number];
  paths: [string[], string[]];
  isolated: [[number, number][], [number, number][]];
};

function makePositionLayout(position: CircuitPositionComparison): PositionLayout | null {
  const traces = [position.driver_a, position.driver_b];
  const points = traces.flatMap((trace) => trace.samples);
  if (!points.length) return null;
  const width = 1000;
  const height = 500;
  const padding = 36;
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  const rangeX = Math.max(maxX - minX, 1);
  const rangeY = Math.max(maxY - minY, 1);
  const scale = Math.min((width - padding * 2) / rangeX, (height - padding * 2) / rangeY);
  const offsetX = (width - rangeX * scale) / 2;
  const offsetY = (height - rangeY * scale) / 2;
  const point = (sample: CircuitPositionPoint): [number, number] => [
    offsetX + (sample.x - minX) * scale,
    height - offsetY - (sample.y - minY) * scale,
  ];
  const isolated: [[number, number][], [number, number][]] = [[], []];
  const paths = traces.map((trace, traceIndex) => {
    const segments: CircuitPositionPoint[][] = [];
    let active: CircuitPositionPoint[] = [];
    for (const sample of trace.samples) {
      if (active.length && sample.elapsed_seconds - active[active.length - 1].elapsed_seconds > position.path_gap_threshold_seconds) {
        segments.push(active);
        active = [];
      }
      active.push(sample);
    }
    if (active.length) segments.push(active);
    return segments.flatMap((segment) => {
      if (segment.length === 1) {
        isolated[traceIndex as 0 | 1].push(point(segment[0]));
        return [];
      }
      return [segment.map((sample, index) => {
      const [x, y] = point(sample);
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
      }).join(" ")];
    });
  }) as [string[], string[]];
  return { point, paths, isolated };
}

function nearestPosition(trace: CircuitPositionComparison["driver_a"], elapsed: number, tolerance: number): CircuitPositionPoint | null {
  let nearest: CircuitPositionPoint | null = null;
  for (const sample of trace.samples) {
    if (!nearest || Math.abs(sample.elapsed_seconds - elapsed) < Math.abs(nearest.elapsed_seconds - elapsed)) nearest = sample;
  }
  return nearest && Math.abs(nearest.elapsed_seconds - elapsed) <= tolerance ? nearest : null;
}

function CircuitPositionGraph({ comparison, targetElapsed, onTargetElapsedChange }: {
  comparison: Comparison;
  targetElapsed: number | null;
  onTargetElapsedChange: (elapsed: number) => void;
}) {
  const position = comparison.circuit_position;
  const layout = useMemo(() => position ? makePositionLayout(position) : null, [position]);
  const maxX = maxElapsedTime(comparison);
  const scrubber = (disabled: boolean) => <>
    <label className="scrubber-label" htmlFor="circuit-position-scrubber">Inspect circuit position time <span>{targetElapsed === null ? "0.00 s" : `${targetElapsed.toFixed(2)} s`}</span></label>
    <input
      id="circuit-position-scrubber"
      className="chart-scrubber"
      type="range"
      min="0"
      max={maxX}
      step="0.01"
      value={targetElapsed ?? 0}
      aria-label="Inspect both drivers' circuit position at elapsed time"
      disabled={disabled}
      onChange={(event) => onTargetElapsedChange(Number(event.target.value))}
    />
  </>;
  if (!position || position.status === "unavailable" || !layout) {
    const unavailableMessages = position
      ? [position.driver_a.unavailable_reason, position.driver_b.unavailable_reason].filter(Boolean).join(" ")
      : "";
    return <section className="circuit-panel" aria-labelledby="circuit-position-title">
      <div className="panel-heading"><div><span className="field-label">RECORDED LOCATION DATA</span><h2 id="circuit-position-title">Circuit position</h2></div><span className="unit-label">X / Y · UNIT UNKNOWN</span></div>
      <div className="circuit-unavailable" role="status">{unavailableMessages || "OpenF1 returned no usable location samples for these candidate laps."}</div>
      {scrubber(true)}
      <p className="chart-note">The velocity-time graph and sample inspector remain available. No circuit layout is substituted.</p>
    </section>;
  }

  const elapsed = targetElapsed ?? 0;
  const drivers = [position.driver_a, position.driver_b];
  const colors = ["#c6f36a", "#8eb9ff"];
  const selected = drivers.map((trace) => nearestPosition(trace, elapsed, position.sample_age_tolerance_seconds));
  return <section className="circuit-panel" aria-labelledby="circuit-position-title">
    <div className="panel-heading"><div><span className="field-label">RECORDED LOCATION DATA</span><h2 id="circuit-position-title">Circuit position</h2></div><span className="unit-label">X / Y · UNIT UNKNOWN</span></div>
    <div className="circuit-heading-meta"><span>{position.status === "partial" ? "One recorded path available" : "Reconstructed recorded paths"}</span><strong>{targetElapsed === null ? "Start · 0.00 s" : `${elapsed.toFixed(2)} s elapsed`}</strong></div>
    {layout && <svg className="circuit-svg" viewBox="0 0 1000 500" preserveAspectRatio="xMidYMid meet" role="img" aria-label={`Reconstructed recorded position paths for ${comparison.driver_a.acronym} and ${comparison.driver_b.acronym}. Position markers correspond to elapsed time ${elapsed.toFixed(2)} seconds.`}>
      {layout.paths.map((paths, driverIndex) => <g key={drivers[driverIndex].driver_acronym}>
        {paths.map((path, index) => path.includes(" L") ? <path key={index} d={path} className="circuit-path" stroke={colors[driverIndex]} /> : null)}
        {layout.isolated[driverIndex].map(([x, y], index) => <circle key={`isolated-${index}`} cx={x} cy={y} r="2" fill={colors[driverIndex]} opacity=".55" />)}
        {selected[driverIndex] && <g transform={`translate(${layout.point(selected[driverIndex]!)[0]} ${layout.point(selected[driverIndex]!)[1]})`}>
          <circle r="12" fill="#101311" stroke={colors[driverIndex]} strokeWidth="2.5" />
          <circle r="4.5" fill={colors[driverIndex]} />
        </g>}
      </g>)}
    </svg>}
    {scrubber(false)}
    <div className="circuit-legend">{drivers.map((trace, index) => <span key={trace.driver_acronym}><i style={{ backgroundColor: colors[index] }} />{trace.driver_acronym}<small>{trace.samples.length} positions</small></span>)}</div>
    <div className="circuit-readouts" aria-live="polite">{drivers.map((trace, index) => {
      const sample = selected[index];
      return <div className={`circuit-readout ${index === 0 ? "circuit-lime" : "circuit-blue"}`} key={trace.driver_acronym}>
        <strong>{trace.driver_acronym}</strong>
        {sample ? <span>{sample.elapsed_seconds.toFixed(2)} s trace offset · {Math.abs(sample.elapsed_seconds - elapsed).toFixed(3)} s from selection · {new Date(sample.timestamp).toISOString().replace("T", " ").replace("Z", " UTC")}</span> : <span>{trace.unavailable_reason || `No recorded position within ${position.sample_age_tolerance_seconds.toFixed(2)} s of the selected time.`}</span>}
      </div>;
    })}</div>
    <p className="chart-note">Markers use the nearest recorded position within {position.sample_age_tolerance_seconds.toFixed(2)} s. The same slider offset is measured from each driver&apos;s own trace origin, not synchronized wall-clock time. Path gaps over {position.path_gap_threshold_seconds.toFixed(2)} s are left disconnected. This reconstructed path is approximate, has no verified physical units, and is not an official circuit boundary or exact tyre position.</p>
    {position.status === "partial" && <p className="circuit-warning" role="status">{position.driver_a.unavailable_reason || position.driver_b.unavailable_reason || "Position data is available for only one driver."}</p>}
  </section>;
}

type DistancePlotLayout = {
  x: (value: number) => number;
  y: (value: number) => number;
  width: number;
  height: number;
  margins: { top: number; right: number; bottom: number; left: number };
  yMax: number;
  paths: [string[], string[]];
};

function makeDistancePlotLayout(data: EstimatedDistanceComparison): DistancePlotLayout | null {
  if (!data.shared_range_m) return null;
  const points = data.segments.flatMap((segment) => segment.points);
  if (!points.length) return null;
  const width = 1000;
  const height = 360;
  const margins = { top: 20, right: 28, bottom: 48, left: 58 };
  const chartWidth = width - margins.left - margins.right;
  const chartHeight = height - margins.top - margins.bottom;
  const [minDistance, maxDistance] = data.shared_range_m;
  if (!Number.isFinite(minDistance) || !Number.isFinite(maxDistance) || maxDistance <= minDistance) return null;
  const maxSpeed = Math.max(100, ...points.flatMap((point) => [point.driver_a_speed_kph, point.driver_b_speed_kph]));
  const yMax = Math.ceil(maxSpeed / 50) * 50;
  const x = (value: number) => margins.left + ((value - minDistance) / (maxDistance - minDistance)) * chartWidth;
  const y = (value: number) => margins.top + chartHeight - (value / yMax) * chartHeight;
  const paths = [0, 1].map((driverIndex) => data.segments.map((segment) => segment.points.map((point, index) => {
    const speed = driverIndex === 0 ? point.driver_a_speed_kph : point.driver_b_speed_kph;
    return `${index === 0 ? "M" : "L"}${x(point.distance_m).toFixed(2)},${y(speed).toFixed(2)}`;
  }).join(" "))) as [string[], string[]];
  return { x, y, width, height, margins, yMax, paths };
}

function EstimatedDistanceGraph({ comparison, targetDistanceM, onTargetDistanceChange }: {
  comparison: Comparison;
  targetDistanceM: number | null;
  onTargetDistanceChange: (distance: number) => void;
}) {
  const data = comparison.estimated_distance_comparison;
  const layout = useMemo(() => data ? makeDistancePlotLayout(data) : null, [data]);
  const range = data?.shared_range_m ?? null;
  const sliderDisabled = !data || data.status === "unavailable" || !layout || !range;
  const selectedDistance = range ? Math.max(range[0], Math.min(range[1], targetDistanceM ?? range[0])) : null;
  const allPoints = data?.segments.flatMap((segment) => segment.points) ?? [];
  const selected: EstimatedDistancePoint | null = selectedDistance === null ? null : allPoints.reduce<EstimatedDistancePoint | null>(
    (nearest, point) => !nearest || Math.abs(point.distance_m - selectedDistance) < Math.abs(nearest.distance_m - selectedDistance) ? point : nearest,
    null,
  );
  // The slider uses the returned grid spacing; only show a readout for a real
  // returned grid point. Do not snap an unsupported gap to a nearby sample.
  const exactSelection = selected && selectedDistance !== null && Math.abs(selected.distance_m - selectedDistance) <= 1e-7 ? selected : null;
  const colors = ["#c6f36a", "#8eb9ff"];
  const speedForDriver = (driverIndex: number) => exactSelection
    ? driverIndex === 0 ? exactSelection.driver_a_speed_kph : exactSelection.driver_b_speed_kph
    : null;
  const shownDistance = exactSelection?.distance_m ?? selectedDistance;
  const fmtSpeed = (speed: number | null) => speed === null ? "—" : `${speed.toFixed(1)} km/h`;
  const statusText = data?.status === "available" ? "CONTINUOUS SHARED COVERAGE" : data?.status === "partial" ? "PARTIAL SHARED COVERAGE" : "DISTANCE COMPARISON UNAVAILABLE";
  const unsupportedReason = data?.unavailable_reason ?? "The selected laps do not have a shared, continuously supported estimated-distance range.";

  return <section className="distance-panel" aria-labelledby="estimated-distance-title">
    <div className="panel-heading">
      <div><span className="field-label">DERIVED TELEMETRY</span><h2 id="estimated-distance-title">Speed vs Estimated Distance</h2></div>
      <span className="unit-label">METRES · KM/H</span>
    </div>
    {sliderDisabled ? <div className="distance-unavailable" role="status">
      <strong>{statusText}</strong>
      <span>{unsupportedReason}</span>
    </div> : <>
      <div className="distance-heading-meta">
        <span>{statusText}</span>
        <strong>{(range![0] / 1000).toFixed(2)}–{(range![1] / 1000).toFixed(2)} km shared support</strong>
      </div>
      <div className="distance-legend"><span><i className="legend-lime" />{comparison.driver_a.acronym}</span><span><i className="legend-blue" />{comparison.driver_b.acronym}</span></div>
      <div className="distance-chart-wrap">
        <svg className="distance-svg" viewBox={`0 0 ${layout!.width} ${layout!.height}`} role="img" aria-label={`Speed against estimated distance from lap start for ${comparison.driver_a.acronym} and ${comparison.driver_b.acronym}. Physical circuit distance is unverified.`}>
          {Array.from({ length: 5 }, (_, index) => (layout!.yMax * index) / 4).map((tick, index) => {
            const chartWidth = layout!.width - layout!.margins.left - layout!.margins.right;
            return <g key={`speed-${tick}`}>
              <line x1={layout!.margins.left} x2={layout!.width - layout!.margins.right} y1={layout!.y(tick)} y2={layout!.y(tick)} className="chart-grid" />
              <text x={layout!.margins.left - 12} y={layout!.y(tick) + 4} className="chart-tick distance-y-tick" textAnchor="end">{Math.round(tick)}</text>
              {index === 4 && <text x={layout!.margins.left + chartWidth / 2} y={layout!.height - 8} className="chart-axis" textAnchor="middle">Estimated distance from reported lap start (m)</text>}
            </g>;
          })}
          {[0, 1, 2, 3, 4].map((index) => {
            const distance = range![0] + ((range![1] - range![0]) * index) / 4;
            return <g key={`distance-${index}`}>
              <line x1={layout!.x(distance)} x2={layout!.x(distance)} y1={layout!.margins.top} y2={layout!.height - layout!.margins.bottom} className="chart-grid vertical" />
              <text x={layout!.x(distance)} y={layout!.height - layout!.margins.bottom + 22} className="chart-tick" textAnchor="middle">{Math.round(distance)}</text>
            </g>;
          })}
          {layout!.paths.map((driverPaths, driverIndex) => <g key={driverIndex}>
            {driverPaths.map((path, index) => <path key={`path-${index}`} d={path} className="distance-path" stroke={colors[driverIndex]} />)}
          </g>)}
          {exactSelection && <g aria-hidden="true">
            <line x1={layout!.x(exactSelection.distance_m)} x2={layout!.x(exactSelection.distance_m)} y1={layout!.margins.top} y2={layout!.height - layout!.margins.bottom} className="hover-line" />
            <circle cx={layout!.x(exactSelection.distance_m)} cy={layout!.y(exactSelection.driver_a_speed_kph)} r="5" fill={colors[0]} stroke="#101211" strokeWidth="2" />
            <circle cx={layout!.x(exactSelection.distance_m)} cy={layout!.y(exactSelection.driver_b_speed_kph)} r="5" fill={colors[1]} stroke="#101211" strokeWidth="2" />
          </g>}
          <text transform={`translate(17 ${layout!.margins.top + (layout!.height - layout!.margins.top - layout!.margins.bottom) / 2}) rotate(-90)`} className="chart-axis" textAnchor="middle">Speed (km/h)</text>
        </svg>
      </div>
      <label className="scrubber-label" htmlFor="estimated-distance-scrubber">Inspect estimated distance <span>{shownDistance === null ? "—" : `${shownDistance.toFixed(0)} m`}</span></label>
      <input id="estimated-distance-scrubber" className="chart-scrubber" type="range" min={range![0]} max={range![1]} step={data!.grid_spacing_m} value={selectedDistance ?? range![0]} aria-label="Inspect both drivers' speeds at estimated distance from lap start" onChange={(event) => onTargetDistanceChange(Number(event.target.value))} />
      <div className="distance-readouts" aria-live="polite">
        {[comparison.driver_a.acronym, comparison.driver_b.acronym].map((acronym, index) => <div className={`distance-readout ${index === 0 ? "distance-lime" : "distance-blue"}`} key={acronym}>
          <strong>{acronym}</strong><span>{fmtSpeed(speedForDriver(index))}</span>
        </div>)}
        <div className="distance-delta-readout"><span className="field-label">{comparison.driver_b.acronym} − {comparison.driver_a.acronym}</span><strong>{exactSelection ? `${exactSelection.driver_b_minus_driver_a_kph > 0 ? "+" : ""}${exactSelection.driver_b_minus_driver_a_kph.toFixed(1)} km/h` : "—"}</strong></div>
      </div>
      <p className="distance-coverage-note">Shared supported range: {range![0].toFixed(0)}–{range![1].toFixed(0)} m at {data!.grid_spacing_m.toFixed(0)} m reporting intervals. {data!.status === "partial" ? "Later samples after a gap are not plotted because their cumulative lap-start offset is unknown." : "Both traces are continuous over the returned shared range."}</p>
    </>}
    <p className="distance-disclaimer">Estimated distance is trapezoidal integration of recorded speed from each provider-reported lap start. Boundary extensions are modeled separately; no synthetic speed samples are plotted. Physical distance and exact same-position alignment are unverified.</p>
    {data?.warnings.map((warning, index) => <p className="distance-warning" role="status" key={index}>{warning}</p>)}
  </section>;
}

function Metric({ driver, tone }: { driver: DriverComparison; tone: "lime" | "blue" }) {
  const summary = driver.speed_summary;
  const kph = (value: number | null) => value === null ? "—" : `${value.toFixed(0)} km/h`;
  return <article className={`driver-card ${tone}`}>
    <div className="driver-head"><span className="driver-code">{driver.acronym}</span><span className="driver-number">#{driver.driver_number}</span></div>
    <p className="driver-name">{driver.full_name ?? driver.acronym}</p>
    <p className="team-name">{driver.team_name ?? "Team unavailable"}</p>
    <div className="lap-metric"><span>{driver.lap.selection_mode === "manual" ? "Manual candidate" : "Automatic candidate"} · Lap {driver.lap.lap_number}</span><strong>{formatLapTime(driver.lap.lap_time_seconds)}</strong></div>
    <div className="sector-grid">
      {[driver.lap.sector_1_seconds, driver.lap.sector_2_seconds, driver.lap.sector_3_seconds].map((sector, index) => <div key={index}><span>S{index + 1}</span><b>{sector.toFixed(3)}<small>s</small></b></div>)}
    </div>
    <div className="speed-summary"><div className="summary-title"><span>TELEMETRY SPEED SUMMARY</span><small>{summary.valid_sample_count} valid samples</small></div><div className="summary-values"><div><span>Min sample</span><b>{kph(summary.minimum_kph)}</b></div><div><span>Mean sample</span><b>{summary.mean_kph === null ? "—" : `${summary.mean_kph.toFixed(1)} km/h`}</b></div><div><span>Max sample</span><b>{kph(summary.maximum_kph)}</b></div></div><small className="summary-note">Observed telemetry samples; not official lap extrema.</small></div>
    <span className="validity-badge">VALIDITY UNVERIFIED</span>
  </article>;
}

export function ComparisonWorkspace() {
  const [year, setYear] = useState("");
  const [meetings, setMeetings] = useState<MeetingOption[]>([]);
  const [meetingKey, setMeetingKey] = useState("");
  const [sessionKey, setSessionKey] = useState("");
  const [drivers, setDrivers] = useState<DriverOption[]>([]);
  const [driverA, setDriverA] = useState("");
  const [driverB, setDriverB] = useState("");
  const [lapA, setLapA] = useState("auto");
  const [lapB, setLapB] = useState("auto");
  const [metadataState, setMetadataState] = useState<"idle" | "loading" | "ready" | "empty" | "error">("idle");
  const [metadataError, setMetadataError] = useState("");
  const [driversState, setDriversState] = useState<"idle" | "loading" | "ready" | "empty" | "error">("idle");
  const [lapOptions, setLapOptions] = useState<LapOptionsResponse | null>(null);
  const [lapOptionsState, setLapOptionsState] = useState<"idle" | "loading" | "ready" | "empty" | "error">("idle");
  const [lapOptionsError, setLapOptionsError] = useState("");
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [targetElapsed, setTargetElapsed] = useState<number | null>(null);
  const [circuitTargetElapsed, setCircuitTargetElapsed] = useState<number | null>(null);
  const [distanceTargetM, setDistanceTargetM] = useState<number | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState<{ message: string; code?: string; retry?: string } | null>(null);
  const compareAbort = useRef<AbortController | null>(null);
  const delta = comparison?.lap_time_comparison.delta_seconds;
  const base = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";
  const selectedMeeting = meetings.find((meeting) => String(meeting.meeting_key ?? "unknown") === meetingKey);
  const availableSessions = selectedMeeting?.sessions ?? [];
  const selectedSession = availableSessions.find((session) => String(session.session_key) === sessionKey);
  const selectableB = drivers.filter((driver) => driver.identifier !== driverA);
  const optionsA = lapOptions?.drivers.find((driver) => driver.identifier === driverA);
  const optionsB = lapOptions?.drivers.find((driver) => driver.identifier === driverB);

  const clearComparison = useCallback(() => {
    compareAbort.current?.abort();
    compareAbort.current = null;
    setComparison(null);
    setTargetElapsed(null);
    setCircuitTargetElapsed(null);
    setDistanceTargetM(null);
    setError(null);
    setState("idle");
  }, []);

  useEffect(() => {
    let cancelled = false;
    setMetadataError("");
    setMeetings([]);
    setMeetingKey("");
    setSessionKey("");
    setDrivers([]);
    setDriverA("");
    setDriverB("");
    clearComparison();
    setLapA("auto");
    setLapB("auto");
    setLapOptions(null);
    if (!year) {
      setMetadataState("idle");
      return () => { cancelled = true; };
    }
    setMetadataState("loading");
    const controller = new AbortController();
    const timer = window.setTimeout(() => fetch(`${base}/api/sessions?year=${encodeURIComponent(year)}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as SessionsResponse | ApiFailure;
        if (!response.ok) {
          const retry = response.headers.get("Retry-After");
          throw new Error(`${(body as ApiFailure).detail?.message ?? "Session metadata could not be loaded."}${retry ? ` Retry after ${retry} seconds.` : ""}`);
        }
        return body as SessionsResponse;
      })
      .then((body) => {
        if (cancelled) return;
        setMeetings(body.meetings);
        setMetadataState(body.meetings.length ? "ready" : "empty");
        if (body.meetings.length) {
          const first = body.meetings[0];
          setMeetingKey(String(first.meeting_key ?? "unknown"));
          setSessionKey(first.sessions[0] ? String(first.sessions[0].session_key) : "");
        }
      })
      .catch((cause: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setMetadataError(cause instanceof Error ? cause.message : "Session metadata could not be loaded.");
        setMetadataState("error");
      }), 450);
    return () => { cancelled = true; window.clearTimeout(timer); controller.abort(); };
  }, [base, year, clearComparison]);

  useEffect(() => {
    if (!sessionKey) {
      setDrivers([]);
      setDriverA("");
      setDriverB("");
      setDriversState("idle");
      return;
    }
    let cancelled = false;
    setMetadataError("");
    setDrivers([]);
    setDriverA("");
    setDriverB("");
    setLapA("auto");
    setLapB("auto");
    setLapOptions(null);
    setDriversState("loading");
    clearComparison();
    const controller = new AbortController();
    fetch(`${base}/api/drivers?session_key=${encodeURIComponent(sessionKey)}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as { drivers: DriverOption[] } | ApiFailure;
        if (!response.ok) {
          const retry = response.headers.get("Retry-After");
          throw new Error(`${(body as ApiFailure).detail?.message ?? "Drivers could not be loaded."}${retry ? ` Retry after ${retry} seconds.` : ""}`);
        }
        return body as { drivers: DriverOption[] };
      })
      .then((body) => {
        if (cancelled || controller.signal.aborted) return;
        setDrivers(body.drivers);
        setDriversState(body.drivers.length ? "ready" : "empty");
        setDriverA(body.drivers[0]?.identifier ?? "");
        setDriverB(body.drivers.find((driver) => driver.identifier !== body.drivers[0]?.identifier)?.identifier ?? "");
      })
      .catch((cause: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setMetadataError(cause instanceof Error ? cause.message : "Drivers could not be loaded.");
        setDriversState("error");
      });
    return () => { cancelled = true; controller.abort(); };
  }, [base, sessionKey, clearComparison]);

  useEffect(() => {
    if (!sessionKey || !driverA || !driverB || driverA === driverB || driversState !== "ready") {
      setLapOptions(null);
      setLapOptionsState("idle");
      setLapOptionsError("");
      setLapA("auto");
      setLapB("auto");
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLapOptions(null);
    setLapOptionsState("loading");
    setLapOptionsError("");
    setLapA("auto");
    setLapB("auto");
    fetch(`${base}/api/laps?${new URLSearchParams({ session_key: sessionKey, driver_a: driverA, driver_b: driverB })}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as LapOptionsResponse | ApiFailure;
        if (!response.ok) {
          const retry = response.headers.get("Retry-After");
          throw new Error(`${(body as ApiFailure).detail?.message ?? "Lap options could not be loaded."}${retry ? ` Retry after ${retry} seconds.` : ""}`);
        }
        return body as LapOptionsResponse;
      })
      .then((body) => {
        if (cancelled || controller.signal.aborted) return;
        const matchesCurrentSelection = String(body.session_key) === sessionKey
          && body.drivers.some((driver) => driver.identifier === driverA)
          && body.drivers.some((driver) => driver.identifier === driverB);
        if (!matchesCurrentSelection) throw new Error("Lap options did not match the current session and driver selection.");
        setLapOptions(body);
        setLapOptionsState(body.drivers.every((driver) => driver.laps.length === 0) ? "empty" : "ready");
      })
      .catch((cause: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setLapOptionsError(cause instanceof Error ? cause.message : "Lap options could not be loaded.");
        setLapOptionsState("error");
      });
    return () => { cancelled = true; controller.abort(); };
  }, [base, sessionKey, driverA, driverB, driversState]);

  async function runComparison(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setComparison(null);
    setTargetElapsed(null);
    setCircuitTargetElapsed(null);
    setDistanceTargetM(null);
    setError(null);
    setState("loading");
    const query = new URLSearchParams({ session_key: sessionKey, driver_a: driverA, driver_b: driverB });
    if (lapA !== "auto") query.set("lap_a", lapA);
    if (lapB !== "auto") query.set("lap_b", lapB);
    const controller = new AbortController();
    compareAbort.current?.abort();
    compareAbort.current = controller;
    try {
      const response = await fetch(`${base}/api/compare?${query.toString()}`, { cache: "no-store", signal: controller.signal });
      const body = await response.json() as Comparison | ApiFailure;
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const failure = body as ApiFailure;
        setError({ message: failure.detail?.message ?? "The comparison could not be loaded.", code: failure.detail?.code, retry: response.headers.get("Retry-After") ?? undefined });
        setState("error");
        return;
      }
      const result = body as Comparison;
      if (controller.signal.aborted) return;
      const expectedDriverA = drivers.find((driver) => driver.identifier === driverA);
      const expectedDriverB = drivers.find((driver) => driver.identifier === driverB);
      if (String(result.session.session_key) !== sessionKey
        || result.driver_a.acronym.toUpperCase() !== driverA.toUpperCase()
        || result.driver_b.acronym.toUpperCase() !== driverB.toUpperCase()
        || (expectedDriverA?.driver_number != null && result.driver_a.driver_number !== expectedDriverA.driver_number)
        || (expectedDriverB?.driver_number != null && result.driver_b.driver_number !== expectedDriverB.driver_number)
        || (lapA !== "auto" && result.driver_a.lap.lap_number !== Number(lapA))
        || (lapB !== "auto" && result.driver_b.lap.lap_number !== Number(lapB))
        || result.driver_a.lap.selection_mode !== (lapA === "auto" ? "automatic" : "manual")
        || result.driver_b.lap.selection_mode !== (lapB === "auto" ? "automatic" : "manual")) {
        throw new Error("The API response did not match the current session and driver selection.");
      }
      setComparison(result);
      setDistanceTargetM(result.estimated_distance_comparison?.shared_range_m?.[0] ?? null);
      setState("ready");
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof Error && cause.message.startsWith("The API response")) {
        setError({ message: cause.message });
        setState("error");
        return;
      }
      setError({ message: "TRACE could not reach its API. Start the backend and try again." });
      setState("error");
    } finally {
      if (compareAbort.current === controller) compareAbort.current = null;
    }
  }

  function lapOptionText(lap: NonNullable<typeof optionsA>["laps"][number], index: number): string {
    const number = lap.lap_number === null ? `Unknown lap ${index + 1}` : `Lap ${lap.lap_number}`;
    const time = lap.lap_time_seconds === null ? "time unavailable" : formatLapTime(lap.lap_time_seconds);
    return `${number} · ${time}${lap.selectable ? "" : ` · unavailable: ${lap.unavailable_reason ?? "incomplete timing metadata"}`}`;
  }

  function automaticLapLabel(options: typeof optionsA): string {
    const lapNumber = options?.automatic_candidate_lap_number;
    if (lapNumber == null) return "Automatic · no candidate returned";
    const lap = options?.laps.find((item) => item.lap_number === lapNumber);
    const time = lap?.lap_time_seconds == null ? "time unavailable" : formatLapTime(lap.lap_time_seconds);
    return `Automatic · Lap ${lapNumber} · ${time}`;
  }

  const lapTimeMeaning = comparison ? explainLapTimeDifference(comparison) : null;
  const speedGapMeaning = comparison ? explainSpeedGap(comparison) : null;

  return <main className="app-shell">
    <header className="topbar">
      <Link className="wordmark" href="/" aria-label="TRACE home">TRACE<span>.</span></Link>
      <div className="brand-subtitle">Telemetry &amp; Race Analysis for Competitive Engineering</div>
      <div className="topbar-right"><span className="session-tag">OPENF1 · HISTORICAL</span><ApiStatus /></div>
    </header>

    <section className="page-intro">
      <div className="eyebrow"><span className="signal" /> PERFORMANCE STUDY <span className="eyebrow-index">HISTORICAL SESSION / DRIVER COMPARISON</span></div>
      <h1>One lap.<br /><span>Two perspectives.</span></h1>
      <p>Compare recorded lap times and car telemetry from a single historical session. Every value shown is returned by the data source.</p>
    </section>

    <section className="workspace" aria-label="Historical lap comparison">
      <form className="selection-bar" onSubmit={runComparison}>
        <label className="session-choice"><span className="field-label">YEAR</span><input aria-label="Historical season year" type="number" min="2023" max={new Date().getFullYear()} value={year} onChange={(event) => { setYear(event.target.value); clearComparison(); }} /></label>
        <label className="session-choice event-choice"><span className="field-label">EVENT / MEETING</span><select value={meetingKey} disabled={metadataState !== "ready"} onChange={(event) => { const next = meetings.find((meeting) => String(meeting.meeting_key ?? "unknown") === event.target.value); setMeetingKey(event.target.value); setSessionKey(next?.sessions[0] ? String(next.sessions[0].session_key) : ""); clearComparison(); }}><option value="">{metadataState === "loading" ? "Loading events…" : "Select event"}</option>{meetings.map((meeting) => <option key={String(meeting.meeting_key)} value={String(meeting.meeting_key ?? "unknown")}>{meeting.meeting_name}{meeting.location ? ` · ${meeting.location}` : ""}</option>)}</select><small>{selectedMeeting ? (selectedMeeting.circuit_name ?? selectedMeeting.country_name ?? "Meeting details unavailable") : metadataState === "empty" ? "No sessions returned for this year" : "Provider meeting metadata"}</small></label>
        <label className="session-choice"><span className="field-label">SESSION</span><select value={sessionKey} disabled={!availableSessions.length} onChange={(event) => { setSessionKey(event.target.value); clearComparison(); }}><option value="">Select session</option>{availableSessions.map((session) => <option key={String(session.session_key)} value={String(session.session_key)}>{session.session_name} · key {session.session_key}</option>)}</select><small>{selectedSession?.date_start ? new Date(selectedSession.date_start).toLocaleDateString() : "Provider session metadata"}</small></label>
        <label className="driver-select"><span className="field-label">DRIVER A</span><select value={driverA} disabled={driversState !== "ready"} onChange={(event) => { setDriverA(event.target.value); if (driverB === event.target.value) setDriverB(drivers.find((driver) => driver.identifier !== event.target.value)?.identifier ?? ""); setLapA("auto"); clearComparison(); }}><option value="">{driversState === "loading" ? "Loading drivers…" : "Select driver"}</option>{drivers.map((driver) => <option key={driver.identifier} value={driver.identifier}>{driverLabel(driver)}</option>)}</select></label>
        <label className="session-choice lap-choice"><span className="field-label">LAP A</span><select value={lapA} disabled={lapOptionsState !== "ready" || !optionsA} onChange={(event) => { setLapA(event.target.value); clearComparison(); }}><option value="auto">{automaticLapLabel(optionsA)}</option>{optionsA?.laps.map((lap, index) => <option key={`${lap.lap_number ?? "unknown"}-${index}`} value={lap.lap_number === null ? `unknown-${index}` : String(lap.lap_number)} disabled={!lap.selectable}>{lapOptionText(lap, index)}</option>)}</select></label>
        <span className="versus">VS</span>
        <label className="driver-select"><span className="field-label">DRIVER B</span><select value={driverB} disabled={driversState !== "ready" || selectableB.length === 0} onChange={(event) => { setDriverB(event.target.value); setLapB("auto"); clearComparison(); }}><option value="">{driversState === "loading" ? "Loading drivers…" : "Select driver"}</option>{selectableB.map((driver) => <option key={driver.identifier} value={driver.identifier}>{driverLabel(driver)}</option>)}</select></label>
        <label className="session-choice lap-choice"><span className="field-label">LAP B</span><select value={lapB} disabled={lapOptionsState !== "ready" || !optionsB} onChange={(event) => { setLapB(event.target.value); clearComparison(); }}><option value="auto">{automaticLapLabel(optionsB)}</option>{optionsB?.laps.map((lap, index) => <option key={`${lap.lap_number ?? "unknown"}-${index}`} value={lap.lap_number === null ? `unknown-${index}` : String(lap.lap_number)} disabled={!lap.selectable}>{lapOptionText(lap, index)}</option>)}</select></label>
        <button className="compare-button" type="submit" disabled={state === "loading" || lapOptionsState === "loading" || lapOptionsState === "idle" || !sessionKey || !driverA || !driverB || driverA === driverB}>{state === "loading" ? <><span className="spinner" /> Loading</> : "Run comparison"}<span aria-hidden="true">↗</span></button>
      </form>

      {(metadataState === "idle" || metadataState === "empty" || metadataState === "error" || driversState === "empty" || driversState === "error" || lapOptionsState === "empty" || lapOptionsState === "error") && <div className="metadata-notice" role="status"><span className="field-label">{metadataState === "error" || driversState === "error" || lapOptionsState === "error" ? "METADATA UNAVAILABLE" : metadataState === "idle" ? "SELECT A HISTORICAL YEAR" : "NO SELECTABLE DATA"}</span><p>{lapOptionsError || metadataError || (driversState === "empty" ? "OpenF1 returned no drivers for this session." : lapOptionsState === "empty" ? "No lap records were returned for these drivers. Automatic comparison may not be available." : metadataState === "idle" ? "Enter a year from 2023 onward to load meetings and sessions returned by OpenF1." : `OpenF1 returned no meetings or sessions for ${year}. Choose another year.`)}</p></div>}

      {state === "idle" && <div className="empty-state"><div className="empty-orbit"><span>01</span></div><h2>Ready when you are.</h2><p>Run the comparison to retrieve real lap and telemetry data from OpenF1.</p></div>}
      {state === "loading" && <div className="loading-state" role="status"><span className="spinner large" /><div><h2>Retrieving session data</h2><p>OpenF1 requests are paced conservatively, including optional recorded positions. This may take a few seconds.</p></div></div>}
      {state === "error" && error && <div className="error-state" role="alert"><span className="error-icon">!</span><div><span className="field-label">{error.code === "provider_rate_limited" ? "RATE LIMITED" : "COMPARISON UNAVAILABLE"}</span><h2>{error.message}</h2>{error.retry && <p>Provider requested a cooldown of {error.retry} seconds. Wait before retrying.</p>}<button className="text-button" onClick={(event) => { event.preventDefault(); document.querySelector<HTMLFormElement>(".selection-bar")?.requestSubmit(); }}>Try again <span>↗</span></button></div></div>}

      {state === "ready" && comparison && <div className="results">
        <div className="result-heading"><div><span className="field-label">SESSION {comparison.session.session_key}</span><h2>{comparison.session.year} {comparison.session.event}</h2><p>{comparison.session.circuit_name ?? comparison.session.location} · {comparison.session.session_name}</p></div><div className="delta-card"><span className="field-label">{comparison.driver_b.acronym} − {comparison.driver_a.acronym}</span><strong className={delta !== undefined && delta < 0 ? "positive" : ""}>{delta !== undefined && delta > 0 ? "+" : ""}{delta?.toFixed(3)}<small>s</small></strong><span>{comparison.lap_time_comparison.faster_driver === "equal" ? "Tied candidate laps" : `${comparison.lap_time_comparison.faster_driver} candidate faster`}</span></div></div>
        <div className="driver-grid"><Metric driver={comparison.driver_a} tone="lime" /><Metric driver={comparison.driver_b} tone="blue" /></div>
        <section className="insight-panel" aria-labelledby="what-this-means-title">
          <span className="insight-mark" aria-hidden="true">↳</span>
          <div className="insight-content">
            <span className="field-label" id="what-this-means-title">WHAT THIS MEANS</span>
            <p className="insight-lead"><strong>{lapTimeMeaning?.finding}</strong></p>
            <p className="insight-evidence">{lapTimeMeaning?.evidence}</p>
            <small>These are recorded candidate laps; official validity and personal-best status are unverified.</small>
            <div className="plain-speed-insight">
              <span className="field-label">SPEED READINGS AT NEARBY TIMES</span>
              <p>{speedGapMeaning ?? explainUnavailableSpeedGap(comparison.speed_difference_insight.unavailable_reason)}</p>
              <small>Elapsed-time comparison only. The traces are not aligned by circuit position.</small>
            </div>
          </div>
        </section>
        <section className="chart-panel"><div className="panel-heading"><div><span className="field-label">TELEMETRY OVERLAY</span><h2>Speed trace</h2></div><span className="unit-label">KM/H</span></div><div className="chart-legend"><span><i className="legend-lime" />{comparison.driver_a.acronym} <small>{comparison.driver_a.telemetry.length} samples</small></span><span><i className="legend-blue" />{comparison.driver_b.acronym} <small>{comparison.driver_b.telemetry.length} samples</small></span></div><SpeedChart comparison={comparison} targetElapsed={targetElapsed} onTargetElapsedChange={setTargetElapsed} /><p className="chart-note">Horizontal axis is elapsed time from the first returned sample in each trace. Equal elapsed times do not indicate equal track positions.</p></section>
        <CircuitPositionGraph comparison={comparison} targetElapsed={circuitTargetElapsed} onTargetElapsedChange={setCircuitTargetElapsed} />
        <EstimatedDistanceGraph comparison={comparison} targetDistanceM={distanceTargetM} onTargetDistanceChange={setDistanceTargetM} />
        <div className="disclosure"><span>DATA QUALIFICATION</span><p>These are selected candidate laps under TRACE’s documented timed, complete-sector, non-pit-out policy. OpenF1 does not establish official lap validity or personal-best status. The circuit-position view uses approximate recorded X/Y paths with unknown units. The distance view uses an estimated speed-integrated coordinate and does not establish exact physical circuit position.</p><small>Response assembled {new Date(comparison.provenance.fetched_at).toLocaleString()} · OpenF1 does not provide source freshness.</small></div>
      </div>}
    </section>
    <footer className="app-footer"><span>TRACE / HISTORICAL ANALYSIS</span><span>MEASURED BY DATA. QUALIFIED BY EVIDENCE.</span></footer>
  </main>;
}
