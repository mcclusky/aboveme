# Flyover — Overhead Aircraft Widget Specification (macOS & Android)

> **Status:** Ready for Phase 0 (v1.1)  
> **Target Platforms:** macOS (Native Swift / SwiftUI) + Android (Native Kotlin / Jetpack Glance & Compose)  
> **Architecture:** Native Platform Shells + Shared Data Assets & Spec  
> **Workspace:** `/Users/davidmcclusky/Dev/projects/flyover`

---

## 1. Overview & Problem Statement

When you hear an airplane or helicopter flying overhead, opening a full flight-tracker website, waiting for a map to load, and clicking icons is slow and distracting. **Flyover** is a lightweight, unobtrusive widget for your Mac desktop and Android home screen that monitors the airspace immediately above your location and displays a plain-English description of any aircraft flying overhead—specifically highlighting what *kind* of aircraft it is (e.g., commercial jetliner, small propeller plane, medical/police helicopter, military transport).

### Core Goals
- **Instant glanceability:** Identify an audible aircraft within seconds in plain English (e.g., *"Bell 407 Helicopter · 1,100 ft · 0.4 mi NW"* or *"Alaska Airlines Boeing 737-900 · SEA → SFO"*).
- **Quiet when empty:** Stay completely out of the way (hidden or collapsed to a subtle indicator) when no aircraft are overhead.
- **Zero-friction setup:** Works out of the box with free community ADS-B data—no paid API subscription or dedicated radio hardware required.
- **Respectful of resources & privacy:** Minimal CPU/RAM/battery footprint, courteous API polling, and rounded location coordinates.

### Non-Goals (for Initial Releases)
- Full-screen interactive radar maps (link out to existing web trackers instead).
- Global flight tracking, flight booking status, or airport departure boards.
- iOS, Windows, or Linux apps (out of scope for v1).

---

## 2. Platform & Widget Architecture

### Chosen Architecture: Native Shells + Shared Data Assets
Because macOS desktop overlays and Android Home Screen widgets both rely heavily on platform-native OS APIs (`NSPanel` / `NSVisualEffectView` on macOS; `RemoteViews` / Jetpack Glance on Android) while the core ADS-B filtering and lookup logic is small (~300–500 LOC), Flyover uses **two lightweight native apps sharing one repository and one set of curated lookup datasets**:

```text
flyover/
├── SPEC.md
├── shared/
│   ├── icao_types.json      # ICAO type designator -> friendly name & category
│   ├── airlines.json        # 3-letter ICAO prefix -> friendly airline name
│   └── fixtures/            # Sample ADS-B payloads for cross-platform unit tests
├── tools/                   # Phase 0 validation CLI & dataset generator scripts
├── macos/                   # Native Swift / SwiftUI / AppKit desktop widget app
└── android/                 # Native Kotlin / Jetpack Compose & Glance widget app
```

### 2.1 macOS Desktop Widget (`macos/`)
> **Why not pure WidgetKit?** macOS WidgetKit strictly rate-limits background timeline refreshes to ~40–70/day (~15–60 min intervals), which misses 30–90 second flyovers.

- **Desktop Widget Window (`NSPanel` / `NSWindow`):**
  - Borderless, translucent (`NSVisualEffectView` / `.ultraThinMaterial`), draggable anywhere on screen, remembers position per display.
  - **User-selectable Visibility Mode:**
    - **Desktop Pinned:** Sits cleanly on the desktop layer like a native widget with a subtle idle state when clear.
    - **Auto-HUD Mode:** Remains hidden while the sky is clear, then gently fades into a chosen screen corner (`floating` level, non-activating) only while an aircraft is overhead.
- **Minimal Menu Bar Item (`MenuBarExtra`):**
  - Shows a subtle icon (and optional active badge) with quick access to recent flyovers, pause/resume polling, manual "Check now", and Settings.
- **Optional WidgetKit Extension (Phase 5):** Shows *"Last Overhead Aircraft"* plus an interactive tap-to-refresh button.

### 2.2 Android Home Screen Widget (`android/`)
> **Why dual-mode updates?** Android throttles periodic Home Screen widget refreshes to 15–30 minutes (and pauses them in Doze mode) to protect battery.

