// C-MAP Genesis Bathymetry, Variable-Opacity Concentration Clouds, Contours, Wind Vectors & Telemetry Charts
(function (global) {
  function lerpColorStops(stops, t) {
    if (t <= stops[0][0]) return stops[0][1];
    const last = stops[stops.length - 1];
    if (t >= last[0]) return last[1];
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i];
      const [t1, c1] = stops[i + 1];
      if (t >= t0 && t <= t1) {
        const f = (t - t0) / (t1 - t0);
        return [
          Math.round(c0[0] + (c1[0] - c0[0]) * f),
          Math.round(c0[1] + (c1[1] - c0[1]) * f),
          Math.round(c0[2] + (c1[2] - c0[2]) * f),
          Math.round(c0[3] + (c1[3] - c0[3]) * f)
        ];
      }
    }
    return last[1];
  }

  // Lowrance C-MAP Genesis depth palette
  const BATHY_STOPS = [
    [0.0, [48, 178, 172, 255]],   // 0-1.5m shoal teal-sand
    [3.0, [24, 155, 194, 255]],   // 3m shallow cyan
    [7.0, [18, 118, 178, 255]],   // 7m shelf blue
    [13.0, [15, 84, 150, 255]],   // 13m mid-slope
    [21.0, [13, 55, 118, 255]],   // 21m basin blue
    [32.0, [10, 34, 82, 255]],    // 32m deep trench
    [45.0, [6, 20, 54, 255]]      // 45m abyssal
  ];

  // Marching Squares contour extraction for clean vector isobaths
  function extractContours(field, inside, cols, rows, levels, x0, y1, cellW, cellH) {
    const result = {};
    for (const lv of levels) result[lv] = [];

    for (const level of levels) {
      const segs = result[level];
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          const i0 = r * cols + c;
          const i1 = i0 + 1;
          const i2 = (r + 1) * cols + c + 1;
          const i3 = (r + 1) * cols + c;
          if (!inside[i0] && !inside[i1] && !inside[i2] && !inside[i3]) continue;

          const v0 = inside[i0] ? field[i0] : 0;
          const v1 = inside[i1] ? field[i1] : 0;
          const v2 = inside[i2] ? field[i2] : 0;
          const v3 = inside[i3] ? field[i3] : 0;

          let mask = 0;
          if (v0 >= level) mask |= 8;
          if (v1 >= level) mask |= 4;
          if (v2 >= level) mask |= 2;
          if (v3 >= level) mask |= 1;
          if (mask === 0 || mask === 15) continue;

          const px0 = x0 + (c + 0.5) * cellW;
          const py0 = y1 - (r + 0.5) * cellH;
          const px1 = px0 + cellW;
          const py1 = py0 - cellH;

          const interp = (a, b, va, vb) => {
            const d = vb - va;
            if (Math.abs(d) < 1e-6) return 0.5 * (a + b);
            return a + ((level - va) / d) * (b - a);
          };

          const top = [interp(px0, px1, v0, v1), py0];
          const right = [px1, interp(py0, py1, v1, v2)];
          const bottom = [interp(px0, px1, v3, v2), py1];
          const left = [px0, interp(py0, py1, v0, v3)];

          switch (mask) {
            case 1: case 14: segs.push([left, bottom]); break;
            case 2: case 13: segs.push([bottom, right]); break;
            case 3: case 12: segs.push([left, right]); break;
            case 4: case 11: segs.push([top, right]); break;
            case 5: segs.push([left, top], [bottom, right]); break;
            case 6: case 9: segs.push([top, bottom]); break;
            case 7: case 8: segs.push([left, top]); break;
            case 10: segs.push([top, right], [left, bottom]); break;
          }
        }
      }
    }
    return result;
  }

  function createMapRenderer(canvas, initialBath) {
    let bath = initialBath;
    const ctx = canvas.getContext('2d');
    let contourLevels = [2, 5, 8, 10, 12, 15, 20, 25, 30, 35, 40];
    let contours = {};

    // Build offscreen bathymetry raster canvas
    const bathyCanvas = document.createElement('canvas');
    bathyCanvas.width = bath.cols;
    bathyCanvas.height = bath.rows;
    const bCtx = bathyCanvas.getContext('2d');

    // Build offscreen weed / reedbed raster canvas
    const weedCanvas = document.createElement('canvas');
    weedCanvas.width = bath.cols;
    weedCanvas.height = bath.rows;
    const wCtx = weedCanvas.getContext('2d');

    function rebuildWeedLayer() {
      const wImg = wCtx.createImageData(bath.cols, bath.rows);
      const reedArr = bath.reedDensity || null;
      for (let i = 0; i < bath.cols * bath.rows; i++) {
        const off = i * 4;
        if (!bath.inside[i]) {
          wImg.data[off + 3] = 0;
          continue;
        }
        const wd = bath.weedDensity[i];
        const we = bath.weedEdgeScore[i];
        const rd = reedArr ? reedArr[i] : 0;
        if (wd > 0.05 || we > 0.25 || rd > 0.15) {
          const isReed = rd > 0.45;
          const isEdge = !isReed && we > 0.55;
          wImg.data[off] = isReed ? 180 : isEdge ? 132 : 34;
          wImg.data[off + 1] = isReed ? 155 : isEdge ? 204 : 165;
          wImg.data[off + 2] = isReed ? 48 : isEdge ? 22 : 95;
          wImg.data[off + 3] = Math.min(210, Math.round((Math.max(wd, rd) * 0.60 + we * 0.35) * 195));
        }
      }
      wCtx.putImageData(wImg, 0, 0);
    }

    function refreshBathymetry() {
      const maxCap = bath.maxDepthCap || 45;
      if (bathyCanvas.width !== bath.cols || bathyCanvas.height !== bath.rows) {
        bathyCanvas.width = bath.cols;
        bathyCanvas.height = bath.rows;
        weedCanvas.width = bath.cols;
        weedCanvas.height = bath.rows;
        if (typeof cloudCanvas !== 'undefined') {
          cloudCanvas.width = bath.cols;
          cloudCanvas.height = bath.rows;
          fogCanvas.width = bath.cols;
          fogCanvas.height = bath.rows;
        }
      }
      if (maxCap <= 5) {
        contourLevels = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4];
      } else if (maxCap <= 8) {
        contourLevels = [0.5, 1, 2, 3, 4, 5, 6, 7];
      } else if (maxCap >= 50) {
        contourLevels = [2, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
      } else {
        contourLevels = [2, 5, 8, 10, 12, 15, 20, 25, 30, 35, 40];
      }

      contours = extractContours(
        bath.depth, bath.inside, bath.cols, bath.rows,
        contourLevels, bath.x0, bath.y1, bath.cellW, bath.cellH
      );
      const bImg = bCtx.createImageData(bath.cols, bath.rows);
      const depthScale = maxCap <= 5 ? (34 / maxCap) : maxCap <= 8 ? (36 / maxCap) : maxCap >= 50 ? (45 / maxCap) : 1.0;
      for (let i = 0; i < bath.cols * bath.rows; i++) {
        const off = i * 4;
        if (!bath.inside[i]) {
          bImg.data[off + 3] = 0;
          continue;
        }
        const [r, g, b, a] = lerpColorStops(BATHY_STOPS, bath.depth[i] * depthScale);
        bImg.data[off] = r;
        bImg.data[off + 1] = g;
        bImg.data[off + 2] = b;
        bImg.data[off + 3] = a;
      }
      bCtx.putImageData(bImg, 0, 0);
      rebuildWeedLayer();
    }
    refreshBathymetry();

    // Offscreen variable-opacity concentration cloud canvas & sandy-fog water clarity canvas
    const cloudCanvas = document.createElement('canvas');
    cloudCanvas.width = bath.cols;
    cloudCanvas.height = bath.rows;
    const cCtx = cloudCanvas.getContext('2d');

    const fogCanvas = document.createElement('canvas');
    fogCanvas.width = bath.cols;
    fogCanvas.height = bath.rows;
    const fCtx = fogCanvas.getContext('2d');
    let cloudContours = null;

    function setBathymetry(newBath) {
      bath = newBath;
      refreshBathymetry();
      fitToCanvas();
    }

    // Web-Mercator tile cache for real Satellite / Street Map overlay
    const tileCache = new Map();
    const DEG_RAD = Math.PI / 180;

    function getTileImage(url) {
      let entry = tileCache.get(url);
      if (!entry) {
        if (tileCache.size > 240) {
          const oldestKey = tileCache.keys().next().value;
          tileCache.delete(oldestKey);
        }
        const img = new Image();
        img.crossOrigin = 'anonymous';
        entry = { img, loaded: false, failed: false };
        img.onload = () => { entry.loaded = true; };
        img.onerror = () => { entry.failed = true; };
        img.src = url;
        tileCache.set(url, entry);
      }
      return entry;
    }

    function lonToTileX(lon, z) {
      return Math.floor(((lon + 180) / 360) * Math.pow(2, z));
    }

    function latToTileY(lat, z) {
      const r = lat * DEG_RAD;
      return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * Math.pow(2, z));
    }

    function tileXToLon(x, z) {
      return (x / Math.pow(2, z)) * 360 - 180;
    }

    function tileYToLat(y, z) {
      const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
      return Math.atan(Math.sinh(n)) / DEG_RAD;
    }

    function drawTileLayer(w, h, mode) {
      const centerLat = (bath.lakeConfig && bath.lakeConfig.center && bath.lakeConfig.center.lat) || 41.742056;
      const mPerLonDyn = 111320 * Math.cos(centerLat * DEG_RAD);
      const pxPerDegLon = view.zoom * mPerLonDyn;
      const zFloat = Math.log2((pxPerDegLon * 360) / 256);
      const maxModeZ = (mode === 'esri' || mode === 'osm') ? 18 : 21;
      const zTarget = Math.max(12, Math.min(maxModeZ, Math.round(zFloat)));

      const [wxMin, wyMax] = screenToWorld(0, 0);
      const [wxMax, wyMin] = screenToWorld(w, h);
      const [lonMin, latMax] = bath.toLonLat(wxMin, wyMax);
      const [lonMax, latMin] = bath.toLonLat(wxMax, wyMin);

      const drawPass = (urlBuilder, alpha = 1.0, zCap = 21) => {
        const z = Math.max(12, Math.min(zCap, zTarget));
        const maxTile = Math.pow(2, z) - 1;
        const tx0 = Math.max(0, lonToTileX(lonMin, z));
        const tx1 = Math.min(maxTile, lonToTileX(lonMax, z));
        const ty0 = Math.max(0, latToTileY(latMax, z));
        const ty1 = Math.min(maxTile, latToTileY(latMin, z));

        // Guard against runaway tile count on ultra-wide viewports
        if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 120) return;

        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.globalAlpha = alpha;
        for (let ty = ty0; ty <= ty1; ty++) {
          const tLat0 = tileYToLat(ty, z);
          const tLat1 = tileYToLat(ty + 1, z);
          for (let tx = tx0; tx <= tx1; tx++) {
            const tLon0 = tileXToLon(tx, z);
            const tLon1 = tileXToLon(tx + 1, z);
            const [mx0, my0] = bath.toMeters(tLon0, tLat0);
            const [mx1, my1] = bath.toMeters(tLon1, tLat1);
            const [sx0, sy0] = worldToScreen(mx0, my0);
            const [sx1, sy1] = worldToScreen(mx1, my1);
            const entry = getTileImage(urlBuilder(tx, ty, z));
            if (entry.loaded) {
              ctx.drawImage(entry.img, sx0, sy0, sx1 - sx0 + 0.6, sy1 - sy0 + 0.6);
            } else {
              // Seamless parent-tile cushion while higher zoom tiles stream in
              for (let dz = 1; dz <= 3 && (z - dz) >= 12; dz++) {
                const pz = z - dz;
                const scale = 1 << dz;
                const ptx = Math.floor(tx / scale);
                const pty = Math.floor(ty / scale);
                const pEntry = tileCache.get(urlBuilder(ptx, pty, pz));
                if (pEntry && pEntry.loaded && pEntry.img.width) {
                  const subSize = pEntry.img.width / scale;
                  const subX = (tx % scale) * subSize;
                  const subY = (ty % scale) * subSize;
                  ctx.drawImage(pEntry.img, subX, subY, subSize, subSize, sx0, sy0, sx1 - sx0 + 0.6, sy1 - sy0 + 0.6);
                  break;
                }
              }
            }
          }
        }
        ctx.restore();
      };

      const naprUrl = (x, y, zoom) => `https://nt0.napr.gov.ge/NGCache?x=${x}&y=${y}&z=${zoom}&l=ORTHO_GEORGIA_4`;
      const googleSatUrl = (x, y, zoom) => `https://mt1.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${zoom}`;
      const googleHybUrl = (x, y, zoom) => `https://mt1.google.com/vt/lyrs=y&x=${x}&y=${y}&z=${zoom}`;
      const esriUrl = (x, y, zoom) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${y}/${x}`;
      const roadsUrl = (x, y, zoom) => `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/${zoom}/${y}/${x}`;
      const placesUrl = (x, y, zoom) => `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${zoom}/${y}/${x}`;

      if (mode === 'osm') {
        drawPass((x, y, zoom) => `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`, 0.80, 18);
      } else if (mode === 'google') {
        drawPass(googleHybUrl, 0.90, 20);
      } else if (mode === 'esri') {
        drawPass(esriUrl, 0.85, 18);
        drawPass(roadsUrl, 0.85, 17);
        drawPass(placesUrl, 0.90, 17);
      } else if (mode === 'napr_clean') {
        // Pure NAPR z=12..21 Aerial Orthophoto without street overlays
        drawPass(googleSatUrl, 0.45, 18);
        drawPass(naprUrl, 0.94, 21);
      } else {
        // Default Satellite Mode ('napr' / 'satellite'): Official Georgia NAPR Ultra-HD Orthophoto up to z=21 + Esri labels
        drawPass(googleSatUrl, 0.40, 18);
        drawPass(naprUrl, 0.92, 21);
        drawPass(roadsUrl, 0.72, 17);
        drawPass(placesUrl, 0.85, 17);
      }
    }

    // View camera state (center mx, my and zoom pixels-per-meter)
    const view = {
      cx: 0,
      cy: 0,
      zoom: 0.12,
      fitZoom: 0.12
    };

    function getMaxZoom() {
      return Math.max(view.fitZoom * 28, 14.0);
    }

    function getMinZoom() {
      return view.fitZoom * 0.7;
    }

    function fitToCanvas() {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      const worldW = bath.x1 - bath.x0;
      const worldH = bath.y1 - bath.y0;
      view.fitZoom = Math.min((w * 0.82) / worldW, (h * 0.78) / worldH);
      view.zoom = view.fitZoom;
      view.cx = (bath.x0 + bath.x1) * 0.5;
      view.cy = (bath.y0 + bath.y1) * 0.5;
    }

    function worldToScreen(mx, my) {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      return [
        w * 0.5 + (mx - view.cx) * view.zoom,
        h * 0.5 - (my - view.cy) * view.zoom
      ];
    }

    function screenToWorld(sx, sy) {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      return [
        view.cx + (sx - w * 0.5) / view.zoom,
        view.cy - (sy - h * 0.5) / view.zoom
      ];
    }

    function updateCloudTexture(cloudResult) {
      const { cloudField, turbidityField, meta } = cloudResult;
      const img = cCtx.createImageData(bath.cols, bath.rows);
      const fImg = fCtx.createImageData(bath.cols, bath.rows);
      for (let i = 0; i < cloudField.length; i++) {
        if (!bath.inside[i]) continue;
        const off = i * 4;
        const val = cloudField[i];
        if (val > 0.01) {
          const [r, g, b, a] = lerpColorStops(meta.cloudColorStops, val);
          img.data[off] = r;
          img.data[off + 1] = g;
          img.data[off + 2] = b;
          img.data[off + 3] = a;
        }
        const turb = turbidityField ? turbidityField[i] : 0;
        if (turb > 0.32) {
          // Subtle warm sandy-silty haze over foggy water (peaks in upper Small Sea)
          const hazeStrength = Math.min(1, (turb - 0.32) / 0.55);
          fImg.data[off] = 214;
          fImg.data[off + 1] = 186;
          fImg.data[off + 2] = 132;
          fImg.data[off + 3] = Math.round(hazeStrength * 145);
        }
      }
      cCtx.putImageData(img, 0, 0);
      fCtx.putImageData(fImg, 0, 0);
      cloudContours = extractContours(
        cloudField, bath.inside, bath.cols, bath.rows,
        [0.58, 0.76, 0.89], bath.x0, bath.y1, bath.cellW, bath.cellH
      );
    }

    function clipShorelinePath(context) {
      context.beginPath();
      bath.polyM.forEach(([mx, my], idx) => {
        const [sx, sy] = worldToScreen(mx, my);
        if (idx === 0) context.moveTo(sx, sy);
        else context.lineTo(sx, sy);
      });
      context.closePath();
    }

    function render(state) {
      const {
        layers,
        cloudResult,
        limno,
        hoverSample,
        clickedSpot,
        fieldLogs,
        selectedAreaRank,
        baseMapMode,
        animPhase,
        userLocation,
        phoneHeading
      } = state;

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 1. Land backdrop (C-MAP Genesis dark slate or live Satellite / Street Map overlay)
      ctx.fillStyle = '#0b111c';
      ctx.fillRect(0, 0, w, h);

      if (layers.baseMap) {
        drawTileLayer(w, h, baseMapMode || 'satellite');
      }

      // Subtle metric lat/lon grid
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
      ctx.lineWidth = 1;
      const gridStepM = 1000;
      const startGx = Math.floor(bath.x0 / gridStepM) * gridStepM;
      for (let gx = startGx; gx <= bath.x1; gx += gridStepM) {
        const [sx] = worldToScreen(gx, 0);
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, h);
        ctx.stroke();
      }
      const startGy = Math.floor(bath.y0 / gridStepM) * gridStepM;
      for (let gy = startGy; gy <= bath.y1; gy += gridStepM) {
        const [, sy] = worldToScreen(0, gy);
        ctx.beginPath();
        ctx.moveTo(0, sy);
        ctx.lineTo(w, sy);
        ctx.stroke();
      }

      // Compute screen bounds of bathymetry grid
      const [bx0, by0] = worldToScreen(bath.x0, bath.y1);
      const [bx1, by1] = worldToScreen(bath.x1, bath.y0);
      const bw = bx1 - bx0;
      const bh = by1 - by0;

      // 2. Clip inside exact Tbilisi Sea shoreline for water, bathymetry, weeds & clouds
      ctx.save();
      clipShorelinePath(ctx);
      ctx.clip();

      // Base water & C-MAP shaded bathymetry
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (layers.bathymetry) {
        ctx.drawImage(bathyCanvas, bx0, by0, bw, bh);
      } else {
        ctx.fillStyle = '#0c2748';
        ctx.fillRect(bx0, by0, bw, bh);
      }

      // 3. 15-50m Perimeter Weed Belt & Sandy-Water Fog Clarity layers
      if (layers.weeds) {
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.drawImage(weedCanvas, bx0, by0, bw, bh);
        ctx.restore();
      }

      const cellScreenW = bath.cellW * view.zoom;

      if (layers.fog) {
        ctx.save();
        ctx.filter = `blur(${Math.max(1.5, Math.min(8, Math.round(cellScreenW * 0.9)))}px)`;
        ctx.globalAlpha = 0.72;
        ctx.drawImage(fogCanvas, bx0, by0, bw, bh);
        ctx.restore();
      }

      // 4. Marching Squares Depth Contours
      if (layers.contours) {
        for (const level of contourLevels) {
          const isMajor = bath.maxDepthCap <= 5
            ? (level === 1 || level === 2 || level === 3)
            : bath.maxDepthCap <= 8
              ? (level === 2 || level === 4 || level === 6)
              : (level % 10 === 0 || level === 5);
          ctx.strokeStyle = isMajor ? 'rgba(125, 211, 252, 0.34)' : 'rgba(125, 211, 252, 0.14)';
          ctx.lineWidth = isMajor ? 1.15 : 0.75;
          ctx.beginPath();
          const segs = contours[level] || [];
          for (let i = 0; i < segs.length; i++) {
            const [[ax, ay], [bx, by]] = segs[i];
            const [sax, say] = worldToScreen(ax, ay);
            const [sbx, sby] = worldToScreen(bx, by);
            ctx.moveTo(sax, say);
            ctx.lineTo(sbx, sby);
          }
          ctx.stroke();

          // Sparse clean depth labels on major contours when zoomed in enough
          if (isMajor && segs.length > 14 && cellScreenW > 2.2) {
            ctx.fillStyle = 'rgba(186, 230, 253, 0.55)';
            ctx.font = '600 9px "JetBrains Mono", monospace';
            const stride = Math.max(20, Math.floor(segs.length / 4));
            for (let i = Math.floor(stride / 2); i < segs.length; i += stride) {
              const [[ax, ay], [bx, by]] = segs[i];
              const [lx, ly] = worldToScreen((ax + bx) * 0.5, (ay + by) * 0.5);
              ctx.fillText(`${level}m`, lx + 2, ly - 2);
            }
          }
        }
      }

      // 5. Variable-Opacity Fish Concentration Clouds — crisp zoom-adaptive rendering + iso-hotspot rings when zoomed in
      const zoomRatio = view.zoom / (view.fitZoom || view.zoom || 1);
      if (layers.clouds && cloudResult) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const outerBlur = Math.max(0.8, Math.min(6.5, 5.2 / Math.sqrt(Math.max(1, zoomRatio))));
        ctx.filter = `blur(${outerBlur.toFixed(1)}px)`;
        ctx.globalAlpha = 0.72;
        ctx.drawImage(cloudCanvas, bx0, by0, bw, bh);

        const innerBlur = zoomRatio > 2.2 ? 0 : Math.max(0, 1.8 - zoomRatio * 0.65);
        ctx.filter = innerBlur > 0.25 ? `blur(${innerBlur.toFixed(1)}px)` : 'none';
        ctx.globalAlpha = zoomRatio > 2.0 ? 0.92 : 0.86;
        ctx.drawImage(cloudCanvas, bx0, by0, bw, bh);
        ctx.restore();

        // When zoomed into coves/weedbeds (>= 1.45x), fade in vector concentration iso-contours for pinpoint pockets
        if (cloudContours && zoomRatio >= 1.45) {
          const isoAlpha = Math.min(1, (zoomRatio - 1.45) / 1.4);
          const isoStyles = [
            { lv: 0.58, color: `rgba(251, 191, 36, ${(0.28 * isoAlpha).toFixed(2)})`, lw: 0.9, dash: [4, 4] },
            { lv: 0.76, color: `rgba(249, 115, 22, ${(0.52 * isoAlpha).toFixed(2)})`, lw: 1.25, dash: [] },
            { lv: 0.89, color: `rgba(254, 240, 138, ${(0.78 * isoAlpha).toFixed(2)})`, lw: 1.6, dash: [] }
          ];
          ctx.save();
          for (const st of isoStyles) {
            const segs = cloudContours[st.lv];
            if (!segs || !segs.length) continue;
            ctx.strokeStyle = st.color;
            ctx.lineWidth = st.lw;
            ctx.setLineDash(st.dash);
            ctx.beginPath();
            for (let i = 0; i < segs.length; i++) {
              const [[ax, ay], [bx, by]] = segs[i];
              const [sax, say] = worldToScreen(ax, ay);
              const [sbx, sby] = worldToScreen(bx, by);
              ctx.moveTo(sax, say);
              ctx.lineTo(sbx, sby);
            }
            ctx.stroke();
          }
          ctx.restore();
        }

        // Highlight selected suggested fishing cloud area with a soft radial aura (no dots!)
        if (selectedAreaRank && cloudResult.suggestions) {
          const area = cloudResult.suggestions.find((s) => s.rank === selectedAreaRank);
          if (area) {
            const [ax, ay] = worldToScreen(area.mx, area.my);
            const radPx = Math.max(24, Math.min(72, ((bath.lakeSpanM || 6000) * 0.055) * view.zoom));
            const pulse = 0.85 + 0.15 * Math.sin(animPhase * 3.5);
            const grad = ctx.createRadialGradient(ax, ay, radPx * 0.15, ax, ay, radPx * 1.25);
            grad.addColorStop(0, 'rgba(255, 255, 255, 0.24)');
            grad.addColorStop(0.55, 'rgba(250, 204, 21, 0.18)');
            grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(ax, ay, radPx * 1.25 * pulse, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = 'rgba(253, 224, 71, 0.75)';
            ctx.setLineDash([5, 4]);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(ax, ay, radPx * 0.85, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      }

      // 6. Live Wind Drift Streamlines over the water (grid scaled cleanly to lake size)
      if (layers.wind && limno) {
        const pushRad = ((limno.liveWindDir + 180) % 360) * Math.PI / 180;
        const dx = Math.sin(pushRad);
        const dy = -Math.cos(pushRad); // canvas Y is down
        const windNorm = Math.min(1, limno.liveWindSpeed / 30);
        const arrowLen = 14 + windNorm * 24;
        const stepM = Math.max(40, Math.min(580, Math.round((bath.x1 - bath.x0) / 14)));
        const margin = Math.round(stepM * 0.45);

        ctx.strokeStyle = `rgba(224, 242, 254, ${0.18 + windNorm * 0.34})`;
        ctx.fillStyle = `rgba(224, 242, 254, ${0.24 + windNorm * 0.40})`;
        ctx.lineWidth = 1.25;

        for (let my = bath.y0 + margin; my <= bath.y1 - margin; my += stepM) {
          for (let mx = bath.x0 + margin; mx <= bath.x1 - margin; mx += stepM) {
            const sample = bath.sampleAtMeters(mx, my);
            if (!sample) continue;
            const shift = ((animPhase * (18 + windNorm * 35)) % 40) - 20;
            const [sx, sy] = worldToScreen(mx, my);
            const cx = sx + dx * shift * 0.35;
            const cy = sy + dy * shift * 0.35;
            const ex = cx + dx * arrowLen;
            const ey = cy + dy * arrowLen;

            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(ex, ey);
            ctx.stroke();

            // Tiny arrowhead
            const angle = Math.atan2(dy, dx);
            ctx.beginPath();
            ctx.moveTo(ex, ey);
            ctx.lineTo(ex - 5 * Math.cos(angle - 0.5), ey - 5 * Math.sin(angle - 0.5));
            ctx.lineTo(ex - 5 * Math.cos(angle + 0.5), ey - 5 * Math.sin(angle + 0.5));
            ctx.closePath();
            ctx.fill();
          }
        }

        // 6a. Subtle Shoreline Wind-Wrapping Filaments around coves, capes & hill lee edges
        if (cloudResult && Array.isArray(cloudResult.shoreSpots) && cloudResult.shoreSpots.length > 6 && limno.liveWindSpeed >= 2.0) {
          const spots = cloudResult.shoreSpots;
          const sn = spots.length;
          const pxPerSeg = Math.max(2, (spots[0].len || 25) * view.zoom);
          const stride = Math.max(1, Math.round(46 / pxPerSeg)); // space particles ~46px along visible shoreline
          const edgeOffsetM = 11 / Math.max(0.04, view.zoom); // sit subtly 11px inside water edge
          ctx.save();
          ctx.lineCap = 'round';
          for (let i = 0; i < sn; i += stride) {
            const s0 = spots[i];
            const sMid = spots[(i + 1) % sn];
            const sFar = spots[(i + 2) % sn];
            if (s0.fx == null || s0.fy == null) continue;

            const effRatio = Math.min(1.25, (s0.effWind ?? limno.liveWindSpeed) / 24);
            const flowSpeed = 0.45 + effRatio * 1.45;
            const tPhase = (animPhase * flowSpeed + i * 0.37) % 1;
            // Smooth fade-in and fade-out lifecycle along the ribbon
            const lifeAlpha = Math.sin(tPhase * Math.PI);
            const baseAlpha = s0.tier === 'best'
              ? (0.14 + effRatio * 0.14)
              : s0.tier === 'okay'
                ? (0.24 + effRatio * 0.22)
                : (0.30 + effRatio * 0.26);
            const alpha = Math.min(0.62, baseAlpha * lifeAlpha);
            if (alpha < 0.04) continue;

            const [x0, y0] = worldToScreen(s0.mx + s0.nx * edgeOffsetM, s0.my + s0.ny * edgeOffsetM);
            if (x0 < -40 || x0 > w + 40 || y0 < -40 || y0 > h + 40) continue;

            // Glide along wrapped vector (fx, -fy in screen space) curving smoothly through neighboring edge flow
            const ribbonLen = 14 + Math.min(20, effRatio * 18);
            const travel = (tPhase - 0.35) * ribbonLen * 0.85;
            const fx1 = s0.fx, fy1 = -s0.fy;
            const fx2 = ((sMid.fx ?? s0.fx) + (sFar.fx ?? s0.fx)) * 0.5;
            const fy2 = -(((sMid.fy ?? s0.fy) + (sFar.fy ?? s0.fy)) * 0.5);
            const ax = x0 + fx1 * travel;
            const ay = y0 + fy1 * travel;
            const cx = ax + fx1 * (ribbonLen * 0.55);
            const cy = ay + fy1 * (ribbonLen * 0.55);
            const bx = cx + fx2 * (ribbonLen * 0.55);
            const by = cy + fy2 * (ribbonLen * 0.55);

            ctx.strokeStyle = s0.tier === 'best'
              ? `rgba(167, 243, 208, ${alpha.toFixed(3)})`
              : s0.tier === 'okay'
                ? `rgba(224, 242, 254, ${alpha.toFixed(3)})`
                : `rgba(254, 215, 170, ${alpha.toFixed(3)})`;
            ctx.lineWidth = s0.tier === 'best' ? 1.15 : 1.45;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.quadraticCurveTo(cx, cy, bx, by);
            ctx.stroke();

            // Delicate tip chevron
            const tipAng = Math.atan2(by - cy, bx - cx);
            ctx.beginPath();
            ctx.moveTo(bx, by);
            ctx.lineTo(bx - 4.2 * Math.cos(tipAng - 0.55), by - 4.2 * Math.sin(tipAng - 0.55));
            ctx.moveTo(bx, by);
            ctx.lineTo(bx - 4.2 * Math.cos(tipAng + 0.55), by - 4.2 * Math.sin(tipAng + 0.55));
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      ctx.restore(); // End shoreline clip

      // 6b. Render OSM Emergent Reedbeds (Lisi) & Wooden Piers (Lisi / Turtle) outside/along banks
      if (layers.weeds && Array.isArray(bath.reedPolygonsM) && bath.reedPolygonsM.length > 0) {
        ctx.save();
        ctx.fillStyle = 'rgba(202, 178, 72, 0.22)';
        ctx.strokeStyle = 'rgba(202, 178, 72, 0.55)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 3]);
        for (const ring of bath.reedPolygonsM) {
          if (ring.length < 3) continue;
          ctx.beginPath();
          for (let i = 0; i < ring.length; i++) {
            const [rx, ry] = worldToScreen(ring[i][0], ring[i][1]);
            if (i === 0) ctx.moveTo(rx, ry);
            else ctx.lineTo(rx, ry);
          }
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
      if (Array.isArray(bath.piersM) && bath.piersM.length > 0) {
        ctx.save();
        ctx.strokeStyle = '#fbbf24';
        ctx.fillStyle = 'rgba(251, 191, 36, 0.45)';
        ctx.lineWidth = 2.0;
        for (const pr of bath.piersM) {
          if (pr.length < 2) continue;
          ctx.beginPath();
          for (let i = 0; i < pr.length; i++) {
            const [px, py] = worldToScreen(pr[i][0], pr[i][1]);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // 7. Crisp C-MAP Shoreline Rim
      clipShorelinePath(ctx);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // 7b. Best (Green), Manageable (Yellow) & Bad/Exposed (Red) Wind-Wrap Shore Fishing Outlines
      if (layers.shoreSpots && cloudResult && Array.isArray(cloudResult.shoreSpots)) {
        const offsetM = 3.2 / Math.max(0.04, view.zoom); // ~3.2px outward onto shoreline bank
        const drawTier = (tierName, casingColor, strokeColor, lineW) => {
          const segs = cloudResult.shoreSpots.filter((s) => s.tier === tierName);
          if (segs.length === 0) return;

          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          // Mitered vertex normals give continuous cornered runs around coves, capes & bays
          ctx.beginPath();
          for (let i = 0; i < segs.length; i++) {
            const s = segs[i];
            const anx = s.anx ?? s.nx;
            const any = s.any ?? s.ny;
            const bnx = s.bnx ?? s.nx;
            const bny = s.bny ?? s.ny;
            const [sax, say] = worldToScreen(s.ax - anx * offsetM, s.ay - any * offsetM);
            const [sbx, sby] = worldToScreen(s.bx - bnx * offsetM, s.by - bny * offsetM);
            ctx.moveTo(sax, say);
            ctx.lineTo(sbx, sby);
          }
          ctx.strokeStyle = casingColor;
          ctx.lineWidth = lineW + 2.8;
          ctx.stroke();

          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = lineW;
          ctx.stroke();
          ctx.restore();
        };

        drawTier('bad', 'rgba(7, 11, 20, 0.72)', '#ef4444', 3.2);
        drawTier('okay', 'rgba(7, 11, 20, 0.75)', '#facc15', 3.6);
        drawTier('best', 'rgba(7, 11, 20, 0.82)', '#22c55e', 4.4);
      }

      // 8. Subtle Landmark & Cloud Zone Annotations (with overlap avoidance)
      const i18n = global.TbilisiI18n;
      const loc = (s) => (i18n ? i18n.localizeText(s) : s);
      const tKey = (k, fb) => (i18n ? i18n.t(k) : fb);
      if (layers.labels) {
        const placedBoxes = [];

        // Rank cloud labels (#1, #2, #3...) over highest-density cloud centers
        if (layers.clouds && cloudResult && cloudResult.suggestions) {
          for (const area of cloudResult.suggestions) {
            const [sx, sy] = worldToScreen(area.mx, area.my);
            ctx.font = '700 11px "JetBrains Mono", monospace';
            const zoneWord = i18n && i18n.getLang() === 'ru' ? 'ЗОНА' : i18n && i18n.getLang() === 'ka' ? 'ზონა' : 'ZONE';
            const badge = `${zoneWord} ${area.rank} · ${area.concentrationPct}%`;
            const tw = ctx.measureText(badge).width;
            const bwBox = tw + 14;
            const bhBox = 20;
            const bx = sx - bwBox / 2;
            const by = sy - bhBox / 2;

            placedBoxes.push({ x1: bx - 4, y1: by - 4, x2: bx + bwBox + 4, y2: by + bhBox + 4 });

            ctx.fillStyle = 'rgba(10, 15, 28, 0.78)';
            ctx.strokeStyle = selectedAreaRank === area.rank ? '#fde047' : 'rgba(255,255,255,0.32)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(bx, by, bwBox, bhBox, 10);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = selectedAreaRank === area.rank ? '#fde047' : '#f8fafc';
            ctx.textAlign = 'center';
            ctx.fillText(badge, sx, sy + 4);
          }
        }

        ctx.font = '600 10px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        for (const lm of bath.landmarkM) {
          const [sx, sy] = worldToScreen(lm.x, lm.y);
          if (sx < 60 || sx > w - 60 || sy < 30 || sy > h - 30) continue;

          const lmTxt = loc(lm.shortName);
          const ltw = ctx.measureText(lmTxt).width;
          const overlaps = (ty) => {
            const lx1 = sx - ltw / 2 - 4, lx2 = sx + ltw / 2 + 4;
            const ly1 = ty - 11, ly2 = ty + 3;
            return placedBoxes.some((b) => !(lx2 < b.x1 || lx1 > b.x2 || ly2 < b.y1 || ly1 > b.y2));
          };

          let drawY = sy - 6;
          if (overlaps(drawY)) {
            if (!overlaps(sy + 22)) drawY = sy + 22;
            else if (!overlaps(sy - 24)) drawY = sy - 24;
            else continue;
          }

          placedBoxes.push({
            x1: sx - ltw / 2 - 4,
            y1: drawY - 11,
            x2: sx + ltw / 2 + 4,
            y2: drawY + 3
          });

          ctx.fillStyle = lm.type === 'inflow' ? 'rgba(56, 189, 248, 0.85)' : 'rgba(226, 232, 240, 0.60)';
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
          ctx.lineWidth = 2.5;
          ctx.strokeText(lmTxt, sx, drawY);
          ctx.fillText(lmTxt, sx, drawY);
        }
      }

      // 9. Field Log Real-Experience Markers + Hover Crosshair & Clicked Spot Reticle
      if (layers.logs && Array.isArray(fieldLogs) && fieldLogs.length > 0) {
        for (const lg of fieldLogs) {
          if (!Number.isFinite(Number(lg.lat)) || !Number.isFinite(Number(lg.lon))) continue;
          const [lmx, lmy] = bath.toMeters(Number(lg.lon), Number(lg.lat));
          const [lsx, lsy] = worldToScreen(lmx, lmy);
          const act = Number(lg.activityLevel || 3);
          ctx.fillStyle = act >= 4 ? '#34d399' : act <= 2 ? '#f87171' : '#fbbf24';
          ctx.strokeStyle = '#070b14';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(lsx, lsy - 6);
          ctx.lineTo(lsx + 6, lsy);
          ctx.lineTo(lsx, lsy + 6);
          ctx.lineTo(lsx - 6, lsy);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }

      if (hoverSample) {
        const [hx, hy] = worldToScreen(hoverSample.mx, hoverSample.my);
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(hx - 18, hy);
        ctx.lineTo(hx + 18, hy);
        ctx.moveTo(hx, hy - 18);
        ctx.lineTo(hx, hy + 18);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (clickedSpot) {
        const [cx, cy] = worldToScreen(clickedSpot.mx, clickedSpot.my);
        const pulse = 1 + 0.14 * Math.sin(animPhase * 4.5);

        // Outer pulsing waypoint ring
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(cx, cy, 13 * pulse, 0, Math.PI * 2);
        ctx.stroke();

        // Inner bright reticle crosshair
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
        ctx.moveTo(cx - 19, cy);
        ctx.lineTo(cx - 8, cy);
        ctx.moveTo(cx + 8, cy);
        ctx.lineTo(cx + 19, cy);
        ctx.moveTo(cx, cy - 19);
        ctx.lineTo(cx, cy - 8);
        ctx.moveTo(cx, cy + 8);
        ctx.lineTo(cx, cy + 19);
        ctx.stroke();

        // Depth + closest-shore OR distance-from-live-location callout pill right above reticle
        const dPrefix = tKey('depth_callout_prefix', 'DEPTH');
        const shSuffix = tKey('shore_callout_suffix', 'm to closest shore');
        const fromYouSuffix = tKey('from_you_suffix', 'from you');
        const unitM = i18n && i18n.getLang() === 'ru' ? 'м' : i18n && i18n.getLang() === 'ka' ? 'მ' : 'm';
        const locAr = global.TbilisiLocationAR;
        const langCode = i18n ? i18n.getLang() : 'en';
        let shoreTag = `${clickedSpot.shoreDistM} ${shSuffix}`;
        if (userLocation && Number.isFinite(userLocation.lat) && locAr) {
          const uDistM = locAr.haversineMeters(userLocation.lat, userLocation.lon, clickedSpot.lat, clickedSpot.lon);
          const uBrg = Math.round(locAr.bearingDeg(userLocation.lat, userLocation.lon, clickedSpot.lat, clickedSpot.lon));
          shoreTag = `${locAr.formatDistance(uDistM, langCode)} ${fromYouSuffix} · ${uBrg}°`;
        }
        const tag = `${dPrefix} ${clickedSpot.recMinZ.toFixed(1)}–${clickedSpot.recMaxZ.toFixed(1)}${unitM}`;
        ctx.font = '700 10.5px "JetBrains Mono", monospace';
        const tw1 = ctx.measureText(tag).width;
        ctx.font = '600 9px "JetBrains Mono", monospace';
        const tw2 = ctx.measureText(shoreTag).width;
        const tw = Math.max(tw1, tw2);
        const pillH = 30;
        const px = cx - tw / 2 - 8;
        const py = cy - 51;
        ctx.fillStyle = 'rgba(7, 11, 20, 0.90)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.roundRect(px, py, tw + 16, pillH, 6);
        ctx.fill();
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.font = '700 10.5px "JetBrains Mono", monospace';
        ctx.fillStyle = '#fde047';
        ctx.fillText(tag, cx, py + 12.5);
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.fillStyle = '#7dd3fc';
        ctx.fillText(shoreTag, cx, py + 24.5);
      }

      // 9c. Live GPS Location Blue Dot + Accuracy Ring + Heading Cone + Sightline to Active Target
      if (userLocation && Number.isFinite(userLocation.lat) && Number.isFinite(userLocation.lon)) {
        const [uxM, uyM] = bath.toMeters(userLocation.lon, userLocation.lat);
        const [ux, uy] = worldToScreen(uxM, uyM);

        // Sightline to active clicked spot (or selected top zone)
        let tgtCoords = null;
        if (clickedSpot) {
          tgtCoords = worldToScreen(clickedSpot.mx, clickedSpot.my);
        } else if (selectedAreaRank && cloudResult && cloudResult.suggestions) {
          const area = cloudResult.suggestions.find((a) => a.rank === selectedAreaRank);
          if (area) tgtCoords = worldToScreen(area.mx, area.my);
        }
        if (tgtCoords) {
          ctx.save();
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.68)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 5]);
          ctx.beginPath();
          ctx.moveTo(ux, uy);
          ctx.lineTo(tgtCoords[0], tgtCoords[1]);
          ctx.stroke();
          ctx.restore();
        }

        // Accuracy halo
        const accPx = Math.max(10, Math.min(85, (userLocation.accuracyM || 12) * view.zoom));
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(ux, uy, accPx, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Phone compass directional cone if heading is known
        const hdg = phoneHeading != null ? phoneHeading : userLocation.gpsHeadingDeg;
        if (hdg != null) {
          const screenRad = (hdg - 90) * Math.PI / 180;
          const coneGrad = ctx.createRadialGradient(ux, uy, 2, ux, uy, 42);
          coneGrad.addColorStop(0, 'rgba(56, 189, 248, 0.48)');
          coneGrad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
          ctx.fillStyle = coneGrad;
          ctx.beginPath();
          ctx.moveTo(ux, uy);
          ctx.arc(ux, uy, 42, screenRad - 0.36, screenRad + 0.36);
          ctx.closePath();
          ctx.fill();
        }

        // Pulsing outer ring & crisp blue dot
        const gpsPulse = 1 + 0.18 * Math.sin(animPhase * 4.0);
        ctx.strokeStyle = 'rgba(34, 197, 94, 0.72)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(ux, uy, 9 * gpsPulse, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#0ea5e9';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(ux, uy, 5.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // 10. Dynamic Scale Bar (bottom-left)
      const niceSteps = [2, 5, 10, 25, 50, 100, 200, 250, 500, 1000, 1500, 2000];
      let barM = niceSteps[0];
      for (const s of niceSteps) {
        if (s * view.zoom <= 145) barM = s;
      }
      const barPx = barM * view.zoom;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
      ctx.fillRect(16, h - 40, barPx + 20, 26);
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(26, h - 22);
      ctx.lineTo(26, h - 18);
      ctx.lineTo(26 + barPx, h - 18);
      ctx.lineTo(26 + barPx, h - 22);
      ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      const scaleText = barM >= 1000 ? `${(barM / 1000).toFixed(1)} km` : `${barM} m`;
      ctx.fillText(scaleText, 26, h - 26);

      if (layers.baseMap) {
        ctx.fillStyle = 'rgba(203, 213, 225, 0.68)';
        ctx.font = '500 9px Inter, system-ui, sans-serif';
        ctx.fillText(
          baseMapMode === 'osm'
            ? 'Map: © OpenStreetMap'
            : baseMapMode === 'esri'
              ? 'Satellite & Labels: Esri'
              : baseMapMode === 'google'
                ? 'Satellite & Labels: Google (Latest 2026)'
                : 'Satellite: NAPR Ultra-HD (maps.gov.ge)',
          barPx + 44,
          h - 21
        );
      }

      ctx.restore();
    }

    return {
      view,
      getMaxZoom,
      getMinZoom,
      fitToCanvas,
      worldToScreen,
      screenToWorld,
      setBathymetry,
      refreshBathymetry,
      updateCloudTexture,
      render
    };
  }

  // Render 30-day weather history + water temp estimation chart
  function renderWeatherHistoryChart(canvas, dailyHistory) {
    if (!canvas || !dailyHistory || dailyHistory.length === 0) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 115;
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pad = { l: 28, r: 10, t: 10, b: 18 };
    const cw = w - pad.l - pad.r;
    const ch = h - pad.t - pad.b;

    const allT = dailyHistory.flatMap((d) => [d.airMin, d.airMax, d.waterSurf]);
    const minT = Math.floor(Math.min(...allT) - 2);
    const maxT = Math.ceil(Math.max(...allT) + 2);
    const spanT = Math.max(6, maxT - minT);

    const xOf = (i) => pad.l + (i / Math.max(1, dailyHistory.length - 1)) * cw;
    const yOf = (t) => pad.t + ch - ((t - minT) / spanT) * ch;

    // Horizontal grid & labels
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.fillStyle = '#64748b';
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    for (let s = 0; s <= 2; s++) {
      const tv = minT + (spanT * s) / 2;
      const y = yOf(tv);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillText(`${Math.round(tv)}°`, pad.l - 4, y + 3);
    }

    // Wind max bars along bottom
    const maxW = Math.max(25, ...dailyHistory.map((d) => d.windMax));
    const barW = Math.max(2, cw / dailyHistory.length - 1.5);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    dailyHistory.forEach((d, i) => {
      const bh = (d.windMax / maxW) * (ch * 0.35);
      ctx.fillRect(xOf(i) - barW / 2, pad.t + ch - bh, barW, bh);
    });

    // Air min-max range band
    ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.beginPath();
    dailyHistory.forEach((d, i) => {
      const x = xOf(i), y = yOf(d.airMax);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = dailyHistory.length - 1; i >= 0; i--) {
      ctx.lineTo(xOf(i), yOf(dailyHistory[i].airMin));
    }
    ctx.closePath();
    ctx.fill();

    // Air average dashed line
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    dailyHistory.forEach((d, i) => {
      const x = xOf(i), y = yOf(d.airAvg);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Computed Water Surface Temp solid glowing curve
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    dailyHistory.forEach((d, i) => {
      const x = xOf(i), y = yOf(d.waterSurf);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // X-axis date ticks
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'left';
    ctx.fillText(dailyHistory[0].date.slice(5), pad.l, h - 4);
    ctx.textAlign = 'right';
    ctx.fillText(dailyHistory[dailyHistory.length - 1].date.slice(5), w - pad.r, h - 4);
    ctx.restore();
  }

  // Render Vertical Water Column Temperature & Dissolved Oxygen Profile (0-30m)
  function renderWaterColumnChart(canvas, limno) {
    if (!canvas || !limno) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 135;
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pad = { l: 28, r: 12, t: 10, b: 18 };
    const cw = w - pad.l - pad.r;
    const ch = h - pad.t - pad.b;
    const isShallow = limno.isShallowLake;
    const maxZ = isShallow ? Math.max(4, limno.maxProfileZ || 4) : (limno.maxProfileZ >= 42 ? 45 : 30);
    const profile = limno.profile.filter((p) => p.depth <= maxZ);

    const yOf = (z) => pad.t + (z / maxZ) * ch;
    const xTemp = (t) => pad.l + (Math.max(0, Math.min(30, t)) / 30) * cw;
    const xDO = (d) => pad.l + (Math.max(0, Math.min(14, d)) / 14) * cw;

    // Shade preferred predator thermal zone (16-21°C) on Temp axis
    const tx1 = xTemp(16), tx2 = xTemp(21);
    ctx.fillStyle = 'rgba(249, 115, 22, 0.10)';
    ctx.fillRect(tx1, pad.t, tx2 - tx1, ch);

    // Shade hypoxic danger zone (DO < 2.5 mg/L)
    ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
    ctx.fillRect(pad.l, pad.t, xDO(2.5) - pad.l, ch);

    // Depth grid lines scaled to lake depth
    const zTicks = isShallow ? [0, 1, 2, 3, 4] : maxZ >= 42 ? [0, 15, 30, 45] : [0, 10, 20, 30];
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.fillStyle = '#64748b';
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    zTicks.forEach((z) => {
      if (z > maxZ) return;
      const y = yOf(z);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillText(`${z}m`, pad.l - 4, y + 3);
    });

    // Thermocline dashed line if stratified
    if (limno.thermoclineDepth && limno.thermoclineDepth <= maxZ) {
      const ty = yOf(limno.thermoclineDepth);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.65)';
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.l, ty);
      ctx.lineTo(w - pad.r, ty);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#fde047';
      ctx.textAlign = 'right';
      ctx.fillText(`Thermocline ${limno.thermoclineDepth}m`, w - pad.r - 2, ty - 3);
    }

    // Dissolved Oxygen curve (emerald)
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2;
    ctx.beginPath();
    profile.forEach((p, i) => {
      const x = xDO(p.do), y = yOf(p.depth);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Temperature curve (amber-orange)
    ctx.strokeStyle = '#fb923c';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    profile.forEach((p, i) => {
      const x = xTemp(p.temp), y = yOf(p.depth);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Legend footer
    const i18nC = global.TbilisiI18n;
    const tLbl = i18nC ? i18nC.t('col_surface_temp') : 'Temp °C';
    const doLbl = i18nC ? i18nC.t('col_do') : 'DO mg/L';
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fb923c';
    ctx.fillText(`— ${tLbl} (0–30)`, pad.l, h - 4);
    ctx.fillStyle = '#34d399';
    ctx.fillText(`— ${doLbl} (0–14)`, pad.l + 108, h - 4);
    ctx.fillStyle = 'rgba(239, 68, 68, 0.85)';
    ctx.fillText('O₂<2.5', pad.l + 215, h - 4);
    ctx.restore();
  }

  global.TbilisiRenderer = {
    createMapRenderer,
    renderWeatherHistoryChart,
    renderWaterColumnChart
  };
})(window);
