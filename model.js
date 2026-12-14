// Browser port of the Python model (clean_halfhourly.py, fit_pv_orientation.py, model_halfhourly.py,
// battery_sizing.py). The Python is the reference: web/test/test_model.mjs checks this file against it.
// No DOM in here, so Node can run it too.

const RAD = Math.PI / 180;
const HH_MS = 30 * 60 * 1000;
const sind = (d) => Math.sin(d * RAD);
const cosd = (d) => Math.cos(d * RAD);

export const DEFAULTS = {
  roundTrip: 0.9, // battery round-trip efficiency
  existingMaxKwhPerHH: 1.5, // today's battery: 3 kW
  systemEfficiency: 0.85, // kWp -> delivered, when there are no monthly totals to scale to
  lifetimeYears: 15,
  sizes: Array.from({ length: 51 }, (_, i) => i * 2),
};

// ---------- meter data ----------

/** Octopus half-hourly CSV -> Map(utc ms -> kWh). Octopus mixes +00:00 and +01:00 offsets; Date handles both.
 * An export MPAN's file has the same layout (its "consumption" is what was exported). If the file has
 * Octopus's "Estimated Cost Excl. Tax (p)" column, readings.costs is Map(utc ms -> pence), else null. */
export function parseOctopusCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const head = lines[0].split(",").map((s) => s.trim().toLowerCase());
  const kwhCol = head.findIndex((h) => h.startsWith("consumption"));
  const startCol = head.indexOf("start");
  const costCol = head.findIndex((h) => h.startsWith("estimated cost"));
  if (kwhCol < 0 || startCol < 0) throw new Error("Expected an Octopus file with 'Consumption (kwh)' and 'Start' columns");
  const readings = new Map();
  readings.costs = costCol >= 0 ? new Map() : null;
  for (const line of lines.slice(1)) {
    const cells = line.split(",");
    const t = Date.parse(cells[startCol].trim());
    const kwh = parseFloat(cells[kwhCol]);
    if (Number.isNaN(t) || Number.isNaN(kwh)) continue;
    if (readings.has(t)) throw new Error(`Duplicate reading at ${cells[startCol].trim()}`);
    readings.set(t, kwh);
    const cost = costCol >= 0 ? parseFloat(cells[costCol]) : NaN;
    if (readings.costs && Number.isFinite(cost)) readings.costs.set(t, cost);
  }
  if (!readings.size) throw new Error("No readings found in the file");
  return readings;
}

const ukFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function ukParts(ms) {
  const p = Object.fromEntries(ukFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function median(values) {
  const v = values.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function groupIndex(keys) {
  const g = new Map();
  keys.forEach((k, i) => (g.has(k) ? g.get(k).push(i) : g.set(k, [i])));
  return g;
}

/** Every half-hour from first to last reading. Missing import filled with the month's median for that
 * time of day; base load = each day's median for 01:00-04:00 GMT (month median if the day has none). */
export function buildHalfHours(readings) {
  const times = [...readings.keys()];
  const first = Math.min(...times), last = Math.max(...times);
  const n = Math.round((last - first) / HH_MS) + 1;
  const start = new Float64Array(n), imp = new Float64Array(n), filled = new Array(n);
  const date = new Array(n), time = new Array(n), month = new Array(n);
  for (let i = 0; i < n; i++) {
    const t = first + i * HH_MS;
    const uk = ukParts(t);
    start[i] = t; date[i] = uk.date; time[i] = uk.time; month[i] = uk.date.slice(0, 7);
    imp[i] = readings.has(t) ? readings.get(t) : NaN;
    filled[i] = !readings.has(t);
  }
  const byMonthTime = groupIndex(month.map((m, i) => `${m} ${time[i]}`));
  const byTime = groupIndex(time);
  for (const idx of byMonthTime.values()) {
    const typical = median(idx.map((i) => imp[i]));
    for (const i of idx) if (filled[i]) imp[i] = typical;
  }
  for (const idx of byTime.values()) { // a whole month missing at this time: use any month's
    const typical = median(idx.map((i) => imp[i]));
    for (const i of idx) if (Number.isNaN(imp[i])) imp[i] = typical;
  }
  const nightByDay = new Map();
  for (let i = 0; i < n; i++) {
    const h = new Date(start[i]).getUTCHours();
    if (h >= 1 && h <= 3 && !filled[i]) (nightByDay.get(date[i]) ?? nightByDay.set(date[i], []).get(date[i])).push(imp[i]);
  }
  const base = new Float64Array(n);
  for (let i = 0; i < n; i++) base[i] = nightByDay.has(date[i]) ? median(nightByDay.get(date[i])) : NaN;
  for (const idx of groupIndex(month).values()) {
    const m = median(idx.map((i) => base[i]));
    for (const i of idx) if (Number.isNaN(base[i])) base[i] = m;
  }
  // Unit rate (£/kWh, excl. VAT) from the file's cost column, as verify_battery.load(): cost / kWh where kWh > 0,
  // gaps filled with the month's median rate.
  let rate = null;
  if (readings.costs?.size) {
    rate = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const k = readings.get(start[i]), c = readings.costs.get(start[i]);
      if (k > 0 && Number.isFinite(c)) rate[i] = c / 100 / k;
    }
    for (const idx of groupIndex(month).values()) {
      const m = median(idx.map((i) => rate[i]));
      for (const i of idx) if (Number.isNaN(rate[i])) rate[i] = m;
    }
    const all = median(Array.from(rate));
    for (let i = 0; i < n; i++) if (Number.isNaN(rate[i])) rate[i] = all;
  }
  return { start, date, time, month, imp, filled, base, n, rate };
}

/** A second half-hourly file (e.g. export) on the import file's half-hours. Gaps are filled like import:
 * the month's median for that time of day. Returns { values, missing } (missing = count filled). */
export function alignToHalfHours(hh, readings) {
  const v = Float64Array.from(hh.start, (t) => (readings.has(t) ? readings.get(t) : NaN));
  const missing = v.filter(Number.isNaN).length;
  for (const keys of [hh.month.map((m, i) => `${m} ${hh.time[i]}`), hh.time]) {
    for (const idx of groupIndex(keys).values()) {
      const typical = median(idx.map((i) => v[i]));
      for (const i of idx) if (Number.isNaN(v[i])) v[i] = typical;
    }
  }
  for (let i = 0; i < hh.n; i++) if (Number.isNaN(v[i])) v[i] = 0;
  return { values: v, missing };
}

// ---------- sun and panels ----------

/** NOAA solar position with the SPA refraction pvlib uses (1013.25 hPa, 12 degC). Degrees. */
export function solarPosition(ms, lat, lon) {
  const jc = (ms / 86400000 + 2440587.5 - 2451545) / 36525;
  const L = (280.46646 + jc * (36000.76983 + jc * 0.0003032)) % 360;
  const M = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
  const e = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);
  const C = sind(M) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) + sind(2 * M) * (0.019993 - 0.000101 * jc) + sind(3 * M) * 0.000289;
  const omega = 125.04 - 1934.136 * jc;
  const appLong = L + C - 0.00569 - 0.00478 * sind(omega);
  const obliq = 23 + (26 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) / 60 + 0.00256 * cosd(omega);
  const decl = Math.asin(sind(obliq) * sind(appLong)) / RAD;
  const y = Math.tan((obliq / 2) * RAD) ** 2;
  const eqTime = 4 / RAD * (y * sind(2 * L) - 2 * e * sind(M) + 4 * e * y * sind(M) * cosd(2 * L)
    - 0.5 * y * y * sind(4 * L) - 1.25 * e * e * sind(2 * M));
  const d = new Date(ms);
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
  const tst = (((minutes + eqTime + 4 * lon) % 1440) + 1440) % 1440;
  const ha = tst / 4 < 0 ? tst / 4 + 180 : tst / 4 - 180;
  const cosZ = Math.min(1, Math.max(-1, sind(lat) * sind(decl) + cosd(lat) * cosd(decl) * cosd(ha)));
  const zenith = Math.acos(cosZ) / RAD;
  const elev = 90 - zenith;
  const refraction = elev >= -0.83337
    ? (1013.25 / 1010) * (283 / 285) * 1.02 / (60 * Math.tan((elev + 10.3 / (elev + 5.11)) * RAD)) : 0;
  const azCos = (sind(lat) * cosZ - sind(decl)) / (cosd(lat) * sind(zenith));
  const az0 = Math.acos(Math.min(1, Math.max(-1, azCos))) / RAD;
  const azimuth = ha > 0 ? (az0 + 180) % 360 : (540 - az0) % 360;
  return { apparentZenith: zenith - refraction, azimuth };
}

