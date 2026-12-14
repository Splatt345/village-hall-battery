import * as M from "./model.js";

const $ = (id) => document.getElementById(id);
const num = (id) => parseFloat($(id).value);
const gbp = (x) => `${x < 0 ? "−" : ""}£${Math.abs(Math.round(x)).toLocaleString("en-GB")}`;
const kwh = (x) => Math.round(x).toLocaleString("en-GB");
const pct = (x) => `${Math.round(x * 100)}%`;
let hh = null, exportReadings = null, measuredExport = null, state = null;

function status(text, isError = false) {
  $("status").textContent = text;
  $("status").className = isError ? "error" : "";
}

// ---------- form ----------

$("csv").addEventListener("change", async () => {
  hh = null;
  const file = $("csv").files[0];
  if (!file) return;
  try {
    hh = M.buildHalfHours(M.parseOctopusCsv(await file.text()));
  } catch (e) {
    status(e.message, true);
    $("csv-summary").hidden = true;
    return;
  }
  const missing = hh.filled.filter(Boolean).length;
  $("csv-summary").textContent = `${hh.date[0]} to ${hh.date[hh.n - 1]}: ${hh.n.toLocaleString("en-GB")} half-hours, `
    + (missing ? `${missing} missing (filled with typical values for that month and time).` : "none missing.")
    + (hh.n < 365 * 48 * 0.9 ? " Less than a year: results are scaled up to a year but less reliable." : "")
    + (hh.rate ? ` Prices found: ${(mean(hh.rate) * 100).toFixed(2)}p/kWh on average before VAT.` : " No cost column: enter your price in step 4.");
  $("csv-summary").hidden = false;
  $("pm-file").disabled = !hh.rate;
  if (hh.rate) $("pm-file").checked = true;
  status("");
  fillMonths();
  alignExport();
});

$("export-csv").addEventListener("change", async () => {
  exportReadings = null;
  const file = $("export-csv").files[0];
  if (file) {
    try {
      exportReadings = M.parseOctopusCsv(await file.text());
    } catch (e) {
      $("export-summary").textContent = `Couldn't read the export file: ${e.message}`;
      $("export-summary").className = "note bad";
      $("export-summary").hidden = false;
      return;
    }
  }
  alignExport();
});

function alignExport() {
  measuredExport = null;
  const note = $("export-summary");
  if (!exportReadings || !hh) {
    note.hidden = !exportReadings;
    if (exportReadings) { note.textContent = "Export file read. Choose the import file too."; note.className = "note"; }
    return;
  }
  const { values, missing } = M.alignToHalfHours(hh, exportReadings);
  measuredExport = values;
  const share = missing / hh.n;
  note.textContent = `Export: ${kwh(values.reduce((a, b) => a + b, 0))} kWh over the same period`
    + (missing ? `, ${missing} half-hours missing (filled with typical values).` : ".")
    + (share > 0.1 ? " More than 10% missing: check the two files cover the same dates." : "");
  note.className = share > 0.1 ? "note bad" : "note";
  note.hidden = false;
}

function fillMonths() {
  const body = $("monthly").tBodies[0];
  body.replaceChildren();
  for (const month of [...new Set(hh.month)]) {
    const tr = body.insertRow();
    tr.dataset.month = month;
    tr.insertCell().textContent = new Date(month + "-01").toLocaleDateString("en-GB", { month: "short", year: "numeric" });
    for (const k of ["generation", "exported", "battery"]) {
      const input = Object.assign(document.createElement("input"), { type: "number", min: 0, step: "any" });
      input.dataset.key = k;
      input.setAttribute("aria-label", `${k} ${month}`);
      tr.insertCell().append(input);
    }
  }
}

$("lookup").addEventListener("click", async () => {
  const pc = $("postcode").value.trim();
  if (!pc) return;
  try {
    const r = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "Postcode not found");
    $("lat").value = j.result.latitude.toFixed(4);
    $("lon").value = j.result.longitude.toFixed(4);
    status("");
  } catch (e) {
    status(`Postcode lookup failed (${e.message}). Enter latitude and longitude instead.`, true);
  }
});

const pvMode = () => document.querySelector('input[name="pvmode"]:checked').value;
for (const r of document.querySelectorAll('input[name="pvmode"]')) {
  r.addEventListener("change", () => ($("existing-only").hidden = pvMode() !== "existing"));
}
$("tou").addEventListener("change", () => ($("tou-fields").hidden = !$("tou").checked));

function addQuote(q = {}) {
  const tr = $("quotes").tBodies[0].insertRow();
  for (const [key, type, cls] of [["kwh", "number"], ["cost", "number"], ["name", "text", "name"]]) {
    const input = Object.assign(document.createElement("input"), { type, value: q[key] ?? "" });
    input.dataset.key = key;
    if (cls) input.className = cls;
    if (type === "number") input.min = 0;
    input.setAttribute("aria-label", key);
    tr.insertCell().append(input);
  }
  const del = Object.assign(document.createElement("button"), { type: "button", className: "link", textContent: "Remove" });
  del.addEventListener("click", () => tr.remove());
  tr.insertCell().append(del);
}
$("add-quote").addEventListener("click", () => addQuote());
addQuote();

