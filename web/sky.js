/**
 * Flyover Sky Renderer — Minimalistic artistic depiction of overhead aircraft
 * gliding across the viewport along their real compass headings with silk
 * contrails, spinning rotor halos, soft altitude shadows, clouds, and hit-testing.
 */

import { formatAltitude } from './engine.js';

const KNOTS_TO_MPS = 0.514444;
const MAX_TRAIL_POINTS = 72;

const CATEGORY_COLORS = {
  helicopter: { day: '#d95d0b', night: '#ff9d4d' },
  commercialJet: { day: '#0d56bd', night: '#82c2ff' },
  regionalTurboprop: { day: '#0a7f7a', night: '#5ae5d2' },
  businessJet: { day: '#6438cc', night: '#c2a6ff' },
  lightProp: { day: '#157a40', night: '#79ebaa' },
  military: { day: '#3e42ba', night: '#a5abff' },
  gliderOrBalloon: { day: '#0b7d99', night: '#7ce3fa' },
  uav: { day: '#bd2874', night: '#ff8ec9' },
  unknown: { day: '#2b425e', night: '#c4d6ef' },
};

export class SkyRenderer {
  constructor(canvas, { onSelectAircraft }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelectAircraft = onSelectAircraft;

    this.width = 0;
    this.height = 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.entities = new Map(); // hexId -> visual flight state
    this.selectedHexId = null;
    this.hoveredHexId = null;
    this.radiusKm = 5.0;
    this.units = 'imperial';
    this.isDemoMode = true;
    this.isMotionPaused = false;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.darkModeQuery = window.matchMedia('(prefers-color-scheme: dark)');

    this.rafId = null;
    this.lastFrameMs = 0;
    this.elapsedSec = 0;

    // Soft minimalist ambient clouds and quiet night stars
    this.clouds = [
      { x: 0.16, y: 0.24, rx: 220, ry: 56, speed: 5.2, alpha: 0.26 },
      { x: 0.72, y: 0.19, rx: 280, ry: 68, speed: 3.6, alpha: 0.22 },
      { x: 0.45, y: 0.46, rx: 320, ry: 74, speed: 2.8, alpha: 0.16 },
      { x: 0.86, y: 0.62, rx: 240, ry: 58, speed: 4.1, alpha: 0.15 },
    ];
    this.stars = Array.from({ length: 48 }, (_, i) => ({
      x: ((i * 197.3) % 100) / 100,
      y: ((i * 73.1 + 11) % 68) / 100,
      r: 0.7 + ((i * 19) % 10) * 0.11,
      alpha: 0.18 + ((i * 31) % 10) * 0.045,
    }));

    this.resize();
    this._bindEvents();
  }

