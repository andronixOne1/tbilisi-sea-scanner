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
    perch: {
      id: 'perch',
      name: 'European Perch',
      sizeTag: '20–40 cm',
      citation: 'Souchon & Tissot Diurnal-Bathymetric Model',
      cloudColorStops: [
        [0.0, [56, 189, 248, 0]],
        [0.25, [59, 130, 246, 65]],
        [0.55, [168, 85, 247, 135]],
        [0.80, [236, 72, 153, 188]],
        [1.0, [251, 191, 36, 226]]
      ],
      accent: '#a855f7',
      summary: 'Raids the 40–50m outside weed wall & inflows at dawn/dusk; retreats to 7–11m offshore humps in bright midday; schools 8–15m humps in winter.'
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
      if (log.speciesId === speciesId) spW = 1.0;
      else if ((speciesId === 'large_pike' || speciesId === 'small_pike') && (log.speciesId === 'large_pike' || log.speciesId === 'small_pike')) {
        spW = 0.55;
      }

      const startH = Number(log.startHour ?? 6);
      const endH = Number(log.endHour ?? 19);
      const inHour = hourInLogRange(hr, startH, endH);
      const hrW = inHour ? 1.0 : 0.25;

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

  function computeActivityAndSpawning(limno, speciesId, light, fieldLogs = []) {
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

    if (speciesId === 'large_pike' || speciesId === 'small_pike') {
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
    } else if (speciesId === 'perch') {
      if (allowPerchSpawn && t >= 7.2 && t < 9.2) {
        spawningPhase = 'Pre-Spawn Staging';
        spawningCode = 'prespawn';
        spawningNote = `Water (${t}°C) nearing Perch 9–14°C threshold; schools stage on 6–10m shelves outside bays.`;
        spawnFeedAdj = 8;
      } else if (allowPerchSpawn && t >= 9.2 && t <= 14.2) {
        spawningPhase = 'Active Spawning (9–14°C)';
        spawningCode = 'spawning';
        spawningNote = `Peak Perch spawning (egg ribbons laid over 15–50m weeds & brush): schools hug shallow cover (2–6m) with selective bites.`;
        spawnFeedAdj = -12;
      } else if (allowPerchSpawn && t > 14.2 && t <= 16.2) {
        spawningPhase = 'Post-Spawn Dispersal';
        spawningCode = 'postspawn';
        spawningNote = 'Post-spawn perch regroup onto 40–50m weed edges and offshore humps.';
        spawnFeedAdj = 10;
      } else if (limno.regime === 'winter') {
        spawningPhase = 'Winter Tight Schooling';
        spawningNote = 'Winter perch school tightly on 8–15m humps; short bite windows around midday or twilight.';
      } else if (limno.regime === 'autumn_turnover') {
        spawningPhase = 'Autumn Feeding Schools';
        spawningNote = 'Turnover mixes oxygen top-to-bottom, driving active perch schooling.';
        spawnFeedAdj = 10;
      }
    } else if (speciesId === 'zander') {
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

    // Diurnal window + light sensitivity
    if (speciesId === 'zander') {
      if (light.isTwilight || light.isNight) score += 16;
      else if (light.phase === 'bright') score -= 16;
      else if (light.phase === 'overcast') score += 5;
    } else if (speciesId === 'perch') {
      if (light.isTwilight) score += 16;
      else if (light.isNight) score -= 22;
      else if (light.phase === 'overcast') score += 6;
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
    const isPhysoclist = speciesId === 'perch' || speciesId === 'zander';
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
      score += speciesId === 'perch' && (limno.runoffIndex || 0) > 0.65 ? -3 : Math.min(6, Math.round(inflowSurge * 5));
    }
    if ((limno.runoffIndex || 0) > 0.55) {
      score += speciesId === 'zander' ? 5 : speciesId === 'perch' ? -6 : 1;
    }
    const lunar = limno.lunar;
    if (lunar) {
      const solBoost = Math.round((lunar.solunarScore || 0) * 5);
      score += solBoost;
      if (light.isNight && speciesId === 'zander') {
        score += (lunar.nightMoonLux || 0) < 0.06 ? 6 : -3;
      }
    }

    const logCal = computeFieldLogActivityAdjustment(limno, speciesId, light, fieldLogs);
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

    let cadenceAdvice = '';
    if (score <= 42) {
      cadenceAdvice = speciesId === 'zander' || speciesId === 'perch'
        ? 'Fish are passive: downsize plastics (5–8 cm), hug bottom structure/bluffs tightly, and use long 3–6s dead-stick pauses on dropshot or light jigs.'
        : 'Weather shifts have suppressed chase drive: switch to suspending jerkbaits or neutral-buoyancy swimbaits with 4–8s pauses right on drop edges.';
    } else if (score >= 70) {
      cadenceAdvice = 'High activity window: cover water faster with search baits (10–16 cm paddle-tails, spinnerbaits, crankbaits) along windward outside weed edges and inflows.';
    } else {
      cadenceAdvice = 'Moderate retrieve cadence: work medium-paced swimbaits or stepped jigs along contour breaks, pausing briefly near cover transitions.';
    }

    return {
      activityScore: score,
      activityLabel,
      activityTier,
      spawningPhase,
      spawningCode,
      spawningNote,
      fieldLogDelta: logCal.delta,
      fieldLogCount: logCal.matchedCount,
      weatherRationale: reasons.join(' '),
      cadenceAdvice
    };
  }

  function evaluateSpeciesCloudField(bath, limno, speciesId, options = {}) {
    const { cols, rows, inside, depth, shoreDist, slope, weedDensity, weedEdgeScore, reedDensity, hardBottom, inflowWeight, nwCoolingWeight, basinFactor, baseTurbidity, sandyFloor, landmarkM } = bath;
    const isShallow = bath.ecoType === 'shallow_vegetated' || (bath.maxDepthCap && bath.maxDepthCap <= 6);
    const isAlgeti = bath.lakeId === 'algeti_reservoir';
    const isLisi = bath.lakeId === 'lisi_lake';
    const isTurtle = bath.lakeId === 'turtle_lake';
    const total = cols * rows;
    const raw = new Float32Array(total);
    const turbidityField = new Float32Array(total);
    const fieldLogs = Array.isArray(options.fieldLogs) ? options.fieldLogs : [];
    const windFields = bath.computeWindFields(limno.liveWindSpeed, limno.liveWindDir);
    const light = getLightContext(limno, options.lightOverride);
    const activity = computeActivityAndSpawning(limno, speciesId, light, fieldLogs);

    // Pre-project field logs to meter coordinates for fast spatial calibration
    const logsM = fieldLogs
      .filter((l) => Number.isFinite(Number(l.lat)) && Number.isFinite(Number(l.lon)))
      .map((l) => {
        const [lx, ly] = bath.toMeters(Number(l.lon), Number(l.lat));
        const spMatch = l.speciesId === speciesId ? 1.0
          : ((speciesId === 'large_pike' || speciesId === 'small_pike') && (l.speciesId === 'large_pike' || l.speciesId === 'small_pike')) ? 0.5 : 0.2;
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
    const isPassive = activity.activityScore <= 44;
    const pressMod = limno.pressureDelta12h < -1.2 ? 1.08 : isPassive ? 0.90 : 1.0;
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

    // Optimal depth target readout for HUD
    let targetDepthLabel = '';
    let keyDriverNote = '';

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (!inside[i]) continue;
      const d = depth[i];
      const sd = shoreDist[i];
      const sl = slope[i];
      const wd = weedDensity[i];
      const we = weedEdgeScore[i];
      const hb = hardBottom[i];
      const infBase = inflowWeight[i];
      const inf = Math.min(1.4, infBase * (1 + inflowSurge * 0.65));
      const nwc = nwCoolingWeight[i];
      const windw = windFields.windward[i];
      const leew = windFields.leeward[i];
      const bFac = basinFactor[i]; // 0 SE -> 1 NW
      const sandy = sandyFloor ? sandyFloor[i] : 0;
      const baseTurb = baseTurbidity ? baseTurbidity[i] : 0.18;
      const waveResusp = waveResuspArr ? waveResuspArr[i] : 0;
      const nearShoreRunoff = Math.exp(-sd / 155) * runoffIndex * 0.36;
      const inflowMud = inf * inflowSurge * 0.22;
      // Orbital wave bottom stirring + windward bank wave churn + rain runoff mud + inflow sediment
      let turb = clamp01(baseTurb + waveResusp * (0.24 + sandy * 0.24) + windw * windActive * (0.09 + sandy * 0.10) + nearShoreRunoff + inflowMud);
      let chlProdBoost = 1.0;
      const satSample = sampleSentinelAt(c, r);
      if (satSample) {
        // Blend live Sentinel-2 10m NDTI water clarity + NDCI chlorophyll forage productivity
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

      // Beer-Lambert underwater light intensity at active depth
      const kd = 0.12 + 0.50 * turb;
      const opticalDepth = Math.min(d, speciesId === 'perch' ? 9.5 : speciesId === 'zander' ? 11.5 : 8.5);
      const cellLux = light.surfaceLux * Math.exp(-kd * opticalDepth);

      // Evaluate temperature & DO at the bottom / target water layer of this cell
      // In summer stratification, pelagic pike can suspend at thermocline depth over deeper water
      const colBottom = limno.getColumnAt(d, inf, nwc);
      let score = 0;

      const reed = reedDensity ? reedDensity[i] : 0;
      const weedShadeInterior = Math.max(wd * (1 - we * 0.40), reed * 0.85);
      // Submerged & cove weed pockets create canopy shade during bright midday and edge ambush seams at dawn/dusk
      const coverPocketScore = brightSun * weedShadeInterior * 0.85 + twilightAmbush * we * 0.95;

      if (speciesId === 'large_pike') {
        if (isShallow) {
          // Shallow Vegetated Reed Lakes (Eklov 1997; Skov & Koed 2004):
          // Large pike ambush along outer reedbed-to-open-water ecotones & tuck into shaded pockets in bright sun;
          // during summer heat (summer_shallow), avoid oxygen-depleted dense shallow reed interiors (<1.2m).
          const stagnantReedPenalty = (limno.regime === 'summer_shallow' && reed > 0.50 && d < 1.35) ? 0.42 : 1.0;
          const targetZ = light.isTwilight ? (isTurtle ? 2.1 : 2.3) : light.isNight ? (isTurtle ? 2.6 : 2.9) : (isTurtle ? 2.8 : 3.1);
          const depthBand = gauss(d, targetZ, isTurtle ? 0.95 : 1.15);
          const middayShadeHide = brightSun * (0.24 * wd * (1 - reed * 0.4));
          const ecotone = 0.34 + (0.48 + 0.28 * twilightAmbush) * we + middayShadeHide + 0.26 * hb + 0.22 * sl + 0.28 * inf + 0.16 * windw * windActive;
          score = depthBand * ecotone * stagnantReedPenalty;
        } else if (limno.regime === 'summer_stratified') {
          // Pierce et al. (2013) + Chapman & Mackay (1984): Large pike suspend along thermocline, but raid/stage in cove weed edges at low light/overcast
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
      } else if (speciesId === 'small_pike') {
        if (isShallow) {
          // Skov & Koed (2004) / Eklov (1997): Sub-adult pike hide inside emergent reeds & submerged macrophytes in bright glare,
          // shifting to outer weed edges during dawn/dusk hunting windows.
          const summerDOGuard = (limno.regime === 'summer_shallow' && d < 0.9 && reed > 0.65) ? 0.55 : 1.0;
          const targetZ = light.isTwilight ? 1.4 : light.isNight ? 2.1 : 1.7;
          const depthBand = gauss(d, targetZ, 0.85);
          const vegCover = 0.26 + (0.44 + 0.30 * brightSun) * weedShadeInterior + (0.36 + 0.30 * twilightAmbush) * we + 0.22 * inf + 0.16 * hb;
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
          // Winter: bright afternoon sun draws 45-65cm pike into sheltered cove weed fringes; harsh light pushes deeper to ledges
          const afternoonWeedBoost = light.afternoonWarmth * 0.36 * (0.4 + 0.6 * Math.max(we, wd));
          const targetZ = light.isTwilight ? 6.2 : light.isNight ? 10.2 : 8.0 - light.afternoonWarmth * 1.6;
          const depthBand = gauss(d, targetZ, 2.9);
          const coverScore = 0.34 + (0.34 + 0.30 * twilightAmbush) * we + (0.14 + 0.22 * brightSun) * wd + 0.32 * sl + 0.26 * leew * (0.4 + 0.6 * harshWind) + 0.18 * inf + afternoonWeedBoost;
          score = depthBand * coverScore;
        }
      } else if (speciesId === 'perch') {
        if (isShallow) {
          // Persson & Eklov (1995) & Eklov (1997): In shallow pike-dominated vegetated lakes, perch partition toward
          // piers, gravel/hard shelves, and outer open-water bowls (2.2-3.8m) away from dense reed ambush walls.
          const pikeAvoid = 1.0 - Math.max(0, reed - 0.35) * 0.75;
          const twilightMargin = gauss(d, 2.0, 0.8) * (0.35 + 0.50 * we + 0.35 * hb + 0.25 * inf);
          const openBowl = gauss(d, isTurtle ? 2.9 : 3.2, 0.95) * (0.38 + 0.55 * hb + 0.28 * sl);
          const tWeight = light.isTwilight ? 0.78 : light.isNight ? 0.18 : light.lowLightScore * 0.55;
          score = (tWeight * twilightMargin + (1 - tWeight * 0.65) * openBowl) * pikeAvoid * (1 + 0.22 * windw * windActive);
        } else if (isAlgeti) {
          // Canyon reservoir perch: stack on rocky points & creek coves at bright day, raiding NAPR delta brush & creek shelves at low light
          const shallowPoint = gauss(d, 5.2, 2.7) * (0.34 + 0.48 * hb + 0.48 * we + 0.22 * coverPocketScore + 0.34 * sl + 0.30 * inf);
          const deepPoint = gauss(d, 11.2, 3.6) * (0.34 + 0.60 * hb + 0.38 * sl + 0.16 * we);
          const tWeight = light.isTwilight ? 0.88 : light.isNight ? 0.20 : light.lowLightScore * 0.68;
          score = (tWeight * shallowPoint + (1 - tWeight * 0.68) * deepPoint) * (1 + 0.24 * windw * windActive);
        } else if (limno.regime === 'winter') {
          const twilightWall = gauss(d, 7.0, 2.5) * (0.30 + 0.64 * we + 0.25 * inf);
          const deepHumps = gauss(d, 11.8, 3.4) * (0.32 + 0.54 * hb + 0.35 * sl + 0.20 * leew * harshWind);
          const tWeight = light.isTwilight ? 0.75 : light.isNight ? 0.12 : 0.24;
          score = tWeight * twilightWall + (1 - tWeight * 0.65) * deepHumps;
        } else {
          // Perch raid outer weed walls at dawn/dusk/overcast, and seek shaded weed edges + offshore humps at bright midday
          const shallowWeedWall = gauss(d, 4.6, 2.1) * (0.34 + 0.74 * we + 0.18 * coverPocketScore + 0.26 * inf);
          const middayHumps = gauss(d, 9.4, 2.6) * (0.32 + 0.58 * hb + 0.34 * sl + 0.18 * we);
          const activeWall = light.isTwilight ? 0.96 : light.isNight ? 0.25 : light.lowLightScore * 0.76;
          const windBonus = 1 + 0.24 * windw * windActive;
          score = (activeWall * shallowWeedWall + (1 - activeWall * 0.72) * middayHumps) * windBonus;
        }
      } else if (speciesId === 'zander') {
        const weedPenalty = 1.0 - wd * 0.90;
        const cleanOutsideCorridor = isAlgeti
          ? Math.exp(-0.5 * Math.pow((sd - 42) / 22, 2))
          : Math.exp(-0.5 * Math.pow((sd - 66) / 18, 2));
        const localDimness = Math.max(light.lowLightScore, clamp01((turb - 0.30) / 0.45));
        // Under low-light dusk/night or wind haze, Zander patrol right along hard-bottom perimeters outside weed walls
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
      if (activity.spawningCode === 'spawning') {
        if (speciesId === 'large_pike' || speciesId === 'small_pike') {
          // Pike spawning: shallow 1.2-4.5m sheltered coves & inner/outer 15-50m weed belt
          const spawnZone = gauss(d, 2.8, 1.8) * (0.4 + 0.6 * wd + 0.35 * we + 0.3 * leew);
          score = score * 0.35 + spawnZone * 0.85;
        } else if (speciesId === 'perch') {
          // Perch spawning: 2-6m submerged weeds & brush
          const spawnZone = gauss(d, 4.0, 2.0) * (0.35 + 0.7 * wd + 0.4 * we);
          score = score * 0.4 + spawnZone * 0.75;
        } else if (speciesId === 'zander') {
          // Zander nesting: 3-8m clean hard gravel/stone shelves outside dense weeds
          const spawnZone = gauss(d, 5.2, 2.4) * (1 - wd * 0.85) * (0.35 + 0.75 * hb);
          score = score * 0.45 + spawnZone * 0.7;
        }
      } else if (isPassive) {
        // Passive cold-front lockjaw: predators tighten onto steep slopes, hard bottom, or dim foggy cover
        const shelterFactor = speciesId === 'zander' ? Math.max(sl, hb * 0.85, sandy * 0.75) : Math.max(sl, hb * 0.85);
        score *= (0.72 + 0.48 * shelterFactor);
      }

      // Optical Light Intensity & Water Clarity Ecology (Bergman 1988, Diehl 1988, Pike/Zander studies)
      if (speciesId === 'perch') {
        // Visual daylight predator: thrives in bright/neutral clear water, penalized heavily in foggy/dark water
        const clarityFactor = Math.max(0.24, 1.0 - Math.max(0, turb - 0.28) * 0.88);
        const luxFactor = light.isNight
          ? 0.55
          : (0.45 + 0.72 * clamp01(cellLux / 0.45));
        score *= clarityFactor * luxFactor;
      } else if (speciesId === 'zander') {
        // Low-light tapetum lucidum specialist: thrives in dim underwater lux & foggy sandy upper Small Sea
        const glarePenalty = cellLux > 0.38 ? Math.max(0.38, 1.0 - (cellLux - 0.38) * 1.15) : 1.0;
        const fogAdvantage = 1.0 + Math.min(0.68, turb * 0.72) * (light.surfaceLux >= 0.35 ? 1.25 : 0.60);
        // Sandy transition in foggy upper Small Sea acts as prime daytime Zander refuge under bright/neutral skies
        const sandyFogBoost = (sandy > 0.30 && light.surfaceLux >= 0.30) ? (1.0 + sandy * 0.48) : 1.0;
        score *= glarePenalty * fogAdvantage * sandyFogBoost;
      } else {
        // Northern Pike: neutral/overcast ambush hunter; uses moderate fog seams (~0.35-0.65) as cover, slight drop in extreme fog/dark
        const neutralSweetSpot = 0.85 + 0.32 * gauss(cellLux, 0.28, 0.22);
        const fogAmbush = turb > 0.78 ? 0.86 : (turb >= 0.32 ? 1.0 + (0.68 - Math.abs(turb - 0.48)) * 0.22 : 1.0);
        score *= neutralSweetSpot * fogAmbush;
      }

      raw[i] = clamp01(score * pressMod * chlProdBoost * logSpatialMult);
      }
    }

    // Build species-specific status notes (adapted to shallow vegetated vs deep canyon/basin ecology)
    if (isShallow) {
      const reedTxt = isLisi ? 'OSM reedbed ecotone & open bowl' : 'Mtatsminda shaded drop & pier pilings';
      if (speciesId === 'large_pike') {
        targetDepthLabel = light.isTwilight ? '1.4–2.9 m (Reed Edge)' : `2.2–${bath.maxDepthCap || 3.8} m (Ecotone / Bowl)`;
        keyDriverNote = `Eklöv (1997) shallow vegetated model (~${limno.estSurfTemp}°C): large pike ambush along the ${reedTxt}, avoiding warm shallow dead-reed pockets.`;
      } else if (speciesId === 'small_pike') {
        targetDepthLabel = '0.8–2.4 m (Reeds & Macrophytes)';
        keyDriverNote = `Skov & Koed (2004): 45–65cm pike hold inside emergent reed margins & submerged weed gaps (0.8–2.4m) to ambush prey and avoid larger pike.`;
      } else {
        targetDepthLabel = light.isTwilight ? '1.3–2.6 m (Pier / Reed Margin)' : `2.1–${bath.maxDepthCap || 3.6} m (Open Bowl / Piers)`;
        keyDriverNote = `Persson & Eklöv (1995): perch shift away from dense pike reedbeds toward pier pilings, gravel shelves & wind-oxygenated central pockets.`;
      }
    } else if (speciesId === 'large_pike') {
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
    } else if (speciesId === 'small_pike') {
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
    } else if (speciesId === 'perch') {
      if (isAlgeti) {
        targetDepthLabel = light.lowLightScore >= 0.65 ? '3.5–8.5 m (Canyon Points / Inlet)' : '7–14 m (Canyon Rock Drops)';
        keyDriverNote = `${light.label}: Algeti perch stack along rocky canyon spurs, south creek coves & the oxygenated western river shelf.`;
      } else if (limno.regime === 'winter') {
        targetDepthLabel = light.isTwilight ? '5.5–10 m (Twilight Ledges)' : '8.5–15 m (Offshore Humps)';
        keyDriverNote = `Cold water (~${limno.estSurfTemp}°C) packs perch onto offshore humps, lifting slightly onto ledges at twilight.`;
      } else if (light.lowLightScore >= 0.65) {
        targetDepthLabel = '3–7 m (40–50m Weed Edge)';
        keyDriverNote = `${light.label}: perch push onto the 40–50m outside weed edge & inflows to ambush bleak.`;
      } else {
        targetDepthLabel = '7–11.5 m (Offshore Humps)';
        keyDriverNote = `${light.label}: perch pull off the weed wall onto 7–11m offshore humps & steep shelf breaks.`;
      }
    } else if (speciesId === 'zander') {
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
    const normDiv = Math.max(0.32, maxVal);
    for (let i = 0; i < total; i++) {
      if (!inside[i]) continue;
      // Gentle gamma curve keeps low-concentration peripheral wisps visible while brightening cores
      const norm = clamp01(smoothed[i] / normDiv);
      cloudField[i] = norm < 0.09 ? 0 : Math.pow(norm, 1.15);
    }

    // Extract Top Live Fishing Area Suggestions & Safe Shore Wind-Sheltered Outlines
    const suggestions = extractCloudAreaSuggestions(bath, cloudField, windFields, turbidityField, limno, speciesId, light, landmarkM);
    const shoreSpots = computeShoreFishingSpots(bath, windFields, cloudField, limno);

    return {
      speciesId,
      meta: SPECIES_META[speciesId],
      cloudField,
      turbidityField,
      windFields,
      light,
      activity,
      targetDepthLabel,
      keyDriverNote,
      suggestions,
      shoreSpots
    };
  }

  function computeShoreFishingSpots(bath, windFields, cloudField, limno) {
    const poly = bath.polyM;
    const n = poly.length;
    if (n < 3) return [];

    const windSpeed = limno.liveWindSpeed || 0;
    const wx = windFields.wx;
    const wy = windFields.wy;
    // Upwind unit vector (direction from shoreline toward where wind arrives FROM)
    const ux = -wx;
    const uy = -wy;

    const rawSegs = [];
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
      // Evaluate castable water scaled cleanly to lake size (18-52m on tiny lakes, 40-90m on large reservoirs)
      const castDists = (bath.lakeSpanM && bath.lakeSpanM < 650)
        ? [16, 30, 48]
        : (bath.lakeSpanM && bath.lakeSpanM < 1500)
          ? [24, 45, 70]
          : [40, 65, 90];
      const probeNearM = Math.max(8, Math.round(castDists[0] * 0.6));
      if (!bath.sampleAtMeters(mx + nx * probeNearM, my + ny * probeNearM)) {
        if (bath.sampleAtMeters(mx - nx * probeNearM, my - ny * probeNearM)) {
          nx = -nx;
          ny = -ny;
        }
      }

      const backWindDot = wx * nx + wy * ny;
      const topo = bath.upwindRidgeShelter ? bath.upwindRidgeShelter(mx, my, ux, uy) : { shelter: 0, peakDh: 0 };
      const ridgeShelter = topo.shelter || 0;

      const s1 = bath.sampleAtMeters(mx + nx * castDists[0], my + ny * castDists[0]);
      const s2 = bath.sampleAtMeters(mx + nx * castDists[1], my + ny * castDists[1]);
      const s3 = bath.sampleAtMeters(mx + nx * castDists[2], my + ny * castDists[2]);
      let castFish = 0;
      let castDepth = 0;
      for (const s of [s1, s2, s3]) {
        if (s) {
          castFish = Math.max(castFish, cloudField[s.idx] || 0);
          castDepth = Math.max(castDepth, s.depth || 0);
        }
      }
      const depthNorm = Math.min(8.0, bath.maxDepthCap || 8.0);
      const shoreQuality = 0.65 * castFish + 0.35 * clamp01(castDepth / depthNorm);

      // Actual open-water upwind fetch & SMB incoming wave height at castable nearshore zone
      const shoreFetchM = bath.computeWaterFetchAt ? bath.computeWaterFetchAt(mx + nx * 35, my + ny * 35, ux, uy) : 100;
      const effWindAtBank = windSpeed * (1 - 0.55 * ridgeShelter);
      const shoreWaveM = (bath.smbWaveMetrics && backWindDot < 0.25)
        ? bath.smbWaveMetrics(effWindAtBank, shoreFetchM, Math.max(1.5, castDepth)).hs
        : 0;
      const wavePenalty = clamp01((shoreWaveM - 0.14) / 0.32) * 0.24;

      let rawScore;
      if (windSpeed < 6) {
        // Light/calm wind: gentle wind-from-back + hill shelter + fishable water
        rawScore = 0.22 + backWindDot * 0.34 + ridgeShelter * 0.14 + (shoreQuality - 0.30) * 0.35;
      } else {
        // Moderate to strong wind: wind at back + mountain/ridge wind-block + wave fetch determine shore safety
        const windFactor = clamp01((windSpeed - 6) / 24);
        const windWeight = Math.min(0.92, 0.50 + windFactor * 0.34);
        const ridgeBonus = ridgeShelter * (0.24 + windFactor * 0.24);
        // Flat open plains/dams lose stability in stronger gusts unless wind is squarely at back
        const flatExposurePenalty = (1 - ridgeShelter) * windFactor * Math.max(0, 0.45 - backWindDot) * 0.18;
        rawScore = backWindDot * windWeight + ridgeBonus - flatExposurePenalty - wavePenalty + (shoreQuality - 0.30) * 0.30;
      }

      rawSegs.push({
        ax: pA[0], ay: pA[1],
        bx: pB[0], by: pB[1],
        mx, my, nx, ny,
        backWindDot,
        ridgeShelter,
        peakDh: topo.peakDh || 0,
        shoreQuality,
        rawScore
      });
    }

    // Circular smoothing along shoreline so green & yellow outlines form clean continuous runs
    const out = [];
    const radius = 4;
    for (let i = 0; i < n; i++) {
      let sumScore = 0;
      let sumDot = 0;
      let sumShelter = 0;
      let wTot = 0;
      for (let k = -radius; k <= radius; k++) {
        const j = (i + k + n) % n;
        const w = radius + 1 - Math.abs(k);
        sumScore += rawSegs[j].rawScore * w;
        sumDot += rawSegs[j].backWindDot * w;
        sumShelter += rawSegs[j].ridgeShelter * w;
        wTot += w;
      }
      const avgScore = sumScore / wTot;
      const avgDot = sumDot / wTot;
      const avgShelter = sumShelter / wTot;

      let tier = 'avoid';
      if (windSpeed < 6) {
        tier = (avgScore >= 0.30 && (avgDot >= 0.10 || avgShelter >= 0.32)) ? 'best' : 'okay';
      } else {
        // True best spot requires leeward bank OR strong mountain lee protection without oncoming lake waves
        const strongBackWithHill = avgDot >= 0.22 && avgScore >= 0.27 && (avgShelter >= 0.12 || avgDot >= 0.50);
        const deepMountainLee = avgShelter >= 0.48 && avgDot >= 0.04 && avgScore >= 0.30;
        if (strongBackWithHill || deepMountainLee) {
          tier = 'best';
        } else if ((avgDot >= -0.16 && avgScore >= -0.05) || (avgShelter >= 0.32 && avgDot >= -0.26 && avgScore >= 0.06)) {
          tier = 'okay';
        }
      }

      if (tier !== 'avoid') {
        out.push({
          ax: rawSegs[i].ax,
          ay: rawSegs[i].ay,
          bx: rawSegs[i].bx,
          by: rawSegs[i].by,
          nx: rawSegs[i].nx,
          ny: rawSegs[i].ny,
          tier,
          backWindDot: Number(avgDot.toFixed(2)),
          ridgeShelter: Number(avgShelter.toFixed(2))
        });
      }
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
      } else if (speciesId === 'perch' && avgTurb < 0.30) {
        reasons.push(`clear high-visibility water (${light.label})`);
      }
      if (avgInf > 0.35) reasons.push('oxygenated river inflow seam');
      if (avgWe > 0.45 && speciesId !== 'zander') reasons.push('40–50m outside weed ambush edge');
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
          : 'Weedless spoons, chatterbaits & jerkbaits ticking the 40–50m outside weed edge.',
        perch: light.lowLightScore >= 0.65 && limno.regime !== 'winter'
          ? 'Dropshot, small inline spinners & 5–7 cm shads along the outer weed edge.'
          : 'Vertical jigging, Carolina/dropshot rigs (7–12g) tight to bottom contours & humps.',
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
      } else if (speciesId === 'perch') {
        if (bath.ecoType === 'shallow_vegetated') {
          const targetZ = Math.min(bottomDepth, light.isTwilight ? 1.8 : 2.9);
          const depthPref = gauss(zVal, targetZ, 0.85);
          zScore = doScore * (depthPref * 0.56 + nearBottom * 0.44);
        } else if (limno.regime === 'winter') {
          const targetZ = light.isTwilight ? 7.2 : light.isNight ? 12.2 : 11.2;
          const depthPref = gauss(zVal, Math.min(bottomDepth, targetZ), 2.9);
          zScore = doScore * (depthPref * 0.52 + nearBottom * 0.48);
        } else {
          const targetZ = light.isTwilight ? Math.min(bottomDepth, 4.8) : light.isNight ? Math.min(bottomDepth, 10.5) : Math.min(bottomDepth, 9.4 - light.lowLightScore * 2.5);
          const depthPref = gauss(zVal, targetZ, 2.5);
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

    // Expand contiguous good span around anchor (within 6 pts of anchor score, max 4h)
    const pos = samples.indexOf(anchor);
    let startPos = pos;
    let endPos = pos;
    while (startPos > 0 && (pos - startPos) < 2 && samples[startPos - 1].act.activityScore >= anchor.act.activityScore - 6) {
      startPos--;
    }
    while (endPos < samples.length - 1 && (endPos - pos) < 2 && samples[endPos + 1].act.activityScore >= anchor.act.activityScore - 6) {
      endPos++;
    }

    const sDate = samples[startPos].date;
    const eDate = new Date(samples[endPos].date.getTime() + 3600 * 1000);
    const nowRef = new Date(h.time[startIdx]);
    const dayDiff = Math.round((new Date(sDate.getFullYear(), sDate.getMonth(), sDate.getDate()) - new Date(nowRef.getFullYear(), nowRef.getMonth(), nowRef.getDate())) / 86400000);
    const dayLabel = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : sDate.toLocaleDateString(undefined, { weekday: 'short' });
    const fmtH = (d) => `${String(d.getHours()).padStart(2, '0')}:00`;

    const reasons = [];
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
