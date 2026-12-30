import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  AircraftResolver,
  OverheadEngine,
  compassDirection,
  formatAltitudeWithTrend,
} from './engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sharedDir = path.resolve(__dirname, '..', 'shared');

const icaoTypes = JSON.parse(fs.readFileSync(path.join(sharedDir, 'icao_types.json'), 'utf8')).types;
const airlines = JSON.parse(fs.readFileSync(path.join(sharedDir, 'airlines.json'), 'utf8')).airlines;
const fixture = JSON.parse(
  fs.readFileSync(path.join(sharedDir, 'fixtures', 'overhead_scenarios.json'), 'utf8'),
);

test('Web engine matches shared cross-platform fixture 1:1', () => {
  const obs = fixture._meta.observer;
  const cfg = fixture._meta.defaultConfig;
  const engine = new OverheadEngine(
    {
      latitude: obs.latitude,
      longitude: obs.longitude,
      elevationFeet: obs.elevationFeet,
      radiusKm: cfg.radiusKm,
      maxAltitudeFeet: cfg.maxAltitudeFeet,
      excludeGroundTraffic: cfg.excludeGroundTraffic,
      maxSeenPosSeconds: cfg.maxSeenPosSeconds,
    },
    new AircraftResolver(icaoTypes, airlines),
  );

  const { active, excluded } = engine.evaluate(fixture.payload, false);
  assert.deepEqual(
    active.map((a) => a.hexId),
    fixture.expected.includedHexOrder,
  );

  for (const [hex, reason] of Object.entries(fixture.expected.excludedHexes)) {
    assert.equal(excluded[hex], reason);
  }

  const byHex = new Map(active.map((a) => [a.hexId, a]));
  for (const [hex, title] of Object.entries(fixture.expected.expectedTitles)) {
    assert.equal(byHex.get(hex)?.displayTitle, title);
  }
  for (const [hex, op] of Object.entries(fixture.expected.expectedOperators)) {
    assert.equal(byHex.get(hex)?.operatorName, op);
  }

  assert.equal(byHex.get('ae0008')?.isMilitary, true);
  assert.equal(byHex.get('a10001')?.isMilitary, false);
});

test('Hysteresis holds across 1 missed poll and clears after 2 misses', () => {
  const obs = fixture._meta.observer;
  const cfg = fixture._meta.defaultConfig;
  const engine = new OverheadEngine(
    {
      latitude: obs.latitude,
      longitude: obs.longitude,
      elevationFeet: obs.elevationFeet,
      radiusKm: cfg.radiusKm,
      maxAltitudeFeet: cfg.maxAltitudeFeet,
      excludeGroundTraffic: cfg.excludeGroundTraffic,
      maxSeenPosSeconds: cfg.maxSeenPosSeconds,
    },
    new AircraftResolver(icaoTypes, airlines),
  );

  assert.equal(engine.evaluate(fixture.payload, true).active.length, 5);
  assert.equal(engine.evaluate({ ac: [] }, true).active.length, 5);
  assert.equal(engine.evaluate({ ac: [] }, true).active.length, 0);
});

test('Formatting helpers match Swift & Python', () => {
  assert.equal(compassDirection(315), 'NW');
  assert.equal(formatAltitudeWithTrend(1150, -300, 'imperial'), '1,150 ft ↘');
});
