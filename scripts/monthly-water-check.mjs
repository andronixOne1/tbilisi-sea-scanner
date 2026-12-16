#!/usr/bin/env node
/**
 * Automated Monthly Water-Level Sync Metadata Checker
 * Queries AWS Earth Search Sentinel-2 L2A for each lake and updates
 * waterLevelDate / waterLevelSource in js/tbilisi_data.js & js/lakes_data.js
 * when a newer low-cloud acquisition is confirmed.
 */
import fs from 'node:fs';
import vm from 'node:vm';

const STAC_URL = 'https://earth-search.aws.element84.com/v1/search';

function loadRegistry() {
  const ctx = { window: {}, global: {}, console, Math };
  ctx.window = ctx;
  ctx.global = ctx;
  vm.runInNewContext(fs.readFileSync('js/tbilisi_data.js', 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync('js/lakes_data.js', 'utf8'), ctx);
  return ctx.LAKE_REGISTRY;
}

async function queryLatestClearScene(bounds) {
  const res = await fetch(STAC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      collections: ['sentinel-2-l2a'],
      bbox: [bounds.minLon, bounds.minLat, bounds.maxLon, bounds.maxLat],
      limit: 12
    })
  });
  if (!res.ok) throw new Error(`STAC HTTP ${res.status}`);
  const stac = await res.json();
  const feats = (stac.features || []).filter(
    (f) => f.properties && (f.properties['proj:epsg'] || 32638) === 32638
  );
  // Prefer whole-tile cloud cover <= 20% for unattended metadata updates (browser SCL handles partial clouds per-lake)
  const lowCloud = feats.find((f) => (f.properties['eo:cloud_cover'] ?? 100) <= 20);
  const chosen = lowCloud || feats[0];
  if (!chosen) return null;
  return {
    date: (chosen.properties.datetime || '').slice(0, 10),
    tileCloudPct: Math.round(chosen.properties['eo:cloud_cover'] ?? 0)
  };
}

async function main() {
  const registry = loadRegistry();
  let tbilisiJs = fs.readFileSync('js/tbilisi_data.js', 'utf8');
  let lakesJs = fs.readFileSync('js/lakes_data.js', 'utf8');
  let changed = false;

  for (const [id, cfg] of Object.entries(registry)) {
    const info = await queryLatestClearScene(cfg.bounds);
    if (!info || !info.date) {
      console.log(`${id}: no Sentinel-2 candidate found`);
      continue;
    }
    const prevDate = cfg.waterLevelDate || '2026-01-01';
    console.log(`${id}: current=${prevDate}, latestLowCloudS2=${info.date} (tileCloud=${info.tileCloudPct}%)`);
    if (info.date > prevDate && info.tileCloudPct <= 20) {
      if (id === 'tbilisi_sea') {
        const updated = tbilisiJs.replace(
          /waterLevelDate:\s*['"][^'"]+['"]/,
          `waterLevelDate: '${info.date}'`
        );
        if (updated !== tbilisiJs) { tbilisiJs = updated; changed = true; }
      } else {
        const idPattern = new RegExp(`("id":"${id}".*?"waterLevelDate":")[^"]+(")`);
        const updated = lakesJs.replace(idPattern, `$1${info.date}$2`);
        if (updated !== lakesJs) { lakesJs = updated; changed = true; }
      }
    }
  }

  if (changed && process.argv.includes('--write')) {
    fs.writeFileSync('js/tbilisi_data.js', tbilisiJs, 'utf8');
    fs.writeFileSync('js/lakes_data.js', lakesJs, 'utf8');
    console.log('Updated waterLevelDate metadata.');
  } else {
    console.log('Dry check complete (pass --write to persist updates).');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
