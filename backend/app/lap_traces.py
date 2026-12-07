"""Lap catalogue and lap traces for a session, from OpenF1 (design D5-D7).

This module does the fetching; the logic is in ``lap_catalogue`` (labels), ``lap_samples`` (filter, distance) and
``driving_events`` (braking and throttle points), all pure.

A catalogue costs four OpenF1 requests per session (``/drivers``, ``/laps``, ``/race_control`` and ``/pit``, all
drivers at once; ``/laps`` and ``/pit`` are shared with the track build). All of them go through the shared OpenF1
client, so they are rate-limited and cached like every other OpenF1 request.
"""
from __future__ import annotations

from typing import Any

from . import openf1
from .lap_catalogue import Catalogue, build_catalogue


def session_catalogue(resolved: openf1.OpenF1Session, client: openf1.OpenF1Client | None = None) -> Catalogue:
    """Fetch the session's drivers, laps, race control messages and pit stops and build its catalogue.

    Raises ``openf1.OpenF1Error`` when OpenF1 fails.
    """
    client = client or openf1.default_client()
    drivers = _rows(client.session_get(resolved, "drivers"), "drivers")
    laps = _rows(client.session_get(resolved, "laps"), "laps")
    messages = _rows(client.session_get(resolved, "race_control"), "race_control")
    pits = _rows(client.session_get(resolved, "pit"), "pit")
    return build_catalogue(openf1.session_code(resolved.session_name), drivers, laps, messages, pits)


def _rows(data: Any, endpoint: str) -> list[dict]:
    if not isinstance(data, list):
        raise openf1.OpenF1Error(f"OpenF1 returned an unexpected {endpoint} response.")
    return data