  _bindEvents() {
    window.addEventListener('resize', () => this.resize());

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    motionQuery.addEventListener('change', (e) => {
      this.reducedMotion = e.matches;
      this.renderStaticFrame();
    });

    this.darkModeQuery.addEventListener('change', () => {
      if (this.shouldFreezeAnimation()) this.renderStaticFrame();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const hit = this._hitTest(e.clientX, e.clientY);
      if (hit !== this.hoveredHexId) {
        this.hoveredHexId = hit;
        this.canvas.style.cursor = hit ? 'pointer' : 'default';
        if (this.shouldFreezeAnimation()) this.renderStaticFrame();
      }
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      const hit = this._hitTest(e.clientX, e.clientY);
      if (hit && this.onSelectAircraft) {
        this.onSelectAircraft(hit);
      }
    });
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.shouldFreezeAnimation()) {
      this.renderStaticFrame();
    }
  }

  isDarkSky() {
    const theme = document.documentElement.dataset.skyTheme || 'auto';
    if (theme === 'day') return false;
    if (theme === 'night' || theme === 'dusk') return true;
    return this.darkModeQuery.matches;
  }

  isDuskSky() {
    return (document.documentElement.dataset.skyTheme || 'auto') === 'dusk';
  }

  shouldFreezeAnimation() {
    return this.isMotionPaused || this.reducedMotion;
  }

  setMotionPaused(paused) {
    this.isMotionPaused = paused;
    if (this.shouldFreezeAnimation()) {
      this.stop();
      this.renderStaticFrame();
    } else {
      this.start();
    }
  }

  setDisplayOptions({ radiusKm, units, selectedHexId, isDemoMode }) {
    if (radiusKm != null) this.radiusKm = radiusKm;
    if (units != null) this.units = units;
    if (selectedHexId !== undefined) this.selectedHexId = selectedHexId;
    if (isDemoMode != null) this.isDemoMode = isDemoMode;
    if (this.shouldFreezeAnimation()) this.renderStaticFrame();
  }

  /**
   * Synchronize aircraft entities from live ADS-B poll or demo choreography.
   */
  syncAircraft(aircraftList, { isDemo = false } = {}) {
    this.isDemoMode = isDemo;
    const seen = new Set();
    const { cx, cy, radarRadiusPx } = this._stageMetrics();
    const maxRangeM = Math.max(1000, this.radiusKm * 1000);

    for (const ac of aircraftList) {
      seen.add(ac.hexId);
      const bearingRad = ((ac.bearingDegrees - 90) * Math.PI) / 180;
      const frac = Math.min(1.18, ac.distanceMeters / maxRangeM);
      const targetX = cx + Math.cos(bearingRad) * frac * radarRadiusPx;
      const targetY = cy + Math.sin(bearingRad) * frac * radarRadiusPx;
      const headingDeg = ac.trackDegrees ?? ((ac.bearingDegrees + 180) % 360);

      const existing = this.entities.get(ac.hexId);
      if (existing) {
        existing.aircraft = ac;
        existing.targetX = targetX;
        existing.targetY = targetY;
        existing.headingDeg = headingDeg;
        existing.opacityTarget = 1;
      } else {
        // Seed a short artistic initial contrail behind the aircraft so entry looks graceful immediately
        const trail = [];
        const backRad = ((headingDeg + 90) * Math.PI) / 180;
        const seedSteps = ac.category === 'commercialJet' ? 28 : 16;
        for (let i = seedSteps; i >= 0; i--) {
          trail.push({
            x: targetX + Math.cos(backRad) * (i * 5.2),
            y: targetY + Math.sin(backRad) * (i * 5.2),
          });
        }
        this.entities.set(ac.hexId, {
          aircraft: ac,
          x: targetX,
          y: targetY,
          targetX,
          targetY,
          headingDeg,
          rotorAngle: Math.random() * Math.PI * 2,
          opacity: 0.05,
          opacityTarget: 1,
          trail,
        });
      }
    }

    // Smoothly fade out aircraft that left the overhead zone
    for (const [hexId, entity] of this.entities.entries()) {
      if (!seen.has(hexId)) {
        entity.opacityTarget = 0;
      }
    }

    if (this.shouldFreezeAnimation()) {
      for (const entity of this.entities.values()) {
        entity.x = entity.targetX;
        entity.y = entity.targetY;
        entity.opacity = entity.opacityTarget;
      }
      this.renderStaticFrame();
    }
  }

  clearEntities() {
    this.entities.clear();
    if (this.shouldFreezeAnimation()) this.renderStaticFrame();
  }

  start() {
    if (this.rafId !== null || this.shouldFreezeAnimation()) return;
    this.lastFrameMs = performance.now();
    const tick = (nowMs) => {
      const dt = Math.min(0.08, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;
      this.elapsedSec += dt;
      this._step(dt);
      this._draw();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  renderStaticFrame() {
    this._draw();
  }

  _stageMetrics() {
    const cx = this.width * 0.5;
    // Keep radar safely framed between floating top bar and bottom glossy widget dock
    const topSafe = this.width < 920 ? 116 : 82;
    const bottomSafe = 228;
    const availableH = Math.max(220, this.height - topSafe - bottomSafe);
    const cy = topSafe + availableH * 0.5;
    const radarRadiusPx = Math.min(this.width * 0.40, availableH * 0.44);
    return { cx, cy, radarRadiusPx };
  }

  _step(dt) {
    const { radarRadiusPx } = this._stageMetrics();
    const metersPerPx = (this.radiusKm * 1000) / Math.max(120, radarRadiusPx);

    // Drift soft clouds gently across the horizon
    for (const cloud of this.clouds) {
      cloud.x += (cloud.speed * dt) / Math.max(800, this.width);
      if (cloud.x > 1.25) cloud.x = -0.25;
    }

    for (const [hexId, ent] of this.entities.entries()) {
      // Smooth opacity fade in/out
      ent.opacity += (ent.opacityTarget - ent.opacity) * Math.min(1, dt * 3.8);
      if (ent.opacityTarget === 0 && ent.opacity < 0.02) {
        this.entities.delete(hexId);
        continue;
      }

      const ac = ent.aircraft;
      const trackRad = ((ent.headingDeg - 90) * Math.PI) / 180;

      if (this.isDemoMode) {
        // Cinematic continuous glide across the full viewport
        const speedPxPerSec = ac.category === 'helicopter' ? 38 : ac.category === 'lightProp' ? 34 : 58;
        ent.x += Math.cos(trackRad) * speedPxPerSec * dt;
        ent.y += Math.sin(trackRad) * speedPxPerSec * dt;

        // Wrap smoothly around viewport margins so aircraft gracefully enter from across the sky
        const pad = 110;
        let wrapped = false;
        if (ent.x > this.width + pad) { ent.x = -pad; wrapped = true; }
        else if (ent.x < -pad) { ent.x = this.width + pad; wrapped = true; }
        if (ent.y > this.height + pad) { ent.y = -pad; wrapped = true; }
        else if (ent.y < -pad) { ent.y = this.height + pad; wrapped = true; }
        if (wrapped) {
          ent.trail = [{ x: ent.x, y: ent.y }];
        }
      } else {
        // Real-time velocity extrapolation + silky convergence toward live ADS-B target
        const speedMps = (ac.groundSpeedKnots ?? 130) * KNOTS_TO_MPS;
        const speedPx = Math.min(52, Math.max(8, speedMps / Math.max(4, metersPerPx)));
        ent.targetX += Math.cos(trackRad) * speedPx * dt;
        ent.targetY += Math.sin(trackRad) * speedPx * dt;
        ent.x += (ent.targetX - ent.x) * Math.min(1, dt * 2.4);
        ent.y += (ent.targetY - ent.y) * Math.min(1, dt * 2.4);
      }

      if (ac.category === 'helicopter') {
        ent.rotorAngle = (ent.rotorAngle + dt * 11.5) % (Math.PI * 2);
      }

      const lastPt = ent.trail[ent.trail.length - 1];
      if (!lastPt || Math.hypot(ent.x - lastPt.x, ent.y - lastPt.y) >= 4.5) {
        ent.trail.push({ x: ent.x, y: ent.y });
        if (ent.trail.length > MAX_TRAIL_POINTS) {
          ent.trail.shift();
        }
      }
    }
  }

  _hitTest(clientX, clientY) {
    let bestHex = null;
    let bestDist = 34;
    for (const [hexId, ent] of this.entities.entries()) {
      if (ent.opacity < 0.2) continue;
      const d = Math.hypot(clientX - ent.x, clientY - ent.y);
      if (d < bestDist) {
        bestDist = d;
        bestHex = hexId;
      }
    }
    return bestHex;
  }

  _draw() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    const isDark = this.isDarkSky();
    const isDusk = this.isDuskSky();

    if (isDark && !isDusk) {
      this._drawStars(ctx);
    }
    this._drawClouds(ctx, isDark, isDusk);
    this._drawHorizonRings(ctx, isDark);

    // Draw higher-altitude aircraft first so lower, closer aircraft glide visually above
    const ordered = Array.from(this.entities.values()).sort(
      (a, b) => (b.aircraft.altitudeFeet ?? 10000) - (a.aircraft.altitudeFeet ?? 10000),
    );

    for (const ent of ordered) {
      this._drawTrail(ctx, ent, isDark);
    }
    for (const ent of ordered) {
      this._drawAircraft(ctx, ent, isDark);
    }
  }

  _drawStars(ctx) {
    ctx.save();
    for (const s of this.stars) {
      ctx.fillStyle = `rgba(225, 240, 255, ${s.alpha})`;
      ctx.beginPath();
      ctx.arc(s.x * this.width, s.y * this.height, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawClouds(ctx, isDark, isDusk) {
    ctx.save();
    for (const c of this.clouds) {
      const cx = c.x * this.width;
      const cy = c.y * this.height;
      const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, c.rx);
      if (isDusk) {
        grad.addColorStop(0, `rgba(255, 206, 178, ${c.alpha * 0.72})`);
        grad.addColorStop(1, 'rgba(255, 206, 178, 0)');
      } else if (isDark) {
        grad.addColorStop(0, `rgba(110, 155, 225, ${c.alpha * 0.36})`);
        grad.addColorStop(1, 'rgba(110, 155, 225, 0)');
      } else {
        grad.addColorStop(0, `rgba(255, 255, 255, ${c.alpha * 1.45})`);
        grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      }

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, c.ry / c.rx);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, c.rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  _drawHorizonRings(ctx, isDark) {
    const { cx, cy, radarRadiusPx } = this._stageMetrics();
    const ringColor = isDark ? 'rgba(190, 220, 255, 0.11)' : 'rgba(20, 56, 102, 0.10)';
    const labelColor = isDark ? 'rgba(190, 220, 255, 0.34)' : 'rgba(22, 54, 96, 0.34)';

    ctx.save();
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 1;

    for (const frac of [0.34, 0.67, 1.0]) {
      ctx.beginPath();
      if (frac === 1.0) ctx.setLineDash([4, 6]);
      else ctx.setLineDash([]);
      ctx.arc(cx, cy, radarRadiusPx * frac, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Minimal compass cardinal whispers
    ctx.fillStyle = labelColor;
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cardinals = [
      ['N', 0, -radarRadiusPx - 14],
      ['E', radarRadiusPx + 14, 0],
      ['S', 0, radarRadiusPx + 14],
      ['W', -radarRadiusPx - 14, 0],
    ];
    for (const [text, dx, dy] of cardinals) {
      ctx.fillText(text, cx + dx, cy + dy);
    }

    // Subtle observer nadir point in center
    ctx.fillStyle = isDark ? 'rgba(130, 195, 255, 0.55)' : 'rgba(0, 88, 200, 0.45)';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = isDark ? 'rgba(130, 195, 255, 0.25)' : 'rgba(0, 88, 200, 0.2)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  }

  _drawTrail(ctx, ent, isDark) {
    const pts = ent.trail;
    if (pts.length < 2) return;

    const ac = ent.aircraft;
    const isJet = ac.category === 'commercialJet' || ac.category === 'businessJet' || ac.category === 'military';
    const isHeli = ac.category === 'helicopter';
    const isSelected = ac.hexId === this.selectedHexId;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawRibbon = (offsetPerp, baseWidth, maxAlpha) => {
      const perpRad = (ent.headingDeg * Math.PI) / 180;
      const ox = Math.cos(perpRad) * offsetPerp;
      const oy = Math.sin(perpRad) * offsetPerp;

      for (let i = 1; i < pts.length; i++) {
        const t = i / pts.length; // 0 = oldest tail, 1 = nearest aircraft
        const alpha = t * t * maxAlpha * ent.opacity * (isSelected ? 1.25 : 0.85);
        const width = baseWidth * (0.4 + (1 - t) * 1.45);
        ctx.strokeStyle = isDark
          ? `rgba(228, 242, 255, ${Math.min(0.62, alpha)})`
          : `rgba(255, 255, 255, ${Math.min(0.85, alpha * 1.3)})`;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(pts[i - 1].x + ox, pts[i - 1].y + oy);
        ctx.lineTo(pts[i].x + ox, pts[i].y + oy);
        ctx.stroke();
      }
    };

    if (isJet) {
      // Soft atmospheric contrail halo + crisp silk twin ribbons behind engines
      drawRibbon(-5.8, 5.2, 0.14);
      drawRibbon(5.8, 5.2, 0.14);
      drawRibbon(-5.8, 2.0, 0.48);
      drawRibbon(5.8, 2.0, 0.48);
    } else if (isHeli) {
      // Soft single warm wake thread
      drawRibbon(0, 2.0, 0.26);
    } else {
      drawRibbon(0, 2.0, 0.32);
    }
    ctx.restore();
  }

  _drawAircraft(ctx, ent, isDark) {
    const ac = ent.aircraft;
    const isSelected = ac.hexId === this.selectedHexId;
    const isHovered = ac.hexId === this.hoveredHexId;

    // Scale gently by altitude: lower = slightly larger & closer; higher = sleeker & farther
    const alt = ac.altitudeFeet ?? 5000;
    const altFactor = 1.22 - Math.min(1, alt / 20000) * 0.36;
    const scale = altFactor * (isSelected ? 1.16 : isHovered ? 1.08 : 0.96);

    const palette = CATEGORY_COLORS[ac.category] || CATEGORY_COLORS.unknown;
    const accent = isDark ? palette.night : palette.day;
    const bodyFill = isDark ? '#f4f8ff' : '#ffffff';
    const bodyStroke = isDark ? 'rgba(130, 185, 255, 0.5)' : 'rgba(18, 48, 88, 0.26)';
    const headingRad = ((ent.headingDeg - 90) * Math.PI) / 180;

    ctx.save();
    ctx.globalAlpha = ent.opacity;
    ctx.translate(ent.x, ent.y);

    // Soft glass focus aura around selected or hovered aircraft
    if (isSelected || isHovered) {
      const auraR = 30 * scale;
      const aura = ctx.createRadialGradient(0, 0, 4, 0, 0, auraR);
      aura.addColorStop(0, isDark ? 'rgba(130, 198, 255, 0.32)' : 'rgba(255, 255, 255, 0.72)');
      aura.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 0, auraR, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = accent;
      ctx.globalAlpha = ent.opacity * (isSelected ? 0.55 : 0.35);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(0, 0, 22 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = ent.opacity;
    }

    // Subtle low-altitude acoustic ripple for helicopters
    if (ac.category === 'helicopter' && alt < 3500 && !this.shouldFreezeAnimation()) {
      const pulse = (this.elapsedSec * 0.75) % 1;
      ctx.strokeStyle = accent;
      ctx.globalAlpha = ent.opacity * (1 - pulse) * 0.28;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(0, 0, (12 + pulse * 26) * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = ent.opacity;
    }

    // Cast altitude drop shadow (further offset when lower/higher to suggest depth)
    const shadowOff = 6 + Math.min(14, (alt / 12000) * 14);
    ctx.save();
    ctx.translate(shadowOff, shadowOff * 0.85);
    ctx.rotate(headingRad);
    ctx.scale(scale, scale);
    ctx.fillStyle = isDark ? 'rgba(0, 5, 16, 0.42)' : 'rgba(18, 46, 86, 0.16)';
    this._traceSilhouettePath(ctx, ac.category);
    ctx.fill();
    ctx.restore();

    // Main sculptural artistic aircraft silhouette
    ctx.save();
    ctx.rotate(headingRad);
    ctx.scale(scale, scale);

    ctx.fillStyle = bodyFill;
    ctx.strokeStyle = bodyStroke;
    ctx.lineWidth = 1.1;
    this._traceSilhouettePath(ctx, ac.category);
    ctx.fill();
    ctx.stroke();

    // Subtle glossy accent stripe / cockpit highlight
    ctx.fillStyle = accent;
    if (ac.category === 'helicopter') {
      ctx.beginPath();
      ctx.ellipse(5.5, 0, 3.2, 2.2, 0, 0, Math.PI * 2);
      ctx.fill();

      // Translucent spinning rotor disc + swept artistic blades
      ctx.save();
      ctx.translate(1.5, 0);
      ctx.strokeStyle = isDark ? 'rgba(255, 220, 185, 0.34)' : 'rgba(217, 93, 11, 0.26)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, 13.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.rotate(ent.rotorAngle);
      ctx.strokeStyle = isDark ? 'rgba(255, 245, 235, 0.82)' : 'rgba(40, 52, 70, 0.72)';
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      for (let i = 0; i < 4; i++) {
        ctx.rotate(Math.PI / 2);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(13, 0);
        ctx.stroke();
      }
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.ellipse(9, 0, 2.4, 1.15, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Minimal floating whisper callout beside selected or hovered aircraft
    if (isSelected || isHovered) {
      this._drawCallout(ctx, ent, isDark, scale);
    }

    ctx.restore();
  }

  /**
   * Minimalist vector silhouettes oriented nose-right (+X) at origin.
   */
  _traceSilhouettePath(ctx, category) {
    ctx.beginPath();
    if (category === 'helicopter') {
      // Sleek teardrop rotorcraft fuselage + slender tail boom + horizontal fin
      ctx.moveTo(11, 0);
      ctx.bezierCurveTo(11, 4.2, 4, 4.6, -2, 2.4);
      ctx.lineTo(-13.5, 0.9);
      ctx.lineTo(-14.5, 4.2);
      ctx.lineTo(-16, 4.2);
      ctx.lineTo(-15.5, 0);
      ctx.lineTo(-16, -4.2);
      ctx.lineTo(-14.5, -4.2);
      ctx.lineTo(-13.5, -0.9);
      ctx.lineTo(-2, -2.4);
      ctx.bezierCurveTo(4, -4.6, 11, -4.2, 11, 0);
      ctx.closePath();
      return;
    }

    if (category === 'lightProp' || category === 'regionalTurboprop') {
      // Clean high-aspect straight wing + classic tailplane
      ctx.moveTo(14.5, 0);
      ctx.quadraticCurveTo(12, 2.2, 5, 2.1);
      ctx.lineTo(4.2, 15.5);
      ctx.quadraticCurveTo(2.5, 16.4, 0.6, 15.2);
      ctx.lineTo(-0.8, 2.0);
      ctx.lineTo(-10.5, 1.3);
      ctx.lineTo(-12.5, 6.0);
      ctx.lineTo(-14.3, 5.8);
      ctx.lineTo(-13.4, 0);
      ctx.lineTo(-14.3, -5.8);
      ctx.lineTo(-12.5, -6.0);
      ctx.lineTo(-10.5, -1.3);
      ctx.lineTo(-0.8, -2.0);
      ctx.lineTo(0.6, -15.2);
      ctx.quadraticCurveTo(2.5, -16.4, 4.2, -15.5);
      ctx.lineTo(5, -2.1);
      ctx.quadraticCurveTo(12, -2.2, 14.5, 0);
      ctx.closePath();
      return;
    }

    if (category === 'military') {
      // Swept sculptural delta silhouette
      ctx.moveTo(16.5, 0);
      ctx.lineTo(6, 2.5);
      ctx.lineTo(-7.5, 14.5);
      ctx.lineTo(-10.5, 13.5);
      ctx.lineTo(-6.5, 2.8);
      ctx.lineTo(-13.5, 5.8);
      ctx.lineTo(-15.2, 4.6);
      ctx.lineTo(-13.2, 0);
      ctx.lineTo(-15.2, -4.6);
      ctx.lineTo(-13.5, -5.8);
      ctx.lineTo(-6.5, -2.8);
      ctx.lineTo(-10.5, -13.5);
      ctx.lineTo(-7.5, -14.5);
      ctx.lineTo(6, -2.5);
      ctx.closePath();
      return;
    }

    if (category === 'gliderOrBalloon') {
      ctx.moveTo(12, 0);
      ctx.lineTo(3, 1.4);
      ctx.lineTo(1, 20);
      ctx.lineTo(-1.2, 19.6);
      ctx.lineTo(-1.5, 1.3);
      ctx.lineTo(-12, 0.9);
      ctx.lineTo(-13.5, 4.5);
      ctx.lineTo(-14.6, 4.2);
      ctx.lineTo(-13.8, 0);
      ctx.lineTo(-14.6, -4.2);
      ctx.lineTo(-13.5, -4.5);
      ctx.lineTo(-12, -0.9);
      ctx.lineTo(-1.5, -1.3);
      ctx.lineTo(-1.2, -19.6);
      ctx.lineTo(1, -20);
      ctx.lineTo(3, -1.4);
      ctx.closePath();
      return;
    }

    // Sleek swept commercial jet / business jet
    ctx.moveTo(17.5, 0);
    ctx.quadraticCurveTo(14.5, 2.5, 6.5, 2.4);
    ctx.lineTo(-3.8, 16.8);
    ctx.quadraticCurveTo(-5.8, 17.4, -7.0, 15.8);
    ctx.lineTo(-1.8, 2.3);
    ctx.lineTo(-11.2, 1.7);
    ctx.lineTo(-14.8, 6.8);
    ctx.lineTo(-16.5, 6.3);
    ctx.lineTo(-14.2, 0.9);
    ctx.lineTo(-15.4, 0);
    ctx.lineTo(-14.2, -0.9);
    ctx.lineTo(-16.5, -6.3);
    ctx.lineTo(-14.8, -6.8);
    ctx.lineTo(-11.2, -1.7);
    ctx.lineTo(-1.8, -2.3);
    ctx.lineTo(-7.0, -15.8);
    ctx.quadraticCurveTo(-5.8, -17.4, -3.8, -16.8);
    ctx.lineTo(6.5, -2.4);
    ctx.quadraticCurveTo(14.5, -2.5, 17.5, 0);
    ctx.closePath();
  }

  _drawCallout(ctx, ent, isDark, scale) {
    const ac = ent.aircraft;
    const shortName = ac.displayTitle.replace(/\s+Helicopter$/i, '');
    const label = `${shortName} · ${formatAltitude(ac.altitudeFeet, this.units)}`;

    ctx.save();
    ctx.font = '600 11.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    const textW = ctx.measureText(label).width;
    const padX = 10;
    const boxW = textW + padX * 2;
    const boxH = 24;
    // Place tag delicately above-right (flipped inward near right viewport edge)
    const offsetX = ent.x + boxW + 30 > this.width ? -boxW - 18 * scale : 18 * scale;
    const offsetY = -28 * scale;

    ctx.fillStyle = isDark ? 'rgba(14, 24, 46, 0.76)' : 'rgba(255, 255, 255, 0.78)';
    ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(offsetX, offsetY, boxW, boxH, 999);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isDark ? '#f2f7ff' : '#0d1b2e';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(label, offsetX + padX, offsetY + boxH / 2 + 0.5);
    ctx.restore();
  }
}
