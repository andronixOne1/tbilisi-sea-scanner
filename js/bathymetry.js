// Metric projection, exact shoreline distance, weed belt, and C-MAP style bathymetry grid
(function (global) {
  const DEG_TO_RAD = Math.PI / 180;

  function createBathymetryGrid(data) {
    const { center, bounds, shoreline, landmarks } = data;
    const lakeId = data.id || 'tbilisi_sea';
    const ecoType = data.ecoType || 'deep_reservoir';
    const maxDepthCap = data.maxDepthCap || 45.0;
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
    const lakeSpanM = Math.max(maxX - minX, maxY - minY);

    // Pad bounding box proportionally to lake span for crisp canvas framing & grid resolution
    const padM = lakeId === 'tbilisi_sea' ? 280 : Math.max(42, Math.min(260, Math.round(lakeSpanM * 0.08)));
    const x0 = minX - padM;
    const y0 = minY - padM;
    const x1 = maxX + padM;
    const y1 = maxY + padM;

    const isTbilisiSea = lakeId === 'tbilisi_sea';
    const isLisi = lakeId === 'lisi_lake';
    const isTurtle = lakeId === 'turtle_lake';
    const isBazaleti = lakeId === 'bazaleti_lake';
    const isAlgeti = lakeId === 'algeti_reservoir';

    const cols = (isTbilisiSea || isAlgeti) ? 340 : 280;
    const rows = (isTbilisiSea || isAlgeti) ? 280 : 220;
    const cellW = (x1 - x0) / cols;
    const cellH = (y1 - y0) / rows;

    const landmarkM = (landmarks || []).map((lm) => {
      const [lx, ly] = toMeters(lm.lon, lm.lat);
      return { ...lm, x: lx, y: ly };
    });

    const reedPolygonsM = (data.reedPolygons || []).map((ring) => ring.map(([lon, lat]) => toMeters(lon, lat)));
    const piersM = (data.piers || []).map((line) => line.map(([lon, lat]) => toMeters(lon, lat)));
    const orthoCoverM = (data.orthoCoverPatches || []).map((p) => {
      const [ox, oy] = toMeters(p.lon, p.lat);
      return { x: ox, y: oy, rM: p.rM || 60, weed: p.weed || 0.6, reed: p.reed || 0.3 };
    });
    const ovg = data.orthoVegGrid || null;

    function getOvgCell(gr, gc) {
      if (!ovg) return 0;
      const idx = gr * ovg.cols + gc;
      if (ovg.cellsStr) return ovg.cellsStr.charCodeAt(idx) - 48;
      return (ovg.cells && ovg.cells[idx]) || 0;
    }

    function sampleOrthoVegAt(lon, lat) {
      if (!ovg || (!ovg.cells && !ovg.cellsStr)) return null;
      const gc = Math.max(0, Math.min(ovg.cols - 1, Math.round(((lon - ovg.minLon) / (ovg.maxLon - ovg.minLon)) * (ovg.cols - 1))));
      const gr = Math.max(0, Math.min(ovg.rows - 1, Math.round(((ovg.maxLat - lat) / (ovg.maxLat - ovg.minLat)) * (ovg.rows - 1))));
      const val = getOvgCell(gr, gc);
      let nearVeg = 0;
      let nearOpen = 0;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const rr = gr + dr;
          const cc = gc + dc;
          if (rr < 0 || rr >= ovg.rows || cc < 0 || cc >= ovg.cols) continue;
          const nv = getOvgCell(rr, cc);
          const w = 1 / (1 + Math.hypot(dr, dc));
          if (nv > 0) nearVeg = Math.max(nearVeg, w);
          else nearOpen = Math.max(nearOpen, w);
        }
      }
      // Edge score peaks right along open-water <-> submerged weed / emergent reed ecotone
      const edge = Math.min(nearVeg, nearOpen) * 1.65;
      return { val, edge: Math.min(1, edge) };
    }

    // Point-in-polygon helper (works for shoreline & reed polygons)
    function pointInPolyXY(polyArr, px, py) {
      let isIn = false;
      const n = polyArr.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = polyArr[i][0], yi = polyArr[i][1];
        const xj = polyArr[j][0], yj = polyArr[j][1];
        const intersect = ((yi > py) !== (yj > py)) &&
          (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
        if (intersect) isIn = !isIn;
      }
      return isIn;
    }

    function pointInPoly(px, py) {
      return pointInPolyXY(polyM, px, py);
    }

    // Distance from point to polygon boundary / polyline
    function distToPath(pts, px, py, closed = true) {
      let bestSq = Infinity;
      const n = pts.length;
      const limit = closed ? n : n - 1;
      for (let i = 0; i < limit; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        const abx = b[0] - a[0], aby = b[1] - a[1];
        const lenSq = abx * abx + aby * aby;
        let t = lenSq > 0 ? ((px - a[0]) * abx + (py - a[1]) * aby) / lenSq : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = px - (a[0] + t * abx);
        const dy = py - (a[1] + t * aby);
        const dSq = dx * dx + dy * dy;
        if (dSq < bestSq) bestSq = dSq;
      }
      return Math.sqrt(bestSq);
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
    const pierProximity = new Float32Array(total);
    const shoreNx = new Float32Array(total);
    const shoreNy = new Float32Array(total);
    const inflowWeight = new Float32Array(total);
    const nwCoolingWeight = new Float32Array(total);
    const basinFactor = new Float32Array(total); // 0 = SE Samgori, 1 = NW Great Basin
    const baseTurbidity = new Float32Array(total); // 0 = crystal clear, 1 = persistent sandy foggy water
    const sandyFloor = new Float32Array(total); // 1 = sandy/silty floor (upper half of smaller sea)
    const reedDensity = new Float32Array(total); // 0..1 emergent reedbed density (Lisi / Turtle shallow lakes)

    const sonarM = (!isTbilisiSea && Array.isArray(data.sonarPoints))
      ? data.sonarPoints.map(([lon, lat, d]) => {
          const [sx, sy] = toMeters(lon, lat);
          return { x: sx, y: sy, d: Math.min(maxDepthCap, d) };
        })
      : [];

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

        // Landmarks (inflows, bluffs, piers, bowls)
        let lmDepthMod = 0;
        let infScore = 0;
        let nwCool = 0;
        let hard = 0.25;
        for (const lm of landmarkM) {
          const dlm = Math.hypot(px - lm.x, py - lm.y);
          if (dlm < lm.radiusM * 1.6) {
            const w = Math.exp(-0.5 * Math.pow(dlm / (lm.radiusM * 0.65), 2));
            if (lm.depthBonus) lmDepthMod += lm.depthBonus * w;
            if (lm.type === 'inflow') {
              infScore = Math.max(infScore, w);
              if (lm.id === 'nw_inflow' || lm.id === 'alg_west_inflow') nwCool = Math.max(nwCool, w);
            }
            if (lm.type === 'hump' || lm.type === 'bluff' || lm.type === 'dam' || lm.type === 'narrows') {
              hard = Math.max(hard, 0.45 + 0.52 * w);
            }
          }
        }
        inflowWeight[idx] = infScore;
        nwCoolingWeight[idx] = nwCool;

        if (isTbilisiSea) {
          // Basin longitudinal axis (-1 SE to +1 NW)
          const axisNW = Math.max(0, Math.min(1, ((-px * 0.72 + py * 0.69) + 3800) / 7600));
          basinFactor[idx] = axisNW;

          const southBluffBias = Math.max(0, sh.ny * 0.75 - sh.nx * 0.45);
          const northShelfBias = Math.max(0, -sh.ny * 0.65 + sh.nx * 0.35);

          const [cLon, cLat] = toLonLat(px, py);
          const isSmallSea = cLat <= 41.7262 && px > 1800;
          const slopeMult = 1.0 + southBluffBias * 0.85 - northShelfBias * 0.32;
          const maxBasinCap = isSmallSea ? 6.8 : (18.5 + axisNW * 19.0);

          let baseDepth = maxBasinCap * (1 - Math.exp(-(dShore * slopeMult) / (310 - axisNW * 45)));
          if (dShore < 45) {
            baseDepth = Math.max(0.6, (dShore / 45) * (2.6 + southBluffBias * 2.2));
          }
          hard = Math.max(hard, 0.25 + southBluffBias * 0.55);

          let modDepth = baseDepth + lmDepthMod;
          const channelOffset = 180 * Math.sin(px * 0.0014 + py * 0.0011);
          const riverLineDist = Math.abs((px * 0.68 + py * 0.73) - channelOffset);
          const channelExtra = isSmallSea ? 0 : (2.8 * Math.exp(-Math.pow(riverLineDist / 260, 2)) * Math.min(1, dShore / 160));
          modDepth += channelExtra;

          const relief = (isSmallSea ? 0.3 : 0.7) * Math.sin(px * 0.0045) * Math.cos(py * 0.0042);
          depth[idx] = Math.max(0.5, Math.min(isSmallSea ? 7.5 : 44.8, modDepth + relief));

          const rockSuppress = 1 - Math.min(0.65, southBluffBias * 0.45);
          const innerRamp = Math.max(0, Math.min(1, (dShore - 12) / 8));
          const outerDrop = Math.max(0, Math.min(1, (54 - dShore) / 10));
          let wDens = Math.max(0, Math.min(1, innerRamp * outerDrop * rockSuppress * 0.85));
          let wEdge = Math.exp(-0.5 * Math.pow(Math.abs(dShore - 47) / 9.5, 2)) * (0.48 + 0.42 * rockSuppress);
          let orthoReed = 0;

          // Exact 280x235 NAPR z=16 orthophoto weedbeds, flooded coves, Marina & Smaller Sea vegetation
          const orthoSample = sampleOrthoVegAt(cLon, cLat);
          if (orthoSample) {
            if (orthoSample.val === 2) {
              wDens = Math.max(wDens, 0.94);
              orthoReed = Math.max(orthoReed, 0.78);
            } else if (orthoSample.val === 1) {
              wDens = Math.max(wDens, 0.84);
            }
            if (orthoSample.edge > 0.05) {
              wEdge = Math.max(wEdge, orthoSample.edge * 0.94);
            }
          }

          for (const cp of orthoCoverM) {
            const dxC = px - cp.x;
            const dyC = py - cp.y;
            const maxRC = cp.rM * 1.45;
            if (Math.abs(dxC) > maxRC || Math.abs(dyC) > maxRC) continue;
            const dc = Math.hypot(dxC, dyC);
            if (dc < maxRC) {
              const w = Math.exp(-0.5 * Math.pow(dc / (cp.rM * 0.65), 2));
              wDens = Math.max(wDens, cp.weed * w);
              orthoReed = Math.max(orthoReed, cp.reed * w);
              const rim = Math.exp(-0.5 * Math.pow((dc - cp.rM * 0.85) / (cp.rM * 0.28), 2));
              wEdge = Math.max(wEdge, rim * 0.84);
            }
          }
          weedDensity[idx] = wDens;
          reedDensity[idx] = orthoReed;
          weedEdgeScore[idx] = wEdge;

          const inUpperSmallSea = cLat <= 41.7262 && cLat >= 41.7186 && px > 1800;
          let sandy = 0;
          if (inUpperSmallSea) {
            const upperBand = Math.max(0, Math.min(1, (cLat - 41.7186) / 0.0018)) *
                              Math.max(0, Math.min(1, (41.7264 - cLat) / 0.0014));
            sandy = upperBand * 0.92;
          }
          sandyFloor[idx] = sandy;

          const mainClear = 0.14 + (1 - axisNW) * 0.08 + Math.exp(-dShore / 40) * 0.06;
          const inflowHaze = infScore * 0.22;
          const sandyFog = sandy * 0.72;
          baseTurbidity[idx] = Math.max(0.10, Math.min(0.95, mainClear + inflowHaze + sandyFog));
          hardBottom[idx] = Math.max(0.05, Math.min(1, hard * (1 - wDens * 0.78) * (1 - sandy * 0.55)));
        } else {
          // Multi-lake calibration (Lisi Lake, Turtle Lake / Kus Tba, Bazaleti Lake, Algeti Reservoir)
          const [cLon, cLat] = toLonLat(px, py);
          const bSpanX = Math.max(1e-4, bounds.maxLon - bounds.minLon);
          const axisEast = Math.max(0, Math.min(1, (cLon - bounds.minLon) / bSpanX));
          basinFactor[idx] = isAlgeti ? axisEast : Math.max(0, Math.min(1, 0.5 + px / Math.max(100, lakeSpanM)));

          // Base smooth slope from shoreline
          let smoothBase;
          if (isAlgeti) {
            // West inflow shallow (4-14m) deepening eastward into 52-56m canyon dam gorge
            const gorgeCap = 11.0 + axisEast * 46.5;
            smoothBase = gorgeCap * (1 - Math.exp(-dShore / (85 + axisEast * 45)));
            if (dShore < 28) smoothBase = Math.max(0.6, (dShore / 28) * (2.2 + axisEast * 4.0));
          } else if (isBazaleti) {
            // Bazaleti plateau tectonic basin: 0-7.0m bowl with gentle shelving shores
            const bowlScale = 135;
            const targetCap = 6.8;
            smoothBase = targetCap * (1 - Math.exp(-dShore / bowlScale));
            if (dShore < 22) smoothBase = Math.max(0.45, (dShore / 22) * 1.35);
          } else {
            const bowlScale = isLisi ? 85 : 32;
            const targetCap = isLisi ? 3.8 : 3.5;
            smoothBase = targetCap * (1 - Math.exp(-dShore / bowlScale));
            if (dShore < 18) smoothBase = Math.max(0.4, (dShore / 18) * (isLisi ? 1.2 : 1.0));
          }

          // IDW blend with digitized Deeper / limnological soundings
          let idwW = 0;
          let idwD = 0;
          const idwSig = isAlgeti ? 280 : isBazaleti ? 165 : isLisi ? 95 : 42;
          for (let k = 0; k < sonarM.length; k++) {
            const dx = px - sonarM[k].x;
            const dy = py - sonarM[k].y;
            const w = Math.exp(-0.5 * (dx * dx + dy * dy) / (idwSig * idwSig));
            idwW += w;
            idwD += w * sonarM[k].d;
          }
          const sonarAvg = idwW > 0.02 ? idwD / idwW : smoothBase;
          const alpha = idwW > 0.02 ? Math.min(0.88, Math.sqrt(idwW) * 0.75) * Math.min(1, dShore / (isAlgeti ? 35 : 15)) : 0;
          let calcD = smoothBase * (1 - alpha) + sonarAvg * alpha + lmDepthMod;
          const micro = (isAlgeti ? 0.55 : 0.12) * Math.sin(px * (isAlgeti ? 0.008 : 0.025)) * Math.cos(py * (isAlgeti ? 0.008 : 0.025));
          calcD = Math.max(0.4, Math.min(maxDepthCap, calcD + micro));
          depth[idx] = calcD;

          // Pier proximity bonus for vertical hard structure (Lisi, Turtle & Bazaleti wooden piers)
          let pierNear = 0;
          for (const pr of piersM) {
            const dp = distToPath(pr, px, py, false);
            if (dp < 45) pierNear = Math.max(pierNear, Math.exp(-0.5 * Math.pow(dp / 18, 2)));
          }
          pierProximity[idx] = pierNear;

          if (isLisi) {
            // Lisi Lake: exact NAPR orthophoto weedlines & emergent reedbeds merged with OSM marsh polygons & piers
            let inReedPoly = false;
            let minReedEdge = 999;
            for (const rp of reedPolygonsM) {
              if (pointInPolyXY(rp, px, py)) inReedPoly = true;
              minReedEdge = Math.min(minReedEdge, distToPath(rp, px, py, true));
            }
            const orthoSample = sampleOrthoVegAt(cLon, cLat);
            const northWestBias = Math.max(0, (cLat - 41.7426) / 0.0038) * 0.55 + Math.max(0, (44.7362 - cLon) / 0.0065) * 0.45;
            const shallowReedBelt = Math.max(0, Math.min(1, (2.25 - calcD) / 1.45)) * Math.max(0.25, northWestBias);
            const orthoReed = orthoSample && orthoSample.val === 2 ? 0.95 : 0;
            const reedVal = Math.max(orthoReed, inReedPoly ? 0.88 : 0, shallowReedBelt * 0.65) * (1 - pierNear * 0.65);
            reedDensity[idx] = Math.max(0, Math.min(1, reedVal));

            // Submerged macrophyte beds from NAPR imagery (captures NE Crescent, NW Apron & SW scallops accurately!)
            const orthoWeed = orthoSample ? (orthoSample.val === 2 ? 0.95 : orthoSample.val === 1 ? 0.86 : 0.05) : Math.max(0, Math.min(1, (2.95 - calcD) / 1.65)) * (0.45 + 0.45 * northWestBias);
            weedDensity[idx] = Math.max(reedDensity[idx], orthoWeed * (1 - pierNear * 0.45));

            // Weedline ecotone (Eklov 1997 / Skov & Koed 2004): directly traces NAPR open-water <-> weedbed perimeter!
            const orthoEdge = orthoSample ? orthoSample.edge : 0;
            const reedEdgeRing = minReedEdge < 55 ? Math.exp(-0.5 * Math.pow((minReedEdge - 14) / 11, 2)) * 0.65 : 0;
            weedEdgeScore[idx] = Math.max(orthoEdge, reedEdgeRing, pierNear * 0.6);

            baseTurbidity[idx] = Math.max(0.18, Math.min(0.75, 0.24 + reedDensity[idx] * 0.26 + infScore * 0.18));
            sandyFloor[idx] = Math.max(0, Math.min(0.35, (1 - reedDensity[idx]) * 0.20));
            hardBottom[idx] = Math.max(0.08, Math.min(0.92, 0.22 + pierNear * 0.68 + (cLon > 44.7368 && weedDensity[idx] < 0.35 ? 0.32 : 0) - reedDensity[idx] * 0.15));
          } else if (isTurtle) {
            // Turtle Lake: Mtatsminda forest overhang + NAPR-observed West tip, South point & SE bank cover + piers
            const southForestBias = Math.max(0, (41.7004 - cLat) / 0.0008);
            const cornerReed = Math.max(0, Math.min(1, (1.6 - calcD) / 1.1)) * (0.30 + 0.45 * southForestBias);
            let rDens = cornerReed;
            let wDens = Math.max(cornerReed, Math.max(0, Math.min(0.75, (2.15 - calcD) / 1.4)));
            let tEdge = Math.exp(-0.5 * Math.pow((calcD - 2.15) / 0.55, 2)) * 0.80;
            for (const cp of orthoCoverM) {
              const dc = Math.hypot(px - cp.x, py - cp.y);
              if (dc < cp.rM * 1.45) {
                const w = Math.exp(-0.5 * Math.pow(dc / (cp.rM * 0.65), 2));
                rDens = Math.max(rDens, cp.reed * w);
                wDens = Math.max(wDens, cp.weed * w);
                tEdge = Math.max(tEdge, Math.exp(-0.5 * Math.pow((dc - cp.rM * 0.85) / (cp.rM * 0.28), 2)) * 0.85);
              }
            }
            reedDensity[idx] = Math.max(0, Math.min(0.90, rDens * (1 - pierNear * 0.7)));
            weedDensity[idx] = Math.max(reedDensity[idx], wDens * (1 - pierNear * 0.4));
            weedEdgeScore[idx] = Math.max(tEdge, pierNear * 0.72);
            baseTurbidity[idx] = Math.max(0.15, Math.min(0.55, 0.20 + reedDensity[idx] * 0.16 + infScore * 0.14));
            sandyFloor[idx] = 0.10;
            hardBottom[idx] = Math.max(0.12, Math.min(0.95, 0.30 + pierNear * 0.65 + (cLat > 41.7006 ? 0.25 : 0)));
          } else if (isBazaleti) {
            // Bazaleti Tectonic Plateau Lake (879m ASL, max 7.0m): NAPR z=17 west emergent reeds + SW shallow shelf + 10 East resort piers
            const orthoSample = sampleOrthoVegAt(cLon, cLat);
            const westBias = Math.max(0, (44.6775 - cLon) / 0.0075);
            const shallowWestBelt = Math.max(0, Math.min(1, (2.4 - calcD) / 1.5)) * (0.25 + 0.65 * westBias);
            let bReed = orthoSample && orthoSample.val === 2 ? 0.94 : shallowWestBelt * 0.45;
            let bWeed = orthoSample
              ? (orthoSample.val === 2 ? 0.94 : orthoSample.val === 1 ? 0.80 : Math.max(0, (3.2 - calcD) / 2.2) * 0.22)
              : shallowWestBelt * 0.55;
            let bEdge = Math.max(
              orthoSample ? orthoSample.edge * 0.92 : 0,
              Math.exp(-0.5 * Math.pow((calcD - 2.6) / 0.75, 2)) * 0.55,
              pierNear * 0.78
            );
            for (const cp of orthoCoverM) {
              const dxC = px - cp.x;
              const dyC = py - cp.y;
              const maxRC = cp.rM * 1.45;
              if (Math.abs(dxC) > maxRC || Math.abs(dyC) > maxRC) continue;
              const dc = Math.hypot(dxC, dyC);
              if (dc < maxRC) {
                const w = Math.exp(-0.5 * Math.pow(dc / (cp.rM * 0.65), 2));
                bReed = Math.max(bReed, cp.reed * w);
                bWeed = Math.max(bWeed, cp.weed * w);
                const rim = Math.exp(-0.5 * Math.pow((dc - cp.rM * 0.85) / (cp.rM * 0.28), 2));
                bEdge = Math.max(bEdge, rim * 0.84);
              }
            }
            const orthoReed = Boolean(orthoSample && orthoSample.val === 2);
            reedDensity[idx] = Math.max(0, Math.min(0.95, bReed * (1 - pierNear * 0.65)));
            weedDensity[idx] = Math.max(reedDensity[idx], Math.min(0.95, bWeed * (1 - pierNear * 0.42)));
            weedEdgeScore[idx] = Math.min(1, bEdge);
            baseTurbidity[idx] = Math.max(0.15, Math.min(0.62, 0.20 + reedDensity[idx] * 0.18 + Math.max(0, (2.2 - calcD) / 2.2) * 0.12));
            sandyFloor[idx] = (cLon > 44.6820 && !orthoReed) ? 0.35 : 0.18;
            hardBottom[idx] = Math.max(0.10, Math.min(0.94, 0.28 + pierNear * 0.65 + (cLon > 44.6820 && !orthoReed ? 0.40 : 0) - reedDensity[idx] * 0.18));
          } else {
            // Algeti Canyon Reservoir: NAPR z=17 flooded delta brush, creek arm shelves, NE islet bay & rocky gorge walls
            const orthoSample = sampleOrthoVegAt(cLon, cLat);
            const gentleInflowShelf = axisEast < 0.28 && calcD < 5.5 ? Math.max(0, (5.5 - calcD) / 5.5) * 0.24 : 0;
            let aReed = gentleInflowShelf * 0.45;
            let aWeed = gentleInflowShelf;
            let aEdge = Math.exp(-0.5 * Math.pow((dShore - 28) / 14, 2)) * 0.35;

            if (orthoSample) {
              if (orthoSample.val === 2) {
                aReed = Math.max(aReed, 0.86);
                aWeed = Math.max(aWeed, 0.88);
              } else if (orthoSample.val === 1) {
                aWeed = Math.max(aWeed, 0.72);
              }
              if (orthoSample.edge > 0.05) {
                aEdge = Math.max(aEdge, orthoSample.edge * 0.88);
              }
            }
            for (const cp of orthoCoverM) {
              const dxC = px - cp.x;
              const dyC = py - cp.y;
              const maxRC = cp.rM * 1.45;
              if (Math.abs(dxC) > maxRC || Math.abs(dyC) > maxRC) continue;
              const dc = Math.hypot(dxC, dyC);
              if (dc < maxRC) {
                const w = Math.exp(-0.5 * Math.pow(dc / (cp.rM * 0.65), 2));
                aReed = Math.max(aReed, cp.reed * w);
                aWeed = Math.max(aWeed, cp.weed * w);
                const rim = Math.exp(-0.5 * Math.pow((dc - cp.rM * 0.85) / (cp.rM * 0.28), 2));
                aEdge = Math.max(aEdge, rim * 0.82);
              }
            }

            reedDensity[idx] = Math.max(0, Math.min(0.92, aReed));
            weedDensity[idx] = Math.max(reedDensity[idx], Math.min(0.94, aWeed));
            weedEdgeScore[idx] = Math.min(1, aEdge);
            baseTurbidity[idx] = Math.max(0.14, Math.min(0.76, 0.17 + infScore * 0.30 + Math.max(0, 0.35 - axisEast) * 0.22 + reedDensity[idx] * 0.12));
            sandyFloor[idx] = axisEast < 0.22 ? 0.38 : 0.10;
            hardBottom[idx] = Math.max(0.18, Math.min(0.95, Math.max(hard, 0.48 + axisEast * 0.28) * (1 - weedDensity[idx] * 0.55)));
          }
        }
      }
    }

    // Fuse calibrated C-MAP Genesis depth anchors into Tbilisi Sea unified bathymetric surface
    if (isTbilisiSea && Array.isArray(data.cmapAnchors) && data.cmapAnchors.length > 0) {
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
            if (dx > rMax || dx < -rMax || dy > rMax || dy < -rMax) continue;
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
    const baseInsideSnapshot = new Uint8Array(inside);
    const baseShoreDistSnapshot = new Float32Array(shoreDist);
    let customSonarCount = 0;
    let appliedShoreShiftM = 0;
    let appliedStageDeltaM = 0;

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
            depth[idx] = Math.max(0.4, Math.min(maxDepthCap, depth[idx] * (1 - blendAlpha) + sonarDepth * blendAlpha));
          }
        }
      }
      recomputeSlopes();
      return customSonarCount;
    }

    // Apply monthly Sentinel-2 NDWI water-level stage / perimeter adjustment idempotently from baseline
    function applyMonthlyWaterShift(shoreShiftM = 0, stageDeltaM = 0) {
      const sShift = Number(shoreShiftM || 0);
      const dShift = Number(stageDeltaM || 0);
      if (Math.abs(sShift - appliedShoreShiftM) < 0.25 && Math.abs(dShift - appliedStageDeltaM) < 0.05) {
        return false;
      }
      inside.set(baseInsideSnapshot);
      depth.set(baseDepthSnapshot);
      shoreDist.set(baseShoreDistSnapshot);
      appliedShoreShiftM = sShift;
      appliedStageDeltaM = dShift;

      if (Math.abs(sShift) < 1.5 && Math.abs(dShift) < 0.12) {
        recomputeSlopes();
        return true;
      }

      const maxEdgeCheck = Math.abs(sShift) + Math.max(cellW, cellH);
      for (let r = 0; r < rows; r++) {
        const py = y1 - (r + 0.5) * cellH;
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          const baseIn = baseInsideSnapshot[idx];
          if (sShift > 1.5) {
            if (baseIn) {
              shoreDist[idx] = baseShoreDistSnapshot[idx] + sShift;
              depth[idx] = Math.min(maxDepthCap, Math.max(0.4, baseDepthSnapshot[idx] + dShift));
            } else {
              const px = x0 + (c + 0.5) * cellW;
              // Fast AABB reject is handled by padM; nearestShore measures exact shore distance
              const sh = nearestShore(px, py);
              if (sh.dist <= sShift && sh.dist <= maxEdgeCheck) {
                inside[idx] = 1;
                const newSd = Math.max(0.5, sShift - sh.dist);
                shoreDist[idx] = newSd;
                depth[idx] = Math.max(0.35, Math.min(1.6, Math.abs(dShift) * (newSd / sShift) + 0.25));
                shoreNx[idx] = sh.nx;
                shoreNy[idx] = sh.ny;
                hardBottom[idx] = Math.max(hardBottom[idx], 0.52);
              }
            }
          } else if (sShift < -1.5 && baseIn) {
            const dryBand = -sShift;
            if (baseShoreDistSnapshot[idx] <= dryBand) {
              inside[idx] = 0;
              depth[idx] = 0;
              shoreDist[idx] = 0;
            } else {
              shoreDist[idx] = Math.max(0.5, baseShoreDistSnapshot[idx] - dryBand);
              depth[idx] = Math.max(0.35, baseDepthSnapshot[idx] + dShift);
            }
          }
        }
      }
      recomputeSlopes();
      return true;
    }

    // Trace upwind open-water fetch (meters) from any water point or shore segment along upwind unit vector (ux, uy)
    function computeWaterFetchAt(mx, my, ux, uy) {
      let fetchM = 0;
      const stepM = Math.max(16, Math.min(95, Math.round(lakeSpanM / 72)));
      const maxSteps = 70;
      for (let s = 1; s <= maxSteps; s++) {
        const sx = mx + ux * (s * stepM);
        const sy = my + uy * (s * stepM);
        const [c, r] = metersToGrid(sx, sy);
        if (c < 0 || c >= cols || r < 0 || r >= rows || !inside[r * cols + c]) {
          break;
        }
        fetchM = s * stepM;
      }
      return Math.max(stepM, fetchM);
    }

    // Multi-angle wrapped water fetch (0°, ±22°, ±44°) captures waves & gusts wrapping around headlands into bays
    function computeWrappedWaterFetchAt(mx, my, ux, uy) {
      const rays = [
        { ang: 0, w: 0.46 },
        { ang: 22 * DEG_TO_RAD, w: 0.18 },
        { ang: -22 * DEG_TO_RAD, w: 0.18 },
        { ang: 44 * DEG_TO_RAD, w: 0.09 },
        { ang: -44 * DEG_TO_RAD, w: 0.09 }
      ];
      let weightedFetch = 0;
      let maxFetch = 0;
      for (const ray of rays) {
        const ca = Math.cos(ray.ang);
        const sa = Math.sin(ray.ang);
        const rx = ux * ca - uy * sa;
        const ry = ux * sa + uy * ca;
        const f = computeWaterFetchAt(mx, my, rx, ry);
        weightedFetch += f * ray.w;
        if (f > maxFetch) maxFetch = f;
      }
      return { weightedFetch, maxFetch };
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
        sandyFloor: sandyFloor[idx],
        reedDensity: reedDensity[idx]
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
      if (!tg || !tg.elevations) {
        return { shelter: 0, centerShelter: 0, wrapLeak: 0, valleyFunnel: 0, peakDh: 0, maxSlope: 0 };
      }
      const lakeElev = tg.lakeSurfaceM || 539;
      // 5-ray upwind cone: straight upwind (0°) + ±24° shoulders + ±52° lateral hillside wrap paths
      const rays = [
        { ang: 0, w: 0.40, role: 'center' },
        { ang: 24 * DEG_TO_RAD, w: 0.18, role: 'shoulder' },
        { ang: -24 * DEG_TO_RAD, w: 0.18, role: 'shoulder' },
        { ang: 52 * DEG_TO_RAD, w: 0.12, role: 'flank' },
        { ang: -52 * DEG_TO_RAD, w: 0.12, role: 'flank' }
      ].map((r) => {
        const ca = Math.cos(r.ang);
        const sa = Math.sin(r.ang);
        return {
          ...r,
          rx: ux * ca - uy * sa,
          ry: ux * sa + uy * ca,
          alive: true,
          hitWater: false,
          maxSlope: 0,
          peakDh: 0
        };
      });

      const steps = [65, 130, 260, 460, 750, 1150, 1650, 2250];
      for (const d of steps) {
        for (const ray of rays) {
          if (!ray.alive) continue;
          const sx = mx + ray.rx * d;
          const sy = my + ray.ry * d;
          // If ray travels over open lake water beyond 95m, wind re-accelerates over smooth surface -> stop terrain shelter on that ray
          if (d >= 95 && sampleAtMeters(sx, sy)) {
            ray.alive = false;
            ray.hitWater = true;
            continue;
          }
          const dh = Math.max(0, terrainElevationAt(sx, sy) - lakeElev);
          const nearWeight = Math.exp(-d / 2200);
          const effSlope = (dh / d) * nearWeight;
          if (effSlope > ray.maxSlope) ray.maxSlope = effSlope;
          if (dh > ray.peakDh) ray.peakDh = dh;
        }
      }

      const toShelter = (slp) => Math.max(0, Math.min(1, (slp - 0.016) / 0.135));
      const cShelt = toShelter(rays[0].maxSlope);
      const lShelt = (toShelter(rays[1].maxSlope) + toShelter(rays[2].maxSlope)) * 0.5;
      const flankShelt = (toShelter(rays[3].maxSlope) + toShelter(rays[4].maxSlope)) * 0.5;

      // Wrap leakage: if straight upwind is hilly/blocked, yet flanking ±24°/±52° paths dip low or cross open water,
      // air flows AROUND the obstacle edges and wraps back into the shoreline behind it!
      const blockedMinFlank = Math.min(lShelt, flankShelt);
      const wrapLeak = Math.max(0, cShelt - blockedMinFlank) * 0.52 +
        (rays.filter((r) => r.role !== 'center' && r.hitWater).length * 0.09);

      // Valley/gorge channeling: steep cliffs on ±52° flanks with a lower corridor at 0° accelerate flow through the gap
      const valleyFunnel = (flankShelt > 0.42 && cShelt < 0.22) ? Math.min(0.35, (flankShelt - cShelt) * 0.55) : 0;

      const weightedRaw = cShelt * 0.42 + lShelt * 0.36 + flankShelt * 0.22;
      const netShelter = Math.max(0, Math.min(1, weightedRaw - wrapLeak * 0.42 - valleyFunnel * 0.5));
      const peakDh = Math.max(...rays.map((r) => r.peakDh));

      return {
        shelter: Number(netShelter.toFixed(3)),
        centerShelter: Number(cShelt.toFixed(3)),
        wrapLeak: Number(Math.min(1, wrapLeak).toFixed(3)),
        valleyFunnel: Number(valleyFunnel.toFixed(3)),
        peakDh: Math.round(peakDh),
        maxSlope: Number(rays[0].maxSlope.toFixed(3))
      };
    }

    return {
      cols, rows, x0, y0, x1, y1, cellW, cellH,
      lakeId, ecoType, maxDepthCap, lakeSpanM, lakeConfig: data,
      polyM, landmarkM, reedPolygonsM, piersM,
      inside, shoreDist, depth, slope, weedDensity, weedEdgeScore, reedDensity,
      hardBottom, pierProximity, shoreNx, shoreNy, inflowWeight, nwCoolingWeight, basinFactor,
      baseTurbidity, sandyFloor,
      getCustomSonarCount: () => customSonarCount,
      getWaterShift: () => ({ shoreShiftM: appliedShoreShiftM, stageDeltaM: appliedStageDeltaM }),
      applyMonthlyWaterShift,
      blendSonarPoints,
      terrainElevationAt, upwindRidgeShelter,
      computeWaterFetchAt, computeWrappedWaterFetchAt, smbWaveMetrics,
      toMeters, toLonLat, cellToMeters, metersToGrid, sampleAtMeters, computeWindFields
    };
  }

  global.TbilisiBathymetry = { createBathymetryGrid };
})(window);
