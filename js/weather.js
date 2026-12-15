// Live Open-Meteo weather fetcher (30-day history + forecast) & limnological water temp / thermocline model
(function (global) {
  const STATION_CENTER = { lat: 41.744, lon: 44.852 };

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
      cloud.push(Math.round(45 + 30 * Math.sin(i * 0.05)));
      pressure.push(Number((956 + 6 * Math.sin(i * 0.04)).toFixed(1)));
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
        surface_pressure: pressure
      },
      stations: []
    };
  }

  async function fetchLiveWeather() {
    const mainUrl = `https://api.open-meteo.com/v1/forecast?latitude=${STATION_CENTER.lat}&longitude=${STATION_CENTER.lon}&past_days=30&forecast_days=6&current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,surface_pressure,shortwave_radiation&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,shortwave_radiation,cloud_cover,surface_pressure&timezone=Asia%2FTbilisi`;

    const res = await fetch(mainUrl);
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(json.reason || 'Open-Meteo API error');

    // Find closest hourly index to json.current.time
    const times = json.hourly.time;
    const curTimeStr = (json.current && json.current.time) ? json.current.time.slice(0, 13) : new Date().toISOString().slice(0, 13);
    let currentIndex = times.findIndex((t) => t.startsWith(curTimeStr));
    if (currentIndex < 0) currentIndex = Math.max(0, times.length - 72);

    // Optional lightweight spatial check at NW & SE ends (non-blocking fallback)
    let stations = [];
    try {
      const nwUrl = `https://api.open-meteo.com/v1/forecast?latitude=41.761&longitude=44.822&current=temperature_2m,wind_speed_10m,wind_direction_10m&timezone=Asia%2FTbilisi`;
      const seUrl = `https://api.open-meteo.com/v1/forecast?latitude=41.721&longitude=44.885&current=temperature_2m,wind_speed_10m,wind_direction_10m&timezone=Asia%2FTbilisi`;
      const [nwR, seR] = await Promise.allSettled([fetch(nwUrl), fetch(seUrl)]);
      if (nwR.status === 'fulfilled' && nwR.value.ok) {
        const d = await nwR.value.json();
        if (d.current) stations.push({ id: 'nw', name: 'NW / Ghrmaghele', ...d.current });
      }
      if (json.current) {
        stations.push({ id: 'center', name: 'Center (Over Water)', ...json.current });
      }
      if (seR.status === 'fulfilled' && seR.value.ok) {
        const d = await seR.value.json();
        if (d.current) stations.push({ id: 'se', name: 'SE / Samgori', ...d.current });
      }
    } catch (_) {
      // Ignore optional station fetch errors
    }

    return {
      source: 'Open-Meteo Live (30d History + Forecast)',
      isLive: true,
      fetchedAt: new Date().toISOString(),
      currentIndex,
      current: json.current,
      hourly: json.hourly,
      stations
    };
  }

  // Compute physical water surface temperature, thermocline, DO profile & daily history up to targetIdx
  function computeLimnologyModel(weatherData, targetIdx, overrides = {}) {
    const h = weatherData.hourly;
    const n = h.time.length;
    const endIdx = Math.max(24, Math.min(n - 1, targetIdx ?? weatherData.currentIndex));

    const startDate = new Date(h.time[0]);
    let waterSurf = seasonalWaterBaseline(new Date(startDate.getTime() - 10 * 86400000));
    const surfSeries = new Float32Array(n);

    // Step through hourly history with air-water heat exchange + solar + wind cooling
    for (let i = 0; i <= endIdx; i++) {
      const airT = h.temperature_2m[i] ?? 10;
      const windKmh = Math.max(0, h.wind_speed_10m[i] ?? 8);
      const swRad = Math.max(0, h.shortwave_radiation[i] ?? 0);
      const cloudPct = h.cloud_cover[i] ?? 50;

      // Solar heating + reduced longwave loss under cloud cover - wind evaporative chill
      const solarTerm = swRad * 0.0085;
      const cloudInsul = (cloudPct - 50) * 0.012;
      const windChill = windKmh * 0.032;
      const tEq = airT + solarTerm + cloudInsul - windChill;

      // Thermal inertia tau: deep reservoir (~150h calm, ~95h windy mixing)
      const tauHours = Math.max(85, 155 - windKmh * 1.9);
      waterSurf += (tEq - waterSurf) / tauHours;
      // Physical reservoir bounds (Tbilisi Sea rarely freezes <3.7C or exceeds 28C)
      waterSurf = Math.max(3.7, Math.min(28.2, waterSurf));
      surfSeries[i] = waterSurf;
    }

    const targetDate = new Date(h.time[endIdx]);
    if (typeof overrides.timeMinutes === 'number') {
      targetDate.setHours(Math.floor(overrides.timeMinutes / 60), overrides.timeMinutes % 60, 0, 0);
    }
    let estSurfTemp = surfSeries[endIdx];
    let estDeepTemp = seasonalDeepBaseline(targetDate);

    // Apply optional user simulation overrides
    if (typeof overrides.waterTempOffset === 'number' && overrides.waterTempOffset !== 0) {
      estSurfTemp = Math.max(3.7, Math.min(28.5, estSurfTemp + overrides.waterTempOffset));
      if (overrides.waterTempOffset > 4) {
        estDeepTemp = Math.min(11.5, estDeepTemp + overrides.waterTempOffset * 0.22);
      }
    }
    if (typeof overrides.forcedSurfTemp === 'number') {
      estSurfTemp = overrides.forcedSurfTemp;
      // Adjust deep temp coherently for seasonal simulation
      estDeepTemp = estSurfTemp < 9 ? Math.max(4.0, estSurfTemp - 0.5)
        : estSurfTemp < 16.5 ? Math.max(4.5, estSurfTemp * 0.62)
        : Math.min(11.2, 6.0 + (estSurfTemp - 16) * 0.35);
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

    // Live / target hour weather
    const curAirTemp = h.temperature_2m[endIdx] ?? 10;
    const liveWindSpeed = typeof overrides.windSpeed === 'number' ? overrides.windSpeed : (h.wind_speed_10m[endIdx] ?? 8);
    const liveWindDir = typeof overrides.windDir === 'number' ? overrides.windDir : (h.wind_direction_10m[endIdx] ?? 315);
    const liveCloud = h.cloud_cover[endIdx] ?? 50;
    const livePressure = h.surface_pressure[endIdx] ?? 958;
    const prevPressure = h.surface_pressure[Math.max(0, endIdx - 12)] ?? livePressure;
    const prevPressure24 = h.surface_pressure[Math.max(0, endIdx - 24)] ?? livePressure;
    const pressureDelta12h = livePressure - prevPressure;
    const pressureDelta24h = livePressure - prevPressure24;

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

    // Combined Weather Volatility Index (0..100)
    // High score = rapid multi-day weather shifts, cold fronts, high pressure oscillation -> fish turn passive
    const weatherVolatilityScore = Math.round(Math.max(0, Math.min(100,
      (pressureOsc72 / 24) * 38 +
      (Math.max(0, -airTemp48hDelta) / 6) * 28 +
      (avgDailyTempJump / 4.5) * 22 +
      (windRange72 / 30) * 12
    )));

    let frontalState = 'stable';
    if (pressureDelta12h <= -1.2 || (pressureDelta24h <= -2.0 && liveCloud >= 55)) {
      frontalState = 'pre_frontal';
    } else if ((pressureDelta12h >= 1.3 && airTemp48hDelta <= -1.2) || (pressureDelta24h >= 2.5 && liveCloud < 45)) {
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
    let thermoclineDepth = null; // null when mixed/turnover

    if (estSurfTemp <= 8.8) {
      regime = 'winter';
      regimeLabel = 'Winter Ice-Free Wind-Mixed';
      thermoclineDepth = null;
    } else if (estSurfTemp < 16.5 || (tempGradient < 4.5 && effectiveMixWind > 14)) {
      // Check if warming (Apr-May) or cooling (Oct-Nov) by comparing 10 days ago
      const idx10d = Math.max(0, endIdx - 240);
      const isCooling = estSurfTemp < surfSeries[idx10d] - 0.4;
      regime = isCooling ? 'autumn_turnover' : 'spring_turnover';
      regimeLabel = isCooling ? 'Autumn Turnover (Mixed Column)' : 'Spring Turnover / Warming';
      thermoclineDepth = null;
    } else {
      regime = 'summer_stratified';
      // Thermocline deepens with wind energy and surface heat (typically 6.5m .. 14.5m)
      thermoclineDepth = Math.max(
        5.8,
        Math.min(15.2, 6.2 + (effectiveMixWind * 0.24) + Math.max(0, estSurfTemp - 18) * 0.28)
      );
      regimeLabel = `Stratified Thermocline (~${thermoclineDepth.toFixed(1)} m)`;
    }

    // Build vertical water column profile (0m to 35m every 1m)
    const profile = [];
    for (let z = 0; z <= 35; z++) {
      let tZ, doZ;
      if (regime === 'winter') {
        // Slight cooling at top if very cold air, mild ~4.5-5.5C deep stability
        tZ = estSurfTemp + (estDeepTemp - estSurfTemp) * Math.min(1, z / 16);
        doZ = 11.4 - (z / 35) * 1.4 + Math.min(0.8, effectiveMixWind * 0.03);
      } else if (regime === 'spring_turnover' || regime === 'autumn_turnover') {
        tZ = estSurfTemp - (estSurfTemp - estDeepTemp) * 0.35 * (1 - Math.exp(-z / 18));
        doZ = 9.8 - (z / 35) * 2.1 + Math.min(0.6, effectiveMixWind * 0.025);
      } else {
        // Stratified tanh thermocline profile
        const sharpness = Math.max(1.8, 3.2 - effectiveMixWind * 0.04);
        const frac = 0.5 * (1 + Math.tanh((z - thermoclineDepth) / sharpness));
        tZ = estSurfTemp - (estSurfTemp - estDeepTemp) * frac;

        // Oxygen stays 7.5-9.2 mg/L above thermocline, drops across oxycline toward 1.4-2.8 mg/L below 20m
        const oxyDepth = thermoclineDepth + 3.2;
        const oxyFrac = 0.5 * (1 + Math.tanh((z - oxyDepth) / 4.2));
        const surfDO = Math.max(7.2, 9.5 - (estSurfTemp - 16) * 0.14 + Math.min(0.7, effectiveMixWind * 0.02));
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
      const zClamped = Math.max(0, Math.min(35, z));
      const z0 = Math.floor(zClamped);
      const z1 = Math.min(35, z0 + 1);
      const f = zClamped - z0;
      const baseT = profile[z0].temp * (1 - f) + profile[z1].temp * f;
      const baseDO = profile[z0].do * (1 - f) + profile[z1].do * f;

      // Inflows slightly cool summer surface & boost DO
      const cooling = (regime === 'summer_stratified' ? -1.4 : -0.3) * nwCool - 0.7 * inflowBoost * (regime === 'summer_stratified' ? 1 : 0.2);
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
      airTemp48hDelta: Number(airTemp48hDelta.toFixed(1)),
      avgDailyTempJump: Number(avgDailyTempJump.toFixed(1)),
      weatherVolatilityScore,
      frontalState,
      isWarmingSeason,
      seasonHint: overrides.seasonHint || null,
      regime,
      regimeLabel,
      thermoclineDepth: thermoclineDepth ? Number(thermoclineDepth.toFixed(1)) : null,
      profile,
      getColumnAt,
      dailyHistory: dailyHistory.slice(-30)
    };
  }

  global.TbilisiWeather = {
    fetchLiveWeather,
    generateFallbackWeather,
    computeLimnologyModel,
    degToCardinal
  };
})(window);
