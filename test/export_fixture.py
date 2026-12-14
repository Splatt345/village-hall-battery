"""Reference values from the Python model for web/test/test_model.mjs. Run after model_halfhourly.py.

Usage: .venv/bin/python web/test/export_fixture.py
"""
import json
import sys
from pathlib import Path

import pandas as pd
import pvlib

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from battery_sizing import TARIFFS, effective_capacity, prices, simulate  # noqa: E402
from fit_pv_orientation import (LAT, LON, OUT, fit, load_hourly_import, load_monthly, load_monthly_generation,  # noqa: E402
                                load_weather, pv_per_kwp)

w = load_weather()
gen = load_monthly_generation()
grid = fit(w, gen, load_hourly_import()).sort_values("combined", kind="stable")
best = grid.iloc[0]
monthly = load_monthly()
monthly = monthly[monthly.index.year == 2025]

samples = pd.date_range("2025-01-01 00:15", "2025-12-31 23:45", freq="997min", tz="UTC")
sun = pvlib.solarposition.get_solarposition(samples, LAT, LON)
pv1 = pv_per_kwp(w, best.tilt, best.azimuth, best.horizon)

m = pd.read_csv(OUT / "model_halfhourly_2025.csv")
surplus = (m["export_kwh"] + m["battery_charge_kwh"]).to_numpy()
demand = (m["import_kwh"] + m["battery_discharge_kwh"]).to_numpy()
flat = prices(m["time_uk"].to_numpy(), next(iter(TARIFFS.values())))
old = effective_capacity(surplus, demand, *flat, m["battery_discharge_kwh"].sum())

fixture = {
    "lat": LAT, "lon": LON,
    "panels": {"tilt": float(best.tilt), "azimuth": float(best.azimuth), "horizon": float(best.horizon)},
    "scale": float(best.scale),
    "monthly": {str(p): {"generation": float(r.generation), "exported": float(r.exported), "battery": float(r.battery)}
                for p, r in monthly.iterrows()},
    "tariffs": [{"name": n, "bands": [{"start": s, "end": e, "price": p} for s, e, p in b]} for n, b in TARIFFS.items()],
    "sun": [{"ms": int(t.value // 10**6), "apparentZenith": float(z), "azimuth": float(a)}
            for t, z, a in zip(samples, sun["apparent_zenith"], sun["azimuth"])],
    "pvPerKwp": [{"hourEnd": int(t.value // 10**6), "kwh": float(v)} for t, v in pv1.iloc[::97].items()],
    "oldEffectiveKwh": old,
    "flat8": simulate(surplus, demand, *flat, 8.0),
    "fit": {"monthlyGen": {str(p): float(v) for p, v in gen.items()},
            "fitMonths": [str(p) for p in gen.index if p.year == 2025],
            "top": grid.head(5)[["tilt", "azimuth", "horizon", "scale", "monthly_err_pct", "import_err_kwh",
                                 "combined"]].astype(float).to_dict("records")},
}
# Real unit rates and the best-size search (verify_battery.py), on the website's 2 kWh size steps.
import numpy as np  # noqa: E402
import verify_battery as vb  # noqa: E402
mm = vb.load()
real = mm["rate"].to_numpy()
vb.SIZES = np.arange(0, 101, 2)
vb.OLD = effective_capacity(surplus, demand, real, np.zeros(len(real), bool), m["battery_discharge_kwh"].sum())
saving = vb.curve(surplus, demand, real, np.zeros(len(real), bool))
P = (real * demand).sum() / demand.sum()
cases = {"baseline": {}, "fade3": {"fade": 0.03}, "usable80": {"usable": 0.8}, "standby64": {"standby_kwh": 64 * 8.76},
         "dear": {"cost_per_kwh": 450, "fixed": 1500}, "discount": {"rate": 0.035, "years": 10}}
fixture["rates"] = [round(float(x), 6) for x in real]
fixture["realOldKwh"] = float(vb.OLD)
fixture["realSaving"] = [float(x) for x in saving]
fixture["best"] = {k: dict(zip(("kwh", "net", "saving"), map(float, vb.best(saving, price=P, **kw)))) | {"args": kw}
                   for k, kw in cases.items()}
fixture["standbyPrice"] = float(P)
(Path(__file__).parent / "fixture.json").write_text(json.dumps(fixture))
print(f"Wrote fixture: {len(fixture['sun'])} sun samples, {len(fixture['pvPerKwp'])} PV samples")
