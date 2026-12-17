// Main application controller for Tbilisi Sea Scanner
(function () {
  const I18N = window.TbilisiI18n || {
    getLang: () => 'en',
    setLang: () => {},
    t: (k) => k,
    trCardinal: (c) => c,
    localizeText: (s) => s,
    applyDOMTranslations: () => {}
  };
  const tr = (k, v) => I18N.t(k, v);
  const loc = (s) => I18N.localizeText(s);
  const lakeDisplayName = (cfg) => tr(`lake_full_${cfg.id || 'tbilisi_sea'}`);
  const speciesDisplayName = (spId) => tr(`sp_${spId === 'perch' ? 'big_perch' : spId}_full`);
  const defaultSonarStatusLabel = (id) => {
    const map = {
      algeti_reservoir: 'Fish Deeper Canyon Overlay',
      turtle_lake: 'Calibrated 0–3.6m (Deeper Filtered)',
      lisi_lake: 'OSM Reedbeds + 0–4m Basin',
      bazaleti_lake: 'Plateau 0–7m · NAPR Reeds & Piers',
      tbilisi_sea: 'C-MAP Genesis + Fish Deeper Unified'
    };
    return loc(map[id] || map.tbilisi_sea);
  };
  const unitM = () => (I18N.getLang() === 'ru' ? 'м' : I18N.getLang() === 'ka' ? 'მ' : 'm');
  const unitKmh = () => (I18N.getLang() === 'ru' ? 'км/ч' : I18N.getLang() === 'ka' ? 'კმ/სთ' : 'km/h');

  const DEFAULT_LAKE_ID = 'tbilisi_sea';
  const getLakeCfg = (id) => (window.LAKE_REGISTRY && window.LAKE_REGISTRY[id]) || window.TBILISI_DATA;
  let bath = window.TbilisiBathymetry.createBathymetryGrid(getLakeCfg(DEFAULT_LAKE_ID));
  const canvas = document.getElementById('chartCanvas');
  const mapStage = document.getElementById('mapStage');
  const renderer = window.TbilisiRenderer.createMapRenderer(canvas, bath);

  const state = {
    lakeId: DEFAULT_LAKE_ID,
    lakeConfig: getLakeCfg(DEFAULT_LAKE_ID),
    speciesId: 'large_pike',
    weatherData: window.TbilisiWeather.generateFallbackWeather(new Date()),
    weatherCache: {},
    timeOffsetHours: 0,
    todMinutes: null, // null = current live local time; 0..1425 when sliding Time of Day
    twoFingerNav: true, // Google Maps style: 2 fingers pan & pinch-zoom on mobile while 1 finger scrolls page
    overrides: {
      windSpeed: null,
      windDir: null,
      forcedSurfTemp: null,
      seasonHint: null,
      lightOverride: 'auto'
    },
    limno: null,
    sentinel2: null,
    sentinel2Cache: {},
    cloudResult: null,
    selectedAreaRank: null,
    hoverSample: null,
    clickedCoords: null,
    clickedSpot: null,
    fieldLogs: [],
    nextWindow: null,
    fiveDayWindows: [],
    fiveDayCacheKey: '',
    fiveDayOpen: false,
    baseMapMode: 'napr',
    animPhase: 0,
    gpsEnabled: false,
    userLocation: null,
    phoneHeading: null,
    pitchDeg: 0,
    hasCompassSensor: false,
    layers: {
      clouds: true,
      shoreSpots: true,
      weeds: true,
      fog: true,
      contours: true,
      bathymetry: true,
      wind: true,
      labels: true,
      logs: true,
      baseMap: true
    }
  };

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const rect = mapStage.getBoundingClientRect();
    canvas.width = Math.max(300, Math.floor(rect.width * dpr));
    canvas.height = Math.max(300, Math.floor(rect.height * dpr));
  }

  function buildCloudRampCSS(stops) {
    const cssStops = stops.map(([pos, [r, g, b, a]]) => {
      const alpha = Math.max(0.08, a / 255).toFixed(2);
      return `rgba(${r},${g},${b},${alpha}) ${Math.round(pos * 100)}%`;
    });
    return `linear-gradient(90deg, ${cssStops.join(', ')})`;
  }

  function getCurrentLocalMinutes() {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }

  function formatMinutesHHMM(mins) {
    const m = ((Math.round(mins) % 1440) + 1440) % 1440;
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function getActiveLakeLogs() {
    return state.fieldLogs.filter((l) => (l.lakeId || 'tbilisi_sea') === state.lakeId);
  }

  function recomputeModel() {
    const baseIdx = state.weatherData.currentIndex ?? (state.weatherData.hourly.time.length - 48);
    let todHourShift = 0;
    if (state.todMinutes !== null) {
      const baseHour = new Date(state.weatherData.hourly.time[baseIdx]).getHours();
      const targetHour = Math.floor(state.todMinutes / 60);
      todHourShift = targetHour - baseHour;
    }
    const targetIdx = Math.max(24, Math.min(state.weatherData.hourly.time.length - 1, baseIdx + state.timeOffsetHours + todHourShift));

    const ov = {};
    if (state.overrides.windSpeed !== null) ov.windSpeed = state.overrides.windSpeed;
    if (state.overrides.windDir !== null) ov.windDir = state.overrides.windDir;
    if (state.overrides.forcedSurfTemp !== null) ov.forcedSurfTemp = state.overrides.forcedSurfTemp;
    if (state.overrides.seasonHint !== null) ov.seasonHint = state.overrides.seasonHint;
    ov.timeMinutes = state.todMinutes !== null ? state.todMinutes : getCurrentLocalMinutes();

    const lakeLogs = getActiveLakeLogs();

    // Anchor water surface temperature using most recent field log temperature (<= 14 days old)
    if (lakeLogs.length > 0 && state.overrides.forcedSurfTemp === null) {
      const nowMs = Date.now();
      let bestAnchor = null;
      for (const lg of lakeLogs) {
        if (typeof lg.waterTemp === 'number' && Number.isFinite(lg.waterTemp) && lg.date) {
          const ageDays = Math.max(0, (nowMs - new Date(lg.date).getTime()) / 86400000);
          if (ageDays <= 14 && (!bestAnchor || ageDays < bestAnchor.ageDays)) {
            bestAnchor = { temp: lg.waterTemp, ageDays };
          }
        }
      }
      if (bestAnchor) ov.waterTempAnchor = bestAnchor;
    }

    state.limno = window.TbilisiWeather.computeLimnologyModel(state.weatherData, targetIdx, ov, state.lakeConfig);
    state.limno.sentinel2 = state.sentinel2 || null;
    state.cloudResult = window.TbilisiEcology.evaluateSpeciesCloudField(
      bath,
      state.limno,
      state.speciesId,
      { lightOverride: state.overrides.lightOverride, fieldLogs: lakeLogs, sentinel2: state.sentinel2 }
    );
    state.nextWindow = window.TbilisiEcology.findNextGoodWindow(
      state.weatherData,
      targetIdx,
      state.speciesId,
      ov,
      lakeLogs,
      state.lakeConfig
    );
    const cacheKey = `${state.lakeId}|${state.weatherData.fetchedAt}|${state.speciesId}|${state.overrides.windSpeed}|${state.overrides.windDir}|${state.overrides.forcedSurfTemp}|${state.overrides.seasonHint}|${state.overrides.lightOverride}|${lakeLogs.length}`;
    if (state.fiveDayCacheKey !== cacheKey) {
      state.fiveDayCacheKey = cacheKey;
      state.fiveDayWindows = window.TbilisiEcology.findFiveDayWindows(
        state.weatherData,
        baseIdx,
        state.speciesId,
        { ...ov, lightOverride: state.overrides.lightOverride },
        lakeLogs,
        state.lakeConfig
      );
    }
    if (state.clickedCoords) {
      state.clickedSpot = window.TbilisiEcology.analyzeClickedSpot(
        bath,
        state.limno,
        state.cloudResult,
        state.clickedCoords.mx,
        state.clickedCoords.my
      );
    } else {
      state.clickedSpot = null;
    }
    renderer.updateCloudTexture(state.cloudResult);
    updateUI();
  }

  function renderClickedSpotCard() {
    const card = document.getElementById('clickedSpotCard');
    const body = document.getElementById('clickedSpotBody');
    const clearBtn = document.getElementById('btnClearSpot');
    const sp = state.clickedSpot;

    if (!sp) {
      card.classList.remove('active');
      clearBtn.style.display = 'none';
      body.className = 'spot-empty';
      const lakeName = lakeDisplayName(state.lakeConfig);
      body.textContent = tr('click_empty_tpl', { lake: lakeName });
      return;
    }

    card.classList.add('active');
    clearBtn.style.display = 'inline-block';
    body.className = '';
    const lang = I18N.getLang();
    const L = {
      btmShore: lang === 'ru' ? 'Дно / Берег' : lang === 'ka' ? 'ფსკერი / ნაპირი' : 'Bottom / Shore',
      offShore: lang === 'ru' ? 'м от берега' : lang === 'ka' ? 'მ ნაპირიდან' : 'm off shore',
      tempTgt: lang === 'ru' ? 'Темп. в цели' : lang === 'ka' ? 'ტემპ. ზონაში' : 'Temp @ Target',
      doUnit: lang === 'ru' ? 'мг/л' : lang === 'ka' ? 'მგ/ლ' : 'mg/L',
      thermo: lang === 'ru' ? 'Термоклин' : lang === 'ka' ? 'თერმოკლინი' : 'Thermocline',
      cloudLbl: lang === 'ru' ? 'Облако' : lang === 'ka' ? 'ღრუბელი' : 'Cloud',
      surfLbl: lang === 'ru' ? 'Поверх.' : lang === 'ka' ? 'ზედ.' : 'Surf',
      bandLbl: lang === 'ru' ? 'Горизонт' : lang === 'ka' ? 'ფენა' : 'Fish Band',
      btmLbl: lang === 'ru' ? 'Дно' : lang === 'ka' ? 'ფსკ.' : 'Btm',
      opticsLbl: lang === 'ru' ? 'Оптика и трава' : lang === 'ka' ? 'ოპტიკა და ბალახი' : 'Optics & Cover',
      turbLbl: lang === 'ru' ? 'муть' : lang === 'ka' ? 'სიმღვ.' : 'turb',
      weedLbl: lang === 'ru' ? 'Трава' : lang === 'ka' ? 'ბალახი' : 'Weed',
      edgeLbl: lang === 'ru' ? 'Край' : lang === 'ka' ? 'კიდე' : 'Edge',
      waveLbl: lang === 'ru' ? 'Волна' : lang === 'ka' ? 'ტალღა' : 'Wave',
      rigLbl: lang === 'ru' ? 'Приманка и глубина' : lang === 'ka' ? 'სატყუარა და სიღრმე' : 'Rig & Depth Advice'
    };

    const leftPct = Math.max(0, Math.min(96, (sp.recMinZ / Math.max(1, sp.bottomDepth)) * 100));
    const widthPct = Math.max(4, Math.min(100 - leftPct, ((sp.recMaxZ - sp.recMinZ) / Math.max(1, sp.bottomDepth)) * 100));
    const thermoPct = sp.localThermocline !== null
      ? Math.max(2, Math.min(98, (sp.localThermocline / Math.max(1, sp.bottomDepth)) * 100))
      : null;

    const useGpsDist = !!(state.gpsEnabled && state.userLocation && Number.isFinite(state.userLocation.lat) && window.TbilisiLocationAR);
    let distHeroText = `${sp.shoreDistM} ${tr('shore_callout_suffix')}`;
    let distKpiLabel = L.btmShore;
    let distKpiSub = `${sp.shoreDistM}${L.offShore}`;
    if (useGpsDist) {
      const locAr = window.TbilisiLocationAR;
      const dMeters = locAr.haversineMeters(state.userLocation.lat, state.userLocation.lon, sp.lat, sp.lon);
      const brg = Math.round(locAr.bearingDeg(state.userLocation.lat, state.userLocation.lon, sp.lat, sp.lon));
      const dFmt = locAr.formatDistance(dMeters, lang);
      const fromWord = tr('from_you_suffix');
      const card = I18N.trCardinal(window.TbilisiWeather.degToCardinal(brg));
      distHeroText = `${dFmt} ${fromWord} · ${brg}° ${card}`;
      distKpiLabel = lang === 'ru' ? 'Дно / От вас' : lang === 'ka' ? 'ფსკ. / თქვენგან' : 'Bottom / From You';
      distKpiSub = `${dFmt} ${fromWord}`;
    }

    body.innerHTML = `
      <div class="spot-headline">
        <div>
          <div class="spot-loc">${loc(sp.spotLabel)} (${sp.lat.toFixed(4)}°N, ${sp.lon.toFixed(4)}°E)</div>
          <div style="font-size:10.5px;color:#94a3b8">${loc(sp.positioning)}</div>
        </div>
        <div class="spot-hero-stack">
          <div class="spot-depth-hero">${sp.recMinZ.toFixed(1)}–${sp.recMaxZ.toFixed(1)} ${unitM()}</div>
          <div class="spot-shore-sub">${distHeroText}</div>
        </div>
      </div>

      <div class="spot-subgrid">
        <div class="kpi">
          <div class="kpi-label">${distKpiLabel}</div>
          <div class="kpi-val" style="font-size:12.5px">${sp.bottomDepth}${unitM()}</div>
          <div class="kpi-sub">${distKpiSub}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">${L.tempTgt}</div>
          <div class="kpi-val" style="font-size:12.5px">${sp.targetTemp}°C</div>
          <div class="kpi-sub">DO ${sp.targetDO} ${L.doUnit}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">${L.thermo}</div>
          <div class="kpi-val" style="font-size:12.5px">${sp.localThermocline !== null ? sp.localThermocline + unitM() : tr('col_mixed')}</div>
          <div class="kpi-sub">${L.cloudLbl} ${sp.concPct}%</div>
        </div>
      </div>

      <div class="spot-col-bar" title="0${unitM()} → ${sp.bottomDepth}${unitM()}">
        <div class="spot-col-band" style="left:${leftPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%"></div>
        ${thermoPct !== null ? `<div class="spot-col-thermo" style="left:${thermoPct.toFixed(1)}%"></div>` : ''}
      </div>
      <div class="spot-col-labels">
        <span>0${unitM()} ${L.surfLbl} (${sp.surfTemp}°C)</span>
        <span>${L.bandLbl}: ${sp.recMinZ.toFixed(1)}–${sp.recMaxZ.toFixed(1)}${unitM()}</span>
        <span>${sp.bottomDepth}${unitM()} ${L.btmLbl}</span>
      </div>

      <div class="spot-current-box">
        <strong>${loc(sp.currentEffectLabel)}:</strong> ${loc(sp.currentNarrative)}
      </div>
      <div class="spot-advice" style="margin-bottom:5px"><strong>${L.opticsLbl}:</strong> ${loc(sp.waterClarityLabel)} (${sp.turbidityPct}% ${L.turbLbl}) · ${L.weedLbl} ${sp.weedPct ?? 0}% (${L.edgeLbl} ${sp.weedEdgePct ?? 0}%) · ${loc(sp.underwaterLuxLabel)} @ ${sp.bestZ}${unitM()} · ${L.waveLbl} ${sp.waveHeightM.toFixed(2)}${unitM()}.</div>
      <div class="spot-advice"><strong>${L.rigLbl}:</strong> ${loc(sp.depthAdvice)}</div>
    `;
  }

  function updateUI() {
    const limno = state.limno;
    const res = state.cloudResult;
    if (!limno || !res) return;

    // Legend ramp
    const spDisplay = speciesDisplayName(state.speciesId);
    document.getElementById('legendSpeciesTitle').textContent = `${spDisplay} ${tr('legend_clouds_suffix')}`;
    document.getElementById('cloudRampBar').style.background = buildCloudRampCSS(res.meta.cloudColorStops);

    // Wind Pill (arrow points in direction wind is blowing TOWARD)
    const pushDeg = (limno.liveWindDir + 180) % 360;
    const arrowEl = document.getElementById('windArrowIcon');
    arrowEl.textContent = '↑';
    arrowEl.style.transform = `rotate(${pushDeg}deg)`;
    const lang = I18N.getLang();
    const wCard = I18N.trCardinal(limno.liveWindCardinal);
    const pCard = I18N.trCardinal(limno.prevailingWindCardinal);
    document.getElementById('windPillMain').textContent = lang === 'ru'
      ? `${limno.liveWindSpeed} км/ч · ${wCard} (${limno.liveWindDir}°)`
      : lang === 'ka'
        ? `${limno.liveWindSpeed} კმ/სთ · ${wCard} (${limno.liveWindDir}°)`
        : `${limno.liveWindSpeed} km/h from ${wCard} (${limno.liveWindDir}°)`;
    document.getElementById('windPillSub').textContent = lang === 'ru'
      ? `Смешивание 72ч: ${limno.wind72RMS} км/ч · Преобл. ${pCard}`
      : lang === 'ka'
        ? `72სთ შერევა: ${limno.wind72RMS} კმ/სთ · ჭარბობს ${pCard}`
        : `72h Mixing Power: ${limno.wind72RMS} km/h · Prevailing ${pCard}`;

    // KPI Cards
    document.getElementById('kpiWaterTemp').textContent = `${limno.estSurfTemp.toFixed(1)}°C`;
    document.getElementById('kpiDeepTemp').textContent = `${tr('kpi_deep_prefix')}: ${limno.estDeepTemp.toFixed(1)}°C`;
    document.getElementById('kpiAirTemp').textContent = `${limno.curAirTemp.toFixed(1)}°C`;
    document.getElementById('kpiCloud').textContent = `${tr('kpi_cloud_prefix')}: ${limno.liveCloud}%`;
    document.getElementById('kpiPressure').textContent = `${Math.round(limno.livePressure)} ${lang === 'ru' ? 'гПа' : lang === 'ka' ? 'ჰპა' : 'hPa'}`;

    const dp = limno.pressureDelta12h;
    const trendWord = dp < -1.0
      ? (lang === 'ru' ? 'Падает' : lang === 'ka' ? 'ეცემა' : 'Falling')
      : dp > 1.0
        ? (lang === 'ru' ? 'Растёт' : lang === 'ka' ? 'იზრდება' : 'Rising')
        : (lang === 'ru' ? 'Стабильно' : lang === 'ka' ? 'მყარია' : 'Steady');
    const elevBadge = limno.elevationM ? ` · ${limno.elevationM}${unitM()}` : '';
    document.getElementById('kpiPressureTrend').textContent = `12${lang === 'ru' ? 'ч' : lang === 'ka' ? 'სთ' : 'h'}: ${dp > 0 ? '+' : ''}${dp} (${trendWord})${elevBadge}`;

    // Regime Badge
    const regimeBadge = document.getElementById('regimeBadge');
    regimeBadge.textContent = loc(limno.regimeLabel);
    regimeBadge.className = limno.regime === 'summer_stratified' ? 'badge warn' : 'badge';

    document.getElementById('targetDepthBadge').textContent = loc(res.targetDepthLabel);
    const guildHtml = res.guildNote
      ? `<div style="margin-top:4px;padding-top:4px;border-top:1px solid rgba(148,163,184,0.14);font-size:10.5px;color:#93c5fd">${loc(res.guildNote)}</div>`
      : '';
    document.getElementById('speciesDriverBox').innerHTML = `<strong>${spDisplay} (${res.meta.sizeTag}):</strong> ${loc(res.keyDriverNote)}${guildHtml}`;

    // Fish Activity & Spawning Card
    if (res.activity) {
      const act = res.activity;
      const pctEl = document.getElementById('activityPct');
      pctEl.textContent = `${act.activityScore}%`;
      pctEl.style.color = act.activityScore >= 68 ? '#34d399' : act.activityScore <= 42 ? '#f87171' : '#fbbf24';
      document.getElementById('activityLabel').textContent = loc(act.activityLabel);
      document.getElementById('activityBarFill').style.width = `${act.activityScore}%`;

      const spBadge = document.getElementById('spawningBadge');
      spBadge.textContent = loc(act.spawningPhase);
      spBadge.className = (act.spawningCode === 'spawning' || act.spawningCode === 'prespawn') ? 'badge spawn' : 'badge';

      document.getElementById('activityRationale').textContent = loc(act.weatherRationale);
      const spPrefix = lang === 'ru' ? 'Сезон / Нерест:' : lang === 'ka' ? 'სეზონი / ქვირითობა:' : 'Season / Spawning:';
      const cadPrefix = lang === 'ru' ? 'Проводка:' : lang === 'ka' ? 'სატყუარა / ტემპი:' : 'Lure Cadence:';
      document.getElementById('spawningNote').innerHTML = `<strong>${spPrefix}</strong> ${loc(act.spawningNote)}`;
      document.getElementById('cadenceAdvice').innerHTML = `<strong>${cadPrefix}</strong> ${loc(act.cadenceAdvice)}`;
    }

    // Next Good Fishing Window box
    const nwTimeEl = document.getElementById('nextWindowTime');
    const nwReasonEl = document.getElementById('nextWindowReason');
    const nwBtnEl = document.getElementById('btnPreviewNextWindow');
    if (state.nextWindow) {
      const nw = state.nextWindow;
      const actShort = loc(nw.activityLabel).split(' / ')[0];
      nwTimeEl.textContent = `${loc(nw.windowLabel)} (${nw.peakScore}% · ${actShort})`;
      const whyWord = lang === 'ru' ? 'Почему:' : lang === 'ka' ? 'მიზეზი:' : 'Why:';
      nwReasonEl.textContent = `${whyWord} ${loc(nw.reason)}.`;
      nwBtnEl.style.display = 'inline-block';
    } else {
      nwTimeEl.textContent = loc('Forecast horizon reached');
      nwReasonEl.textContent = loc('Reset timeline to Live to scan upcoming windows.');
      nwBtnEl.style.display = 'none';
    }
    renderFiveDayCalendar();
    document.getElementById('logCountBadge').textContent = String(getActiveLakeLogs().length);

    // Time-of-Day Big Slider Dock sync
    const activeMins = state.todMinutes !== null ? state.todMinutes : getCurrentLocalMinutes();
    const todSlider = document.getElementById('todSlider');
    if (todSlider && state.todMinutes === null) {
      todSlider.value = Math.min(1425, Math.round(activeMins / 15) * 15);
    }
    document.getElementById('todClock').textContent = formatMinutesHHMM(activeMins);
    const todPhaseBadge = document.getElementById('todPhaseBadge');
    todPhaseBadge.textContent = loc(res.light.label);
    todPhaseBadge.className = res.light.isTwilight ? 'badge warn' : 'badge';
    document.getElementById('btnTodNow').classList.toggle('active', state.todMinutes === null);

    // Multi-point station strip around Lake
    const strip = document.getElementById('stationStrip');
    if (state.weatherData.stations && state.weatherData.stations.length > 0) {
      strip.innerHTML = state.weatherData.stations.map((st) => `
        <div class="station-chip">
          <strong>${loc(st.name)}</strong>
          ${st.temperature_2m?.toFixed(1) ?? '--'}°C · ${st.wind_speed_10m?.toFixed(0) ?? '--'} ${unitKmh()} ${I18N.trCardinal(window.TbilisiWeather.degToCardinal(st.wind_direction_10m ?? 0))}
        </div>
      `).join('');
      strip.style.display = 'grid';
    } else {
      strip.style.display = 'none';
    }

    // Live Hydrology, Rain Runoff, Lunar & Sentinel-2 Telemetry Strip
    const hydroStrip = document.getElementById('hydroStrip');
    if (hydroStrip) {
      const surgePct = Math.round((limno.inflowSurge || 0) * 100);
      const runoffPct = Math.round((limno.runoffIndex || 0) * 100);
      const sat = state.sentinel2;
      const clrWord = lang === 'ru' ? 'чист.' : lang === 'ka' ? 'სუფთა' : 'clr';
      const satClearVal = sat && typeof sat.lakeClearPct === 'number'
        ? sat.lakeClearPct
        : sat ? Math.round(100 - (sat.cloudCover || 0)) : null;
      const satStr = sat && sat.hasRaster
        ? `S2 ${sat.date} (${satClearVal}% ${clrWord})`
        : sat && sat.date
          ? `S2 ${sat.date}`
          : 'S2 Sync...';
      const wlEl = document.getElementById('waterLevelDateText');
      if (wlEl) {
        const cfg = state.lakeConfig || {};
        const baseDt = cfg.waterLevelDate || '2026-12-09';
        const m = sat && sat.waterLevelMonthly ? sat.waterLevelMonthly : null;
        const s2Dt = (m && m.calibratedDate) || (sat && sat.date) || '';
        const useS2 = s2Dt && s2Dt >= baseDt && satClearVal !== null;
        const syncDate = useS2 ? s2Dt : baseDt;
        const stageTag = m && Math.abs(m.stageDeltaM) >= 0.12 ? ` · ${m.stageDeltaM > 0 ? '+' : ''}${m.stageDeltaM}m` : '';
        const autoWord = lang === 'ru' ? 'авто' : lang === 'ka' ? 'ავტო' : 'auto';
        const srcTag = useS2 ? `S2 ${satClearVal}%${stageTag} · ${autoWord}` : (sat && sat.date ? `S2 ${sat.date.slice(5)} + Sat` : 'S2 + Sat');
        wlEl.textContent = `${syncDate} (${srcTag})`;
        const nextTip = m && m.nextAutoDate ? ` | Next 30d Auto: ${m.nextAutoDate}` : ' | 30d Auto Sync';
        wlEl.title = `${cfg.waterLevelSource || 'Sentinel-2 Visible'} | Live S2: ${s2Dt || '--'}${nextTip}`;
      }
      const lunar = limno.lunar || {};
      const sprTitle = lang === 'ru' ? 'Родники и ручьи' : lang === 'ka' ? 'წყაროები და ნაკადულები' : 'Springs &amp; Creeks';
      const runoffStr = lang === 'ru' ? `Сток дождей (+${surgePct}%)` : lang === 'ka' ? `ნალექის ჩამონადენი (+${surgePct}%)` : `Runoff seepage (+${surgePct}%)`;
      const infTitle = lang === 'ru' ? 'Притоки (GloFAS)' : lang === 'ka' ? 'შემოდინება (GloFAS)' : 'Inflows (GloFAS)';
      const rainTitle = lang === 'ru' ? 'Осадки и сток' : lang === 'ka' ? 'ნალექი და ჩამონადენი' : 'Rain &amp; Runoff';
      const moonTitle = lang === 'ru' ? 'Луна и спутник' : lang === 'ka' ? 'მთვარე და თანამგზ.' : 'Moon &amp; Satellite';
      const m3sUnit = lang === 'ru' ? 'м³/с' : lang === 'ka' ? 'მ³/წმ' : 'm³/s';
      const mmUnit = lang === 'ru' ? 'мм' : lang === 'ka' ? 'მმ' : 'mm';
      const hrUnit = lang === 'ru' ? 'ч' : lang === 'ka' ? 'სთ' : 'h';
      const inflowHtml = limno.isCreekFed
        ? `<strong>${sprTitle}</strong>${(limno.inflowSurge || 0) >= 0.2 ? runoffStr : loc('Calm spring / seepage')}`
        : `<strong>${infTitle}</strong>${loc(limno.riverAName || 'Inflow')} ${limno.aragviM3s ?? '--'} · ${loc(limno.riverBName || 'Trib')} ${limno.ioriM3s ?? '--'} ${m3sUnit}${surgePct >= 25 ? ` · ${loc('Surge')}` : ''}`;
      hydroStrip.innerHTML = `
        <div class="station-chip hydro-chip ${(limno.inflowSurge || 0) >= 0.3 ? 'surge' : ''}">
          ${inflowHtml}
        </div>
        <div class="station-chip hydro-chip">
          <strong>${rainTitle}</strong>
          24${hrUnit}: ${limno.rain24h ?? 0}${mmUnit} · 72${hrUnit}: ${limno.rain72h ?? 0}${mmUnit} (${runoffPct}%)
        </div>
        <div class="station-chip hydro-chip">
          <strong>${moonTitle}</strong>
          ${loc(lunar.phaseName || 'Moon')} ${lunar.illuminationPct ?? '--'}% · ${satStr}
        </div>
      `;
    }

    // 3-Model Consensus (ECMWF IFS + DWD ICON-EU + UKMO) — 2-of-3 Closest-Pair Blend
    const consBox = document.getElementById('consensusBox');
    if (consBox) {
      const mc = limno.modelConsensus;
      if (mc && mc.models && Object.keys(mc.models).length >= 2) {
        const agreedArr = mc.agreed || [];
        const matchWord = lang === 'ru' ? 'Совпали 2/3' : lang === 'ka' ? 'ემთხვევა 2/3' : '2/3 Match';
        const allWord = lang === 'ru' ? 'Все 3 едины' : lang === 'ka' ? '3-ვე ემთხვევა' : 'All 3 Agree';
        const outWord = lang === 'ru' ? 'Отклонён' : lang === 'ka' ? 'გამოირჩა' : 'Outlier';
        const okTag = 'OK';
        const outTag = lang === 'ru' ? 'ОТКЛ' : lang === 'ka' ? 'გამორჩ.' : 'OUTLIER';
        const hdrLeft = mc.allAgree
          ? `${allWord}: ${agreedArr.join(' + ')}`
          : `${matchWord}: ${agreedArr.join(' + ')}${mc.outlier ? ` · ${outWord}: ${mc.outlier}` : ''}`;
        const hdrRight = `Δ ${mc.pairSpread}`;
        const order = ['ECMWF', 'ICON-EU', 'UKMO'];
        const chipsHtml = order.filter((k) => mc.models[k]).map((k) => {
          const mv = mc.models[k];
          const isOut = mc.outlier === k;
          const isAgr = agreedArr.includes(k) && !isOut;
          const cls = isOut ? 'outlier' : (isAgr ? 'agreed' : '');
          const tagTxt = isOut ? outTag : (isAgr ? okTag : '--');
          return `
            <div class="consensus-chip ${cls}">
              <div class="consensus-chip-top">
                <span>${k}</span>
                <span class="consensus-tag">${tagTxt}</span>
              </div>
              <div>${mv.temp}°C · ${mv.wind}${unitKmh()}</div>
              <div>${mv.cloud ?? '--'}% · ${mv.pressure ? Math.round(mv.pressure) : '--'}</div>
            </div>
          `;
        }).join('');
        consBox.innerHTML = `
          <div class="consensus-head">
            <span>${hdrLeft}</span>
            <span style="font-family:var(--mono);font-size:9px;color:#7dd3fc">${hdrRight}</span>
          </div>
          <div class="consensus-grid">${chipsHtml}</div>
        `;
        consBox.style.display = 'block';
      } else {
        consBox.style.display = 'none';
      }
    }

    // Scrub timeline label
    const scrubBadge = document.getElementById('scrubTimeBadge');
    const scrubLabel = document.getElementById('scrubLabel');
    const hasManualOverride = state.overrides.forcedSurfTemp !== null || state.overrides.windSpeed !== null || state.overrides.windDir !== null;
    if (hasManualOverride) {
      scrubBadge.textContent = lang === 'ru' ? 'СИМУЛ.' : lang === 'ka' ? 'სიმულ.' : 'SIMULATED';
      scrubBadge.className = 'badge warn';
      scrubLabel.textContent = tr('scrub_custom');
    } else if (state.timeOffsetHours === 0) {
      scrubBadge.textContent = state.weatherData.isLive ? 'LIVE' : 'BASE';
      scrubBadge.className = 'badge';
      scrubLabel.textContent = `${tr('scrub_live_now')} (${limno.targetTimeIso.replace('T', ' ')})`;
    } else {
      const sign = state.timeOffsetHours > 0 ? '+' : '';
      scrubBadge.textContent = `${sign}${state.timeOffsetHours}${lang === 'ru' ? 'ч' : lang === 'ka' ? 'სთ' : 'h'}`;
      scrubBadge.className = 'badge warn';
      scrubLabel.textContent = `${sign}${state.timeOffsetHours}h (${limno.targetTimeIso.replace('T', ' ')})`;
    }

    // Render 30-day & Water Column Charts
    renderClickedSpotCard();
    window.TbilisiRenderer.renderWeatherHistoryChart(document.getElementById('historyChart'), limno.dailyHistory);
    window.TbilisiRenderer.renderWaterColumnChart(document.getElementById('columnChart'), limno);

    // Render Live Fishing Area Suggestions
    const listEl = document.getElementById('suggestionsList');
    const zoneCntSuffix = lang === 'ru' ? 'облаков клёва' : lang === 'ka' ? 'თევზის ზონა' : 'Cloud Zones';
    document.getElementById('suggestionsCount').textContent = `${res.suggestions.length} ${zoneCntSuffix}`;
    const zPrefix = lang === 'ru' ? 'Зона' : lang === 'ka' ? 'ზონა' : 'Zone';
    const concSuffix = lang === 'ru' ? '% конц.' : lang === 'ka' ? '% კონც.' : '% Conc.';
    const dLabel = lang === 'ru' ? 'Глубина' : lang === 'ka' ? 'სიღრმე' : 'Depth';
    const shOffLabel = lang === 'ru' ? 'м от берега' : lang === 'ka' ? 'მ ნაპირიდან' : 'm off shore';
    const whyWord = lang === 'ru' ? 'Почему:' : lang === 'ka' ? 'მიზეზი:' : 'Why:';
    const tacWord = lang === 'ru' ? 'Тактика:' : lang === 'ka' ? 'ტაქტიკა:' : 'Tactic:';
    listEl.innerHTML = res.suggestions.map((area) => `
      <div class="area-card ${state.selectedAreaRank === area.rank ? 'selected' : ''}" data-rank="${area.rank}">
        <div class="area-top">
          <div class="area-name">${zPrefix} ${area.rank}: ${loc(area.name)}</div>
          <div class="area-conc">${area.concentrationPct}${concSuffix}</div>
        </div>
        <div class="area-meta">
          <span>${dLabel} ${loc(area.depthRange)}</span>
          <span>${area.shoreDistM}${shOffLabel}</span>
          <span>${loc(area.windTag)}</span>
        </div>
        <div class="area-reason"><strong>${whyWord}</strong> ${loc(area.reason)}.</div>
        <div class="area-tactic"><strong>${tacWord}</strong> ${loc(area.tactic)}</div>
      </div>
    `).join('');

    listEl.querySelectorAll('.area-card').forEach((card) => {
      card.addEventListener('click', () => {
        const rank = Number(card.dataset.rank);
        const area = res.suggestions.find((s) => s.rank === rank);
        if (!area) return;
        state.selectedAreaRank = state.selectedAreaRank === rank ? null : rank;
        if (state.selectedAreaRank !== null) {
          renderer.view.cx = area.mx;
          renderer.view.cy = area.my;
          renderer.view.zoom = Math.max(renderer.view.zoom, renderer.view.fitZoom * 1.9);
        }
        updateUI();
      });
    });
  }

  async function syncLiveWeather() {
    const reqLakeId = state.lakeId;
    const lakeCfg = state.lakeConfig;
    const pill = document.getElementById('weatherStatusPill');
    const txt = document.getElementById('weatherStatusText');
    pill.classList.remove('offline');
    txt.textContent = I18N.getLang() === 'ru'
      ? `Обновление (${lakeDisplayName(lakeCfg)})...`
      : I18N.getLang() === 'ka'
        ? `განახლება (${lakeDisplayName(lakeCfg)})...`
        : `Syncing ${lakeCfg.shortName}...`;

    try {
      const liveData = await window.TbilisiWeather.fetchLiveWeather(lakeCfg);
      state.weatherCache[reqLakeId] = liveData;
      if (state.lakeId !== reqLakeId) return;
      state.weatherData = liveData;
      pill.classList.remove('offline');
      const hhmm = liveData.current?.time?.slice(11, 16) || 'Live';
      txt.textContent = I18N.getLang() === 'ru'
        ? `3-Мод. 2/3 (${hhmm})`
        : I18N.getLang() === 'ka'
          ? `3-მოდ. 2/3 (${hhmm})`
          : `ECMWF+ICON+UKMO (${hhmm})`;
      recomputeModel();
    } catch (err) {
      console.warn('Weather sync fallback:', err);
      if (state.lakeId !== reqLakeId) return;
      pill.classList.add('offline');
      txt.textContent = tr('status_offline');
      recomputeModel();
    }
  }

  async function syncSentinel2() {
    const reqLakeId = state.lakeId;
    const lakeCfg = state.lakeConfig;
    try {
      const sat = await window.TbilisiWeather.fetchLatestSentinel2(lakeCfg.bounds, reqLakeId, lakeCfg);
      if (sat) {
        state.sentinel2Cache[reqLakeId] = sat;
        if (state.lakeId === reqLakeId) {
          state.sentinel2 = sat;
          if (sat.waterLevelMonthly && typeof bath.applyMonthlyWaterShift === 'function') {
            const m = sat.waterLevelMonthly;
            if (bath.applyMonthlyWaterShift(m.shoreShiftM || 0, m.stageDeltaM || 0)) {
              renderer.refreshBathymetry();
            }
          }
          recomputeModel();
        }
      }
    } catch (err) {
      console.warn('Sentinel-2 clarity sync skipped:', err);
    }
  }

  function applyLakeMetadataUI() {
    const cfg = state.lakeConfig;
    const allowed = cfg.speciesAllowed || ['large_pike', 'small_pike', 'big_perch', 'small_perch', 'zander'];
    if (!allowed.includes(state.speciesId)) {
      state.speciesId = allowed[0];
    }

    const markMap = { tbilisi_sea: 'TS', lisi_lake: 'LS', turtle_lake: 'TL', bazaleti_lake: 'BZ', algeti_reservoir: 'AG' };
    document.getElementById('brandMark').textContent = markMap[cfg.id] || 'TS';
    document.getElementById('brandTitle').textContent = `${lakeDisplayName(cfg)} ${tr('scanner_sub_suffix')}`;
    document.getElementById('brandSub').textContent = loc(cfg.subtitle);

    const vegText = tr(`veg_${cfg.id || 'tbilisi_sea'}`);
    const vegLegend = cfg.id === 'lisi_lake' ? tr('veg_lisi_legend') : vegText;
    document.getElementById('legendWeedLabel').textContent = vegLegend;
    document.getElementById('chkWeedsLabel').textContent = vegText;
    document.getElementById('legendDepthLabel').textContent = `0–${Math.round(cfg.maxDepthCap || 45)}${unitM()}`;

    document.querySelectorAll('#speciesTabs .species-btn').forEach((btn) => {
      const sp = btn.dataset.species;
      const isOk = allowed.includes(sp);
      btn.style.display = isOk ? 'flex' : 'none';
      btn.classList.toggle('active', sp === state.speciesId);
    });

    document.querySelectorAll('#lakeTabs .lake-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lake === cfg.id);
    });

    const emptyEl = document.getElementById('clickedSpotBody');
    if (emptyEl && !state.clickedSpot) {
      emptyEl.textContent = tr('click_empty_tpl', { lake: lakeDisplayName(cfg) });
    }
    const smsEl = document.getElementById('sonarMergeStatus');
    if (smsEl && document.getElementById('btnClearSonar')?.style.display === 'none') {
      smsEl.textContent = defaultSonarStatusLabel(cfg.id);
    }
    const wlEl = document.getElementById('waterLevelDateText');
    if (wlEl) {
      const sat = state.sentinel2;
      const baseDt = cfg.waterLevelDate || '2026-12-09';
      const s2Dt = sat && sat.date ? sat.date : '';
      const useS2 = s2Dt && s2Dt >= baseDt && typeof sat.lakeClearPct === 'number';
      wlEl.textContent = useS2 ? `${s2Dt} (S2 ${sat.lakeClearPct}%)` : `${baseDt} (S2 + Sat)`;
    }
  }

  function switchLake(newLakeId) {
    if (!newLakeId || newLakeId === state.lakeId) return;
    const cfg = getLakeCfg(newLakeId);
    if (!cfg) return;

    state.lakeId = newLakeId;
    state.lakeConfig = cfg;
    state.clickedCoords = null;
    state.clickedSpot = null;
    state.hoverSample = null;
    state.selectedAreaRank = null;
    state.fiveDayCacheKey = '';

    bath = window.TbilisiBathymetry.createBathymetryGrid(cfg);
    // Load any per-lake uploaded custom sonar
    try {
      const key = newLakeId === 'tbilisi_sea' ? 'tbilisi_custom_sonar_v1' : `tbilisi_custom_sonar_${newLakeId}_v1`;
      const saved = localStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          bath.blendSonarPoints(parsed);
          document.getElementById('sonarMergeStatus').textContent = `Unified Map + ${parsed.length} Sonar Pts`;
          document.getElementById('btnClearSonar').style.display = 'inline-block';
        }
      } else {
        document.getElementById('sonarMergeStatus').textContent = defaultSonarStatusLabel(newLakeId);
        document.getElementById('btnClearSonar').style.display = 'none';
      }
    } catch (_) {}

    renderer.setBathymetry(bath);
    applyLakeMetadataUI();

    state.sentinel2 = state.sentinel2Cache[newLakeId] || null;
    if (state.sentinel2 && state.sentinel2.waterLevelMonthly && typeof bath.applyMonthlyWaterShift === 'function') {
      const m = state.sentinel2.waterLevelMonthly;
      if (bath.applyMonthlyWaterShift(m.shoreShiftM || 0, m.stageDeltaM || 0)) {
        renderer.refreshBathymetry();
      }
    }
    if (state.weatherCache[newLakeId]) {
      state.weatherData = state.weatherCache[newLakeId];
      recomputeModel();
    } else {
      state.weatherData = window.TbilisiWeather.generateFallbackWeather(new Date());
      recomputeModel();
      syncLiveWeather();
    }
    if (!state.sentinel2) syncSentinel2();
  }

  document.querySelectorAll('#lakeTabs .lake-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchLake(btn.dataset.lake);
    });
  });

  // Species tabs
  document.querySelectorAll('#speciesTabs .species-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#speciesTabs .species-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.speciesId = btn.dataset.species;
      state.selectedAreaRank = null;
      recomputeModel();
    });
  });

  // Layer toggles
  const layerMap = {
    chkClouds: 'clouds',
    chkShoreSpots: 'shoreSpots',
    chkWeeds: 'weeds',
    chkFog: 'fog',
    chkContours: 'contours',
    chkBathy: 'bathymetry',
    chkWind: 'wind',
    chkLabels: 'labels',
    chkLogs: 'logs',
    chkBaseMap: 'baseMap'
  };
  Object.entries(layerMap).forEach(([id, key]) => {
    document.getElementById(id).addEventListener('change', (e) => {
      state.layers[key] = e.target.checked;
      if (id === 'chkBaseMap') {
        document.getElementById('baseMapMode').style.display = e.target.checked ? 'block' : 'none';
      }
    });
  });

  document.getElementById('baseMapMode').addEventListener('change', (e) => {
    state.baseMapMode = e.target.value;
  });

  // Zoom controls (scales smoothly down to z=21 sub-meter NAPR orthophoto resolution)
  document.getElementById('btnZoomIn').addEventListener('click', () => {
    renderer.view.zoom = Math.min(renderer.getMaxZoom(), renderer.view.zoom * 1.45);
  });
  document.getElementById('btnZoomOut').addEventListener('click', () => {
    renderer.view.zoom = Math.max(renderer.getMinZoom(), renderer.view.zoom / 1.45);
  });
  document.getElementById('btnZoomFit').addEventListener('click', () => {
    state.selectedAreaRank = null;
    renderer.fitToCanvas();
    updateUI();
  });

  const btnToggleLayers = document.getElementById('btnToggleLayers');
  const hudLayersBox = document.getElementById('hudLayersBox');
  const btnToggleLegend = document.getElementById('btnToggleLegend');
  const hudLegendBox = document.getElementById('hudLegendBox');
  const syncOverlayPillLabels = () => {
    if (btnToggleLayers && hudLayersBox) {
      btnToggleLayers.textContent = hudLayersBox.classList.contains('collapsed-mobile') ? tr('layers_btn_open') : tr('layers_btn_close');
    }
    if (btnToggleLegend && hudLegendBox) {
      btnToggleLegend.textContent = hudLegendBox.classList.contains('collapsed-mobile') ? tr('legend_btn_open') : tr('legend_btn_close');
    }
  };
  if (btnToggleLayers && hudLayersBox) {
    btnToggleLayers.addEventListener('click', () => {
      const collapsed = hudLayersBox.classList.toggle('collapsed-mobile');
      if (!collapsed && hudLegendBox) hudLegendBox.classList.add('collapsed-mobile');
      syncOverlayPillLabels();
    });
  }
  if (btnToggleLegend && hudLegendBox) {
    btnToggleLegend.addEventListener('click', () => {
      const collapsed = hudLegendBox.classList.toggle('collapsed-mobile');
      if (!collapsed && hudLayersBox) hudLayersBox.classList.add('collapsed-mobile');
      syncOverlayPillLabels();
    });
  }
  const btnScrollForecast = document.getElementById('btnScrollForecast');
  if (btnScrollForecast) {
    btnScrollForecast.addEventListener('click', () => {
      const target = document.getElementById('activityCard') || document.querySelector('.sidebar');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  // Pan & Wheel Zoom + Sonar Cursor Probe
  let isDragging = false;
  let dragStart = null;
  let viewStart = null;

  canvas.addEventListener('mousedown', (e) => {
    isDragging = true;
    dragStart = { x: e.clientX, y: e.clientY };
    viewStart = { cx: renderer.view.cx, cy: renderer.view.cy };
    canvas.style.cursor = 'grabbing';
  });

  function updateProbeReadout(mx, my) {
    const sample = bath.sampleAtMeters(mx, my);
    if (!sample) {
      state.hoverSample = null;
      document.getElementById('snCoords').textContent = tr('sonar_land');
      document.getElementById('snDepth').textContent = '--';
      document.getElementById('snShore').textContent = '--';
      document.getElementById('snTempDo').textContent = '--';
      document.getElementById('snClarity').textContent = '--';
      document.getElementById('snConc').textContent = '--';
      document.getElementById('snStructure').textContent = tr('sonar_click_hint');
      return;
    }

    state.hoverSample = { ...sample, mx, my };
    const col = state.limno.getColumnAt(sample.depth, sample.inflowWeight, sample.nwCoolingWeight);
    const conc = Math.round((state.cloudResult?.cloudField[sample.idx] || 0) * 100);
    const turb = state.cloudResult?.turbidityField ? state.cloudResult.turbidityField[sample.idx] : sample.baseTurbidity;
    const clarityStr = turb >= 0.58 ? loc('Heavy Sandy Fog') : turb >= 0.32 ? loc('Light Haze') : loc('Clear Water');

    const shoreLblEl = document.getElementById('snShoreLabel');
    const useGpsDist = !!(state.gpsEnabled && state.userLocation && Number.isFinite(state.userLocation.lat) && window.TbilisiLocationAR);
    if (shoreLblEl) {
      const k = useGpsDist ? 'sonar_dist_you' : 'sonar_shore';
      shoreLblEl.setAttribute('data-i18n', k);
      shoreLblEl.textContent = tr(k);
    }

    document.getElementById('snCoords').textContent = `${sample.lat.toFixed(4)}°N, ${sample.lon.toFixed(4)}°E`;
    document.getElementById('snDepth').textContent = `${sample.depth.toFixed(1)} ${unitM()}`;
    if (useGpsDist) {
      const locAr = window.TbilisiLocationAR;
      const dMeters = locAr.haversineMeters(state.userLocation.lat, state.userLocation.lon, sample.lat, sample.lon);
      const brg = Math.round(locAr.bearingDeg(state.userLocation.lat, state.userLocation.lon, sample.lat, sample.lon));
      document.getElementById('snShore').textContent = `${locAr.formatDistance(dMeters, I18N.getLang())} · ${brg}°`;
    } else {
      document.getElementById('snShore').textContent = `${Math.round(sample.shoreDist)} ${unitM()}`;
    }
    document.getElementById('snTempDo').textContent = `${col.temp.toFixed(1)}°C · ${col.do.toFixed(1)} ${I18N.getLang() === 'ru' ? 'мг/л' : I18N.getLang() === 'ka' ? 'მგ/ლ' : 'mg/L'}`;
    document.getElementById('snClarity').textContent = `${clarityStr} (${Math.round(turb * 100)}%)`;
    document.getElementById('snConc').textContent = `${conc}%`;

    let structure = 'Open Pelagic Basin';
    if (sample.sandyFloor > 0.45) structure = 'Upper Small Sea (Foggy Sandy Floor)';
    else if (sample.inflowWeight > 0.35) structure = 'Oxygenated River Inflow Plume';
    else if (sample.weedDensity > 0.35) structure = '15–50m Perimeter Weed Belt';
    else if (sample.weedEdgeScore > 0.55) structure = '40–50m Outside Weed Edge';
    else if (sample.shoreDist >= 52 && sample.shoreDist <= 82) structure = 'Clean Outside-Weed Corridor';
    else if (sample.depth > 30) structure = 'Great Basin Deep Trench';
    else if (sample.slope > 0.45) structure = 'Steep Contour Drop-Off';
    else if (sample.hardBottom > 0.6) structure = 'Hard Gravel / Rock Structure';
    document.getElementById('snStructure').textContent = loc(structure);
  }

  window.addEventListener('mouseup', (e) => {
    if (isDragging && dragStart && e.target === canvas) {
      const moveDist = Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y);
      if (moveDist < 5) {
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const [mx, my] = renderer.screenToWorld(sx, sy);
        const spot = window.TbilisiEcology.analyzeClickedSpot(bath, state.limno, state.cloudResult, mx, my);
        if (spot) {
          state.clickedCoords = { mx, my };
          state.clickedSpot = spot;
          updateProbeReadout(mx, my);
          renderClickedSpotCard();
        }
      }
    }
    isDragging = false;
    canvas.style.cursor = 'crosshair';
  });

  document.getElementById('btnClearSpot').addEventListener('click', () => {
    state.clickedCoords = null;
    state.clickedSpot = null;
    renderClickedSpotCard();
  });

  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (isDragging && dragStart) {
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      renderer.view.cx = viewStart.cx - dx / renderer.view.zoom;
      renderer.view.cy = viewStart.cy + dy / renderer.view.zoom;
      return;
    }

    const [mx, my] = renderer.screenToWorld(sx, sy);
    updateProbeReadout(mx, my);
  });

  canvas.addEventListener('mouseleave', () => {
    state.hoverSample = null;
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wxBefore, wyBefore] = renderer.screenToWorld(sx, sy);
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    renderer.view.zoom = Math.max(renderer.getMinZoom(), Math.min(renderer.getMaxZoom(), renderer.view.zoom * factor));
    const [wxAfter, wyAfter] = renderer.screenToWorld(sx, sy);
    renderer.view.cx += wxBefore - wxAfter;
    renderer.view.cy += wyBefore - wyAfter;
  }, { passive: false });

  // Mobile Google Maps-style Two-Finger Pan & Pinch-to-Zoom + Tap-for-Spot
  let touchStart = null;
  let touchMoved = false;
  let touchViewStart = null;
  let pinchState = null;

  function syncMobileNavMode() {
    mapStage.classList.toggle('two-finger-mode', state.twoFingerNav);
    const btn = document.getElementById('btnMobileNavMode');
    if (btn) {
      btn.classList.toggle('active', state.twoFingerNav);
      btn.textContent = state.twoFingerNav ? tr('mobile_2finger_on') : tr('mobile_1finger_on');
    }
  }
  syncMobileNavMode();

  const btnMobileNav = document.getElementById('btnMobileNavMode');
  if (btnMobileNav) {
    btnMobileNav.addEventListener('click', () => {
      state.twoFingerNav = !state.twoFingerNav;
      syncMobileNavMode();
    });
  }

  function getTwoTouchMetrics(touches, rect) {
    const t0 = touches[0];
    const t1 = touches[1];
    const x0 = t0.clientX - rect.left;
    const y0 = t0.clientY - rect.top;
    const x1 = t1.clientX - rect.left;
    const y1 = t1.clientY - rect.top;
    return {
      midX: (x0 + x1) * 0.5,
      midY: (y0 + y1) * 0.5,
      dist: Math.max(10, Math.hypot(x1 - x0, y1 - y0))
    };
  }

  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      if (e.cancelable) e.preventDefault();
      touchStart = null;
      touchMoved = true;
      const rect = canvas.getBoundingClientRect();
      pinchState = getTwoTouchMetrics(e.touches, rect);
    } else if (e.touches.length === 1 && !pinchState) {
      const t = e.touches[0];
      touchStart = { x: t.clientX, y: t.clientY };
      touchMoved = false;
      touchViewStart = { cx: renderer.view.cx, cy: renderer.view.cy };
    }
  }, { passive: false });

  canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2) {
      if (e.cancelable) e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const cur = getTwoTouchMetrics(e.touches, rect);
      if (!pinchState) {
        pinchState = cur;
        return;
      }
      // Anchor the world point under previous midpoint and keep it locked under new midpoint while scaling
      const [wxAnchor, wyAnchor] = renderer.screenToWorld(pinchState.midX, pinchState.midY);
      const scaleFactor = cur.dist / pinchState.dist;
      const nextZoom = Math.max(renderer.getMinZoom(), Math.min(renderer.getMaxZoom(), renderer.view.zoom * scaleFactor));
      renderer.view.zoom = nextZoom;

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      renderer.view.cx = wxAnchor - (cur.midX - w * 0.5) / nextZoom;
      renderer.view.cy = wyAnchor + (cur.midY - h * 0.5) / nextZoom;

      pinchState = cur;
      return;
    }

    if (e.touches.length === 1 && touchStart && !pinchState) {
      const t = e.touches[0];
      const dx = t.clientX - touchStart.x;
      const dy = t.clientY - touchStart.y;
      if (Math.hypot(dx, dy) > 8) {
        touchMoved = true;
        if (!state.twoFingerNav) {
          if (e.cancelable) e.preventDefault();
          renderer.view.cx = touchViewStart.cx - dx / renderer.view.zoom;
          renderer.view.cy = touchViewStart.cy + dy / renderer.view.zoom;
        }
      }
    }
  }, { passive: false });

  canvas.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) {
      pinchState = null;
    }
    if (e.touches.length === 0 && touchStart && !touchMoved && e.changedTouches.length === 1) {
      const t = e.changedTouches[0];
      const rect = canvas.getBoundingClientRect();
      const sx = t.clientX - rect.left;
      const sy = t.clientY - rect.top;
      const [mx, my] = renderer.screenToWorld(sx, sy);
      const spot = window.TbilisiEcology.analyzeClickedSpot(bath, state.limno, state.cloudResult, mx, my);
      if (spot) {
        state.clickedCoords = { mx, my };
        state.clickedSpot = spot;
        updateProbeReadout(mx, my);
        renderClickedSpotCard();
      }
    }
    if (e.touches.length === 0) {
      touchStart = null;
    }
  }, { passive: true });

  // Big Time-of-Day Slider (desktop & mobile)
  document.getElementById('todSlider').addEventListener('input', (e) => {
    state.todMinutes = Number(e.target.value);
    recomputeModel();
  });

  document.getElementById('btnTodNow').addEventListener('click', () => {
    state.todMinutes = null;
    recomputeModel();
  });

  // Time Scrub & Simulator Controls
  document.getElementById('timeScrub').addEventListener('input', (e) => {
    state.timeOffsetHours = Number(e.target.value);
    recomputeModel();
  });

  document.getElementById('simWind').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    state.overrides.windSpeed = val;
    document.getElementById('simWindVal').textContent = `${val} km/h`;
    recomputeModel();
  });

  document.getElementById('simDir').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    state.overrides.windDir = val;
    document.getElementById('simDirVal').textContent = `${window.TbilisiWeather.degToCardinal(val)} (${val}°)`;
    recomputeModel();
  });

  document.getElementById('simTemp').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    state.overrides.forcedSurfTemp = val;
    document.getElementById('simTempVal').textContent = `${val.toFixed(1)}°C`;
    recomputeModel();
  });

  document.getElementById('simLight').addEventListener('change', (e) => {
    state.overrides.lightOverride = e.target.value;
    recomputeModel();
  });

  function resetToLive() {
    state.timeOffsetHours = 0;
    state.todMinutes = null;
    state.overrides = { windSpeed: null, windDir: null, forcedSurfTemp: null, seasonHint: null, lightOverride: 'auto' };
    document.getElementById('timeScrub').value = 0;
    document.getElementById('simWind').value = Math.round(state.limno?.liveWindSpeed ?? 8);
    document.getElementById('simWindVal').textContent = tr('sim_auto');
    document.getElementById('simDir').value = state.limno?.liveWindDir ?? 315;
    document.getElementById('simDirVal').textContent = tr('sim_auto');
    document.getElementById('simTemp').value = state.limno?.estSurfTemp ?? 6;
    document.getElementById('simTempVal').textContent = tr('sim_model');
    document.getElementById('simLight').value = 'auto';
    document.querySelectorAll('#seasonPresets .preset-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.preset === 'live');
    });
    recomputeModel();
  }

  document.getElementById('btnResetSim').addEventListener('click', resetToLive);
  document.getElementById('btnSyncWeather').addEventListener('click', syncLiveWeather);

  document.querySelectorAll('#seasonPresets .preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#seasonPresets .preset-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const p = btn.dataset.preset;
      if (p === 'live') {
        resetToLive();
        return;
      }
      const presetTemps = { spring: 14.0, summer: 25.0, autumn: 13.0 };
      const t = presetTemps[p];
      state.overrides.forcedSurfTemp = t;
      state.overrides.seasonHint = p;
      document.getElementById('simTemp').value = t;
      document.getElementById('simTempVal').textContent = `${t.toFixed(1)}°C`;
      recomputeModel();
    });
  });

  // Unified Sonar Depth Overlay (CSV / Deeper / GPX merge into single map)
  const SONAR_STORAGE_KEY = 'tbilisi_custom_sonar_v1';

  function parseSonarFileText(text, filename = '') {
    const pts = [];
    const lower = filename.toLowerCase();
    if (lower.endsWith('.gpx') || text.includes('<gpx')) {
      const regex = /<(?:trkpt|wpt)\b[^>]*lat=["']([^"']+)["'][^>]*lon=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:trkpt|wpt)>/gi;
      let match;
      while ((match = regex.exec(text)) !== null) {
        const lat = parseFloat(match[1]);
        const lon = parseFloat(match[2]);
        const body = match[3] || '';
        const dm = body.match(/<(?:depth|gpxtpx:depth|WaterDepth)[^>]*>([^<]+)</i);
        const em = body.match(/<ele>([^<]+)</i);
        const depthVal = dm ? parseFloat(dm[1]) : (em ? Math.abs(parseFloat(em[1])) : NaN);
        if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(depthVal) && depthVal > 0.1 && depthVal < 55) {
          pts.push({ lat, lon, depth: depthVal });
        }
      }
      return pts;
    }

    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) return pts;
    const sep = lines[0].includes(';') ? ';' : ',';
    const header = lines[0].toLowerCase().split(sep).map((s) => s.trim().replace(/^"|"$/g, ''));
    let latIdx = header.findIndex((h) => h.includes('lat'));
    let lonIdx = header.findIndex((h) => h.includes('lon') || h.includes('lng'));
    let depIdx = header.findIndex((h) => h.includes('depth') || h.includes('dep'));
    const hasHeader = latIdx >= 0 && lonIdx >= 0 && depIdx >= 0;
    if (!hasHeader) {
      latIdx = 0; lonIdx = 1; depIdx = 2;
    }

    const startRow = hasHeader ? 1 : 0;
    for (let i = startRow; i < lines.length; i++) {
      const cols = lines[i].split(sep).map((s) => parseFloat(s.trim().replace(/^"|"$/g, '')));
      if (cols.length < 3) continue;
      const lat = cols[latIdx];
      const lon = cols[lonIdx];
      const depthVal = Math.abs(cols[depIdx]);
      if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(depthVal) && depthVal > 0.1 && depthVal < 55) {
        pts.push({ lat, lon, depth: depthVal });
      }
    }
    return pts;
  }

  function getSonarStorageKey() {
    return state.lakeId === 'tbilisi_sea' ? SONAR_STORAGE_KEY : `tbilisi_custom_sonar_${state.lakeId}_v1`;
  }

  function applyUnifiedSonarPoints(pts, persist = true) {
    const blended = bath.blendSonarPoints(pts);
    renderer.refreshBathymetry();
    const statusEl = document.getElementById('sonarMergeStatus');
    const clearEl = document.getElementById('btnClearSonar');
    const storeKey = getSonarStorageKey();
    if (blended > 0) {
      statusEl.textContent = `Unified Map + ${blended} Sonar Pts`;
      clearEl.style.display = 'inline-block';
      if (persist) {
        try { localStorage.setItem(storeKey, JSON.stringify(pts.slice(0, 4000))); } catch (_) {}
      }
    } else {
      statusEl.textContent = defaultSonarStatusLabel(state.lakeId);
      clearEl.style.display = 'none';
      if (persist) {
        try { localStorage.removeItem(storeKey); } catch (_) {}
      }
    }
    recomputeModel();
  }

  const sonarInput = document.getElementById('sonarFileInput');
  document.getElementById('btnImportSonar').addEventListener('click', () => sonarInput.click());
  sonarInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const pts = parseSonarFileText(String(reader.result || ''), file.name);
      if (pts.length > 0) {
        applyUnifiedSonarPoints(pts, true);
      } else {
        document.getElementById('sonarMergeStatus').textContent = 'No valid lat/lon/depth points found';
      }
      sonarInput.value = '';
    };
    reader.readAsText(file);
  });

  document.getElementById('btnClearSonar').addEventListener('click', () => {
    applyUnifiedSonarPoints([], true);
  });

  function jumpToForecastHour(futureIdx, timeMinutes) {
    const baseIdx = state.weatherData.currentIndex ?? (state.weatherData.hourly.time.length - 48);
    const clampedIdx = Math.max(24, Math.min(state.weatherData.hourly.time.length - 1, futureIdx));
    const baseHour = new Date(state.weatherData.hourly.time[baseIdx]).getHours();
    const nextTodShift = Math.floor(timeMinutes / 60) - baseHour;
    const newTimeOffset = clampedIdx - baseIdx - nextTodShift;

    state.todMinutes = timeMinutes;
    state.timeOffsetHours = newTimeOffset;
    const todSlider = document.getElementById('todSlider');
    if (todSlider) todSlider.value = Math.min(1425, Math.round(timeMinutes / 15) * 15);
    const scrubEl = document.getElementById('timeScrub');
    if (scrubEl) {
      scrubEl.value = Math.max(Number(scrubEl.min), Math.min(Number(scrubEl.max), newTimeOffset));
    }
    recomputeModel();
  }

  function renderFiveDayCalendar() {
    const drawer = document.getElementById('fiveDayDrawer');
    const listEl = document.getElementById('fiveDayList');
    const toggleBtn = document.getElementById('btnToggle5Day');
    if (!drawer || !listEl || !toggleBtn) return;

    drawer.style.display = state.fiveDayOpen ? 'block' : 'none';
    toggleBtn.textContent = state.fiveDayOpen ? tr('btn_5day_hide') : tr('btn_5day_show');
    if (!state.fiveDayOpen) return;

    if (!state.fiveDayWindows || state.fiveDayWindows.length === 0) {
      listEl.innerHTML = '<div style="font-size:10.5px;color:#94a3b8">...</div>';
      return;
    }

    const baseIdx = state.weatherData.currentIndex ?? (state.weatherData.hourly.time.length - 48);
    listEl.innerHTML = state.fiveDayWindows.map((day) => {
      const opacity = Math.max(0.68, 1.0 - (day.dayOffset - 1) * 0.075).toFixed(2);
      const confClass = day.confidencePct < 55 ? 'conf-pill low' : 'conf-pill';
      const chips = day.windows.map((w) => {
        const chipClass = w.score < 54 ? 'five-day-chip cautious' : 'five-day-chip';
        const bestPre = I18N.getLang() === 'ru' ? 'Пик ' : I18N.getLang() === 'ka' ? 'პიკი ' : 'Best ';
        const label = day.hasGoodWindow ? `${w.span} · ${w.score}%` : `${bestPre}${w.span} (${w.score}%)`;
        return `<button type="button" class="${chipClass}" data-offset="${w.offsetHours}" data-mins="${w.timeMinutes}">${label}</button>`;
      }).join('');
      return `
        <div class="five-day-row" style="opacity:${opacity}">
          <div class="five-day-top">
            <span class="five-day-name">${loc(day.dayTitle)}</span>
            <span class="${confClass}">${day.confidencePct}% ${loc('Conf')} (${loc(day.confidenceLabel)})</span>
          </div>
          <div class="five-day-chips">${chips}</div>
          <div class="five-day-summary">${loc(day.summary)}</div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.five-day-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const offsetH = Number(chip.dataset.offset);
        const mins = Number(chip.dataset.mins);
        jumpToForecastHour(baseIdx + offsetH, mins);
      });
    });
  }

  document.getElementById('btnToggle5Day').addEventListener('click', () => {
    state.fiveDayOpen = !state.fiveDayOpen;
    renderFiveDayCalendar();
  });

  // Next Good Window Preview Button
  document.getElementById('btnPreviewNextWindow').addEventListener('click', () => {
    if (!state.nextWindow) return;
    const baseIdx = state.weatherData.currentIndex ?? (state.weatherData.hourly.time.length - 48);
    let curTodShift = 0;
    if (state.todMinutes !== null) {
      const baseHour = new Date(state.weatherData.hourly.time[baseIdx]).getHours();
      curTodShift = Math.floor(state.todMinutes / 60) - baseHour;
    }
    const curTargetIdx = Math.max(24, Math.min(state.weatherData.hourly.time.length - 1, baseIdx + state.timeOffsetHours + curTodShift));
    const futureIdx = curTargetIdx + state.nextWindow.offsetHours;
    jumpToForecastHour(futureIdx, state.nextWindow.timeMinutes);
  });

  // Real Field Experience Modal & Calibration Persistence
  const FIELD_LOGS_KEY = 'tbilisi_field_logs_v1';

  function loadFieldLogs() {
    try {
      const raw = localStorage.getItem(FIELD_LOGS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      state.fieldLogs = Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      state.fieldLogs = [];
    }
  }

  function saveFieldLogs() {
    try {
      localStorage.setItem(FIELD_LOGS_KEY, JSON.stringify(state.fieldLogs));
    } catch (_) {}
  }

  const CLARITY_LABELS = {
    clear: 'Clear Water',
    light_haze: 'Light Haze',
    moderate_fog: 'Moderate Fog',
    heavy_fog: 'Heavy Sandy Fog'
  };

  function renderSavedLogsList() {
    const listEl = document.getElementById('savedLogsList');
    if (!listEl) return;
    if (state.fieldLogs.length === 0) {
      listEl.innerHTML = `<div style="font-size:11px;color:#64748b">${tr('no_logs')}</div>`;
      return;
    }
    listEl.innerHTML = state.fieldLogs.slice().reverse().map((lg) => {
      const spName = speciesDisplayName(lg.speciesId);
      const lkName = lakeDisplayName(getLakeCfg(lg.lakeId || 'tbilisi_sea'));
      return `
        <div class="log-item">
          <div class="log-item-main">
            <strong>[${lkName}] ${spName} · ${lg.activityLevel}/5</strong> (${lg.date})
            <div class="log-item-meta">${Number(lg.lat).toFixed(4)}°N, ${Number(lg.lon).toFixed(4)}°E · ${lg.startHour}:00–${lg.endHour}:00 · ${loc(CLARITY_LABELS[lg.clarityLevel] || lg.clarityLevel)}</div>
            <div style="color:#94a3b8">${lg.waterCondition}${lg.waterTemp ? ` · ${lg.waterTemp}°C` : ''}${lg.notes ? ` — ${lg.notes}` : ''}</div>
          </div>
          <button class="btn-ghost btn-del-log" data-id="${lg.id}" type="button" style="font-size:10px;padding:2px 7px">${tr('btn_del')}</button>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.btn-del-log').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        state.fieldLogs = state.fieldLogs.filter((l) => l.id !== id);
        saveFieldLogs();
        renderSavedLogsList();
        recomputeModel();
      });
    });
  }

  const expModal = document.getElementById('experienceModal');
  function openLogModal() {
    const todayStr = new Date().toISOString().slice(0, 10);
    document.getElementById('logDate').value = todayStr;
    document.getElementById('logSpecies').value = state.speciesId;
    if (state.clickedSpot) {
      document.getElementById('logLat').value = state.clickedSpot.lat.toFixed(5);
      document.getElementById('logLon').value = state.clickedSpot.lon.toFixed(5);
      document.getElementById('logSpotHint').textContent = `Auto-filled from ${state.clickedSpot.spotLabel}`;
    } else {
      document.getElementById('logLat').value = state.lakeConfig.center.lat.toFixed(5);
      document.getElementById('logLon').value = state.lakeConfig.center.lon.toFixed(5);
      document.getElementById('logSpotHint').textContent = `Tip: Click ${state.lakeConfig.shortName} first to auto-fill exact GPS`;
    }
    renderSavedLogsList();
    expModal.classList.add('open');
    expModal.setAttribute('aria-hidden', 'false');
  }

  function closeLogModal() {
    expModal.classList.remove('open');
    expModal.setAttribute('aria-hidden', 'true');
  }

  document.getElementById('btnOpenLogModal').addEventListener('click', openLogModal);
  document.getElementById('btnCloseLogModal').addEventListener('click', closeLogModal);
  expModal.addEventListener('click', (e) => {
    if (e.target === expModal) closeLogModal();
  });

  document.getElementById('btnUseClickedSpot').addEventListener('click', () => {
    if (state.clickedSpot) {
      document.getElementById('logLat').value = state.clickedSpot.lat.toFixed(5);
      document.getElementById('logLon').value = state.clickedSpot.lon.toFixed(5);
      document.getElementById('logSpotHint').textContent = `Loaded ${state.clickedSpot.spotLabel}`;
    } else {
      document.getElementById('logSpotHint').textContent = 'No spot clicked yet — using reservoir center';
    }
  });

  document.getElementById('experienceForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const entry = {
      id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      lakeId: state.lakeId,
      date: document.getElementById('logDate').value,
      speciesId: document.getElementById('logSpecies').value,
      lat: parseFloat(document.getElementById('logLat').value),
      lon: parseFloat(document.getElementById('logLon').value),
      waterCondition: document.getElementById('logWaterCondition').value,
      clarityLevel: document.getElementById('logClarityLevel').value,
      startHour: parseInt(document.getElementById('logStartHour').value, 10),
      endHour: parseInt(document.getElementById('logEndHour').value, 10),
      activityLevel: parseInt(document.getElementById('logActivityLevel').value, 10),
      waterTemp: document.getElementById('logWaterTemp').value ? parseFloat(document.getElementById('logWaterTemp').value) : null,
      notes: document.getElementById('logNotes').value.trim()
    };
    state.fieldLogs.push(entry);
    saveFieldLogs();
    renderSavedLogsList();
    recomputeModel();
    document.getElementById('logNotes').value = '';
    closeLogModal();
  });

  document.getElementById('btnClearAllLogs').addEventListener('click', () => {
    state.fieldLogs = [];
    saveFieldLogs();
    renderSavedLogsList();
    recomputeModel();
  });

  // Animation loop for smooth wind drift streamlines & cloud highlight pulse
  let lastTs = 0;
  function animate(ts) {
    const dt = (ts - lastTs) / 1000 || 0.016;
    lastTs = ts;
    state.animPhase += Math.min(0.05, dt);
    renderer.render({
      layers: state.layers,
      cloudResult: state.cloudResult,
      limno: state.limno,
      hoverSample: state.hoverSample,
      clickedSpot: state.clickedSpot,
      fieldLogs: getActiveLakeLogs(),
      selectedAreaRank: state.selectedAreaRank,
      baseMapMode: state.baseMapMode,
      animPhase: state.animPhase,
      userLocation: (state.gpsEnabled && state.userLocation) ? state.userLocation : null,
      phoneHeading: state.phoneHeading
    });
    updateCompassHUD();
    requestAnimationFrame(animate);
  }

  window.addEventListener('resize', () => {
    resizeCanvas();
    updateUI();
  });

  // Boot
  resizeCanvas();
  renderer.fitToCanvas();
  loadFieldLogs();
  I18N.applyDOMTranslations();
  document.querySelectorAll('#langSwitcher .lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      I18N.setLang(btn.dataset.lang);
      I18N.applyDOMTranslations();
      syncMobileNavMode();
      syncOverlayPillLabels();
      syncGpsButtonUI();
      applyLakeMetadataUI();
      updateUI();
      if (state.clickedCoords) {
        updateProbeReadout(state.clickedCoords.mx, state.clickedCoords.my);
      } else {
        updateProbeReadout(1e9, 1e9);
        document.getElementById('snCoords').textContent = tr('sonar_hover');
      }
      renderSavedLogsList();
    });
  });
  applyLakeMetadataUI();
  try {
    const saved = localStorage.getItem(SONAR_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        bath.blendSonarPoints(parsed);
        renderer.refreshBathymetry();
        document.getElementById('sonarMergeStatus').textContent = `Unified Map + ${parsed.length} Sonar Pts`;
        document.getElementById('btnClearSonar').style.display = 'inline-block';
      }
    }
  } catch (_) {}
  recomputeModel();
  syncLiveWeather();
  syncSentinel2();
  setInterval(syncLiveWeather, 15 * 60 * 1000); // auto-update every 15 min
  setInterval(syncSentinel2, 12 * 3600 * 1000); // periodic Sentinel-2 & monthly water-level auto check

  // PWA Service Worker & Mobile Borderless Fullscreen Install Prompt (Android & iOS)
  // Live GPS Sharing, Aiming Compass HUD & Fullscreen Camera AR Hotspots
  const locAr = window.TbilisiLocationAR;
  const sensorMgr = locAr ? locAr.createSensorManager((ev) => {
    if (ev.type === 'orientation') {
      if (ev.headingDeg != null) state.phoneHeading = ev.headingDeg;
      if (ev.pitchDeg != null) state.pitchDeg = ev.pitchDeg;
      state.hasCompassSensor = !!ev.hasCompass;
    }
  }) : null;

  function syncGpsButtonUI() {
    const btn = document.getElementById('btnLiveGps');
    const txt = document.getElementById('btnLiveGpsText');
    const shoreLbl = document.getElementById('snShoreLabel');
    if (btn) {
      btn.classList.toggle('active', state.gpsEnabled);
      btn.setAttribute('aria-pressed', state.gpsEnabled ? 'true' : 'false');
    }
    if (txt) {
      if (!state.gpsEnabled) {
        txt.setAttribute('data-i18n', 'btn_gps_off');
        txt.textContent = tr('btn_gps_off');
      } else if (state.userLocation) {
        txt.removeAttribute('data-i18n');
        txt.textContent = `${tr('btn_gps_on')} (±${Math.round(state.userLocation.accuracyM || 10)}${unitM()})`;
      } else {
        txt.removeAttribute('data-i18n');
        txt.textContent = `${tr('btn_gps_on')}...`;
      }
    }
    if (shoreLbl) {
      const useGps = !!(state.gpsEnabled && state.userLocation);
      const k = useGps ? 'sonar_dist_you' : 'sonar_shore';
      shoreLbl.setAttribute('data-i18n', k);
      shoreLbl.textContent = tr(k);
    }
  }

  function getActiveTargetPoint() {
    if (state.clickedSpot) {
      return {
        lat: state.clickedSpot.lat,
        lon: state.clickedSpot.lon,
        label: state.clickedSpot.spotLabel,
        depthLabel: `${state.clickedSpot.recMinZ.toFixed(1)}–${state.clickedSpot.recMaxZ.toFixed(1)}${unitM()}`
      };
    }
    if (state.selectedAreaRank && state.cloudResult && state.cloudResult.suggestions) {
      const a = state.cloudResult.suggestions.find((x) => x.rank === state.selectedAreaRank);
      if (a) {
        return {
          lat: a.lat,
          lon: a.lon,
          label: a.areaName,
          depthLabel: `${a.avgDepth}${unitM()}`
        };
      }
    }
    return null;
  }

  function updateCompassHUD() {
    if (!locAr) return;
    const compassCanvas = document.getElementById('compassCanvas');
    const compassReadout = document.getElementById('compassReadout');
    if (!compassCanvas || !compassReadout) return;

    const compassBox = document.getElementById('compassHud');
    const target = getActiveTargetPoint();
    const hasGps = !!(state.gpsEnabled && state.userLocation && Number.isFinite(state.userLocation.lat));
    if (compassBox) {
      compassBox.classList.toggle('compass-idle-hidden', !target && !hasGps);
    }
    const origin = hasGps
      ? state.userLocation
      : (state.lakeConfig && state.lakeConfig.center) || { lat: 41.742, lon: 44.855 };
    const phoneHdg = state.phoneHeading != null
      ? state.phoneHeading
      : (hasGps && state.userLocation.gpsHeadingDeg != null ? state.userLocation.gpsHeadingDeg : 0);

    let tBearing = null;
    let tDistM = null;
    if (target) {
      tBearing = locAr.bearingDeg(origin.lat, origin.lon, target.lat, target.lon);
      tDistM = locAr.haversineMeters(origin.lat, origin.lon, target.lat, target.lon);
    }

    locAr.renderAimCompass(compassCanvas, {
      hasTarget: !!target,
      targetBearing: tBearing,
      targetDistM: tDistM,
      phoneHeading: phoneHdg,
      hasCompassSensor: state.hasCompassSensor,
      gpsActive: hasGps,
      lang: I18N.getLang()
    });

    if (!target) {
      compassReadout.classList.remove('locked');
      compassReadout.textContent = tr('compass_idle');
    } else {
      const relDeg = locAr.shortestAngleDiff(tBearing, phoneHdg);
      const isLocked = Math.abs(relDeg) <= 8;
      const distStr = locAr.formatDistance(tDistM, I18N.getLang());
      compassReadout.classList.toggle('locked', isLocked);
      if (isLocked) {
        compassReadout.textContent = `${distStr} · ${tr('compass_cast_lock')}`;
      } else {
        const card = I18N.trCardinal(window.TbilisiWeather.degToCardinal(tBearing));
        compassReadout.textContent = `${hasGps ? '' : '~'}${distStr} · ${Math.round(tBearing)}° ${card}`;
      }
    }
  }

  function enableLiveGps(shouldCenter = false) {
    if (!sensorMgr) return;
    sensorMgr.requestCompassPermission().catch(() => {});
    state.gpsEnabled = true;
    syncGpsButtonUI();
    sensorMgr.startGps(
      (pos) => {
        state.userLocation = pos;
        syncGpsButtonUI();
        renderClickedSpotCard();
        if (state.clickedCoords) {
          updateProbeReadout(state.clickedCoords.mx, state.clickedCoords.my);
        }
        if (shouldCenter && bath) {
          const [mx, my] = bath.toMeters(pos.lon, pos.lat);
          // Only auto-pan onto position if reasonably near the active lake (~6 km)
          if (Math.hypot(mx, my) < 8000) {
            renderer.view.cx = mx;
            renderer.view.cy = my;
          }
          shouldCenter = false;
        }
      },
      (err) => {
        console.warn('Geolocation error:', err);
        state.gpsEnabled = false;
        state.userLocation = null;
        sensorMgr.stopGps();
        syncGpsButtonUI();
        renderClickedSpotCard();
        const msg = I18N.getLang() === 'ru'
          ? 'Не удалось получить геолокацию (GPS). Разрешите доступ к местоположению в браузере.'
          : I18N.getLang() === 'ka'
            ? 'GPS მდებარეობის მიღება ვერ მოხერხდა. გთხოვთ დართოთ ლოკაციის ნებართვა ბრაუზერში.'
            : 'Unable to read GPS location. Please allow location access in your browser.';
        alert(msg);
      }
    );
  }

  function disableLiveGps() {
    state.gpsEnabled = false;
    state.userLocation = null;
    if (sensorMgr) sensorMgr.stopGps();
    syncGpsButtonUI();
    renderClickedSpotCard();
    if (state.clickedCoords) {
      updateProbeReadout(state.clickedCoords.mx, state.clickedCoords.my);
    }
    updateCompassHUD();
  }

  const btnLiveGps = document.getElementById('btnLiveGps');
  if (btnLiveGps) {
    btnLiveGps.addEventListener('click', () => {
      if (state.gpsEnabled) disableLiveGps();
      else enableLiveGps(true);
    });
  }

  const compassHud = document.getElementById('compassHud');
  if (compassHud && sensorMgr) {
    compassHud.addEventListener('click', () => {
      sensorMgr.requestCompassPermission().catch(() => {});
    });
  }

  // Fullscreen AR Hotspot Controller
  const arCtrl = locAr ? locAr.createARController({
    overlay: document.getElementById('arOverlay'),
    video: document.getElementById('arVideo'),
    canvas: document.getElementById('arCanvas'),
    simBanner: document.getElementById('arSimBanner'),
    onSelectHotspot: (hs) => {
      if (!hs) return;
      const [mx, my] = bath.toMeters(hs.lon, hs.lat);
      state.clickedCoords = { mx, my };
      state.selectedAreaRank = hs.rank || null;
      recomputeModel();
      updateProbeReadout(mx, my);
      const stEl = document.getElementById('arStatusText');
      if (stEl) {
        stEl.textContent = `${hs.title} · ${locAr.formatDistance(hs.distM, I18N.getLang())} (${Math.round(hs.bearingDeg)}°)`;
      }
    },
    getARData: () => {
      const origin = (state.gpsEnabled && state.userLocation)
        ? state.userLocation
        : (state.lakeConfig && state.lakeConfig.center) || { lat: 41.742, lon: 44.855 };
      const lang = I18N.getLang();
      const hotspots = [];
      const res = state.cloudResult;
      const zoneWord = lang === 'ru' ? 'ЗОНА' : lang === 'ka' ? 'ზონა' : 'ZONE';

      if (res && Array.isArray(res.suggestions)) {
        for (const a of res.suggestions) {
          hotspots.push({
            kind: 'zone',
            rank: a.rank,
            lat: a.lat,
            lon: a.lon,
            title: `${zoneWord} ${a.rank} · ${a.concentrationPct}%`,
            shortTitle: `${zoneWord} ${a.rank}`,
            depthLabel: `${a.avgDepth}${unitM()}`,
            distM: locAr.haversineMeters(origin.lat, origin.lon, a.lat, a.lon),
            bearingDeg: locAr.bearingDeg(origin.lat, origin.lon, a.lat, a.lon)
          });
        }
      }
      if (state.clickedSpot) {
        hotspots.push({
          kind: 'clicked',
          lat: state.clickedSpot.lat,
          lon: state.clickedSpot.lon,
          title: tr('ar_target_spot'),
          shortTitle: tr('ar_target_short'),
          depthLabel: `${state.clickedSpot.recMinZ.toFixed(1)}–${state.clickedSpot.recMaxZ.toFixed(1)}${unitM()}`,
          distM: locAr.haversineMeters(origin.lat, origin.lon, state.clickedSpot.lat, state.clickedSpot.lon),
          bearingDeg: locAr.bearingDeg(origin.lat, origin.lon, state.clickedSpot.lat, state.clickedSpot.lon)
        });
      }
      return {
        hotspots,
        phoneHeading: state.phoneHeading,
        pitchDeg: state.pitchDeg,
        hasCompassSensor: state.hasCompassSensor,
        accentColor: (res && res.meta && res.meta.accent) || '#38bdf8',
        lang
      };
    }
  }) : null;

  const btnArMode = document.getElementById('btnArMode');
  const btnArClose = document.getElementById('btnArClose');
  const btnArLockNearest = document.getElementById('btnArLockNearest');
  if (btnArMode && arCtrl) {
    btnArMode.addEventListener('click', () => {
      if (sensorMgr) sensorMgr.requestCompassPermission().catch(() => {});
      if (!state.gpsEnabled) enableLiveGps(false);
      const titleEl = document.getElementById('arTitlePill');
      if (titleEl) {
        const spName = speciesDisplayName(state.speciesId);
        const pct = state.cloudResult?.activity?.activityScore ?? '--';
        titleEl.textContent = `${lakeDisplayName(state.lakeConfig)} · ${spName} (${pct}%)`;
      }
      arCtrl.open(state.phoneHeading ?? 325);
    });
  }
  if (btnArClose && arCtrl) {
    btnArClose.addEventListener('click', () => arCtrl.close());
  }
  if (btnArLockNearest) {
    btnArLockNearest.addEventListener('click', () => {
      const top = state.cloudResult?.suggestions?.[0];
      if (!top) return;
      const [mx, my] = bath.toMeters(top.lon, top.lat);
      state.clickedCoords = { mx, my };
      state.selectedAreaRank = top.rank;
      recomputeModel();
      updateProbeReadout(mx, my);
      const stEl = document.getElementById('arStatusText');
      if (stEl && locAr) {
        const origin = (state.gpsEnabled && state.userLocation) ? state.userLocation : state.lakeConfig.center;
        const dm = locAr.haversineMeters(origin.lat, origin.lon, top.lat, top.lon);
        const brg = Math.round(locAr.bearingDeg(origin.lat, origin.lon, top.lat, top.lon));
        stEl.textContent = `${top.areaName} · ${locAr.formatDistance(dm, I18N.getLang())} (${brg}°)`;
      }
    });
  }

  syncGpsButtonUI();
  updateCompassHUD();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js?v=20').catch(() => {});
  }
  const installModal = document.getElementById('installAppModal');
  const btnInstallApp = document.getElementById('btnInstallApp');
  const btnCloseInstallModal = document.getElementById('btnCloseInstallModal');
  const installNativeBox = document.getElementById('installNativeBox');
  const btnTriggerNativeInstall = document.getElementById('btnTriggerNativeInstall');
  const installStatusBanner = document.getElementById('installStatusBanner');
  let deferredInstallPrompt = null;

  function isStandaloneMode() {
    return window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches ||
      window.navigator.standalone === true;
  }

  function syncInstallUI() {
    const inApp = isStandaloneMode();
    if (btnInstallApp) btnInstallApp.style.display = inApp ? 'none' : 'inline-flex';
    if (installStatusBanner) {
      installStatusBanner.classList.toggle('installed', inApp);
      installStatusBanner.setAttribute('data-i18n', inApp ? 'install_status_standalone' : 'install_status_browser');
      installStatusBanner.textContent = tr(inApp ? 'install_status_standalone' : 'install_status_browser');
    }
    if (installNativeBox) {
      installNativeBox.style.display = (!inApp && deferredInstallPrompt) ? 'block' : 'none';
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    syncInstallUI();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    if (installModal) installModal.classList.remove('open');
    syncInstallUI();
  });

  async function triggerNativeInstallOrOpenModal() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      try {
        await deferredInstallPrompt.userChoice;
      } catch (_) {}
      deferredInstallPrompt = null;
      syncInstallUI();
      return;
    }
    if (installModal) {
      syncInstallUI();
      installModal.classList.add('open');
      installModal.setAttribute('aria-hidden', 'false');
    }
  }

  if (btnInstallApp) {
    btnInstallApp.addEventListener('click', triggerNativeInstallOrOpenModal);
  }
  if (btnTriggerNativeInstall) {
    btnTriggerNativeInstall.addEventListener('click', triggerNativeInstallOrOpenModal);
  }
  if (btnCloseInstallModal && installModal) {
    btnCloseInstallModal.addEventListener('click', () => {
      installModal.classList.remove('open');
      installModal.setAttribute('aria-hidden', 'true');
    });
    installModal.addEventListener('click', (e) => {
      if (e.target === installModal) {
        installModal.classList.remove('open');
        installModal.setAttribute('aria-hidden', 'true');
      }
    });
  }
  syncInstallUI();
  requestAnimationFrame(animate);
})();