function dayOfYearUtc(ms) {
  const d = new Date(ms);
  return Math.floor((ms - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000) + 1;
}

export function extraRadiation(ms) { // pvlib 'spencer'
  const B = (2 * Math.PI / 365) * (dayOfYearUtc(ms) - 1);
  return 1366.1 * (1.00011 + 0.034221 * Math.cos(B) + 0.00128 * Math.sin(B) + 0.000719 * Math.cos(2 * B) + 7.7e-5 * Math.sin(2 * B));
}

/** Plane-of-array irradiance, as pvlib.irradiance.get_total_irradiance (haydavies or isotropic). */
function poaGlobal(tilt, azimuth, zen, sunAz, dni, ghi, dhi, dniExtra) {
  const proj = Math.min(1, Math.max(-1, cosd(tilt) * cosd(zen) + sind(tilt) * sind(zen) * cosd(sunAz - azimuth)));
  const beam = Math.max(dni * proj, 0);
  let sky;
  if (dniExtra === undefined) sky = dhi * (1 + cosd(tilt)) * 0.5;
  else {
    const Rb = Math.max(proj, 0) / Math.max(cosd(zen), 0.01745);
    const AI = dni / dniExtra;
    sky = Math.max(dhi * (1 - AI) * 0.5 * (1 + cosd(tilt)), 0) + Math.max(dhi * AI * Rb, 0);
  }
  const ground = ghi * 0.25 * (1 - cosd(tilt)) * 0.5;
  const poa = beam + sky + ground;
  return Number.isNaN(poa) ? 0 : poa;
}

/** Open-Meteo archive JSON -> hourly arrays. Radiation is the mean over the hour ENDING at each time. */
export function parseWeather(json) {
  const h = json.hourly;
  const hourEnd = h.time.map((t) => Date.parse(t + "Z"));
  return {
    hourEnd, ghi: h.shortwave_radiation, dni: h.direct_normal_irradiance, dhi: h.diffuse_radiation,
    temp: h.temperature_2m, wind: h.wind_speed_10m,
  };
}

export function weatherUrl(lat, lon, startDate, endDate) {
  return "https://archive-api.open-meteo.com/v1/archive?" + new URLSearchParams({
    latitude: lat, longitude: lon, start_date: startDate, end_date: endDate,
    hourly: "shortwave_radiation,direct_normal_irradiance,diffuse_radiation,temperature_2m,wind_speed_10m",
    timezone: "GMT", wind_speed_unit: "ms",
  });
}

/** Sun position and extraterrestrial radiation at the middle of each weather hour (reused across panel fits). */
export function sunTable(w, lat, lon) {
  const zen = new Float64Array(w.hourEnd.length), az = new Float64Array(w.hourEnd.length), extra = new Float64Array(w.hourEnd.length);
  w.hourEnd.forEach((te, i) => {
    const sun = solarPosition(te - HH_MS, lat, lon);
    zen[i] = sun.apparentZenith; az[i] = sun.azimuth; extra[i] = extraRadiation(te - HH_MS);
  });
  return { zen, az, extra };
}

/** Hourly kWh from 1 kW of panels before system losses: Float64Array aligned with w.hourEnd. As pv_per_kwp. */
function pvPerKwpArray(w, sun, { tilt, azimuth, horizon = 0 }) {
  const out = new Float64Array(w.hourEnd.length);
  for (let i = 0; i < out.length; i++) {
    const dni = 90 - sun.zen[i] >= horizon ? w.dni[i] : 0;
    const poa = poaGlobal(tilt, azimuth, sun.zen[i], sun.az[i], dni, w.ghi[i], w.dhi[i], sun.extra[i]);
    const cell = w.temp[i] + poa / (25 + 6.84 * w.wind[i]);
    out[i] = (poa / 1000) * (1 - 0.004 * (cell - 25));
  }
  return out;
}

/** Same as pvPerKwpArray, as Map(hourEnd ms -> kWh). */
export function pvPerKwp(w, lat, lon, panels) {
  const a = pvPerKwpArray(w, sunTable(w, lat, lon), panels);
  return new Map(w.hourEnd.map((te, i) => [te, a[i]]));
}

/**
 * Estimate panel tilt, direction, low-sun shading and size, as fit_pv_orientation.py: every combination is
 * scored on (1) monthly generation totals and (2) how well "overnight base load minus PV" matches import on
 * quiet sunny hours, Mar-Oct; both errors relative to their median across the grid, added.
 * monthlyGen: {'YYYY-MM': kWh}. fitMonths: months used to set the size (default: all given).
 */
export function fitPanels(hh, w, lat, lon, monthlyGen, { fitMonths, tilts = range(10, 60, 5),
  azimuths = range(120, 240, 10), horizons = range(0, 24, 3) } = {}) {
  const months = Object.keys(monthlyGen).filter((m) => monthlyGen[m] > 0);
  const fit = new Set(fitMonths ?? months);
  if (months.length < 3) throw new Error("Enter at least 3 months of generation readings to estimate the panels");
  const hourMonth = w.hourEnd.map((t) => new Date(t).toISOString().slice(0, 7));

  // complete hours of real (not filled) import, labelled by hour end like the weather
  const hourly = new Map(), count = new Map();
  for (let i = 0; i < hh.n; i++) {
    if (hh.filled[i]) continue;
    const he = Math.floor(hh.start[i] / 3600000) * 3600000 + 3600000;
    hourly.set(he, (hourly.get(he) ?? 0) + hh.imp[i]);
    count.set(he, (count.get(he) ?? 0) + 1);
  }
  const night = new Map();
  for (const [he, v] of hourly) {
    const d = new Date(he);
    if (count.get(he) === 2 && d.getUTCHours() >= 1 && d.getUTCHours() <= 4) {
      const day = d.toISOString().slice(0, 10);
      (night.get(day) ?? night.set(day, []).get(day)).push(v);
    }
  }
  const baseByDay = new Map([...night].map(([d, v]) => [d, median(v)]));
  const scored = []; // [weather index, import, base] for quiet Mar-Oct hours (pv > 0 checked per fit)
  w.hourEnd.forEach((he, i) => {
    if (count.get(he) !== 2) return;
    const d = new Date(he), base = baseByDay.get(d.toISOString().slice(0, 10));
    const imp = hourly.get(he);
    if (base === undefined || d.getUTCMonth() < 2 || d.getUTCMonth() > 9 || imp > base + 0.2) return;
    scored.push([i, imp, base]);
  });

  const sun = sunTable(w, lat, lon);
  const rows = [];
  for (const tilt of tilts) for (const azimuth of azimuths) for (const horizon of horizons) {
    const pv1 = pvPerKwpArray(w, sun, { tilt, azimuth, horizon });
    const modelled = {};
    pv1.forEach((v, i) => (modelled[hourMonth[i]] = (modelled[hourMonth[i]] ?? 0) + v));
    let gm = 0, mm = 0;
    for (const m of months) if (fit.has(m)) { gm += monthlyGen[m] * (modelled[m] ?? 0); mm += (modelled[m] ?? 0) ** 2; }
    const scale = gm / mm;
    const monthErr = Math.sqrt(months.reduce((s, m) => s + ((monthlyGen[m] - scale * (modelled[m] ?? 0)) / monthlyGen[m]) ** 2, 0) / months.length) * 100;
    let err = 0, n = 0;
    for (const [i, imp, base] of scored) {
      const pv = scale * pv1[i];
      if (pv > 0.01) { err += Math.abs(imp - Math.max(0, base - pv)); n++; }
    }
    rows.push({ tilt, azimuth, horizon, scale, monthErr, importErr: err / n });
  }
  const mMed = median(rows.map((r) => r.monthErr)), iMed = median(rows.map((r) => r.importErr));
  rows.forEach((r) => (r.combined = r.monthErr / mMed + r.importErr / iMed));
  rows.sort((a, b) => a.combined - b.combined);
  return { best: rows[0], rows };
}

function range(from, to, step) {
  return Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
}

/** Clear-sky share of each half-hour within its hour (Haurwitz + Erbs), as halfhourly_pv. */
function clearSkyPoa(ms, lat, lon, { tilt, azimuth, horizon = 0 }) {
  const sun = solarPosition(ms, lat, lon);
  const z = sun.apparentZenith;
  const cz = cosd(z);
  const ghi = cz > 0 ? 1098 * cz * Math.exp(-0.059 / cz) : 0;
  const kt = Math.min(Math.max(ghi / (extraRadiation(ms) * Math.max(cz, 0.065)), 0), 1);
  let df = 1 - 0.09 * kt;
  if (kt > 0.22 && kt <= 0.8) df = 0.9511 - 0.1604 * kt + 4.388 * kt ** 2 - 16.638 * kt ** 3 + 12.336 * kt ** 4;
  if (kt > 0.8) df = 0.165;
  let dhi = df * ghi;
  let dni = (ghi - dhi) / cz;
  if (z > 87 || ghi < 0 || dni < 0) { dni = 0; dhi = ghi; }
  if (90 - z < horizon) dni = 0;
  return poaGlobal(tilt, azimuth, z, sun.azimuth, dni, ghi, dhi);
}

export function halfhourlyPv(hh, w, lat, lon, panels, scale) {
  const hourly = pvPerKwp(w, lat, lon, panels);
  const pv = new Float64Array(hh.n);
  const poa = Array.from(hh.start, (s) => clearSkyPoa(s + HH_MS / 2, lat, lon, panels));
  const hourEnd = Array.from(hh.start, (s) => Math.floor(s / 3600000) * 3600000 + 3600000);
  const sums = new Map();
  hourEnd.forEach((h, i) => sums.set(h, (sums.get(h) ?? 0) + poa[i]));
  for (let i = 0; i < hh.n; i++) {
    const share = sums.get(hourEnd[i]) > 0 ? poa[i] / sums.get(hourEnd[i]) : 0.5;
    const kwh = hourly.get(hourEnd[i]);
    pv[i] = kwh === undefined ? NaN : scale * kwh * share;
  }
  return pv;
}

// ---------- splitting PV between the hall, today's battery and export ----------

function allocateBattery(surplus, base, days, monthCharge, capacity, maxPerHH, roundTrip) {
  const n = surplus.length;
  const charge = new Float64Array(n), discharge = new Float64Array(n);
  const dayIdx = groupIndex(days);
  const ids = [...dayIdx.keys()].sort();
  const usable = ids.map((d) => Math.min(dayIdx.get(d).reduce((s, i) => s + surplus[i], 0), capacity));
  const total = usable.reduce((a, b) => a + b, 0);
  if (total === 0) return { charge, discharge };
  ids.forEach((d, j) => {
    const target = Math.min(monthCharge * usable[j] / total, capacity);
    let charged = 0, last = -1;
    for (const i of dayIdx.get(d)) {
      if (!(surplus[i] > 0)) continue;
      charge[i] = Math.min(surplus[i], maxPerHH, target - charged);
      charged += charge[i];
      if (charge[i] > 0) last = i;
    }
    if (last < 0) return;
    let left = charged * roundTrip;
    for (let i = last + 1; left > 1e-9 && i < n; i++) {
      if (surplus[i] > 0 && days[i] !== d) break;
      if (surplus[i] === 0) {
        discharge[i] = Math.min(left, base[i], maxPerHH);
        left -= discharge[i];
      }
    }
  });
  return { charge, discharge };
}

function splitMonth(pv, imp, base, days, exported, monthCharge, opts) {
  const flows = (k) => {
    const surplus = pv.map((p, i) => Math.max(0, p - k * base[i] - imp[i]));
    const { charge, discharge } = allocateBattery(surplus, base, days, monthCharge, opts.existingKwh,
      opts.existingMaxKwhPerHH, opts.roundTrip);
    return { exp: surplus.map((s, i) => s - charge[i]), charge, discharge };
  };
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  let lo = 0, hi = 20;
  if (sum(flows(lo).exp) < exported || sum(flows(hi).exp) > exported) {
    throw new Error(`Exports of ${exported} kWh can't be matched: check that month's generation and export figures`);
  }
  for (let it = 0; it < 40; it++) {
    const k = (lo + hi) / 2;
    if (sum(flows(k).exp) > exported) lo = k; else hi = k;
  }
  return { ...flows(hi), k: hi };
}

/**
 * Half-hourly flows for one hall.
 * opts: { lat, lon, panels: {kwp, tilt, azimuth, horizon} | null, pvExisting: bool,
 *         monthly: { 'YYYY-MM': {generation, exported, battery} } (existing PV, optional),
 *         existingKwh (today's battery nominal size), scale (kWh per modelled kWh; overrides kwp),
 *         measuredExport: Float64Array of half-hourly export (no battery yet). Then the surplus is measured, not
 *         modelled; generation is still modelled (scaled to monthly readings if given) only to split hall use. }
 */
export function modelFlows(hh, weather, o) {
  const opts = { ...DEFAULTS, existingKwh: 0, monthly: {}, ...o };
  const n = hh.n;
  const pv = new Float64Array(n), exp = new Float64Array(n), charge = new Float64Array(n),
    discharge = new Float64Array(n), direct = new Float64Array(n), imp = Float64Array.from(hh.imp);
  const kByMonth = {};
  if (opts.panels) {
    const scale = opts.scale ?? opts.panels.kwp * opts.systemEfficiency;
    pv.set(halfhourlyPv(hh, weather, opts.lat, opts.lon, opts.panels, scale));
    if (pv.some(Number.isNaN)) throw new Error("Weather data doesn't cover every half-hour of the meter data");
  }
  if (opts.measuredExport) {
    if (opts.existingKwh > 0) throw new Error("Measured export can't be used with an existing battery: the battery hides part of the surplus");
    for (const [month, idx] of groupIndex(hh.month)) {
      const g = opts.monthly[month]?.generation;
      const tot = idx.reduce((s, i) => s + pv[i], 0);
      if (g > 0 && tot > 0) for (const i of idx) pv[i] *= g / tot;
    }
    for (let i = 0; i < n; i++) {
      exp[i] = opts.measuredExport[i];
      pv[i] = Math.max(pv[i], exp[i]); // the panels made at least what was exported
      direct[i] = pv[i] - exp[i];
    }
    const hall = imp.map((x, i) => x + direct[i]);
    return { pv, direct, charge, discharge, exp, imp, hall, kByMonth, exportMeasured: true };
  }
  for (const [month, idx] of groupIndex(hh.month)) {
    const m = opts.monthly[month];
    const p = idx.map((i) => pv[i]);
    if (!opts.panels) continue;
    if (!opts.pvExisting) { // planned panels: the meter shows the whole load
      idx.forEach((i) => { direct[i] = Math.min(pv[i], imp[i]); exp[i] = pv[i] - direct[i]; imp[i] -= direct[i]; });
      continue;
    }
    if (m?.generation > 0) {
      const tot = p.reduce((a, b) => a + b, 0);
      idx.forEach((i, j) => (pv[i] = p[j] * m.generation / tot));
    }
    const pm = idx.map((i) => pv[i]);
    let r;
    if (m?.exported >= 0 && m?.generation > 0) {
      r = splitMonth(pm, idx.map((i) => imp[i]), idx.map((i) => hh.base[i]), idx.map((i) => hh.date[i]),
        m.exported, (m.battery ?? 0) / opts.roundTrip, opts);
      kByMonth[month] = r.k;
    } else { // no export figure: assume the daytime load is the night base load (k = 1), no old battery
      const s = pm.map((x, j) => Math.max(0, x - hh.base[idx[j]] - imp[idx[j]]));
      r = { exp: s, charge: s.map(() => 0), discharge: s.map(() => 0) };
    }
    idx.forEach((i, j) => {
      exp[i] = r.exp[j]; charge[i] = r.charge[j]; discharge[i] = r.discharge[j];
      direct[i] = pv[i] - exp[i] - charge[i];
    });
  }
  const hall = imp.map((x, i) => x + direct[i] + discharge[i]);
  return { pv, direct, charge, discharge, exp, imp, hall, kByMonth };
}

// ---------- battery sizing ----------

/** [{start:'HH:MM', end:'HH:MM', price:£/kWh}], first match wins -> {price, cheap} per half-hour */
export function tariffPrices(times, bands) {
  const price = new Float64Array(times.length).fill(NaN);
  for (const b of [...bands].reverse()) times.forEach((t, i) => { if (t >= b.start && t < b.end) price[i] = b.price; });
  if (price.some(Number.isNaN)) throw new Error("The tariff doesn't cover every time of day");
  const max = Math.max(...price);
  return { price, cheap: Array.from(price, (p) => p < max) };
}

export function powerKw(capacity) {
  return Math.max(3, 0.5 * capacity);
}

function gridTargets(surplus, demand, cheap, roundTrip) {
  const n = cheap.length, target = new Float64Array(n);
  const blocks = [];
  for (let i = 0; i < n; i++) (i && cheap[i] === cheap[i - 1]) ? blocks[blocks.length - 1].push(i) : blocks.push([i]);
  blocks.forEach((b, j) => {
    const next = blocks[j + 1];
    if (!cheap[b[0]] || !next) return;
    let need = 0, own = 0;
    for (const i of next) { need += Math.max(0, demand[i] - surplus[i]); own += Math.max(0, surplus[i] - demand[i]); }
    const t = Math.max(0, need - own * roundTrip);
    for (const i of b) target[i] = t;
  });
  return target;
}

/** One period, half-hour by half-hour, as battery_sizing.simulate. trace: also return per-half-hour arrays
 * (imp, exp, solarIn, gridIn, out) for graphs. */
export function simulate(surplus, demand, tariff, capacity, { roundTrip = DEFAULTS.roundTrip, exportPrice = 0, trace = false } = {}) {
  const { price, cheap } = tariff;
  const step = powerKw(capacity) / 2;
  const target = cheap.some(Boolean) ? gridTargets(surplus, demand, cheap, roundTrip) : null;
  const n = surplus.length;
  const tr = trace ? { imp: new Float64Array(n), exp: new Float64Array(n), solarIn: new Float64Array(n),
    gridIn: new Float64Array(n), out: new Float64Array(n) } : null;
  let soc = 0, out = 0, gridIn = 0, impSum = 0, expSum = 0, cost = 0;
  for (let t = 0; t < n; t++) {
    let imp = demand[t], exp = surplus[t], g = 0, d = 0;
    const c = Math.min(surplus[t], step, (capacity - soc) / roundTrip);
    soc += c * roundTrip;
    exp -= c;
    if (cheap[t]) {
      g = Math.max(0, Math.min(step - c, (Math.min(capacity, target[t]) - soc) / roundTrip));
      soc += g * roundTrip; imp += g; gridIn += g;
    } else {
      d = Math.min(demand[t], step, soc);
      soc -= d; imp -= d; out += d;
    }
    impSum += imp; expSum += exp; cost += imp * price[t];
    if (tr) { tr.imp[t] = imp; tr.exp[t] = exp; tr.solarIn[t] = c; tr.gridIn[t] = g; tr.out[t] = d; }
  }
  return { import: impSum, export: expSum, batteryOut: out, gridCharge: gridIn, cost: cost - expSum * exportPrice,
    stored: soc, ...(tr ? { trace: tr } : {}) };
}

export function effectiveCapacity(surplus, demand, tariff, measuredOut, opts) {
  let lo = 0, hi = 50;
  for (let it = 0; it < 30; it++) {
    const mid = (lo + hi) / 2;
    if (simulate(surplus, demand, tariff, mid, opts).batteryOut < measuredOut) lo = mid; else hi = mid;
  }
  return hi;
}

/**
 * Battery sizing for one hall. tariffs: [{name, bands}], first = today's tariff.
 * quotes: [{kwh, cost, name}]. existing: {kwh, measuredOut} (measuredOut calibrates it to real performance).
 * Costs are scaled to a full year when the meter data isn't exactly one.
 */
export function sizeBatteries(hh, flows, tariffs, { quotes = [], existing = { kwh: 0 }, exportPrice = 0, ...o } = {}) {
  const opts = { ...DEFAULTS, ...o, exportPrice };
  const perYear = (365 * 48) / hh.n;
  const surplus = Float64Array.from(flows.exp, (x, i) => x + flows.charge[i]);
  const demand = Float64Array.from(flows.imp, (x, i) => x + flows.discharge[i]);
  // A tariff is either {name, bands} or {name, price: per-half-hour £/kWh} (e.g. the meter file's real rates).
  const vat = opts.vat ?? 1;
  const priced = tariffs.map((t) => {
    const p = t.bands ? tariffPrices(hh.time, t.bands) : { price: Float64Array.from(t.price), cheap: new Array(hh.n).fill(false) };
    return { ...t, price: p.price.map((x) => x * vat), cheap: p.cheap };
  });
  const old = existing.measuredOut > 0 ? effectiveCapacity(surplus, demand, priced[0], existing.measuredOut, opts) : existing.kwh || 0;
  const run = (t, kwh) => {
    const r = simulate(surplus, demand, t, kwh, opts);
    return { ...r, cost: r.cost * perYear, import: r.import * perYear, export: r.export * perYear,
      batteryOut: r.batteryOut * perYear, gridCharge: r.gridCharge * perYear };
  };
  const today = run(priced[0], old).cost;
  const noBattery = run(priced[0], 0).cost;
  const curves = priced.map((t) => {
    const rows = opts.sizes.map((kwh) => ({ kwh, ...run(t, kwh) }));
    rows.forEach((r, i) => {
      r.saving = today - r.cost;
      r.extraSavingPerKwh = i ? (rows[i - 1].cost - r.cost) / (r.kwh - rows[i - 1].kwh) : NaN;
    });
    const quoteResults = quotes.map((q) => {
      const both = [["replace", q.kwh], ["add", q.kwh + old]].map(([how, kwh]) => {
        const saving = today - run(t, kwh).cost;
        return { how, saving, payback: saving > 0 ? q.cost / saving : Infinity, net: saving * opts.lifetimeYears - q.cost };
      });
      const perKwh = q.cost / q.kwh;
      const worth = rows.filter((r) => r.extraSavingPerKwh * opts.lifetimeYears >= perKwh);
      return { ...q, perKwh, results: both, paysUpTo: worth.length ? Math.max(...worth.map((r) => r.kwh)) : 0 };
    });
    return { name: t.name, rows, quotes: quoteResults };
  });
  return { oldEffectiveKwh: old, todayCost: today, noBatteryCost: noBattery, curves, perYear, priced, surplus, demand };
}

// ---------- best size for money (as optimal_battery.py / verify_battery.best) ----------

/** Today's value of £1 a year for `years` years at discount rate `rate`. */
export function annuity(years, rate) {
  return rate === 0 ? years : (1 - (1 + rate) ** -years) / rate;
}

function interpRows(rows, x) {
  if (x <= rows[0].kwh) return rows[0].saving;
  for (let i = 1; i < rows.length; i++) {
    if (x <= rows[i].kwh) {
      const a = rows[i - 1], b = rows[i];
      return a.saving + ((x - a.kwh) / (b.kwh - a.kwh)) * (b.saving - a.saving);
    }
  }
  return rows.at(-1).saving;
}

/**
 * The size with the largest lifetime net gain: saving over its life (shrinking by `fade` a year, discounted)
 * minus price (fixed + per kWh) and standby electricity. rows: [{kwh, saving £/yr}] from sizeBatteries.
 * usable: share of the quoted kWh that can be used. standbyPrice: £/kWh paid for standby draw.
 */
export function bestBattery(rows, { costPerKwh, fixedCost = 0, years = DEFAULTS.lifetimeYears, discount = 0,
  usable = 1, fade = 0, standbyW = 0, standbyPrice = 0 }) {
  const eff = annuity(years, discount);
  const standby = standbyW * 8.76 * standbyPrice * eff; // W -> kWh/yr = W x 8760 / 1000
  const nets = rows.map(({ kwh }) => {
    let life = 0;
    if (fade) for (let y = 0; y < years; y++) life += interpRows(rows, kwh * usable * (1 - fade) ** y) / (1 + discount) ** y;
    else life = interpRows(rows, kwh * usable) * eff;
    const price = kwh > 0 ? fixedCost + costPerKwh * kwh + standby : 0;
    return { kwh, net: life - price, price, saving: interpRows(rows, kwh * usable) };
  });
  const best = nets.reduce((a, b) => (b.net > a.net ? b : a));
  const near = nets.filter((r) => r.net >= best.net - 100).map((r) => r.kwh);
  return { ...best, payback: best.saving > 0 ? best.price / best.saving : Infinity,
    nearFrom: Math.min(...near), nearTo: Math.max(...near), nets };
}
