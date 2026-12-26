# Sahi Pick — pick the better one

[![CI](https://github.com/Rajeev-72/sahi-pick-ml/actions/workflows/ci.yml/badge.svg)](https://github.com/Rajeev-72/sahi-pick-ml/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-Vercel-1b844b?style=flat&logo=vercel&logoColor=white)](https://sahi-pick-ml-ml.vercel.app/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

India-first food label reader. Static site, no build step. Open `index.html`, or serve the folder
(camera scanning needs https or localhost).

## What it does
- **Compare** two products (or fresh foods) and get a clear "pick this one, because…" answer
- **Healthier swaps** on every product, searched in the same category, Indian products first
- **My profile**: goals (less sugar, more protein, …) and allergies; ratings and allergen alerts adapt
- **Basket**: add what you plan to buy, see total sugar, salt and energy for the trip
- **Fresh foods**: typical values for common fruit, vegetables, dal, dairy (no barcode needed; approximate)
- **Kitchen test** (`#/coverage`): paste 10 barcodes to see how well Open Food Facts covers your pantry
- **India scale**: Low/Medium/High from ICMR-NIN 2024 reference values (basis of FSSAI's front-of-pack proposal; not yet final law). UK scale available in the profile.

## Nutri-Score & Processing Level (ML)
The *Smart estimate* card on every packed-food page combines exact rules with in-browser ML:

| Component | How it works | Notes |
|---|---|---|
| **Nutri-Score (2023)** | Exact deterministic arithmetic formula in `js/nutriscore.js` | Zero approximation error, 0 KB model weights, transparent point drivers |
| **NOVA processing level** | Gradient-boosted classifier (250 category tags, additive count, nutrients) lazy-loaded via `js/ml.js` | Held-out 84.4% accuracy, macro-F1 0.85 (majority baseline 57%) |
| **Ingredient markers** | Regex scanner for Indian `INS`/`E` codes, emulsifiers, maltodextrin, syrups, artificial colours/flavours, sweeteners | Flags ultra-processed markers even when `additives_n` is missing |

`js/model-data.js` (216 KB) is **lazy-loaded** only on product pages so the home page stays fast.
Train the exported models yourself: `pip install -r ml/requirements.txt && python ml/train.py path/to/off_ch.parquet` (add `--with-ingredients` to benchmark TF-IDF on `ingredients_text` when present).
- `node tests/ml-parity.js` proves the JavaScript tree evaluator matches scikit-learn.
- `node tests/core.test.js` runs unit tests for Nutri-Score 2023, ingredient markers, API retry/cache, quantity parsing, allergens, and storage.
- `node tests/india-eval.js --live <barcode1> <barcode2>` checks real Indian barcode coverage and accuracy.

**Honest limits:** the NOVA classifier is trained on a Swiss Open Food Facts snapshot (~28k products), so Indian foods are out-of-distribution and the card says "leaning" below 75% confidence. The Sahi score stays rule-based on purpose.
The legacy Health GBT regression model remains in `js/model-data.js` only for `tests/ml-parity.js`; the UI uses the exact 2023 formula.

## Files
- `index.html` – shell (nav + footer)
- `js/utils.js` – helpers, icons · `js/store.js` – profile + basket (localStorage)
- `js/nutriscore.js` – exact Nutri-Score 2023 formula · `js/score.js` – Sahi rating engine, allergen check · `js/fresh.js` – fresh foods
- `js/api.js` – Open Food Facts (timeout, retry/backoff, TTL cache, India-first search & swaps)
- `js/router.js`, `js/pages.js`, `js/pages2.js`, `js/scan.js` – routes: `#/`, `#/search/:q`, `#/product/:code`, `#/compare/:a/:b`, `#/basket`, `#/profile`, `#/scan`, `#/barcode`, `#/coverage`, `#/about`
- `js/ml.js` – lazy loader, ingredient marker scanner & browser inference · `js/model-data.js` – generated weights (do not edit) · `ml/train.py` – training + export · `ml/metrics.json`
- `tests/core.test.js`, `tests/ml-parity.js`, `tests/india-eval.js` · `.github/workflows/ci.yml`
- `js/demo.js` – sample data for offline preview only (not loaded)

Ratings are general guidance, not medical advice. Always check the pack.
