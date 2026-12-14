# Village hall solar and battery calculator (website)

A static website that works out, from a hall's own smart-meter data, what its solar panels generate, what
the hall uses, imports and exports, half-hour by half-hour, and which battery size saves the most money.
Everything runs in the visitor's browser: no server code, no build step, no meter data leaves their computer.

## Put it online

Copy these four files to any web host (GitHub Pages, Netlify, the SCA website's file area):

| File | What |
| --- | --- |
| `index.html` | the page |
| `style.css` | its look (light and dark) |
| `app.js` | the form, results, charts and diagrams |
| `model.js` | the calculations (no page code, so it can be tested on its own) |

`test/` is only for checking the calculations and doesn't need to be uploaded.

To try it on this computer: `python3 -m http.server 8743 -d web`, then open http://127.0.0.1:8743.
It must be served over http(s); opening `index.html` as a file won't load the scripts.

## What a hall needs

See [hall-data-needed.md](hall-data-needed.md). In short:

- **Half-hourly import file** (CSV from the supplier, Octopus format). If it has Octopus's cost column, the site uses
  the hall's real unit rates.
- **Half-hourly export file**, if the hall has an export meter and no battery. Then the surplus is measured.
- **Postcode**, panel size, and ideally **monthly generation and export readings**. "Estimate the panels from my
  data" fits tilt, direction and size from 3+ months of readings.
- **Bill details** (VAT rate, how export is paid) and **battery quotes**.

## What it shows

- The best battery size for money on each tariff, its payback and lifetime gain, and the range of near-best sizes.
- What would change the answer: price, life, discount rate, capacity fade, usable capacity, standby draw, export
  payments, efficiency.
- An energy-flow diagram for the year, today and with the best battery.
- Any day or week half-hour by half-hour, today or with the best battery.
- Yearly saving against battery size, quote paybacks, month-by-month totals, and the half-hourly model as CSV.

## Outside services

The browser contacts two free services: [Open-Meteo](https://open-meteo.com/) for weather at the hall's location
(latitude and longitude only) and, if the postcode lookup is used, [postcodes.io](https://postcodes.io/).

## Checking it

`model.js` repeats the Python model in the folder above. `node web/test/test_model.mjs` (after
`.venv/bin/python web/test/export_fixture.py`) checks it against the Python, half-hour by half-hour and size by size,
including the best-size search and the real-price reading.
