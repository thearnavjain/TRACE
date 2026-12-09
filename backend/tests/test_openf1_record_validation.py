"""Offline tests for rejecting malformed or misidentified OpenF1 records."""

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.compare import get_provider
from app.main import app
from app.services.openf1_historical import (
    HistoricalDataResponseError,
    OpenF1HistoricalData,
)


def provider_for(response_body):
    return OpenF1HistoricalData(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json=response_body)
        ),
        min_request_interval=0,
    )


def test_provider_record_with_wrong_field_type_is_rejected():
    with provider_for([{"meeting_key": 7, "year": "not-a-year"}]) as provider:
        with pytest.raises(HistoricalDataResponseError, match="year is not an integer"):
            provider.get_meetings(2024)


@pytest.mark.parametrize("record", [
    {"year": 2024, "session_name": "Qualifying"},
    {"session_key": True, "year": 2024, "session_name": "Qualifying"},
])
def test_session_records_require_typed_session_identifiers(record):
    with provider_for([record]) as provider:
        with pytest.raises(HistoricalDataResponseError):
            provider.find_sessions(year=2024)


def test_malformed_row_mixed_with_valid_provider_rows_is_rejected_atomically():
    body = [
        {"session_key": 9554, "year": 2024, "session_name": "Qualifying"},
        {"year": 2024, "session_name": "Race"},
    ]
    with provider_for(body) as provider:
        with pytest.raises(HistoricalDataResponseError, match="session_key"):
            provider.find_sessions(year=2024)


def test_provider_filter_mismatch_is_rejected():
    record = {"session_key": 9999, "driver_number": 1, "name_acronym": "VER"}
    with provider_for([record]) as provider:
        with pytest.raises(HistoricalDataResponseError, match="requested filter"):
            provider.get_drivers(9554)


def test_valid_empty_response_remains_a_valid_empty_result():
    with provider_for([]) as provider:
        assert provider.get_meetings(2024) == []


@pytest.mark.parametrize("record", [
    {"session_key": 9554, "driver_number": 1, "speed": 200},
    {"session_key": 9554, "driver_number": 1, "date": "2024-07-06T15:09:00Z", "speed": "fast"},
    {"session_key": 9554, "driver_number": 1, "date": "not-a-timestamp", "speed": 200},
])
def test_malformed_car_data_record_is_rejected(record):
    with provider_for([record]) as provider:
        with pytest.raises(HistoricalDataResponseError):
            provider.get_car_data(
                9554, 1,
                date_start="2024-07-06T15:08:00+00:00",
                date_end="2024-07-06T15:10:00+00:00",
            )


def test_car_data_identity_is_checked_and_optional_readings_stay_missing():
    start = "2024-07-06T15:08:00+00:00"
    end = "2024-07-06T15:10:00+00:00"
    wrong_identity = {
        "session_key": 9554, "driver_number": 4,
        "date": "2024-07-06T15:09:00Z", "speed": 200,
    }
    with provider_for([wrong_identity]) as provider:
        with pytest.raises(HistoricalDataResponseError, match="driver_number"):
            provider.get_car_data(9554, 1, date_start=start, date_end=end)

    partial = {
        "session_key": 9554, "driver_number": 1,
        "date": "2024-07-06T15:09:00Z",
    }
    with provider_for([partial]) as provider:
        samples = provider.get_car_data(9554, 1, date_start=start, date_end=end)
    assert len(samples) == 1
    assert samples[0].speed_kph is None
    assert samples[0].throttle_percent is None


@pytest.mark.parametrize("record", [
    {"session_key": 9554, "driver_number": 1, "x": 1, "y": 2},
    {"session_key": 9554, "date": "2024-07-06T15:09:00Z", "x": 1, "y": 2},
    {"session_key": 9554, "driver_number": 1, "date": "not-a-timestamp", "x": 1, "y": 2},
    {"session_key": 9554, "driver_number": 1, "date": "2024-07-06T15:09:00Z", "x": "left", "y": 2},
])
def test_malformed_location_records_are_rejected(record):
    with provider_for([record]) as provider:
        with pytest.raises(HistoricalDataResponseError):
            provider.get_location(
                9554, 1,
                date_start="2024-07-06T15:08:00+00:00",
                date_end="2024-07-06T15:10:00+00:00",
            )


def test_location_can_be_validly_empty_or_omit_optional_coordinates():
    with provider_for([]) as provider:
        assert provider.get_location(
            9554, 1,
            date_start="2024-07-06T15:08:00+00:00",
            date_end="2024-07-06T15:10:00+00:00",
        ) == []

    partial = [{
        "session_key": 9554, "driver_number": 1,
        "date": "2024-07-06T15:09:00Z",
    }]
    with provider_for(partial) as provider:
        samples = provider.get_location(
            9554, 1,
            date_start="2024-07-06T15:08:00+00:00",
            date_end="2024-07-06T15:10:00+00:00",
        )
    assert len(samples) == 1
    assert samples[0].x is None and samples[0].y is None


def test_malformed_discovery_rows_return_provider_error_not_empty_success():
    provider = provider_for([{"year": 2024}])
    app.dependency_overrides[get_provider] = lambda: provider
    try:
        response = TestClient(app).get("/api/sessions", params={"year": 2024})
    finally:
        app.dependency_overrides.clear()
        provider.close()

    assert response.status_code == 502
    assert response.json()["detail"]["code"] == "provider_response_invalid"
