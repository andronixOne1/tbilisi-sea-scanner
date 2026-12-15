// Metric projection, exact shoreline distance, weed belt, and C-MAP style bathymetry grid
(function (global) {
  const DEG_TO_RAD = Math.PI / 180;

  function createBathymetryGrid(data) {
    const { center, bounds, shoreline, landmarks } = data;
    const mPerLat = 111070;
    const mPerLon = 111320 * Math.cos(center.lat * DEG_TO_RAD);

    function toMeters(lon, lat) {
      return [
        (lon - center.lon) * mPerLon,
        (lat - center.lat) * mPerLat
      ];
    }

    function toLonLat(x, y) {
      return [
        center.lon + x / mPerLon,
        center.lat + y / mPerLat
      ];
    }

    const polyM = shoreline.map(([lon, lat]) => toMeters(lon, lat));
    const [minX, minY] = toMeters(bounds.minLon, bounds.minLat);
    const [maxX, maxY] = toMeters(bounds.maxLon, bounds.maxLat);

    // Pad bounding box slightly for clean canvas framing
    const padM = 280;
    const x0 = minX - padM;
    const y0 = minY - padM;
    const x1 = maxX + padM;
    const y1 = maxY + padM;

    const cols = 220;
    const rows = 180;
    const cellW = (x1 - x0) / cols;
    const cellH = (y1 - y0) / rows;

    const landmarkM = landmarks.map((lm) => {
      const [lx, ly] = toMeters(lm.lon, lm.lat);
      return { ...lm, x: lx, y: ly };
    });

    // Point-in-polygon test
    function pointInPoly(px, py) {
      let inside = false;
      const n = polyM.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = polyM[i][0], yi = polyM[i][1];
        const xj = polyM[j][0], yj = polyM[j][1];
        const intersect = ((yi > py) !== (yj > py)) &&
          (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
        if (intersect) inside = !inside;
      }
      return inside;
    }

    // Distance & inward normal from nearest shoreline segment
    function nearestShore(px, py) {
      let bestDistSq = Infinity;
      let bestNx = 0;
      let bestNy = 0;
      const n = polyM.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = polyM[j][0], ay = polyM[j][1];
        const bx = polyM[i][0], by = polyM[i][1];
        const abx = bx - ax, aby = by - ay;
        const lenSq = abx * abx + aby * aby;
        let t = lenSq > 0 ? ((px - ax) * abx + (py - ay) * aby) / lenSq : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const cx = ax + t * abx;
        const cy = ay + t * aby;
        const dx = px - cx;
        const dy = py - cy;
        const dSq = dx * dx + dy * dy;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          const d = Math.sqrt(dSq) || 1;
          bestNx = dx / d;
          bestNy = dy / d;
        }
      }
      return { dist: Math.sqrt(bestDistSq), nx: bestNx, ny: bestNy };
    }

    // Allocate typed arrays for fast computation
    const total = cols * rows;
    const inside = new Uint8Array(total);
    const shoreDist = new Float32Array(total);
    const depth = new Float32Array(total);
    const slope = new Float32Array(total);
    const weedDensity = new Float32Array(total);
    const weedEdgeScore = new Float32Array(total);
    const hardBottom = new Float32Array(total);
    const shoreNx = new Float32Array(total);
    const shoreNy = new Float32Array(total);
    const inflowWeight = new Float32Array(total);
    const nwCoolingWeight = new Float32Array(total);
    const basinFactor = new Float32Array(total); // 0 = SE Samgori, 1 = NW Great Basin
    const baseTurbidity = new Float32Array(total); // 0 = crystal clear, 1 = persistent sandy foggy water
    const sandyFloor = new Float32Array(total); // 1 = sandy/silty floor (upper half of smaller sea)

    for (let r = 0; r < rows; r++) {
      // Row 0 = north (max Y), Row rows-1 = south (min Y) for canvas Y-down consistency
      const py = y1 - (r + 0.5) * cellH;
      for (let c = 0; c < cols; c++) {
        const px = x0 + (c + 0.5) * cellW;
        const idx = r * cols + c;
        if (!pointInPoly(px, py)) {
          inside[idx] = 0;
          depth[idx] = 0;
          continue;
        }

        inside[idx] = 1;
        const sh = nearestShore(px, py);
        const dShore = sh.dist;
        shoreDist[idx] = dShore;
        shoreNx[idx] = sh.nx;
        shoreNy[idx] = sh.ny;

        // Basin longitudinal axis (-1 SE to +1 NW)
        // NW end ~ (-3400, +2800), SE end ~ (+3100, -3000)
        const axisNW = Math.max(0, Math.min(1, ((-px * 0.72 + py * 0.69) + 3800) / 7600));
        basinFactor[idx] = axisNW;

        // Asymmetric cross-shore slope: southern/SW banks are steeper rocky bluffs
        // Check if cell is closer to south/SW side (shoreNy > 0 means shore is south of point)
        const southBluffBias = Math.max(0, sh.ny * 0.75 - sh.nx * 0.45);
        const northShelfBias = Math.max(0, -sh.ny * 0.65 + sh.nx * 0.35);

        const [, cellLatInit] = toLonLat(px, py);
        const isSmallSea = cellLatInit <= 41.7262 && px > 1800;
        const slopeMult = 1.0 + southBluffBias * 0.85 - northShelfBias * 0.32;
        const maxBasinCap = isSmallSea ? 6.8 : (18.5 + axisNW * 19.0); // Small SE sea 1.3-7.3m (Deeper); NW ~34m

        // Smooth asymptotic depth curve from shore distance
        let baseDepth = maxBasinCap * (1 - Math.exp(-(dShore * slopeMult) / (310 - axisNW * 45)));
        if (dShore < 45) {
          // Rapid littoral shelf drop from 0.5m at bank to 2.5-5m
          baseDepth = Math.max(0.6, (dShore / 45) * (2.6 + southBluffBias * 2.2));
        }

        // Apply bathymetric landmarks (deep trench, offshore humps, inflows)
        let modDepth = baseDepth;
        let infScore = 0;
        let nwCool = 0;
        let hard = 0.25 + southBluffBias * 0.55;

        for (const lm of landmarkM) {
          const dlm = Math.hypot(px - lm.x, py - lm.y);
          if (dlm < lm.radiusM * 1.6) {
            const w = Math.exp(-0.5 * Math.pow(dlm / (lm.radiusM * 0.65), 2));
            if (lm.depthBonus) {
              modDepth += lm.depthBonus * w;
            }
            if (lm.type === 'inflow') {
              infScore = Math.max(infScore, w);
              if (lm.id === 'nw_inflow') nwCool = Math.max(nwCool, w);
            }
            if (lm.type === 'hump' || lm.type === 'bluff' || lm.type === 'dam' || lm.type === 'narrows') {
              hard = Math.max(hard, 0.45 + 0.52 * w);
            }
          }
        }

        // Subtle old submerged river channel meandering through the main Great Basin
        const channelOffset = 180 * Math.sin(px * 0.0014 + py * 0.0011);
        const riverLineDist = Math.abs((px * 0.68 + py * 0.73) - channelOffset);
        const channelExtra = isSmallSea ? 0 : (2.8 * Math.exp(-Math.pow(riverLineDist / 260, 2)) * Math.min(1, dShore / 160));
        modDepth += channelExtra;

        // Deterministic micro-relief contours
        const relief = (isSmallSea ? 0.3 : 0.7) * Math.sin(px * 0.0045) * Math.cos(py * 0.0042);
        modDepth = Math.max(0.5, Math.min(isSmallSea ? 7.5 : 44.8, modDepth + relief));

        depth[idx] = modDepth;
        inflowWeight[idx] = infScore;
        nwCoolingWeight[idx] = nwCool;

        // 15-50m Perimeter Weed Belt (narrower/sparser on sheer rock bluffs & dam wall)
        const rockSuppress = 1 - Math.min(0.65, southBluffBias * 0.45);
        const innerRamp = Math.max(0, Math.min(1, (dShore - 12) / 8));
        const outerDrop = Math.max(0, Math.min(1, (54 - dShore) / 10));
        const wDens = Math.max(0, Math.min(1, innerRamp * outerDrop * rockSuppress));
        weedDensity[idx] = wDens;

        // Critical 40-50m Outside Weed Edge corridor (peaks at 44-52m)
        const edgeDist = Math.abs(dShore - 47);
        weedEdgeScore[idx] = Math.exp(-0.5 * Math.pow(edgeDist / 9.5, 2)) * (0.55 + 0.45 * rockSuppress);

        // Clean hard bottom decreases inside dense weeds & on soft sandy silt
        const [, cellLat] = toLonLat(px, py);
        // Upper half of smaller SE sea (south of canal ~41.7258 down to ~41.7196): sandy floor + persistent foggy water
        const inUpperSmallSea = cellLat <= 41.7262 && cellLat >= 41.7186 && px > 1800;
        let sandy = 0;
        if (inUpperSmallSea) {
          // Peaks smoothly across 41.7200..41.7250, tapering into canal and lower Samgori
          const upperBand = Math.max(0, Math.min(1, (cellLat - 41.7186) / 0.0018)) *
                            Math.max(0, Math.min(1, (41.7264 - cellLat) / 0.0014));
          sandy = upperBand * 0.92;
        }
        sandyFloor[idx] = sandy;

        // Persistent turbidity: foggy sandy water in upper Small Sea (~0.72-0.88), mild haze near inflows, clear rocky main sea (~0.14-0.24)
        const mainClear = 0.14 + (1 - axisNW) * 0.08 + Math.exp(-dShore / 40) * 0.06;
        const inflowHaze = infScore * 0.22;
        const sandyFog = sandy * 0.72;
        baseTurbidity[idx] = Math.max(0.10, Math.min(0.95, mainClear + inflowHaze + sandyFog));

        hardBottom[idx] = Math.max(0.05, Math.min(1, hard * (1 - wDens * 0.78) * (1 - sandy * 0.55)));
      }
    }

    // Fuse calibrated C-MAP Genesis depth anchors into the unified bathymetric surface
    if (Array.isArray(data.cmapAnchors) && data.cmapAnchors.length > 0) {
      const anchorsM = data.cmapAnchors.map(([lon, lat, d]) => {
        const [ax, ay] = toMeters(lon, lat);
        return { x: ax, y: ay, d };
      });
      const rMax = 520;
      const rSqMax = rMax * rMax;

      for (let r = 0; r < rows; r++) {
        const py = y1 - (r + 0.5) * cellH;
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          if (!inside[idx]) continue;
          const px = x0 + (c + 0.5) * cellW;
          const dSh = shoreDist[idx];
          let wSum = 0;
          let dSum = 0;
          let maxW = 0;
          for (let k = 0; k < anchorsM.length; k++) {
            const dx = px - anchorsM[k].x;
            const dy = py - anchorsM[k].y;
            const dSq = dx * dx + dy * dy;
            if (dSq > rSqMax) continue;
            const w = Math.exp(-0.5 * dSq / (215 * 215));
            wSum += w;
            dSum += w * anchorsM[k].d;
            if (w > maxW) maxW = w;
          }
          if (wSum > 0.01) {
            const cmapD = dSum / wSum;
            // Taper influence right at the very edge (<30m) so shoreline stays realistic 0.6-2.5m
            const shoreGuard = Math.min(1, dSh / 35);
            const alpha = Math.min(0.92, maxW * 0.95) * shoreGuard;
            depth[idx] = Math.max(0.5, Math.min(44.8, depth[idx] * (1 - alpha) + cmapD * alpha));
          }
        }
      }
    }

    const baseDepthSnapshot = new Float32Array(depth);
    let customSonarCount = 0;

    function recomputeSlopes() {
      for (let r = 1; r < rows - 1; r++) {
        for (let c = 1; c < cols - 1; c++) {
          const idx = r * cols + c;
          if (!inside[idx]) continue;
          const dL = inside[idx - 1] ? depth[idx - 1] : 0;
          const dR = inside[idx + 1] ? depth[idx + 1] : 0;
          const dU = inside[idx - cols] ? depth[idx - cols] : 0;
          const dD = inside[idx + cols] ? depth[idx + cols] : 0;
          const gx = (dR - dL) / (2 * cellW);
          const gy = (dU - dD) / (2 * cellH);
          slope[idx] = Math.min(1, (Math.hypot(gx, gy) * 50) / 8.0);
        }
      }
    }
    recomputeSlopes();

    // Seamlessly blend imported sonar points [{lat, lon, depth}] into the unified map via IDW
    function blendSonarPoints(points) {
      depth.set(baseDepthSnapshot);
      customSonarCount = 0;
      if (!points || points.length === 0) {
        recomputeSlopes();
        return 0;
      }
      const ptsM = [];
      for (const p of points) {
        if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || !Number.isFinite(p.depth)) continue;
        if (p.depth <= 0.1 || p.depth > 55) continue;
        const [mx, my] = toMeters(p.lon, p.lat);
        ptsM.push({ x: mx, y: my, d: p.depth });
      }
      if (ptsM.length === 0) {
        recomputeSlopes();
        return 0;
      }
      customSonarCount = ptsM.length;
      const influenceR = 175;
      const rSqMax = influenceR * influenceR;

      for (let r = 0; r < rows; r++) {
        const py = y1 - (r + 0.5) * cellH;
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          if (!inside[idx]) continue;
          const px = x0 + (c + 0.5) * cellW;
          let wSum = 0;
          let dSum = 0;
          let maxW = 0;
          for (let k = 0; k < ptsM.length; k++) {
            const dx = px - ptsM[k].x;
            const dy = py - ptsM[k].y;
            const dSq = dx * dx + dy * dy;
            if (dSq > rSqMax) continue;
            const w = 1 / (dSq + 180);
            wSum += w;
            dSum += w * ptsM[k].d;
            if (w > maxW) maxW = w;
          }
          if (wSum > 0) {
            const sonarDepth = dSum / wSum;
            const blendAlpha = Math.min(0.95, Math.sqrt(maxW * 260));
            depth[idx] = Math.max(0.4, Math.min(48, depth[idx] * (1 - blendAlpha) + sonarDepth * blendAlpha));
          }
        }
      }
      recomputeSlopes();
      return customSonarCount;
    }

    // Trace upwind open-water fetch (meters) from any water point or shore segment along upwind unit vector (ux, uy)
    function computeWaterFetchAt(mx, my, ux, uy) {
      let fetchM = 0;
      const stepM = 95;
      const maxSteps = 66; // up to ~6.3 km across Tbilisi Sea
      for (let s = 1; s <= maxSteps; s++) {
        const sx = mx + ux * (s * stepM);
        const sy = my + uy * (s * stepM);
        const [c, r] = metersToGrid(sx, sy);
        if (c < 0 || c >= cols || r < 0 || r >= rows || !inside[r * cols + c]) {
          break;
        }
        fetchM = s * stepM;
      }
      return Math.max(35, fetchM);
    }

    // Textbook USACE Sverdrup-Munk-Bretschneider (SMB) lake wave height (m) & wave-base depth (m)
    function smbWaveMetrics(windSpeedKmh, fetchM, waterDepth = 10) {
      const uMs = Math.max(0, windSpeedKmh) / 3.6;
      if (uMs < 0.8) return { hs: 0, tp: 0.5, waveBase: 0 };
      const g = 9.81;
      const fStar = (g * Math.max(35, fetchM)) / Math.max(0.8, uMs * uMs);
      const hsRaw = ((uMs * uMs) / g) * 0.283 * Math.tanh(0.0125 * Math.pow(fStar, 0.42));
      const tp = (uMs / g) * 7.54 * Math.tanh(0.077 * Math.pow(fStar, 0.25));
      const hs = Math.min(hsRaw, Math.max(0.05, waterDepth * 0.52));
      const wavelength = 1.56 * tp * tp;
      return { hs, tp, waveBase: 0.5 * wavelength };
    }

    // Compute shoreline wind fetch, SMB wave height & orbital bottom resuspension
    function computeWindFields(windSpeedKmh, windDirDeg) {
      const pushRad = ((windDirDeg + 180) % 360) * DEG_TO_RAD;
      // Compass deg: 0=N(+y), 90=E(+x), 180=S(-y), 270=W(-x)
      const wx = Math.sin(pushRad);
      const wy = Math.cos(pushRad);
      const ux = -wx;
      const uy = -wy;

      const windward = new Float32Array(total);
      const leeward = new Float32Array(total);
      const fetchDist = new Float32Array(total);
      const waveHeight = new Float32Array(total);
      const waveResuspension = new Float32Array(total);

      for (let i = 0; i < total; i++) {
        if (!inside[i]) continue;
        // shoreN points from shore INTO lake.
        // If wind pushes water TOWARD shore, dot(w, -shoreN) > 0 => dot(w, shoreN) < 0
        const dot = wx * shoreNx[i] + wy * shoreNy[i];
        const nearShoreFactor = Math.exp(-shoreDist[i] / 240);
        // Windward shore receives waves & drifted baitfish
        windward[i] = Math.max(0, -dot) * nearShoreFactor;
        // Leeward shore is sheltered behind bank
        leeward[i] = Math.max(0, dot) * nearShoreFactor;
      }

      // Compute continuous 360° upwind open-water fetch on a 2x2 step (sub-2ms) & fill wave metrics
      for (let r = 0; r < rows; r += 2) {
        for (let c = 0; c < cols; c += 2) {
          const idx0 = r * cols + c;
          const idxR = (c + 1 < cols) ? r * cols + (c + 1) : idx0;
          const idxD = (r + 1 < rows) ? (r + 1) * cols + c : idx0;
          const idxDR = (r + 1 < rows && c + 1 < cols) ? (r + 1) * cols + (c + 1) : idx0;
          if (!inside[idx0] && !inside[idxR] && !inside[idxD] && !inside[idxDR]) continue;

          const [mx, my] = cellToMeters(c, r);
          const fM = computeWaterFetchAt(mx, my, ux, uy);
          for (const k of [idx0, idxR, idxD, idxDR]) {
            if (!inside[k]) continue;
            fetchDist[k] = fM;
            const wm = smbWaveMetrics(windSpeedKmh, fM, depth[k]);
            waveHeight[k] = wm.hs;
            if (wm.hs > 0.05 && depth[k] <= wm.waveBase * 1.25) {
              const depthRatio = Math.max(0, 1 - depth[k] / Math.max(1.2, wm.waveBase * 1.25));
              const softBed = 0.45 + 0.55 * (1 - hardBottom[k]) + 0.40 * sandyFloor[k];
              waveResuspension[k] = Math.max(0, Math.min(1, (wm.hs / 0.34) * depthRatio * softBed));
            }
          }
        }
      }

      return {
        wx, wy, ux, uy,
        windward, leeward, fetchDist, waveHeight, waveResuspension,
        speedKmh: windSpeedKmh, dirDeg: windDirDeg
      };
    }

    function cellToMeters(c, r) {
      return [x0 + (c + 0.5) * cellW, y1 - (r + 0.5) * cellH];
    }

    function metersToGrid(mx, my) {
      const c = Math.floor((mx - x0) / cellW);
      const r = Math.floor((y1 - my) / cellH);
      return [c, r];
    }

    function sampleAtMeters(mx, my) {
      const [c, r] = metersToGrid(mx, my);
      if (c < 0 || c >= cols || r < 0 || r >= rows) return null;
      const idx = r * cols + c;
      if (!inside[idx]) return null;
      const [lon, lat] = toLonLat(mx, my);
      return {
        idx, c, r, lon, lat,
        depth: depth[idx],
        shoreDist: shoreDist[idx],
        slope: slope[idx],
        weedDensity: weedDensity[idx],
        weedEdgeScore: weedEdgeScore[idx],
        hardBottom: hardBottom[idx],
        inflowWeight: inflowWeight[idx],
        nwCoolingWeight: nwCoolingWeight[idx],
        basinFactor: basinFactor[idx],
        baseTurbidity: baseTurbidity[idx],
        sandyFloor: sandyFloor[idx]
      };
    }

    const tg = data.terrainGrid || null;

    function terrainElevationAt(mx, my) {
      if (!tg || !tg.elevations || !tg.cols || !tg.rows) return 539;
      const [lon, lat] = toLonLat(mx, my);
      const fc = Math.max(0, Math.min(tg.cols - 1, ((lon - tg.minLon) / (tg.maxLon - tg.minLon)) * (tg.cols - 1)));
      const fr = Math.max(0, Math.min(tg.rows - 1, ((tg.maxLat - lat) / (tg.maxLat - tg.minLat)) * (tg.rows - 1)));
      const c0 = Math.floor(fc);
      const r0 = Math.floor(fr);
      const c1 = Math.min(tg.cols - 1, c0 + 1);
      const r1 = Math.min(tg.rows - 1, r0 + 1);
      const tx = fc - c0;
      const ty = fr - r0;
      const e00 = tg.elevations[r0 * tg.cols + c0];
      const e10 = tg.elevations[r0 * tg.cols + c1];
      const e01 = tg.elevations[r1 * tg.cols + c0];
      const e11 = tg.elevations[r1 * tg.cols + c1];
      const top = e00 + (e10 - e00) * tx;
      const bot = e01 + (e11 - e01) * tx;
      return top + (bot - top) * ty;
    }

    function upwindRidgeShelter(mx, my, ux, uy) {
      if (!tg || !tg.elevations) return { shelter: 0, peakDh: 0, maxSlope: 0 };
      const lakeElev = tg.lakeSurfaceM || 539;
      // Upwind cone: straight upwind plus ±20 deg flanking rays
      const c20 = 0.9397;
      const s20 = 0.3420;
      const rays = [
        { rx: ux, ry: uy, w: 0.60, alive: true },
        { rx: ux * c20 - uy * s20, ry: ux * s20 + uy * c20, w: 0.20, alive: true },
        { rx: ux * c20 + uy * s20, ry: -ux * s20 + uy * c20, w: 0.20, alive: true }
      ];
      const steps = [140, 280, 480, 750, 1100, 1550, 2100];
      let maxEffSlope = 0;
      let peakDh = 0;

      for (const d of steps) {
        let weightedSlope = 0;
        let wSum = 0;
        let stepPeakDh = 0;
        for (const ray of rays) {
          if (!ray.alive) continue;
          const sx = mx + ray.rx * d;
          const sy = my + ray.ry * d;
          // If ray crosses open lake water, wind re-accelerates over water fetch -> cut terrain shelter along that ray
          if (d >= 150 && sampleAtMeters(sx, sy)) {
            ray.alive = false;
            continue;
          }
          const dh = Math.max(0, terrainElevationAt(sx, sy) - lakeElev);
          const nearWeight = Math.exp(-d / 2400);
          weightedSlope += (dh / d) * nearWeight * ray.w;
          wSum += ray.w;
          if (dh > stepPeakDh) stepPeakDh = dh;
        }
        if (wSum > 0) {
          const avgSlope = weightedSlope / 1.0; // Unblocked ray fraction scales naturally if lake cuts off flanking rays
          if (avgSlope > maxEffSlope) maxEffSlope = avgSlope;
          if (stepPeakDh > peakDh) peakDh = stepPeakDh;
        }
      }

      const shelter = Math.max(0, Math.min(1, (maxEffSlope - 0.018) / 0.145));
      return {
        shelter: Number(shelter.toFixed(3)),
        peakDh: Math.round(peakDh),
        maxSlope: Number(maxEffSlope.toFixed(3))
      };
    }

    return {
      cols, rows, x0, y0, x1, y1, cellW, cellH,
      polyM, landmarkM,
      inside, shoreDist, depth, slope, weedDensity, weedEdgeScore,
      hardBottom, shoreNx, shoreNy, inflowWeight, nwCoolingWeight, basinFactor,
      baseTurbidity, sandyFloor,
      getCustomSonarCount: () => customSonarCount,
      blendSonarPoints,
      terrainElevationAt, upwindRidgeShelter,
      computeWaterFetchAt, smbWaveMetrics,
      toMeters, toLonLat, cellToMeters, metersToGrid, sampleAtMeters, computeWindFields
    };
  }

  global.TbilisiBathymetry = { createBathymetryGrid };
})(window);
