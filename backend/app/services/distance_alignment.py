"""Align two estimated distance traces without extrapolating or bridging gaps."""

from __future__ import annotations

from dataclasses import dataclass
import math

from app.services.distance_integration import DistanceTrace, MAX_DISTANCE_GAP_SECONDS


DISTANCE_GRID_SPACING_METRES = 25.0


@dataclass(frozen=True, slots=True)
class AlignedDistancePoint:
    distance_m: float
    driver_a_speed_kph: float
    driver_b_speed_kph: float
    driver_b_minus_driver_a_kph: float


@dataclass(frozen=True, slots=True)
class AlignedDistanceSegment:
    start_distance_m: float
    end_distance_m: float
    points: tuple[AlignedDistancePoint, ...]


@dataclass(frozen=True, slots=True)
class DistanceAlignment:
    status: str
    unavailable_reason: str | None
    shared_range_m: tuple[float, float] | None
    segments: tuple[AlignedDistanceSegment, ...]
    warnings: tuple[str, ...] = ()


def _interpolate(trace: DistanceTrace, distance_m: float, max_gap_seconds: float) -> float | None:
    # Only the first lap-start-anchored segment has a globally known offset.
    segment = next((item for item in trace.segments if item.offset_known), None)
    if segment is None:
        return None
    points = segment.samples
    for left, right in zip(points, points[1:]):
        left_distance = left.distance_from_lap_start_m
        right_distance = right.distance_from_lap_start_m
        if left_distance is None or right_distance is None:
            continue
        if right.timestamp <= left.timestamp or right_distance <= left_distance:
            continue
        if (right.timestamp - left.timestamp).total_seconds() > max_gap_seconds:
            continue
        if left_distance <= distance_m <= right_distance:
            fraction = (distance_m - left_distance) / (right_distance - left_distance)
            return left.speed_kph + fraction * (right.speed_kph - left.speed_kph)
    return None


def align_distance_traces(
    driver_a: DistanceTrace,
    driver_b: DistanceTrace,
    *,
    max_gap_seconds: float = MAX_DISTANCE_GAP_SECONDS,
    grid_spacing_m: float = DISTANCE_GRID_SPACING_METRES,
) -> DistanceAlignment:
    """Return only common grid points supported by valid bracketing samples."""
    if not math.isfinite(max_gap_seconds) or max_gap_seconds <= 0:
        raise ValueError("max_gap_seconds must be finite and positive")
    if not math.isfinite(grid_spacing_m) or grid_spacing_m <= 0:
        raise ValueError("grid_spacing_m must be finite and positive")
    seg_a = next((segment for segment in driver_a.segments if segment.offset_known), None)
    seg_b = next((segment for segment in driver_b.segments if segment.offset_known), None)
    if seg_a is None or seg_b is None or len(seg_a.samples) < 2 or len(seg_b.samples) < 2:
        return DistanceAlignment("unavailable", "Both drivers need at least two lap-start-anchored speed samples.", None, ())

    start_a = seg_a.samples[0].distance_from_lap_start_m
    end_a = seg_a.samples[-1].distance_from_lap_start_m
    start_b = seg_b.samples[0].distance_from_lap_start_m
    end_b = seg_b.samples[-1].distance_from_lap_start_m
    if None in (start_a, end_a, start_b, end_b):
        return DistanceAlignment("unavailable", "Lap-start distance coverage could not be established for both drivers.", None, ())
    overlap_start = max(float(start_a), float(start_b))
    overlap_end = min(float(end_a), float(end_b))
    if overlap_end <= overlap_start:
        return DistanceAlignment("unavailable", "The drivers have no shared continuous estimated-distance range.", None, ())

    first_grid = math.ceil((overlap_start - 1e-9) / grid_spacing_m) * grid_spacing_m
    points: list[AlignedDistancePoint] = []
    distance = first_grid
    while distance <= overlap_end + 1e-9:
        speed_a = _interpolate(driver_a, distance, max_gap_seconds)
        speed_b = _interpolate(driver_b, distance, max_gap_seconds)
        if speed_a is not None and speed_b is not None and math.isfinite(speed_a) and math.isfinite(speed_b):
            points.append(AlignedDistancePoint(
                distance_m=distance,
                driver_a_speed_kph=speed_a,
                driver_b_speed_kph=speed_b,
                driver_b_minus_driver_a_kph=speed_b - speed_a,
            ))
        distance += grid_spacing_m

    if not points:
        return DistanceAlignment("unavailable", "No shared 25-metre grid points had valid bracketing samples.", None, ())

    # Any unsupported grid point creates an explicit line break. The service
    # currently exposes only anchored samples, so gaps cannot be hidden by a
    # polyline connecting points on either side.
    all_grid = []
    distance = first_grid
    while distance <= overlap_end + 1e-9:
        all_grid.append(distance)
        distance += grid_spacing_m
    groups: list[list[AlignedDistancePoint]] = []
    current: list[AlignedDistancePoint] = []
    by_distance = {point.distance_m: point for point in points}
    for grid_distance in all_grid:
        point = by_distance.get(grid_distance)
        if point is None:
            if current:
                groups.append(current)
                current = []
            continue
        current.append(point)
    if current:
        groups.append(current)
    aligned_segments = tuple(
        AlignedDistanceSegment(group[0].distance_m, group[-1].distance_m, tuple(group))
        for group in groups
    )
    partial = driver_a.status != "available" or driver_b.status != "available" or len(aligned_segments) > 1
    warnings: list[str] = []
    if partial:
        warnings.append("Only the shared, continuously supported distance range is shown; later offsets may be unknown.")
    if driver_a.coverage.get("initial_boundary_extension_metres") or driver_b.coverage.get("initial_boundary_extension_metres"):
        warnings.append("Lap-start distance includes a short constant-speed boundary estimate; no synthetic speed sample is plotted.")
    return DistanceAlignment(
        "partial" if partial else "available",
        None,
        (aligned_segments[0].start_distance_m, aligned_segments[-1].end_distance_m),
        aligned_segments,
        tuple(warnings),
    )
