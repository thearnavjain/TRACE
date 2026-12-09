from datetime import datetime, timedelta, timezone
import math

import pytest

from app.models.historical import CarDataSample, DataProvenance, LapQuality, LapRecord
from app.services.distance_integration import MAX_DISTANCE_GAP_SECONDS, integrate_distance_trace


START = datetime(2024, 8, 31, 14, 0, tzinfo=timezone.utc)


def lap(duration=2.0):
    return LapRecord(
        driver_number=1, session_key=9586, meeting_key=1244, lap_number=11,
        raw_date_start=START.isoformat(), lap_duration_seconds=duration,
        sector_1_seconds=duration / 3, sector_2_seconds=duration / 3,
        sector_3_seconds=duration / 3, quality=LapQuality(is_pit_out_lap=False),
        source_identifiers={"session_key": 9586, "driver_number": 1, "lap_number": 11},
        provenance=DataProvenance("openf1", "/laps", 11),
    )


def sample(offset, speed, *, timestamp=None, session_key=9586, driver_number=1):
    stamp = timestamp or START + timedelta(seconds=offset)
    return CarDataSample(
        raw_date=stamp.isoformat(), session_key=session_key, meeting_key=1244,
        driver_number=driver_number, speed_kph=speed, throttle_percent=None,
        brake_percent=None, gear=None, drs=None, rpm=None,
        provenance=DataProvenance("openf1", "/car_data", driver_number),
    )


def test_constant_speed_trapezoid_and_boundary_extension_match_analytic_distance():
    trace = integrate_distance_trace(
        [sample(0, 72), sample(0.5, 72), sample(1.0, 72)], lap(1.0)
    )
    assert trace.status == "available"
    assert trace.coverage["initial_boundary_extension_metres"] == 0
    assert trace.coverage["final_boundary_extension_metres"] == 0
    assert trace.segments[0].distance_end_m == pytest.approx(20.0)
    assert trace.coverage["estimated_lap_end_distance_m"] == pytest.approx(20.0)


def test_linearly_changing_speed_trapezoid_matches_analytic_distance():
    trace = integrate_distance_trace(
        [sample(0, 36), sample(0.5, 45), sample(1, 54)], lap(1.0)
    )
    assert trace.segments[0].distance_end_m == pytest.approx(12.5)


def test_valid_zero_speed_interval_keeps_known_distance_offset():
    trace = integrate_distance_trace(
        [sample(0, 0), sample(0.25, 0), sample(0.5, 36), sample(0.75, 72)],
        lap(0.75),
    )
    assert trace.status == "available"
    assert len(trace.segments) == 1
    assert trace.segments[0].offset_known
    assert trace.coverage["zero_distance_interval_count"] == 1
    assert trace.segments[0].distance_end_m == pytest.approx(5.0)


def test_irregular_sampling_integrates_actual_time_intervals():
    trace = integrate_distance_trace(
        [sample(0, 72), sample(0.2, 72), sample(0.9, 72), sample(1.4, 72)],
        lap(1.4), max_gap_seconds=0.75,
    )
    assert trace.status == "available"
    assert trace.segments[0].distance_end_m == pytest.approx(28.0)


@pytest.mark.parametrize("bad_speed", [None, math.nan, math.inf, -math.inf, -1.0])
def test_invalid_speed_breaks_continuity_without_bridging(bad_speed):
    trace = integrate_distance_trace(
        [sample(0, 72), sample(0.25, 72), sample(0.5, bad_speed), sample(0.75, 72), sample(1, 72)],
        lap(1.0),
    )
    assert trace.status == "partial"
    assert trace.coverage["invalid_speed_count"] == 1
    assert len(trace.segments) == 2
    assert trace.segments[0].offset_known
    assert not trace.segments[1].offset_known
    assert trace.coverage["later_samples_unknown_cumulative_offset_count"] == 2


def test_duplicate_timestamp_group_is_excluded_and_breaks_cumulative_offset():
    trace = integrate_distance_trace(
        [sample(0, 72), sample(0.25, 72), sample(0.25, 80), sample(0.5, 72), sample(0.75, 72)],
        lap(0.75),
    )
    assert trace.coverage["duplicate_timestamp_count"] == 1
    assert trace.coverage["duplicate_timestamp_group_count"] == 1
    assert trace.coverage["valid_speed_sample_count"] == 3
    assert len(trace.segments) == 2
    assert not trace.segments[1].offset_known


def test_out_of_order_records_are_detected_then_sorted_by_timestamp():
    trace = integrate_distance_trace(
        [sample(0, 72), sample(0.5, 72), sample(0.25, 72), sample(1, 72)], lap(1)
    )
    assert trace.coverage["reordered_record_count"] == 1
    assert [point.timestamp for point in trace.segments[0].samples] == sorted(
        point.timestamp for point in trace.segments[0].samples
    )
    assert trace.segments[0].distance_end_m == pytest.approx(20)
    assert trace.status == "partial"


def test_gap_at_threshold_is_integrated_and_over_threshold_splits():
    at_limit = integrate_distance_trace(
        [sample(0, 72), sample(0.5, 72), sample(1, 72)], lap(1)
    )
    over = integrate_distance_trace(
        [sample(0, 72), sample(0.500001, 72), sample(1, 72)], lap(1)
    )
    assert at_limit.coverage["excluded_gap_count"] == 0
    assert at_limit.status == "available"
    assert over.coverage["excluded_gap_count"] == 1
    assert over.coverage["excluded_gap_seconds"] == pytest.approx(0.500001)
    assert len(over.segments) == 2
    assert not over.segments[1].offset_known
    assert MAX_DISTANCE_GAP_SECONDS == 0.5


def test_boundary_extensions_are_reported_but_do_not_create_speed_observations():
    trace = integrate_distance_trace(
        [sample(0.1, 72), sample(0.5, 72), sample(0.9, 72)], lap(1.0)
    )
    assert trace.coverage["initial_boundary_extension_seconds"] == pytest.approx(0.1)
    assert trace.coverage["initial_boundary_extension_metres"] == pytest.approx(2.0)
    assert trace.coverage["final_boundary_extension_seconds"] == pytest.approx(0.1)
    assert trace.coverage["final_boundary_extension_metres"] == pytest.approx(2.0)
    assert len(trace.segments[0].samples) == 3
    assert trace.segments[0].samples[0].timestamp == START + timedelta(seconds=0.1)
    assert trace.coverage["estimated_lap_end_distance_m"] == pytest.approx(20.0)


def test_start_extension_over_limit_makes_trace_unavailable():
    trace = integrate_distance_trace([sample(0.500001, 72), sample(1.0, 72)], lap(1.0))
    assert trace.status == "unavailable"
    assert "anchored" in trace.unavailable_reason


def test_bad_timestamp_or_identity_cannot_anchor_trace():
    bad_time = sample(0, 72)
    bad_time.raw_date = "not-a-date"
    assert integrate_distance_trace([bad_time, sample(0.5, 72)], lap(1)).status == "unavailable"
    mismatch = sample(0, 72, driver_number=4)
    assert integrate_distance_trace([mismatch, sample(0.5, 72)], lap(1)).status == "unavailable"