- **Home Screen Widget (`Jetpack Glance`):**
  - Supports the same **user-selectable Card Density** (*Minimal* / *Standard* / *Detailed*) and Material You dynamic theming.
  - **On-Demand Tap-to-Refresh (Default, zero idle battery drain):** Tapping the refresh button on the widget triggers an expedited `WorkManager` / coroutine fetch using current GPS/network location and updates the card in ~1–2 seconds.
  - **Opt-In "Live Watch" Mode (10s polling):** A toggle right on the widget or companion app starts a lightweight **Foreground Service** (e.g., while sitting outside or docked on a desk) that polls every 10 seconds and pushes live updates to both the Home Screen widget and a persistent notification.
- **Companion App (`Jetpack Compose`):** Minimal settings screen (radius, altitude ceiling, density, units, location mode), recent flyover history, and detail sheet with map deep-link.

---

## 3. User Experience & Visual Design

### 3.1 Widget States

| State | Visual Behavior |
| :--- | :--- |
| **Idle (Clear Sky)** | Configurable: **(a)** Auto-hide completely (in Auto-HUD mode), **(b)** Compact translucent pill showing `"Sky clear"` or muted last-seen timestamp, or **(c)** Dimmed last-seen aircraft card for a grace window (e.g., 3 minutes). |
| **Active Flyover (1 Aircraft)** | Translucent card fades in showing aircraft silhouette icon, plain-English description, operator/airline (if known), altitude + climb/descent trend, horizontal distance + compass direction, and optional route. |
| **Multiple Overhead** | Displays the highest-priority ("most audible") aircraft on the primary card with a `+N nearby` pill. Hovering or clicking expands a compact stacked list of all overhead aircraft. |
| **Offline / Rate-Limited** | Subtle muted status indicator (`Reconnecting…` or `Paused`) without disruptive modal popups. |

### 3.2 Card Layout Anatomy (Standard Size ~300 × 84 pt)

```text
┌──────────────────────────────────────────────────────────┐
│  [🚁]  Airbus H135 Helicopter                     0.4 mi │
│        REACH Air Medical · 1,150 ft ↘ · Heading NE       │
└──────────────────────────────────────────────────────────┘
```

```text
┌──────────────────────────────────────────────────────────┐
│  [✈️]  Boeing 737-900 · Alaska Airlines    +1     1.2 mi │
│        SEA → SFO · 4,800 ft ↗ · Climbing                 │
└──────────────────────────────────────────────────────────┘
```

### 3.3 Plain-English Description Rules
Raw ADS-B codes (`EC35`, `B738`, `C172`, `R44`) are cryptic. Flyover translates them into human-friendly labels using a priority cascade:

1. **Manufacturer + Model + Friendly Category** (from bundled ICAO database / API `desc`):
   - `EC35` → **Airbus H135 Helicopter**
   - `C172` → **Cessna 172 Skyhawk** *(Single-Engine Prop)*
   - `B738` → **Boeing 737-800** *(Commercial Jet)*
   - `GLF5` → **Gulfstream G550** *(Business Jet)*
   - `C130` → **Lockheed C-130 Hercules** *(Military Transport)*
2. **Fallback to ADS-B Emitter Category** when exact type code is unknown:
   - `A7` → **Helicopter / Rotorcraft**
   - `A1` → **Light Airplane**
   - `A2` / `A3` → **Commercial / Midsize Jet**
   - `A5` → **Heavy Jet**
   - `B1` → **Glider** · `B2` → **Lighter-than-Air (Blimp/Balloon)** · `B6` → **Drone / UAV**
3. **Final Fallback:** `"Unidentified Aircraft"` (with callsign or hex code shown subtly).

### 3.4 Secondary Context & Interactions
- **Click card:** Opens a compact popover with extra details (Callsign, Tail/Registration, Owner/Operator, Ground Speed, Altitude, Squawk, Vertical Rate, and a thumbnail photo when available) plus a button to open the live track on `globe.adsb.fi` or `adsb.lol`.
- **Keyboard shortcut (optional):** Global hotkey (e.g., `⌥⇧F`) to immediately force a poll and flash the widget ("What was that sound?").

---

## 4. Data Sources & Enrichment Pipeline

