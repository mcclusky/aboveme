#!/usr/bin/env python3
"""Unit tests for the Flyover Phase 0 reference engine and shared datasets."""

import json
import unittest
from pathlib import Path

from flyover_cli import (
    AircraftResolver,
    FlyoverConfig,
    OverheadEngine,
    SHARED_DIR,
    render_card,
)


class TestSharedDatasets(unittest.TestCase):
    def test_icao_types_schema_valid(self) -> None:
        with (SHARED_DIR / "icao_types.json").open("r", encoding="utf-8") as f:
            doc = json.load(f)
        valid_categories = set(doc["_meta"]["categories"])
        types = doc["types"]
        self.assertGreaterEqual(len(types), 150)
        for code, entry in types.items():
            self.assertEqual(code, code.upper(), f"Type code must be uppercase: {code}")
            self.assertTrue(entry.get("name"), f"Missing name for {code}")
            self.assertIn(entry.get("category"), valid_categories, f"Invalid category for {code}")

    def test_airlines_schema_valid(self) -> None:
        with (SHARED_DIR / "airlines.json").open("r", encoding="utf-8") as f:
            doc = json.load(f)
        airlines = doc["airlines"]
        self.assertGreaterEqual(len(airlines), 80)
        for code, name in airlines.items():
            self.assertEqual(code, code.upper())
            self.assertTrue(name.strip())


class TestOverheadEngineFixtures(unittest.TestCase):
    def setUp(self) -> None:
        fixture_path = SHARED_DIR / "fixtures" / "overhead_scenarios.json"
        with fixture_path.open("r", encoding="utf-8") as f:
            self.fixture = json.load(f)
        obs = self.fixture["_meta"]["observer"]
        cfg = self.fixture["_meta"]["defaultConfig"]
        self.config = FlyoverConfig(
            latitude=obs["latitude"],
            longitude=obs["longitude"],
            elevation_feet=obs["elevationFeet"],
            radius_km=cfg["radiusKm"],
            max_altitude_feet=cfg["maxAltitudeFeet"],
            exclude_ground_traffic=cfg["excludeGroundTraffic"],
            max_seen_pos_seconds=cfg["maxSeenPosSeconds"],
        )
        self.resolver = AircraftResolver()
        self.engine = OverheadEngine(self.config, self.resolver)

    def test_fixture_filtering_and_ranking(self) -> None:
        active, excluded = self.engine.evaluate_payload(
            self.fixture["payload"], apply_hysteresis=False
        )
        expected = self.fixture["expected"]

        actual_order = [a.hex_id for a in active]
        self.assertEqual(actual_order, expected["includedHexOrder"])

        for hex_id, reason in expected["excludedHexes"].items():
            self.assertEqual(excluded.get(hex_id), reason, f"Wrong exclusion for {hex_id}")

        by_hex = {a.hex_id: a for a in active}
        for hex_id, title in expected["expectedTitles"].items():
            self.assertEqual(by_hex[hex_id].display_title, title)
        for hex_id, op in expected["expectedOperators"].items():
            self.assertEqual(by_hex[hex_id].operator_name, op)

        # Military flag detection from dbFlags & 1 and icao_types.json
        self.assertTrue(by_hex["ae0008"].is_military)
        self.assertFalse(by_hex["a10001"].is_military)

    def test_hysteresis_prevents_single_poll_dropout(self) -> None:
        active1, _ = self.engine.evaluate_payload(self.fixture["payload"], apply_hysteresis=True)
        self.assertEqual(len(active1), 5)

        # Next poll temporarily drops all packets (empty payload)
        active2, _ = self.engine.evaluate_payload({"ac": []}, apply_hysteresis=True)
        self.assertEqual(len(active2), 5, "Should hold aircraft across 1 missed poll")

        # Second consecutive empty poll clears them
        active3, _ = self.engine.evaluate_payload({"ac": []}, apply_hysteresis=True)
        self.assertEqual(len(active3), 0, "Should clear aircraft after 2 missed polls")

    def test_density_rendering_modes(self) -> None:
        active, _ = self.engine.evaluate_payload(self.fixture["payload"], apply_hysteresis=False)

        self.config.density = "minimal"
        minimal = render_card(active, self.config)
        self.assertEqual(len(minimal.splitlines()), 1)
        self.assertIn("Airbus H135 Helicopter", minimal)
        self.assertIn("1,150 ft", minimal)

        self.config.density = "standard"
        standard = render_card(active, self.config)
        self.assertEqual(len(standard.splitlines()), 2)
        self.assertIn("REACH Air Medical Services", standard)

        self.config.density = "detailed"
        detailed = render_card(active, self.config)
        self.assertEqual(len(detailed.splitlines()), 3)
        self.assertIn("EC35", detailed)
        self.assertIn("112 kt", detailed)


if __name__ == "__main__":
    unittest.main()
