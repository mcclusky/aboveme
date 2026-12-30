#!/usr/bin/env python3
"""
Flyover Phase 0 CLI & Reference Engine

Validates live ADS-B data (adsb.fi v3 / adsb.lol v2), bundled ICAO aircraft
type & airline lookup tables, overhead filtering, 3D slant-range audibility
ranking, hysteresis hold, and plain-English card formatting.

Zero external dependencies (Python 3.9+ standard library only).
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
SHARED_DIR = REPO_ROOT / "shared"

EARTH_RADIUS_M = 6_371_000.0
FEET_TO_METERS = 0.3048
KM_PER_NM = 1.852
MILES_PER_METER = 0.000621371
USER_AGENT = "FlyoverCLI/0.1 (personal overhead aircraft widget)"

CATEGORY_ICONS = {
    "helicopter": "🚁",
    "commercialJet": "✈️ ",
    "regionalTurboprop": "🛩️ ",
    "businessJet": "✈️ ",
    "lightProp": "🛩️ ",
    "military": "🎖️ ",
    "gliderOrBalloon": "🎈",
    "uav": "🛸",
    "unknown": "✈️ ",
}

EMITTER_CATEGORY_FALLBACK: Dict[str, Tuple[str, str]] = {
    "A1": ("Light Airplane", "lightProp"),
    "A2": ("Small Commercial / Regional Plane", "regionalTurboprop"),
    "A3": ("Commercial Jet", "commercialJet"),
    "A4": ("Large Commercial Jet", "commercialJet"),
    "A5": ("Heavy Commercial Jet", "commercialJet"),
    "A6": ("High-Performance Jet", "military"),
    "A7": ("Helicopter", "helicopter"),
    "B1": ("Glider / Sailplane", "gliderOrBalloon"),
    "B2": ("Balloon / Airship", "gliderOrBalloon"),
    "B3": ("Skydiver / Parachutist", "gliderOrBalloon"),
    "B4": ("Ultralight Aircraft", "lightProp"),
    "B6": ("Drone / UAV", "uav"),
    "B7": ("Space Vehicle", "unknown"),
}

LEGAL_SUFFIX_RE = re.compile(
    r",?\s*\b(INC\.?|LLC\.?|L\.L\.C\.?|CORP\.?|CORPORATION|LTD\.?|CO\.?|PLC|LP|TRUSTEE)\b\.?$",
    re.IGNORECASE,
)

# Short acronyms that should stay uppercase during title normalization.
KEEP_UPPER = {
    "REACH", "LAPD", "NYPD", "USAF", "USN", "USCG", "USMC", "NASA", "NOAA",
    "FBI", "DHS", "CBP", "CHP", "EMS", "VIP", "KLM", "UPS",
    "DHL", "JSX", "MD", "RV", "SR", "PA", "EC", "AS", "AW", "UH", "MH",
    "CH", "AH", "KC", "HC", "RQ", "MQ", "FA", "BA", "CRJ", "ERJ", "ATR",
    "TBM", "PC", "CJ", "XL", "XLS", "MAX", "ER", "LR", "II", "III", "IV",
}


@dataclass
class FlyoverConfig:
    latitude: float
    longitude: float
    elevation_feet: int = 0
    radius_km: float = 3.0
    max_altitude_feet: int = 15_000
    exclude_ground_traffic: bool = True
    max_seen_pos_seconds: float = 30.0
    hysteresis_radius_multiplier: float = 1.15
    hysteresis_missed_polls: int = 2
    round_decimals: int = 2
    units: str = "imperial"  # imperial | metric
    density: str = "standard"  # minimal | standard | detailed


@dataclass
class OverheadAircraft:
    hex_id: str
    display_title: str
    category: str
    is_military: bool
    callsign: Optional[str]
    registration: Optional[str]
    type_code: Optional[str]
    operator_name: Optional[str]
    route: Optional[str]
    altitude_feet: Optional[int]
    vertical_rate_fpm: Optional[int]
    ground_speed_knots: Optional[int]
    track_degrees: Optional[float]
    distance_meters: float
    slant_range_meters: float
    bearing_degrees: float
    audibility_score: float
    is_approaching: bool
    squawk: Optional[str]
    seen_pos_seconds: float


@dataclass
class TrackedState:
    aircraft: OverheadAircraft
    missed_polls: int = 0


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    )
    return 2.0 * EARTH_RADIUS_M * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def bearing_degrees(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dlambda = math.radians(lon2 - lon1)
    y = math.sin(dlambda) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(dlambda)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def compass_direction(deg: float) -> str:
    dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
    idx = int(((deg + 22.5) % 360.0) // 45.0)
    return dirs[idx]


def angular_diff_degrees(a: float, b: float) -> float:
    diff = abs((a - b + 180.0) % 360.0 - 180.0)
    return diff


def normalize_token(token: str) -> str:
    if not token:
        return token
    stripped = token.strip()
    upper = stripped.upper()
    # Keep short alphanumerics with digits or hyphens like RV-9A, M-20, 737-800, H135
    if any(ch.isdigit() for ch in stripped):
        return upper
    if upper in KEEP_UPPER:
        return upper
    if "'" in stripped:
        parts = stripped.split("'")
        return parts[0].capitalize() + "'" + parts[1].lower()
    if "-" in stripped:
        return "-".join(normalize_token(p) for p in stripped.split("-"))
    return stripped.capitalize()


def clean_human_text(raw: str, strip_legal_suffix: bool = False) -> str:
    text = " ".join(raw.strip().split())
    if strip_legal_suffix:
        while True:
            updated = LEGAL_SUFFIX_RE.sub("", text).strip(" ,")
            if updated == text:
                break
            text = updated
    if not text:
        return ""
    # Only re-case if mostly uppercase (common in FAA/readsb registries)
    alpha_chars = [c for c in text if c.isalpha()]
    if alpha_chars and sum(1 for c in alpha_chars if c.isupper()) / len(alpha_chars) > 0.7:
        return " ".join(normalize_token(tok) for tok in text.split(" "))
    return text


class AircraftResolver:
    def __init__(self, shared_dir: Path = SHARED_DIR) -> None:
        with (shared_dir / "icao_types.json").open("r", encoding="utf-8") as f:
            self.icao_types: Dict[str, Dict[str, Any]] = json.load(f)["types"]
        with (shared_dir / "airlines.json").open("r", encoding="utf-8") as f:
            self.airlines: Dict[str, str] = json.load(f)["airlines"]

    def resolve_type_and_category(
        self, raw: Dict[str, Any]
    ) -> Tuple[str, str, bool]:
        type_code = str(raw.get("t") or "").strip().upper()
        emitter = str(raw.get("category") or "").strip().upper()
        desc = str(raw.get("desc") or "").strip()
        db_flags = int(raw.get("dbFlags") or 0)
        is_military = bool(db_flags & 1)

        if type_code and type_code in self.icao_types:
            entry = self.icao_types[type_code]
            cat = entry["category"]
            is_military = is_military or bool(entry.get("military", False))
            return entry["name"], cat, is_military

        # Fallback to emitter category + cleaned API desc if present
        fallback_label, fallback_cat = EMITTER_CATEGORY_FALLBACK.get(
            emitter, ("Unidentified Aircraft", "unknown")
        )
        if is_military and fallback_cat not in ("helicopter", "uav"):
            fallback_cat = "military"

        if desc:
            cleaned_desc = clean_human_text(desc, strip_legal_suffix=False)
            if fallback_cat == "helicopter" and "helicopter" not in cleaned_desc.lower():
                cleaned_desc = f"{cleaned_desc} Helicopter"
            return cleaned_desc, fallback_cat, is_military

        return fallback_label, fallback_cat, is_military

    def resolve_operator(
        self, raw: Dict[str, Any], callsign: Optional[str]
    ) -> Optional[str]:
        # 1. Check 3-letter ICAO airline prefix on callsign (e.g. ASA412 -> Alaska Airlines)
        if callsign and len(callsign) >= 4:
            prefix3 = callsign[:3].upper()
            if prefix3.isalpha() and callsign[3].isdigit() and prefix3 in self.airlines:
                return self.airlines[prefix3]
            prefix4 = callsign[:4].upper()
            if prefix4 in self.airlines:
                return self.airlines[prefix4]

        # 2. Fall back to registry owner/operator from adsb.fi (`ownOp`)
        own_op = str(raw.get("ownOp") or "").strip()
        if own_op and own_op.upper() not in ("PRIVATE", "PRIVATE OWNER", "UNKNOWN"):
            cleaned = clean_human_text(own_op, strip_legal_suffix=True)
            if cleaned:
                return cleaned
        return None


class RouteEnricher:
    """Optional on-demand route lookup via adsbdb.com with in-memory cache."""

    def __init__(self, enabled: bool = False) -> None:
        self.enabled = enabled
        self._cache: Dict[str, Optional[str]] = {}

    def lookup_route(self, callsign: Optional[str]) -> Optional[str]:
        if not self.enabled or not callsign:
            return None
        cs = callsign.strip().upper()
        # Only query scheduled/airline-like callsigns (3 letters + digits)
        if not re.match(r"^[A-Z]{3}\d+[A-Z]?$", cs):
            return None
        if cs in self._cache:
            return self._cache[cs]

        url = f"https://api.adsbdb.com/v0/callsign/{cs}"
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=4.0) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            route = data.get("response", {}).get("flightroute")
            if isinstance(route, dict):
                orig = (route.get("origin") or {}).get("iata_code") or (route.get("origin") or {}).get("icao_code")
                dest = (route.get("destination") or {}).get("iata_code") or (route.get("destination") or {}).get("icao_code")
                if orig and dest:
                    result = f"{orig} → {dest}"
                    self._cache[cs] = result
                    return result
        except Exception:
            pass

        self._cache[cs] = None
        return None


class OverheadEngine:
    def __init__(
        self,
        config: FlyoverConfig,
        resolver: AircraftResolver,
        route_enricher: Optional[RouteEnricher] = None,
    ) -> None:
        self.config = config
        self.resolver = resolver
        self.route_enricher = route_enricher or RouteEnricher(enabled=False)
        self._tracked: Dict[str, TrackedState] = {}

    def evaluate_payload(
        self, payload: Dict[str, Any], apply_hysteresis: bool = True
    ) -> Tuple[List[OverheadAircraft], Dict[str, str]]:
        """
        Process a raw readsb/adsb.fi/adsb.lol JSON payload.
        Returns (sorted_overhead_aircraft, excluded_reasons_by_hex).
        """
        raw_list = payload.get("ac") or payload.get("aircraft") or []
        excluded: Dict[str, str] = {}
        current_by_hex: Dict[str, OverheadAircraft] = {}

        for raw in raw_list:
            hex_id = str(raw.get("hex") or "").strip().lower()
            if not hex_id:
                continue

            lat = raw.get("lat")
            lon = raw.get("lon")
            if lat is None or lon is None:
                excluded[hex_id] = "missing_position"
                continue

            seen_pos = float(raw.get("seen_pos", raw.get("seen", 0.0)))
            if seen_pos > self.config.max_seen_pos_seconds:
                excluded[hex_id] = "stale_position"
                continue

            # Ground & altitude check
            alt_baro = raw.get("alt_baro")
            if alt_baro == "ground":
                if self.config.exclude_ground_traffic:
                    excluded[hex_id] = "on_ground"
                    continue
                alt_feet: Optional[int] = self.config.elevation_feet
            elif isinstance(alt_baro, (int, float)):
                alt_feet = int(round(alt_baro))
            elif isinstance(raw.get("alt_geom"), (int, float)):
                alt_feet = int(round(raw["alt_geom"]))
            else:
                alt_feet = None

            if alt_feet is not None:
                if self.config.exclude_ground_traffic and alt_feet < self.config.elevation_feet + 150:
                    excluded[hex_id] = "on_ground"
                    continue
                if self.config.max_altitude_feet > 0 and alt_feet > self.config.max_altitude_feet:
                    excluded[hex_id] = "above_max_altitude"
                    continue

            horiz_m = haversine_meters(
                self.config.latitude, self.config.longitude, float(lat), float(lon)
            )
            max_radius_m = self.config.radius_km * 1000.0
            if apply_hysteresis and hex_id in self._tracked:
                effective_radius_m = max_radius_m * self.config.hysteresis_radius_multiplier
            else:
                effective_radius_m = max_radius_m

            if horiz_m > effective_radius_m:
                excluded[hex_id] = "outside_radius"
                continue

            agl_feet = max(0, (alt_feet - self.config.elevation_feet)) if alt_feet is not None else 3000
            agl_m = agl_feet * FEET_TO_METERS
            slant_m = math.sqrt(horiz_m ** 2 + agl_m ** 2)

            brg_to_aircraft = bearing_degrees(
                self.config.latitude, self.config.longitude, float(lat), float(lon)
            )
            brg_to_observer = (brg_to_aircraft + 180.0) % 360.0

            track_val = raw.get("track", raw.get("true_heading"))
            track_deg = float(track_val) if isinstance(track_val, (int, float)) else None
            is_approaching = (
                track_deg is not None
                and angular_diff_degrees(track_deg, brg_to_observer) <= 60.0
            )

            callsign_raw = str(raw.get("flight") or "").strip()
            callsign = callsign_raw or None
            reg = str(raw.get("r") or "").strip() or None
            type_code = str(raw.get("t") or "").strip().upper() or None

            title, category, is_military = self.resolver.resolve_type_and_category(raw)
            operator = self.resolver.resolve_operator(raw, callsign)

            # Audibility priority score (lower = higher priority)
            score = slant_m
            if category == "helicopter":
                score *= 0.70
            if agl_feet < 3000:
                score *= 0.80
            if is_approaching:
                score *= 0.90

            vrate_raw = raw.get("baro_rate")
            if vrate_raw is None:
                vrate_raw = raw.get("geom_rate")
            vrate = int(round(vrate_raw)) if isinstance(vrate_raw, (int, float)) else None

            gs_raw = raw.get("gs")
            gs_knots = int(round(gs_raw)) if isinstance(gs_raw, (int, float)) else None

            route = self.route_enricher.lookup_route(callsign)

            aircraft = OverheadAircraft(
                hex_id=hex_id,
                display_title=title,
                category=category,
                is_military=is_military,
                callsign=callsign,
                registration=reg,
                type_code=type_code,
                operator_name=operator,
                route=route,
                altitude_feet=alt_feet,
                vertical_rate_fpm=vrate,
                ground_speed_knots=gs_knots,
                track_degrees=track_deg,
                distance_meters=horiz_m,
                slant_range_meters=slant_m,
                bearing_degrees=brg_to_aircraft,
                audibility_score=score,
                is_approaching=is_approaching,
                squawk=str(raw.get("squawk") or "").strip() or None,
                seen_pos_seconds=seen_pos,
            )
            current_by_hex[hex_id] = aircraft

        if apply_hysteresis:
            next_tracked: Dict[str, TrackedState] = {}
            for hex_id, ac in current_by_hex.items():
                next_tracked[hex_id] = TrackedState(aircraft=ac, missed_polls=0)
            for hex_id, state in self._tracked.items():
                if hex_id not in current_by_hex:
                    # Drop immediately if explicitly outside hysteresis radius or on ground
                    if excluded.get(hex_id) in ("outside_radius", "on_ground", "above_max_altitude"):
                        continue
                    missed = state.missed_polls + 1
                    if missed < self.config.hysteresis_missed_polls:
                        next_tracked[hex_id] = TrackedState(
                            aircraft=state.aircraft, missed_polls=missed
                        )
            self._tracked = next_tracked
            active = [s.aircraft for s in self._tracked.values()]
        else:
            active = list(current_by_hex.values())

        active.sort(key=lambda a: (a.audibility_score, a.hex_id))
        return active, excluded


def fetch_adsb_payload(
    lat: float,
    lon: float,
    radius_km: float,
    provider: str = "adsb.fi",
    round_decimals: int = 2,
) -> Tuple[Dict[str, Any], str]:
    """
    Fetch live ADS-B data using privacy-rounded coordinates.
    Note: Phase 0 validation confirmed both adsb.fi v3 and adsb.lol v2 accept
    distance in nautical miles, so we convert radius_km -> nm (+ buffer for
    coordinate rounding) and apply exact Haversine filtering client-side.
    """
    q_lat = round(lat, round_decimals)
    q_lon = round(lon, round_decimals)
    # Add ~1.5 km buffer to cover 2-decimal coordinate rounding (~1.1 km)
    buffer_km = 1.5 if round_decimals <= 2 else 0.5
    query_nm = max(1, int(math.ceil((radius_km + buffer_km) / KM_PER_NM)))

    providers = [provider]
    if provider == "adsb.fi":
        providers.append("adsb.lol")
    elif provider == "adsb.lol":
        providers.append("adsb.fi")

    last_err: Optional[Exception] = None
    for p in providers:
        if p == "adsb.fi":
            url = f"https://opendata.adsb.fi/api/v3/lat/{q_lat}/lon/{q_lon}/dist/{query_nm}"
        elif p == "adsb.lol":
            url = f"https://api.adsb.lol/v2/point/{q_lat}/{q_lon}/{query_nm}"
        else:
            raise ValueError(f"Unsupported provider: {p}")

        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=8.0) as resp:
                return json.loads(resp.read().decode("utf-8")), p
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError) as err:
            last_err = err
            continue

    raise RuntimeError(f"All ADS-B providers failed. Last error: {last_err}")


def format_distance(meters: float, units: str) -> str:
    if units == "metric":
        return f"{meters / 1000.0:.1f} km"
    return f"{meters * MILES_PER_METER:.1f} mi"


def format_altitude(alt_feet: Optional[int], units: str) -> str:
    if alt_feet is None:
        return "Alt unknown"
    if units == "metric":
        alt_m = int(round(alt_feet * FEET_TO_METERS))
        return f"{alt_m:,} m"
    return f"{alt_feet:,} ft"


def format_trend(vrate_fpm: Optional[int]) -> str:
    if vrate_fpm is None:
        return ""
    if vrate_fpm >= 250:
        return " ↗"
    if vrate_fpm <= -250:
        return " ↘"
    return ""


def render_card(
    aircraft_list: List[OverheadAircraft], config: FlyoverConfig
) -> str:
    if not aircraft_list:
        return "  [Sky clear — no aircraft within geofence]"

    primary = aircraft_list[0]
    icon = CATEGORY_ICONS.get(primary.category, "✈️ ")
    alt_str = f"{format_altitude(primary.altitude_feet, config.units)}{format_trend(primary.vertical_rate_fpm)}"
    dist_str = f"{format_distance(primary.distance_meters, config.units)} {compass_direction(primary.bearing_degrees)}"
    extra_badge = f" (+{len(aircraft_list) - 1} nearby)" if len(aircraft_list) > 1 else ""

    if config.density == "minimal":
        return f"  {icon} {primary.display_title} · {alt_str}{extra_badge}"

    line1_parts = [primary.display_title]
    if primary.is_military and "military" not in primary.display_title.lower():
        line1_parts.append("[Military]")
    line1 = f"  {icon} {' '.join(line1_parts)}{extra_badge}   ({dist_str})"

    line2_parts: List[str] = []
    if primary.operator_name:
        line2_parts.append(primary.operator_name)
    if primary.route:
        line2_parts.append(primary.route)
    line2_parts.append(alt_str)
    if primary.track_degrees is not None:
        line2_parts.append(f"Heading {compass_direction(primary.track_degrees)}")
    line2 = f"      {' · '.join(line2_parts)}"

    if config.density == "standard":
        return f"{line1}\n{line2}"

    # Detailed density
    line3_parts: List[str] = []
    if primary.callsign:
        line3_parts.append(f"Callsign {primary.callsign}")
    if primary.registration and primary.registration != primary.callsign:
        line3_parts.append(f"Reg {primary.registration}")
    if primary.type_code:
        line3_parts.append(f"Type {primary.type_code}")
    if primary.ground_speed_knots is not None:
        if config.units == "metric":
            kmh = int(round(primary.ground_speed_knots * KM_PER_NM))
            line3_parts.append(f"{kmh} km/h")
        else:
            line3_parts.append(f"{primary.ground_speed_knots} kt")
    if primary.squawk:
        line3_parts.append(f"Squawk {primary.squawk}")
    line3 = f"      {' · '.join(line3_parts)}"
    return f"{line1}\n{line2}\n{line3}"


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Flyover Phase 0 CLI — detect and describe overhead aircraft."
    )
    parser.add_argument("--lat", type=float, default=33.94, help="Observer latitude (default: 33.94 LAX)")
    parser.add_argument("--lon", type=float, default=-118.40, help="Observer longitude (default: -118.40 LAX)")
    parser.add_argument("--elevation-ft", type=int, default=0, help="Observer elevation in feet")
    parser.add_argument("--radius-km", type=float, default=3.0, help="Overhead geofence radius in km (default: 3.0)")
    parser.add_argument("--max-alt", type=int, default=15_000, help="Max altitude ceiling in feet (0 = unlimited)")
    parser.add_argument("--include-ground", action="store_true", help="Include ground traffic")
    parser.add_argument("--provider", choices=["adsb.fi", "adsb.lol"], default="adsb.fi")
    parser.add_argument("--units", choices=["imperial", "metric"], default="imperial")
    parser.add_argument("--density", choices=["minimal", "standard", "detailed"], default="standard")
    parser.add_argument("--enrich-routes", action="store_true", help="Enable cached adsbdb.com route lookup")
    parser.add_argument("--interval", type=int, default=10, help="Poll interval in seconds (default: 10)")
    parser.add_argument("--once", action="store_true", help="Poll once and exit")
    parser.add_argument("--list-all", action="store_true", help="Also list all other overhead aircraft")
    parser.add_argument("--fixture", type=Path, help="Run offline against a JSON fixture file")
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    resolver = AircraftResolver()
    enricher = RouteEnricher(enabled=args.enrich_routes)

    if args.fixture:
        with args.fixture.open("r", encoding="utf-8") as f:
            fixture_doc = json.load(f)
        obs = fixture_doc["_meta"]["observer"]
        cfg_meta = fixture_doc["_meta"]["defaultConfig"]
        config = FlyoverConfig(
            latitude=obs["latitude"],
            longitude=obs["longitude"],
            elevation_feet=obs.get("elevationFeet", 0),
            radius_km=cfg_meta.get("radiusKm", args.radius_km),
            max_altitude_feet=cfg_meta.get("maxAltitudeFeet", args.max_alt),
            exclude_ground_traffic=cfg_meta.get("excludeGroundTraffic", not args.include_ground),
            max_seen_pos_seconds=cfg_meta.get("maxSeenPosSeconds", 30.0),
            units=args.units,
            density=args.density,
        )
        engine = OverheadEngine(config, resolver, enricher)
        active, excluded = engine.evaluate_payload(fixture_doc["payload"], apply_hysteresis=False)
        print(f"Fixture mode ({args.fixture.name}) — {len(active)} overhead, {len(excluded)} filtered")
        print(render_card(active, config))
        if args.list_all and len(active) > 1:
            print("\nAll overhead aircraft (sorted by audibility):")
            for idx, ac in enumerate(active, start=1):
                print(
                    f"  {idx}. {ac.display_title} ({ac.category}) | "
                    f"{format_altitude(ac.altitude_feet, config.units)} | "
                    f"{format_distance(ac.distance_meters, config.units)} {compass_direction(ac.bearing_degrees)} | "
                    f"score={ac.audibility_score:.0f}"
                )
        return 0

    config = FlyoverConfig(
        latitude=args.lat,
        longitude=args.lon,
        elevation_feet=args.elevation_ft,
        radius_km=args.radius_km,
        max_altitude_feet=args.max_alt,
        exclude_ground_traffic=not args.include_ground,
        units=args.units,
        density=args.density,
    )
    engine = OverheadEngine(config, resolver, enricher)

    try:
        while True:
            ts = time.strftime("%H:%M:%S")
            try:
                payload, used_provider = fetch_adsb_payload(
                    config.latitude,
                    config.longitude,
                    config.radius_km,
                    provider=args.provider,
                    round_decimals=config.round_decimals,
                )
                active, excluded = engine.evaluate_payload(payload, apply_hysteresis=not args.once)
                print(
                    f"[{ts}] {used_provider} | {len(active)} overhead "
                    f"(radius {config.radius_km:g} km, ceiling {config.max_altitude_feet:,} ft)"
                )
                print(render_card(active, config))
                if args.list_all and len(active) > 1:
                    for idx, ac in enumerate(active[1:], start=2):
                        print(
                            f"      {idx}. {CATEGORY_ICONS.get(ac.category, '✈️ ')} {ac.display_title} · "
                            f"{format_altitude(ac.altitude_feet, config.units)} · "
                            f"{format_distance(ac.distance_meters, config.units)} {compass_direction(ac.bearing_degrees)}"
                        )
            except Exception as exc:
                print(f"[{ts}] Poll error: {exc}", file=sys.stderr)

            if args.once:
                return 0
            time.sleep(max(2, args.interval))
    except KeyboardInterrupt:
        print("\nStopped.")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
