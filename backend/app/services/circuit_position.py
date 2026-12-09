"""Validation and time matching for optional OpenF1 circuit-position traces.

OpenF1 location coordinates are approximate and have no documented physical
unit. We return the recorded X/Y path as-is and never infer distance or layout.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Sequence

from app.models.historical import LocationSample
from app.schemas.comparison import CircuitPositionPoint, DriverPositionTrace


# Live historical samples inspected for VER/NOR at Silverstone had median
# intervals of 0.259 s and 0.241 s. 0.20 s permits a nearby sample while
# refusing to use a point several sample periods away. Larger path gaps are
# left as separate SVG segments by the frontend.
POSITION_SAMPLE_AGE_TOLERANCE_SECONDS = 0.20
POSITION_PATH_GAP_THRESHOLD_SECONDS = 0.50


def _parse_timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


def normalize_position_trace(
    samples: Sequence[LocationSample],
    *,
    session_key: str | int,
    driver_number: int,
    driver_acronym: str,
    elapsed_origin: datetime,
    window_start: datetime,
    window_end: datetime,
) -> tuple[DriverPositionTrace, list[str]]:
    """Return sorted, deduplicated actual points relative to the VT time origin.

    Malformed measurements are omitted with a warning. An identity mismatch
    invalidates the whole trace so data from another driver/session is never
    silently combined with the requested path.
    """
    warnings: list[str] = []
    parsed: list[tuple[datetime, float, float]] = []
    start_utc = window_start.astimezone(timezone.utc)
    end_utc = window_end.astimezone(timezone.utc)
    origin_utc = elapsed_origin.astimezone(timezone.utc)

    for sample in samples:
        if (
            sample.session_key is None
            or str(sample.session_key) != str(session_key)
            or sample.driver_number != driver_number
        ):
            return DriverPositionTrace(
                driver_acronym=driver_acronym,
                samples=[],
                unavailable_reason="OpenF1 returned a location record for a different session or driver.",
            ), [f"Location identity validation failed for {driver_acronym}; its position trace was omitted."]

        stamp = _parse_timestamp(sample.raw_date)
        if stamp is None:
            warnings.append("A location sample with an invalid or timezone-naive timestamp was omitted.")
            continue
        if not (start_utc <= stamp <= end_utc):
            warnings.append("A location sample outside the selected candidate-lap time window was omitted.")
            continue
        if (
            sample.x is None or sample.y is None
            or not math.isfinite(sample.x) or not math.isfinite(sample.y)
        ):
            warnings.append("A location sample without finite X/Y coordinates was omitted.")
            continue
        parsed.append((stamp, sample.x, sample.y))

    parsed.sort(key=lambda item: item[0])
    unique: list[tuple[datetime, float, float]] = []
    for item in parsed:
        if unique and item[0] == unique[-1][0]:
            warnings.append("Duplicate location timestamps were reduced to one recorded sample.")
            continue
        unique.append(item)

    points = [
        CircuitPositionPoint(
            timestamp=stamp,
            elapsed_seconds=(stamp - origin_utc).total_seconds(),
            x=x,
            y=y,
        )
        for stamp, x, y in unique
    ]
    reason = None if points else "No usable X/Y position samples were returned for this candidate lap."
    return DriverPositionTrace(
        driver_acronym=driver_acronym,
        samples=points,
        unavailable_reason=reason,
    ), warnings
