// Live Open-Meteo weather fetcher (30-day history + forecast) & limnological water temp / thermocline model
(function (global) {
  const STATION_CENTER = { lat: 41.744, lon: 44.852 };
  const CONSENSUS_MODELS = [
    { key: 'ecmwf_ifs', label: 'ECMWF' },
    { key: 'icon_eu', label: 'ICON-EU' },
    { key: 'ukmo_seamless', label: 'UKMO' }
  ];

  function circularAngleDiff(a, b) {
    return Math.abs((((a - b) % 360) + 540) % 360 - 180);
  }

  function meanAngleDeg(degA, degB) {
    const rA = (degA * Math.PI) / 180;
    const rB = (degB * Math.PI) / 180;
    const deg = (Math.atan2(Math.sin(rA) + Math.sin(rB), Math.cos(rA) + Math.cos(rB)) * 180) / Math.PI;
    return (deg + 360) % 360;
  }

  function blendOptScalar(a, b, fallback = null) {
    if (a != null && b != null) return (a + b) * 0.5;
    if (a != null) return a;
    if (b != null) return b;
    return fallback;
  }

  function modelPairDistance(mA, mB) {
    let sumSq = 0;
    let wCnt = 0;
    if (mA.temp != null && mB.temp != null) {
      sumSq += Math.pow((mA.temp - mB.temp) / 2.2, 2);
      wCnt += 1;
    }
    if (mA.wind != null && mB.wind != null) {
      sumSq += Math.pow((mA.wind - mB.wind) / 4.5, 2);
      wCnt += 1;
    }
    if (mA.dir != null && mB.dir != null) {
      const avgW = ((mA.wind ?? 0) + (mB.wind ?? 0)) * 0.5;
      const wWt = avgW >= 6 ? 0.85 : avgW >= 3 ? 0.35 : 0.08;
      sumSq += wWt * Math.pow(circularAngleDiff(mA.dir, mB.dir) / 60, 2);
      wCnt += wWt;
    }
    if (mA.cloud != null && mB.cloud != null) {
      sumSq += Math.pow((mA.cloud - mB.cloud) / 24, 2);
      wCnt += 1;
    }
    if (mA.pressure != null && mB.pressure != null) {
      sumSq += Math.pow((mA.pressure - mB.pressure) / 2.0, 2);
      wCnt += 1;
    }
    if (mA.precip != null && mB.precip != null) {
      const rainMismatch = ((mA.precip >= 0.3) !== (mB.precip >= 0.3)) ? 0.65 : 0;
      sumSq += Math.pow(Math.abs(mA.precip - mB.precip) / 1.0 + rainMismatch, 2);
      wCnt += 0.9;
    }
    return wCnt > 0 ? Math.sqrt(sumSq / wCnt) : 99;
  }

  // Per-hour 2-of-3 closest-pair consensus blender across ECMWF IFS, DWD ICON-EU & UKMO
  function buildThreeModelConsensusHourly(rawH, includeDetails = true) {
    const times = rawH.time || [];
    const len = times.length;
    const out = {
      time: times,
      temperature_2m: new Array(len),
      wind_speed_10m: new Array(len),
      wind_direction_10m: new Array(len),
      shortwave_radiation: new Array(len),
      cloud_cover: new Array(len),
      surface_pressure: new Array(len),
      precipitation: new Array(len),
      soil_moisture_0_to_7cm: new Array(len),
      _consensus: includeDetails ? new Array(len) : null
    };

    for (let i = 0; i < len; i++) {
      const snaps = [];
      for (const m of CONSENSUS_MODELS) {
        const suf = `_${m.key}`;
        const t = (rawH[`temperature_2m${suf}`] || rawH.temperature_2m || [])[i];
        const w = (rawH[`wind_speed_10m${suf}`] || rawH.wind_speed_10m || [])[i];
        const d = (rawH[`wind_direction_10m${suf}`] || rawH.wind_direction_10m || [])[i];
        const rad = (rawH[`shortwave_radiation${suf}`] || rawH.shortwave_radiation || [])[i];
        const cld = (rawH[`cloud_cover${suf}`] || rawH.cloud_cover || [])[i];
        const prs = (rawH[`surface_pressure${suf}`] || rawH.surface_pressure || [])[i];
        const prc = (rawH[`precipitation${suf}`] || rawH.precipitation || [])[i];
        const soil = (rawH[`soil_moisture_0_to_7cm${suf}`] || rawH.soil_moisture_0_to_7cm || [])[i];
        if (t != null && w != null) {
          snaps.push({ key: m.key, label: m.label, temp: t, wind: w, dir: d ?? 0, rad, cloud: cld, pressure: prs, precip: prc, soil });
        }
      }

      if (snaps.length === 0) {
        out.temperature_2m[i] = 8;
        out.wind_speed_10m[i] = 6;
        out.wind_direction_10m[i] = 315;
        out.shortwave_radiation[i] = 0;
        out.cloud_cover[i] = 50;
        out.surface_pressure[i] = 955;
        out.precipitation[i] = 0;
        out.soil_moisture_0_to_7cm[i] = 0.30;
        continue;
      }

      let a = snaps[0];
      let b = snaps[0];
      let outlier = null;
      let dMin = 0;
      let dMax = 0;
      let allAgree = false;

      if (snaps.length >= 3) {
        const d01 = modelPairDistance(snaps[0], snaps[1]);
        const d02 = modelPairDistance(snaps[0], snaps[2]);
        const d12 = modelPairDistance(snaps[1], snaps[2]);
        dMax = Math.max(d01, d02, d12);
        const candidates = [
          { m1: snaps[0], m2: snaps[1], m3: snaps[2], d: d01 },
          { m1: snaps[0], m2: snaps[2], m3: snaps[1], d: d02 },
          { m1: snaps[1], m2: snaps[2], m3: snaps[0], d: d12 }
        ].sort((x, y) => x.d - y.d);
        a = candidates[0].m1;
        b = candidates[0].m2;
        outlier = candidates[0].m3;
        dMin = candidates[0].d;
        allAgree = dMax <= 0.68;
      } else if (snaps.length === 2) {
        a = snaps[0];
        b = snaps[1];
        dMin = modelPairDistance(a, b);
        dMax = dMin;
      }

      const thirdRad = outlier ? outlier.rad : null;
      const thirdCloud = outlier ? outlier.cloud : null;
      const thirdPres = outlier ? outlier.pressure : null;
      const thirdPrecip = outlier ? outlier.precip : null;
      const ecmwfSnap = snaps.find((s) => s.key === 'ecmwf_ifs') || a;

      out.temperature_2m[i] = Number(blendOptScalar(a.temp, b.temp, 8).toFixed(1));
      out.wind_speed_10m[i] = Number(blendOptScalar(a.wind, b.wind, 6).toFixed(1));
      out.wind_direction_10m[i] = Math.round(meanAngleDeg(a.dir, b.dir));
      out.shortwave_radiation[i] = Math.round(blendOptScalar(a.rad, b.rad, thirdRad ?? 0) ?? 0);
      out.cloud_cover[i] = Math.round(blendOptScalar(a.cloud, b.cloud, thirdCloud ?? 50) ?? 50);
      out.surface_pressure[i] = Number((blendOptScalar(a.pressure, b.pressure, thirdPres ?? 955) ?? 955).toFixed(1));
      out.precipitation[i] = Number((blendOptScalar(a.precip, b.precip, thirdPrecip ?? 0) ?? 0).toFixed(2));
      out.soil_moisture_0_to_7cm[i] = ecmwfSnap.soil != null ? ecmwfSnap.soil : 0.30;

      if (includeDetails) {
        const modelsSnap = {};
        for (const s of snaps) {
          modelsSnap[s.label] = {
            temp: Number(s.temp.toFixed(1)),
            wind: Number(s.wind.toFixed(1)),
            dir: Math.round(s.dir),
            cloud: s.cloud != null ? Math.round(s.cloud) : null,
            pressure: s.pressure != null ? Number(s.pressure.toFixed(1)) : null
          };
        }
        out._consensus[i] = {
          agreed: (snaps.length === 1) ? [a.label] : [a.label, b.label],
          outlier: (!allAgree && outlier) ? outlier.label : null,
          allAgree,
          pairSpread: Number(dMin.toFixed(2)),
          outlierSpread: Number(dMax.toFixed(2)),
          models: modelsSnap
        };
      }
    }
    return out;
  }

  function degToCardinal(deg) {
    const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return dirs[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
  }

  // Climatological baseline water surface temperature for Tbilisi Sea by day of year (1..366)
  // Matches observed: ~4-7°C Dec-Mar, ~11-17°C Apr-May, ~22-27°C Jun-Aug, ~12-19°C Sep-Nov
  function seasonalWaterBaseline(dateObj) {
    const start = new Date(dateObj.getFullYear(), 0, 0);
    const doy = Math.floor((dateObj - start) / 86400000);
    // Peak ~day 218 (early Aug ~25.5°C), trough ~day 42 (mid Feb ~4.3°C)
    const phase = ((doy - 42) / 365) * 2 * Math.PI;
    return 14.9 - 10.6 * Math.cos(phase);
  }

  function seasonalDeepBaseline(dateObj) {
    const start = new Date(dateObj.getFullYear(), 0, 0);
    const doy = Math.floor((dateObj - start) / 86400000);
    // Deep hypolimnion lags surface: ~4.3°C Feb -> ~10.8°C Oct
    const phase = ((doy - 55) / 365) * 2 * Math.PI;
    return 7.5 - 3.2 * Math.cos(phase);
  }

  // Generate realistic offline baseline weather if Open-Meteo is unreachable
  function generateFallbackWeather(now = new Date()) {
    const hourlyTimes = [];
    const temp = [];
    const wind = [];
    const windDir = [];
    const rad = [];
    const cloud = [];
    const pressure = [];
    const precip = [];
    const soil = [];

    const totalHours = 30 * 24 + 144;
    const startMs = now.getTime() - 30 * 24 * 3600 * 1000;

    for (let i = 0; i < totalHours; i++) {
      const d = new Date(startMs + i * 3600 * 1000);
      const iso = d.toISOString().slice(0, 13) + ':00';
      hourlyTimes.push(iso);
      const baseT = seasonalWaterBaseline(d) - 1.5;
      const hour = d.getHours();
      const diurnal = 4.2 * Math.sin(((hour - 9) / 24) * 2 * Math.PI);
      const synoptic = 2.8 * Math.sin(i * 0.045) + 1.4 * Math.cos(i * 0.11);
      temp.push(Number((baseT + diurnal + synoptic).toFixed(1)));
      const w = Math.max(2, 11 + 6 * Math.sin(i * 0.08) + 3 * Math.cos(i * 0.21));
      wind.push(Number(w.toFixed(1)));
      windDir.push(Math.round((310 + 35 * Math.sin(i * 0.03) + 360) % 360));
      const sun = hour >= 7 && hour <= 18 ? Math.max(0, 520 * Math.sin(((hour - 7) / 11) * Math.PI)) : 0;
      rad.push(Number(sun.toFixed(0)));
      const cld = Math.round(45 + 30 * Math.sin(i * 0.05));
      cloud.push(cld);
      pressure.push(Number((956 + 6 * Math.sin(i * 0.04)).toFixed(1)));
      const p = (cld > 68 && (i % 19 === 0 || i % 23 === 0)) ? Number((1.4 + Math.sin(i) * 0.9).toFixed(1)) : 0;
      precip.push(Math.max(0, p));
      soil.push(Number((0.30 + 0.06 * Math.sin(i * 0.03)).toFixed(3)));
    }

    // Seasonal baseline river discharge for Aragvi (nw) & Iori (se)
    const arTimes = [];
    const arVals = [];
    const ioVals = [];
    const doy = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 86400000);
    const springPeak = Math.exp(-0.5 * Math.pow((doy - 135) / 35, 2));
    for (let dOff = -14; dOff <= 5; dOff++) {
      const dd = new Date(now.getTime() + dOff * 86400000);
      arTimes.push(dd.toISOString().slice(0, 10));
      arVals.push(Number((22 + springPeak * 48 + Math.sin(dOff * 0.5) * 3).toFixed(2)));
      ioVals.push(Number((2.5 + springPeak * 9.5 + Math.cos(dOff * 0.4) * 0.6).toFixed(2)));
    }

    const currentIdx = 30 * 24;
    return {
      source: 'Offline Climatology Baseline',
      isLive: false,
      fetchedAt: now.toISOString(),
      currentIndex: currentIdx,
      hourly: {
        time: hourlyTimes,
        temperature_2m: temp,
        wind_speed_10m: wind,
        wind_direction_10m: windDir,
        shortwave_radiation: rad,
        cloud_cover: cloud,
        surface_pressure: pressure,
        precipitation: precip,
        soil_moisture_0_to_7cm: soil
      },
      riverDischarge: {
        isLive: false,
        aragvi: { time: arTimes, values: arVals },
        iori: { time: arTimes, values: ioVals }
      },
      stations: []
    };
  }

  async function fetchLiveWeather(lake = null) {
    const center = (lake && lake.center) ? lake.center : STATION_CENTER;
    const wsList = (lake && Array.isArray(lake.weatherStations) && lake.weatherStations.length >= 3)
      ? lake.weatherStations
      : [
          { id: 'nw', name: 'NW / Ghrmaghele', lat: 41.761, lon: 44.822 },
          { id: 'center', name: 'Center (Over Water)', lat: center.lat, lon: center.lon },
          { id: 'se', name: 'SE / Samgori', lat: 41.721, lon: 44.885 }
        ];
    const isCreekFed = lake && lake.floodRivers === null;
    const rivers = (!isCreekFed && lake && lake.floodRivers)
      ? lake.floodRivers
      : { a: { name: 'Aragvi', lat: 41.83, lon: 44.74 }, b: { name: 'Iori', lat: 41.80, lon: 45.05 } };

    const modelsParam = 'ecmwf_ifs,icon_eu,ukmo_seamless';
    const mainUrl = `https://api.open-meteo.com/v1/forecast?latitude=${center.lat}&longitude=${center.lon}&past_days=30&forecast_days=6&models=${modelsParam}&current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,surface_pressure,shortwave_radiation,precipitation&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,shortwave_radiation,cloud_cover,surface_pressure,precipitation,soil_moisture_0_to_7cm&timezone=Asia%2FTbilisi`;

    const res = await fetch(mainUrl);
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(json.reason || 'Open-Meteo API error');

    const consensusHourly = buildThreeModelConsensusHourly(json.hourly, true);
    const times = consensusHourly.time;
    const curTimeStr = (json.current && json.current.time) ? json.current.time.slice(0, 13) : new Date().toISOString().slice(0, 13);
    let currentIndex = times.findIndex((t) => t.startsWith(curTimeStr));
    if (currentIndex < 0) currentIndex = Math.max(0, times.length - 72);

    // Non-blocking parallel spatial stations (2-of-3 consensus) + GloFAS river inflow discharge
    let stations = [];
    let riverDischarge = isCreekFed
      ? { isLive: false, isCreekFed: true, riverAName: 'Spring', riverBName: 'Runoff Creek', aragvi: null, iori: null }
      : { isLive: false, isCreekFed: false, riverAName: rivers.a.name, riverBName: rivers.b.name, aragvi: null, iori: null };
    try {
      const nwUrl = `https://api.open-meteo.com/v1/forecast?latitude=${wsList[0].lat}&longitude=${wsList[0].lon}&models=${modelsParam}&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,cloud_cover,surface_pressure&forecast_days=1&timezone=Asia%2FTbilisi`;
      const seUrl = `https://api.open-meteo.com/v1/forecast?latitude=${wsList[2].lat}&longitude=${wsList[2].lon}&models=${modelsParam}&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,cloud_cover,surface_pressure&forecast_days=1&timezone=Asia%2FTbilisi`;
      const reqs = [fetch(nwUrl), fetch(seUrl)];
      if (!isCreekFed) {
        const aragviUrl = `https://flood-api.open-meteo.com/v1/flood?latitude=${rivers.a.lat}&longitude=${rivers.a.lon}&daily=river_discharge&past_days=14&forecast_days=5`;
        const ioriUrl = `https://flood-api.open-meteo.com/v1/flood?latitude=${rivers.b.lat}&longitude=${rivers.b.lon}&daily=river_discharge&past_days=14&forecast_days=5`;
        reqs.push(fetch(aragviUrl), fetch(ioriUrl));
      }

      const [nwR, seR, arR, ioR] = await Promise.allSettled(reqs);
      const parseStationConsensus = (d) => {
        if (!d || !d.hourly || !d.hourly.time) return null;
        const ch = buildThreeModelConsensusHourly(d.hourly, false);
        let hIdx = ch.time.findIndex((t) => t.startsWith(curTimeStr));
        if (hIdx < 0) hIdx = 0;
        return {
          temperature_2m: ch.temperature_2m[hIdx],
          wind_speed_10m: ch.wind_speed_10m[hIdx],
          wind_direction_10m: ch.wind_direction_10m[hIdx]
        };
      };
      if (nwR.status === 'fulfilled' && nwR.value.ok) {
        const d = await nwR.value.json();
        const stCur = parseStationConsensus(d);
        if (stCur) stations.push({ id: 'nw', name: wsList[0].name, ...stCur });
      }
      stations.push({
        id: 'center',
        name: wsList[1].name,
        temperature_2m: consensusHourly.temperature_2m[currentIndex],
        wind_speed_10m: consensusHourly.wind_speed_10m[currentIndex],
        wind_direction_10m: consensusHourly.wind_direction_10m[currentIndex]
      });
      if (seR.status === 'fulfilled' && seR.value.ok) {
        const d = await seR.value.json();
        const stCur = parseStationConsensus(d);
        if (stCur) stations.push({ id: 'se', name: wsList[2].name, ...stCur });
      }
      if (arR && arR.status === 'fulfilled' && arR.value.ok) {
        const d = await arR.value.json();
        if (d.daily && d.daily.river_discharge) {
          riverDischarge.aragvi = { time: d.daily.time, values: d.daily.river_discharge };
          riverDischarge.isLive = true;
        }
      }
      if (ioR && ioR.status === 'fulfilled' && ioR.value.ok) {
        const d = await ioR.value.json();
        if (d.daily && d.daily.river_discharge) {
          riverDischarge.iori = { time: d.daily.time, values: d.daily.river_discharge };
          riverDischarge.isLive = true;
        }
      }
    } catch (_) {
      // Ignore optional station/flood fetch errors
    }

    return {
      source: '2-of-3 NWP Consensus (ECMWF + ICON-EU + UKMO)',
      isLive: true,
      lakeId: (lake && lake.id) || 'tbilisi_sea',
      modelElevationM: (typeof json.elevation === 'number') ? json.elevation : null,
      fetchedAt: new Date().toISOString(),
      currentIndex,
      current: json.current,
      hourly: consensusHourly,
      riverDischarge,
      stations
    };
  }

  // Exact astronomical lunar phase, illumination & solunar transit window for Tbilisi Sea
  function getLunarContext(dateObj, cloudPct = 50) {
    const jd = dateObj.getTime() / 86400000 + 2440587.5;
    const synodic = 29.53058867;
    let phaseFrac = ((jd - 2451550.1) / synodic) % 1;
    if (phaseFrac < 0) phaseFrac += 1;
    const ageDays = phaseFrac * synodic;
    const illumination = 0.5 * (1 - Math.cos(phaseFrac * 2 * Math.PI));
    const illuminationPct = Math.round(illumination * 100);

    let phaseName = 'New Moon';
    if (phaseFrac < 0.06 || phaseFrac >= 0.94) phaseName = 'New Moon';
    else if (phaseFrac < 0.22) phaseName = 'Waxing Crescent';
    else if (phaseFrac < 0.28) phaseName = 'First Quarter';
    else if (phaseFrac < 0.44) phaseName = 'Waxing Gibbous';
    else if (phaseFrac < 0.56) phaseName = 'Full Moon';
    else if (phaseFrac < 0.72) phaseName = 'Waning Gibbous';
    else if (phaseFrac < 0.78) phaseName = 'Last Quarter';
    else phaseName = 'Waning Crescent';

    // Approximate lunar hour angle at 44.855E (solar transit lag ~50m/day behind sun)
    const utcHours = dateObj.getUTCHours() + dateObj.getUTCMinutes() / 60;
    const solarLocalH = (utcHours + STATION_CENTER.lon / 15 + 24) % 24;
    const lunarTransitH = (12 + phaseFrac * 24) % 24;
    let hourDiff = Math.abs(solarLocalH - lunarTransitH);
    if (hourDiff > 12) hourDiff = 24 - hourDiff;
    const moonAltitudeNorm = Math.cos((hourDiff / 12) * Math.PI); // +1 overhead, -1 underfoot, 0 rise/set

    // Solunar major (overhead/underfoot) & minor (moonrise/moonset) proximity (0..1)
    const majorDist = Math.min(hourDiff, Math.abs(12 - hourDiff));
    const minorDist = Math.abs(6 - hourDiff);
    const majorPeak = Math.exp(-0.5 * Math.pow(majorDist / 1.15, 2));
    const minorPeak = Math.exp(-0.5 * Math.pow(minorDist / 0.85, 2));
    const syzygyStrength = 0.65 + 0.35 * Math.abs(2 * illumination - 1); // Stronger near New/Full moon
    const solunarScore = Math.max(majorPeak, minorPeak * 0.72) * syzygyStrength;
    const solunarWindow = majorPeak >= 0.55 ? 'Major Transit' : minorPeak >= 0.55 ? 'Minor Transit' : 'Between Transits';

    // Nocturnal moonlight lux on water (0.001 overcast/new -> ~0.24 clear overhead full moon)
    const skyTrans = 1 - 0.82 * Math.max(0, Math.min(1, cloudPct / 100));
    const aboveHorizon = Math.max(0.05, moonAltitudeNorm);
    const nightMoonLux = Math.max(0.001, 0.25 * illumination * aboveHorizon * skyTrans);

    return {
      phaseFrac: Number(phaseFrac.toFixed(3)),
      ageDays: Number(ageDays.toFixed(1)),
      illumination: Number(illumination.toFixed(2)),
      illuminationPct,
      phaseName,
      moonAltitudeNorm: Number(moonAltitudeNorm.toFixed(2)),
      solunarScore: Number(solunarScore.toFixed(2)),
      solunarWindow,
      nightMoonLux: Number(nightMoonLux.toFixed(3))
    };
  }

  // WGS84 -> UTM Zone 38N (EPSG:32638) for direct Sentinel-2 COG bounding queries
  function lonLatToUtm38N(lon, lat) {
    const a = 6378137.0;
    const f = 1 / 298.257223563;
    const k0 = 0.9996;
    const e2 = f * (2 - f);
    const ep2 = e2 / (1 - e2);
    const lon0 = (45 * Math.PI) / 180;
    const phi = (lat * Math.PI) / 180;
    const lam = (lon * Math.PI) / 180;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const tanP = Math.tan(phi);
    const N = a / Math.sqrt(1 - e2 * sinP * sinP);
    const T = tanP * tanP;
    const C = ep2 * cosP * cosP;
    const A = cosP * (lam - lon0);
    const M = a * (
      (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256) * phi -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 * e2 * e2) / 1024) * Math.sin(2 * phi) +
      ((15 * e2 * e2) / 256 + (45 * e2 * e2 * e2) / 1024) * Math.sin(4 * phi) -
      ((35 * e2 * e2 * e2) / 3072) * Math.sin(6 * phi)
    );
    const easting = 500000 + k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120);
    const northing = k0 * (M + N * tanP * ((A * A) / 2 + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
    return [easting, northing];
  }

  function computeShorelineAreaFraction(shoreline, bounds) {
    if (!Array.isArray(shoreline) || shoreline.length < 3 || !bounds) return null;
    let area2 = 0;
    const n = shoreline.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      area2 += shoreline[j][0] * shoreline[i][1] - shoreline[i][0] * shoreline[j][1];
    }
    const polyArea = Math.abs(area2) * 0.5;
    const bboxArea = Math.max(1e-9, (bounds.maxLon - bounds.minLon) * (bounds.maxLat - bounds.minLat));
    return Math.max(0.05, Math.min(0.95, polyArea / bboxArea));
  }

  // Live 10m Sentinel-2 L2A Water Clarity (NDTI), Chlorophyll (NDCI) & Automatic Monthly NDWI Water-Level Sync via AWS Earth Search + geotiff.js
  async function fetchLatestSentinel2(bounds, lakeId = 'tbilisi_sea', lakeConfig = null) {
    const CACHE_KEY = `tbilisi_sentinel2_cache_${lakeId}_v3`;
    const MONTHLY_KEY = `tbilisi_wl_monthly_${lakeId}_v1`;
    let prevMonthly = null;
    try {
      const mRaw = localStorage.getItem(MONTHLY_KEY);
      if (mRaw) prevMonthly = JSON.parse(mRaw);
    } catch (_) {}
    try {
      const cachedRaw = localStorage.getItem(CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && cached.fetchedAt && (Date.now() - cached.fetchedAt) < 12 * 3600 * 1000 && Array.isArray(cached.ndtiGrid)) {
          if (!cached.waterLevelMonthly && prevMonthly) cached.waterLevelMonthly = prevMonthly;
          return cached;
        }
      }
    } catch (_) {}

    const searchReq = await fetch('https://earth-search.aws.element84.com/v1/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        collections: ['sentinel-2-l2a'],
        bbox: [bounds.minLon, bounds.minLat, bounds.maxLon, bounds.maxLat],
        limit: 12
      })
    });
    if (!searchReq.ok) throw new Error(`Sentinel-2 STAC HTTP ${searchReq.status}`);
    const stac = await searchReq.json();
    const candidates = (stac.features || []).filter(
      (f) => f.assets && f.assets.green && f.assets.red && f.assets.rededge1 && f.assets.scl && (f.properties['eo:cloud_cover'] ?? 0) < 92
    );
    if (candidates.length === 0) throw new Error('No Sentinel-2 scene found');

    const [minE, minN] = lonLatToUtm38N(bounds.minLon, bounds.minLat);
    const [maxE, maxN] = lonLatToUtm38N(bounds.maxLon, bounds.maxLat);
    const outCols = 56;
    const outRows = 44;

    async function readAssetWindow(asset) {
      const tf = asset['proj:transform'] || [10, 0, 399960, 0, -10, 4700040];
      const sh = asset['proj:shape'] || [10980, 10980];
      const scaleX = tf[0];
      const origX = tf[2];
      const scaleY = tf[4]; // negative
      const origY = tf[5];
      const wx0 = Math.max(0, Math.floor((minE - origX) / scaleX));
      const wx1 = Math.min(sh[1], Math.ceil((maxE - origX) / scaleX));
      const wy0 = Math.max(0, Math.floor((maxN - origY) / scaleY));
      const wy1 = Math.min(sh[0], Math.ceil((minN - origY) / scaleY));
      const tiff = await global.GeoTIFF.fromUrl(asset.href);
      const ras = await tiff.readRasters({
        window: [wx0, wy0, wx1, wy1],
        width: outCols,
        height: outRows,
        resampleMethod: 'nearest'
      });
      return ras[0];
    }

    // Check most recent acquisitions where THIS SPECIFIC LAKE is visible & clear (even if rest of 110km tile has clouds)
    let chosenFeat = candidates.find((f) => (f.properties['eo:cloud_cover'] ?? 100) < 20) || candidates[0];
    let chosenLakeClearPct = null;

    if (typeof global.GeoTIFF !== 'undefined') {
      const seenDates = new Set();
      let bestVisible = null;
      for (const cand of candidates) {
        const epsg = cand.properties['proj:epsg'] || 32638;
        if (epsg !== 32638) continue;
        const dt = (cand.properties.datetime || '').slice(0, 10);
        if (seenDates.has(dt)) continue;
        seenDates.add(dt);
        try {
          const sclQuick = await readAssetWindow(cand.assets.scl);
          let validPx = 0;
          let cloudPx = 0;
          let sclWaterPx = 0;
          for (let i = 0; i < sclQuick.length; i++) {
            const v = sclQuick[i];
            if (v === 0) continue;
            validPx++;
            if (v === 8 || v === 9 || v === 10) cloudPx++;
            else if (v === 6) sclWaterPx++;
          }
          const clrRatio = validPx > 0 ? (validPx - cloudPx) / validPx : 0;
          const minWaterReq = lakeId === 'turtle_lake' ? 40 : 120;
          if (clrRatio >= 0.72 && sclWaterPx >= minWaterReq) {
            bestVisible = { feat: cand, lakeClearPct: Math.round(clrRatio * 100) };
            break; // newest cloud-free / visible water scene for this lake!
          }
        } catch (_) {}
      }
      if (bestVisible) {
        chosenFeat = bestVisible.feat;
        chosenLakeClearPct = bestVisible.lakeClearPct;
      }
    }

    const feat = chosenFeat;
    const acqDate = (feat.properties.datetime || '').slice(0, 10);
    const cloudCover = Number((feat.properties['eo:cloud_cover'] ?? 0).toFixed(1));
    const epsg = feat.properties['proj:epsg'] || 32638;

    // Default metadata-only result if GeoTIFF library unavailable
    if (epsg !== 32638 || typeof global.GeoTIFF === 'undefined') {
      return {
        isLive: true,
        hasRaster: false,
        date: acqDate,
        cloudCover,
        lakeClearPct: chosenLakeClearPct ?? Math.round(100 - cloudCover),
        cols: 0,
        rows: 0,
        ndtiGrid: null,
        ndciGrid: null
      };
    }

    const [b03, b04, b05, scl, b08] = await Promise.all([
      readAssetWindow(feat.assets.green),
      readAssetWindow(feat.assets.red),
      readAssetWindow(feat.assets.rededge1),
      readAssetWindow(feat.assets.scl),
      feat.assets.nir ? readAssetWindow(feat.assets.nir).catch(() => null) : Promise.resolve(null)
    ]);

    const total = outCols * outRows;
    const ndtiGrid = new Array(total).fill(null);
    const ndciGrid = new Array(total).fill(null);
    let waterPx = 0;
    let ndwiWaterPx = 0;
    let clearPx = 0;
    let validPx = 0;
    let ndtiSum = 0;
    let ndciSum = 0;

    for (let i = 0; i < total; i++) {
      const c = scl[i];
      const isClear = c !== 0 && c !== 8 && c !== 9 && c !== 10;
      if (c !== 0) {
        validPx++;
        if (isClear) clearPx++;
      }
      const g = b03[i];
      const nirVal = b08 ? b08[i] : null;
      const ndwi = (nirVal != null && (g + nirVal) > 0) ? (g - nirVal) / (g + nirVal) : null;
      if (isClear && (c === 6 || (ndwi !== null && ndwi > 0.02))) {
        ndwiWaterPx++;
      }
      if (c !== 6) continue;
      const r = b04[i];
      const re = b05[i];
      if (g + r <= 0 || re + r <= 0) continue;
      const ndti = (r - g) / (r + g); // ~ -0.35 very clear .. +0.15 turbid mud
      const ndci = (re - r) / (re + r); // ~ -0.15 low chl .. +0.25 algae bloom
      const turbNorm = Math.max(0, Math.min(1, (ndti + 0.28) / 0.40));
      const chlNorm = Math.max(0, Math.min(1, (ndci + 0.12) / 0.34));
      ndtiGrid[i] = Number(turbNorm.toFixed(3));
      ndciGrid[i] = Number(chlNorm.toFixed(3));
      ndtiSum += turbNorm;
      ndciSum += chlNorm;
      waterPx++;
    }

    const lakeClearPct = chosenLakeClearPct ?? (validPx > 0 ? Math.round((clearPx / validPx) * 100) : Math.round(100 - cloudCover));

    // Automatic Monthly Water-Level Calibration (30-day cycle via Sentinel-2 10m NDWI + SCL vs baseline polygon area)
    let waterLevelMonthly = prevMonthly;
    const curMonthKey = new Date().toISOString().slice(0, 7);
    const monthlyDue = !prevMonthly || !prevMonthly.checkedAt ||
      (Date.now() - prevMonthly.checkedAt) >= 30 * 86400 * 1000 ||
      prevMonthly.monthKey !== curMonthKey ||
      acqDate > (prevMonthly.calibratedDate || '');

    if (monthlyDue && lakeClearPct >= 72 && clearPx >= 120) {
      const satWaterFrac = ndwiWaterPx / Math.max(1, clearPx);
      const basePolyFrac = lakeConfig ? computeShorelineAreaFraction(lakeConfig.shoreline, bounds) : null;
      let shoreShiftM = 0;
      let stageDeltaM = 0;
      if (basePolyFrac && basePolyFrac > 0.08) {
        const relAreaDiff = (satWaterFrac - basePolyFrac) / basePolyFrac;
        // Deadband of +-6% avoids noise; larger sustained changes adjust shore boundary (-10..+10m) & depth (-1.2..+1.2m)
        if (Math.abs(relAreaDiff) >= 0.06) {
          shoreShiftM = Number(Math.max(-10, Math.min(10, relAreaDiff * 24)).toFixed(1));
          stageDeltaM = Number(Math.max(-1.2, Math.min(1.2, relAreaDiff * 3.0)).toFixed(2));
        }
      }
      waterLevelMonthly = {
        calibratedDate: acqDate,
        checkedAt: Date.now(),
        nextAutoDate: new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10),
        monthKey: curMonthKey,
        lakeClearPct,
        ndwiWaterPct: Math.round(satWaterFrac * 100),
        shoreShiftM,
        stageDeltaM
      };
      try {
        localStorage.setItem(MONTHLY_KEY, JSON.stringify(waterLevelMonthly));
      } catch (_) {}
    }

    const payload = {
      isLive: true,
      hasRaster: waterPx >= 18,
      fetchedAt: Date.now(),
      date: acqDate,
      cloudCover,
      lakeClearPct,
      minLon: bounds.minLon,
      maxLon: bounds.maxLon,
      minLat: bounds.minLat,
      maxLat: bounds.maxLat,
      cols: outCols,
      rows: outRows,
      waterPx,
      ndtiMean: waterPx ? Number((ndtiSum / waterPx).toFixed(3)) : null,
      ndciMean: waterPx ? Number((ndciSum / waterPx).toFixed(3)) : null,
      ndtiGrid,
      ndciGrid,
      waterLevelMonthly
    };

    if (payload.hasRaster) {
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
      } catch (_) {}
    }
    return payload;
  }

  // Compute physical water surface temperature, thermocline, DO profile & daily history up to targetIdx
  function computeLimnologyModel(weatherData, targetIdx, overrides = {}, lakeConfig = {}) {
    const h = weatherData.hourly;
    const n = h.time.length;
    const endIdx = Math.max(24, Math.min(n - 1, targetIdx ?? weatherData.currentIndex));
    const isShallowLake = lakeConfig.ecoType === 'shallow_vegetated' || (lakeConfig.maxDepthCap && lakeConfig.maxDepthCap <= 6);
    const maxProfileZ = Math.max(4, Math.min(56, Math.ceil(lakeConfig.maxDepthCap || 35)));
    const siteElevM = lakeConfig.elevationM || 539;
    const demElevM = (typeof weatherData.modelElevationM === 'number') ? weatherData.modelElevationM : siteElevM;
    const demDeltaM = Math.max(-400, Math.min(400, siteElevM - demElevM));
    const demLapseAdjC = demDeltaM * -0.0065; // -6.5°C / 1000m environmental lapse vs Open-Meteo coarse DEM
    const baroStdHpa = 1013.25 * Math.pow(1 - 2.25577e-5 * siteElevM, 5.25588);
    const altPressureRatio = baroStdHpa / 1013.25;
    const altUvFactor = 1 + (siteElevM / 1000) * 0.085; // ~8.5% stronger direct solar radiation per 1000m
    const elevOffset = (siteElevM - 539) * -0.0042;
    const tauBase = lakeConfig.thermalTauBase || 145;

    const startDate = new Date(h.time[0]);
    let waterSurf = seasonalWaterBaseline(new Date(startDate.getTime() - 10 * 86400000)) + elevOffset;
    const surfSeries = new Float32Array(n);

    // Step through hourly history with air-water heat exchange + altitude solar/wind density scaling
    for (let i = 0; i <= endIdx; i++) {
      const airT = (h.temperature_2m[i] ?? 10) + demLapseAdjC;
      const windKmh = Math.max(0, h.wind_speed_10m[i] ?? 8);
      const swRad = Math.max(0, h.shortwave_radiation[i] ?? 0);
      const cloudPct = h.cloud_cover[i] ?? 50;

      // Solar heating boosted slightly at altitude + reduced evaporative chill in thinner air
      const solarTerm = swRad * (isShallowLake ? 0.011 : 0.0085) * altUvFactor;
      const cloudInsul = (cloudPct - 50) * 0.012;
      const windChill = windKmh * 0.032 * altPressureRatio;
      const tEq = airT + solarTerm + cloudInsul - windChill;

      const tauHours = isShallowLake
        ? Math.max(14, tauBase - windKmh * 0.45)
        : Math.max(85, tauBase - windKmh * 1.9);
      waterSurf += (tEq - waterSurf) / tauHours;
      waterSurf = Math.max(isShallowLake ? 2.5 : 3.7, Math.min(isShallowLake ? 29.5 : 28.2, waterSurf));
      surfSeries[i] = waterSurf;
    }

    const targetDate = new Date(h.time[endIdx]);
    if (typeof overrides.timeMinutes === 'number') {
      targetDate.setHours(Math.floor(overrides.timeMinutes / 60), overrides.timeMinutes % 60, 0, 0);
    }
    let estSurfTemp = surfSeries[endIdx];
    let estDeepTemp = isShallowLake
      ? Math.max(2.5, estSurfTemp - 1.1)
      : seasonalDeepBaseline(targetDate) + elevOffset * 0.6;

    // Apply optional user simulation overrides & field surface water temp calibration
    if (typeof overrides.waterTempOffset === 'number' && overrides.waterTempOffset !== 0) {
      estSurfTemp = Math.max(2.5, Math.min(29.5, estSurfTemp + overrides.waterTempOffset));
      if (!isShallowLake && overrides.waterTempOffset > 4) {
        estDeepTemp = Math.min(11.5, estDeepTemp + overrides.waterTempOffset * 0.22);
      }
    } else if (overrides.waterTempAnchor && typeof overrides.waterTempAnchor.temp === 'number') {
      const ageDays = Math.max(0, overrides.waterTempAnchor.ageDays || 0);
      const anchorWeight = 0.78 * Math.exp(-ageDays / 6);
      estSurfTemp = Math.max(2.5, Math.min(29.5, estSurfTemp * (1 - anchorWeight) + overrides.waterTempAnchor.temp * anchorWeight));
    }
    if (typeof overrides.forcedSurfTemp === 'number') {
      estSurfTemp = overrides.forcedSurfTemp;
      estDeepTemp = isShallowLake
        ? Math.max(2.5, estSurfTemp - (estSurfTemp > 18 ? 1.8 : 0.4))
        : (estSurfTemp < 9 ? Math.max(4.0, estSurfTemp - 0.5)
          : estSurfTemp < 16.5 ? Math.max(4.5, estSurfTemp * 0.62)
          : Math.min(11.2, 6.0 + (estSurfTemp - 16) * 0.35));
    }

    estDeepTemp = Math.min(estSurfTemp - 0.1, estDeepTemp);

    // Compute 72h wind energy (cubic mean for turbulent mixing) and prevailing wind vector
    const winStart = Math.max(0, endIdx - 71);
    let windCubedSum = 0;
    let windVecX = 0;
    let windVecY = 0;
    let count72 = 0;
    for (let i = winStart; i <= endIdx; i++) {
      const ws = Math.max(0, h.wind_speed_10m[i] ?? 8);
      const wd = h.wind_direction_10m[i] ?? 315;
      windCubedSum += ws * ws * ws;
      const rad = (wd * Math.PI) / 180;
      windVecX += ws * Math.sin(rad);
      windVecY += ws * Math.cos(rad);
      count72++;
    }
    const wind72RMS = Math.cbrt(windCubedSum / Math.max(1, count72));
    const prevailingWindDir72 = ((Math.atan2(windVecX, windVecY) * 180 / Math.PI) + 360) % 360;

    // Live / target hour weather (lapse-adjusted to exact lake altitude)
    const curAirTemp = (h.temperature_2m[endIdx] ?? 10) + demLapseAdjC;
    const liveWindSpeed = typeof overrides.windSpeed === 'number' ? overrides.windSpeed : (h.wind_speed_10m[endIdx] ?? 8);
    const liveWindDir = typeof overrides.windDir === 'number' ? overrides.windDir : (h.wind_direction_10m[endIdx] ?? 315);
    const liveCloud = h.cloud_cover[endIdx] ?? 50;
    const livePressure = h.surface_pressure[endIdx] ?? baroStdHpa;
    const pressureNormFactor = 1013.25 / Math.max(780, livePressure);
    const prevPressure = h.surface_pressure[Math.max(0, endIdx - 12)] ?? livePressure;
    const prevPressure24 = h.surface_pressure[Math.max(0, endIdx - 24)] ?? livePressure;
    const pressureDelta12h = livePressure - prevPressure;
    const pressureDelta24h = livePressure - prevPressure24;

    // 24h / 72h rain accumulation + soil moisture runoff mud index
    const precipArr = h.precipitation || [];
    const soilArr = h.soil_moisture_0_to_7cm || [];
    let rain24h = 0;
    let rain72h = 0;
    let rainWeighted = 0;
    for (let i = Math.max(0, endIdx - 71); i <= endIdx; i++) {
      const p = Math.max(0, precipArr[i] ?? 0);
      if (i >= endIdx - 23) rain24h += p;
      rain72h += p;
      rainWeighted += p * Math.exp(-(endIdx - i) / 28);
    }
    const soilMoisture = soilArr[endIdx] ?? 0.30;
    const satBoost = 0.65 + Math.max(0, Math.min(1, (soilMoisture - 0.20) / 0.22)) * 0.65;
    const runoffIndex = Math.max(0, Math.min(1, (rainWeighted / 15) * satBoost));

    // River discharge surge factor (skip 5km GloFAS cell for spring/creek-fed lakes so Mtkvari mainstem isn't sampled)
    const isCreekFed = (lakeConfig && lakeConfig.floodRivers === null) || Boolean(weatherData.riverDischarge && weatherData.riverDischarge.isCreekFed);
    let aragviM3s = isCreekFed ? 0.2 : 24;
    let ioriM3s = isCreekFed ? 0.1 : 3;
    let inflowSurge = isCreekFed ? Math.min(0.65, runoffIndex * 0.45) : 0;
    const rd = weatherData.riverDischarge;
    if (!isCreekFed && rd && (rd.aragvi || rd.iori)) {
      const targetDayStr = h.time[endIdx].slice(0, 10);
      const lookupSeries = (ser, defVal) => {
        if (!ser || !ser.values || !ser.values.length) return { val: defVal, base: defVal };
        let idx = ser.time ? ser.time.indexOf(targetDayStr) : -1;
        if (idx < 0) idx = ser.values.length - 1;
        const val = ser.values[idx] ?? defVal;
        const valid = ser.values.filter((v) => v != null);
        const base = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : defVal;
        return { val, base: Math.max(0.5, base) };
      };
      const ar = lookupSeries(rd.aragvi, 24);
      const io = lookupSeries(rd.iori, 3);
      aragviM3s = ar.val;
      ioriM3s = io.val;
      const arRatio = ar.val / Math.max(15, ar.base);
      const ioRatio = io.val / Math.max(2, io.base);
      inflowSurge = Math.max(0, Math.min(1.5, ((arRatio - 1) * 0.8 + (ioRatio - 1) * 0.6 + Math.max(0, (aragviM3s - 45) / 60)) * 0.9));
    }
    const lunar = getLunarContext(targetDate, liveCloud);

    // 72h barometric oscillation & 48h thermal drop (for cold-front / passivity detection)
    let pressureOsc72 = 0;
    for (let i = Math.max(6, endIdx - 66); i <= endIdx; i += 6) {
      const pNow = h.surface_pressure[i] ?? livePressure;
      const pPrev = h.surface_pressure[i - 6] ?? pNow;
      pressureOsc72 += Math.abs(pNow - pPrev);
    }

    // Compare recent 24h mean air temp vs previous 48h mean (detects cold fronts)
    const meanSlice = (arr, s, e) => {
      let sum = 0, cnt = 0;
      for (let k = Math.max(0, s); k <= Math.min(arr.length - 1, e); k++) {
        if (arr[k] != null) { sum += arr[k]; cnt++; }
      }
      return cnt ? sum / cnt : 10;
    };
    const airMean24 = meanSlice(h.temperature_2m, endIdx - 23, endIdx);
    const airMeanPrev48 = meanSlice(h.temperature_2m, endIdx - 71, endIdx - 24);
    const airTemp48hDelta = airMean24 - airMeanPrev48;

    // 7-day day-to-day air temp volatility + wind variance
    const recent7Start = Math.max(0, endIdx - 167);
    const dayMeans7 = [];
    for (let k = recent7Start; k <= endIdx; k += 24) {
      dayMeans7.push(meanSlice(h.temperature_2m, k, Math.min(endIdx, k + 23)));
    }
    let airSwing7d = 0;
    for (let k = 1; k < dayMeans7.length; k++) {
      airSwing7d += Math.abs(dayMeans7[k] - dayMeans7[k - 1]);
    }
    const avgDailyTempJump = dayMeans7.length > 1 ? airSwing7d / (dayMeans7.length - 1) : 1.0;

    // Wind direction & speed variability over 72h
    let windMax72 = 0, windMin72 = 999;
    for (let i = winStart; i <= endIdx; i++) {
      const ws = h.wind_speed_10m[i] ?? 8;
      if (ws > windMax72) windMax72 = ws;
      if (ws < windMin72) windMin72 = ws;
    }
    const windRange72 = Math.max(0, windMax72 - windMin72);

    // Combined Weather Volatility Index (0..100), normalized by altitude station pressure (Boyle's Law fractional dP/P)
    const pressureOscNorm = pressureOsc72 * pressureNormFactor;
    const dp12Norm = pressureDelta12h * pressureNormFactor;
    const dp24Norm = pressureDelta24h * pressureNormFactor;
    const weatherVolatilityScore = Math.round(Math.max(0, Math.min(100,
      (pressureOscNorm / 24) * 38 +
      (Math.max(0, -airTemp48hDelta) / 6) * 28 +
      (avgDailyTempJump / 4.5) * 22 +
      (windRange72 / 30) * 12
    )));

    let frontalState = 'stable';
    if (dp12Norm <= -1.25 || (dp24Norm <= -2.1 && liveCloud >= 55)) {
      frontalState = 'pre_frontal';
    } else if ((dp12Norm >= 1.35 && airTemp48hDelta <= -1.2) || (dp24Norm >= 2.6 && liveCloud < 45)) {
      frontalState = 'post_frontal';
    } else if (weatherVolatilityScore >= 58) {
      frontalState = 'volatile';
    }

    const month = targetDate.getMonth(); // 0=Jan .. 11=Dec
    const isWarmingSeason = overrides.seasonHint
      ? overrides.seasonHint === 'spring'
      : (month >= 0 && month <= 5) || (estSurfTemp > surfSeries[Math.max(0, endIdx - 240)] + 0.35);

    const effectiveMixWind = typeof overrides.windSpeed === 'number'
      ? (wind72RMS * 0.4 + overrides.windSpeed * 0.6)
      : wind72RMS;

    // Determine thermal regime & thermocline depth
    const tempGradient = estSurfTemp - estDeepTemp;
    let regime = 'winter';
    let regimeLabel = 'Winter Wind-Mixed Isothermal';
    let thermoclineDepth = null; // null when mixed/turnover or shallow lake

    if (estSurfTemp <= 8.8) {
      regime = 'winter';
      regimeLabel = isShallowLake ? 'Winter Shallow Wind-Mixed' : 'Winter Ice-Free Wind-Mixed';
      thermoclineDepth = null;
    } else if (isShallowLake) {
      if (estSurfTemp < 16.5) {
        const idx10d = Math.max(0, endIdx - 240);
        const isCooling = estSurfTemp < surfSeries[idx10d] - 0.4;
        regime = isCooling ? 'autumn_turnover' : 'spring_turnover';
        regimeLabel = isCooling ? 'Autumn Shallow Cooling' : 'Spring Shallow Warming';
      } else {
        regime = 'summer_shallow';
        regimeLabel = `Shallow Eutrophic Summer (~${estSurfTemp.toFixed(1)}°C Mixed)`;
      }
      thermoclineDepth = null;
    } else if (estSurfTemp < 16.5 || (tempGradient < 4.5 && effectiveMixWind > 14)) {
      const idx10d = Math.max(0, endIdx - 240);
      const isCooling = estSurfTemp < surfSeries[idx10d] - 0.4;
      regime = isCooling ? 'autumn_turnover' : 'spring_turnover';
      regimeLabel = isCooling ? 'Autumn Turnover (Mixed Column)' : 'Spring Turnover / Warming';
      thermoclineDepth = null;
    } else {
      regime = 'summer_stratified';
      thermoclineDepth = Math.max(
        5.8,
        Math.min(15.2, 6.2 + (effectiveMixWind * 0.24) + Math.max(0, estSurfTemp - 18) * 0.28)
      );
      regimeLabel = `Stratified Thermocline (~${thermoclineDepth.toFixed(1)} m)`;
    }

    // Henry's Law altitude oxygen solubility factor: higher altitude / lower barometric pressure lowers max dissolved O2
    const vaporHpa = 6.112 * Math.exp((17.67 * estSurfTemp) / (estSurfTemp + 243.5));
    const o2AltFactor = Math.max(0.75, Math.min(1.03, (livePressure - vaporHpa) / Math.max(100, 1013.25 - vaporHpa)));

    // Build vertical water column profile (0m to maxProfileZ)
    const profile = [];
    for (let z = 0; z <= maxProfileZ; z++) {
      let tZ, doZ;
      if (isShallowLake) {
        const zFrac = z / Math.max(1, maxProfileZ);
        tZ = estSurfTemp - (estSurfTemp - estDeepTemp) * Math.pow(zFrac, 1.3);
        const baseSurfDO = (regime === 'winter' ? 11.2 : regime === 'summer_shallow' ? Math.max(5.8, 8.6 - (estSurfTemp - 17) * 0.25 + effectiveMixWind * 0.05) : 9.4) * o2AltFactor;
        const botDrop = regime === 'summer_shallow' ? 2.4 : 1.1;
        doZ = baseSurfDO - zFrac * botDrop;
      } else if (regime === 'winter') {
        tZ = estSurfTemp + (estDeepTemp - estSurfTemp) * Math.min(1, z / 16);
        doZ = (11.4 - (z / maxProfileZ) * 1.4) * o2AltFactor + Math.min(0.8, effectiveMixWind * 0.03);
      } else if (regime === 'spring_turnover' || regime === 'autumn_turnover') {
        tZ = estSurfTemp - (estSurfTemp - estDeepTemp) * 0.35 * (1 - Math.exp(-z / 18));
        doZ = (9.8 - (z / maxProfileZ) * 2.1) * o2AltFactor + Math.min(0.6, effectiveMixWind * 0.025);
      } else {
        const sharpness = Math.max(1.8, 3.2 - effectiveMixWind * 0.04);
        const frac = 0.5 * (1 + Math.tanh((z - thermoclineDepth) / sharpness));
        tZ = estSurfTemp - (estSurfTemp - estDeepTemp) * frac;

        const oxyDepth = thermoclineDepth + 3.2;
        const oxyFrac = 0.5 * (1 + Math.tanh((z - oxyDepth) / 4.2));
        const surfDO = Math.max(6.8, (9.5 - (estSurfTemp - 16) * 0.14) * o2AltFactor + Math.min(0.7, effectiveMixWind * 0.02));
        const deepDO = 1.4 + Math.min(1.3, effectiveMixWind * 0.04);
        doZ = surfDO - (surfDO - deepDO) * oxyFrac;
      }

      profile.push({
        depth: z,
        temp: Number(tZ.toFixed(2)),
        do: Number(Math.max(0.8, Math.min(13.5, doZ)).toFixed(2))
      });
    }

    // Helper to query T(z) and DO(z) at continuous depth z
    function getColumnAt(z, inflowBoost = 0, nwCool = 0) {
      const zClamped = Math.max(0, Math.min(maxProfileZ, z));
      const z0 = Math.floor(zClamped);
      const z1 = Math.min(maxProfileZ, z0 + 1);
      const f = zClamped - z0;
      const baseT = profile[z0].temp * (1 - f) + profile[z1].temp * f;
      const baseDO = profile[z0].do * (1 - f) + profile[z1].do * f;

      const cooling = (regime === 'summer_stratified' || regime === 'summer_shallow' ? -1.1 : -0.3) * nwCool - 0.6 * inflowBoost * (regime === 'summer_stratified' ? 1 : 0.25);
      const doFinal = Math.min(13.0, baseDO + inflowBoost * 1.5);
      return {
        temp: baseT + cooling,
        do: doFinal
      };
    }

    // Aggregate 30-day daily summary up to endIdx for the sparkline chart
    const dailyHistory = [];
    const byDay = new Map();
    for (let i = 0; i <= endIdx; i++) {
      const dayKey = h.time[i].slice(0, 10);
      if (!byDay.has(dayKey)) {
        byDay.set(dayKey, { temps: [], winds: [], waters: [], dirs: [] });
      }
      const b = byDay.get(dayKey);
      if (h.temperature_2m[i] != null) b.temps.push(h.temperature_2m[i]);
      if (h.wind_speed_10m[i] != null) b.winds.push(h.wind_speed_10m[i]);
      b.waters.push(surfSeries[i]);
    }
    for (const [date, b] of byDay.entries()) {
      dailyHistory.push({
        date,
        airAvg: b.temps.reduce((a, c) => a + c, 0) / Math.max(1, b.temps.length),
        airMin: Math.min(...b.temps),
        airMax: Math.max(...b.temps),
        windAvg: b.winds.reduce((a, c) => a + c, 0) / Math.max(1, b.winds.length),
        windMax: Math.max(...b.winds),
        waterSurf: b.waters[b.waters.length - 1]
      });
    }

    return {
      targetTimeIso: h.time[endIdx],
      targetDate,
      estSurfTemp: Number(estSurfTemp.toFixed(1)),
      estDeepTemp: Number(estDeepTemp.toFixed(1)),
      curAirTemp: Number(curAirTemp.toFixed(1)),
      liveWindSpeed: Number(liveWindSpeed.toFixed(1)),
      liveWindDir: Math.round(liveWindDir),
      liveWindCardinal: degToCardinal(liveWindDir),
      wind72RMS: Number(wind72RMS.toFixed(1)),
      prevailingWindDir72: Math.round(prevailingWindDir72),
      prevailingWindCardinal: degToCardinal(prevailingWindDir72),
      liveCloud: Math.round(liveCloud),
      livePressure: Number(livePressure.toFixed(1)),
      pressureDelta12h: Number(pressureDelta12h.toFixed(1)),
      pressureDelta24h: Number(pressureDelta24h.toFixed(1)),
      pressureOsc72: Number(pressureOsc72.toFixed(1)),
      elevationM: Math.round(siteElevM),
      altPressureRatio: Number(altPressureRatio.toFixed(3)),
      pressureNormFactor: Number(pressureNormFactor.toFixed(3)),
      o2AltFactor: Number(o2AltFactor.toFixed(3)),
      altUvFactor: Number(altUvFactor.toFixed(3)),
      airTemp48hDelta: Number(airTemp48hDelta.toFixed(1)),
      avgDailyTempJump: Number(avgDailyTempJump.toFixed(1)),
      weatherVolatilityScore,
      frontalState,
      isWarmingSeason,
      seasonHint: overrides.seasonHint || null,
      isShallowLake,
      maxProfileZ,
      lakeId: lakeConfig.id || weatherData.lakeId || 'tbilisi_sea',
      isCreekFed,
      riverAName: isCreekFed ? 'Spring' : ((weatherData.riverDischarge && weatherData.riverDischarge.riverAName) || (lakeConfig.floodRivers && lakeConfig.floodRivers.a.name) || 'Aragvi'),
      riverBName: isCreekFed ? 'Runoff Creek' : ((weatherData.riverDischarge && weatherData.riverDischarge.riverBName) || (lakeConfig.floodRivers && lakeConfig.floodRivers.b.name) || 'Iori'),
      regime,
      regimeLabel,
      thermoclineDepth: thermoclineDepth ? Number(thermoclineDepth.toFixed(1)) : null,
      profile,
      getColumnAt,
      rain24h: Number(rain24h.toFixed(1)),
      rain72h: Number(rain72h.toFixed(1)),
      soilMoisture: Number(soilMoisture.toFixed(2)),
      runoffIndex: Number(runoffIndex.toFixed(2)),
      aragviM3s: Number(aragviM3s.toFixed(1)),
      ioriM3s: Number(ioriM3s.toFixed(1)),
      inflowSurge: Number(inflowSurge.toFixed(2)),
      lunar,
      modelConsensus: (h._consensus && h._consensus[endIdx]) || null,
      dailyHistory: dailyHistory.slice(-30)
    };
  }

  global.TbilisiWeather = {
    fetchLiveWeather,
    fetchLatestSentinel2,
    generateFallbackWeather,
    computeLimnologyModel,
    getLunarContext,
    degToCardinal
  };
})(window);