// ---------- run ----------

function readMonthly() {
  const monthly = {};
  for (const tr of $("monthly").tBodies[0].rows) {
    const v = {};
    for (const input of tr.querySelectorAll("input")) if (input.value !== "") v[input.dataset.key] = parseFloat(input.value);
    if (Object.keys(v).length) monthly[tr.dataset.month] = v;
  }
  return monthly;
}

const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`); // for anything shown via innerHTML

function readQuotes() {
  return [...$("quotes").tBodies[0].rows].map((tr) => {
    const q = Object.fromEntries([...tr.querySelectorAll("input")].map((i) => [i.dataset.key, i.value]));
    return { kwh: parseFloat(q.kwh), cost: parseFloat(q.cost), name: escape(q.name.trim()) || `${q.kwh} kWh` };
  }).filter((q) => q.kwh > 0 && q.cost > 0);
}

const dayAfter = (date) => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
const timeStr = (id) => $(id).value.slice(0, 5);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const weatherCache = new Map();

async function getWeather(lat, lon) {
  const startDate = new Date(hh.start[0]).toISOString().slice(0, 10);
  const endDate = dayAfter(new Date(hh.start[hh.n - 1]).toISOString().slice(0, 10));
  const url = M.weatherUrl(lat, lon, startDate, endDate).toString();
  if (!weatherCache.has(url)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`weather service said ${r.status}: ${(await r.json().catch(() => ({}))).reason ?? ""}`);
    weatherCache.set(url, M.parseWeather(await r.json()));
  }
  return weatherCache.get(url);
}

function location() {
  const lat = num("lat"), lon = num("lon");
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

$("estimate").addEventListener("click", async () => {
  const note = $("estimate-result");
  const say = (html, isError = false) => { note.innerHTML = html; note.className = isError ? "note bad" : "note"; note.hidden = false; };
  if (!hh) return say("Choose your meter data file first (step 1).", true);
  const loc = location();
  if (!loc) return say("Enter your location first (step 2).", true);
  const gen = Object.fromEntries(Object.entries(readMonthly()).filter(([, v]) => v.generation > 0).map(([m, v]) => [m, v.generation]));
  if (Object.keys(gen).length < 3) return say("Enter at least 3 months of generation readings above first.", true);
  $("estimate").disabled = true;
  try {
    say("Fetching weather…");
    const weather = await getWeather(loc.lat, loc.lon);
    say("Trying every tilt, direction and shading…");
    await new Promise(requestAnimationFrame);
    await new Promise((r) => setTimeout(r, 0));
    const { best } = M.fitPanels(hh, weather, loc.lat, loc.lon, gen);
    const kwp = best.scale / M.DEFAULTS.systemEfficiency;
    $("tilt").value = best.tilt;
    $("horizon").value = best.horizon;
    $("kwp").value = kwp.toFixed(1);
    const sel = $("azimuth");
    if (![...sel.options].some((o) => +o.value === best.azimuth)) {
      sel.add(new Option(`${best.azimuth}° (estimated)`, best.azimuth));
    }
    sel.value = String(best.azimuth);
    const facing = sel.selectedOptions[0].textContent;
    say(`Best match: <strong>${kwp.toFixed(1)} kWp</strong>, tilted <strong>${best.tilt}°</strong>, facing
      <strong>${best.azimuth}°</strong> (${facing.includes("estimated") ? `${best.azimuth - 180 < 0 ? "east" : "west"} of south by ${Math.abs(best.azimuth - 180)}°` : facing.toLowerCase()}),
      low-sun cut-off <strong>${best.horizon}°</strong> (real shading, or extra morning/evening use the meter can't separate). Monthly totals match to within ${best.monthErr.toFixed(0)}% on average.
      Filled in above; if you know the real figures, enter those instead.`);
  } catch (e) {
    say(`Couldn't estimate the panels: ${e.message}`, true);
  } finally {
    $("estimate").disabled = false;
  }
});

function tariffs() {
  const fromFile = document.querySelector('input[name="pricemode"]:checked').value === "file" && hh.rate;
  const list = [fromFile
    ? { name: `Your current prices (avg ${(mean(hh.rate) * 100).toFixed(1)}p before VAT)`, price: hh.rate }
    : { name: `Your price (${num("price")}p before VAT)`, bands: [{ start: "00:00", end: "24:00", price: num("price") / 100 }] }];
  if ($("tou").checked) {
    const s = timeStr("tou-start"), e = timeStr("tou-end");
    const cheap = num("tou-cheap") / 100, peak = num("tou-peak") / 100;
    const bands = s < e ? [{ start: s, end: e, price: cheap }]
      : [{ start: s, end: "24:00", price: cheap }, { start: "00:00", end: e, price: cheap }];
    list.push({ name: `Cheap night (${num("tou-cheap")}p ${s}–${e}, ${num("tou-peak")}p otherwise)`,
      bands: [...bands, { start: "00:00", end: "24:00", price: peak }] });
  }
  return list;
}

