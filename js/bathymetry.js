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

        const slopeMult = 1.0 + southBluffBias * 0.85 - northShelfBias * 0.32;
        const maxBasinCap = 19.5 + axisNW * 18.0; // SE Samgori shallower (~20m), NW deeper (~38m+trench)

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

        // Subtle old submerged river channel meandering through the center
        const channelOffset = 180 * Math.sin(px * 0.0014 + py * 0.0011);
        const riverLineDist = Math.abs((px * 0.68 + py * 0.73) - channelOffset);
        const channelExtra = 2.8 * Math.exp(-Math.pow(riverLineDist / 260, 2)) * Math.min(1, dShore / 160);
        modDepth += channelExtra;

        // Deterministic micro-relief contours
        const relief = 0.7 * Math.sin(px * 0.0045) * Math.cos(py * 0.0042);
        modDepth = Math.max(0.5, Math.min(44.8, modDepth + relief));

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

        // Clean hard bottom decreases inside dense weeds
        hardBottom[idx] = Math.max(0.05, Math.min(1, hard * (1 - wDens * 0.78)));
      }
    }

    // Compute local bathymetric slope (depth gradient m per 100m)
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
        // m depth change per 50m horizontal
        slope[idx] = Math.min(1, (Math.hypot(gx, gy) * 50) / 8.0);
      }
    }

    // Compute shoreline wind fetch helper given wind vector (blowing FROM windDirDeg)
    // Wind blowing FROM dirDeg pushes water TOWARD (dirDeg + 180)
    function computeWindFields(windSpeedKmh, windDirDeg) {
      const pushRad = ((windDirDeg + 180) % 360) * DEG_TO_RAD;
      // Compass deg: 0=N(+y), 90=E(+x), 180=S(-y), 270=W(-x)
      const wx = Math.sin(pushRad);
      const wy = Math.cos(pushRad);

      const windward = new Float32Array(total);
      const leeward = new Float32Array(total);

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

      return { wx, wy, windward, leeward, speedKmh: windSpeedKmh, dirDeg: windDirDeg };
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
        basinFactor: basinFactor[idx]
      };
    }

    return {
      cols, rows, x0, y0, x1, y1, cellW, cellH,
      polyM, landmarkM,
      inside, shoreDist, depth, slope, weedDensity, weedEdgeScore,
      hardBottom, shoreNx, shoreNy, inflowWeight, nwCoolingWeight, basinFactor,
      toMeters, toLonLat, cellToMeters, metersToGrid, sampleAtMeters, computeWindFields
    };
  }

  global.TbilisiBathymetry = { createBathymetryGrid };
})(window);
