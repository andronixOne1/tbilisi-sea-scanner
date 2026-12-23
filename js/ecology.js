// Species habitat suitability models (Pierce et al. 2013, Souchon & Tissot, European Zander telemetry)
// Generates continuous variable-opacity concentration clouds & live fishing area suggestions
(function (global) {
  const SPECIES_META = {
    large_pike: {
      id: 'large_pike',
      name: 'Large Northern Pike',
      sizeTag: '75+ cm',
      citation: 'Pierce et al. (2013) Thermoregulation Model',
      cloudColorStops: [
        [0.0, [14, 165, 233, 0]],
        [0.25, [34, 211, 238, 65]],
        [0.52, [250, 204, 21, 135]],
        [0.78, [249, 115, 22, 190]],
        [1.0, [239, 68, 68, 228]]
      ],
      accent: '#f97316',
      summary: 'Prioritizes 16–20°C water (>3 mg/L DO) during summer stratification; roams 2–9m points in turnover; holds 10–18m drop-off bases in winter.'
    },
    small_pike: {
      id: 'small_pike',
      name: 'Small / Medium Pike',
      sizeTag: '45–65 cm',
      citation: 'Pierce et al. (2013) Cover-Edge Adaptation',
      cloudColorStops: [
        [0.0, [16, 185, 129, 0]],
        [0.25, [52, 211, 153, 62]],
        [0.55, [163, 230, 53, 135]],
        [0.82, [250, 204, 21, 188]],
        [1.0, [245, 158, 11, 225]]
      ],
      accent: '#34d399',
      summary: 'Uses Tbilisi Sea’s 40–50m outside weed edge & rocky ledges for ambush cover across summer and turnover; drops to 5–12m ledges in winter.'
    },
    big_perch: {
      id: 'big_perch',
      name: 'Big Perch',
      sizeTag: '30+ cm',
      citation: 'Persson & Eklöv / Schulze et al. Piscivore Guild',
      cloudColorStops: [
        [0.0, [56, 189, 248, 0]],
        [0.25, [99, 102, 241, 68]],
        [0.55, [192, 132, 252, 140]],
        [0.80, [236, 72, 153, 192]],
        [1.0, [251, 191, 36, 228]]
      ],
      accent: '#c084fc',
      summary: 'Piscivorous 30+ cm trophy perch: hunts outer weed walls, rocky shelves & offshore humps; displaced from murky open corridors by Zander and heavy weeds by Pike.'
    },
    small_perch: {
      id: 'small_perch',
      name: 'Small Perch',
      sizeTag: '0–29 cm',
      citation: 'Eklöv / Persson & Eklöv Juvenile Refuge Model',
      cloudColorStops: [
        [0.0, [45, 212, 191, 0]],
        [0.25, [59, 130, 246, 64]],
        [0.55, [168, 85, 247, 135]],
        [0.80, [217, 70, 239, 186]],
        [1.0, [250, 204, 21, 222]]
      ],
      accent: '#a855f7',
      summary: '0–29 cm invertebrate & small-fry perch: shelters near wooden piers, reed fringes & safe weed edges when Pike, Zander & 30+ cm Perch patrol open water.'
    },
    zander: {
      id: 'zander',
      name: 'Zander (Pikeperch)',
      sizeTag: '45–85 cm',
      citation: 'European Deep-Reservoir Telemetry',
      cloudColorStops: [
        [0.0, [45, 212, 191, 0]],
        [0.25, [6, 182, 212, 65]],
        [0.55, [56, 189, 248, 135]],
        [0.80, [129, 140, 248, 188]],
        [1.0, [244, 114, 182, 225]]
      ],
      accent: '#38bdf8',
      summary: 'Avoids thick 15–50m weeds; hunts clean hard-bottom bluffs, dam riprap, offshore humps, and the clean corridor 5–25m outside the weed edge.'
    }
  };

  function gauss(x, mu, sigma) {
    const z = (x - mu) / sigma;
    return Math.exp(-0.5 * z * z);
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function getLightContext(limno, lightOverride) {
    const hr = limno.targetDate.getHours() + limno.targetDate.getMinutes() / 60;
    const cloud = limno.liveCloud / 100;
    const afternoonWarmth = (hr >= 11.5 && hr <= 16.0) ? Math.sin(((hr - 11.5) / 4.5) * Math.PI) : 0;

    if (lightOverride && lightOverride !== 'auto') {
      const luxMap = { bright: 0.88, overcast: 0.48, lowlight: 0.20, night: 0.04 };
      const labelMap = {
        bright: 'Bright Sun (High Lux)',
        overcast: 'Neutral / Overcast',
        lowlight: 'Dim Twilight',
        night: 'Dark / Night'
      };
      return {
        phase: lightOverride,
        hr,
        surfaceLux: luxMap[lightOverride] ?? 0.48,
        isTwilight: lightOverride === 'lowlight',
        isNight: lightOverride === 'night',
        afternoonWarmth: lightOverride === 'bright' ? 0.8 : 0.2,
        lowLightScore: lightOverride === 'night' ? 0.96 : lightOverride === 'lowlight' ? 1.0 : lightOverride === 'overcast' ? 0.72 : 0.15,
        label: labelMap[lightOverride] || 'Neutral Light'
      };
    }

    const isDawn = hr >= 5.5 && hr <= 8.75;
    const isDusk = hr >= 16.25 && hr <= 19.25;
    const isNight = hr < 5.5 || hr > 19.25;
    if (isDawn || isDusk) {
      return {
        phase: 'lowlight',
        hr,
        surfaceLux: 0.22,
        isTwilight: true,
        isNight: false,
        afternoonWarmth: 0,
        lowLightScore: 1.0,
        label: isDawn ? 'Dawn (Dim Light)' : 'Dusk (Dim Light)'
      };
    }
    if (isNight) {
      const lunar = limno.lunar || {};
      const moonLux = lunar.nightMoonLux ?? 0.02;
      const effNightLux = Math.min(0.32, 0.025 + moonLux * 1.15);
      const isBrightMoon = effNightLux >= 0.14;
      const moonTag = lunar.phaseName ? ` · ${lunar.phaseName} (${lunar.illuminationPct}%)` : '';
      return {
        phase: 'night',
        hr,
        surfaceLux: Number(effNightLux.toFixed(3)),
        isTwilight: false,
        isNight: true,
        afternoonWarmth: 0,
        lowLightScore: isBrightMoon ? 0.84 : 0.97,
        label: `Dark / Night${moonTag}`
      };
    }
    if (cloud >= 0.55) {
      return {
        phase: 'overcast',
        hr,
        surfaceLux: Math.max(0.32, 0.62 - cloud * 0.25),
        isTwilight: false,
        isNight: false,
        afternoonWarmth: afternoonWarmth * 0.45,
        lowLightScore: 0.72,
        label: `Neutral / Overcast (${limno.liveCloud}%)`
      };
    }
    const altUv = limno.altUvFactor || (1 + ((limno.elevationM || 539) / 1000) * 0.085);
    return {
      phase: 'bright',
      hr,
      surfaceLux: Math.min(1.06, Math.max(0.60, (0.95 - cloud * 0.40) * altUv)),
      isTwilight: false,
      isNight: false,
      afternoonWarmth,
      lowLightScore: 0.18 + cloud * 0.35,
      label: `Bright Daylight (${limno.liveCloud}% cloud)`
    };
  }

  // Water-masked separable Gaussian blur so concentration clouds stay smoothly inside shoreline
  function smoothMaskedField(field, inside, cols, rows, radius = 3) {
    const tmp = new Float32Array(field.length);
    const out = new Float32Array(field.length);
    const kernel = [];
    let kSum = 0;
    const sigma = radius * 0.55;
    for (let k = -radius; k <= radius; k++) {
      const w = Math.exp(-0.5 * (k / sigma) * (k / sigma));
      kernel.push(w);
      kSum += w;
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= kSum;

    // Horizontal pass
    for (let r = 0; r < rows; r++) {
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        const idx = rowOff + c;
        if (!inside[idx]) continue;
        let sum = 0;
        let wTot = 0;
        for (let k = -radius; k <= radius; k++) {
          const cc = c + k;
          if (cc >= 0 && cc < cols && inside[rowOff + cc]) {
            const w = kernel[k + radius];
            sum += field[rowOff + cc] * w;
            wTot += w;
          }
        }
        tmp[idx] = wTot > 0 ? sum / wTot : 0;
      }
    }

    // Vertical pass
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        if (!inside[idx]) continue;
        let sum = 0;
        let wTot = 0;
        for (let k = -radius; k <= radius; k++) {
          const rr = r + k;
          if (rr >= 0 && rr < rows) {
            const nIdx = rr * cols + c;
            if (inside[nIdx]) {
              const w = kernel[k + radius];
              sum += tmp[nIdx] * w;
              wTot += w;
            }
          }
        }
        out[idx] = wTot > 0 ? sum / wTot : 0;
      }
    }
    return out;
  }

  const CLARITY_VALUE_MAP = {
    clear: 0.16,
    light_haze: 0.34,
    moderate_fog: 0.58,
    heavy_fog: 0.85
  };

  function hourInLogRange(hr, startH, endH) {
    if (startH <= endH) return hr >= startH && hr <= endH;
    return hr >= startH || hr <= endH;
  }

  function computeFieldLogActivityAdjustment(limno, speciesId, light, fieldLogs) {
    if (!Array.isArray(fieldLogs) || fieldLogs.length === 0) {
      return { delta: 0, matchedCount: 0 };
    }
    const hr = light.hr ?? limno.targetDate.getHours();
    let weightedSum = 0;
    let weightTotal = 0;
    let matchedCount = 0;

    for (const log of fieldLogs) {
      let spW = 0.25;
      const normSp = speciesId === 'perch' ? 'big_perch' : speciesId;
      const normLogSp = log.speciesId === 'perch' ? 'big_perch' : log.speciesId;
      if (normLogSp === normSp) spW = 1.0;
      else if ((normSp === 'large_pike' || normSp === 'small_pike') && (normLogSp === 'large_pike' || normLogSp === 'small_pike')) {
        spW = 0.55;
      } else if ((normSp === 'big_perch' || normSp === 'small_perch') && (normLogSp === 'big_perch' || normLogSp === 'small_perch')) {
        spW = 0.55;
      }

      const startH = Number(log.startHour ?? 6);
      const endH = Number(log.endHour ?? 19);
      const inHour = hourInLogRange(hr, startH, endH);
      const isMiddayLog = startH >= 9 && endH <= 16;
      const isMiddayNow = hr >= 9.5 && hr <= 16.25;
      const hrW = inHour ? ((isMiddayLog && isMiddayNow) ? 1.35 : 1.0) : 0.25;

      // Water condition similarity (calm/ripple/windy/inflow/turnover/stratified)
      let condW = 0.6;
      if (log.waterCondition === 'windy_chop' && limno.liveWindSpeed >= 14) condW = 1.15;
      else if (log.waterCondition === 'calm' && limno.liveWindSpeed < 9) condW = 1.15;
      else if (log.waterCondition === 'light_ripple' && limno.liveWindSpeed >= 7 && limno.liveWindSpeed <= 16) condW = 1.1;
      else if (log.waterCondition === 'turnover' && limno.regime.includes('turnover')) condW = 1.2;
      else if (log.waterCondition === 'stratified' && limno.regime === 'summer_stratified') condW = 1.2;

      const w = spW * hrW * condW;
      if (inHour || log.speciesId === speciesId) matchedCount++;
      const actLevel = Math.max(1, Math.min(5, Number(log.activityLevel ?? 3)));
      // Activity 1..5 maps to -14 .. +14 pts
      weightedSum += (actLevel - 3) * 7.0 * w;
      weightTotal += w;
    }

    if (weightTotal <= 0) return { delta: 0, matchedCount: 0 };
    const delta = Math.round(Math.max(-14, Math.min(16, weightedSum / Math.max(1, weightTotal))));
    return { delta, matchedCount };
  }

  function computePerchMiddayExtend(limno, light) {
    const cloud = limno.liveCloud ?? 0;
    const wind = limno.liveWindSpeed ?? 0;
    const runoff = limno.runoffIndex ?? 0;
    const surge = limno.inflowSurge ?? 0;
    const dp12 = limno.pressureDelta12h ?? 0;
    const tSurf = limno.estSurfTemp ?? 12;
    const satTurb = limno.sentinel2 && typeof limno.sentinel2.ndtiMean === 'number' ? limno.sentinel2.ndtiMean : 0.22;

    // 1. Cloud & wave-chop optical diffusion: brings harsh noon light down into perch's optimal 10-300 lx foraging band
    const cloudTerm = cloud >= 75 ? 0.56 : cloud >= 55 ? 0.42 : cloud >= 38 ? 0.20 : 0;
    const chopTerm = (wind >= 8 && wind <= 24) ? 0.30 : (wind >= 5 && wind <= 28) ? 0.16 : 0;
    // 2. Moderate turbidity / inflow stain shields daytime glare without blinding perch (Diehl 1988; Radke & Eckmann 1996)
    const stainBand = Math.max(runoff, satTurb * 0.85);
    const stainTerm = (stainBand >= 0.20 && stainBand <= 0.68) ? 0.24 : (surge >= 0.25 && stainBand <= 0.72) ? 0.20 : 0;
    // 3. Cold-water thermal compression: at <=10.2C dawn/dusk are too cold & dim, compressing active feeding to solar noon (Jacobsen et al. 2002)
    const coldMiddayTerm = (tSurf <= 10.2 && light.afternoonWarmth >= 0.28)
      ? (0.28 + light.afternoonWarmth * 0.26)
      : (tSurf <= 13.5 && light.afternoonWarmth >= 0.45 && (cloud >= 45 || wind >= 8)) ? 0.16 : 0;
    // 4. Pre-frontal falling pressure triggers continuous daytime bait herding
    const preFrontTerm = dp12 <= -0.9 ? 0.22 : dp12 <= -0.3 ? 0.08 : 0;

    const strength = clamp01(cloudTerm + chopTerm + stainTerm + coldMiddayTerm + preFrontTerm);
    const drivers = [];
    if (cloudTerm >= 0.40) drivers.push(`${Math.round(cloud)}% overcast`);
    if (chopTerm >= 0.25) drivers.push(`${Math.round(wind)} km/h wind chop`);
    if (stainTerm >= 0.18) drivers.push('mild glare-softening turbidity');
    if (coldMiddayTerm >= 0.24) drivers.push(`cold-water solar noon warmth (${tSurf.toFixed(1)}°C)`);
    if (preFrontTerm >= 0.18) drivers.push('pre-frontal pressure drop');

    let mode = 'standard';
    if (strength >= 0.52 && (cloudTerm >= 0.35 || chopTerm >= 0.25 || preFrontTerm >= 0.18 || stainTerm >= 0.18)) {
      mode = 'all_day';
    } else if (coldMiddayTerm >= 0.26 || (strength >= 0.44 && light.afternoonWarmth >= 0.35)) {
      mode = 'midday_peak';
    }

    return { strength: Number(strength.toFixed(2)), mode, drivers };
  }

  function computeActivityAndSpawning(limno, speciesId, light, fieldLogs = []) {
    const sp = speciesId === 'perch' ? 'big_perch' : speciesId;
    const isBigPerch = sp === 'big_perch';
    const isSmallPerch = sp === 'small_perch';
    const isPerch = isBigPerch || isSmallPerch;
    const t = limno.estSurfTemp;
    const isWarming = limno.isWarmingSeason;
    const month = limno.targetDate.getMonth(); // 0=Jan .. 11=Dec
    const isSpringSim = limno.seasonHint === 'spring';
    const allowPikeSpawn = isWarming && (isSpringSim || month <= 4);
    const allowPerchSpawn = isWarming && (isSpringSim || month <= 5);
    const allowZanderSpawn = isWarming && (isSpringSim || month <= 6);

    // 1. Spawning Window Detection (Temperature + Photoperiod / Warming Trend)
    let spawningPhase = 'Seasonal Feeding';
    let spawningCode = 'normal';
    let spawningNote = 'Outside reproductive window; fish follow thermal, oxygen, and forage cues.';
    let spawnFeedAdj = 0;

    if (sp === 'large_pike' || sp === 'small_pike') {
      if (allowPikeSpawn && t >= 4.6 && t < 6.4) {
        spawningPhase = 'Pre-Spawn Staging';
        spawningCode = 'prespawn';
        spawningNote = `Water (${t}°C) approaching Pike 6–12°C trigger: heavy females stage along deep points outside sheltered bays.`;
        spawnFeedAdj = 10;
      } else if (allowPikeSpawn && t >= 6.4 && t <= 12.2) {
        spawningPhase = 'Active Spawning (6–12°C)';
        spawningCode = 'spawning';
        spawningNote = `Peak Pike spawning band (6–12°C): fish push shallow (1–4.5m) along inner weed edges & flooded bays; feeding becomes sporadic.`;
        spawnFeedAdj = -14;
      } else if (allowPikeSpawn && t > 12.2 && t <= 14.8) {
        spawningPhase = 'Post-Spawn Recovery';
        spawningCode = 'postspawn';
        spawningNote = `Post-spawn dispersal (12–15°C): pike rest near 3–6m outer weed walls before aggressive spring feeding.`;
        spawnFeedAdj = 6;
      } else if (limno.regime === 'winter') {
        spawningPhase = 'Winter Slow Metabolism';
        spawningNote = 'Cold winter water slows digestion; pike conserve energy near deep drop-offs with intermittent feeding windows.';
      } else if (limno.regime === 'autumn_turnover') {
        spawningPhase = 'Autumn Pre-Winter Gorge';
        spawningNote = 'Cooling turnover (10–16°C) triggers high feeding drive ahead of winter.';
        spawnFeedAdj = 12;
      } else if (limno.regime === 'summer_stratified') {
        spawningPhase = 'Summer Oxythermal Hold';
        spawningNote = 'Summer thermal squeeze concentrates feeding around the thermocline & cool inflows.';
      }
    } else if (isPerch) {
      if (allowPerchSpawn && t >= 7.2 && t < 9.2) {
        spawningPhase = 'Pre-Spawn Staging';
        spawningCode = 'prespawn';
        spawningNote = isBigPerch
          ? `Water (${t}°C) nearing Perch 9–14°C threshold; 30+ cm Perch stage on 6–10m shelves outside bays.`
          : `Water (${t}°C) nearing Perch 9–14°C threshold; 0–29 cm schools gather along 2.5–6m weed margins and piers.`;
        spawnFeedAdj = isBigPerch ? 8 : 6;
      } else if (allowPerchSpawn && t >= 9.2 && t <= 14.2) {
        spawningPhase = 'Active Spawning (9–14°C)';
        spawningCode = 'spawning';
        spawningNote = isBigPerch
          ? `Peak trophy Perch spawning (egg ribbons over submerged brush & 15–50m weeds): 30+ cm fish hug shallow cover (2–6m) with selective bites.`
          : `Peak Perch spawning (9–14°C): 0–29 cm Perch school along 1.5–4.5m reeds, brush & piers with lively opportunistic bites.`;
        spawnFeedAdj = isBigPerch ? -12 : -4;
      } else if (allowPerchSpawn && t > 14.2 && t <= 16.2) {
        spawningPhase = 'Post-Spawn Dispersal';
        spawningCode = 'postspawn';
        spawningNote = isBigPerch
          ? 'Post-spawn 30+ cm Perch regroup onto outer weed edges, rock shelves and offshore humps.'
          : 'Post-spawn 0–29 cm Perch scatter across shallower weed margins, coves and wooden piers.';
        spawnFeedAdj = 10;
      } else if (limno.regime === 'winter') {
        spawningPhase = 'Winter Tight Schooling';
        spawningNote = isBigPerch
          ? 'Winter 30+ cm Perch school tightly on 8–15m humps; short bite windows around midday or twilight.'
          : 'Winter 0–29 cm Perch hold along 4.5–9m shelf breaks & pier pilings; sharpest bites around midday light.';
      } else if (limno.regime === 'autumn_turnover') {
        spawningPhase = 'Autumn Feeding Schools';
        spawningNote = 'Turnover mixes oxygen top-to-bottom, driving active perch schooling.';
        spawnFeedAdj = 10;
      }
    } else if (sp === 'zander') {
      if (allowZanderSpawn && t >= 9.5 && t < 12.0) {
        spawningPhase = 'Pre-Spawn Staging';
        spawningCode = 'prespawn';
        spawningNote = `Water (${t}°C) approaching Zander 12–16°C window; fish stage on clean gravel shelves (4–9m).`;
        spawnFeedAdj = 10;
      } else if (allowZanderSpawn && t >= 12.0 && t <= 16.2) {
        spawningPhase = 'Nesting & Guarding (12–16°C)';
        spawningCode = 'spawning';
        spawningNote = `Male Zander build & guard nests on clean gravel/stone shelves (3–8m). Avoid sharp cold drops; defensive strikes on slow bottom jigs.`;
        spawnFeedAdj = -6;
      } else if (allowZanderSpawn && t > 16.2 && t <= 18.2) {
        spawningPhase = 'Post-Spawn Feeding Surge';
        spawningCode = 'postspawn';
        spawningNote = 'Post-spawn recovery drives aggressive feeding along outside weed corridors and humps.';
        spawnFeedAdj = 14;
      } else if (limno.regime === 'winter') {
        spawningPhase = 'Winter Deep Structure Hold';
        spawningNote = 'Cold winter water holds zander near deep hard-bottom bluffs during day, lifting shallower at dusk/night.';
      } else if (limno.regime === 'autumn_turnover') {
        spawningPhase = 'Autumn Low-Light Hunt';
        spawningNote = 'Cooler mixed water drives strong dusk/night hunting on clean gravel bars.';
        spawnFeedAdj = 12;
      }
    }

    // 2. Weather-History & Barometric Activity Index (0..100%)
    // Grounded in Stoner (2004), cold-front light/temperature cascade & physoclistic/physostomous physiology
    let score = 58;

    // Seasonal metabolic baseline
    if (limno.regime === 'winter') score -= 12;
    else if (limno.regime.includes('turnover')) score += 10;

    // Diurnal window + light sensitivity (including Perch Midday / All-Day Optical & Thermal Shift)
    const perchMidday = isPerch ? computePerchMiddayExtend(limno, light) : { strength: 0, mode: 'standard', drivers: [] };
    if (sp === 'zander') {
      if (light.isTwilight || light.isNight) score += 16;
      else if (light.phase === 'bright') score -= 16;
      else if (light.phase === 'overcast') score += 5;
    } else if (isBigPerch) {
      if (light.isTwilight) {
        score += (perchMidday.mode === 'all_day' || perchMidday.mode === 'midday_peak') ? 13 : 17;
      } else if (light.isNight) {
        score -= 20;
      } else {
        if (light.phase === 'overcast') score += 7;
        if (perchMidday.strength >= 0.36) {
          score += Math.round(perchMidday.strength * 14);
        }
      }
    } else if (isSmallPerch) {
      if (light.isTwilight) {
        score += (perchMidday.mode === 'all_day' || perchMidday.mode === 'midday_peak') ? 11 : 13;
      } else if (light.isNight) {
        score -= 24;
      } else {
        if (light.phase === 'overcast') score += 6;
        if (light.afternoonWarmth > 0.5) score += 4;
        if (perchMidday.strength >= 0.36) {
          score += Math.round(perchMidday.strength * 13);
        }
      }
    } else {
      if (light.isTwilight) score += 13;
      else if (light.isNight) score -= 14;
      else if (limno.regime === 'winter' && light.afternoonWarmth > 0.5) score += 7;
    }

    // Weather History Volatility Penalty (rapid multi-day changes make predators passive)
    const vol = limno.weatherVolatilityScore ?? 25;
    if (vol >= 62) score -= 24;
    else if (vol >= 42) score -= 13;
    else if (vol <= 24) score += 10; // multi-day stability lets fish acclimate & feed

    // Barometric & Frontal Cascade (Stoner 2004; Boyle's Law fractional dP/P amplification on closed swim bladders at altitude)
    const isPhysoclist = isPerch || sp === 'zander';
    const altBoyleScale = Math.max(1.0, Math.min(1.22, limno.pressureNormFactor || 1.0));
    if (limno.frontalState === 'pre_frontal') {
      score += Math.round((isPhysoclist ? 12 : 16) * (isPhysoclist ? altBoyleScale : 1));
    } else if (limno.frontalState === 'post_frontal') {
      score -= Math.round((isPhysoclist ? 22 : 15) * (isPhysoclist ? altBoyleScale : 1));
    }

    // Wind-driven oxygenation & surface light break (8-22 km/h ideal; >32 km/h harsh)
    if (limno.liveWindSpeed >= 7 && limno.liveWindSpeed <= 24) score += 6;
    else if (limno.liveWindSpeed > 32) score -= 8;

    // Live River Inflow Surge (Aragvi/Iori), Rain Runoff & Lunar/Solunar bio-optics
    const inflowSurge = limno.inflowSurge || 0;
    if (inflowSurge >= 0.25) {
      score += isPerch && (limno.runoffIndex || 0) > 0.65 ? -3 : Math.min(6, Math.round(inflowSurge * 5));
    }
    if ((limno.runoffIndex || 0) > 0.72) {
      score += sp === 'zander' ? 4 : isBigPerch ? -6 : isSmallPerch ? -4 : 1;
    } else if ((limno.runoffIndex || 0) > 0.42 && (limno.runoffIndex || 0) <= 0.72) {
      // Moderate turbid stain shields daytime glare and promotes extended perch foraging (Diehl 1988)
      score += sp === 'zander' ? 5 : isPerch ? 3 : 1;
    }
    const lunar = limno.lunar;
    if (lunar) {
      const solBoost = Math.round((lunar.solunarScore || 0) * 5);
      score += solBoost;
      if (light.isNight && sp === 'zander') {
        score += (lunar.nightMoonLux || 0) < 0.06 ? 6 : -3;
      }
    }

    const logCal = computeFieldLogActivityAdjustment(limno, sp, light, fieldLogs);
    score += spawnFeedAdj + logCal.delta;
    score = Math.round(Math.max(12, Math.min(96, score)));

    let activityLabel = 'Moderate / Opportunistic';
    let activityTier = 'moderate';
    if (score >= 70) {
      activityLabel = 'High / Active Feeding Window';
      activityTier = 'high';
    } else if (score <= 38) {
      activityLabel = 'Passive / Post-Frontal Lock';
      activityTier = 'passive';
    } else if (score <= 52) {
      activityLabel = 'Cautious / Selective Bite';
      activityTier = 'cautious';
    }

    // Build weather-history rationale & lure cadence recommendation
    const reasons = [];
    if (vol >= 55) {
      reasons.push(`High 72h weather volatility (${vol}/100, ${limno.pressureOsc72} hPa swings / ${limno.avgDailyTempJump}°C daily temp jumps) — rapid shifts trigger metabolic & behavioral passivity (Stoner 2004).`);
    } else if (vol <= 28) {
      reasons.push(`Stable multi-day weather (${vol}/100 volatility) lets predators settle into predictable patrol routes.`);
    } else {
      reasons.push(`Moderate 72h weather shifts (${vol}/100 volatility, 48h air trend ${limno.airTemp48hDelta > 0 ? '+' : ''}${limno.airTemp48hDelta}°C).`);
    }

    const fmtSign = (v) => (v > 0 ? `+${v}` : `${v}`);

    if (limno.frontalState === 'pre_frontal') {
      reasons.push(`Pre-frontal falling barometer (${fmtSign(limno.pressureDelta12h)} hPa/12h) with ${limno.liveCloud}% cloud lowers underwater glare and stimulates active hunting.`);
    } else if (limno.frontalState === 'post_frontal') {
      const pTxt = limno.pressureDelta12h >= 1.0
        ? `${fmtSign(limno.pressureDelta12h)} hPa/12h`
        : `${fmtSign(limno.pressureDelta24h)} hPa/24h`;
      reasons.push(`Post-frontal rising pressure (${pTxt}) + cooling air (${fmtSign(limno.airTemp48hDelta)}°C/48h) induces cold-front passivity${isPhysoclist ? ' (especially strong in closed-swim-bladder Percids)' : ''}.`);
    } else {
      reasons.push(`Steady barometric trend (${limno.pressureDelta12h > 0 ? '+' : ''}${limno.pressureDelta12h} hPa/12h) at ${light.label}.`);
    }

    if (logCal.matchedCount > 0 && logCal.delta !== 0) {
      reasons.push(`Calibrated by ${logCal.matchedCount} real field log${logCal.matchedCount > 1 ? 's' : ''} (${fmtSign(logCal.delta)}%).`);
    }
    if ((limno.inflowSurge || 0) >= 0.30) {
      if (limno.isCreekFed) {
        reasons.push(`Rain and creek runoff inflow (+${Math.round((limno.inflowSurge || 0) * 100)}%) stirs shoreline bait seams.`);
      } else {
        reasons.push(`Active ${limno.riverAName || 'Aragvi'}/${limno.riverBName || 'Iori'} discharge surge (${limno.aragviM3s} + ${limno.ioriM3s} m³/s) strengthens inflow bait seams.`);
      }
    }
    if ((limno.rain72h || 0) >= 4.0) {
      reasons.push(`${limno.rain72h}mm 72h rainfall adds nearshore runoff stain.`);
    }
    if (lunar && lunar.solunarWindow !== 'Between Transits') {
      reasons.push(`${lunar.solunarWindow} (${lunar.phaseName} ${lunar.illuminationPct}%).`);
    }

    if (isPerch && !light.isNight && perchMidday.mode !== 'standard' && perchMidday.drivers.length > 0) {
      const modePrefix = perchMidday.mode === 'all_day'
        ? 'All-Day Perch Feeding Active'
        : 'Midday Solar-Window Perch Shift';
      reasons.push(`${modePrefix} (${perchMidday.drivers.join(' + ')}): diffused daytime lux & littoral warmth keep perch hunting beyond dawn/dusk.`);
    }

    let cadenceAdvice = '';
    if (score <= 42) {
      if (isSmallPerch) {
        cadenceAdvice = 'Small perch hug piers & weed cover: downsize to 2–4 cm micro-jigs (1–3g), tandem nymph rigs, or slow-lifted dropshot right along pilings and weed edges.';
      } else if (isBigPerch) {
        cadenceAdvice = 'Trophy perch are selective: slow 5–8 cm finesse shads, crayfish/worm dropshot or ned-rigs hopped tightly across hard humps & ledges with 3–5s pauses.';
      } else if (sp === 'zander') {
        cadenceAdvice = 'Fish are passive: downsize plastics (5–8 cm), hug bottom structure/bluffs tightly, and use long 3–6s dead-stick pauses on dropshot or light jigs.';
      } else {
        cadenceAdvice = 'Weather shifts have suppressed chase drive: switch to suspending jerkbaits or neutral-buoyancy swimbaits with 4–8s pauses right on drop edges.';
      }
    } else if (score >= 70) {
      cadenceAdvice = isSmallPerch
        ? 'Active 0–29 cm perch: work 3–5 cm micro-shads, tiny inline spinners & light dropshot quickly along piers and outer weed seams.'
        : 'High activity window: cover water faster with search baits (10–16 cm paddle-tails, spinnerbaits, crankbaits) along windward outside weed edges and inflows.';
    } else {
      cadenceAdvice = isSmallPerch
        ? 'Moderate micro-bite: bounce 2–4 cm creatures or 3–5g jigs steadily around pier pilings, macrophyte pockets & shallow gravel transitions.'
        : 'Moderate retrieve cadence: work medium-paced swimbaits or stepped jigs along contour breaks, pausing briefly near cover transitions.';
    }

    return {
      activityScore: score,
      activityLabel,
      activityTier,
      spawningPhase,
      spawningCode,
      spawningNote,
      perchMidday,
      fieldLogDelta: logCal.delta,
      fieldLogCount: logCal.matchedCount,
      weatherRationale: reasons.join(' '),
      cadenceAdvice
    };
  }

  function evaluateSpeciesCloudField(bath, limno, speciesId, options = {}) {
    const sp = speciesId === 'perch' ? 'big_perch' : speciesId;
    const { cols, rows, inside, depth, shoreDist, slope, weedDensity, weedEdgeScore, reedDensity, hardBottom, pierProximity, inflowWeight, nwCoolingWeight, basinFactor, baseTurbidity, sandyFloor, landmarkM } = bath;
    const isBazaleti = bath.lakeId === 'bazaleti_lake';
    const isShallow = !isBazaleti && (bath.ecoType === 'shallow_vegetated' || (bath.maxDepthCap && bath.maxDepthCap <= 5.5));
    const isAlgeti = bath.lakeId === 'algeti_reservoir';
    const isLisi = bath.lakeId === 'lisi_lake';
    const isTurtle = bath.lakeId === 'turtle_lake';
    const lakeCfg = bath.lakeConfig || {};
    const allowedSp = Array.isArray(lakeCfg.speciesAllowed)
      ? lakeCfg.speciesAllowed
      : ['large_pike', 'small_pike', 'big_perch', 'small_perch', 'zander'];
    const pikeGuildW = Number.isFinite(lakeCfg.pikeGuildWeight)
      ? lakeCfg.pikeGuildWeight
      : (allowedSp.includes('large_pike') ? 1.0 : allowedSp.includes('small_pike') ? 0.25 : 0.0);
    const zanderGuildW = Number.isFinite(lakeCfg.zanderGuildWeight)
      ? lakeCfg.zanderGuildWeight
      : (allowedSp.includes('zander') ? 1.0 : 0.0);
    const hasBigPerchGuild = allowedSp.includes('big_perch');
    const hasSmallPerchGuild = allowedSp.includes('small_perch');

    const total = cols * rows;
    const turbidityField = new Float32Array(total);
    const chlProdBoostArr = new Float32Array(total);
    const logMultArr = new Float32Array(total);
    const fieldLogs = Array.isArray(options.fieldLogs) ? options.fieldLogs : [];
    const windFields = bath.computeWindFields(limno.liveWindSpeed, limno.liveWindDir);
    const light = getLightContext(limno, options.lightOverride);
    const activity = computeActivityAndSpawning(limno, sp, light, fieldLogs);

    // Pre-project field logs to meter coordinates for fast spatial calibration
    const logsM = fieldLogs
      .filter((l) => Number.isFinite(Number(l.lat)) && Number.isFinite(Number(l.lon)))
      .map((l) => {
        const [lx, ly] = bath.toMeters(Number(l.lon), Number(l.lat));
        const lSp = l.speciesId === 'perch' ? 'big_perch' : l.speciesId;
        const spMatch = lSp === sp ? 1.0
          : (((sp === 'large_pike' || sp === 'small_pike') && (lSp === 'large_pike' || lSp === 'small_pike')) ||
             ((sp === 'big_perch' || sp === 'small_perch') && (lSp === 'big_perch' || lSp === 'small_perch'))) ? 0.55 : 0.2;
        const hrMatch = hourInLogRange(light.hr ?? 12, Number(l.startHour ?? 6), Number(l.endHour ?? 19)) ? 1.0 : 0.35;
        return {
          ...l,
          lx,
          ly,
          spMatch,
          hrMatch,
          obsTurb: CLARITY_VALUE_MAP[l.clarityLevel] ?? null,
          actVal: Math.max(1, Math.min(5, Number(l.activityLevel ?? 3)))
        };
      });

    // Wind, pressure, river surge, rain runoff, light & predator weed-ambush modifiers
    const windActive = clamp01(limno.liveWindSpeed / 22);
    const harshWind = clamp01((limno.liveWindSpeed - 22) / 18);
    const brightSun = clamp01((light.surfaceLux - 0.42) / 0.45);
    const twilightAmbush = light.isTwilight ? 1.0 : clamp01(light.lowLightScore * 0.75);
    const inflowSurge = limno.inflowSurge || 0;
    const runoffIndex = limno.runoffIndex || 0;
    const sat = options.sentinel2 && options.sentinel2.hasRaster ? options.sentinel2 : null;
    const waveResuspArr = windFields.waveResuspension || null;

    function sampleSentinelAt(c, r) {
      if (!sat) return null;
      const [mx, my] = bath.cellToMeters(c, r);
      const [lon, lat] = bath.toLonLat(mx, my);
      if (lon < sat.minLon || lon > sat.maxLon || lat < sat.minLat || lat > sat.maxLat) return null;
      const sc = Math.min(sat.cols - 1, Math.max(0, Math.round(((lon - sat.minLon) / (sat.maxLon - sat.minLon)) * (sat.cols - 1))));
      const sr = Math.min(sat.rows - 1, Math.max(0, Math.round(((sat.maxLat - lat) / (sat.maxLat - sat.minLat)) * (sat.rows - 1))));
      const sIdx = sr * sat.cols + sc;
      if (sat.ndtiGrid[sIdx] == null) return null;
      return { ndti: sat.ndtiGrid[sIdx], ndci: sat.ndciGrid[sIdx] ?? 0.2 };
    }

    // Pass 1: Precompute lake-wide turbidity, Sentinel-2 productivity & spatial field-log calibration
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (!inside[i]) continue;
        const sd = shoreDist[i];
        const infBase = inflowWeight[i];
        const inf = Math.min(1.4, infBase * (1 + inflowSurge * 0.65));
        const windw = windFields.windward[i];
        const sandy = sandyFloor ? sandyFloor[i] : 0;
        const baseTurb = baseTurbidity ? baseTurbidity[i] : 0.18;
        const waveResusp = waveResuspArr ? waveResuspArr[i] : 0;
        const nearShoreRunoff = Math.exp(-sd / 155) * runoffIndex * 0.36;
        const inflowMud = inf * inflowSurge * 0.22;
        let turb = clamp01(baseTurb + waveResusp * (0.24 + sandy * 0.24) + windw * windActive * (0.09 + sandy * 0.10) + nearShoreRunoff + inflowMud);
        let chlProdBoost = 1.0;
        const satSample = sampleSentinelAt(c, r);
        if (satSample) {
          turb = clamp01(turb * 0.58 + satSample.ndti * 0.42);
          chlProdBoost = 1.0 + Math.max(0, satSample.ndci - 0.18) * 0.18;
        }
        let logSpatialMult = 1.0;
        if (logsM.length > 0) {
          const [cxM, cyM] = bath.cellToMeters(c, r);
          for (let k = 0; k < logsM.length; k++) {
            const lm = logsM[k];
            const dLog = Math.hypot(cxM - lm.lx, cyM - lm.ly);
            if (dLog < 650) {
              const wSpat = Math.exp(-0.5 * Math.pow(dLog / 240, 2));
              if (lm.obsTurb !== null) {
                const cBlend = Math.min(0.75, wSpat * 0.72);
                turb = clamp01(turb * (1 - cBlend) + lm.obsTurb * cBlend);
              }
              const actBias = (lm.actVal - 3) * 0.17 * wSpat * lm.spMatch * lm.hrMatch;
              logSpatialMult *= Math.max(0.55, 1 + actBias);
            }
          }
        }
        turbidityField[i] = turb;
        chlProdBoostArr[i] = chlProdBoost;
        logMultArr[i] = logSpatialMult;
      }
    }

    function computeBaseSuitability(targetSp, targetAct) {
      const outRaw = new Float32Array(total);
      const isTargetPassive = targetAct.activityScore <= 44;
      const targetPressMod = limno.pressureDelta12h < -1.2 ? 1.08 : isTargetPassive ? 0.90 : 1.0;
      const isTgtBigPerch = targetSp === 'big_perch';
      const isTgtSmallPerch = targetSp === 'small_perch';
      const optLimit = isTgtBigPerch ? 10.5 : isTgtSmallPerch ? 6.8 : targetSp === 'zander' ? 11.5 : 8.5;
      const targetMidExt = (isTgtBigPerch || isTgtSmallPerch)
        ? (targetAct.perchMidday || computePerchMiddayExtend(limno, light))
        : { strength: 0, mode: 'standard', drivers: [] };
      const perchDayActivityPush = !light.isNight && targetMidExt.strength >= 0.42
        ? Math.min(0.86, Math.max(light.lowLightScore, 0.46 + targetMidExt.strength * 0.44))
        : light.lowLightScore;

      for (let i = 0; i < total; i++) {
        if (!inside[i]) continue;
        const d = depth[i];
        const sd = shoreDist[i];
        const sl = slope[i];
        const wd = weedDensity[i];
        const we = weedEdgeScore[i];
        const hb = hardBottom[i];
        const pier = pierProximity ? pierProximity[i] : 0;
        const infBase = inflowWeight[i];
        const inf = Math.min(1.4, infBase * (1 + inflowSurge * 0.65));
        const nwc = nwCoolingWeight[i];
        const windw = windFields.windward[i];
        const leew = windFields.leeward[i];
        const bFac = basinFactor[i];
        const sandy = sandyFloor ? sandyFloor[i] : 0;
        const turb = turbidityField[i];
        const kd = 0.12 + 0.50 * turb;
        const cellLux = light.surfaceLux * Math.exp(-kd * Math.min(d, optLimit));
        const colBottom = limno.getColumnAt(d, inf, nwc);
        const reed = reedDensity ? reedDensity[i] : 0;
        const weedShadeInterior = Math.max(wd * (1 - we * 0.40), reed * 0.85);
        const coverPocketScore = brightSun * weedShadeInterior * 0.85 + twilightAmbush * we * 0.95;
        let score = 0;

        if (targetSp === 'large_pike') {
          if (isShallow) {
            const stagnantReedPenalty = (limno.regime === 'summer_shallow' && reed > 0.50 && d < 1.35) ? 0.42 : 1.0;
            const targetZ = light.isTwilight ? (isTurtle ? 2.1 : 2.3) : light.isNight ? (isTurtle ? 2.6 : 2.9) : (isTurtle ? 2.8 : 3.1);
            const depthBand = gauss(d, targetZ, isTurtle ? 0.95 : 1.15);
            const middayShadeHide = brightSun * (0.24 * wd * (1 - reed * 0.4));
            const ecotone = 0.34 + (0.48 + 0.28 * twilightAmbush) * we + middayShadeHide + 0.26 * hb + 0.22 * sl + 0.28 * inf + 0.16 * windw * windActive;
            score = depthBand * ecotone * stagnantReedPenalty;
          } else if (isBazaleti) {
            const stagnantReedPenalty = (limno.regime === 'summer_shallow' && reed > 0.55 && d < 1.4) ? 0.45 : 1.0;
            const targetZ = light.isTwilight ? 2.6 : light.isNight ? 3.8 : 3.6;
            const depthBand = gauss(d, targetZ, 1.45);
            const ecotone = 0.34 + (0.50 + 0.28 * twilightAmbush) * we + brightSun * 0.22 * wd + 0.24 * sl + 0.24 * hb + 0.16 * windw * windActive;
            score = depthBand * ecotone * stagnantReedPenalty;
          } else if (limno.regime === 'summer_stratified') {
            const zOpt = limno.thermoclineDepth || 10.5;
            const evalZ = Math.min(d, zOpt);
            const colPref = limno.getColumnAt(evalZ, inf, nwc);
            const tempSuit = gauss(colPref.temp, 17.8, 2.3);
            const doSuit = colPref.do < 2.2 ? 0.05 : colPref.do < 3.2 ? 0.45 : 1.0;
            const weedCoveAttack = (light.isTwilight || light.lowLightScore >= 0.65)
              ? gauss(d, 5.8, 2.6) * (0.38 + 0.65 * we + 0.25 * wd) * 0.68
              : gauss(d, 7.2, 2.4) * (0.30 + 0.48 * we * sl + 0.22 * wd) * 0.42;
            const depthBand = d < 5.5 ? gauss(d, 8.5, 2.5) * 0.35 : (gauss(d, zOpt + 1.5, 4.8) * 0.72 + gauss(d, 14, 7.5) * 0.28);
            const structureBoost = 0.48 + 0.32 * sl + 0.22 * windw * windActive + 0.28 * inf + 0.24 * we;
            score = Math.max(tempSuit * doSuit * depthBand * structureBoost, weedCoveAttack * structureBoost);
          } else if (limno.regime === 'spring_turnover' || limno.regime === 'autumn_turnover') {
            const targetZ = light.isTwilight ? 4.0 : light.isNight ? 7.2 : 5.4;
            const depthBand = gauss(d, targetZ, 3.0);
            const windShift = windActive * 0.32 * windw;
            const weedHideOrEdge = brightSun * 0.28 * weedShadeInterior + (0.32 + 0.34 * twilightAmbush) * we;
            const structure = 0.38 + weedHideOrEdge + 0.26 * sl + 0.25 * inf + windShift;
            score = depthBand * structure;
          } else {
            const targetZ = light.isTwilight ? 9.2 : light.isNight ? 15.0 : 12.8 - light.afternoonWarmth * 1.9;
            const afternoonSunCoves = light.afternoonWarmth * (1 - bFac * 0.25) * gauss(d, 6.8, 3.2) * (0.28 + 0.52 * Math.max(we, wd * 0.75)) * 0.45;
            const depthBand = gauss(d, targetZ, 4.0);
            const structure = 0.42 + 0.36 * sl + 0.22 * hb + (light.isTwilight ? 0.34 * we : 0.14 * we) + 0.20 * inf + 0.18 * leew * harshWind + afternoonSunCoves;
            score = depthBand * structure;
          }
        } else if (targetSp === 'small_pike') {
          if (isShallow || isBazaleti) {
            const summerDOGuard = ((limno.regime === 'summer_shallow' || limno.regime === 'summer_stratified') && d < 0.9 && reed > 0.65) ? 0.55 : 1.0;
            const targetZ = isBazaleti
              ? (light.isTwilight ? 1.8 : light.isNight ? 2.6 : 2.3)
              : (light.isTwilight ? 1.4 : light.isNight ? 2.1 : 1.7);
            const depthBand = gauss(d, targetZ, isBazaleti ? 1.05 : 0.85);
            const vegCover = 0.26 + (0.44 + 0.30 * brightSun) * weedShadeInterior + (0.38 + 0.30 * twilightAmbush) * we + 0.22 * inf + 0.16 * hb + 0.14 * pier;
            score = depthBand * vegCover * summerDOGuard;
          } else if (limno.regime === 'summer_stratified') {
            const targetZ = light.isTwilight ? 5.6 : light.isNight ? 9.5 : 8.0;
            const depthBand = gauss(d, targetZ, 3.1);
            const coverScore = 0.24 + (0.50 + 0.34 * twilightAmbush) * we + (0.24 + 0.32 * brightSun) * weedShadeInterior + 0.26 * sl + 0.24 * inf;
            const colPref = limno.getColumnAt(Math.min(d, 9.5), inf, nwc);
            const tempGuard = colPref.temp > 23.5 ? 0.55 : 1.0;
            score = depthBand * coverScore * tempGuard;
          } else if (limno.regime === 'spring_turnover' || limno.regime === 'autumn_turnover') {
            const targetZ = light.isTwilight ? 3.0 : light.isNight ? 5.8 : 4.2;
            const depthBand = gauss(d, targetZ, 2.3);
            const coverScore = 0.32 + (0.48 + 0.34 * twilightAmbush) * we + (0.28 + 0.36 * brightSun) * weedShadeInterior + 0.25 * inf + 0.22 * windw * windActive;
            score = depthBand * coverScore;
          } else {
            const afternoonWeedBoost = light.afternoonWarmth * 0.36 * (0.4 + 0.6 * Math.max(we, wd));
            const targetZ = light.isTwilight ? 6.2 : light.isNight ? 10.2 : 8.0 - light.afternoonWarmth * 1.6;
            const depthBand = gauss(d, targetZ, 2.9);
            const coverScore = 0.34 + (0.34 + 0.30 * twilightAmbush) * we + (0.14 + 0.22 * brightSun) * wd + 0.32 * sl + 0.26 * leew * (0.4 + 0.6 * harshWind) + 0.18 * inf + afternoonWeedBoost;
            score = depthBand * coverScore;
          }
        } else if (isTgtBigPerch) {
          // 30+ cm Piscivorous Perch (guild displacement from Pike/Zander applied dynamically in Pass 2)
          if (isShallow) {
            const stemExclusion = 1.0 - Math.max(0, reed - 0.55) * 0.62;
            const twilightMargin = gauss(d, 2.1, 0.78) * (0.36 + 0.54 * we + 0.34 * hb + 0.36 * pier + 0.22 * inf);
            const openBowl = gauss(d, isTurtle ? 2.9 : 3.2, 0.92) * (0.42 + 0.52 * hb + 0.32 * sl + 0.26 * we + 0.24 * pier);
            const tWeight = light.isTwilight ? 0.78 : light.isNight ? 0.18 : perchDayActivityPush * 0.68;
            score = (tWeight * twilightMargin + (1 - tWeight * 0.65) * openBowl) * stemExclusion * (1 + 0.22 * windw * windActive);
          } else if (isBazaleti) {
            const stemExclusion = 1.0 - Math.max(0, reed - 0.52) * 0.58;
            const outerReedDrop = gauss(d, 3.0, 1.15) * (0.35 + 0.58 * we + 0.38 * hb + 0.42 * pier + 0.22 * coverPocketScore);
            const centralBowlDrop = gauss(d, limno.regime === 'winter' ? 5.6 : 4.9, 1.45) * (0.34 + 0.56 * hb + 0.38 * sl + 0.22 * pier);
            const tWeight = light.isTwilight ? 0.86 : light.isNight ? 0.22 : perchDayActivityPush * 0.72;
            score = (tWeight * outerReedDrop + (1 - tWeight * 0.66) * centralBowlDrop) * stemExclusion * (1 + 0.24 * windw * windActive);
          } else if (isAlgeti) {
            const shallowPoint = gauss(d, 5.4, 2.6) * (0.34 + 0.50 * hb + 0.48 * we + 0.22 * coverPocketScore + 0.36 * sl + 0.30 * inf);
            const deepPoint = gauss(d, 11.6, 3.6) * (0.34 + 0.62 * hb + 0.40 * sl + 0.16 * we);
            const tWeight = light.isTwilight ? 0.88 : light.isNight ? 0.20 : perchDayActivityPush * 0.76;
            score = (tWeight * shallowPoint + (1 - tWeight * 0.68) * deepPoint) * (1 + 0.24 * windw * windActive);
          } else if (limno.regime === 'winter') {
            const twilightWall = gauss(d, 7.2, 2.5) * (0.30 + 0.64 * we + 0.25 * inf);
            const deepHumps = gauss(d, 12.2, 3.4) * (0.32 + 0.58 * hb + 0.38 * sl + 0.20 * leew * harshWind);
            const tWeight = light.isTwilight ? 0.75 : light.isNight ? 0.12 : Math.max(0.24, perchDayActivityPush * 0.68);
            score = tWeight * twilightWall + (1 - tWeight * 0.65) * deepHumps;
          } else {
            const shallowWeedWall = gauss(d, 4.8, 2.1) * (0.34 + 0.74 * we + 0.20 * coverPocketScore + 0.26 * inf);
            const middayHumps = gauss(d, 9.8, 2.6) * (0.32 + 0.60 * hb + 0.36 * sl + 0.18 * we);
            const activeWall = light.isTwilight ? 0.96 : light.isNight ? 0.25 : perchDayActivityPush * 0.80;
            score = (activeWall * shallowWeedWall + (1 - activeWall * 0.72) * middayHumps) * (1 + 0.24 * windw * windActive);
          }
        } else if (isTgtSmallPerch) {
          // 0-29 cm Perch: favor littoral pier pilings, shallower weedbeds, reed fringes & sheltered coves
          if (isShallow) {
            const pierRefuge = 0.28 + 0.62 * pier + 0.48 * Math.max(we, wd * 0.8) + 0.22 * reed * 0.7 + 0.28 * hb + 0.22 * inf;
            const targetZ = light.isTwilight ? 1.5 : light.isNight ? 2.1 : (targetMidExt.strength >= 0.45 ? 1.7 : 2.0);
            const depthBand = gauss(d, targetZ, 0.85);
            score = depthBand * pierRefuge * (1 + 0.16 * windw * windActive);
          } else if (isBazaleti) {
            const pierShelf = gauss(d, 2.1, 1.05) * (0.30 + 0.68 * pier + 0.50 * Math.max(we, wd * 0.82) + 0.24 * hb);
            const midShelf = gauss(d, 3.5, 1.25) * (0.28 + 0.44 * we + 0.38 * hb + 0.34 * pier);
            const tWeight = light.isTwilight ? 0.82 : perchDayActivityPush * 0.68;
            score = (tWeight * pierShelf + (1 - tWeight * 0.58) * midShelf) * (1 + 0.18 * windw * windActive);
          } else if (isAlgeti) {
            const shallowCove = gauss(d, 3.2, 1.9) * (0.30 + 0.56 * we + 0.48 * wd + 0.34 * hb + 0.30 * inf);
            const ledgeHold = gauss(d, 6.8, 2.6) * (0.28 + 0.50 * hb + 0.34 * sl + 0.26 * we);
            const tWeight = light.isTwilight ? 0.82 : perchDayActivityPush * 0.72;
            score = (tWeight * shallowCove + (1 - tWeight * 0.6) * ledgeHold) * (1 + 0.18 * windw * windActive);
          } else {
            const shallowCov = gauss(d, limno.regime === 'winter' ? 5.2 : 3.2, 1.8) * (0.32 + 0.64 * we + 0.46 * wd + 0.22 * coverPocketScore + 0.26 * inf);
            const midDrop = gauss(d, limno.regime === 'winter' ? 8.2 : 6.4, 2.3) * (0.30 + 0.50 * hb + 0.34 * sl + 0.24 * we);
            const tWeight = light.isTwilight ? 0.88 : light.isNight ? 0.24 : perchDayActivityPush * 0.74;
            score = (tWeight * shallowCov + (1 - tWeight * 0.62) * midDrop) * (1 + 0.18 * windw * windActive);
          }
        } else if (targetSp === 'zander') {
          const weedPenalty = 1.0 - wd * 0.90;
          const cleanOutsideCorridor = isAlgeti
            ? Math.exp(-0.5 * Math.pow((sd - 42) / 22, 2))
            : Math.exp(-0.5 * Math.pow((sd - 66) / 18, 2));
          const localDimness = Math.max(light.lowLightScore, clamp01((turb - 0.30) / 0.45));
          const outsideWeedPerimeterAmbush = we * (1 - wd * 0.58) * (0.42 + 0.58 * hb) * localDimness * 0.46;
          const targetZ = isAlgeti
            ? (limno.regime === 'winter' ? (15.5 - localDimness * 6.0) : (limno.regime === 'summer_stratified' ? (13.8 - localDimness * 5.8) : (11.0 - localDimness * 5.2)))
            : (limno.regime === 'winter' ? (13.8 - localDimness * 5.2) : (limno.regime === 'summer_stratified' ? (12.8 - localDimness * 5.6) : (10.2 - localDimness * 4.8)));
          const depthBand = gauss(d, targetZ, isAlgeti ? 4.4 : 3.6);
          const doGuard = colBottom.do < 2.3 ? 0.12 : colBottom.do < 3.4 ? 0.55 : 1.0;
          const windTurbidityBoost = 1 + 0.35 * windw * (0.35 + 0.65 * windActive);
          const lowLightCorridorBoost = 0.28 + localDimness * 0.35;
          const struct = 0.22 + 0.48 * Math.max(hb, sandy * 0.65) + 0.36 * sl + lowLightCorridorBoost * cleanOutsideCorridor + outsideWeedPerimeterAmbush + (isAlgeti ? 0.30 : 0.20) * inf;
          score = depthBand * weedPenalty * doGuard * struct * windTurbidityBoost;
        }

        // Spawning & passive cold-front adjustments to spatial probability
        if (targetAct.spawningCode === 'spawning') {
          if (targetSp === 'large_pike' || targetSp === 'small_pike') {
            const spawnZone = gauss(d, 2.8, 1.8) * (0.4 + 0.6 * wd + 0.35 * we + 0.3 * leew);
            score = score * 0.35 + spawnZone * 0.85;
          } else if (isTgtBigPerch) {
            const spawnZone = gauss(d, isShallow ? 2.4 : 4.2, 1.9) * (0.35 + 0.65 * wd + 0.42 * we + 0.25 * pier);
            score = score * 0.40 + spawnZone * 0.75;
          } else if (isTgtSmallPerch) {
            const spawnZone = gauss(d, isShallow ? 1.8 : 2.9, 1.5) * (0.35 + 0.62 * wd + 0.42 * we + 0.35 * pier);
            score = score * 0.42 + spawnZone * 0.72;
          } else if (targetSp === 'zander') {
            const spawnZone = gauss(d, 5.2, 2.4) * (1 - wd * 0.85) * (0.35 + 0.75 * hb);
            score = score * 0.45 + spawnZone * 0.7;
          }
        } else if (isTargetPassive) {
          const shelterFactor = targetSp === 'zander'
            ? Math.max(sl, hb * 0.85, sandy * 0.75)
            : isTgtSmallPerch
              ? Math.max(pier, wd * 0.8, sl)
              : Math.max(sl, hb * 0.85, pier * 0.7);
          score *= (0.72 + 0.48 * shelterFactor);
        }

        // Optical Light Intensity & Water Clarity Ecology (Bergman 1988, Diehl 1988, Pike/Zander studies)
        if (isTgtBigPerch || isTgtSmallPerch) {
          const clarityFactor = Math.max(isTgtSmallPerch ? 0.30 : 0.24, 1.0 - Math.max(0, turb - 0.28) * (isTgtSmallPerch ? 0.76 : 0.88));
          const luxFactor = light.isNight
            ? 0.55
            : (0.45 + 0.72 * clamp01(cellLux / 0.45));
          score *= clarityFactor * luxFactor;
        } else if (targetSp === 'zander') {
          const glarePenalty = cellLux > 0.38 ? Math.max(0.38, 1.0 - (cellLux - 0.38) * 1.15) : 1.0;
          const fogAdvantage = 1.0 + Math.min(0.68, turb * 0.72) * (light.surfaceLux >= 0.35 ? 1.25 : 0.60);
          const sandyFogBoost = (sandy > 0.30 && light.surfaceLux >= 0.30) ? (1.0 + sandy * 0.48) : 1.0;
          score *= glarePenalty * fogAdvantage * sandyFogBoost;
        } else {
          const neutralSweetSpot = 0.85 + 0.32 * gauss(cellLux, 0.28, 0.22);
          const fogAmbush = turb > 0.78 ? 0.86 : (turb >= 0.32 ? 1.0 + (0.68 - Math.abs(turb - 0.48)) * 0.22 : 1.0);
          score *= neutralSweetSpot * fogAmbush;
        }

        outRaw[i] = clamp01(score * targetPressMod * chlProdBoostArr[i] * logMultArr[i]);
      }
      return outRaw;
    }

    function normalizeSoftField(arr) {
      let pk = 0.001;
      for (let i = 0; i < total; i++) {
        if (arr[i] > pk) pk = arr[i];
      }
      const norm = new Float32Array(total);
      const inv = 1 / Math.max(0.28, pk);
      for (let i = 0; i < total; i++) {
        if (inside[i]) norm[i] = clamp01(arr[i] * inv);
      }
      return norm;
    }

    const raw = computeBaseSuitability(sp, activity);

    // Pass 2: Live Inter-Species Predation & Spatial Displacement Layer
    // Grounded in Schulze et al. (2006), Persson & Eklov (1995), Eklov (1997), Skov & Koed (2004)
    const needPikeGuild = pikeGuildW > 0.02 && (sp === 'small_perch' || sp === 'big_perch' || sp === 'zander' || (sp === 'small_pike' && allowedSp.includes('large_pike')));
    const needZanderGuild = zanderGuildW > 0.02 && (sp === 'small_perch' || sp === 'big_perch');
    const needBigPerchGuild = hasBigPerchGuild && sp === 'small_perch';
    const needSmallPerchForage = hasSmallPerchGuild && (sp === 'big_perch' || sp === 'zander' || sp === 'large_pike');

    const pikeThreatNorm = needPikeGuild
      ? (() => {
          const hasLarge = allowedSp.includes('large_pike');
          const hasSmall = allowedSp.includes('small_pike');
          if (sp === 'small_pike' && hasLarge) {
            return normalizeSoftField(computeBaseSuitability('large_pike', computeActivityAndSpawning(limno, 'large_pike', light, fieldLogs)));
          }
          const lp = hasLarge ? normalizeSoftField(computeBaseSuitability('large_pike', computeActivityAndSpawning(limno, 'large_pike', light, fieldLogs))) : null;
          const smP = hasSmall ? normalizeSoftField(computeBaseSuitability('small_pike', computeActivityAndSpawning(limno, 'small_pike', light, fieldLogs))) : null;
          const comb = new Float32Array(total);
          for (let i = 0; i < total; i++) {
            comb[i] = Math.max(lp ? lp[i] : 0, smP ? smP[i] * 0.72 : 0);
          }
          return comb;
        })()
      : null;

    const zanderThreatNorm = needZanderGuild
      ? normalizeSoftField(computeBaseSuitability('zander', computeActivityAndSpawning(limno, 'zander', light, fieldLogs)))
      : null;

    const bigPerchThreatNorm = needBigPerchGuild
      ? normalizeSoftField(computeBaseSuitability('big_perch', computeActivityAndSpawning(limno, 'big_perch', light, fieldLogs)))
      : null;

    const smallPerchForageNorm = needSmallPerchForage
      ? normalizeSoftField(computeBaseSuitability('small_perch', computeActivityAndSpawning(limno, 'small_perch', light, fieldLogs)))
      : null;

    for (let i = 0; i < total; i++) {
      if (!inside[i]) continue;
      const wd = weedDensity[i];
      const reed = reedDensity ? reedDensity[i] : 0;
      const pier = pierProximity ? pierProximity[i] : 0;
      const turb = turbidityField[i];
      let gMult = 1.0;

      if (sp === 'small_perch') {
        if (pikeThreatNorm && pikeGuildW > 0.02) {
          const refuge = Math.max(pier, reed * 0.65);
          gMult *= (1.0 - 0.50 * pikeGuildW * pikeThreatNorm[i] * (1.0 - refuge * 0.42));
        }
        if (zanderThreatNorm && zanderGuildW > 0.02) {
          gMult *= (1.0 - 0.56 * zanderGuildW * zanderThreatNorm[i] * (1.0 - Math.min(0.45, wd * 0.45) - pier * 0.35));
        }
        if (bigPerchThreatNorm) {
          const coverRefuge = Math.max(reed * 0.75, wd * 0.65, pier * 0.85);
          gMult *= (1.0 - 0.36 * bigPerchThreatNorm[i] * (1.0 - coverRefuge * 0.62));
        }
      } else if (sp === 'big_perch') {
        if (smallPerchForageNorm) {
          gMult *= (1.0 + 0.24 * smallPerchForageNorm[i] * (1.0 - reed * 0.55));
        }
        if (zanderThreatNorm && zanderGuildW > 0.02) {
          gMult *= (1.0 - 0.42 * zanderGuildW * zanderThreatNorm[i] * (0.40 + 0.60 * turb));
        }
        if (pikeThreatNorm && pikeGuildW > 0.02) {
          gMult *= (1.0 - 0.40 * pikeGuildW * pikeThreatNorm[i] * Math.max(wd, reed * 0.85));
        }
      } else if (sp === 'small_pike') {
        if (pikeThreatNorm && allowedSp.includes('large_pike') && pikeGuildW > 0.05) {
          gMult *= (1.0 - 0.46 * pikeGuildW * pikeThreatNorm[i] * (1.0 - Math.max(wd, reed) * 0.72));
        }
      } else if (sp === 'zander') {
        if (pikeThreatNorm && pikeGuildW > 0.02) {
          gMult *= (1.0 - 0.38 * pikeGuildW * pikeThreatNorm[i] * Math.max(wd, reed * 0.90));
        }
        if (smallPerchForageNorm) {
          gMult *= (1.0 + 0.16 * smallPerchForageNorm[i] * (1.0 - wd * 0.75));
        }
      } else if (sp === 'large_pike') {
        if (smallPerchForageNorm) {
          gMult *= (1.0 + 0.14 * smallPerchForageNorm[i]);
        }
      }
      raw[i] = clamp01(raw[i] * Math.max(0.18, gMult));
    }

    // Optimal depth target readout & Intraguild Predation note for HUD
    let targetDepthLabel = '';
    let keyDriverNote = '';
    let guildNote = '';

    if (isTurtle) {
      guildNote = sp === 'big_perch'
        ? 'No Pike or Zander predator suppression here (Turtle Lake): 30+ cm Perch roam open bowls and weed edges freely (Persson & Eklöv 1995).'
        : 'Zero Pike fear (Turtle Lake): only 30+ cm Perch predation nudges 0–29 cm Perch toward wooden piers & macrophyte cover.';
    } else if (isLisi) {
      guildNote = sp === 'big_perch'
        ? 'Sparse remnant Pike guild & zero Zander suppression (Lisi Lake): 30+ cm Perch dominate open 2.2–3.8m basins, with mild ambush avoidance near dense reeds.'
        : sp === 'small_perch'
          ? 'Sparse remnant Pike + 30+ cm Perch pressure (Lisi Lake): Small Perch stay close to piers, shallow reed pockets & weed edges.'
          : sp === 'small_pike'
            ? 'Scarce remnant Pike population (Lisi Lake): 45–65 cm Pike hold inside NE weed crescents, SW reed bays & the West creek inflow.'
            : 'Scarce surviving trophy Pike (Lisi Lake): isolated 75+ cm Pike ambush along the deepest 2.4–3.8m reedbed drop-offs & bowl margins.';
    } else if (isAlgeti) {
      guildNote = sp === 'big_perch'
        ? 'Zero Pike, active Zander guild (Algeti): Zander displace 30+ cm Perch from murky corridors onto bright rocky points & creek shelves (Schulze et al. 2006).'
        : sp === 'small_perch'
          ? 'Zander & 30+ cm Perch pressure (Algeti): 0–29 cm Perch hug flooded shallow NAPR brush & shoreline pockets.'
          : 'Apex corridor predator (Algeti, 0 Pike): Zander command murky canyon walls & western inflow flats, shadowing Perch shoals.';
    } else if (isBazaleti) {
      guildNote = sp === 'big_perch'
        ? 'Light Small-Pike presence only, zero Zander (Bazaleti 879m): 30+ cm Perch hunt outer west reed drops & East resort piers.'
        : sp === 'small_perch'
          ? 'Low Pike pressure (Bazaleti): Small Perch stack tightly around East resort wooden piers & SW shallow macrophyte cover.'
          : 'Scarce plateau Pike guild (Bazaleti): Small Pike hold in West/NW emergent reeds without large-pike cannibalism.';
    } else {
      guildNote = sp === 'big_perch'
        ? 'Full 3-species guild: Pike guard weeds & Zander dominate murky corridors, compressing 30+ cm Perch onto clear outside weed edges & offshore humps.'
        : sp === 'small_perch'
          ? 'Tri-predator pressure (Pike + Zander + 30+ cm Perch): 0–29 cm Perch compress into sheltered coves & shallow structural pockets (Schulze et al. 2006).'
          : sp === 'small_pike'
            ? 'Cannibalism squeeze active (Skov & Koed 2004): 45–65 cm Pike shelter inside 15–50m weed pockets away from trophy Pike ambush lanes.'
            : sp === 'zander'
              ? 'Apex pelagic/corridor predator: avoids heavy Pike weedbeds while shadowing juvenile Perch along clean outer contours.'
              : 'Apex littoral ambush predator: commands 40–50m outside weed edges & thermocline drops, squeezing Small Pike & Perch out of ambush zones.';
    }

    // Build species-specific status notes (adapted to shallow vegetated, Bazaleti plateau & deep canyon/basin ecology)
    if (isShallow) {
      const reedTxt = isLisi ? 'OSM reedbed ecotone & open bowl' : 'Mtatsminda shaded drop & pier pilings';
      if (sp === 'large_pike') {
        targetDepthLabel = light.isTwilight ? '1.4–2.9 m (Reed Edge)' : `2.2–${bath.maxDepthCap || 3.8} m (Ecotone / Bowl)`;
        keyDriverNote = `Eklöv (1997) shallow vegetated model (~${limno.estSurfTemp}°C): large pike ambush along the ${reedTxt}, avoiding warm shallow dead-reed pockets.`;
      } else if (sp === 'small_pike') {
        targetDepthLabel = '0.8–2.4 m (Reeds & Macrophytes)';
        keyDriverNote = `Skov & Koed (2004): 45–65cm pike hold inside emergent reed margins & submerged weed gaps (0.8–2.4m) to ambush prey and avoid larger pike.`;
      } else if (sp === 'big_perch') {
        targetDepthLabel = light.isTwilight ? '1.6–2.9 m (Weed / Pier Drop)' : `2.2–${bath.maxDepthCap || 3.6} m (Open Bowl / Piers)`;
        keyDriverNote = `Persson & Eklöv (1995): ${isTurtle ? 'liberated from Pike on Turtle' : 'facing only sparse Pike competition on Lisi'}, 30+ cm Perch patrol open bowls, gravel shelves & pier drops.`;
      } else {
        targetDepthLabel = light.isTwilight ? '1.1–2.4 m (Piers / Reed Fringe)' : `1.5–${Math.min(3.2, bath.maxDepthCap || 3.2)} m (Cover / Piers)`;
        keyDriverNote = `Persson & Eklöv (1995): 0–29 cm Perch hug wooden piers, submerged weeds & shallow fringes away from hunting 30+ cm Perch.`;
      }
    } else if (isBazaleti) {
      if (sp === 'big_perch') {
        targetDepthLabel = light.lowLightScore >= 0.65 ? '2.0–4.2 m (West Reed Drop / Piers)' : '3.8–6.6 m (Central Bowl / East Drop)';
        keyDriverNote = `Bazaleti 879m plateau (~${limno.estSurfTemp}°C): 30+ cm Perch hunt West/NW reed ecotones & East piers at low light, sliding to the 4–6.6m gravel bowl by midday.`;
      } else if (sp === 'small_perch') {
        targetDepthLabel = light.isTwilight ? '1.2–2.8 m (East Piers / SW Shelf)' : '1.8–4.0 m (Pier Pilings / Weed Fringe)';
        keyDriverNote = `Bazaleti refuge guild (~${limno.estSurfTemp}°C): 0–29 cm Perch concentrate around East resort piers & SW macrophyte edges.`;
      } else {
        targetDepthLabel = light.isTwilight ? '1.2–2.9 m (West Reed Ecotone)' : '1.8–3.8 m (Reed Gaps / SW Shelf)';
        keyDriverNote = `Skov & Koed (2004): Bazaleti’s sparse sub-adult pike hold along West/NW emergent reeds & SW macrophyte shelves.`;
      }
    } else if (sp === 'large_pike') {
      if (limno.regime === 'summer_stratified') {
        const z = limno.thermoclineDepth || 10.5;
        targetDepthLabel = light.isTwilight
          ? `${Math.max(5, Math.round(z - 4))}–${Math.round(z + 2)} m (Twilight / Thermo)`
          : `${Math.max(6, Math.round(z - 2))}–${Math.round(z + 3)} m (Thermocline)`;
        keyDriverNote = `Oxythermal squeeze active: large pike suspend in 16–20°C band near ${z}m above <3 mg/L bottom DO.`;
      } else if (limno.regime.includes('turnover')) {
        targetDepthLabel = light.isTwilight ? '2–7 m (Dawn/Dusk Edge)' : '3–9 m (Points & Weed Edge)';
        keyDriverNote = `Turnover (~${limno.estSurfTemp}°C) equalized DO; trophy pike roam shallow points, inflows & 40–50m outside weed wall.`;
      } else {
        targetDepthLabel = light.isTwilight ? '7.5–13 m (Twilight Drop)' : '10–17 m (Drop-Off Bases)';
        keyDriverNote = `Winter wind-mixed (~${limno.estSurfTemp}°C): high DO everywhere; big pike hold tight to deep steep drop bases.`;
      }
    } else if (sp === 'small_pike') {
      if (limno.regime === 'summer_stratified') {
        targetDepthLabel = light.isTwilight ? '4.5–9.5 m (Weed Edge)' : '5.5–11.5 m (Outside Weed Edge)';
        keyDriverNote = `No lily pads: 45–65cm pike hug the 40–50m outside weed wall & rocky shelves for shade + cool water.`;
      } else if (limno.regime.includes('turnover')) {
        targetDepthLabel = light.isTwilight ? '1.5–5 m (Weed Belt)' : '2–6.5 m (Weed Belt & Bays)';
        keyDriverNote = `Active along 15–50m perimeter weed edges, gravel bars & wind-pushed baitfish seams.`;
      } else {
        targetDepthLabel = light.isTwilight ? '4.5–9.5 m (Twilight Ledges)' : '5.5–12.5 m (Lower Ledges)';
        keyDriverNote = `Winter stability (~${limno.estSurfTemp}°C): smaller pike drop to lower ledges outside the dormant weed line.`;
      }
    } else if (sp === 'big_perch') {
      if (isAlgeti) {
        targetDepthLabel = light.lowLightScore >= 0.65 ? '3.5–8.5 m (Canyon Points / Inlet)' : '7–14 m (Canyon Rock Drops)';
        keyDriverNote = `${light.label}: Algeti 30+ cm Perch stack along bright rocky canyon spurs, south creek coves & clear shelves outside Zander lanes.`;
      } else if (limno.regime === 'winter') {
        targetDepthLabel = light.isTwilight ? '6–10.5 m (Twilight Ledges)' : '9–15 m (Offshore Humps)';
        keyDriverNote = `Cold water (~${limno.estSurfTemp}°C) packs 30+ cm Perch onto offshore humps, lifting slightly onto ledges at twilight.`;
      } else if (light.lowLightScore >= 0.65) {
        targetDepthLabel = '3.5–7.5 m (Outside Weed Edge)';
        keyDriverNote = `${light.label}: 30+ cm Perch raid the 40–50m outside weed edge & inflows while watching for Pike/Zander.`;
      } else {
        targetDepthLabel = '7.5–12 m (Offshore Humps)';
        keyDriverNote = `${light.label}: 30+ cm Perch pull off the weed wall onto 7.5–12m offshore humps & steep shelf breaks.`;
      }
    } else if (sp === 'small_perch') {
      if (isAlgeti) {
        targetDepthLabel = light.lowLightScore >= 0.65 ? '1.8–5 m (Brush Coves / Flats)' : '4–8 m (Creek Shelves)';
        keyDriverNote = `${light.label}: Algeti 0–29 cm Perch shelter in NAPR delta brush & shallow creek pockets away from Zander.`;
      } else if (limno.regime === 'winter') {
        targetDepthLabel = '4.5–9 m (Shelf Edges / Brush)';
        keyDriverNote = `Cold water (~${limno.estSurfTemp}°C): 0–29 cm Perch school on mid-depth rock shelves and cove drops.`;
      } else {
        targetDepthLabel = light.lowLightScore >= 0.65 ? '1.5–4.5 m (Inner/Outer Weed Margin)' : '3.5–7 m (Sheltered Cove Breaks)';
        keyDriverNote = `${light.label}: 0–29 cm Perch stick close to shallow weed cover & cove contours under tri-predator pressure.`;
      }
    } else if (sp === 'zander') {
      if (isAlgeti) {
        const zMid = light.lowLightScore >= 0.65 ? '5–12 m' : '11–20 m';
        targetDepthLabel = `${zMid} (Canyon Channel / Inflow)`;
        keyDriverNote = `Algeti deep canyon telemetry: zander roam stained western gravel flats & creek points at dusk/night, holding 11–20m along east gorge walls in bright sun.`;
      } else {
        const zMid = limno.regime === 'winter'
          ? (light.lowLightScore >= 0.65 ? '7–12 m' : '11–17 m')
          : (light.lowLightScore >= 0.65 ? '4.5–10 m' : '9–15 m');
        targetDepthLabel = `${zMid} (Clean Hard Bottom)`;
        keyDriverNote = `Avoids dense 15–50m weeds; targets wind-stirred bluffs, dam riprap, humps & clean 55–80m corridor outside weed line.`;
      }
    }

    // Tighter radius=1 Gaussian preserves cove weed pockets, drops & humps sharply when zooming in
    const smoothed = smoothMaskedField(raw, inside, cols, rows, 1);

    // Normalize relative to active peak so cloud opacity communicates relative concentration clearly
    let maxVal = 0;
    for (let i = 0; i < total; i++) {
      if (smoothed[i] > maxVal) maxVal = smoothed[i];
    }
    const cloudField = new Float32Array(total);
    const normDiv = Math.max(0.28, maxVal);
    for (let i = 0; i < total; i++) {
      if (!inside[i]) continue;
      // Gentle gamma curve keeps low-concentration peripheral wisps visible while brightening cores
      const norm = clamp01(smoothed[i] / normDiv);
      cloudField[i] = norm < 0.09 ? 0 : Math.pow(norm, 1.15);
    }

    // Extract Top Live Fishing Area Suggestions & Safe Shore Wind-Sheltered Outlines
    const suggestions = extractCloudAreaSuggestions(bath, cloudField, windFields, turbidityField, limno, sp, light, landmarkM);
    const shoreSpots = computeShoreFishingSpots(bath, windFields, cloudField, limno);

    return {
      speciesId: sp,
      meta: SPECIES_META[sp],
      cloudField,
      turbidityField,
      windFields,
      light,
      activity,
      targetDepthLabel,
      keyDriverNote,
      guildNote,
      suggestions,
      shoreSpots
    };
  }

  function computeShoreFishingSpots(bath, windFields, cloudField, limno) {
    const rawPoly = bath.polyM;
    const rawN = rawPoly.length;
    if (rawN < 3) return [];

    const windSpeed = limno.liveWindSpeed || 0;
    const wx = windFields.wx;
    const wy = windFields.wy;
    // Upwind unit vector (direction from shoreline toward where wind arrives FROM)
    const ux = -wx;
    const uy = -wy;
    const lakeSpan = bath.lakeSpanM || 2000;

    // 1. Subdivide long straight shoreline edges (dams/embankments) for uniform meter-scale sampling
    const maxSegLen = Math.max(12, Math.min(48, Math.round(lakeSpan / 95)));
    const poly = [];
    for (let i = 0; i < rawN; i++) {
      const a = rawPoly[i];
      const b = rawPoly[(i + 1) % rawN];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(d / maxSegLen));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    const n = poly.length;

    // Precompute segment midpoints, lengths & exact inward water normals
    const segs = new Array(n);
    const cumS = new Float64Array(n);
    let perimTotal = 0;
    const castDists = lakeSpan < 650 ? [16, 30, 48] : lakeSpan < 1500 ? [24, 45, 70] : [40, 65, 90];
    const probeNearM = Math.max(6, Math.round(castDists[0] * 0.45));

    for (let i = 0; i < n; i++) {
      const pA = poly[i];
      const pB = poly[(i + 1) % n];
      const dx = pB[0] - pA[0];
      const dy = pB[1] - pA[1];
      const len = Math.hypot(dx, dy) || 1;
      const mx = (pA[0] + pB[0]) * 0.5;
      const my = (pA[1] + pB[1]) * 0.5;
      let nx = -dy / len;
      let ny = dx / len;
      if (!bath.sampleAtMeters(mx + nx * probeNearM, my + ny * probeNearM)) {
        if (bath.sampleAtMeters(mx - nx * probeNearM, my - ny * probeNearM)) {
          nx = -nx;
          ny = -ny;
        }
      }
      cumS[i] = perimTotal + len * 0.5;
      perimTotal += len;
      segs[i] = { ax: pA[0], ay: pA[1], bx: pB[0], by: pB[1], mx, my, len, nx, ny };
    }

    // Smooth vertex normals so adjacent segments connect without gaps at corners
    const vertNormals = new Array(n);
    for (let i = 0; i < n; i++) {
      const sPrev = segs[(i - 1 + n) % n];
      const sCur = segs[i];
      let vnx = sPrev.nx + sCur.nx;
      let vny = sPrev.ny + sCur.ny;
      const vLen = Math.hypot(vnx, vny);
      if (vLen < 0.05) {
        vertNormals[i] = [sCur.nx, sCur.ny];
      } else {
        vnx /= vLen;
        vny /= vLen;
        // Miter clamp prevents extreme spikes at hairline piers
        const dot = Math.max(0.45, vnx * sCur.nx + vny * sCur.ny);
        vertNormals[i] = [vnx / dot, vny / dot];
      }
    }

    // Helper: circular arc-length distance along closed perimeter
    const arcDist = (s1, s2) => {
      const rawD = Math.abs(s1 - s2);
      return Math.min(rawD, perimTotal - rawD);
    };

    const curvSpanM = Math.max(45, Math.min(180, lakeSpan * 0.045));
    const depthNorm = Math.min(8.0, bath.maxDepthCap || 8.0);
    const coveProbeNear = Math.max(28, Math.min(115, lakeSpan * 0.045));
    const coveProbeFar = Math.max(70, Math.min(260, lakeSpan * 0.11));

    const rawEval = new Array(n);
    for (let i = 0; i < n; i++) {
      const s = segs[i];
      const { mx, my, nx, ny } = s;

      // 2. Local shoreline surface curvature: + = recessed cove/bay, - = jutting cape/headland
      let sumLx = 0, sumLy = 0, cCnt = 0;
      for (let step = 1; step <= 18; step++) {
        const jL = (i - step + n) % n;
        const jR = (i + step) % n;
        if (arcDist(cumS[i], cumS[jL]) <= curvSpanM) {
          sumLx += segs[jL].mx; sumLy += segs[jL].my; cCnt++;
        }
        if (arcDist(cumS[i], cumS[jR]) <= curvSpanM) {
          sumLx += segs[jR].mx; sumLy += segs[jR].my; cCnt++;
        }
      }
      const chordX = cCnt > 0 ? sumLx / cCnt : mx;
      const chordY = cCnt > 0 ? sumLy / cCnt : my;
      const curvDispM = (chordX - mx) * nx + (chordY - my) * ny;
      const curvNorm = Math.max(-1, Math.min(1, curvDispM / Math.max(18, curvSpanM * 0.38)));

      const backWindDot = wx * nx + wy * ny;

      // 3. Multi-ray 3D DEM terrain shelter + hillside wind-wrap leak & valley channeling
      const topo = bath.upwindRidgeShelter
        ? bath.upwindRidgeShelter(mx, my, ux, uy)
        : { shelter: 0, centerShelter: 0, wrapLeak: 0, valleyFunnel: 0, peakDh: 0 };

      // 4. Cove/bay wind-wrapping geometry: check whether land headlands block flanking ±35° / ±60° rays near the shore
      const wrapAngles = [0, 32 * (Math.PI / 180), -32 * (Math.PI / 180), 58 * (Math.PI / 180), -58 * (Math.PI / 180)];
      let landBlocks = 0;
      for (const ang of wrapAngles) {
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const rx = ux * ca - uy * sa;
        const ry = ux * sa + uy * ca;
        const pMidX = mx + nx * 12;
        const pMidY = my + ny * 12;
        const hitNear = !bath.sampleAtMeters(pMidX + rx * coveProbeNear, pMidY + ry * coveProbeNear);
        const hitFar = !bath.sampleAtMeters(pMidX + rx * coveProbeFar, pMidY + ry * coveProbeFar);
        if (hitNear && hitFar) landBlocks += 1;
        else if (hitNear || hitFar) landBlocks += 0.45;
      }
      const bayLandEnclosure = landBlocks / wrapAngles.length; // 0 = completely open water cone, 1 = deep enclosed cove/lee bay

      // Concave bays create recirculating calm eddies unless wind funnels right into the mouth
      const mouthEntryFactor = clamp01((-backWindDot - 0.15) / 0.85);
      const coveShelter = curvNorm > 0
        ? curvNorm * (0.28 + 0.36 * bayLandEnclosure) * (1 - 0.75 * mouthEntryFactor)
        : bayLandEnclosure * 0.22 * (1 - 0.65 * mouthEntryFactor);

      // Convex capes / peninsulas accelerate airflow around curved surface and shed wrap-around gusts onto flanks
      const capeExposure = curvNorm < 0
        ? (-curvNorm) * (1 - bayLandEnclosure * 0.65)
        : 0;
      // Direct bay funneling: wind blowing squarely into a concave bay traps chop & surges along the back bank
      const bayFunnel = (curvNorm > 0.20 && mouthEntryFactor > 0.35)
        ? curvNorm * mouthEntryFactor * 0.22
        : 0;

      // 5. Wrapped open-water fetch & incoming nearshore wave height (0°, ±22°, ±44°)
      const probeX = mx + nx * Math.min(28, Math.max(10, lakeSpan * 0.015));
      const probeY = my + ny * Math.min(28, Math.max(10, lakeSpan * 0.015));
      const fetchInfo = bath.computeWrappedWaterFetchAt
        ? bath.computeWrappedWaterFetchAt(probeX, probeY, ux, uy)
        : {
            weightedFetch: bath.computeWaterFetchAt ? bath.computeWaterFetchAt(probeX, probeY, ux, uy) : 100,
            maxFetch: 100
          };
      const effFetchM = fetchInfo.weightedFetch * 0.72 + fetchInfo.maxFetch * 0.28;

      const netRidgeShelter = Math.max(0, Math.min(1, (topo.shelter || 0) * (1 - capeExposure * 0.38)));
      const totalShelter = clamp01(netRidgeShelter * 0.68 + coveShelter * 0.55 - (topo.valleyFunnel || 0) * 0.45);
      const effWindAtBank = Math.max(0, windSpeed * (1 - 0.56 * totalShelter) * (1 + capeExposure * 0.24 + (topo.valleyFunnel || 0) * 0.20));

      // Even cross-wind banks (backWindDot ~ 0) receive diffracted waves if wrapped upwind fetch is long!
      const waveExposureFactor = clamp01((0.32 - backWindDot) / 1.15);
      const shoreWaveM = (bath.smbWaveMetrics && waveExposureFactor > 0.05)
        ? bath.smbWaveMetrics(effWindAtBank, effFetchM, Math.max(1.5, depthNorm * 0.35)).hs * Math.min(1, 0.35 + 0.65 * waveExposureFactor)
        : 0;

      // Castable fish & depth bonus
      let castFish = 0;
      let castDepth = 0;
      for (const cd of castDists) {
        const spProbe = bath.sampleAtMeters(mx + nx * cd, my + ny * cd);
        if (spProbe) {
          castFish = Math.max(castFish, cloudField[spProbe.idx] || 0);
          castDepth = Math.max(castDepth, spProbe.depth || 0);
        }
      }
      const shoreQuality = 0.65 * castFish + 0.35 * clamp01(castDepth / depthNorm);

      // Unified wind-comfort & fishability score (-1.0 bad .. +1.0 best)
      const wavePenalty = clamp01((shoreWaveM - 0.06) / 0.22) * 0.48;
      const capePenalty = capeExposure * clamp01((windSpeed - 5) / 18) * 0.26;
      const wrapPenalty = (topo.wrapLeak || 0) * Math.max(0, -backWindDot * 0.5 + 0.25) * clamp01((windSpeed - 6) / 20) * 0.18;

      let rawScore;
      if (windSpeed < 5.0) {
        // Light air: hill/cove comfort + fishable castable water; slight penalty if flat windward shallows
        rawScore = 0.20 + backWindDot * 0.28 + totalShelter * 0.26 - wavePenalty * 0.5 + (shoreQuality - 0.28) * 0.30;
      } else {
        const windFactor = clamp01((windSpeed - 5) / 22);
        const dirWeight = 0.42 + windFactor * 0.36;
        const shelterBonus = totalShelter * (0.34 + windFactor * 0.30);
        rawScore = backWindDot * dirWeight + shelterBonus - wavePenalty - capePenalty - bayFunnel - wrapPenalty + (shoreQuality - 0.28) * 0.22;
      }

      // Local wrapped boundary-layer flow vector along/around shoreline surface
      let tx = -ny;
      let ty = nx;
      if (wx * tx + wy * ty < 0) {
        tx = -tx;
        ty = -ty;
      }
      const alignTan = Math.max(0, wx * tx + wy * ty);
      const wrapBend = Math.min(0.95, 0.42 + capeExposure * 0.45 + coveShelter * 0.25 + (1 - Math.abs(backWindDot)) * 0.35);
      let fxRaw = wx * (1 - wrapBend * 0.62) + tx * (0.28 + 0.72 * alignTan) * wrapBend;
      let fyRaw = wy * (1 - wrapBend * 0.62) + ty * (0.28 + 0.72 * alignTan) * wrapBend;
      const fNorm = Math.hypot(fxRaw, fyRaw) || 1;
      fxRaw /= fNorm;
      fyRaw /= fNorm;

      rawEval[i] = {
        rawScore,
        backWindDot,
        netShelter: totalShelter,
        coveShelter,
        capeExposure,
        shoreWaveM,
        effWindAtBank,
        fx: fxRaw,
        fy: fyRaw
      };
    }

    // 6. Arc-length Gaussian smoothing along closed perimeter (true meter-scale continuity inside coves & straights)
    const sigmaM = Math.max(30, Math.min(92, lakeSpan * 0.024));
    const maxArcR = sigmaM * 2.4;
    const out = [];

    for (let i = 0; i < n; i++) {
      let sumScore = 0, sumDot = 0, sumShelt = 0, sumWave = 0, sumWrapWind = 0, sumFx = 0, sumFy = 0, wTot = 0;
      const sCenter = cumS[i];

      const addSample = (idx, weight) => {
        const ev = rawEval[idx];
        sumScore += ev.rawScore * weight;
        sumDot += ev.backWindDot * weight;
        sumShelt += ev.netShelter * weight;
        sumWave += ev.shoreWaveM * weight;
        sumWrapWind += ev.effWindAtBank * weight;
        sumFx += ev.fx * weight;
        sumFy += ev.fy * weight;
        wTot += weight;
      };
      addSample(i, 1.0);

      for (const dir of [-1, 1]) {
        for (let step = 1; step <= 20; step++) {
          const j = (i + dir * step + n) % n;
          if (j === i) break;
          const dArc = arcDist(sCenter, cumS[j]);
          if (dArc > maxArcR) break;
          const w = Math.exp(-0.5 * Math.pow(dArc / sigmaM, 2));
          addSample(j, w);
        }
      }

      const avgScore = sumScore / wTot;
      const avgDot = sumDot / wTot;
      const avgShelt = sumShelt / wTot;
      const avgWaveM = sumWave / wTot;
      const avgEffWind = sumWrapWind / wTot;
      const fLen = Math.hypot(sumFx, sumFy) || 1;
      const avgFx = sumFx / fLen;
      const avgFy = sumFy / fLen;

      // 3-Tier Classification: 'best' (Green), 'okay' (Yellow), 'bad' (Red)
      let tier = 'bad';
      if (windSpeed < 5.0) {
        if (avgScore >= 0.26 && (avgDot >= 0.12 || avgShelt >= 0.48)) {
          tier = 'best';
        } else if (avgScore >= -0.02 || avgDot >= -0.55) {
          tier = 'okay';
        } else {
          tier = 'bad';
        }
      } else {
        const trueLeeOrShelter = (avgDot >= 0.34 && avgScore >= 0.34 && avgWaveM <= 0.075) ||
          (avgShelt >= 0.56 && avgDot >= 0.06 && avgScore >= 0.36 && avgWaveM <= 0.08);
        const manageableCrossOrWrap = avgScore >= -0.14 && avgWaveM <= 0.18 &&
          (avgDot >= -0.36 || avgShelt >= 0.32 || avgEffWind <= 12);

        if (trueLeeOrShelter) {
          tier = 'best';
        } else if (manageableCrossOrWrap) {
          tier = 'okay';
        } else {
          tier = 'bad';
        }
      }

      const vna = vertNormals[i];
      const vnb = vertNormals[(i + 1) % n];
      out.push({
        ax: segs[i].ax,
        ay: segs[i].ay,
        bx: segs[i].bx,
        by: segs[i].by,
        mx: segs[i].mx,
        my: segs[i].my,
        len: segs[i].len,
        nx: segs[i].nx,
        ny: segs[i].ny,
        anx: vna[0],
        any: vna[1],
        bnx: vnb[0],
        bny: vnb[1],
        tier,
        backWindDot: Number(avgDot.toFixed(2)),
        ridgeShelter: Number(avgShelt.toFixed(2)),
        shoreWaveM: Number(avgWaveM.toFixed(2)),
        effWind: Number(avgEffWind.toFixed(1)),
        fx: Number(avgFx.toFixed(3)),
        fy: Number(avgFy.toFixed(3))
      });
    }
    return out;
  }

  function extractCloudAreaSuggestions(bath, cloudField, windFields, turbidityField, limno, speciesId, light, landmarkM) {
    const { cols, rows, inside, depth, shoreDist, weedEdgeScore, hardBottom, inflowWeight } = bath;

    // Collect candidate cells >= 0.56 concentration
    const candidates = [];
    for (let r = 2; r < rows - 2; r++) {
      for (let c = 2; c < cols - 2; c++) {
        const idx = r * cols + c;
        if (!inside[idx] || cloudField[idx] < 0.52) continue;
        // Local peak check in 3x3
        const v = cloudField[idx];
        let isPeak = true;
        for (let dr = -2; dr <= 2 && isPeak; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nIdx = (r + dr) * cols + (c + dc);
            if (nIdx >= 0 && nIdx < cloudField.length && cloudField[nIdx] > v) {
              isPeak = false;
              break;
            }
          }
        }
        if (isPeak) {
          const [mx, my] = bath.cellToMeters(c, r);
          candidates.push({ idx, c, r, mx, my, score: v });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    // Non-maximum suppression scaled to lake dimensions
    const minPeakSep = Math.max(68, Math.min(780, Math.round((bath.lakeSpanM || 6000) * 0.14)));
    const lmSnapDist = Math.max(95, Math.min(750, Math.round((bath.lakeSpanM || 6000) * 0.16)));
    const chosen = [];
    for (const cand of candidates) {
      if (chosen.every((p) => Math.hypot(p.mx - cand.mx, p.my - cand.my) >= minPeakSep)) {
        chosen.push(cand);
        if (chosen.length >= 4) break;
      }
    }

    return chosen.map((p, rankIdx) => {
      const [lon, lat] = bath.toLonLat(p.mx, p.my);
      // Compute cloud patch statistics within 6-cell kernel around peak
      let sumD = 0, minD = 99, maxD = 0, sumSd = 0, sumW = 0, sumInf = 0, sumHb = 0, sumWe = 0, sumTurb = 0, cnt = 0;
      for (let dr = -6; dr <= 6; dr++) {
        for (let dc = -6; dc <= 6; dc++) {
          const rr = p.r + dr, cc = p.c + dc;
          if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue;
          const nIdx = rr * cols + cc;
          if (!inside[nIdx] || cloudField[nIdx] < 0.42) continue;
          const d = depth[nIdx];
          sumD += d;
          minD = Math.min(minD, d);
          maxD = Math.max(maxD, d);
          sumSd += shoreDist[nIdx];
          sumW += windFields.windward[nIdx];
          sumInf += inflowWeight[nIdx];
          sumHb += hardBottom[nIdx];
          sumWe += weedEdgeScore[nIdx];
          sumTurb += turbidityField ? turbidityField[nIdx] : 0.2;
          cnt++;
        }
      }
      const avgD = cnt ? sumD / cnt : depth[p.idx];
      const avgSd = cnt ? sumSd / cnt : shoreDist[p.idx];
      const avgWindw = cnt ? sumW / cnt : windFields.windward[p.idx];
      const avgInf = cnt ? sumInf / cnt : inflowWeight[p.idx];
      const avgHb = cnt ? sumHb / cnt : hardBottom[p.idx];
      const avgWe = cnt ? sumWe / cnt : weedEdgeScore[p.idx];
      const avgTurb = cnt ? sumTurb / cnt : (turbidityField ? turbidityField[p.idx] : 0.2);

      // Find nearest named landmark
      let nearestLm = landmarkM[0];
      let bestLmDist = Infinity;
      for (const lm of landmarkM) {
        const dLm = Math.hypot(p.mx - lm.x, p.my - lm.y);
        if (dLm < bestLmDist) {
          bestLmDist = dLm;
          nearestLm = lm;
        }
      }

      const fallbackZone = bath.lakeId === 'tbilisi_sea'
        ? (p.my > 800 ? 'North Basin Shelf' : p.my < -1100 ? 'Samgori Basin Drop' : 'Central Reservoir Edge')
        : `${(bath.lakeConfig && bath.lakeConfig.shortName) || 'Lake'} Sector ${rankIdx + 1}`;
      const areaName = bestLmDist < lmSnapDist && nearestLm ? nearestLm.shortName : fallbackZone;

      const windTag = avgWindw > 0.25 && limno.liveWindSpeed >= 8
        ? `Windward (${limno.liveWindCardinal} ${limno.liveWindSpeed} km/h push)`
        : limno.liveWindSpeed >= 18
          ? 'Sheltered Leeward Pocket'
          : 'Moderate Drift';

      const reasons = [];
      if (avgTurb >= 0.55) {
        reasons.push(speciesId === 'zander'
          ? (light.surfaceLux >= 0.35
            ? 'foggy sandy water dims glare for daytime Zander hunting'
            : 'foggy sandy transition & canal seam')
          : 'foggy-to-clear optical transition seam');
      } else if ((speciesId === 'big_perch' || speciesId === 'small_perch') && avgTurb < 0.30) {
        reasons.push(`clear high-visibility water (${light.label})`);
      }
      if (avgInf > 0.35) reasons.push('oxygenated river inflow seam');
      if (avgWe > 0.45 && speciesId !== 'zander') reasons.push('outer weed ambush edge');
      if (speciesId === 'zander' && avgHb > 0.55) reasons.push('clean weed-free gravel/rock contour');
      if (avgWindw > 0.25 && limno.liveWindSpeed >= 8) reasons.push('onshore wind concentrating baitfish');
      if (limno.regime === 'summer_stratified' && speciesId === 'large_pike') reasons.push(`tracks ~${limno.thermoclineDepth}m thermocline`);
      if (limno.regime === 'winter') reasons.push(`stable winter bottom (~${limno.getColumnAt(avgD, avgInf, 0).temp.toFixed(1)}°C)`);
      if (reasons.length === 0) reasons.push('steep contour break along depth transition');

      const tacticsMap = {
        large_pike: limno.regime === 'winter'
          ? 'Slow-rolled 14–18 cm soft swimbaits or suspending jerkbaits paused along the drop base.'
          : limno.regime === 'summer_stratified'
            ? `Count down deep divers or weighted soft shads to ${Math.round(avgD - 1.5)}–${Math.round(avgD)} m suspended zone.`
            : 'Medium swimbaits, spinnerbaits & glide baits worked parallel to the outside weed wall.',
        small_pike: limno.regime === 'winter'
          ? 'Twitching 9–11 cm suspending jerkbaits or 10–14g jigging shads along lower rock ledges.'
          : 'Weedless spoons, chatterbaits & jerkbaits ticking the outside weed edge.',
        big_perch: light.lowLightScore >= 0.65 && limno.regime !== 'winter'
          ? 'Dropshot, 5–8 cm paddle-tails & deeper-diving crankbaits along outer weed walls and rocky drops.'
          : 'Heavy dropshot, Carolina rigs & 8–14g jigs hopped cleanly across offshore humps and hard ledges.',
        small_perch: light.lowLightScore >= 0.65 && limno.regime !== 'winter'
          ? 'Light 2–4g jigheads (3–5 cm micro-shads), micro inline spinners & tandem nymphs around piers and weed edges.'
          : 'Light dropshot, split-shot rigs & micro-creatures (2–4 cm) along wooden pier pilings and shallow shelves.',
        zander: 'Jig-heads (12–22g) with 9–12 cm paddle-tail shads hopped cleanly across hard rock/gravel.'
      };

      return {
        rank: rankIdx + 1,
        name: areaName,
        lon: Number(lon.toFixed(5)),
        lat: Number(lat.toFixed(5)),
        mx: p.mx,
        my: p.my,
        concentrationPct: Math.round(p.score * 100),
        depthRange: `${Math.max(1, minD).toFixed(1)}–${maxD.toFixed(1)} m`,
        avgDepth: Number(avgD.toFixed(1)),
        shoreDistM: Math.round(avgSd),
        windTag,
        reason: reasons.join(' · '),
        tactic: tacticsMap[speciesId]
      };
    });
  }

  function analyzeClickedSpot(bath, limno, cloudResult, mx, my) {
    const sample = bath.sampleAtMeters(mx, my);
    if (!sample || !limno || !cloudResult) return null;

    const { idx, depth: bottomDepth, shoreDist, slope, weedDensity, weedEdgeScore, hardBottom, inflowWeight, nwCoolingWeight, sandyFloor } = sample;
    const windw = cloudResult.windFields.windward[idx] || 0;
    const leew = cloudResult.windFields.leeward[idx] || 0;
    const spotFetchM = Math.round((cloudResult.windFields.fetchDist && cloudResult.windFields.fetchDist[idx]) || 120);
    const spotWaveM = Number((((cloudResult.windFields.waveHeight && cloudResult.windFields.waveHeight[idx]) || 0)).toFixed(2));
    const speciesId = cloudResult.speciesId;
    const light = cloudResult.light;
    const concPct = Math.round((cloudResult.cloudField[idx] || 0) * 100);
    const localTurbidity = cloudResult.turbidityField ? cloudResult.turbidityField[idx] : (sample.baseTurbidity || 0.2);
    const turbidityPct = Math.round(localTurbidity * 100);
    const waterClarityLabel = localTurbidity >= 0.58
      ? (sandyFloor > 0.4 ? 'Foggy Sandy Silt' : 'Turbid / Stained')
      : localTurbidity >= 0.32 ? 'Moderate Haze' : 'Clear Water';

    // Cold wind current & thermocline tilt physics
    const airChill = Math.max(0, limno.estSurfTemp - limno.curAirTemp);
    const windFactor = clamp01(limno.liveWindSpeed / 25);
    const windMix72 = limno.wind72RMS || limno.liveWindSpeed;

    // Cold wind current chill at surface (stronger on windward exposure + open fetch + cold air)
    const fetchExposure = clamp01(shoreDist / 250) * 0.45 + windw * 0.85;
    const coldWindChill = -Math.min(1.6, (airChill * 0.14 + 0.25) * windFactor * fetchExposure);

    // Thermocline tilt: windward downwelling pushes thermocline deeper; leeward upwelling pulls it shallower
    let localThermocline = null;
    let tiltM = 0;
    if (limno.thermoclineDepth !== null) {
      tiltM = windw * Math.min(2.4, windMix72 * 0.11) - leew * Math.min(1.8, windMix72 * 0.08);
      localThermocline = Number(Math.max(4.5, Math.min(bottomDepth - 0.5, limno.thermoclineDepth + tiltM)).toFixed(1));
    }

    // Mixing depth of surface cold wind current
    const windCurrentMixDepth = Math.max(2.5, Math.min(bottomDepth, 2.5 + windMix72 * 0.35 + windw * 2.5));

    // Spot-specific vertical column evaluator
    function getSpotColumnAt(z) {
      // If thermocline shifted locally, sample base column shifted by -tiltM across thermocline
      const zQuery = localThermocline !== null ? Math.max(0, z - tiltM * 0.75) : z;
      const base = limno.getColumnAt(zQuery, inflowWeight, nwCoolingWeight);
      const currentDecay = Math.exp(-z / Math.max(3, windCurrentMixDepth * 0.65));
      const doCurrentBoost = windw * windFactor * 0.65 * currentDecay;
      return {
        temp: Number((base.temp + coldWindChill * currentDecay).toFixed(2)),
        do: Number(Math.min(13.2, base.do + doCurrentBoost).toFixed(2))
      };
    }

    // Scan depth slices from 0.5m down to bottomDepth (capped at 32m) to find best fish depth here
    const maxScanZ = Math.min(32, Math.max(1.0, bottomDepth));
    const depthSlices = [];
    let bestSlice = null;

    for (let z = 0.5; z <= maxScanZ + 0.01; z += 0.5) {
      const zVal = Number(Math.min(maxScanZ, z).toFixed(1));
      const col = getSpotColumnAt(zVal);
      const nearBottom = Math.exp(-0.5 * Math.pow((bottomDepth - zVal) / Math.max(1.4, bottomDepth * 0.15), 2));
      const nearWeedEdge = weedEdgeScore > 0.35 ? Math.exp(-0.5 * Math.pow((zVal - Math.min(bottomDepth, 5.5)) / 2.2, 2)) : 0;

      // Oxygen constraint (Pierce et al. 2-3 mg/L floor)
      const doScore = col.do < 2.2 ? 0.04 : col.do < 3.0 ? 0.45 : 1.0;
      let zScore = 0;

      if (speciesId === 'large_pike') {
        if (bath.ecoType === 'shallow_vegetated') {
          const targetZ = Math.min(bottomDepth, light.isTwilight ? 2.2 : 3.0);
          const zPref = gauss(zVal, targetZ, 0.9);
          zScore = doScore * (zPref * 0.58 + 0.24 * nearBottom + 0.25 * nearWeedEdge);
        } else if (limno.regime === 'summer_stratified') {
          const tPref = gauss(col.temp, 17.8, 2.2);
          const thermAlign = localThermocline ? gauss(zVal, localThermocline, 2.8) : 0.6;
          const twilightRaise = light.isTwilight ? gauss(zVal, Math.min(bottomDepth, 7.0), 2.5) * 0.45 : 0;
          zScore = doScore * Math.max(tPref * 0.65 + thermAlign * 0.35, twilightRaise);
        } else if (limno.regime.includes('turnover')) {
          const targetZ = light.isTwilight ? 4.2 : light.isNight ? 7.2 : 5.6;
          const zPref = gauss(zVal, Math.min(bottomDepth, targetZ), 3.0);
          zScore = doScore * (zPref * 0.65 + (0.35 * nearBottom + 0.25 * nearWeedEdge));
        } else {
          const coldAvoid = coldWindChill < -0.35 && zVal < windCurrentMixDepth * 0.6 ? 0.62 : 1.0;
          const targetZ = light.isTwilight ? 9.5 : light.isNight ? 15.0 : 13.0 - light.afternoonWarmth * 1.8;
          const deepPref = gauss(zVal, Math.min(bottomDepth, targetZ), 3.6);
          zScore = doScore * coldAvoid * (deepPref * 0.58 + nearBottom * 0.42);
        }
      } else if (speciesId === 'small_pike') {
        if (bath.ecoType === 'shallow_vegetated') {
          const targetZ = Math.min(bottomDepth, light.isTwilight ? 1.4 : 1.9);
          const zPref = gauss(zVal, targetZ, 0.8);
          zScore = doScore * (zPref * 0.55 + nearWeedEdge * 0.25 + nearBottom * 0.20);
        } else if (limno.regime === 'summer_stratified') {
          const tPref = gauss(col.temp, 19.0, 2.8);
          const targetZ = light.isTwilight ? 6.0 : light.isNight ? 9.5 : 8.4;
          const depthPref = gauss(zVal, Math.min(bottomDepth, targetZ), 2.8);
          zScore = doScore * (tPref * 0.45 + depthPref * 0.32 + Math.max(nearBottom, nearWeedEdge) * 0.23);
        } else if (limno.regime.includes('turnover')) {
          const targetZ = light.isTwilight ? 3.2 : light.isNight ? 5.8 : 4.4;
          const depthPref = gauss(zVal, Math.min(bottomDepth, targetZ), 2.2);
          zScore = doScore * (depthPref * 0.65 + nearBottom * 0.35);
        } else {
          const targetZ = light.isTwilight ? 6.5 : light.isNight ? 10.2 : 8.2 - light.afternoonWarmth * 1.4;
          const depthPref = gauss(zVal, Math.min(bottomDepth, targetZ), 2.8);
          zScore = doScore * (depthPref * 0.55 + nearBottom * 0.45);
        }
      } else if (speciesId === 'big_perch' || speciesId === 'small_perch') {
        const isSmallP = speciesId === 'small_perch';
        if (bath.lakeId === 'bazaleti_lake') {
          const targetZ = Math.min(bottomDepth, isSmallP ? (light.isTwilight ? 1.8 : 2.9) : (light.isTwilight ? 2.8 : 4.8));
          const depthPref = gauss(zVal, targetZ, 1.3);
          zScore = doScore * (depthPref * 0.56 + nearBottom * 0.44);
        } else if (bath.ecoType === 'shallow_vegetated') {
          const targetZ = Math.min(bottomDepth, isSmallP ? (light.isTwilight ? 1.5 : 2.1) : (light.isTwilight ? 1.9 : 3.0));
          const depthPref = gauss(zVal, targetZ, 0.85);
          zScore = doScore * (depthPref * 0.56 + nearBottom * 0.44);
        } else if (limno.regime === 'winter') {
          const targetZ = isSmallP ? 6.2 : (light.isTwilight ? 7.2 : light.isNight ? 12.2 : 11.2);
          const depthPref = gauss(zVal, Math.min(bottomDepth, targetZ), 2.8);
          zScore = doScore * (depthPref * 0.52 + nearBottom * 0.48);
        } else {
          const baseBright = isSmallP ? 5.6 : 9.6;
          const baseTwi = isSmallP ? 3.0 : 4.8;
          const targetZ = light.isTwilight ? Math.min(bottomDepth, baseTwi) : light.isNight ? Math.min(bottomDepth, baseBright) : Math.min(bottomDepth, baseBright - light.lowLightScore * (isSmallP ? 1.8 : 2.6));
          const depthPref = gauss(zVal, targetZ, 2.4);
          zScore = doScore * (depthPref * 0.55 + nearBottom * 0.45);
        }
      } else if (speciesId === 'zander') {
        const targetZ = limno.regime === 'winter'
          ? Math.min(bottomDepth, 13.8 - light.lowLightScore * 5.2)
          : (limno.regime === 'summer_stratified'
            ? Math.min(bottomDepth, 12.8 - light.lowLightScore * 5.6)
            : Math.min(bottomDepth, 10.2 - light.lowLightScore * 4.8));
        const depthPref = gauss(zVal, targetZ, 3.2);
        zScore = doScore * (depthPref * 0.46 + nearBottom * 0.54);
      }

      const slice = { z: zVal, temp: col.temp, do: col.do, score: zScore };
      depthSlices.push(slice);
      if (!bestSlice || slice.score > bestSlice.score) bestSlice = slice;
    }

    // Build tight contiguous recommended depth band around bestSlice (>= 85% of peak, max +-3.5m)
    const peakScore = bestSlice ? bestSlice.score : 0.1;
    const bestIdx = bestSlice ? depthSlices.indexOf(bestSlice) : 0;
    let bStart = bestIdx;
    let bEnd = bestIdx;
    while (bStart > 0 && (bestSlice.z - depthSlices[bStart - 1].z) <= 3.5 && depthSlices[bStart - 1].score >= peakScore * 0.85) bStart--;
    while (bEnd < depthSlices.length - 1 && (depthSlices[bEnd + 1].z - bestSlice.z) <= 3.5 && depthSlices[bEnd + 1].score >= peakScore * 0.85) bEnd++;
    const recMinZ = depthSlices.length ? depthSlices[bStart].z : Math.max(0.5, bottomDepth - 2);
    const recMaxZ = depthSlices.length ? depthSlices[bEnd].z : bottomDepth;

    let positioning = 'Mid-Water / Drop-Off Transition';
    if (recMaxZ >= bottomDepth - (bath.ecoType === 'shallow_vegetated' ? 0.5 : 1.5)) {
      positioning = bath.ecoType === 'shallow_vegetated' ? 'Near-Bottom / Macrophyte Edge' : 'Bottom-Oriented (Hugging Contour / Drop)';
    } else if (localThermocline !== null && bestSlice && Math.abs(bestSlice.z - localThermocline) <= 2.3) {
      positioning = `Suspended Along Local Thermocline (~${localThermocline}m)`;
    } else if (weedDensity > 0.35 || weedEdgeScore > 0.5) {
      positioning = bath.ecoType === 'shallow_vegetated'
        ? 'Reedbed / Macrophyte Ambush Ecotone'
        : (light.surfaceLux >= 0.45 && speciesId === 'small_pike'
            ? 'Weed Canopy Shade Refuge (Midday Ambush)'
            : 'NAPR Weedline Ambush Band');
    }

    // Wind & cold current narrative
    let currentEffectLabel = 'Calm / Minimal Wind Drift';
    let currentNarrative = 'Low wind shear; depth selection is governed primarily by baseline thermal profile and bottom structure.';
    if (inflowWeight > 0.38) {
      currentEffectLabel = (limno.inflowSurge || 0) >= 0.30
        ? `Surging Cold Inflow Plume (${limno.aragviM3s}/${limno.ioriM3s} m³/s)`
        : 'Cold Oxygenated Inflow Plume';
      currentNarrative = `River inflow cools local water slightly and boosts DO (~${bestSlice.do.toFixed(1)} mg/L), drawing baitfish and active predators.`;
    } else if (windw > 0.22 && limno.liveWindSpeed >= 7) {
      const chillStr = coldWindChill <= -0.25 ? `${coldWindChill.toFixed(1)}°C cold surface chill` : 'wind-driven mixing';
      const tiltStr = tiltM > 0.35 ? `, pushing thermocline down +${tiltM.toFixed(1)}m` : '';
      currentEffectLabel = `Windward Cold Current (${limno.liveWindCardinal} ${limno.liveWindSpeed} km/h · ${spotWaveM.toFixed(2)}m wave)`;
      currentNarrative = `Over ${spotFetchM}m open fetch, onshore wind creates ${chillStr} down to ~${windCurrentMixDepth.toFixed(1)}m${tiltStr}. Baitfish wash onto this bank while predators hold at ${recMinZ.toFixed(1)}–${recMaxZ.toFixed(1)}m.`;
    } else if (leew > 0.22 && limno.liveWindSpeed >= 9) {
      const tiltStr = tiltM < -0.35 ? ` with subtle upwelling (${tiltM.toFixed(1)}m thermocline lift)` : '';
      currentEffectLabel = `Sheltered Leeward Current (${limno.liveWindCardinal} offshore · ${spotWaveM.toFixed(2)}m ripple)`;
      currentNarrative = `Offshore wind skims surface water away${tiltStr}, leaving calmer, clearer ambush pockets along ${recMinZ.toFixed(1)}–${recMaxZ.toFixed(1)}m.`;
    } else if (limno.liveWindSpeed >= 12) {
      currentEffectLabel = `Open-Water Wind Drift (${limno.liveWindSpeed} km/h · ${spotWaveM.toFixed(2)}m wave)`;
      currentNarrative = `Across ${spotFetchM}m fetch, cross-basin wind mixes the top ${windCurrentMixDepth.toFixed(1)}m and pushes pelagic bleak schools along contour edges.`;
    }

    // Find nearest landmark name for display
    let nearestLm = bath.landmarkM[0];
    let bestLmDist = Infinity;
    for (const lm of bath.landmarkM) {
      const d = Math.hypot(mx - lm.x, my - lm.y);
      if (d < bestLmDist) {
        bestLmDist = d;
        nearestLm = lm;
      }
    }
    const lakeName = (bath.lakeConfig && bath.lakeConfig.shortName) || 'Reservoir';
    const spotLabel = bestLmDist < Math.max(110, (bath.lakeSpanM || 2000) * 0.14) && nearestLm
      ? `Near ${nearestLm.shortName}`
      : (bath.lakeId === 'tbilisi_sea'
          ? (sample.basinFactor > 0.65 ? 'NW Great Basin' : sample.basinFactor < 0.25 ? 'SE Samgori Basin' : 'Central Reservoir')
          : `${lakeName} Open Basin`);

    const [lon, lat] = bath.toLonLat(mx, my);
    const surfCol = getSpotColumnAt(0.5);
    const targetDepthZ = bestSlice ? bestSlice.z : bottomDepth;
    const localLux = light.surfaceLux * Math.exp(-(0.12 + 0.50 * localTurbidity) * Math.min(18, targetDepthZ));
    const underwaterLuxLabel = localLux >= 0.45 ? 'Bright Underwater' : localLux >= 0.16 ? 'Neutral / Diffused' : localLux >= 0.05 ? 'Dim / Shaded' : 'Dark Low-Lux';

    // Depth-specific lure/tactic advice
    let depthAdvice = '';
    if (bottomDepth < 4.5 && limno.regime === 'summer_stratified' && speciesId === 'large_pike') {
      depthAdvice = `Too shallow (${bottomDepth.toFixed(1)}m) for trophy summer pike — water is ${surfCol.temp.toFixed(1)}°C top-to-bottom. Cast outward toward 8–14m thermocline drops.`;
    } else if (speciesId === 'zander' && weedDensity > 0.45) {
      depthAdvice = `Inside dense weed cover (Zander avoidance zone). Move ${Math.max(10, Math.round(58 - shoreDist))}m further offshore past the weed wall to clean hard bottom.`;
    } else if ((weedDensity > 0.42 || weedEdgeScore > 0.52) && speciesId !== 'zander') {
      depthAdvice = light.surfaceLux >= 0.45 && speciesId === 'small_pike'
        ? `Midday glare: predators tuck inside ${Math.round(weedDensity * 100)}% submerged weed pockets. Cast weedless swimbaits/top-edge jerks across ${recMinZ.toFixed(1)}–${recMaxZ.toFixed(1)}m weed openings.`
        : `Low-light/edge patrol (${Math.round(weedEdgeScore * 100)}% ecotone): predators stage on the clean outer weed perimeter at ${recMinZ.toFixed(1)}–${recMaxZ.toFixed(1)}m.`;
    } else if (positioning.startsWith('Bottom-Oriented')) {
      const jigG = recMaxZ > 11 ? '14–22g' : recMaxZ > 6 ? '10–14g' : '6–10g';
      depthAdvice = `Work ${recMinZ.toFixed(1)}–${recMaxZ.toFixed(1)}m right near bottom (${bottomDepth.toFixed(1)}m) using ${jigG} jigheads, dropshot, or slow-rolled swimbaits.`;
    } else if (positioning.startsWith('Suspended')) {
      depthAdvice = `Target suspended ${recMinZ.toFixed(1)}–${recMaxZ.toFixed(1)}m band over ${bottomDepth.toFixed(1)}m bottom — count down weighted shads or run deep cranks to hit ${bestSlice.temp.toFixed(1)}°C water.`;
    } else {
      depthAdvice = `Probe ${recMinZ.toFixed(1)}–${recMaxZ.toFixed(1)}m with suspending jerkbaits or medium-diving swimbaits parallel to the contour.`;
    }

    return {
      mx, my,
      lon: Number(lon.toFixed(5)),
      lat: Number(lat.toFixed(5)),
      spotLabel,
      bottomDepth: Number(bottomDepth.toFixed(1)),
      shoreDistM: Math.round(shoreDist),
      fetchM: spotFetchM,
      waveHeightM: spotWaveM,
      concPct,
      weedPct: Math.round(weedDensity * 100),
      weedEdgePct: Math.round(weedEdgeScore * 100),
      turbidityPct,
      waterClarityLabel,
      underwaterLuxLabel,
      surfTemp: Number(surfCol.temp.toFixed(1)),
      targetTemp: bestSlice ? Number(bestSlice.temp.toFixed(1)) : Number(surfCol.temp.toFixed(1)),
      targetDO: bestSlice ? Number(bestSlice.do.toFixed(1)) : Number(surfCol.do.toFixed(1)),
      localThermocline,
      coldWindChill: Number(coldWindChill.toFixed(1)),
      windCurrentMixDepth: Number(windCurrentMixDepth.toFixed(1)),
      recMinZ,
      recMaxZ,
      bestZ: bestSlice ? bestSlice.z : bottomDepth,
      positioning,
      currentEffectLabel,
      currentNarrative,
      guildNote: cloudResult.guildNote || '',
      depthAdvice,
      depthSlices
    };
  }

  function findNextGoodWindow(weatherData, startIdx, speciesId, overrides = {}, fieldLogs = [], lakeConfig = {}) {
    if (!weatherData || !weatherData.hourly || !weatherData.hourly.time) return null;
    const h = weatherData.hourly;
    const maxIdx = Math.min(h.time.length - 1, startIdx + 60);
    if (startIdx >= maxIdx) return null;

    const samples = [];
    for (let idx = startIdx + 1; idx <= maxIdx; idx++) {
      const ov = { ...overrides };
      delete ov.timeMinutes; // Use exact forecast clock hour
      const fLimno = window.TbilisiWeather.computeLimnologyModel(weatherData, idx, ov, lakeConfig);
      const fLight = getLightContext(fLimno, overrides.lightOverride);
      const fAct = computeActivityAndSpawning(fLimno, speciesId, fLight, fieldLogs);
      samples.push({
        idx,
        offsetHours: idx - startIdx,
        date: fLimno.targetDate,
        limno: fLimno,
        light: fLight,
        act: fAct
      });
    }

    if (samples.length === 0) return null;

    // Prefer earliest window >= 56% activity; otherwise take highest overall peak in next 60h
    const goodThreshold = 56;
    let anchor = samples.find((s) => s.act.activityScore >= goodThreshold);
    if (!anchor) {
      anchor = samples.reduce((best, s) => (s.act.activityScore > best.act.activityScore ? s : best), samples[0]);
    } else {
      // Advance slightly to local peak within +3h of threshold crossing
      const aPos = samples.indexOf(anchor);
      for (let k = aPos + 1; k < Math.min(samples.length, aPos + 4); k++) {
        if (samples[k].act.activityScore >= anchor.act.activityScore) anchor = samples[k];
        else break;
      }
    }

    // Expand contiguous good span around anchor (longer span if all-day perch bite)
    const maxHalfSpan = (speciesId === 'big_perch' || speciesId === 'small_perch') && anchor.act.perchMidday && anchor.act.perchMidday.mode === 'all_day' ? 4 : 2;
    const pos = samples.indexOf(anchor);
    let startPos = pos;
    let endPos = pos;
    while (startPos > 0 && (pos - startPos) < maxHalfSpan && samples[startPos - 1].act.activityScore >= anchor.act.activityScore - 6) {
      startPos--;
    }
    while (endPos < samples.length - 1 && (endPos - pos) < maxHalfSpan && samples[endPos + 1].act.activityScore >= anchor.act.activityScore - 6) {
      endPos++;
    }

    const sDate = samples[startPos].date;
    const eDate = new Date(samples[endPos].date.getTime() + 3600 * 1000);
    const nowRef = new Date(h.time[startIdx]);
    const dayDiff = Math.round((new Date(sDate.getFullYear(), sDate.getMonth(), sDate.getDate()) - new Date(nowRef.getFullYear(), nowRef.getMonth(), nowRef.getDate())) / 86400000);
    const dayLabel = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : sDate.toLocaleDateString(undefined, { weekday: 'short' });
    const fmtH = (d) => `${String(d.getHours()).padStart(2, '0')}:00`;

    const reasons = [];
    if (anchor.act.perchMidday && anchor.act.perchMidday.mode === 'all_day') {
      reasons.push('all-day overcast/chop perch feed');
    } else if (anchor.act.perchMidday && anchor.act.perchMidday.mode === 'midday_peak') {
      reasons.push('cold-water midday solar perch peak');
    }
    if (anchor.limno.weatherVolatilityScore < 40) reasons.push(`weather stabilizes (${anchor.limno.weatherVolatilityScore}/100 volatility)`);
    if (anchor.limno.frontalState === 'pre_frontal') reasons.push(`falling barometer (${anchor.limno.pressureDelta12h} hPa/12h)`);
    if (anchor.light.isTwilight) reasons.push(anchor.light.label.toLowerCase());
    else if (anchor.light.isNight && speciesId === 'zander') reasons.push('night low-lux hunting window');
    else if (anchor.light.phase === 'overcast') reasons.push('diffused overcast light');
    if (anchor.limno.liveWindSpeed >= 7 && anchor.limno.liveWindSpeed <= 22) reasons.push(`${anchor.limno.liveWindSpeed} km/h ${anchor.limno.liveWindCardinal} wind chop`);
    if (anchor.act.fieldLogCount > 0 && anchor.act.fieldLogDelta > 0) reasons.push(`matches your field logs (+${anchor.act.fieldLogDelta}%)`);
    if (reasons.length === 0) reasons.push(`peak ${anchor.light.label.toLowerCase()} & steady barometer`);

    return {
      windowLabel: `${dayLabel} ${fmtH(sDate)}–${fmtH(eDate)}`,
      peakScore: anchor.act.activityScore,
      activityLabel: anchor.act.activityLabel,
      offsetHours: anchor.offsetHours,
      timeMinutes: anchor.date.getHours() * 60,
      reason: reasons.join(' · ')
    };
  }

  function findFiveDayWindows(weatherData, baseIdx, speciesId, overrides = {}, fieldLogs = [], lakeConfig = {}) {
    if (!weatherData || !weatherData.hourly || !weatherData.hourly.time) return [];
    const h = weatherData.hourly;
    const refIdx = Math.max(24, Math.min(h.time.length - 1, baseIdx ?? weatherData.currentIndex ?? 0));
    const maxIdx = Math.min(h.time.length - 1, refIdx + 135);
    if (refIdx >= maxIdx) return [];

    const nowDateStr = h.time[refIdx].slice(0, 10);
    const byDay = new Map();

    for (let idx = refIdx + 1; idx <= maxIdx; idx++) {
      const dayStr = h.time[idx].slice(0, 10);
      if (dayStr <= nowDateStr) continue;
      if (!byDay.has(dayStr)) {
        if (byDay.size >= 5) break;
        byDay.set(dayStr, []);
      }
      const ov = { ...overrides };
      delete ov.timeMinutes;
      const fLimno = window.TbilisiWeather.computeLimnologyModel(weatherData, idx, ov, lakeConfig);
      const fLight = getLightContext(fLimno, overrides.lightOverride);
      const fAct = computeActivityAndSpawning(fLimno, speciesId, fLight, fieldLogs);
      byDay.get(dayStr).push({
        idx,
        offsetHours: idx - refIdx,
        date: fLimno.targetDate,
        limno: fLimno,
        light: fLight,
        act: fAct
      });
    }

    const fmtH = (d) => `${String(d.getHours()).padStart(2, '0')}:00`;
    const confBaseByDay = [90, 78, 64, 49, 35];
    const results = [];
    let dayNum = 0;

    for (const [dayStr, samples] of byDay.entries()) {
      if (samples.length === 0) continue;
      const dIdx = dayNum;
      dayNum++;

      // Find top 1-2 distinct local peak windows separated by >= 5 hours
      const sorted = samples.slice().sort((a, b) => b.act.activityScore - a.act.activityScore);
      const peaks = [];
      for (const s of sorted) {
        if (peaks.every((p) => Math.abs(p.offsetHours - s.offsetHours) >= 5)) {
          if (peaks.length === 0 || s.act.activityScore >= 52) {
            peaks.push(s);
          }
          if (peaks.length >= 2) break;
        }
      }
      peaks.sort((a, b) => a.offsetHours - b.offsetHours);

      const primary = sorted[0];
      const avgVol = samples.reduce((acc, s) => acc + (s.limno.weatherVolatilityScore ?? 30), 0) / samples.length;
      const rawConf = (confBaseByDay[dIdx] ?? 32) - Math.round((avgVol / 100) * 10);
      const confidencePct = Math.max(22, Math.min(94, rawConf));
      const confidenceLabel = confidencePct >= 75 ? 'High' : confidencePct >= 58 ? 'Moderate' : confidencePct >= 42 ? 'Low-Mod' : 'Rough Trend';

      const windows = peaks.map((pk) => {
        const pIdx = samples.indexOf(pk);
        let sPos = pIdx;
        let ePos = pIdx;
        while (sPos > 0 && (pIdx - sPos) < 1 && samples[sPos - 1].act.activityScore >= pk.act.activityScore - 5) sPos--;
        while (ePos < samples.length - 1 && (ePos - pIdx) < 2 && samples[ePos + 1].act.activityScore >= pk.act.activityScore - 5) ePos++;
        const sD = samples[sPos].date;
        const eD = new Date(samples[ePos].date.getTime() + 3600 * 1000);
        return {
          span: `${fmtH(sD)}–${fmtH(eD)}`,
          score: pk.act.activityScore,
          offsetHours: pk.offsetHours,
          timeMinutes: pk.date.getHours() * 60,
          lightLabel: pk.light.label
        };
      });

      const dObj = samples[0].date;
      const dayTitle = dIdx === 0
        ? `Tomorrow (${dObj.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })})`
        : dObj.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

      const reasons = [];
      if (primary.act.perchMidday && primary.act.perchMidday.mode === 'all_day') reasons.push('all-day perch blitz');
      else if (primary.act.perchMidday && primary.act.perchMidday.mode === 'midday_peak') reasons.push('midday solar window');
      if (primary.limno.frontalState === 'pre_frontal') reasons.push('falling pressure');
      else if (primary.limno.frontalState === 'post_frontal') reasons.push('post-front high pressure');
      else if (primary.limno.weatherVolatilityScore < 38) reasons.push('stable weather');
      else reasons.push('shifting weather');
      if (primary.light.isTwilight) reasons.push('twilight window');
      else if (primary.light.phase === 'overcast') reasons.push('overcast');
      if (primary.limno.liveWindSpeed >= 8 && primary.limno.liveWindSpeed <= 24) reasons.push(`${Math.round(primary.limno.liveWindSpeed)} km/h ${primary.limno.liveWindCardinal}`);

      results.push({
        dayStr,
        dayOffset: dIdx + 1,
        dayTitle,
        peakScore: primary.act.activityScore,
        hasGoodWindow: primary.act.activityScore >= 52,
        confidencePct,
        confidenceLabel,
        windows,
        summary: reasons.join(' · ')
      });
    }

    return results;
  }

  global.TbilisiEcology = {
    SPECIES_META,
    evaluateSpeciesCloudField,
    analyzeClickedSpot,
    computeActivityAndSpawning,
    findNextGoodWindow,
    findFiveDayWindows,
    getLightContext
  };
})(window);
