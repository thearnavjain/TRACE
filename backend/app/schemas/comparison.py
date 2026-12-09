"""Stable public response for a historical two-driver comparison."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class SessionSummary(BaseModel):
    session_key: str | int
    year: int
    session_name: str
    event: str
    location: str | None
    circuit_name: str | None
    date_start: str | None


class LapSummary(BaseModel):
    lap_number: int
    lap_time_seconds: float
    sector_1_seconds: float
    sector_2_seconds: float
    sector_3_seconds: float
    validity: Literal["unknown"] = "unknown"
    selection_mode: Literal["automatic", "manual"] = "automatic"
    selection_policy: str


class TelemetryPoint(BaseModel):
    timestamp: datetime
    elapsed_seconds: float
    speed_kph: float | None
    throttle_percent: float | None
    brake_percent: float | None
    gear: int | None
    drs_status: int | None
    rpm: int | None


class SpeedSummary(BaseModel):
    minimum_kph: float | None
    maximum_kph: float | None
    mean_kph: float | None
    valid_sample_count: int


class DriverComparison(BaseModel):
    model_config = ConfigDict(title="Driver candidate lap and timestamped telemetry")

    acronym: str
    full_name: str | None
    team_name: str | None
    driver_number: int
    lap: LapSummary
    telemetry: list[TelemetryPoint]
    speed_summary: SpeedSummary


class CircuitPositionPoint(BaseModel):
    """One actual OpenF1 location reading on the comparison elapsed-time axis."""

    timestamp: datetime
    elapsed_seconds: float
    x: float
    y: float


class DriverPositionTrace(BaseModel):
    driver_acronym: str
    samples: list[CircuitPositionPoint]
    unavailable_reason: str | None = None


class CircuitPositionComparison(BaseModel):
    status: Literal["available", "partial", "unavailable"]
    geometry: Literal["reconstructed_recorded_paths"] = "reconstructed_recorded_paths"
    coordinate_unit: str | None = None
    elapsed_time_reference: str = "Each driver's first returned car-data timestamp, matching the velocity-time trace origin."
    sample_age_tolerance_seconds: float
    path_gap_threshold_seconds: float
    driver_a: DriverPositionTrace
    driver_b: DriverPositionTrace
    warnings: list[str] = Field(default_factory=list)


class EstimatedDistancePoint(BaseModel):
    distance_m: float
    driver_a_speed_kph: float
    driver_b_speed_kph: float
    driver_b_minus_driver_a_kph: float


class EstimatedDistanceSegment(BaseModel):
    start_distance_m: float
    end_distance_m: float
    points: list[EstimatedDistancePoint]


class DistanceDriverCoverage(BaseModel):
    status: Literal["available", "partial", "unavailable"]
    unavailable_reason: str | None = None
    raw_sample_count: int
    valid_speed_sample_count: int
    invalid_speed_count: int
    invalid_timestamp_count: int
    duplicate_timestamp_count: int
    duplicate_timestamp_group_count: int
    reordered_record_count: int
    excluded_gap_count: int
    excluded_gap_seconds: float
    zero_distance_interval_count: int
    initial_boundary_extension_seconds: float | None
    initial_boundary_extension_metres: float | None
    final_boundary_extension_seconds: float | None
    final_boundary_extension_metres: float | None
    first_observed_distance_m: float | None
    last_observed_distance_m: float | None
    supported_distance_range_m: tuple[float, float] | None
    estimated_lap_end_distance_m: float | None
    segment_count: int
    later_samples_unknown_cumulative_offset_count: int
    warnings: list[str] = Field(default_factory=list)


class EstimatedDistanceComparison(BaseModel):
    status: Literal["available", "partial", "unavailable"]
    method: Literal["trapezoidal_speed_time"] = "trapezoidal_speed_time"
    coordinate_reference: Literal["openf1_reported_lap_date_start"] = "openf1_reported_lap_date_start"
    distance_unit: Literal["m"] = "m"
    physical_distance_verified: Literal[False] = False
    maximum_gap_seconds: float
    grid_spacing_m: float
    shared_range_m: tuple[float, float] | None
    driver_a_coverage: DistanceDriverCoverage
    driver_b_coverage: DistanceDriverCoverage
    segments: list[EstimatedDistanceSegment] = Field(default_factory=list)
    unavailable_reason: str | None = None
    warnings: list[str] = Field(default_factory=list)


class LapTimeComparison(BaseModel):
    convention: Literal["driver_b_minus_driver_a"] = "driver_b_minus_driver_a"
    delta_seconds: float
    faster_driver: str | Literal["equal"]


class SpeedDifferenceInsight(BaseModel):
    available: bool
    unavailable_reason: str | None = None
    comparison_tolerance_seconds: float
    shared_elapsed_range_seconds: tuple[float, float] | None = None
    driver_a_speed_kph: float | None = None
    driver_b_speed_kph: float | None = None
    driver_b_minus_driver_a_kph: float | None = None
    absolute_difference_kph: float | None = None
    driver_a_elapsed_seconds: float | None = None
    driver_b_elapsed_seconds: float | None = None
    time_separation_seconds: float | None = None
    time_separation_basis: Literal["elapsed_seconds"] = "elapsed_seconds"
    earlier_in_elapsed_time_driver: str | None = None
    later_in_elapsed_time_driver: str | None = None
    driver_a_timestamp: datetime | None = None
    driver_b_timestamp: datetime | None = None


class DataProvenanceSummary(BaseModel):
    provider: Literal["openf1"] = "openf1"
    fetched_at: datetime
    source_freshness: None = None


class ComparisonResponse(BaseModel):
    session: SessionSummary
    driver_a: DriverComparison
    driver_b: DriverComparison
    lap_time_comparison: LapTimeComparison
    speed_difference_insight: SpeedDifferenceInsight
    provenance: DataProvenanceSummary
    warnings: list[str]
    circuit_position: CircuitPositionComparison | None = None
    estimated_distance_comparison: EstimatedDistanceComparison | None = None
