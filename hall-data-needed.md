---
title: Data a village hall needs for a battery estimate
tags: [sca, battery, data-request]
status: draft
updated: 2026-12-14
---

# Data a village hall needs for a battery estimate

> [!NOTE]
> For a hall that has solar panels and **no battery yet**. The model needs to know, for each half-hour of a year,
> how much solar the hall gave away (that's what a battery could keep) and how much it bought (that's what a
> battery could replace). Everything else turns that into pounds. Items are in order of how much they change the
> answer (see the verification in the README).

## 1. Meter data (essential)

| What | Why | Where to get it |
| --- | --- | --- |
| **12 months of half-hourly import** (kWh per half-hour) | When the hall buys electricity | Supplier website or app (Octopus: CSV download or API), or any DCC smart-meter data service |
| **12 months of half-hourly export**, if the hall has an export meter (an export MPAN) | The surplus a battery could catch, measured, not modelled. With this, no solar modelling is needed | Same place as import. Octopus serves export through the same API on the export MPAN |
| Dates of any gaps, meter faults or inverter trips | So gaps aren't read as zero use | Hall records |

Without half-hourly export, the surplus has to be modelled from solar generation (section 2). The LWVH checks show
this works to within a couple of kWh on the best size, but measured export is better and much simpler.

## 2. Solar details (only if export isn't metered half-hourly)

- **Monthly generation meter readings** (the FIT generation meter), **with the date each was read**.
- **Inverter monitoring export**, if there is any (SolarEdge, SMA, Fronius and others log every 5-15 minutes). This
  is the best source after export data.
- **Postcode**, panel size (kWp), and tilt and direction if known. The website can estimate size and direction
  from 3+ months of readings.
- **Monthly export readings**, if any.

## 3. Prices and contracts (these decide the answer)

- [ ] **A recent bill**: unit rate(s) and their times, standing charge, **VAT rate (5% or 20%)**, Climate Change Levy.
- [ ] **How export is paid**: FIT deemed (a fixed 50% of generation, so a battery loses nothing), FIT metered, or
      Smart Export Guarantee. Give the rate per kWh. At 15p per kWh exported, a battery barely pays.
- [ ] **Any time-of-use offer** the hall could switch to: cheap hours and their price, peak hours and their price.

## 4. Battery quotes (ask the installer for all of these)

- [ ] Price, and whether it includes VAT. Village halls get **0% VAT on batteries until 31 March 2027**.
- [ ] **Usable** capacity in kWh, not nominal. These often differ by 10-20%.
- [ ] Charge and discharge power (kW), and whether it is single- or three-phase.
- [ ] Round-trip efficiency (AC to AC), and standby power (W).
- [ ] Warranty: years, % capacity guaranteed at the end, and the throughput limit.
- [ ] Who handles the DNO application (G98/G99), any export limit it will set, and FIT licensee notification.

## 5. The building

- [ ] Single- or three-phase supply, and the main fuse rating.
- [ ] Anything that will change use: heat pump, EV charger, induction hob, more bookings, opening hours.
- [ ] Any existing battery or diverter (an immersion heater fed by surplus solar counts too).

## Not needed

Booking calendars, base load and appliance lists. The half-hourly import already shows when the hall is used.
