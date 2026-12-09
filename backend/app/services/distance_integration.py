"""Estimate lap-relative distance from timestamped speed samples.

This is a derived progress coordinate, not independently measured track
position. Internal gaps permanently break the lap-start distance offset.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import math
from typing import Sequence

from app.models.historical import CarDataSample, LapRecord


MAX_DISTANCE_GAP_SECONDS = 0.50


@dataclass(frozen=True, slots=True)
class DistanceObservation:
    timestamp: datetime
    speed_kph: float
    distance_from_lap_start_m: float | None
    segment_distance_m: float


@dataclass(frozen=True, slots=True)
class DistanceSegment:
    index: int
    offset_known: bool
    samples: tuple[DistanceObservation, ...]
    distance_start_m: float | None
    distance_end_m: float | None
    local_distance_m: float


@dataclass(frozen=True, slots=True)
class DistanceTrace:
    status: str
    unavailable_reason: str | None
    segments: tuple[DistanceSegment, ...]
    coverage: dict[str, object] = field(default_factory=dict)


def _parse_aware(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    if stamp.tzinfo is None:
        return None
    return stamp.astimezone(timezone.utc)


def _finite_speed(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    speed = float(value)
    return speed if math.isfinite(speed) and speed >= 0 else None


def integrate_distance_trace(
    samples: Sequence[CarDataSample],
    lap: LapRecord,
    *,
    max_gap_seconds: float = MAX_DISTANCE_GAP_SECONDS,
) -> DistanceTrace:
    """Integrate valid car-data samples using trapezoidal speed-time integration.

    The first observed sample is anchored using a constant-speed start-boundary
    estimate only when it is within ``max_gap_seconds`` of the reported lap
    start. Later segments are retained locally but have no lap-start offset.
    """
    if not math.isfinite(max_gap_seconds) or max_gap_seconds <= 0:
        raise ValueError("max_gap_seconds must be finite and positive")
    if lap.session_key is None or lap.driver_number is None:
        return _unavailable("The selected lap has no session or driver identity.", len(samples))
    if lap.lap_duration_seconds is None or not math.isfinite(lap.lap_duration_seconds) or lap.lap_duration_seconds <= 0:
        return _unavailable("The selected lap has no finite positive duration.", len(samples))
    start = _parse_aware(lap.raw_date_start)
    if start is None:
        return _unavailable("The selected lap start is not timezone-aware.", len(samples))
    end = start + timedelta(seconds=lap.lap_duration_seconds)

    parsed: list[tuple[int, datetime, float | None]] = []
    invalid_timestamp_count = 0
    for index, sample in enumerate(samples):
        if (
            sample.session_key is None
            or str(sample.session_key) != str(lap.session_key)
            or sample.driver_number != lap.driver_number
        ):
            return _unavailable("A car-data record did not match the selected session and driver.", len(samples))
        stamp = _parse_aware(sample.raw_date)
        if stamp is None or stamp < start or stamp > end:
            invalid_timestamp_count += 1
            continue
        parsed.append((index, stamp, _finite_speed(sample.speed_kph)))

    raw_order_inversions = sum(
        parsed[index][1] < parsed[index - 1][1]
        for index in range(1, len(parsed))
    )
    if invalid_timestamp_count:
        coverage = _base_coverage(len(samples))
        coverage.update({
            "invalid_timestamp_count": invalid_timestamp_count,
            "reordered_record_count": raw_order_inversions,
        })
        return DistanceTrace(
            "unavailable",
            "One or more car-data timestamps were invalid or outside the selected lap window.",
            (),
            coverage,
        )

    parsed.sort(key=lambda item: item[1])
    grouped: list[tuple[datetime, float | None, int]] = []
    duplicate_timestamp_count = 0
    duplicate_groups = 0
    cursor = 0
    while cursor < len(parsed):
        finish = cursor + 1
        while finish < len(parsed) and parsed[finish][1] == parsed[cursor][1]:
            finish += 1
        group = parsed[cursor:finish]
        if len(group) > 1:
            duplicate_groups += 1
            duplicate_timestamp_count += len(group) - 1
            grouped.append((group[0][1], None, len(group)))
        else:
            grouped.append((group[0][1], group[0][2], 1))
        cursor = finish

    valid_speed_count = sum(count for _, speed, count in grouped if speed is not None)
    invalid_speed_count = sum(count for _, speed, count in grouped if speed is None and count == 1)
    if not grouped:
        coverage = _base_coverage(len(samples))
        coverage.update({
            "valid_speed_sample_count": 0,
            "invalid_speed_count": len(samples),
            "reordered_record_count": raw_order_inversions,
        })
        return DistanceTrace("unavailable", "No timestamped samples were available.", (), coverage)

    first_time, first_speed, _ = grouped[0]
    start_offset = (first_time - start).total_seconds()
    if first_speed is None or start_offset < 0 or start_offset > max_gap_seconds:
        coverage = _base_coverage(len(samples))
        coverage.update({
            "valid_speed_sample_count": valid_speed_count,
            "invalid_speed_count": invalid_speed_count,
            "duplicate_timestamp_count": duplicate_timestamp_count,
            "duplicate_timestamp_group_count": duplicate_groups,
            "reordered_record_count": raw_order_inversions,
            "initial_boundary_extension_seconds": max(0.0, start_offset),
        })
        return DistanceTrace(
            "unavailable",
            "Lap-start distance could not be anchored within the permitted boundary interval.",
            (),
            coverage,
        )

    initial_extension_m = first_speed * start_offset / 3.6
    if not math.isfinite(initial_extension_m):
        return _unavailable("The initial boundary estimate was not finite.", len(samples))
    segments: list[DistanceSegment] = []
    active_samples: list[DistanceObservation] = []
    active_offset_known = False
    active_local_distance = 0.0
    excluded_gap_count = 0
    excluded_gap_seconds = 0.0
    zero_distance_interval_count = 0

    def finish_segment() -> None:
        nonlocal active_samples, active_local_distance, active_offset_known
        if not active_samples:
            return
        known = active_offset_known
        start_distance = active_samples[0].distance_from_lap_start_m if known else None
        end_distance = active_samples[-1].distance_from_lap_start_m if known else None
        segments.append(DistanceSegment(
            index=len(segments),
            offset_known=known,
            samples=tuple(active_samples),
            distance_start_m=start_distance,
            distance_end_m=end_distance,
            local_distance_m=active_local_distance,
        ))
        active_samples = []
        active_local_distance = 0.0
        active_offset_known = False

    for timestamp, speed, _ in grouped:
        if speed is None:
            finish_segment()
            continue
        if not active_samples:
            offset_known = not segments
            first_distance = initial_extension_m if offset_known else None
            active_offset_known = offset_known
            active_local_distance = 0.0
            active_samples.append(DistanceObservation(
                timestamp=timestamp,
                speed_kph=speed,
                distance_from_lap_start_m=first_distance,
                segment_distance_m=0.0,
            ))
            continue

        previous = active_samples[-1]
        elapsed = (timestamp - previous.timestamp).total_seconds()
        if elapsed <= 0:
            finish_segment()
            continue
        if elapsed > max_gap_seconds:
            excluded_gap_count += 1
            excluded_gap_seconds += elapsed
            finish_segment()
            # This sample starts a segment whose lap-start offset is unknown.
            active_samples.append(DistanceObservation(timestamp, speed, None, 0.0))
            continue

        increment = ((previous.speed_kph + speed) / (2 * 3.6)) * elapsed
        if not math.isfinite(increment) or increment < 0:
            finish_segment()
            active_samples.append(DistanceObservation(timestamp, speed, None, 0.0))
            continue
        if increment == 0:
            # A valid stationary interval adds no distance but does not make
            # the cumulative offset unknown. Keep its real sample in sequence.
            zero_distance_interval_count += 1
        next_local_distance = active_local_distance + increment
        if not math.isfinite(next_local_distance):
            finish_segment()
            active_samples.append(DistanceObservation(timestamp, speed, None, 0.0))
            continue
        active_local_distance = next_local_distance
        cumulative = (
            previous.distance_from_lap_start_m + increment
            if active_offset_known and previous.distance_from_lap_start_m is not None
            else None
        )
        active_samples.append(DistanceObservation(timestamp, speed, cumulative, active_local_distance))
    finish_segment()

    anchored = next((segment for segment in segments if segment.offset_known), None)
    last_group_time, last_group_speed, _ = grouped[-1]
    final_offset = (end - last_group_time).total_seconds()
    final_extension_m = (
        last_group_speed * final_offset / 3.6
        if last_group_speed is not None and 0 <= final_offset <= max_gap_seconds
        else None
    )
    if final_extension_m is not None and not math.isfinite(final_extension_m):
        final_extension_m = None
    estimated_lap_end_distance = None
    if anchored and anchored.distance_end_m is not None and final_extension_m is not None and last_group_time == anchored.samples[-1].timestamp:
        estimated_lap_end_distance = anchored.distance_end_m + final_extension_m

    later_unknown = sum(len(segment.samples) for segment in segments if not segment.offset_known)
    supported_range = (
        [anchored.samples[0].distance_from_lap_start_m, anchored.distance_end_m]
        if anchored and anchored.samples and anchored.distance_end_m is not None
        else None
    )
    has_breaks = (
        excluded_gap_count > 0
        or invalid_speed_count > 0
        or duplicate_timestamp_count > 0
        or raw_order_inversions > 0
        or final_extension_m is None
    )
    status = "partial" if has_breaks else "available"
    coverage = {
        "status": status,
        "raw_sample_count": len(samples),
        "valid_speed_sample_count": valid_speed_count,
        "invalid_speed_count": invalid_speed_count,
        "invalid_timestamp_count": 0,
        "duplicate_timestamp_count": duplicate_timestamp_count,
        "duplicate_timestamp_group_count": duplicate_groups,
        "reordered_record_count": raw_order_inversions,
        "excluded_gap_count": excluded_gap_count,
        "excluded_gap_seconds": excluded_gap_seconds,
        "zero_distance_interval_count": zero_distance_interval_count,
        "initial_boundary_extension_seconds": start_offset,
        "initial_boundary_extension_metres": initial_extension_m,
        "final_boundary_extension_seconds": final_offset if final_extension_m is not None else None,
        "final_boundary_extension_metres": final_extension_m,
        "first_observed_distance_m": anchored.samples[0].distance_from_lap_start_m if anchored else None,
        "last_observed_distance_m": anchored.distance_end_m if anchored else None,
        "supported_distance_range_m": supported_range,
        "estimated_lap_end_distance_m": estimated_lap_end_distance,
        "segment_count": len(segments),
        "later_samples_unknown_cumulative_offset_count": later_unknown,
        "warnings": [],
    }
    if excluded_gap_count:
        coverage["warnings"].append("Telemetry gaps exceed the configured maximum; later cumulative distance offsets are unknown.")
    if invalid_speed_count or duplicate_timestamp_count or raw_order_inversions:
        coverage["warnings"].append("Some source samples were excluded or reordered during distance integration.")
    if final_extension_m is None:
        coverage["warnings"].append("The lap-end boundary is outside the permitted extension interval; coverage is partial.")
    return DistanceTrace(status, None, tuple(segments), coverage)


def _base_coverage(raw_count: int) -> dict[str, object]:
    return {
        "status": "unavailable",
        "raw_sample_count": raw_count,
        "valid_speed_sample_count": 0,
        "invalid_speed_count": 0,
        "invalid_timestamp_count": 0,
        "duplicate_timestamp_count": 0,
        "duplicate_timestamp_group_count": 0,
        "reordered_record_count": 0,
        "excluded_gap_count": 0,
        "excluded_gap_seconds": 0.0,
        "zero_distance_interval_count": 0,
        "initial_boundary_extension_seconds": None,
        "initial_boundary_extension_metres": None,
        "final_boundary_extension_seconds": None,
        "final_boundary_extension_metres": None,
        "first_observed_distance_m": None,
        "last_observed_distance_m": None,
        "supported_distance_range_m": None,
        "estimated_lap_end_distance_m": None,
        "segment_count": 0,
        "later_samples_unknown_cumulative_offset_count": 0,
        "warnings": [],
    }


def _unavailable(reason: str, raw_count: int) -> DistanceTrace:
    return DistanceTrace("unavailable", reason, (), _base_coverage(raw_count))
