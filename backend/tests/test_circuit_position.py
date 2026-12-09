from datetime import datetime, timezone

from app.models.historical import DataProvenance, LocationSample
from app.services.circuit_position import normalize_position_trace


def location(date, x, y, *, session=9554, driver=1):
    return LocationSample(
        raw_date=date,
        session_key=session,
        meeting_key=1240,
        driver_number=driver,
        x=x,
        y=y,
        z=None,
        coordinate_unit=None,
        provenance=DataProvenance("openf1", "/location", driver),
    )


ORIGIN = datetime.fromisoformat("2024-07-06T15:00:00+00:00")
START = datetime.fromisoformat("2024-07-06T15:00:00+00:00")
END = datetime.fromisoformat("2024-07-06T15:01:00+00:00")


def test_positions_are_sorted_and_timestamp_deduplicated_with_elapsed_origin():
    trace, warnings = normalize_position_trace(
        [
            location("2024-07-06T15:00:00.500000+00:00", 2, 3),
            location("2024-07-06T15:00:00.250000+00:00", 1, 2),
            location("2024-07-06T15:00:00.250000+00:00", 9, 9),
        ],
        session_key=9554,
        driver_number=1,
        driver_acronym="VER",
        elapsed_origin=ORIGIN,
        window_start=START,
        window_end=END,
    )
    assert [point.elapsed_seconds for point in trace.samples] == [0.25, 0.5]
    assert [point.x for point in trace.samples] == [1, 2]
    assert any("Duplicate" in warning for warning in warnings)


def test_bad_timestamp_and_missing_or_nonfinite_coordinates_are_omitted():
    trace, warnings = normalize_position_trace(
        [
            location("not-a-time", 1, 1),
            location("2024-07-06T15:00:00.1+00:00", None, 2),
            location("2024-07-06T15:00:00.2+00:00", float("inf"), 2),
            location("2024-07-06T15:00:00.3+00:00", 3, 4),
        ],
        session_key=9554,
        driver_number=1,
        driver_acronym="VER",
        elapsed_origin=ORIGIN,
        window_start=START,
        window_end=END,
    )
    assert len(trace.samples) == 1
    assert (trace.samples[0].x, trace.samples[0].y) == (3, 4)
    assert len(warnings) == 3


def test_samples_outside_selected_window_are_not_used():
    trace, warnings = normalize_position_trace(
        [location("2024-07-06T14:59:59+00:00", 1, 1)],
        session_key=9554,
        driver_number=1,
        driver_acronym="VER",
        elapsed_origin=ORIGIN,
        window_start=START,
        window_end=END,
    )
    assert trace.samples == []
    assert trace.unavailable_reason
    assert any("outside" in warning for warning in warnings)


def test_identity_mismatch_invalidates_the_whole_trace():
    trace, warnings = normalize_position_trace(
        [
            location("2024-07-06T15:00:00.1+00:00", 1, 1),
            location("2024-07-06T15:00:00.2+00:00", 2, 2, driver=4),
        ],
        session_key=9554,
        driver_number=1,
        driver_acronym="VER",
        elapsed_origin=ORIGIN,
        window_start=START,
        window_end=END,
    )
    assert trace.samples == []
    assert "different session or driver" in trace.unavailable_reason
    assert warnings


def test_genuinely_empty_location_response_is_explicitly_unavailable():
    trace, warnings = normalize_position_trace(
        [],
        session_key=9554,
        driver_number=1,
        driver_acronym="VER",
        elapsed_origin=ORIGIN,
        window_start=START,
        window_end=END,
    )
    assert not trace.samples
    assert trace.unavailable_reason == "No usable X/Y position samples were returned for this candidate lap."
    assert warnings == []
