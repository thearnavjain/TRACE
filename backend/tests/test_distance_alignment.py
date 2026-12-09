from datetime import datetime, timedelta, timezone

import pytest

from app.models.historical import CarDataSample, DataProvenance, LapQuality, LapRecord
from app.services.distance_alignment import align_distance_traces
from app.services.distance_integration import integrate_distance_trace


START = datetime(2024, 8, 31, 14, 0, tzinfo=timezone.utc)


def make_trace(driver_number, speeds, offsets, duration=None):
    duration = duration if duration is not None else offsets[-1]
    lap = LapRecord(
        driver_number=driver_number, session_key=9586, meeting_key=1244, lap_number=11,
        raw_date_start=START.isoformat(), lap_duration_seconds=duration,
        sector_1_seconds=duration / 3, sector_2_seconds=duration / 3,
        sector_3_seconds=duration / 3, quality=LapQuality(is_pit_out_lap=False),
        source_identifiers={"session_key": 9586, "driver_number": driver_number, "lap_number": 11},
        provenance=DataProvenance("openf1", "/laps", 11),
    )
    samples = [CarDataSample(
        raw_date=(START + timedelta(seconds=offset)).isoformat(),
        session_key=9586, meeting_key=1244, driver_number=driver_number,
        speed_kph=speed, throttle_percent=None, brake_percent=None, gear=None,
        drs=None, rpm=None, provenance=DataProvenance("openf1", "/car_data", driver_number),
    ) for offset, speed in zip(offsets, speeds, strict=True)]
    return integrate_distance_trace(samples, lap)


def test_alignment_uses_intersection_and_driver_b_minus_driver_a_sign():
    trace_a = make_trace(1, [36, 54, 72, 90], [0, 0.5, 1.0, 1.5])
    trace_b = make_trace(4, [72, 90, 108, 126], [0, 0.5, 1.0, 1.5])
    aligned = align_distance_traces(trace_a, trace_b, grid_spacing_m=5)
    assert aligned.status == "available"
    points = [point for segment in aligned.segments for point in segment.points]
    assert points[0].distance_m == 0
    assert points[-1].distance_m <= min(trace_a.segments[0].distance_end_m, trace_b.segments[0].distance_end_m)
    assert points[0].driver_b_minus_driver_a_kph == pytest.approx(36)
    assert all(point.driver_b_minus_driver_a_kph == pytest.approx(point.driver_b_speed_kph - point.driver_a_speed_kph) for point in points)


def test_alignment_never_extrapolates_beyond_shorter_trace():
    trace_a = make_trace(1, [100, 100, 100, 100], [0, 0.5, 1, 1.5])
    trace_b = make_trace(4, [100, 100, 100], [0, 0.5, 1])
    aligned = align_distance_traces(trace_a, trace_b, grid_spacing_m=5)
    points = [point for segment in aligned.segments for point in segment.points]
    assert points
    assert max(point.distance_m for point in points) <= trace_b.segments[0].distance_end_m


def test_gap_later_unknown_offset_is_not_joined_to_first_segment():
    trace_a = make_trace(1, [100, 110, 120, 130, 140], [0, 0.5, 1.2, 1.7, 2.2], duration=2.2)
    trace_b = make_trace(4, [105, 115, 125, 135, 145], [0, 0.5, 1.0, 1.5, 2.0], duration=2.2)
    assert trace_a.status == "partial"
    assert len(trace_a.segments) == 2
    assert not trace_a.segments[1].offset_known
    aligned = align_distance_traces(trace_a, trace_b, grid_spacing_m=5)
    assert aligned.status == "partial"
    assert aligned.shared_range_m[1] <= trace_a.segments[0].distance_end_m
    assert aligned.shared_range_m[1] < trace_a.segments[1].local_distance_m


def test_no_shared_grid_points_returns_unavailable_without_extrapolation():
    trace_a = make_trace(1, [36, 36], [0.1, 0.2])
    trace_b = make_trace(4, [36, 36], [0.1, 0.2])
    aligned = align_distance_traces(trace_a, trace_b, grid_spacing_m=25)
    assert aligned.status == "unavailable"
    assert aligned.shared_range_m is None
    assert not aligned.segments


def test_invalid_grid_configuration_is_rejected():
    trace = make_trace(1, [72, 72], [0, 0.5])
    with pytest.raises(ValueError):
        align_distance_traces(trace, trace, grid_spacing_m=0)