$("form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!hh) return status("Choose your meter data file first.", true);
  const loc = location();
  if (!loc) return status("Enter your location (postcode or latitude and longitude).", true);
  const { lat, lon } = loc;
  if (!(num("kwp") > 0)) return status("Enter the panels' size in kWp.", true);
  if (!$("vat").value) return status("Choose the VAT rate on your electricity (step 4; it's on your bill).", true);
  const existing = pvMode() === "existing";
  const existingKwh = existing ? num("existing-kwh") || 0 : 0;
  const useExport = existing && measuredExport;
  if (useExport && existingKwh > 0) {
    return status("A measured export file can only be used for a hall without a battery: remove it or set the existing battery to 0.", true);
  }
  const quotes = readQuotes();
  const costPerKwh = num("cost-kwh") > 0 ? num("cost-kwh") : Math.min(...quotes.map((q) => q.cost / q.kwh));
  if (!Number.isFinite(costPerKwh)) return status("Enter an installed price per kWh, or at least one quote (step 5).", true);
  $("run").disabled = true;
  try {
    status("Fetching weather for your location…");
    const weather = await getWeather(lat, lon);
    status("Modelling every half-hour…");
    await new Promise(requestAnimationFrame); // let the status paint before the busy work
    const monthly = existing ? readMonthly() : {};
    const roundTrip = num("eff") / 100;
    const flows = M.modelFlows(hh, weather, {
      lat, lon, pvExisting: existing, monthly, roundTrip, existingKwh,
      panels: { kwp: num("kwp"), tilt: num("tilt"), azimuth: num("azimuth"), horizon: num("horizon") },
      measuredExport: useExport ? measuredExport : null,
    });
    status("Trying every battery size…");
    await new Promise(requestAnimationFrame);
    const measuredOut = Object.values(monthly).reduce((s, m) => s + (m.battery || 0), 0);
    const base = { quotes, exportPrice: num("export-price") / 100, lifetimeYears: num("life"), roundTrip,
      vat: +$("vat").value, existing: { kwh: existingKwh, measuredOut } };
    const tl = tariffs();
    const sizing = M.sizeBatteries(hh, flows, tl, base);
    const money = { costPerKwh, fixedCost: num("fixed-cost") || 0, years: num("life"), discount: (num("discount") || 0) / 100,
      usable: num("usable") / 100, fade: (num("fade") || 0) / 100, standbyW: num("standby") || 0,
      standbyPrice: mean(sizing.priced[0].price) };
    const bests = sizing.curves.map((c) => M.bestBattery(c.rows, money));
    status("Checking what would change the answer…");
    await new Promise(requestAnimationFrame);
    const sens = sensitivity(flows, tl[0], base, money, bests[0]);
    state = { flows, sizing, bests, money, roundTrip };
    $("results").hidden = false; // before render: the charts size themselves to their box
    render(sizing, flows, quotes, bests, money, sens);
    status("");
    $("results").scrollIntoView({ behavior: "smooth" });
  } catch (e) {
    status(`Something went wrong: ${e.message}`, true);
  } finally {
    $("run").disabled = false;
  }
});

/** Best size on the first tariff with one input changed at a time (as verify_battery.py). */
function sensitivity(flows, tariff, base, money, best) {
  const rows = [["As entered", best]];
  const rerun = (opts) => M.bestBattery(M.sizeBatteries(hh, flows, [tariff], { ...base, ...opts }).curves[0].rows, money);
  const curve = M.sizeBatteries(hh, flows, [tariff], base).curves[0].rows;
  const alt = (label, change) => rows.push([label, M.bestBattery(curve, { ...money, ...change })]);
  alt(`Installed price +50% (£${Math.round(money.costPerKwh * 1.5)}/kWh)`, { costPerKwh: money.costPerKwh * 1.5 });
  alt(`Installed price −25% (£${Math.round(money.costPerKwh * 0.75)}/kWh)`, { costPerKwh: money.costPerKwh * 0.75 });
  alt("Battery lasts 10 years", { years: 10 });
  alt("Battery lasts 20 years", { years: 20 });
  alt("Discount rate 3.5% (HM Treasury)", { discount: 0.035 });
  alt("Loses 3% of capacity a year", { fade: 0.03 });
  alt("Only 80% of quoted kWh usable", { usable: 0.8 });
  alt("Standby draw 64 W (worst tested)", { standbyW: 64 });
  if (!(base.exportPrice > 0)) {
    rows.push(["Export paid 5.25p (metered FIT)", rerun({ exportPrice: 0.0525 })]);
    rows.push(["Export paid 15p (Smart Export Guarantee)", rerun({ exportPrice: 0.15 })]);
  }
  rows.push(["Round trip 85%", rerun({ roundTrip: 0.85 })]);
  return rows;
}