### 4.1 Live ADS-B Feed (Provider-Abstracted)
All live positional providers implement a single `ADSBProvider` interface so the app never depends on one community service:

| Priority | Provider | Endpoint | Auth / Rate Limits | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Primary** | **adsb.fi OpenData** | `GET https://opendata.adsb.fi/api/v3/lat/{lat}/lon/{lon}/dist/{nm}` | No key required; personal/non-commercial; ~1 req/sec limit | **Phase 0 finding:** `dist` parameter and `dst` field are in **nautical miles** (convert `km / 1.852` + rounding buffer). Returns `readsb`/ADSBx-compatible JSON including `t` (type), `desc`, `ownOp`, `category`, `dbFlags` (`& 1` = military), `alt_baro` (int or `"ground"`), `baro_rate`/`geom_rate`, `gs`, `track`, `r` (reg), `flight` (trim whitespace). |
| **Fallback** | **adsb.lol** | `GET https://api.adsb.lol/v2/point/{lat}/{lon}/{nm}` | Keyless: 500 req/day; free adhoc key: 1,000/day; feeder: 7,200/day | Same core positional schema (`t`, `category`, `alt_baro`, `flight`, `r`), without `desc`/`ownOp` (covered by our bundled `shared/icao_types.json` + `shared/airlines.json`). |
| **Optional** | **airplanes.live** | `GET https://api.airplanes.live/v2/point/{lat}/{lon}/{nm}` | Requires `X-API-Key` (free for feeders) | Optional user-configured provider. |
| **Local (Phase 5)** | **Local readsb / dump1090** | `http://{host}/data/aircraft.json` | Local network, unlimited | For users running an RTL-SDR antenna at home. |

### 4.2 Local Bundled Databases (Zero-Latency, Offline)
Bundled directly inside the app bundle (~300–500 KB compressed JSON):
1. **ICAO Type Designator Dictionary (DOC 8643 subset):** Maps ~2,500+ type codes → `{ friendlyName, manufacturer, category, engineType, isRotorcraft, isMilitary }`.
2. **Airline Callsign Prefix Table:** Maps 3-letter ICAO airline codes (`UAL`, `DAL`, `SWA`, `ASA`, `FDX`, `UPS`, etc.) → friendly airline name.

### 4.3 Optional Metadata Enrichment (On-Demand + Cached)
ADS-B radio broadcasts do not contain city-pair routes or photos. When a *new* aircraft enters the overhead zone:
- **Route lookup:** `GET https://api.adsbdb.com/v0/callsign/{callsign}` → Origin & destination airports (e.g., `SFO → SEA`). Only queried for commercial/scheduled-style callsigns (skipped for N-number general aviation or local VFR helicopters).
- **Aircraft metadata lookup:** `GET https://api.adsbdb.com/v0/aircraft/{hex}` → Fallback manufacturer/type, registered owner, and photo URL if missing from the live feed.
- **Caching:**
  - Aircraft metadata (`hex` → model/owner/photo): cached locally on disk for **30 days**.
  - Route (`callsign` → origin/dest): cached for **6 hours**.

---

## 5. Overhead Detection, Filtering & Ranking

### 5.1 Geofence & Filter Defaults
All thresholds are user-configurable in Settings:
- **Search Radius:** `3 km` (~1.9 miles) default (range: `1 km` – `15 km`).
- **Max Altitude Ceiling:** `15,000 ft` default (option to raise to `45,000 ft` or "Unlimited"). High-altitude cruise traffic at 35,000 ft is usually inaudible compared to low approaches and helicopters.
- **Minimum Altitude / Ground Filter:** Ignore aircraft where `alt_baro == "ground"` or altitude `< userElevation + 150 ft` (with a toggle for users living next to a runway/helipad).
- **Stale Position Filter:** Ignore aircraft whose `seen_pos > 30s`.

### 5.2 Audibility / Proximity Ranking
When multiple aircraft are within the radius, sort by a composite **Overhead Priority Score** (lower = higher priority):

1. Compute **3D Slant Range** combining horizontal Haversine distance $d_{\text{horiz}}$ and vertical height above user $h_{\text{AGL}}$:
   $$d_{\text{slant}} = \sqrt{d_{\text{horiz}}^2 + h_{\text{AGL}}^2}$$
