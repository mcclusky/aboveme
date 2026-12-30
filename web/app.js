/**
 * Flyover Web Application Controller
 *
 * Coordinates automatic Browser Geolocation (`navigator.geolocation`) with
 * Manual Override (city/address/ZIP search + direct coordinates), live ADS-B
 * polling (/api/adsb), artistic Demo Sky choreography, cached route enrichment
 * (/api/route), glossy glassmorphic UI, and SkyRenderer sync.
 */

import {
  AircraftResolver,
  OverheadEngine,
  compassDirection,
  formatAltitude,
  formatAltitudeWithTrend,
  formatDistanceWithBearing,
  formatSpeed,
} from './engine.js';
import { SkyRenderer } from './sky.js';

const STORAGE_KEY = 'flyover.web.config.v2';
const LEGACY_STORAGE_KEY = 'flyover.web.config.v1';

// Conditional polyfill for Invoker Commands (`command` / `commandfor`)
if (!('commandForElement' in HTMLButtonElement.prototype)) {
  import('https://esm.run/invokers-polyfill').catch(() => {});
}

let supportsDisplayTransitionCache;
function canTransitionDisplay() {
  if (supportsDisplayTransitionCache !== undefined) return supportsDisplayTransitionCache;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransitionCache = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransitionCache;
}

function supportsTopLayerExit() {
  return Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();
}

async function hideCardWithFallback(el) {
  if (el.hidden) return;
  if (canTransitionDisplay()) {
    el.hidden = true;
    return;
  }
  el.setAttribute('data-closing', '');
  const anims = el.getAnimations();
  if (anims.length > 0) {
    await Promise.race([
      Promise.allSettled(anims.map((a) => a.finished)),
      new Promise((r) => setTimeout(r, 800)),
    ]);
  }
  if (el.hasAttribute('data-closing')) {
    el.removeAttribute('data-closing');
    el.hidden = true;
  }
}

function showCardWithFallback(el) {
  el.removeAttribute('data-closing');
  el.hidden = false;
}

