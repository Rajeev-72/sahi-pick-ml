// node tests/india-eval.js [--live | --file path/to/benchmark.json]
// Evaluates Sahi Pick's coverage, Nutri-Score 2023 calculator, NOVA ML model,
// and ingredient marker analyzer against real Indian products.
//
// Default (no args): prints usage so we never report fabricated offline metrics.
// Live mode example:
//   node tests/india-eval.js --live 8901058851298 8901725132453 8901262010016
// Benchmark file format (JSON array):
//   [{ "code": "...", "name": "...", "expected_nova": 4, "expected_nutriscore": "D" }, ...]

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

function loadSP() {
  const ctx = {
    window: {},
    console,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: { querySelector: () => null, createElement: () => ({}) },
  };
  ctx.SP = {};
  ctx.window.SP = ctx.SP;
  vm.createContext(ctx);
  ['js/utils.js', 'js/store.js', 'js/fresh.js', 'js/nutriscore.js', 'js/score.js', 'js/model-data.js', 'js/ml.js'].forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  });
  return ctx.SP;
}

const FIELDS = 'code,product_name,brands,nutriments,nutriscore_grade,nova_group,quantity,' +
               'categories_tags,additives_n,allergens_tags,traces_tags,ingredients_text,countries_tags';

async function fetchProduct(code) {
  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${FIELDS}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = await res.json();
  return data.status === 1 && data.product ? data.product : null;
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || (args[0] !== '--live' && args[0] !== '--file')) {
    console.log('Usage:');
    console.log('  node tests/india-eval.js --live <barcode1> <barcode2> ...');
    console.log('  node tests/india-eval.js --file path/to/india_benchmark.json');
    process.exit(0);
  }

  const SP = loadSP();
  let items = [];
  if (args[0] === '--file') {
    items = JSON.parse(fs.readFileSync(path.resolve(args[1]), 'utf8'));
  } else {
    items = args.slice(1).map((code) => ({ code }));
  }

  let found = 0, complete = 0, novaTotal = 0, novaCorrect = 0, nsTotal = 0, nsWithin1 = 0;
  const grades = 'ABCDE';

  for (const entry of items) {
    const p = entry.product || await fetchProduct(entry.code);
    if (!p) {
      console.log(`MISS  ${entry.code} (${entry.name || 'unknown'})`);
      continue;
    }
    found++;
    const dq = SP.dataQuality(p);
    if (dq.complete) complete++;

    const ns = SP.calcNutriScore(p);
    const nv = SP.mlNova(p);
    const ing = SP.analyzeIngredients(p);
    const expNova = entry.expected_nova || Number(p.nova_group) || null;
    const expNS = (entry.expected_nutriscore || p.nutriscore_grade || '').toUpperCase() || null;

    if (nv && expNova) {
      novaTotal++;
      if (nv.group === expNova) novaCorrect++;
    }
    if (ns && expNS && grades.includes(expNS)) {
      nsTotal++;
      if (Math.abs(grades.indexOf(ns.grade) - grades.indexOf(expNS)) <= 1) nsWithin1++;
    }

    console.log(
      `OK    ${entry.code} | ${p.product_name || 'Unnamed'} | ` +
      `NS: ${ns ? ns.grade : '—'} (exp ${expNS || '—'}) | ` +
      `NOVA: ${nv ? nv.group + '@' + Math.round(nv.conf * 100) + '%' : '—'} (exp ${expNova || '—'}) | ` +
      `markers: ${ing.markers.length} | complete: ${dq.complete}`
    );

    if (args[0] === '--live') await new Promise((r) => setTimeout(r, 350));
  }

  console.log('\n--- Summary ---');
  console.log(`Found: ${found}/${items.length} (${items.length ? Math.round((found / items.length) * 100) : 0}%)`);
  console.log(`Complete nutrition: ${complete}/${found || 1}`);
  if (novaTotal) console.log(`NOVA exact accuracy: ${novaCorrect}/${novaTotal} (${Math.round((novaCorrect / novaTotal) * 100)}%)`);
  if (nsTotal) console.log(`Nutri-Score within 1 grade: ${nsWithin1}/${nsTotal} (${Math.round((nsWithin1 / nsTotal) * 100)}%)`);
}

main().catch((err) => { console.error(err); process.exit(1); });
