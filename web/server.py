#!/usr/bin/env python3
"""
Flyover Web — Zero-dependency local server & CORS-free ADS-B proxy.

Serves:
  - Static web assets from web/
  - Shared lookup datasets from /shared/*
  - GET /api/adsb?lat=..&lon=..&radius_km=..&provider=adsb.fi&round=2
  - GET /api/route?callsign=ASA412
  - GET /api/geolocate
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import sys
import time
import urllib.parse
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

WEB_DIR = Path(__file__).resolve().parent
REPO_ROOT = WEB_DIR.parent
SHARED_DIR = REPO_ROOT / "shared"
TOOLS_DIR = REPO_ROOT / "tools"

sys.path.insert(0, str(TOOLS_DIR))
from flyover_cli import RouteEnricher, fetch_adsb_payload  # noqa: E402

USER_AGENT = "FlyoverWeb/0.1 (personal overhead aircraft widget)"
_route_enricher = RouteEnricher(enabled=True)
# Short response cache (3s) so multiple tabs don't hammer upstream ADS-B feeds
_adsb_cache: Dict[Tuple[float, float, float, str], Tuple[float, Dict[str, Any], str]] = {}
_geocode_cache: Dict[str, list[Dict[str, Any]]] = {}
_reverse_cache: Dict[Tuple[float, float], str] = {}


def cached_fetch_adsb(
    lat: float,
    lon: float,
    radius_km: float,
    provider: str,
    round_decimals: int,
) -> Tuple[Dict[str, Any], str]:
    q_lat = round(lat, round_decimals)
    q_lon = round(lon, round_decimals)
    key = (q_lat, q_lon, round(radius_km, 1), provider)
    now = time.monotonic()
    hit = _adsb_cache.get(key)
    if hit and (now - hit[0]) < 3.0:
        return hit[1], hit[2]

    payload, used_provider = fetch_adsb_payload(
        q_lat,
        q_lon,
        radius_km,
        provider=provider,
        round_decimals=round_decimals,
    )
    _adsb_cache[key] = (now, payload, used_provider)
    return payload, used_provider


class FlyoverWebHandler(BaseHTTPRequestHandler):
    server_version = "FlyoverWeb/0.1"

    def log_message(self, format: str, *args: Any) -> None:
        # Keep terminal logs clean and concise
        sys.stderr.write(f"[flyover-web] {self.address_string()} - {format % args}\n")

    def _send_json(self, obj: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, file_path: Path) -> None:
        if not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not found")
            return
        ctype, _ = mimetypes.guess_type(str(file_path))
        if file_path.suffix == ".js" or file_path.suffix == ".mjs":
            ctype = "text/javascript; charset=utf-8"
        elif file_path.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif file_path.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        elif file_path.suffix == ".json":
            ctype = "application/json; charset=utf-8"
        elif file_path.suffix == ".svg":
            ctype = "image/svg+xml"
        else:
            ctype = ctype or "application/octet-stream"

        data = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def _safe_resolve(self, base_dir: Path, rel_path: str) -> Optional[Path]:
        clean = rel_path.lstrip("/")
        candidate = (base_dir / clean).resolve()
        try:
            candidate.relative_to(base_dir.resolve())
        except ValueError:
            return None
        return candidate

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/api/adsb":
            self._handle_adsb(qs)
            return
        if path == "/api/route":
            self._handle_route(qs)
            return
        if path == "/api/geocode":
            self._handle_geocode(qs)
            return
        if path == "/api/reverse-geocode":
            self._handle_reverse_geocode(qs)
            return
        if path == "/api/health":
            self._send_json({"ok": True})
            return

        if path.startswith("/shared/"):
            rel = path[len("/shared/"):]
            target = self._safe_resolve(SHARED_DIR, rel)
            if target is None:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._send_file(target)
            return

        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        target = self._safe_resolve(WEB_DIR, rel)
        if target is None:
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        self._send_file(target)

    def _handle_adsb(self, qs: Dict[str, list[str]]) -> None:
        try:
            lat = float(qs.get("lat", ["33.50"])[0])
            lon = float(qs.get("lon", ["-117.10"])[0])
            radius_km = max(0.5, min(50.0, float(qs.get("radius_km", ["5.0"])[0])))
            provider = qs.get("provider", ["adsb.fi"])[0]
            if provider not in ("adsb.fi", "adsb.lol"):
                provider = "adsb.fi"
            round_decimals = max(1, min(4, int(qs.get("round", ["2"])[0])))
        except (ValueError, IndexError):
            self._send_json({"error": "Invalid query parameters"}, status=HTTPStatus.BAD_REQUEST)
            return

        try:
            payload, used_provider = cached_fetch_adsb(
                lat=lat,
                lon=lon,
                radius_km=radius_km,
                provider=provider,
                round_decimals=round_decimals,
            )
            self._send_json({"provider": used_provider, "payload": payload})
        except Exception as exc:
            self._send_json(
                {"error": str(exc)},
                status=HTTPStatus.BAD_GATEWAY,
            )

    def _handle_route(self, qs: Dict[str, list[str]]) -> None:
        callsign = (qs.get("callsign", [""])[0] or "").strip().upper()
        if not callsign:
            self._send_json({"route": None})
            return
        route = _route_enricher.lookup_route(callsign)
        self._send_json({"callsign": callsign, "route": route})

    def _handle_geocode(self, qs: Dict[str, list[str]]) -> None:
        query = (qs.get("q", [""])[0] or "").strip()
        if len(query) < 2:
            self._send_json({"results": []})
            return

        cache_key = query.lower()
        if cache_key in _geocode_cache:
            self._send_json({"results": _geocode_cache[cache_key]})
            return

        encoded = urllib.parse.urlencode(
            {"q": query, "format": "json", "limit": 5, "addressdetails": 1}
        )
        req = urllib.request.Request(
            f"https://nominatim.openstreetmap.org/search?{encoded}",
            headers={"User-Agent": USER_AGENT, "Accept-Language": "en"},
        )
        try:
            with urllib.request.urlopen(req, timeout=6.0) as resp:
                raw_items = json.loads(resp.read().decode("utf-8"))
            results = []
            for item in raw_items:
                addr = item.get("address") or {}
                city = (
                    addr.get("city")
                    or addr.get("town")
                    or addr.get("village")
                    or addr.get("hamlet")
                    or addr.get("municipality")
                    or addr.get("county")
                )
                state = addr.get("state")
                country = addr.get("country")
                short_parts = [p for p in (city, state) if p]
                if not short_parts and country:
                    short_parts = [country]
                short_label = ", ".join(short_parts) or item.get("display_name", query)
                results.append(
                    {
                        "label": short_label,
                        "displayName": item.get("display_name", short_label),
                        "latitude": round(float(item["lat"]), 4),
                        "longitude": round(float(item["lon"]), 4),
                    }
                )
            _geocode_cache[cache_key] = results
            self._send_json({"results": results})
        except Exception as exc:
            self._send_json({"error": str(exc)}, status=HTTPStatus.BAD_GATEWAY)

    def _handle_reverse_geocode(self, qs: Dict[str, list[str]]) -> None:
        try:
            # Round to 2 decimals (~1.1 km) for city-level label without leaking street address
            lat = round(float(qs.get("lat", [""])[0]), 2)
            lon = round(float(qs.get("lon", [""])[0]), 2)
        except (ValueError, IndexError):
            self._send_json({"error": "Invalid lat/lon"}, status=HTTPStatus.BAD_REQUEST)
            return

        key = (lat, lon)
        if key in _reverse_cache:
            self._send_json({"label": _reverse_cache[key]})
            return

        encoded = urllib.parse.urlencode({"lat": lat, "lon": lon, "format": "json", "zoom": 10})
        req = urllib.request.Request(
            f"https://nominatim.openstreetmap.org/reverse?{encoded}",
            headers={"User-Agent": USER_AGENT, "Accept-Language": "en"},
        )
        try:
            with urllib.request.urlopen(req, timeout=6.0) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            addr = data.get("address") or {}
            city = (
                addr.get("city")
                or addr.get("town")
                or addr.get("village")
                or addr.get("hamlet")
                or addr.get("municipality")
                or addr.get("county")
            )
            state_iso = addr.get("ISO3166-2-lvl4") or ""
            state_abbr = state_iso.split("-")[1] if "-" in state_iso else (addr.get("state") or "")
            country = addr.get("country") or ""
            parts = [p for p in (city, state_abbr) if p]
            if not parts and country:
                parts = [country]
            label = ", ".join(parts) if parts else f"{lat:.2f}, {lon:.2f}"
            _reverse_cache[key] = label
            self._send_json({"label": label})
        except Exception:
            self._send_json({"label": f"{lat:.2f}, {lon:.2f}"})


def main() -> int:
    parser = argparse.ArgumentParser(description="Flyover Web local server")
    parser.add_argument("--host", default="127.0.0.1", help="Host to bind (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Port to listen on (default: 8765)")
    args = parser.parse_args()

    httpd = ThreadingHTTPServer((args.host, args.port), FlyoverWebHandler)
    print(f"Flyover Web running at http://{args.host}:{args.port}/")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Flyover Web.")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
