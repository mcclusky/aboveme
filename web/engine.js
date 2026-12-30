/**
 * Flyover Web Engine — 1:1 port of the shared overhead detection, plain-English
 * aircraft resolution, 3D slant-range audibility ranking, and hysteresis logic.
 */

const EARTH_RADIUS_M = 6_371_000.0;
const FEET_TO_METERS = 0.3048;
const MILES_PER_METER = 0.000621371;
const KM_PER_NM = 1.852;

export const EMITTER_CATEGORY_FALLBACK = {
  A1: ['Light Airplane', 'lightProp'],
  A2: ['Small Commercial / Regional Plane', 'regionalTurboprop'],
  A3: ['Commercial Jet', 'commercialJet'],
  A4: ['Large Commercial Jet', 'commercialJet'],
  A5: ['Heavy Commercial Jet', 'commercialJet'],
  A6: ['High-Performance Jet', 'military'],
  A7: ['Helicopter', 'helicopter'],
  B1: ['Glider / Sailplane', 'gliderOrBalloon'],
  B2: ['Balloon / Airship', 'gliderOrBalloon'],
  B3: ['Skydiver / Parachutist', 'gliderOrBalloon'],
  B4: ['Ultralight Aircraft', 'lightProp'],
  B6: ['Drone / UAV', 'uav'],
  B7: ['Space Vehicle', 'unknown'],
};

const LEGAL_SUFFIX_RE = /,?\s*\b(INC\.?|LLC\.?|L\.L\.C\.?|CORP\.?|CORPORATION|LTD\.?|CO\.?|PLC|LP|TRUSTEE)\b\.?$/i;

const KEEP_UPPER = new Set([
  'REACH', 'LAPD', 'NYPD', 'USAF', 'USN', 'USCG', 'USMC', 'NASA', 'NOAA',
  'FBI', 'DHS', 'CBP', 'CHP', 'EMS', 'VIP', 'KLM', 'UPS',
  'DHL', 'JSX', 'MD', 'RV', 'SR', 'PA', 'EC', 'AS', 'AW', 'UH', 'MH',
  'CH', 'AH', 'KC', 'HC', 'RQ', 'MQ', 'FA', 'BA', 'CRJ', 'ERJ', 'ATR',
  'TBM', 'PC', 'CJ', 'XL', 'XLS', 'MAX', 'ER', 'LR', 'II', 'III', 'IV',
]);