2. Apply lightweight **audibility multipliers**:
   - Rotorcraft / Helicopters (`A7` or rotorcraft type): `× 0.70` (noticeably louder at low altitude).
   - Low altitude (`< 3,000 ft AGL`): `× 0.80`.
   - Approaching vs. Receding: slight boost (`× 0.90`) if the aircraft's ground track is moving *toward* the user's position rather than away.

### 5.3 Anti-Flicker & Lifecycle State Machine
ADS-B packets occasionally drop for a poll cycle. To prevent jarring UI flickering:
- **Enter:** Aircraft appears immediately on first valid poll inside geofence.
- **Hold / Hysteresis:** Keep an aircraft displayed until it is outside `radius × 1.15` *or* missing for **2 consecutive polls** (~16–20 seconds).
- **Just Passed Grace Period:** Optionally keep the last aircraft visible in a dimmed `"Passed 1m ago"` state for a short configurable window (default `60s`) before transitioning to Idle—solving the common case where you glance at the screen right after the noise fades.

---

## 6. Smart Polling & Rate-Limit Stewardship

To keep API usage polite and battery impact negligible:
- **Standard Active Polling:** Every **10 seconds** while the Mac is awake and screen is unlocked (`6 req/min`, well below `adsb.fi`'s `1 req/sec` ceiling).
- **Adaptive Cadence (Optional):**
  - `12s` when airspace is empty.
  - `5s` while an aircraft is actively overhead (for smoother distance/altitude updates).
- **Automatic Sleep & Idle Pause:** Immediately pause polling on `NSWorkspace.willSleepNotification` and screen lock; resume cleanly on wake.
- **Backoff & Circuit Breaker:** Honor HTTP `429` + `Retry-After` headers with exponential backoff (up to 5 minutes) and automatic failover to the backup provider if configured.
- **Transparent Identification:** Send a clear `User-Agent: FlyoverApp/<version> (personal desktop widget)`.

---

## 7. System Architecture & Data Models

### 7.1 Component Flow

```mermaid
flowchart LR
    Loc["Location Service\n(CoreLocation / Manual)"] --> Poller["Adaptive Poller\n(Sleep/Wake Aware)"]
    Poller --> Provider["ADSBProvider\n(adsb.fi / adsb.lol / local)"]
    Provider --> Engine["Overhead Engine\n(Filter, Slant Range, Hysteresis)"]
    LocalDB["Bundled JSON\n(ICAO Types + Airlines)"] --> Enricher["Aircraft Enricher\n(+ Cached adsbdb.com)"]
    Engine --> Enricher
    Enricher --> Store["FlyoverStore\n(Observable State + SQLite Log)"]
    Store --> Widget["Desktop Panel UI\n(NSPanel / SwiftUI)"]
    Store --> MenuBar["Menu Bar Extra\n(Recent Log & Controls)"]
```

### 7.2 Core Data Models

```swift
enum AircraftCategory: String, Codable {
    case commercialJet
    case regionalTurboprop
    case businessJet
    case lightProp
    case helicopter
    case military
    case gliderOrBalloon
    case uav
    case unknown
}

struct OverheadAircraft: Identifiable, Equatable {
    let id: String                // ICAO 24-bit hex (e.g., "a1b2c3")
    let callsign: String?         // e.g., "ASA123"
    let registration: String?     // e.g., "N12345"
    let typeCode: String?         // e.g., "EC35", "B738"
    let displayTitle: String      // e.g., "Airbus H135 Helicopter"
    let operatorName: String?     // e.g., "Alaska Airlines" or "REACH Air Medical"
    let route: String?            // e.g., "SEA → SFO"
    let category: AircraftCategory
    let altitudeFeet: Int?        // Barometric altitude (ft)
    let verticalRateFpm: Int?     // Climb/descent rate (ft/min)
    let groundSpeedKnots: Int?
    let trackDegrees: Double?     // 0–359°
    let distanceMeters: Double    // Horizontal distance from user
    let slantRangeMeters: Double  // 3D slant distance
    let bearingDegrees: Double    // Compass direction from user to aircraft
    let squawk: String?
    let lastSeen: Date
}

struct FlyoverConfig: Codable {
    var latitude: Double
    var longitude: Double
    var useAutoLocation: Bool
    var radiusKm: Double          // Default: 3.0
    var maxAltitudeFeet: Int      // Default: 15_000
    var excludeGroundTraffic: Bool
    var pollIntervalSeconds: Int  // Default: 10
    var windowMode: WindowMode    // User-selectable: .desktopPinned | .autoHideHUD
    var cardDensity: CardDensity  // User-selectable: .minimal | .standard | .detailed
    var units: UnitSystem         // .imperial (mi/ft) | .metric (km/m)
    var primaryProvider: ProviderType
}
```

---

## 8. Privacy & Security

- **Coordinate Rounding:** Outbound ADS-B queries round latitude/longitude to **2 decimal places** (~1.1 km precision) by default—accurate enough for a 3+ km search radius without sharing your exact street address with third-party servers. (Users can opt into 3-decimal precision if using a tight 1 km radius.)
- **Local-First Storage:** All preferences, enrichment caches, and flyover history stay strictly on the local machine (`~/Library/Application Support/Flyover/`).
- **No Tracking:** Zero analytics, telemetry, or third-party ad SDKs.
- **API Keys (if optional providers used):** Stored securely in macOS Keychain, never plain-text config files.

---

## 9. Phased Development Plan

### Phase 0: Technical Spike & Shared Data Assets (1–2 Days)
**Objective:** Validate live ADS-B data quality over the user's real location and create the shared datasets used by both macOS and Android.
- Query `adsb.fi` v3 and `adsb.lol` v2 around a test coordinate and inspect actual fields for both commercial planes and local helicopters.
- Assemble and verify `shared/icao_types.json` (covering common commercial jets, regional props, GA aircraft, helicopters, and military types) and `shared/airlines.json`.
- Capture anonymized sample payloads in `shared/fixtures/` so macOS and Android unit tests verify identical filtering and audibility scoring.
- Build a minimal CLI test harness in `tools/` that polls every 10s, prints plain-English descriptions of overhead aircraft, and validates the geofence/slant-range ranking against planes actually heard outside.
- **Exit Criteria:** CLI accurately prints human-readable aircraft type and category for live planes and helicopters overhead, and `shared/` assets are ready to bundle.

### Phase 1: macOS MVP — Minimal Desktop Widget (Week 1)
**Objective:** Ship a working, daily-usable native macOS desktop widget (`macos/`) with core identification and configurable visibility/density.
- Scaffold native macOS Swift / SwiftUI app (`macos/`).
- Implement `ADSBProvider` with `adsb.fi` client, coordinate rounding, error/429 backoff, and sleep/wake pause.
- Implement `OverheadEngine` (Haversine distance, altitude/ground filtering, slant-range priority, hysteresis hold) verified against `shared/fixtures/`.
- Implement bundled `AircraftTypeResolver` reading `shared/icao_types.json` and `shared/airlines.json`.
- Build the translucent borderless Desktop Widget (`NSPanel`) supporting:
  - Drag positioning and light/dark appearance.
  - **User-selectable Visibility Mode:** Always-visible Desktop Pinned (with subtle idle state) *or* Auto-HUD (hidden until an aircraft enters the zone, then fades in).
  - **User-selectable Card Density:** Minimal (*"Airbus H135 Helicopter · 1,100 ft"*), Standard (adds operator, distance, climb/descent), or Detailed (adds speed, heading, registration/callsign).
- Build minimal `MenuBarExtra` (Pause/Resume, Check Now, Settings window with manual lat/lon or CoreLocation, radius, max altitude, visibility mode, card density, and units).
- **Exit Criteria:** App runs quietly in the background; when a plane or helicopter flies overhead, the desktop widget displays its plain-English type in the user's chosen visibility mode and density within ~10 seconds and clears smoothly after it passes.

### Phase 2: macOS Rich Context, Routes & Visual Polish (Week 2)
**Objective:** Elevate descriptions from good to delightful and add reliability.
- Integrate `adsbdb.com` enrichment with persistent local cache:
  - Origin → destination routes for scheduled flights (surfaced in Standard & Detailed densities).
  - Operator/owner fallback (highlighting medical, police, coast guard, news helicopters, and private charters).
  - Aircraft thumbnail photo in the expanded detail popover.
- Add **Multi-Aircraft UI**: `+N nearby` badge with hover/click expandable list sorted by audibility.
- Add **Detail Popover & Map Deep-Link**: Click an aircraft to see full telemetry + open in `globe.adsb.fi` / `adsb.lol`.
- Add configurable **"Just Passed" grace timer** (keep last aircraft dimmed briefly after leaving the zone).
- Add secondary provider failover (`adsb.lol`) and optional **Launch at Login** (`SMAppService`).
- **Exit Criteria:** Widget enriches commercial and rotorcraft flyovers with operator/route info, handles busy airspace gracefully, and recovers transparently from transient API errors.

### Phase 3: macOS History Log, Filters & Custom Alerts (Week 3)
**Objective:** Capture missed flyovers and support power-user filtering.
- Add local **Flyover History** (SQLite): Deduplicate each pass into a single `FlyoverEvent` (peak proximity, min altitude, timestamp) viewable in the Menu Bar popover ("Today's Flyovers").
- Add **Interesting Aircraft Highlighting / Optional Alerts**:
  - Configurable visual highlight or gentle macOS notification for specific triggers (e.g., *Any Helicopter*, *Low Altitude < 2,000 ft*, *Military*, or *Notable/Widebody Types*).
- Add global keyboard shortcut ("Check Sky Now").
- **Exit Criteria:** Users can review everything that flew over in the past 24 hours and customize highlight/alert rules.

### Phase 4: Android Companion & Home Screen Widget (Week 4–5)
**Objective:** Bring Flyover to Android phones (`android/`) using native Kotlin, Jetpack Compose, and Jetpack Glance, reusing `shared/` datasets and test fixtures.
- Scaffold native Android project (`android/`) bundling `shared/icao_types.json` and `shared/airlines.json`.
- Port `ADSBProvider` (`adsb.fi` + `adsb.lol` failover), `OverheadEngine`, and cached `adsbdb.com` enricher to Kotlin (verified against `shared/fixtures/`).
- Implement **Fused Location Provider** (with optional fixed home coordinates) and rounded outbound coordinates.
- Build **Jetpack Glance Home Screen Widget**:
  - User-selectable Card Density (*Minimal* / *Standard* / *Detailed*) + Material You theming.
  - **Tap-to-Refresh button** for instant zero-idle-battery lookups ("What just flew over?").
  - **Opt-In "Live Watch" toggle** backed by a lightweight **Foreground Service** (10s polling updating both widget and persistent notification, with auto-stop timer to protect battery).
- Build minimal **Jetpack Compose Companion App**: Settings, local Room/SQLite Flyover History, and Aircraft Detail sheet with map deep-link.
- **Exit Criteria:** Home Screen widget identifies overhead planes/helicopters on tap within ~2 seconds anywhere via GPS, and supports continuous 10s updates when Live Watch is toggled on.

### Phase 5: Extensions & Future Backlog (Post-v1.0)
- **macOS WidgetKit Extension:** Companion native desktop/Notification Center widget showing "Last Flyover" + interactive tap-to-refresh button.
- **Local RTL-SDR (`readsb` / `dump1090`) Provider:** 1-second updates with zero internet dependency for radio enthusiasts.
- **Experimental Audio-Triggered Polling:** Opt-in local on-device microphone level / sound classifier (macOS `SoundAnalysis` / Android `AudioRecord`) to stay silent on the network until aircraft noise is detected.
- **Distribution:** Signed & notarized macOS DMG / Homebrew Cask, and signed Android APK / Play Store internal track.

---

## 10. Decisions & Ready Check

### Resolved Decisions
- **Architecture:** **Option A** — Native macOS (`Swift / SwiftUI`) + Native Android (`Kotlin / Jetpack Glance & Compose`) sharing `shared/` lookup datasets and test fixtures.
- **Visibility Behavior (macOS):** User-selectable setting from Phase 1 (*Desktop Pinned* vs. *Auto-HUD*).
- **Card Density (macOS & Android):** User-selectable setting (*Minimal* vs. *Standard* vs. *Detailed*).

### Optional Check Before Starting Phase 0
- **Data Source:** Confirm we're starting with pure internet ADS-B APIs (`adsb.fi` / `adsb.lol`), or let me know if you also run a local RTL-SDR receiver.
