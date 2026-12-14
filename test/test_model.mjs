// Checks web/model.js against the Python reference outputs.
// Run: .venv/bin/python web/test/export_fixture.py && node web/test/test_model.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as M from "../model.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");
const fx = JSON.parse(read("web/test/fixture.json"));
let failed = 0;
function check(name, worst, limit) {
  const ok = worst <= limit;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: worst difference ${worst.toPrecision(3)} (limit ${limit})`);
}
const maxDiff = (a, b) => a.reduce((m, x, i) => Math.max(m, Math.abs(x - b[i])), 0);

function csv(text) {
  const split = (l) => [...l.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].slice(0, -1).map((m) => m[2] ?? m[1]);
  const [head, ...lines] = text.trim().split("\n");
  const cols = split(head);
  return lines.map((l) => Object.fromEntries(split(l).map((v, i) => [cols[i], v])));
}

// sun position vs pvlib's SPA
const sun = fx.sun.map((s) => ({ ...M.solarPosition(s.ms, fx.lat, fx.lon), ref: s }));
const up = sun.filter((s) => s.ref.apparentZenith < 85);
check("sun zenith (deg, sun above 5 deg)", maxDiff(up.map((s) => s.apparentZenith), up.map((s) => s.ref.apparentZenith)), 0.05);
check("sun azimuth (deg, sun above 5 deg)", maxDiff(up.map((s) => s.azimuth), up.map((s) => s.ref.azimuth)), 0.05);

// hourly PV per kWp
const weather = M.parseWeather(JSON.parse(read("data/openmeteo_2025_2026.json")));
const pv1 = M.pvPerKwp(weather, fx.lat, fx.lon, fx.panels);
check("PV per kWp (kWh/hour)", maxDiff(fx.pvPerKwp.map((p) => pv1.get(p.hourEnd)), fx.pvPerKwp.map((p) => p.kwh)), 0.002);

// half-hourly flows, end to end from the raw Octopus file
const hh = M.buildHalfHours(M.parseOctopusCsv(read("LWVH half hourly data 2025.csv")));
const py = csv(read("output/model_halfhourly_2025.csv"));
check("half-hours", Math.abs(hh.n - py.length), 0);
check("UK times", hh.time.filter((t, i) => t !== py[i].time_uk).length, 0);
check("import incl. filled gaps (kWh)", maxDiff(Array.from(hh.imp), py.map((r) => +r.import_kwh)), 1e-3);

const flows = M.modelFlows(hh, weather, { lat: fx.lat, lon: fx.lon, panels: fx.panels, scale: fx.scale,
  pvExisting: true, monthly: fx.monthly, existingKwh: 8 });
for (const [js, col, limit] of [["pv", "pv_kwh", 0.01], ["exp", "export_kwh", 0.05], ["direct", "pv_used_directly_kwh", 0.05],
  ["charge", "battery_charge_kwh", 0.05], ["discharge", "battery_discharge_kwh", 0.05], ["hall", "hall_use_kwh", 0.05]]) {
  check(`${col} per half-hour`, maxDiff(Array.from(flows[js]), py.map((r) => +r[col])), limit);
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  check(`${col} year total`, Math.abs(sum(Array.from(flows[js])) - sum(py.map((r) => +r[col]))), 0.5);
}

// battery sizing on the Python flows (isolates the simulation port)
const pyFlows = {
  exp: py.map((r) => +r.export_kwh), charge: py.map((r) => +r.battery_charge_kwh),
  imp: py.map((r) => +r.import_kwh), discharge: py.map((r) => +r.battery_discharge_kwh),
};
const quotes = [{ kwh: 48, cost: 8231, name: "48 kWh" }];
const sizing = M.sizeBatteries(hh, pyFlows, fx.tariffs, { quotes, existing: { kwh: 8, measuredOut: 761.34 } });
check("today's battery effective size (kWh)", Math.abs(sizing.oldEffectiveKwh - fx.oldEffectiveKwh), 0.05);
const pySizing = csv(read("output/battery_sizing.csv"));
for (const curve of sizing.curves) {
  const ref = pySizing.filter((r) => r.tariff === curve.name);
  check(`${curve.name}: cost per size (£)`, maxDiff(curve.rows.map((r) => r.cost), ref.map((r) => +r.cost)), 0.5);
  check(`${curve.name}: battery out per size (kWh)`, maxDiff(curve.rows.map((r) => r.batteryOut), ref.map((r) => +r.battery_out)), 0.5);
}
const flat8 = M.simulate(Float64Array.from(pyFlows.exp, (x, i) => x + pyFlows.charge[i]),
  Float64Array.from(pyFlows.imp, (x, i) => x + pyFlows.discharge[i]), M.tariffPrices(hh.time, fx.tariffs[0].bands), 8);
check("flat tariff, 8 kWh: cost (£)", Math.abs(flat8.cost - fx.flat8.cost), 0.01);

// panel fit vs fit_pv_orientation.py (sun positions differ by ~0.01 deg, so near-ties may swap order)
const t0 = Date.now();
const { best } = M.fitPanels(hh, weather, fx.lat, fx.lon, fx.fit.monthlyGen, { fitMonths: fx.fit.fitMonths });
console.log(`     panel fit took ${Date.now() - t0} ms: tilt ${best.tilt}, facing ${best.azimuth}, shading ${best.horizon}, scale ${best.scale.toFixed(3)}`);
const match = fx.fit.top.findIndex((r) => r.tilt === best.tilt && r.azimuth === best.azimuth && r.horizon === best.horizon);
check("panel fit: JS best is in Python's top 3 (rank)", match < 0 ? Infinity : match, 2);
const ref = fx.fit.top[Math.max(match, 0)];
check("panel fit: size scale", Math.abs(best.scale - ref.scale), 0.01);
check("panel fit: monthly error (%)", Math.abs(best.monthErr - ref.monthly_err_pct), 0.1);
check("panel fit: import error (kWh)", Math.abs(best.importErr - ref.import_err_kwh), 0.001);

// real unit rates from the meter file's cost column (verify_battery.load)
check("unit rate per half-hour (£/kWh)", maxDiff(Array.from(hh.rate), fx.rates), 1e-5);
// best size for money on the real rates (verify_battery.best, 2 kWh steps)
const real = M.sizeBatteries(hh, pyFlows, [{ name: "real", price: hh.rate }], { existing: { kwh: 8, measuredOut: 761.34 } });
check("real rates: old battery effective size (kWh)", Math.abs(real.oldEffectiveKwh - fx.realOldKwh), 0.05);
check("real rates: saving per size (£/yr)", maxDiff(real.curves[0].rows.map((r) => r.saving), fx.realSaving), 0.5);
const toJs = (a) => ({ costPerKwh: a.cost_per_kwh ?? 8231 / 48, fixedCost: a.fixed ?? 0, years: a.years ?? 15,
  discount: a.rate ?? 0, usable: a.usable ?? 1, fade: a.fade ?? 0, standbyW: (a.standby_kwh ?? 0) / 8.76,
  standbyPrice: fx.standbyPrice });
for (const [name, ref] of Object.entries(fx.best)) {
  const b = M.bestBattery(real.curves[0].rows, toJs(ref.args));
  check(`best size, ${name} (kWh)`, Math.abs(b.kwh - ref.kwh), 0);
  check(`best size, ${name}: lifetime net (£)`, Math.abs(b.net - ref.net), 1);
}
// trace adds up to the totals, and energy balances
const tr = M.simulate(real.surplus, real.demand, real.priced[0], 20, { trace: true });
const tsum = (a) => a.reduce((x, y) => x + y, 0);
check("trace: import total", Math.abs(tsum(tr.trace.imp) - tr.import), 1e-6);
check("trace: in x 0.9 = out + stored", Math.abs((tsum(tr.trace.solarIn) + tsum(tr.trace.gridIn)) * 0.9 - tr.batteryOut - tr.stored), 1e-6);
// measured export: with export taken from the model, the surplus a new battery sees is that export
const noBatt = { ...pyFlows, charge: pyFlows.exp.map(() => 0), discharge: pyFlows.exp.map(() => 0) };
const mx = M.modelFlows(hh, weather, { lat: fx.lat, lon: fx.lon, panels: fx.panels, scale: fx.scale, pvExisting: true,
  monthly: fx.monthly, measuredExport: Float64Array.from(noBatt.exp) });
check("measured export passes through (kWh)", maxDiff(Array.from(mx.exp), noBatt.exp), 0);
check("measured export: hall = import + direct", maxDiff(Array.from(mx.hall), Array.from(mx.imp, (x, i) => x + mx.direct[i])), 1e-9);
check("measured export: generation >= export", Math.max(0, ...Array.from(mx.exp, (e, i) => e - mx.pv[i])), 0);

console.log(failed ?`\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