async function closeDialogWithFallback(dialog) {
  if (!dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const anims = dialog.getAnimations({ subtree: true });
    if (anims.length > 0) {
      await Promise.race([
        Promise.allSettled(anims.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 800)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  dialog.close();
}

function createMedallionSVG(category) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(ns, 'path');
  if (category === 'helicopter') {
    path.setAttribute(
      'd',
      'M3 6.5h18v1.6h-8.2v2.4h2.5c2.3 0 4.2 1.7 4.2 3.8v1.2H8.4l-2.6-2.8H3v-1.6h3.5l2.1 1.6h2.6v-2.2H3V6.5Zm6.2 10.6h9.8v1.4H9.2v-1.4Z',
    );
  } else if (category === 'military') {
    path.setAttribute(
      'd',
      'M12 2.5 14.8 9.2 21 15l-1 1.7-5.8-2.3-1 4.1 2.4 1.6V21l-3.6-1-3.6 1v-.9l2.4-1.6-1-4.1L4 16.7 3 15l6.2-5.8L12 2.5Z',
    );
  } else if (category === 'lightProp' || category === 'regionalTurboprop') {
    path.setAttribute(
      'd',
      'M12 3c.7 0 1.2.6 1.2 1.3v4.5l8 1.8v1.8l-8-.5v5l2.8 1.7v1.4l-4-.9-4 .9v-1.4l2.8-1.7v-5l-8 .5v-1.8l8-1.8V4.3c0-.7.5-1.3 1.2-1.3Z',
    );
  } else {
    path.setAttribute(
      'd',
      'M21 14.5v-1.8l-7.8-4.5V3.5a1.2 1.2 0 0 0-2.4 0v4.7L3 12.7v1.8l7.8-2.4v5.1L8.5 19v1.5l3.5-1 3.5 1V19l-2.3-1.8v-5.1L21 14.5Z',
    );
  }
  svg.appendChild(path);
  return svg;
}

const DEFAULT_CONFIG = {
  locationSource: 'browser', // 'browser' | 'manual'
  latitude: null,
  longitude: null,
  elevationFeet: 0,
  locationLabel: '',
  radiusKm: 8.0,
  maxAltitudeFeet: 15000,
  excludeGroundTraffic: true,
  enrichRoutes: true,
  pollIntervalSeconds: 10,
  windowMode: 'desktopPinned', // desktopPinned | autoHideHUD
  cardDensity: 'standard',     // minimal | standard | detailed
  units: 'imperial',           // imperial | metric
  primaryProvider: 'adsb.fi',
  customProxyUrl: '',
  airplanesLiveKey: '',
  skyTheme: 'dusk',            // auto | day | dusk | night
  mode: 'live',                // live | demo
};

function buildDemoPayload(observerLat, observerLon) {
  return {
    now: Date.now(),
    ac: [
      {
        hex: 'demo01',
        flight: 'N135RM  ',
        r: 'N135RM',
        t: 'EC35',
        desc: 'AIRBUS HELICOPTERS EC-135',
        ownOp: 'REACH AIR MEDICAL SERVICES LLC',
        alt_baro: 1250,
        gs: 114,
        track: 126,
        geom_rate: -320,
        squawk: '1200',
        category: 'A7',
        lat: observerLat + 0.011,
        lon: observerLon - 0.015,
        seen_pos: 0.4,
      },
      {
        hex: 'demo02',
        flight: 'ASA412  ',
        r: 'N912AK',
        t: 'B39M',
        desc: 'BOEING 737 MAX 9',
        ownOp: 'ALASKA AIRLINES INC',
        _route: 'BOS → SEA',
        alt_baro: 5400,
        gs: 258,
        track: 44,
        baro_rate: 1650,
        squawk: '3421',
        category: 'A3',
        lat: observerLat - 0.018,
        lon: observerLon - 0.022,
        seen_pos: 0.2,
      },
      {
        hex: 'demo03',
        flight: 'N734SP  ',
        r: 'N734SP',
        t: 'C172',
        desc: 'CESSNA 172 Skyhawk',
        ownOp: 'EASTERN FLIGHT ACADEMY',
        alt_baro: 2800,
        gs: 108,
        track: 268,
        baro_rate: 0,
        squawk: '1200',
        category: 'A1',
        lat: observerLat + 0.014,
        lon: observerLon + 0.026,
        seen_pos: 0.8,
      },
      {
        hex: 'demo04',
        flight: 'CGC6014 ',
        r: '6014',
        t: 'H60',
        dbFlags: 1,
        alt_baro: 1850,
        gs: 132,
        track: 322,
        geom_rate: 120,
        squawk: '4412',
        category: 'A7',
        lat: observerLat - 0.021,
        lon: observerLon + 0.019,
        seen_pos: 1.1,
      },
    ],
  };
}

class FlyoverWebApp {
  constructor() {
    this.config = this._loadConfig();
    this.resolver = new AircraftResolver();
    this.engine = new OverheadEngine(this._engineConfig(), this.resolver);

    this.overheadAircraft = [];
    this.selectedHexId = null;
    this.lastAnnouncedHex = null;
    this.activeProvider = this.config.primaryProvider;
    this.statusError = null;
    this.isPolling = false;
    this.pollTimer = null;
    this.pollAbort = null;
    this.routeCache = new Map();
    this.hasLocalProxy = false;

    // Browser geolocation state: 'idle' | 'locating' | 'ready' | 'error'
    this.locationState = this.hasValidCoordinates() ? 'ready' : 'idle';
    this.locationError = null;
    this.pendingManualLabel = null;
    this.lastBrowserFix = null;

    this.el = {
      statusDot: document.getElementById('status-dot'),
      statusText: document.getElementById('status-text'),
      motionBtn: document.getElementById('motion-toggle-btn'),
      motionLabel: document.getElementById('motion-toggle-label'),
      refreshBtn: document.getElementById('refresh-btn'),
      nearbyStrip: document.getElementById('nearby-strip'),
      card: document.getElementById('flyover-card'),
      cardActive: document.getElementById('card-active'),
      cardIdle: document.getElementById('card-idle'),
      idleMessage: document.getElementById('idle-message'),
      locateInlineBtn: document.getElementById('locate-inline-btn'),
      manualInlineBtn: document.getElementById('manual-inline-btn'),
      tryDemoInlineBtn: document.getElementById('try-demo-inline-btn'),
      medallion: document.getElementById('aircraft-medallion'),
      title: document.getElementById('aircraft-title'),
      milBadge: document.getElementById('military-badge'),
      nearbyBadge: document.getElementById('nearby-badge'),
      distance: document.getElementById('aircraft-distance'),
      subtitle: document.getElementById('aircraft-subtitle'),
      details: document.getElementById('aircraft-details'),
      metaLine: document.getElementById('aircraft-meta-line'),
      mapLink: document.getElementById('map-link'),
      locationPillBtn: document.getElementById('location-pill-btn'),
      locationFootnote: document.getElementById('location-footnote'),
      srAnnouncer: document.getElementById('sr-announcer'),
      settingsDialog: document.getElementById('settings-dialog'),
      settingsOpenBtn: document.getElementById('settings-open-btn'),
      settingsCloseBtn: document.getElementById('settings-close-btn'),
      settingsForm: document.getElementById('settings-form'),
      browserLocationPanel: document.getElementById('browser-location-panel'),
      manualLocationPanel: document.getElementById('manual-location-panel'),
      locationSearchInput: document.getElementById('location-search-input'),
      locationSearchBtn: document.getElementById('location-search-btn'),
      geocodeResults: document.getElementById('geocode-results'),
      locationStatus: document.getElementById('location-status'),
      detectGpsBtn: document.getElementById('detect-gps-btn'),
      latInput: document.getElementById('lat-input'),
      lonInput: document.getElementById('lon-input'),
      elevInput: document.getElementById('elev-input'),
      radiusInput: document.getElementById('radius-input'),
      radiusOutput: document.getElementById('radius-output'),
      maxAltInput: document.getElementById('max-alt-input'),
      maxAltOutput: document.getElementById('max-alt-output'),
    };

    this.sky = new SkyRenderer(document.getElementById('sky-canvas'), {
      onSelectAircraft: (hexId) => {
        this.selectedHexId = hexId;
        this.sky.setDisplayOptions({ selectedHexId: hexId });
        this.renderUI();
      },
    });
  }

  hasValidCoordinates() {
    return (
      typeof this.config.latitude === 'number' &&
      Number.isFinite(this.config.latitude) &&
      typeof this.config.longitude === 'number' &&
      Number.isFinite(this.config.longitude)
    );
  }

  _engineConfig() {
    return {
      ...this.config,
      latitude: this.hasValidCoordinates() ? this.config.latitude : 40.0,
      longitude: this.hasValidCoordinates() ? this.config.longitude : -75.0,
    };
  }

  async init() {
    this._applyTheme();
    this._bindControls();
    this._bindDialogFallbacks();
    this._populateSettingsForm();
    this._syncToolbarStates();

    await Promise.all([this._detectLocalProxy(), this._loadSharedDatasets()]);
    this.sky.start();

    // Always try to acquire current browser location automatically unless manually overridden
    if (this.config.locationSource === 'browser') {
      this.requestBrowserLocation({ applyImmediately: true });
    }

    await this._activateCurrentMode();
  }

  async _detectLocalProxy() {
    try {
      const resp = await fetch('./api/health', { cache: 'no-store' });
      if (resp.ok) {
        const data = await resp.json();
        this.hasLocalProxy = Boolean(data?.ok);
      }
    } catch {
      this.hasLocalProxy = false;
    }
  }

  async _loadSharedDatasets() {
    try {
      const [typesResp, airlinesResp] = await Promise.all([
        fetch('./shared/icao_types.json'),
        fetch('./shared/airlines.json'),
      ]);
      const typesJson = await typesResp.json();
      const airlinesJson = await airlinesResp.json();
      this.resolver = new AircraftResolver(typesJson.types || {}, airlinesJson.airlines || {});
      this.engine = new OverheadEngine(this._engineConfig(), this.resolver);
    } catch (err) {
      console.warn('Could not load shared datasets:', err);
    }
  }

  _loadConfig() {
    try {
      const rawV2 = localStorage.getItem(STORAGE_KEY);
      if (rawV2) {
        return { ...DEFAULT_CONFIG, ...JSON.parse(rawV2) };
      }
      // Migrate non-location preferences from v1 while dropping the old hardcoded Temecula coordinates
      const rawV1 = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (rawV1) {
        const prev = JSON.parse(rawV1);
        const migrated = {
          ...DEFAULT_CONFIG,
          radiusKm: prev.radiusKm ?? DEFAULT_CONFIG.radiusKm,
          maxAltitudeFeet: prev.maxAltitudeFeet ?? DEFAULT_CONFIG.maxAltitudeFeet,
          excludeGroundTraffic: prev.excludeGroundTraffic ?? DEFAULT_CONFIG.excludeGroundTraffic,
          enrichRoutes: prev.enrichRoutes ?? DEFAULT_CONFIG.enrichRoutes,
          pollIntervalSeconds: prev.pollIntervalSeconds ?? DEFAULT_CONFIG.pollIntervalSeconds,
          windowMode: prev.windowMode ?? DEFAULT_CONFIG.windowMode,
          cardDensity: prev.cardDensity ?? DEFAULT_CONFIG.cardDensity,
          units: prev.units ?? DEFAULT_CONFIG.units,
          primaryProvider: prev.primaryProvider ?? DEFAULT_CONFIG.primaryProvider,
          skyTheme: prev.skyTheme ?? DEFAULT_CONFIG.skyTheme,
          mode: prev.mode ?? DEFAULT_CONFIG.mode,
        };
        // Only preserve v1 coordinates if the user explicitly changed them away from the old default
        const wasOldDefault =
          Math.abs((prev.latitude ?? 33.5) - 33.5) < 0.001 &&
          Math.abs((prev.longitude ?? -117.1) - -117.1) < 0.001;
        if (!wasOldDefault && typeof prev.latitude === 'number' && typeof prev.longitude === 'number') {
          migrated.locationSource = 'manual';
          migrated.latitude = prev.latitude;
          migrated.longitude = prev.longitude;
          migrated.elevationFeet = prev.elevationFeet ?? 0;
          migrated.locationLabel = prev.locationLabel || `${prev.latitude.toFixed(2)}, ${prev.longitude.toFixed(2)}`;
        }
        return migrated;
      }
    } catch {
      // Ignore storage failures
    }
    return { ...DEFAULT_CONFIG };
  }

  _saveConfig() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
    } catch {
      // Ignore storage failures
    }
  }

  _applyTheme() {
    document.documentElement.dataset.skyTheme = this.config.skyTheme;
    this.sky.renderStaticFrame();
  }

  _openSettingsModal({ focusManual = false } = {}) {
    this._populateSettingsForm();
    if (focusManual) {
      const manualRadio = this.el.settingsForm.querySelector('input[name="locationSource"][value="manual"]');
      if (manualRadio) manualRadio.checked = true;
      this._syncLocationSourcePanels();
    }
    if (!this.el.settingsDialog.open) {
      this.el.settingsDialog.showModal();
    }
    if (focusManual) {
      this.el.locationSearchInput.focus();
    }
  }

  _bindControls() {
    // Live vs Demo mode buttons
    for (const btn of document.querySelectorAll('[data-mode]')) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        if (mode === this.config.mode) return;
        this.config.mode = mode;
        this._saveConfig();
        this._syncToolbarStates();
        if (mode === 'live' && this.config.locationSource === 'browser' && !this.hasValidCoordinates()) {
          this.requestBrowserLocation({ applyImmediately: true });
        }
        this._activateCurrentMode();
      });
    }

    // Density buttons
    for (const btn of document.querySelectorAll('[data-density]')) {
      btn.addEventListener('click', () => {
        this.config.cardDensity = btn.dataset.density;
        this._saveConfig();
        this._syncToolbarStates();
        this.renderUI();
      });
    }

    // Pause / Resume sky motion (WCAG 2.2.2)
    this.el.motionBtn.addEventListener('click', () => {
      const nextPaused = !this.sky.isMotionPaused;
      this.sky.setMotionPaused(nextPaused);
      this.el.motionLabel.textContent = nextPaused ? 'Resume Sky' : 'Pause Sky';
    });

    // Manual refresh
    this.el.refreshBtn.addEventListener('click', () => {
      if (this.config.mode === 'demo') {
        this._runDemoScene();
      } else {
        this.pollLiveNow();
      }
    });

    // Inline idle buttons
    this.el.locateInlineBtn.addEventListener('click', () => {
      this.config.locationSource = 'browser';
      this._saveConfig();
      this.requestBrowserLocation({ applyImmediately: true });
    });

    this.el.manualInlineBtn.addEventListener('click', () => {
      this._openSettingsModal({ focusManual: true });
    });

    this.el.tryDemoInlineBtn.addEventListener('click', () => {
      this.config.mode = 'demo';
      this._saveConfig();
      this._syncToolbarStates();
      this._activateCurrentMode();
    });

    // Clickable location pill in bottom footnote
    this.el.locationPillBtn.addEventListener('click', () => {
      this._openSettingsModal({ focusManual: this.config.locationSource === 'manual' });
    });

    // Pause live polling automatically when browser tab is backgrounded
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this._stopPolling();
      } else if (this.config.mode === 'live') {
        this._startLivePolling();
      }
    });

    // Location Source radio switching inside Settings
    for (const radio of this.el.settingsForm.querySelectorAll('input[name="locationSource"]')) {
      radio.addEventListener('change', () => {
        this._syncLocationSourcePanels();
        if (radio.value === 'browser' && radio.checked) {
          this.requestBrowserLocation({ applyImmediately: false });
        } else if (radio.value === 'manual' && radio.checked) {
          this.el.locationSearchInput.focus();
        }
      });
    }

    // Typing directly in Lat/Lon automatically switches to Manual Override
    for (const input of [this.el.latInput, this.el.lonInput]) {
      input.addEventListener('input', () => {
        const manualRadio = this.el.settingsForm.querySelector('input[name="locationSource"][value="manual"]');
        if (manualRadio && !manualRadio.checked) {
          manualRadio.checked = true;
          this._syncLocationSourcePanels();
        }
        this.pendingManualLabel = null;
      });
    }

    // City / Address / ZIP search inside Settings
    this.el.locationSearchBtn.addEventListener('click', () => this._searchManualLocation());
    this.el.locationSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._searchManualLocation();
      }
    });

    // Refresh Browser Location button inside Settings
    this.el.detectGpsBtn.addEventListener('click', () => {
      this.requestBrowserLocation({ applyImmediately: false });
    });

    // Settings sliders live output
    this.el.radiusInput.addEventListener('input', () => this._updateSliderOutputs());
    this.el.maxAltInput.addEventListener('input', () => this._updateSliderOutputs());

    // Settings form submit
    this.el.settingsForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(this.el.settingsForm);
      const locationSource = String(fd.get('locationSource') || 'browser');
      const latRaw = String(fd.get('latitude') ?? '').trim();
      const lonRaw = String(fd.get('longitude') ?? '').trim();
      const lat = latRaw !== '' ? Number(latRaw) : null;
      const lon = lonRaw !== '' ? Number(lonRaw) : null;
      const elev = Math.max(0, Math.round(Number(fd.get('elevationFeet') || 0)));
      const maxAltRaw = Number(fd.get('maxAltitudeFeet'));

      if (locationSource === 'manual') {
        if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
          this.el.locationStatus.textContent =
            'Please search for a city/ZIP or enter valid Latitude and Longitude for Manual Override.';
          this.el.locationSearchInput.focus();
          return;
        }
        if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
          this.el.locationStatus.textContent = 'Latitude must be between -90 and 90, Longitude between -180 and 180.';
          return;
        }
      }

      const coordsChanged =
        lat !== null &&
        lon !== null &&
        (this.config.latitude === null ||
          this.config.longitude === null ||
          Math.abs(lat - this.config.latitude) > 0.0001 ||
          Math.abs(lon - this.config.longitude) > 0.0001);

      const prevSource = this.config.locationSource;
      let nextLat = lat !== null && Number.isFinite(lat) ? lat : this.config.latitude;
      let nextLon = lon !== null && Number.isFinite(lon) ? lon : this.config.longitude;
      let nextElev = elev;
      let nextLabel = this.config.locationLabel;

      if (locationSource === 'manual') {
        if (this.pendingManualLabel) {
          nextLabel = this.pendingManualLabel;
        } else if (coordsChanged || !nextLabel || prevSource !== 'manual') {
          nextLabel = `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
        }
      } else if (locationSource === 'browser') {
        if (this.lastBrowserFix) {
          nextLat = this.lastBrowserFix.latitude;
          nextLon = this.lastBrowserFix.longitude;
          nextElev = this.lastBrowserFix.elevationFeet;
          nextLabel = this.lastBrowserFix.locationLabel;
        } else if (prevSource === 'manual') {
          // Never retain stale manual override coordinates/label when switching back to Browser Location
          nextLat = null;
          nextLon = null;
          nextLabel = '';
        }
      }

      this.config = {
        ...this.config,
        locationSource,
        skyTheme: String(fd.get('skyTheme') || 'auto'),
        windowMode: String(fd.get('windowMode') || 'desktopPinned'),
        units: String(fd.get('units') || 'imperial'),
        primaryProvider: String(fd.get('primaryProvider') || 'adsb.fi'),
        customProxyUrl: String(fd.get('customProxyUrl') || '').trim(),
        airplanesLiveKey: String(fd.get('airplanesLiveKey') || '').trim(),
        latitude: nextLat,
        longitude: nextLon,
        elevationFeet: nextElev,
        locationLabel: nextLabel,
        radiusKm: Number(fd.get('radiusKm') || 8),
        maxAltitudeFeet: maxAltRaw >= 45000 ? 0 : maxAltRaw,
        excludeGroundTraffic: fd.get('excludeGroundTraffic') === 'on',
        enrichRoutes: fd.get('enrichRoutes') === 'on',
        pollIntervalSeconds: Number(fd.get('pollIntervalSeconds') || 10),
      };

      this.pendingManualLabel = null;
      if (this.hasValidCoordinates()) {
        this.locationState = 'ready';
        this.locationError = null;
      } else {
        this.locationState = 'idle';
      }

      this._saveConfig();
      this.engine.config = { ...this.engine.config, ...this._engineConfig() };
      this.engine.resetTracking();
      this._applyTheme();
      this.sky.setDisplayOptions({ radiusKm: this.config.radiusKm, units: this.config.units });
      await closeDialogWithFallback(this.el.settingsDialog);

      if (locationSource === 'manual' && coordsChanged && /^-?\d/.test(nextLabel)) {
        this._reverseGeocodeAndLabel(this.config.latitude, this.config.longitude);
      } else if (locationSource === 'browser' && (!this.hasValidCoordinates() || prevSource === 'manual')) {
        this.requestBrowserLocation({ applyImmediately: true });
      }

      await this._activateCurrentMode();
    });
  }

  _bindDialogFallbacks() {
    const dialog = this.el.settingsDialog;

    this.el.settingsOpenBtn.addEventListener('click', () => {
      this._populateSettingsForm();
      if (!('commandForElement' in HTMLButtonElement.prototype) && !dialog.open) {
        dialog.showModal();
      }
    });

    this.el.settingsCloseBtn.addEventListener('click', (e) => {
      if (!supportsTopLayerExit() || !('commandForElement' in HTMLButtonElement.prototype)) {
        e.preventDefault();
        closeDialogWithFallback(dialog);
      }
    });

    dialog.addEventListener('cancel', (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        closeDialogWithFallback(dialog);
      }
    });

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e)) {
          closeDialogWithFallback(dialog);
        }
      });
    }
  }

  _syncLocationSourcePanels() {
    const selected =
      this.el.settingsForm.querySelector('input[name="locationSource"]:checked')?.value || 'browser';
    const isManual = selected === 'manual';
    this.el.browserLocationPanel.hidden = isManual;
    this.el.manualLocationPanel.hidden = !isManual;
    if (!isManual) {
      this.el.geocodeResults.hidden = true;
    }
  }

  _populateSettingsForm() {
    const form = this.el.settingsForm;
    const radio = form.querySelector(`input[name="locationSource"][value="${this.config.locationSource}"]`);
    if (radio) radio.checked = true;
    this._syncLocationSourcePanels();

    form.elements.skyTheme.value = this.config.skyTheme;
    form.elements.windowMode.value = this.config.windowMode;
    form.elements.units.value = this.config.units;
    form.elements.primaryProvider.value = this.config.primaryProvider;
    form.elements.customProxyUrl.value = this.config.customProxyUrl || '';
    form.elements.airplanesLiveKey.value = this.config.airplanesLiveKey || '';
    form.elements.latitude.value = this.hasValidCoordinates() ? this.config.latitude.toFixed(4) : '';
    form.elements.longitude.value = this.hasValidCoordinates() ? this.config.longitude.toFixed(4) : '';
    form.elements.elevationFeet.value = String(this.config.elevationFeet);
    form.elements.radiusKm.value = String(this.config.radiusKm);
    form.elements.maxAltitudeFeet.value = String(
      this.config.maxAltitudeFeet === 0 ? 45000 : this.config.maxAltitudeFeet,
    );
    form.elements.excludeGroundTraffic.checked = this.config.excludeGroundTraffic;
    form.elements.enrichRoutes.checked = this.config.enrichRoutes;
    form.elements.pollIntervalSeconds.value = String(this.config.pollIntervalSeconds);
    this.el.geocodeResults.hidden = true;
    this.el.geocodeResults.replaceChildren();
    this._updateSliderOutputs();

    if (this.locationError && this.config.locationSource === 'browser') {
      this.el.locationStatus.textContent = `Browser location unavailable (${this.locationError}). Switch to Manual Override to set your city or coordinates.`;
    } else if (this.hasValidCoordinates()) {
      const modeTag = this.config.locationSource === 'manual' ? 'Manual Override' : 'Browser Location';
      const place = this.config.locationLabel || `${this.config.latitude.toFixed(2)}, ${this.config.longitude.toFixed(2)}`;
      this.el.locationStatus.textContent = `Active (${modeTag}): ${place}. Outbound ADS-B queries round to 2 decimals (~1.1 km).`;
    } else {
      this.el.locationStatus.textContent =
        'Waiting for browser location permission, or switch to Manual Override to search any city, ZIP, or coordinates.';
    }
  }

  _updateSliderOutputs() {
    const radiusKm = Number(this.el.radiusInput.value);
    if (this.config.units === 'metric') {
      this.el.radiusOutput.textContent = `${radiusKm.toFixed(1)} km`;
    } else {
      const mi = radiusKm * 0.621371;
      this.el.radiusOutput.textContent = `${mi.toFixed(1)} mi (${radiusKm.toFixed(1)} km)`;
    }
    const maxAlt = Number(this.el.maxAltInput.value);
    this.el.maxAltOutput.textContent =
      maxAlt >= 45000 ? 'Unlimited' : formatAltitude(maxAlt, this.config.units);
  }

  requestBrowserLocation({ applyImmediately = true } = {}) {
    if (!navigator.geolocation) {
      this.locationState = 'error';
      this.locationError = 'Geolocation API not supported in this browser';
      this.el.locationStatus.textContent = `${this.locationError}. Switch to Manual Override.`;
      this.renderUI();
      return;
    }

    this.locationState = 'locating';
    this.locationError = null;
    this.el.locationStatus.textContent = 'Requesting current location from your browser…';
    this.renderUI();

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(4));
        const lon = Number(pos.coords.longitude.toFixed(4));
        const elevFeet =
          typeof pos.coords.altitude === 'number' && Number.isFinite(pos.coords.altitude)
            ? Math.max(0, Math.round(pos.coords.altitude / 0.3048))
            : this.config.elevationFeet;

        this.locationState = 'ready';
        this.locationError = null;
        this.lastBrowserFix = {
          latitude: lat,
          longitude: lon,
          elevationFeet: elevFeet,
          locationLabel: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
        };

        // Populate form fields cleanly
        this.el.latInput.value = lat.toFixed(4);
        this.el.lonInput.value = lon.toFixed(4);
        this.el.elevInput.value = String(elevFeet);

        if (applyImmediately) {
          this.config.locationSource = 'browser';
          this.config.latitude = lat;
          this.config.longitude = lon;
          this.config.elevationFeet = elevFeet;
          this.config.locationLabel = this.lastBrowserFix.locationLabel;
          this._saveConfig();
          this.engine.config = { ...this.engine.config, ...this._engineConfig() };
          this.engine.resetTracking();
          this.renderUI();

          if (this.config.mode === 'live') {
            this._startLivePolling();
          }
        }

        const label = await this._reverseGeocode(lat, lon);
        if (this.lastBrowserFix) {
          this.lastBrowserFix.locationLabel = label;
        }
        if (applyImmediately && this.config.locationSource === 'browser') {
          this.config.locationLabel = label;
          this._saveConfig();
          this.renderUI();
        }
        this.el.locationStatus.textContent = applyImmediately
          ? `Using browser location: ${label} (${lat.toFixed(3)}, ${lon.toFixed(3)}).`
          : `Browser location found: ${label} (${lat.toFixed(3)}, ${lon.toFixed(3)}). Click Save & Apply.`;
      },
      (err) => {
        this.locationState = 'error';
        const reason =
          err.code === 1
            ? 'Permission denied'
            : err.code === 2
              ? 'Position unavailable'
              : err.code === 3
                ? 'Request timed out'
                : err.message || 'Unavailable';
        this.locationError = reason;
        this.el.locationStatus.textContent = `Browser location unavailable (${reason}). Switch to Manual Override to enter your city or coordinates.`;
        this.renderUI();
      },
      {
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 300000,
      },
    );
  }

  async _reverseGeocode(lat, lon) {
    const qLat = Number(lat).toFixed(2);
    const qLon = Number(lon).toFixed(2);
    try {
      if (this.hasLocalProxy) {
        const resp = await fetch(`./api/reverse-geocode?lat=${encodeURIComponent(qLat)}&lon=${encodeURIComponent(qLon)}`);
        const data = await resp.json();
        if (resp.ok && data.label) return data.label;
      } else {
        const resp = await fetch(
          `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(qLat)}&lon=${encodeURIComponent(qLon)}&format=json&zoom=10`,
          { headers: { Accept: 'application/json' } },
        );
        const data = await resp.json();
        const addr = data?.address || {};
        const city =
          addr.city || addr.town || addr.village || addr.hamlet || addr.municipality || addr.county;
        const iso = addr['ISO3166-2-lvl4'] || '';
        const stateAbbr = iso.includes('-') ? iso.split('-')[1] : addr.state || '';
        const parts = [city, stateAbbr].filter(Boolean);
        if (parts.length > 0) return parts.join(', ');
        if (addr.country) return addr.country;
      }
    } catch {
      // Fallback to rounded coords
    }
    return `${qLat}, ${qLon}`;
  }

  async _reverseGeocodeAndLabel(lat, lon) {
    const label = await this._reverseGeocode(lat, lon);
    if (
      this.config.latitude !== null &&
      Math.abs(this.config.latitude - lat) < 0.001 &&
      Math.abs(this.config.longitude - lon) < 0.001
    ) {
      this.config.locationLabel = label;
      this._saveConfig();
      this.renderUI();
    }
  }

  async _searchManualLocation() {
    const query = this.el.locationSearchInput.value.trim();
    if (query.length < 2) {
      this.el.locationStatus.textContent = 'Enter at least 2 characters (e.g., city name, address, or ZIP code).';
      return;
    }

    this.el.locationSearchBtn.disabled = true;
    this.el.locationStatus.textContent = `Searching for "${query}"…`;
    this.el.geocodeResults.replaceChildren();
    this.el.geocodeResults.hidden = true;

    try {
      let results = [];
      if (this.hasLocalProxy) {
        const resp = await fetch(`./api/geocode?q=${encodeURIComponent(query)}`);
        const data = await resp.json();
        if (!resp.ok || data.error) throw new Error(data.error || 'Search failed');
        results = data.results || [];
      } else {
        const resp = await fetch(
          `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=5&addressdetails=1`,
          { headers: { Accept: 'application/json' } },
        );
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const rawItems = await resp.json();
        results = (rawItems || []).map((item) => {
          const addr = item.address || {};
          const city =
            addr.city || addr.town || addr.village || addr.hamlet || addr.municipality || addr.county;
          const shortParts = [city, addr.state].filter(Boolean);
          if (shortParts.length === 0 && addr.country) shortParts.push(addr.country);
          return {
            label: shortParts.join(', ') || item.display_name || query,
            displayName: item.display_name || query,
            latitude: Number(Number(item.lat).toFixed(4)),
            longitude: Number(Number(item.lon).toFixed(4)),
          };
        });
      }
      if (results.length === 0) {
        this.el.locationStatus.textContent = `No locations found for "${query}". Try a city and state/country, or enter coordinates directly.`;
        return;
      }

      const selectPlace = (place) => {
        this.el.latInput.value = Number(place.latitude).toFixed(4);
        this.el.lonInput.value = Number(place.longitude).toFixed(4);
        this.pendingManualLabel = place.label;
        const manualRadio = this.el.settingsForm.querySelector('input[name="locationSource"][value="manual"]');
        if (manualRadio) manualRadio.checked = true;
        this._syncLocationSourcePanels();
        this.el.geocodeResults.hidden = true;
        this.el.locationStatus.textContent = `Selected ${place.label} (${place.latitude.toFixed(3)}, ${place.longitude.toFixed(3)}). Click Save & Apply.`;
      };

      if (results.length === 1) {
        selectPlace(results[0]);
        return;
      }

      for (const place of results) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'geocode-option';

        const titleSpan = document.createElement('span');
        titleSpan.className = 'geocode-option-title';
        titleSpan.textContent = place.label;

        const subSpan = document.createElement('span');
        subSpan.className = 'geocode-option-sub';
        subSpan.textContent = place.displayName;

        btn.append(titleSpan, subSpan);
        btn.addEventListener('click', () => selectPlace(place));
        li.appendChild(btn);
        this.el.geocodeResults.appendChild(li);
      }

      this.el.geocodeResults.hidden = false;
      this.el.locationStatus.textContent = `Select a matching location below (${results.length} found):`;
    } catch (err) {
      this.el.locationStatus.textContent = `Location search failed (${err.message}). You can enter Latitude and Longitude directly below.`;
    } finally {
      this.el.locationSearchBtn.disabled = false;
    }
  }

  _syncToolbarStates() {
    for (const btn of document.querySelectorAll('[data-mode]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === this.config.mode));
    }
    for (const btn of document.querySelectorAll('[data-density]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.density === this.config.cardDensity));
    }
  }

  async _activateCurrentMode() {
    this._stopPolling();
    this.engine.resetTracking();
    this.sky.clearEntities();
    this.statusError = null;

    if (this.config.mode === 'demo') {
      this._runDemoScene();
    } else {
      await this._startLivePolling();
    }
  }

  _runDemoScene() {
    const refLat = this.hasValidCoordinates() ? this.config.latitude : 40.0;
    const refLon = this.hasValidCoordinates() ? this.config.longitude : -75.0;
    this.engine.config = { ...this.engine.config, ...this._engineConfig() };
    const payload = buildDemoPayload(refLat, refLon);
    const { active } = this.engine.evaluate(payload, false);
    this.overheadAircraft = active;
    if (!this.selectedHexId || !active.some((a) => a.hexId === this.selectedHexId)) {
      this.selectedHexId = active[0]?.hexId || null;
    }
    this.sky.setDisplayOptions({
      radiusKm: this.config.radiusKm,
      units: this.config.units,
      selectedHexId: this.selectedHexId,
      isDemoMode: true,
    });
    this.sky.syncAircraft(active, { isDemo: true });
    this.renderUI();
  }

  async _startLivePolling() {
    this._stopPolling();
    if (!this.hasValidCoordinates()) {
      this.overheadAircraft = [];
      this.sky.clearEntities();
      this.renderUI();
      return;
    }
    await this.pollLiveNow();
    const intervalMs = Math.max(3, this.config.pollIntervalSeconds) * 1000;
    this.pollTimer = window.setInterval(() => {
      if (!document.hidden && this.config.mode === 'live' && this.hasValidCoordinates()) {
        this.pollLiveNow();
      }
    }, intervalMs);
  }

  _stopPolling() {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.pollAbort) {
      this.pollAbort.abort();
      this.pollAbort = null;
    }
  }

  async pollLiveNow() {
    if (this.isPolling || this.config.mode !== 'live') return;
    if (!this.hasValidCoordinates()) {
      if (this.config.locationSource === 'browser') {
        this.requestBrowserLocation({ applyImmediately: true });
      } else {
        this._openSettingsModal({ focusManual: true });
      }
      return;
    }

    this.isPolling = true;
    this.el.refreshBtn.disabled = true;
    this.pollAbort = new AbortController();

    try {
      const qs = new URLSearchParams({
        lat: String(this.config.latitude),
        lon: String(this.config.longitude),
        radius_km: String(this.config.radiusKm),
        provider: this.config.primaryProvider,
        round: '2',
      });

      let payload;
      let usedProvider = this.config.primaryProvider;

      if (this.hasLocalProxy) {
        const resp = await fetch(`./api/adsb?${qs.toString()}`, { signal: this.pollAbort.signal });
        const data = await resp.json();
        if (!resp.ok || data.error) {
          throw new Error(data.error || `HTTP ${resp.status}`);
        }
        payload = data.payload;
        usedProvider = data.provider || this.config.primaryProvider;
      } else if (this.config.customProxyUrl) {
        const sep = this.config.customProxyUrl.includes('?') ? '&' : '?';
        const resp = await fetch(`${this.config.customProxyUrl}${sep}${qs.toString()}`, {
          signal: this.pollAbort.signal,
        });
        const data = await resp.json();
        if (!resp.ok || data.error) {
          throw new Error(data.error || `HTTP ${resp.status}`);
        }
        payload = data.payload || data;
        usedProvider = data.provider || 'custom proxy';
      } else if (this.config.airplanesLiveKey) {
        const qLat = Number(this.config.latitude).toFixed(2);
        const qLon = Number(this.config.longitude).toFixed(2);
        const queryNM = Math.max(1, Math.ceil((this.config.radiusKm + 1.5) / 1.852));
        const resp = await fetch(
          `https://api.airplanes.live/v2/point/${qLat}/${qLon}/${queryNM}`,
          {
            signal: this.pollAbort.signal,
            headers: { 'X-API-Key': this.config.airplanesLiveKey },
          },
        );
        if (!resp.ok) throw new Error(`airplanes.live HTTP ${resp.status}`);
        payload = await resp.json();
        usedProvider = 'airplanes.live';
      } else {
        throw new Error('Static hosting: free ADS-B feeds block direct browser CORS — click Watch Demo, run web/server.py locally, or add a proxy URL / airplanes.live key in Settings');
      }

      this.activeProvider = usedProvider;
      this.engine.config = { ...this.engine.config, ...this._engineConfig() };
      const { active } = this.engine.evaluate(payload, true);
      this.overheadAircraft = active;
      this.statusError = null;

      if (!this.selectedHexId || !active.some((a) => a.hexId === this.selectedHexId)) {
        this.selectedHexId = active[0]?.hexId || null;
      }

      for (const ac of this.overheadAircraft) {
        if (ac.callsign && this.routeCache.has(ac.callsign)) {
          ac.route = this.routeCache.get(ac.callsign);
        }
      }

      this.sky.setDisplayOptions({
        radiusKm: this.config.radiusKm,
        units: this.config.units,
        selectedHexId: this.selectedHexId,
        isDemoMode: false,
      });
      this.sky.syncAircraft(active, { isDemo: false });
      this.renderUI();

      if (this.config.enrichRoutes) {
        this._enrichRoutesForActive();
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      this.statusError = err.message || 'Feed unavailable';
      this.renderUI();
    } finally {
      this.pollAbort = null;
      this.isPolling = false;
      this.el.refreshBtn.disabled = false;
    }
  }

  async _enrichRoutesForActive() {
    const candidates = this.overheadAircraft.filter(
      (ac) =>
        ac.callsign &&
        /^[A-Z]{3}\d+[A-Z]?$/i.test(ac.callsign) &&
        !this.routeCache.has(ac.callsign),
    );
    if (candidates.length === 0) return;

    await Promise.all(
      candidates.slice(0, 4).map(async (ac) => {
        try {
          let route = null;
          if (this.hasLocalProxy) {
            const resp = await fetch(`./api/route?callsign=${encodeURIComponent(ac.callsign)}`);
            const data = await resp.json();
            route = data.route || null;
          } else {
            const resp = await fetch(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(ac.callsign)}`);
            if (resp.ok) {
              const data = await resp.json();
              const fr = data?.response?.flightroute;
              const orig = fr?.origin?.iata_code || fr?.origin?.icao_code;
              const dest = fr?.destination?.iata_code || fr?.destination?.icao_code;
              if (orig && dest) route = `${orig} → ${dest}`;
            }
          }
          this.routeCache.set(ac.callsign, route);
          ac.route = route;
        } catch {
          this.routeCache.set(ac.callsign, null);
        }
      }),
    );
    this.renderUI();
  }

  renderUI() {
    const active = this.overheadAircraft;
    const focused = active.find((a) => a.hexId === this.selectedHexId) || active[0] || null;
    const isDemo = this.config.mode === 'demo';
    const hasCoords = this.hasValidCoordinates();

    // Top bar status badge
    if (isDemo) {
      this.el.statusDot.dataset.state = 'demo';
      this.el.statusText.textContent = `Demo Sky · ${active.length} aloft`;
    } else if (!hasCoords) {
      this.el.statusDot.dataset.state = this.locationState === 'error' ? 'error' : 'demo';
      this.el.statusText.textContent =
        this.locationState === 'locating' ? 'Locating browser…' : 'Location needed';
    } else if (this.statusError) {
      this.el.statusDot.dataset.state = 'error';
      this.el.statusText.textContent = 'Reconnecting…';
    } else {
      this.el.statusDot.dataset.state = 'live';
      this.el.statusText.textContent =
        active.length > 0
          ? `Live · ${active.length} overhead (${this.activeProvider})`
          : `Live · Sky clear (${this.activeProvider})`;
    }

    // Location footnote pill
    const radiusLabel =
      this.config.units === 'metric'
        ? `${this.config.radiusKm.toFixed(1)} km`
        : `${(this.config.radiusKm * 0.621371).toFixed(1)} mi`;

    if (hasCoords) {
      const place =
        this.config.locationLabel || `${this.config.latitude.toFixed(2)}, ${this.config.longitude.toFixed(2)}`;
      const srcTag = this.config.locationSource === 'manual' ? 'Manual' : 'Browser';
      this.el.locationFootnote.textContent = `${place} (${srcTag}) · ${radiusLabel}`;
    } else if (this.locationState === 'locating') {
      this.el.locationFootnote.textContent = 'Finding browser location…';
    } else {
      this.el.locationFootnote.textContent = 'Set your location';
    }

    // Nearby aircraft switcher strip
    this.el.nearbyStrip.replaceChildren();
    if (active.length > 1) {
      this.el.nearbyStrip.hidden = false;
      for (const ac of active.slice(0, 5)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'nearby-chip';
        btn.setAttribute('aria-pressed', String(ac.hexId === focused?.hexId));

        const dot = document.createElement('span');
        dot.className = 'chip-dot';
        dot.setAttribute('aria-hidden', 'true');

        const shortTitle = ac.displayTitle.replace(/\s+Helicopter$/i, '');
        const text = document.createTextNode(
          `${shortTitle} · ${formatAltitude(ac.altitudeFeet, this.config.units)}`,
        );
        btn.append(dot, text);
        btn.addEventListener('click', () => {
          this.selectedHexId = ac.hexId;
          this.sky.setDisplayOptions({ selectedHexId: ac.hexId });
          this.renderUI();
        });
        this.el.nearbyStrip.appendChild(btn);
      }
    } else {
      this.el.nearbyStrip.hidden = true;
    }

    // Visibility mode handling (Desktop Pinned vs Auto-HUD)
    this.el.card.dataset.density = this.config.cardDensity;
    if (!focused) {
      // Never auto-hide if the user needs to grant or set location
      const needsLocation = !isDemo && !hasCoords;
      if (this.config.windowMode === 'autoHideHUD' && !needsLocation) {
        hideCardWithFallback(this.el.card);
      } else {
        showCardWithFallback(this.el.card);
        this.el.card.dataset.idle = 'true';
        this.el.cardActive.hidden = true;
        this.el.cardIdle.hidden = false;

        if (needsLocation) {
          this.el.idleMessage.textContent =
            this.locationState === 'locating'
              ? 'Requesting your current browser location…'
              : `Location needed (${this.locationError || 'allow browser location or enter manually'})`;
          this.el.locateInlineBtn.hidden = this.locationState === 'locating';
          this.el.manualInlineBtn.hidden = false;
          this.el.tryDemoInlineBtn.hidden = false;
        } else {
          this.el.idleMessage.textContent = this.statusError
            ? `Reconnecting to ADS-B feed… (${this.statusError})`
            : `Sky clear within ${radiusLabel}`;
          this.el.locateInlineBtn.hidden = true;
          this.el.manualInlineBtn.hidden = true;
          this.el.tryDemoInlineBtn.hidden = isDemo;
        }
      }
      document.title = needsLocation ? 'Flyover — Set Location' : 'Flyover — Sky Clear';
      return;
    }

    showCardWithFallback(this.el.card);
    delete this.el.card.dataset.idle;
    this.el.cardActive.hidden = false;
    this.el.cardIdle.hidden = true;

    this.el.medallion.dataset.category = focused.category;
    this.el.medallion.replaceChildren(createMedallionSVG(focused.category));

    const altStr = formatAltitudeWithTrend(
      focused.altitudeFeet,
      focused.verticalRateFpm,
      this.config.units,
    );
    const distStr = formatDistanceWithBearing(
      focused.distanceMeters,
      focused.bearingDegrees,
      this.config.units,
    );

    if (this.config.cardDensity === 'minimal') {
      this.el.title.textContent = `${focused.displayTitle} · ${altStr}`;
      this.el.milBadge.hidden = true;
      this.el.nearbyBadge.hidden = active.length <= 1;
      if (active.length > 1) this.el.nearbyBadge.textContent = `+${active.length - 1}`;
      this.el.distance.textContent = '';
      this.el.subtitle.hidden = true;
      this.el.details.hidden = true;
    } else {
      this.el.title.textContent = focused.displayTitle;
      this.el.milBadge.hidden =
        !focused.isMilitary || focused.displayTitle.toLowerCase().includes('military');
      this.el.nearbyBadge.hidden = active.length <= 1;
      if (active.length > 1) this.el.nearbyBadge.textContent = `+${active.length - 1}`;
      this.el.distance.textContent = distStr;

      const subParts = [];
      if (focused.operatorName) subParts.push(focused.operatorName);
      if (focused.route) subParts.push(focused.route);
      subParts.push(altStr);
      if (focused.trackDegrees != null) {
        subParts.push(`Heading ${compassDirection(focused.trackDegrees)}`);
      }
      this.el.subtitle.textContent = subParts.join(' · ');
      this.el.subtitle.hidden = false;

      if (this.config.cardDensity === 'detailed') {
        const metaParts = [];
        if (focused.callsign) metaParts.push(focused.callsign);
        if (focused.registration && focused.registration !== focused.callsign) {
          metaParts.push(focused.registration);
        }
        if (focused.typeCode) metaParts.push(focused.typeCode);
        const speedStr = formatSpeed(focused.groundSpeedKnots, this.config.units);
        if (speedStr) metaParts.push(speedStr);
        if (focused.squawk) metaParts.push(`SQK ${focused.squawk}`);
        this.el.metaLine.textContent = metaParts.join(' · ');
        const mapLat = hasCoords ? this.config.latitude : 40.0;
        const mapLon = hasCoords ? this.config.longitude : -75.0;
        this.el.mapLink.href = isDemo
          ? `https://globe.adsb.fi/?lat=${mapLat}&lon=${mapLon}&zoom=11`
          : `https://globe.adsb.fi/?icao=${encodeURIComponent(focused.hexId)}`;
        this.el.details.hidden = false;
      } else {
        this.el.details.hidden = true;
      }
    }

    document.title = `${focused.displayTitle} | Flyover`;

    if (focused.hexId !== this.lastAnnouncedHex) {
      this.lastAnnouncedHex = focused.hexId;
      this.el.srAnnouncer.textContent = `Overhead aircraft: ${focused.displayTitle}, ${altStr}, ${distStr}.`;
    }
  }
}

const app = new FlyoverWebApp();
app.init();