// ---------- results ----------

function render(sizing, flows, quotes, bests, money, sens) {
  const h = [];
  if (sizing.oldEffectiveKwh > 0) {
    h.push(`<p>Your existing battery behaves like <strong>${sizing.oldEffectiveKwh.toFixed(1)}&nbsp;kWh</strong> of new storage.</p>`);
  }
  if (flows.exportMeasured) h.push(`<p class="muted small">Using your measured half-hourly export.</p>`);
  sizing.curves.forEach((c, j) => {
    const b = bests[j];
    h.push(b.kwh > 0
      ? `<p><strong>${c.name}:</strong> best size <strong>${b.kwh}&nbsp;kWh</strong> at £${Math.round(money.costPerKwh)}/kWh.
        It costs ${gbp(b.price)}, saves ${gbp(b.saving)} in the first year, pays back in ${b.payback.toFixed(1)} years and leaves
        you <strong class="good">${gbp(b.net)} better off</strong> over ${money.years} years.
        Anything from ${b.nearFrom} to ${b.nearTo}&nbsp;kWh is within £100 of that.</p>`
      : `<p class="bad"><strong>${c.name}:</strong> at £${Math.round(money.costPerKwh)}/kWh no battery pays for itself
        over ${money.years} years.</p>`);
  });
  $("headline").innerHTML = h.join("");

  $("sensitivity").innerHTML = table(["If…", "Best size", `Better off over the life`],
    sens.map(([label, b]) => [label, b.kwh ? `${b.kwh} kWh` : "none",
      `<span class="${b.net >= 0 ? "good" : "bad"}">${gbp(b.net)}</span>`]));

  // flow diagrams: today, and with the best battery on each tariff
  const picks = [["Today", null], ...sizing.curves.map((c, j) => [`${bests[j].kwh} kWh battery, ${c.name.split(" (")[0].toLowerCase()}`, j])]
    .filter(([, j]) => j === null || bests[j].kwh > 0);
  const showFlows = (k) => {
    $("flow-pick").querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", i === k));
    const j = picks[k][1];
    $("flows").innerHTML = flowSvg(j === null ? todayTotals(flows) : batteryTotals(flows, sizing, j, bests[j].kwh));
  };
  $("flow-pick").innerHTML = picks.map(([label]) => `<button type="button" class="secondary">${label}</button>`).join("");
  $("flow-pick").querySelectorAll("button").forEach((b, i) => b.addEventListener("click", () => showFlows(i)));
  showFlows(0);

  // day / week graph
  $("day-scenario").innerHTML = picks.map(([label], i) => `<option value="${i}">${label}</option>`).join("");
  $("day-start").min = hh.date[0];
  $("day-start").max = hh.date[hh.n - 1];
  if (!$("day-start").value || $("day-start").value < hh.date[0] || $("day-start").value > hh.date[hh.n - 1]) {
    $("day-start").value = hh.date.find((d) => d.slice(5) >= "06-16") ?? hh.date[0];
  }
  const redraw = () => drawDay(picks[+$("day-scenario").value][1]);
  for (const id of ["day-start", "day-len", "day-scenario"]) $(id).onchange = redraw;
  redraw();

  drawChart(sizing.curves, quotes);
  const [current] = sizing.curves;
  $("curve-table").innerHTML = table(["Battery kWh", ...sizing.curves.flatMap((c) => [`${c.name}: saving £/yr`, "battery out kWh"])],
    current.rows.map((r, i) => [r.kwh, ...sizing.curves.flatMap((c) => [gbp(c.rows[i].saving), kwh(c.rows[i].batteryOut)])]));

  $("quote-results").innerHTML = quotes.length ? sizing.curves.map((c) => `<h3>Your quotes: ${c.name}</h3>
    <div class="table-wrap">${table(["Quote", "£/kWh", "Fitted", "Saves £/yr", "Payback", `Over ${num("life")} years`],
      c.quotes.flatMap((q) => q.results.filter((r) => r.how === "replace" || sizing.oldEffectiveKwh > 0).map((r) => [
        q.name, gbp(q.perKwh), r.how === "add" ? "with existing" : "on its own", gbp(r.saving),
        Number.isFinite(r.payback) ? `${r.payback.toFixed(0)} yrs` : "never",
        `<span class="${r.net >= 0 ? "good" : "bad"}">${r.net >= 0 ? "+" : ""}${gbp(r.net)}</span>`])))}</div>
    <p class="muted small">Quote figures: first-year saving × life − price, before capacity loss and standby draw.
      ${c.quotes.map((q) => `At ${q.name}'s price, each extra kWh pays for itself up to about ${q.paysUpTo} kWh.`).join(" ")}</p>`).join("") : "";

  const months = [...new Set(hh.month)];
  const sumBy = (arr) => months.map((m) => hh.month.reduce((s, mm, i) => s + (mm === m ? arr[i] : 0), 0));
  const cols = [["Solar generated", flows.pv], ["Used directly", flows.direct], ["Into battery", flows.charge],
    ["Battery out", flows.discharge], ["Exported", flows.exp], ["Imported", flows.imp], ["Hall use", flows.hall]];
  const sums = cols.map(([, a]) => sumBy(a));
  $("monthly-results").innerHTML = table(["Month", ...cols.map(([c]) => c)],
    [...months.map((m, j) => [m, ...sums.map((s) => kwh(s[j]))]),
      ["Total", ...sums.map((s) => kwh(sum(s)))]]);
}

function table(head, rows) {
  return `<table><thead><tr>${head.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${
    rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

// ---------- energy flow (Sankey) ----------

function todayTotals(f) {
  return { solar: sum(f.pv), solarExport: sum(f.exp), solarDirect: sum(f.direct), solarBattery: sum(f.charge),
    gridBattery: 0, batteryOut: sum(f.discharge), gridHall: sum(f.imp), hall: sum(f.hall) };
}

function batteryTotals(f, sizing, j, size) {
  const r = M.simulate(sizing.surplus, sizing.demand, sizing.priced[j], size, { roundTrip: state.roundTrip });
  const solarDirect = sum(f.direct);
  return { solar: solarDirect + sum(sizing.surplus), solarExport: r.export, solarDirect,
    solarBattery: sum(sizing.surplus) - r.export, gridBattery: r.gridCharge, batteryOut: r.batteryOut,
    gridHall: r.import - r.gridCharge, hall: solarDirect + r.batteryOut + r.import - r.gridCharge };
}

/** Fixed layout: sources left, battery in the middle, uses right. Bands that skip the middle get their own slot
 * there, stacked in the same order as at both ends, so nothing crosses or sits on a band. */
function flowSvg(t) {
  const W = 760, H = 400, top = 16, bottom = 16, NW = 12, gap = 30, X = [150, 374, 598];
  const batteryIn = t.solarBattery + t.gridBattery;
  const mids = [["exp", t.solarExport], ["dir", t.solarDirect], ["bat", Math.max(batteryIn, t.batteryOut)],
    ["grid", t.gridHall]].filter(([, v]) => v > 0.5);
  const cols = [[t.solar, t.gridHall + t.gridBattery], mids.map((m) => m[1]), [t.solarExport, t.hall]]
    .map((c) => c.filter((v) => v > 0.5));
  const plot = H - top - bottom;
  const ky = Math.min(...cols.map((c) => (plot - gap * (c.length - 1)) / sum(c)));
  const midH = sum(mids.map((m) => m[1])) * ky + gap * (mids.length - 1);
  let y = top + (plot - midH) / 2;
  const slot = {};
  for (const [k, v] of mids) { slot[k] = { y, h: v * ky }; y += v * ky + gap; }
  const yTop = top + (plot - midH) / 2, yBot = yTop + midH;
  const nodes = {
    solar: { x: X[0], y: yTop, h: t.solar * ky }, grid: { x: X[0], y: yBot - (t.gridHall + t.gridBattery) * ky, h: (t.gridHall + t.gridBattery) * ky },
    exported: { x: X[2], y: yTop, h: t.solarExport * ky }, hall: { x: X[2], y: yBot - t.hall * ky, h: t.hall * ky },
  };
  if (slot.bat) nodes.battery = { x: X[1], y: slot.bat.y, h: slot.bat.h };
  const C = { solar: "var(--c-solar)", grid: "var(--c-grid)", battery: "var(--c-battery)", exported: "var(--c-export)", hall: "var(--c-hall)" };
  const out = [], labels = [];
  const band = (x0, y0, x1, y1, th, colour, title) => {
    const m = (x0 + x1) / 2;
    out.push(`<path class="band" fill="${colour}" d="M${x0},${y0} C${m},${y0} ${m},${y1} ${x1},${y1} V${y1 + th} C${m},${y1 + th} ${m},${y0 + th} ${x0},${y0 + th} Z"><title>${title}</title></path>`);
  };
  const via = (from, y0, key, to, y1, v, colour, title, share) => { // band through a middle slot
    const th = v * ky, s = slot[key];
    band(X[0] + NW, y0, X[1], s.y, th, colour, title);
    out.push(`<rect class="band" fill="${colour}" x="${X[1]}" y="${s.y}" width="${NW}" height="${th}"><title>${title}</title></rect>`);
    band(X[1] + NW, s.y, X[2], y1, th, colour, title);
    if (th >= 22) labels.push(`<text class="t" x="${X[1] + NW / 2}" y="${s.y + th / 2 + 4}" text-anchor="middle">${kwh(v)} kWh${share}</text>`);
  };
  const share = (v, of) => (v < of - 0.5 ? ` (${pct(v / of)})` : "");
  let so = nodes.solar.y, go = nodes.grid.y, hi = nodes.hall.y, bi = slot.bat?.y;
  if (t.solarExport > 0.5) { via("solar", so, "exp", "exported", nodes.exported.y, t.solarExport, C.solar, `Solar → exported: ${kwh(t.solarExport)} kWh`, share(t.solarExport, t.solar)); so += t.solarExport * ky; }
  if (t.solarDirect > 0.5) { via("solar", so, "dir", "hall", hi, t.solarDirect, C.solar, `Solar → hall: ${kwh(t.solarDirect)} kWh`, share(t.solarDirect, t.solar)); so += t.solarDirect * ky; hi += t.solarDirect * ky; }
  if (t.solarBattery > 0.5) { band(X[0] + NW, so, X[1], bi, t.solarBattery * ky, C.solar, `Solar → battery: ${kwh(t.solarBattery)} kWh`); bi += t.solarBattery * ky; }
  if (t.gridBattery > 0.5) { band(X[0] + NW, go, X[1], bi, t.gridBattery * ky, C.grid, `Grid → battery (cheap hours): ${kwh(t.gridBattery)} kWh`); go += t.gridBattery * ky; }
  if (t.batteryOut > 0.5) { band(X[1] + NW, slot.bat.y, X[2], hi, t.batteryOut * ky, C.battery, `Battery → hall: ${kwh(t.batteryOut)} kWh`); hi += t.batteryOut * ky; }
  if (t.gridHall > 0.5) via("grid", go, "grid", "hall", hi, t.gridHall, C.grid, `Grid → hall: ${kwh(t.gridHall)} kWh`, "");
  const names = { solar: ["Solar panels", t.solar], grid: ["Grid import", t.gridHall + t.gridBattery], exported: ["Exported", t.solarExport],
    hall: ["Hall use", t.hall], battery: ["Battery", 0] };
  for (const [k, n] of Object.entries(nodes)) {
    if (!(n.h > 0.25)) continue;
    out.push(`<rect x="${n.x}" y="${n.y}" width="${NW}" height="${Math.max(n.h, 3)}" rx="3" fill="${C[k]}"><title>${names[k][0]}: ${kwh(names[k][1])} kWh</title></rect>`);
    const [name, v] = names[k];
    if (k === "battery") {
      labels.push(`<text class="t b" x="${n.x + NW / 2}" y="${n.y - 30}" text-anchor="middle">Battery</text>`,
        `<text class="m" x="${n.x - 6}" y="${n.y - 12}" text-anchor="end"><title>Share of the solar that went into the battery</title>${pct(t.solarBattery / t.solar)}</text>`,
        `<text class="m" x="${n.x + NW + 6}" y="${n.y - 12}"><title>Share of the hall's use that came from the battery</title>${pct(t.batteryOut / t.hall)}</text>`);
    } else {
      const left = n.x === X[0];
      const tx = left ? n.x - 10 : n.x + NW + 10, anchor = left ? "end" : "start";
      labels.push(`<text class="t b" x="${tx}" y="${n.y + n.h / 2 - 3}" text-anchor="${anchor}">${name}</text>`,
        `<text class="m" x="${tx}" y="${n.y + n.h / 2 + 15}" text-anchor="${anchor}">${kwh(v)} kWh</text>`);
    }
  }
  const solarShare = (t.solarDirect + t.batteryOut * (t.solarBattery / (batteryIn || 1))) / t.hall;
  return `<p class="flow-head">Solar covers <strong>${pct(solarShare)}</strong> of the hall's ${kwh(t.hall)} kWh;
    <strong>${pct(t.solarExport / t.solar)}</strong> of the solar is exported; the hall imports ${kwh(t.gridHall + t.gridBattery)} kWh.</p>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Energy flow diagram">${out.join("")}${labels.join("")}</svg>`;
}