const COMPASS_LABELS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dPhi = ((lat2 - lat1) * Math.PI) / 180;
  const dLambda = ((lon2 - lon1) * Math.PI) / 180;
  const sinPhi = Math.sin(dPhi / 2);
  const sinLam = Math.sin(dLambda / 2);
  const a = sinPhi * sinPhi + Math.cos(phi1) * Math.cos(phi2) * sinLam * sinLam;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function bearingDegrees(lat1, lon1, lat2, lon2) {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dLambda = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function compassDirection(degrees) {
  const idx = Math.floor((((degrees + 22.5) % 360) + 360) % 360 / 45);
  return COMPASS_LABELS[idx % 8];
}

export function angularDiffDegrees(a, b) {
  const raw = ((a - b + 180) % 360 + 360) % 360;
  return Math.abs(raw - 180);
}

function capitalizeWord(word) {
  if (!word) return word;
  return word[0].toUpperCase() + word.slice(1).toLowerCase();
}

function normalizeToken(token) {
  const trimmed = token.trim();
  if (!trimmed) return trimmed;
  const upper = trimmed.toUpperCase();
  if (/\d/.test(trimmed)) return upper;
  if (KEEP_UPPER.has(upper)) return upper;
  if (trimmed.includes("'")) {
    const [left, ...rest] = trimmed.split("'");
    return `${capitalizeWord(left)}'${rest.join("'").toLowerCase()}`;
  }
  if (trimmed.includes('-')) {
    return trimmed.split('-').map(normalizeToken).join('-');
  }
  return capitalizeWord(trimmed);
}

export function cleanHumanText(raw, stripLegalSuffix = false) {
  let text = String(raw || '').trim().replace(/\s+/g, ' ');
  if (stripLegalSuffix) {
    while (true) {
      const updated = text.replace(LEGAL_SUFFIX_RE, '').replace(/[\s,]+$/, '');
      if (updated === text) break;
      text = updated;
    }
  }
  if (!text) return '';
  const letters = text.match(/[A-Za-z]/g) || [];
  if (letters.length > 0) {
    const upperCount = letters.filter((c) => c === c.toUpperCase()).length;
    if (upperCount / letters.length > 0.7) {
      return text.split(' ').map(normalizeToken).join(' ');
    }
  }
  return text;
}

export class AircraftResolver {
  constructor(icaoTypes = {}, airlines = {}) {
    this.icaoTypes = icaoTypes;
    this.airlines = airlines;
  }

  resolveTypeAndCategory(raw) {
    const typeCode = String(raw.t || '').trim().toUpperCase();
    const emitter = String(raw.category || '').trim().toUpperCase();
    const desc = String(raw.desc || '').trim();
    const dbFlags = Number(raw.dbFlags || 0);
    let isMilitary = (dbFlags & 1) !== 0;

    if (typeCode && this.icaoTypes[typeCode]) {
      const entry = this.icaoTypes[typeCode];
      isMilitary = isMilitary || Boolean(entry.military);
      return {
        title: entry.name,
        category: entry.category,
        isMilitary,
      };
    }

    const [fallbackLabel, baseCategory] = EMITTER_CATEGORY_FALLBACK[emitter] || [
      'Unidentified Aircraft',
      'unknown',
    ];
    let category = baseCategory;
    if (isMilitary && category !== 'helicopter' && category !== 'uav') {
      category = 'military';
    }

    if (desc) {
      let cleaned = cleanHumanText(desc, false);
      if (category === 'helicopter' && !cleaned.toLowerCase().includes('helicopter')) {
        cleaned += ' Helicopter';
      }
      return { title: cleaned, category, isMilitary };
    }

    return { title: fallbackLabel, category, isMilitary };
  }

  resolveOperator(raw, callsign) {
    if (callsign && callsign.length >= 4) {
      const upper = callsign.toUpperCase();
      const prefix3 = upper.slice(0, 3);
      if (/^[A-Z]{3}$/.test(prefix3) && /\d/.test(upper[3]) && this.airlines[prefix3]) {
        return this.airlines[prefix3];
      }
      const prefix4 = upper.slice(0, 4);
      if (this.airlines[prefix4]) {
        return this.airlines[prefix4];
      }
    }

    const ownOp = String(raw.ownOp || '').trim();
    const upper = ownOp.toUpperCase();
    if (ownOp && upper !== 'PRIVATE' && upper !== 'PRIVATE OWNER' && upper !== 'UNKNOWN') {
      const cleaned = cleanHumanText(ownOp, true);
      if (cleaned) return cleaned;
    }
    return null;
  }
}

export class OverheadEngine {
  constructor(config, resolver) {
    this.config = {
      latitude: 33.5,
      longitude: -117.1,
      elevationFeet: 0,
      radiusKm: 5.0,
      maxAltitudeFeet: 15000,
      excludeGroundTraffic: true,
      maxSeenPosSeconds: 30.0,
      hysteresisRadiusMultiplier: 1.15,
      hysteresisMissedPolls: 2,
      ...config,
    };
    this.resolver = resolver;
    this.tracked = new Map();
  }

  resetTracking() {
    this.tracked.clear();
  }

  evaluate(payload, applyHysteresis = true, nowMs = Date.now()) {
    const rawList = payload?.ac || payload?.aircraft || [];
    const excluded = {};
    const currentByHex = new Map();

    for (const raw of rawList) {
      const hexId = String(raw.hex || '').trim().toLowerCase();
      if (!hexId) continue;

      if (raw.lat == null || raw.lon == null) {
        excluded[hexId] = 'missing_position';
        continue;
      }

      const seenPos = Number(raw.seen_pos ?? raw.seen ?? 0);
      if (seenPos > this.config.maxSeenPosSeconds) {
        excluded[hexId] = 'stale_position';
        continue;
      }

      let altFeet = null;
      if (raw.alt_baro === 'ground') {
        if (this.config.excludeGroundTraffic) {
          excluded[hexId] = 'on_ground';
          continue;
        }
        altFeet = this.config.elevationFeet;
      } else if (typeof raw.alt_baro === 'number') {
        altFeet = Math.round(raw.alt_baro);
      } else if (typeof raw.alt_geom === 'number') {
        altFeet = Math.round(raw.alt_geom);
      }

      if (altFeet !== null) {
        if (this.config.excludeGroundTraffic && altFeet < this.config.elevationFeet + 150) {
          excluded[hexId] = 'on_ground';
          continue;
        }
        if (this.config.maxAltitudeFeet > 0 && altFeet > this.config.maxAltitudeFeet) {
          excluded[hexId] = 'above_max_altitude';
          continue;
        }
      }

      const horizM = haversineMeters(
        this.config.latitude,
        this.config.longitude,
        Number(raw.lat),
        Number(raw.lon),
      );
      const maxRadiusM = this.config.radiusKm * 1000;
      const effectiveRadiusM =
        applyHysteresis && this.tracked.has(hexId)
          ? maxRadiusM * this.config.hysteresisRadiusMultiplier
          : maxRadiusM;

      if (horizM > effectiveRadiusM) {
        excluded[hexId] = 'outside_radius';
        continue;
      }

      const aglFeet = altFeet !== null ? Math.max(0, altFeet - this.config.elevationFeet) : 3000;
      const aglM = aglFeet * FEET_TO_METERS;
      const slantM = Math.sqrt(horizM * horizM + aglM * aglM);

      const brgToAircraft = bearingDegrees(
        this.config.latitude,
        this.config.longitude,
        Number(raw.lat),
        Number(raw.lon),
      );
      const brgToObserver = (brgToAircraft + 180) % 360;

      const trackVal = raw.track ?? raw.true_heading;
      const trackDeg = typeof trackVal === 'number' ? trackVal : null;
      const isApproaching =
        trackDeg !== null && angularDiffDegrees(trackDeg, brgToObserver) <= 60;

      const callsign = String(raw.flight || '').trim() || null;
      const registration = String(raw.r || '').trim() || null;
      const typeCode = String(raw.t || '').trim().toUpperCase() || null;

      const { title, category, isMilitary } = this.resolver.resolveTypeAndCategory(raw);
      const operatorName = this.resolver.resolveOperator(raw, callsign);

      let score = slantM;
      if (category === 'helicopter') score *= 0.7;
      if (aglFeet < 3000) score *= 0.8;
      if (isApproaching) score *= 0.9;

      const vrateVal = raw.baro_rate ?? raw.geom_rate;
      const verticalRateFpm = typeof vrateVal === 'number' ? Math.round(vrateVal) : null;
      const groundSpeedKnots = typeof raw.gs === 'number' ? Math.round(raw.gs) : null;

      currentByHex.set(hexId, {
        hexId,
        displayTitle: title,
        category,
        isMilitary,
        callsign,
        registration,
        typeCode,
        operatorName,
        route: raw._route || null,
        altitudeFeet: altFeet,
        verticalRateFpm,
        groundSpeedKnots,
        trackDegrees: trackDeg,
        lat: Number(raw.lat),
        lon: Number(raw.lon),
        distanceMeters: horizM,
        slantRangeMeters: slantM,
        bearingDegrees: brgToAircraft,
        audibilityScore: score,
        isApproaching,
        squawk: String(raw.squawk || '').trim() || null,
        seenPosSeconds: seenPos,
        lastSeenMs: nowMs,
      });
    }

    let active;
    if (applyHysteresis) {
      const nextTracked = new Map();
      for (const [hexId, ac] of currentByHex.entries()) {
        nextTracked.set(hexId, { aircraft: ac, missedPolls: 0 });
      }
      for (const [hexId, state] of this.tracked.entries()) {
        if (!currentByHex.has(hexId)) {
          const reason = excluded[hexId];
          if (reason === 'outside_radius' || reason === 'on_ground' || reason === 'above_max_altitude') {
            continue;
          }
          const missed = state.missedPolls + 1;
          if (missed < this.config.hysteresisMissedPolls) {
            nextTracked.set(hexId, { aircraft: state.aircraft, missedPolls: missed });
          }
        }
      }
      this.tracked = nextTracked;
      active = Array.from(this.tracked.values()).map((s) => s.aircraft);
    } else {
      active = Array.from(currentByHex.values());
    }

    active.sort((a, b) => {
      if (a.audibilityScore !== b.audibilityScore) return a.audibilityScore - b.audibilityScore;
      return a.hexId.localeCompare(b.hexId);
    });

    return { active, excluded };
  }
}

export function formatAltitude(altFeet, units = 'imperial') {
  if (altFeet == null) return 'Alt unknown';
  if (units === 'metric') {
    const meters = Math.round(altFeet * FEET_TO_METERS);
    return `${meters.toLocaleString()} m`;
  }
  return `${altFeet.toLocaleString()} ft`;
}

export function formatTrendArrow(vrateFpm) {
  if (vrateFpm == null) return '';
  if (vrateFpm >= 250) return ' ↗';
  if (vrateFpm <= -250) return ' ↘';
  return '';
}

export function formatAltitudeWithTrend(altFeet, vrateFpm, units = 'imperial') {
  return `${formatAltitude(altFeet, units)}${formatTrendArrow(vrateFpm)}`;
}

export function formatDistance(meters, units = 'imperial') {
  if (units === 'metric') {
    return `${(meters / 1000).toFixed(1)} km`;
  }
  return `${(meters * MILES_PER_METER).toFixed(1)} mi`;
}

export function formatDistanceWithBearing(meters, bearingDeg, units = 'imperial') {
  return `${formatDistance(meters, units)} ${compassDirection(bearingDeg)}`;
}

export function formatSpeed(knots, units = 'imperial') {
  if (knots == null) return null;
  if (units === 'metric') {
    return `${Math.round(knots * KM_PER_NM)} km/h`;
  }
  return `${knots} kt`;
}
