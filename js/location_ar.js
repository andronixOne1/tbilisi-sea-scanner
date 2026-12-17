// Live GPS Geolocation, Phone Compass Aiming HUD & Web-AR Camera Hotspot Overlay
(function (global) {
  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;
  const EARTH_R_M = 6371000;

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const phi1 = lat1 * DEG_TO_RAD;
    const phi2 = lat2 * DEG_TO_RAD;
    const dPhi = (lat2 - lat1) * DEG_TO_RAD;
    const dLam = (lon2 - lon1) * DEG_TO_RAD;
    const a = Math.sin(dPhi * 0.5) ** 2 +
      Math.cos(phi1) * Math.cos(phi2) * (Math.sin(dLam * 0.5) ** 2);
    return 2 * EARTH_R_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    const phi1 = lat1 * DEG_TO_RAD;
    const phi2 = lat2 * DEG_TO_RAD;
    const dLam = (lon2 - lon1) * DEG_TO_RAD;
    const y = Math.sin(dLam) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) -
      Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam);
    return ((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360;
  }

  function shortestAngleDiff(targetDeg, refDeg) {
    return ((((targetDeg - refDeg) % 360) + 540) % 360) - 180;
  }

  function formatDistance(meters, lang = 'en') {
    const mUnit = lang === 'ru' ? 'м' : lang === 'ka' ? 'მ' : 'm';
    const kmUnit = lang === 'ru' ? 'км' : lang === 'ka' ? 'კმ' : 'km';
    if (!Number.isFinite(meters)) return `-- ${mUnit}`;
    if (meters >= 1000) return `${(meters / 1000).toFixed(2)} ${kmUnit}`;
    return `${Math.round(meters)} ${mUnit}`;
  }

  // Smooth circular heading filter
  function blendHeading(prevDeg, nextDeg, alpha = 0.25) {
    if (prevDeg == null) return nextDeg;
    const diff = shortestAngleDiff(nextDeg, prevDeg);
    return (prevDeg + diff * alpha + 360) % 360;
  }

  function createSensorManager(onUpdate) {
    let watchId = null;
    let orientBound = false;
    let headingDeg = null;
    let pitchDeg = 0; // 0 = phone vertical facing horizon; + = tilted up; - = tilted down
    let hasCompass = false;

    function getScreenAngle() {
      if (typeof window.screen?.orientation?.angle === 'number') return window.screen.orientation.angle;
      if (typeof window.orientation === 'number') return window.orientation;
      return 0;
    }

    function handleOrientation(e) {
      let rawHdg = null;
      if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) {
        rawHdg = e.webkitCompassHeading;
      } else if (e.alpha != null) {
        // Android Chrome deviceorientationabsolute / alpha
        const scr = getScreenAngle();
        rawHdg = (360 - e.alpha + scr + 360) % 360;
      }
      if (rawHdg != null) {
        hasCompass = true;
        headingDeg = blendHeading(headingDeg, rawHdg, 0.24);
      }
      if (typeof e.beta === 'number' && !Number.isNaN(e.beta)) {
        // Portrait vertical upright = beta ~90° => horizon pitch = 0°
        const rawPitch = Math.max(-65, Math.min(65, e.beta - 90));
        pitchDeg = pitchDeg * 0.76 + rawPitch * 0.24;
      }
      if (onUpdate) onUpdate({ type: 'orientation', headingDeg, pitchDeg, hasCompass });
    }

    async function requestCompassPermission() {
      try {
        if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
          const perm = await DeviceOrientationEvent.requestPermission();
          if (perm !== 'granted') return false;
        }
      } catch (_) {
        return false;
      }
      if (!orientBound) {
        window.addEventListener('deviceorientationabsolute', handleOrientation, true);
        window.addEventListener('deviceorientation', handleOrientation, true);
        orientBound = true;
      }
      return true;
    }

    function stopOrientation() {
      if (orientBound) {
        window.removeEventListener('deviceorientationabsolute', handleOrientation, true);
        window.removeEventListener('deviceorientation', handleOrientation, true);
        orientBound = false;
      }
    }

    function startGps(onPos, onErr) {
      if (!navigator.geolocation) {
        if (onErr) onErr(new Error('Geolocation not supported'));
        return false;
      }
      if (watchId !== null) return true;
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const coords = pos.coords || {};
          if (typeof coords.heading === 'number' && !Number.isNaN(coords.heading) && !hasCompass && (coords.speed || 0) > 0.4) {
            headingDeg = blendHeading(headingDeg, coords.heading, 0.35);
          }
          if (onPos) {
            onPos({
              lat: coords.latitude,
              lon: coords.longitude,
              accuracyM: coords.accuracy || 15,
              gpsHeadingDeg: (typeof coords.heading === 'number' && !Number.isNaN(coords.heading)) ? coords.heading : null,
              updatedAt: pos.timestamp || Date.now()
            });
          }
        },
        (err) => {
          if (onErr) onErr(err);
        },
        { enableHighAccuracy: true, maximumAge: 3000, timeout: 12000 }
      );
      return true;
    }

    function stopGps() {
      if (watchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
    }

    return {
      requestCompassPermission,
      stopOrientation,
      startGps,
      stopGps,
      getOrientation: () => ({ headingDeg, pitchDeg, hasCompass }),
      setManualHeading: (deg) => { headingDeg = ((deg % 360) + 360) % 360; },
      setManualPitch: (deg) => { pitchDeg = Math.max(-60, Math.min(60, deg)); }
    };
  }

  // Render Compact Aiming Compass HUD (shows rotating N/E/S/W + glowing dot for active target)
  function renderAimCompass(canvas, opts) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const size = canvas.clientWidth || 86;
    if (canvas.width !== Math.round(size * dpr) || canvas.height !== Math.round(size * dpr)) {
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size * 0.5;
    const cy = size * 0.5;
    const rOuter = size * 0.44;
    const phoneHdg = opts.phoneHeading != null ? opts.phoneHeading : 0;
    const hasTarget = !!opts.hasTarget && Number.isFinite(opts.targetBearing);
    const relDeg = hasTarget ? shortestAngleDiff(opts.targetBearing, phoneHdg) : 999;
    const isLocked = hasTarget && Math.abs(relDeg) <= 8;

    // Outer dial background
    ctx.fillStyle = 'rgba(7, 11, 20, 0.85)';
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
    ctx.fill();

    // Rim color glows emerald when target is aimed within ±8°
    ctx.strokeStyle = isLocked ? 'rgba(34, 197, 94, 0.90)' : hasTarget ? 'rgba(56, 189, 248, 0.55)' : 'rgba(148, 163, 184, 0.30)';
    ctx.lineWidth = isLocked ? 2.2 : 1.5;
    ctx.stroke();

    // Aiming top sight cone & notch (where top of phone points)
    ctx.save();
    const coneGrad = ctx.createRadialGradient(cx, cy, 2, cx, cy, rOuter);
    coneGrad.addColorStop(0, isLocked ? 'rgba(34, 197, 94, 0.25)' : 'rgba(56, 189, 248, 0.14)');
    coneGrad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rOuter - 2, -Math.PI * 0.5 - 0.22, -Math.PI * 0.5 + 0.22);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = isLocked ? '#22c55e' : '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(cx, cy - rOuter - 2);
    ctx.lineTo(cx - 4, cy - rOuter + 5);
    ctx.lineTo(cx + 4, cy - rOuter + 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Rotating degree ticks + N/E/S/W rotated by -phoneHdg so 12 o'clock = phone direction
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-phoneHdg * DEG_TO_RAD);
    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg - 90) * DEG_TO_RAD;
      const isCard = deg % 90 === 0;
      const rIn = rOuter - (isCard ? 7 : 4.5);
      ctx.strokeStyle = deg === 0 ? '#38bdf8' : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = deg === 0 ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(rad) * rIn, Math.sin(rad) * rIn);
      ctx.lineTo(Math.cos(rad) * (rOuter - 1.5), Math.sin(rad) * (rOuter - 1.5));
      ctx.stroke();
    }
    const cardLabels = [
      { d: 0, ch: 'N', col: '#38bdf8' },
      { d: 90, ch: 'E', col: '#94a3b8' },
      { d: 180, ch: 'S', col: '#94a3b8' },
      { d: 270, ch: 'W', col: '#94a3b8' }
    ];
    ctx.font = '700 8.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const c of cardLabels) {
      const rad = (c.d - 90) * DEG_TO_RAD;
      const rTxt = rOuter - 12.5;
      ctx.save();
      ctx.translate(Math.cos(rad) * rTxt, Math.sin(rad) * rTxt);
      ctx.rotate(phoneHdg * DEG_TO_RAD); // keep N/E/S/W upright
      ctx.fillStyle = c.col;
      ctx.fillText(c.ch, 0, 0);
      ctx.restore();
    }
    ctx.restore();

    // Target Dot along ring (turns bright emerald at 12 o'clock when aimed straight at spot!)
    if (hasTarget) {
      const tRad = (relDeg - 90) * DEG_TO_RAD;
      const rDot = rOuter - 3.5;
      const dx = cx + Math.cos(tRad) * rDot;
      const dy = cy + Math.sin(tRad) * rDot;

      // Guide vector line from center toward dot
      ctx.strokeStyle = isLocked ? 'rgba(34, 197, 94, 0.72)' : 'rgba(250, 204, 21, 0.50)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([2.5, 2.5]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(dx, dy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Glowing dot halo
      ctx.fillStyle = isLocked ? 'rgba(34, 197, 94, 0.35)' : 'rgba(250, 204, 21, 0.34)';
      ctx.beginPath();
      ctx.arc(dx, dy, 8.5, 0, Math.PI * 2);
      ctx.fill();

      // Solid dot core
      ctx.fillStyle = isLocked ? '#22c55e' : '#facc15';
      ctx.strokeStyle = '#070b14';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(dx, dy, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Center pivot
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.arc(cx, cy, 2.4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // Web-AR Camera + 3D Hotspot Projection Controller
  function createARController(elements) {
    const { overlay, video, canvas, simBanner } = elements;
    let isOpen = false;
    let mediaStream = null;
    let simMode = false;
    let simYawDeg = 0;
    let simPitchDeg = -4;
    let rafId = null;
    let projectedCards = []; // hitboxes for tapping a zone card directly inside AR camera
    let dragActive = false;
    let lastPtr = { x: 0, y: 0 };

    if (canvas) {
      canvas.addEventListener('pointerdown', (e) => {
        // First check if user tapped a projected AR hotspot card
        const rect = canvas.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        for (const card of projectedCards) {
          if (px >= card.x && px <= card.x + card.w && py >= card.y && py <= card.y + card.h) {
            if (typeof elements.onSelectHotspot === 'function') {
              elements.onSelectHotspot(card.hotspot);
            }
            return;
          }
        }
        dragActive = true;
        lastPtr = { x: e.clientX, y: e.clientY };
      });
      window.addEventListener('pointermove', (e) => {
        if (!dragActive || !isOpen) return;
        const dx = e.clientX - lastPtr.x;
        const dy = e.clientY - lastPtr.y;
        lastPtr = { x: e.clientX, y: e.clientY };
        simYawDeg = (simYawDeg - dx * 0.28 + 360) % 360;
        simPitchDeg = Math.max(-45, Math.min(45, simPitchDeg + dy * 0.22));
      });
      window.addEventListener('pointerup', () => { dragActive = false; });
    }

    async function open(initHeading = 0) {
      isOpen = true;
      simMode = false;
      simYawDeg = Number.isFinite(initHeading) ? initHeading : 0;
      simPitchDeg = -4;
      overlay.classList.add('open');
      overlay.setAttribute('aria-hidden', 'false');

      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        try {
          mediaStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false
          });
          video.srcObject = mediaStream;
          await video.play().catch(() => {});
          simMode = false;
        } catch (err) {
          console.warn('AR camera unavailable, using interactive AR simulation mode:', err);
          simMode = true;
        }
      } else {
        simMode = true;
      }

      if (simBanner) {
        simBanner.style.display = simMode ? 'inline-flex' : 'none';
      }
      startLoop();
    }

    function close() {
      isOpen = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
        mediaStream = null;
      }
      if (video) video.srcObject = null;
      overlay.classList.remove('open');
      overlay.setAttribute('aria-hidden', 'true');
    }

    function startLoop() {
      const tick = () => {
        if (!isOpen) return;
        drawFrame();
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }

    function drawFrame() {
      if (!canvas || typeof elements.getARData !== 'function') return;
      const data = elements.getARData();
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || window.innerWidth;
      const h = canvas.clientHeight || window.innerHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // View azimuth & pitch: live gyroscope if available; otherwise interactive sim drag
      const useSensor = !simMode && data.hasCompassSensor && data.phoneHeading != null;
      const viewHeading = useSensor ? data.phoneHeading : ((simYawDeg + 360) % 360);
      const viewPitch = useSensor ? data.pitchDeg : simPitchDeg;
      const hFov = 64;
      const vFov = Math.max(36, (h / Math.max(1, w)) * hFov);

      const horizonY = h * 0.5 + (viewPitch / vFov) * h;

      // Simulated sky/water horizon backdrop when desktop/camera denied
      if (simMode) {
        const sky = ctx.createLinearGradient(0, 0, 0, Math.max(20, horizonY));
        sky.addColorStop(0, '#071124');
        sky.addColorStop(1, '#122b4d');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, Math.max(0, horizonY));

        const sea = ctx.createLinearGradient(0, Math.max(0, horizonY), 0, h);
        sea.addColorStop(0, '#0b2540');
        sea.addColorStop(1, '#040a14');
        ctx.fillStyle = sea;
        ctx.fillRect(0, Math.max(0, horizonY), w, h - Math.max(0, horizonY));
      }

      // Subtle virtual water horizon line
      if (horizonY > 40 && horizonY < h - 40) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.32)';
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(0, horizonY);
        ctx.lineTo(w, horizonY);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Top compass ribbon tape
      const tapeY = 66;
      ctx.fillStyle = 'rgba(7, 11, 20, 0.65)';
      ctx.fillRect(w * 0.12, tapeY - 14, w * 0.76, 26);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.strokeRect(w * 0.12, tapeY - 14, w * 0.76, 26);

      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      const cardNames = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
      for (let d = 0; d < 360; d += 15) {
        const diff = shortestAngleDiff(d, viewHeading);
        if (Math.abs(diff) > hFov * 0.44) continue;
        const tx = w * 0.5 + (diff / hFov) * w;
        const isMaj = d % 45 === 0;
        ctx.strokeStyle = isMaj ? '#7dd3fc' : 'rgba(148, 163, 184, 0.45)';
        ctx.beginPath();
        ctx.moveTo(tx, tapeY + (isMaj ? 1 : 4));
        ctx.lineTo(tx, tapeY + 11);
        ctx.stroke();
        if (isMaj) {
          ctx.fillStyle = d === 0 ? '#38bdf8' : '#e2e8f0';
          ctx.fillText(cardNames[d] || String(d), tx, tapeY - 3);
        }
      }
      // Center aiming heading tag
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.moveTo(w * 0.5, tapeY + 12);
      ctx.lineTo(w * 0.5 - 5, tapeY + 18);
      ctx.lineTo(w * 0.5 + 5, tapeY + 18);
      ctx.closePath();
      ctx.fill();

      // Center subtle camera aiming crosshair
      ctx.strokeStyle = 'rgba(224, 242, 254, 0.40)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.52, 16, 0, Math.PI * 2);
      ctx.moveTo(w * 0.5 - 22, h * 0.52);
      ctx.lineTo(w * 0.5 - 10, h * 0.52);
      ctx.moveTo(w * 0.5 + 10, h * 0.52);
      ctx.lineTo(w * 0.5 + 22, h * 0.52);
      ctx.stroke();

      // Project hotspots relative to observer origin (live GPS when active, else nearest shore / lake center)
      projectedCards = [];
      const items = data.hotspots || [];
      const offLeft = [];
      const offRight = [];

      // Sort farthest-first so closer hotspots draw cleanest on top
      const sorted = items.slice().sort((a, b) => b.distM - a.distM);

      for (const hs of sorted) {
        const dxDeg = shortestAngleDiff(hs.bearingDeg, viewHeading);
        // Estimate depression angle to water surface (~2.5m standing eye/bank above lake surface)
        const bankEyeM = 2.6;
        const depDeg = -Math.atan2(bankEyeM, Math.max(18, hs.distM)) * RAD_TO_DEG;
        const dyDeg = depDeg - viewPitch;

        if (dxDeg < -hFov * 0.48) {
          offLeft.push(hs);
          continue;
        }
        if (dxDeg > hFov * 0.48) {
          offRight.push(hs);
          continue;
        }

        const sx = w * 0.5 + (dxDeg / hFov) * w;
        const waterY = Math.max(115, Math.min(h - 90, h * 0.5 - (dyDeg / vFov) * h));
        const isAligned = Math.abs(dxDeg) <= 6.5;
        const isClicked = hs.kind === 'clicked';
        const cardY = Math.max(96, waterY - (isClicked ? 86 : 74));

        // Vertical water-pin laser beam + glowing ripple ring right on water surface
        const beamCol = isAligned ? '#22c55e' : isClicked ? '#fde047' : (data.accentColor || '#38bdf8');
        ctx.strokeStyle = beamCol;
        ctx.lineWidth = isAligned ? 2.2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(sx, cardY + 38);
        ctx.lineTo(sx, waterY);
        ctx.stroke();

        // Elliptical water surface marker
        ctx.strokeStyle = beamCol;
        ctx.fillStyle = isAligned ? 'rgba(34, 197, 94, 0.28)' : 'rgba(56, 189, 248, 0.20)';
        ctx.beginPath();
        ctx.ellipse(sx, waterY, isAligned ? 18 : 13, isAligned ? 6 : 4.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Floating AR Hotspot Card
        const cardW = isClicked ? 168 : 154;
        const cardH = 44;
        const cxCard = Math.max(10, Math.min(w - cardW - 10, sx - cardW * 0.5));

        ctx.fillStyle = isAligned ? 'rgba(6, 36, 28, 0.90)' : 'rgba(7, 11, 20, 0.86)';
        ctx.strokeStyle = beamCol;
        ctx.lineWidth = isAligned ? 2.0 : 1.3;
        ctx.beginPath();
        ctx.roundRect(cxCard, cardY, cardW, cardH, 8);
        ctx.fill();
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.font = '700 10.5px "JetBrains Mono", monospace';
        ctx.fillStyle = isAligned ? '#86efac' : isClicked ? '#fde047' : '#f8fafc';
        ctx.fillText(hs.title, cxCard + 8, cardY + 15);

        ctx.font = '600 9.5px "JetBrains Mono", monospace';
        ctx.fillStyle = '#7dd3fc';
        ctx.fillText(`${formatDistance(hs.distM, data.lang)} · ${Math.round(hs.bearingDeg)}° · ${hs.depthLabel}`, cxCard + 8, cardY + 31);

        projectedCards.push({ x: cxCard, y: cardY, w: cardW, h: cardH, hotspot: hs });
      }

      // Draw closest off-screen directional hints at left/right edges
      const drawEdgeHints = (list, isLeft) => {
        list.sort((a, b) => a.distM - b.distM);
        list.slice(0, 2).forEach((hs, idx) => {
          const yPos = h * 0.34 + idx * 32;
          const label = isLeft
            ? `◀ ${hs.shortTitle} (${formatDistance(hs.distM, data.lang)})`
            : `${hs.shortTitle} (${formatDistance(hs.distM, data.lang)}) ▶`;
          ctx.font = '700 10px "JetBrains Mono", monospace';
          const tw = ctx.measureText(label).width + 16;
          const bx = isLeft ? 10 : w - tw - 10;
          ctx.fillStyle = 'rgba(7, 11, 20, 0.84)';
          ctx.strokeStyle = hs.kind === 'clicked' ? '#fde047' : 'rgba(56, 189, 248, 0.55)';
          ctx.beginPath();
          ctx.roundRect(bx, yPos, tw, 24, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = hs.kind === 'clicked' ? '#fde047' : '#e0f2fe';
          ctx.textAlign = 'left';
          ctx.fillText(label, bx + 8, yPos + 15.5);
        });
      };
      drawEdgeHints(offLeft, true);
      drawEdgeHints(offRight, false);

      ctx.restore();
    }

    return {
      open,
      close,
      isOpen: () => isOpen,
      isSimMode: () => simMode,
      getViewState: () => ({ simYawDeg, simPitchDeg })
    };
  }

  global.TbilisiLocationAR = {
    haversineMeters,
    bearingDeg,
    shortestAngleDiff,
    formatDistance,
    createSensorManager,
    renderAimCompass,
    createARController
  };
})(window);