// ---------- day / week graph ----------

function dayArrays(j) {
  const f = state.flows;
  if (j === null) return { direct: f.direct, out: f.discharge, gridHall: f.imp, solarIn: f.charge, gridIn: null, exp: f.exp, pv: f.pv };
  const { sizing, bests } = state;
  const r = M.simulate(sizing.surplus, sizing.demand, sizing.priced[j], bests[j].kwh, { roundTrip: state.roundTrip, trace: true }).trace;
  return { direct: f.direct, out: r.out, gridHall: r.imp.map((x, i) => x - r.gridIn[i]), solarIn: r.solarIn, gridIn: r.gridIn, exp: r.exp, pv: f.pv };
}

function drawDay(j) {
  const a = dayArrays(j);
  const start = $("day-start").value || hh.date[0], days = +$("day-len").value;
  let i0 = hh.date.findIndex((d) => d >= start);
  if (i0 < 0) i0 = 0;
  const endDate = new Date(Date.parse(start) + days * 86400000).toISOString().slice(0, 10);
  let i1 = hh.date.findIndex((d) => d >= endDate);
  if (i1 < 0) i1 = hh.n;
  const idx = Array.from({ length: i1 - i0 }, (_, k) => i0 + k);
  const box = $("day");
  const W = Math.max(320, box.clientWidth || 760), H = 340, pad = { l: 44, r: 12, t: 14, b: 30 };
  const above = [["direct", "var(--c-solar)", "Solar used directly"], ["out", "var(--c-battery)", "From battery"], ["gridHall", "var(--c-grid)", "From grid"]];
  const below = [["solarIn", "var(--c-charge)", "Solar into battery"], ["gridIn", "var(--c-gridcharge)", "Grid into battery"], ["exp", "var(--c-export)", "Exported"]]
    .filter(([k]) => a[k] && idx.some((i) => a[k][i] > 0));
  const kw = (k, i) => (a[k] ? a[k][i] * 2 : 0);
  const topV = Math.max(...idx.map((i) => Math.max(above.reduce((s, [k]) => s + kw(k, i), 0), kw("pv", i))), 0.5);
  const botV = Math.max(...idx.map((i) => below.reduce((s, [k]) => s + kw(k, i), 0)), 0);
  const step = niceStep((topV + botV) / 6);
  const y1 = Math.ceil(topV / step) * step, y0 = -Math.ceil(botV / step) * step;
  const X = (k) => pad.l + ((k + 0.5) / idx.length) * (W - pad.l - pad.r);
  const Y = (v) => pad.t + ((y1 - v) / (y1 - y0)) * (H - pad.t - pad.b);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Half-hourly power">`;
  for (let v = y0; v <= y1 + 1e-9; v += step) {
    s += `<line class="${Math.abs(v) < 1e-9 ? "zero" : "grid"}" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/>`
      + `<text x="${pad.l - 6}" y="${Y(v) + 4}" text-anchor="end">${+Math.abs(v).toFixed(2)}</text>`;
  }
  s += `<text x="4" y="${pad.t + 10}">kW</text>`;
  idx.forEach((i, k) => { // ticks at UK clock times (right on clock-change days too)
    const t = hh.time[i];
    if (t === "00:00" || (days <= 3 && ["06:00", "12:00", "18:00"].includes(t))) {
      const x = X(k) - (W - pad.l - pad.r) / idx.length / 2;
      s += `<line class="grid" x1="${x}" x2="${x}" y1="${pad.t}" y2="${H - pad.b}"/>`;
      const lab = t === "00:00" ? new Date(hh.date[i]).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : t;
      if (days <= 14 || t === "00:00" && +hh.date[i].slice(8) % 7 === 1) s += `<text x="${x + 3}" y="${H - pad.b + 16}">${lab}</text>`;
    }
  });
  const area = (lo, hi, colour, title) => {
    const pts = idx.map((i, k) => `${X(k).toFixed(1)},${Y(hi[k]).toFixed(1)}`)
      .concat(idx.map((i, k) => `${X(k).toFixed(1)},${Y(lo[k]).toFixed(1)}`).reverse());
    s += `<polygon points="${pts.join(" ")}" fill="${colour}" fill-opacity="0.85"><title>${title}</title></polygon>`;
  };
  let base = idx.map(() => 0);
  for (const [k, colour, title] of above) { const next = base.map((b, q) => b + kw(k, idx[q])); area(base, next, colour, title); base = next; }
  base = idx.map(() => 0);
  for (const [k, colour, title] of below) { const next = base.map((b, q) => b - kw(k, idx[q])); area(base, next, colour, title); base = next; }
  s += `<polyline fill="none" stroke="var(--c-pvline)" stroke-width="2" points="${idx.map((i, k) => `${X(k).toFixed(1)},${Y(kw("pv", i)).toFixed(1)}`).join(" ")}"><title>Solar generated</title></polyline>`;
  s += "</svg>";
  const legend = [...above, ...below].map(([, c, t]) => `<span class="box" style="--c:${c}">${t}</span>`).join("")
    + `<span style="--c:var(--c-pvline)">Solar generated</span>`;
  const tot = (k) => (a[k] ? sum(idx.map((i) => a[k][i])) : 0);
  box.innerHTML = `<div class="legend">${legend}</div>${s}<p class="muted small">Above zero: where the hall's power came
    from; the top edge is the hall's use. Below zero: surplus going into a battery or exported. Average kW in each half-hour.
    These days: solar ${kwh(tot("pv"))} kWh, imported ${kwh(tot("gridHall") + tot("gridIn"))} kWh, exported ${kwh(tot("exp"))} kWh.</p>`;
}

// ---------- chart: saving vs battery size, one line per tariff ----------

function drawChart(curves, quotes) {
  const box = $("chart");
  const W = Math.max(320, box.clientWidth || 640), H = 300, pad = { l: 56, r: 16, t: 26, b: 36 };
  const xs = curves[0].rows.map((r) => r.kwh);
  const ys = curves.flatMap((c) => c.rows.map((r) => r.saving));
  const step = niceStep((Math.max(...ys, 0) - Math.min(...ys, 0)) / 5);
  const y0 = Math.floor(Math.min(...ys, 0) / step) * step, y1 = Math.ceil(Math.max(...ys, 0) / step) * step;
  const X = (v) => pad.l + (v / xs.at(-1)) * (W - pad.l - pad.r);
  const Y = (v) => pad.t + (1 - (v - y0) / (y1 - y0)) * (H - pad.t - pad.b);
  const colours = ["var(--series-1)", "var(--series-2)"];
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Yearly saving against battery size">`;
  for (let v = y0; v <= y1 + 1e-9; v += step) {
    s += `<line class="${v === 0 ? "zero" : "grid"}" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/>`
      + `<text x="${pad.l - 8}" y="${Y(v) + 4}" text-anchor="end">${gbp(v)}</text>`;
  }
  for (let v = 0; v <= xs.at(-1); v += 20) s += `<text x="${X(v)}" y="${H - pad.b + 18}" text-anchor="middle">${v}</text>`;
  s += `<text x="${(pad.l + W - pad.r) / 2}" y="${H - 2}" text-anchor="middle">battery size (kWh)</text>`;
  curves.forEach((c, j) => {
    const d = c.rows.map((r, i) => `${i ? "L" : "M"}${X(r.kwh).toFixed(1)},${Y(r.saving).toFixed(1)}`).join("");
    s += `<path d="${d}" fill="none" stroke="${colours[j]}" stroke-width="2" stroke-linejoin="round"/>`;
    for (const q of quotes) {
      const v = interp(c.rows, q.kwh);
      if (v !== null) s += `<circle cx="${X(q.kwh)}" cy="${Y(v)}" r="5" fill="${colours[j]}" stroke="var(--panel)" stroke-width="2"/>`;
    }
    const last = c.rows.at(-1);
    s += `<text class="label" x="${X(last.kwh) - 4}" y="${Y(last.saving) - 8}" text-anchor="end">${c.name.split(" (")[0]}</text>`;
  });
  s += `<line class="cross" id="cross" y1="${pad.t}" y2="${H - pad.b}" visibility="hidden"/>`
    + `<rect x="${pad.l}" y="0" width="${W - pad.l - pad.r}" height="${H}" fill="transparent" id="hit"/></svg>`;
  box.innerHTML = s + `<div class="tooltip" id="tip" hidden></div>`;
  $("legend").innerHTML = curves.map((c, j) => `<span style="--c:${colours[j]}">${c.name}</span>`).join("")
    + (quotes.length ? `<span class="muted">● your quotes</span>` : "");

  const svg = box.querySelector("svg"), tip = $("tip"), cross = $("cross");
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / rect.width) * W;
    const i = Math.max(0, Math.min(xs.length - 1, Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (xs.length - 1))));
    cross.setAttribute("x1", X(xs[i])); cross.setAttribute("x2", X(xs[i])); cross.setAttribute("visibility", "visible");
    tip.innerHTML = `<strong>${xs[i]} kWh</strong>` + curves.map((c, j) =>
      `<div><span class="sw" style="background:${colours[j]}"></span>${gbp(c.rows[i].saving)}/yr · ${kwh(c.rows[i].batteryOut)} kWh out</div>`).join("");
    tip.hidden = false;
    const left = (X(xs[i]) / W) * rect.width;
    tip.style.left = `${Math.min(left + 12, rect.width - tip.offsetWidth)}px`;
    tip.style.top = `${pad.t}px`;
  };
  $("hit").addEventListener("pointermove", move);
  $("hit").addEventListener("pointerdown", move);
  $("hit").addEventListener("pointerleave", () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); });
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
}

function interp(rows, x) {
  for (let i = 1; i < rows.length; i++) {
    if (x <= rows[i].kwh) {
      const a = rows[i - 1], b = rows[i];
      return a.saving + ((x - a.kwh) / (b.kwh - a.kwh)) * (b.saving - a.saving);
    }
  }
  return null;
}

$("download").addEventListener("click", () => {
  const f = state.flows;
  const lines = ["start_utc,date_uk,time_uk,pv_kwh,pv_used_directly_kwh,battery_charge_kwh,battery_discharge_kwh,export_kwh,import_kwh,hall_use_kwh,import_filled,unit_rate_gbp"];
  for (let i = 0; i < hh.n; i++) {
    lines.push([new Date(hh.start[i]).toISOString(), hh.date[i], hh.time[i],
      ...[f.pv, f.direct, f.charge, f.discharge, f.exp, f.imp, f.hall].map((a) => a[i].toFixed(4)), hh.filled[i],
      hh.rate ? hh.rate[i].toFixed(5) : ""].join(","));
  }
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" })), download: "halfhourly_model.csv",
  });
  a.click();
  URL.revokeObjectURL(a.href);
});
