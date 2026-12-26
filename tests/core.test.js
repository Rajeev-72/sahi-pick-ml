// node tests/core.test.js — unit tests for utils, store, fresh, and score engines.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

function createSP(extraGlobals = {}) {
  const mem = new Map();
  const localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const badge = { textContent: '', hidden: true };
  const ctx = {
    window: {},
    console,
    localStorage,
    setTimeout,
    clearTimeout,
    AbortController,
    document: { querySelector: (sel) => (sel.includes('count') ? badge : null), createElement: () => ({}) },
    ...extraGlobals,
  };
  ctx.SP = {};
  ctx.window.SP = ctx.SP;
  vm.createContext(ctx);
  ['js/utils.js', 'js/store.js', 'js/fresh.js', 'js/nutriscore.js', 'js/score.js', 'js/ml.js', 'js/api.js'].forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  });
  return { SP: ctx.SP, badge, mem };
}

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
};

const { SP, badge } = createSP();

const plain = (x) => JSON.parse(JSON.stringify(x));

// ---- utils.js ----
test('parseQuantity handles single packs, decimals, and units', () => {
  assert.strictEqual(SP.parseQuantity('500 g'), 500);
  assert.strictEqual(SP.parseQuantity('1 kg'), 1000);
  assert.strictEqual(SP.parseQuantity('1.5 L'), 1500);
  assert.strictEqual(SP.parseQuantity('1,5 ltr'), 1500);
  assert.strictEqual(SP.parseQuantity('250 ml'), 250);
  assert.strictEqual(SP.parseQuantity('100 gm'), 100);
  assert.strictEqual(SP.parseQuantity(''), null);
  assert.strictEqual(SP.parseQuantity('pack of biscuits'), null);
});

test('parseQuantity multiplies multipacks', () => {
  assert.strictEqual(SP.parseQuantity('4 x 50 g'), 200);
  assert.strictEqual(SP.parseQuantity('6×250ml'), 1500);
  assert.strictEqual(SP.parseQuantity('2*1.5 L'), 3000);
  assert.strictEqual(SP.parseQuantity('12 x 25 gm'), 300);
});

test('esc escapes HTML entities', () => {
  assert.strictEqual(SP.esc('<b id="x">a&b</b>'), '&lt;b id=&quot;x&quot;&gt;a&amp;b&lt;/b&gt;');
});

// ---- fresh.js ----
test('fresh food lookup and search work', () => {
  assert.ok(SP.FRESH_LIST.length >= 25);
  assert.strictEqual(SP.isFresh('fresh-apple'), true);
  assert.strictEqual(SP.isFresh('8901234567890'), false);
  const apple = SP.getFresh('fresh-apple');
  assert.ok(apple && apple.product_name.includes('Apple'));
  assert.ok(SP.searchFresh('palak').some((p) => p.code === 'fresh-spinach'));
});

// ---- score.js: values & classification ----
test('values converts sodium g to mg and derives salt', () => {
  const v = SP.values({ nutriments: { sodium_100g: 0.4, 'energy-kcal_100g': 200 } });
  assert.strictEqual(v.sodium, 400);
  assert.strictEqual(v.salt, 1);
  assert.strictEqual(v.kcal, 200);
  assert.strictEqual(v.sugar, null);
});

test('levels computes India scale including added sugars and natural sugar exemption', () => {
  const highTotalNoAdded = {
    categories_tags: ['en:biscuits'],
    nutriments: { 'energy-kcal_100g': 400, fat_100g: 10, 'saturated-fat_100g': 3, sugars_100g: 20, 'added-sugars_100g': 0, sodium_100g: 0.1 },
  };
  const lvAdded = SP.levels(SP.values(highTotalNoAdded), highTotalNoAdded, 'india');
  assert.strictEqual(lvAdded.sugar, 'low');

  const highAdded = {
    categories_tags: ['en:biscuits'],
    nutriments: { 'energy-kcal_100g': 400, fat_100g: 10, 'saturated-fat_100g': 3, sugars_100g: 20, 'added-sugars_100g': 15, sodium_100g: 0.1 },
  };
  assert.strictEqual(SP.levels(SP.values(highAdded), highAdded, 'india').sugar, 'high');

  const apple = SP.getFresh('fresh-apple');
  assert.strictEqual(SP.levels(SP.values(apple), apple, 'india').sugar, '');

  const water = { categories_tags: ['en:waters'], nutriments: { 'energy-kcal_100g': 0, fat_100g: 0, 'saturated-fat_100g': 0, sugars_100g: 0, sodium_100g: 0 } };
  const lvWater = SP.levels(SP.values(water), water, 'india');
  assert.strictEqual(lvWater.fat, '');
  assert.strictEqual(lvWater.sodium, 'low');
});

test('levels computes UK scale from total sugars', () => {
  const p = {
    categories_tags: ['en:biscuits'],
    nutriments: { 'energy-kcal_100g': 400, fat_100g: 20, 'saturated-fat_100g': 6, sugars_100g: 25, 'added-sugars_100g': 0, sodium_100g: 0.7 },
  };
  const lv = SP.levels(SP.values(p), p, 'uk');
  assert.deepStrictEqual(plain(lv), { fat: 'high', sat: 'high', sugar: 'high', sodium: 'high' });
});

// ---- score.js: allergenCheck ----
test('allergenCheck prevents common substring false positives', () => {
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'roasted eggplant, sunflower oil, salt' }, { allergens: ['eggs'] }).contains),
    []
  );
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'peanut butter, salt' }, { allergens: ['milk'] }).contains),
    []
  );
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'cocoa butter, sugar, vanilla' }, { allergens: ['milk'] }).contains),
    []
  );
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'coconut milk, water, guar gum' }, { allergens: ['milk'] }).contains),
    []
  );
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'butternut squash, cream of tartar' }, { allergens: ['milk'] }).contains),
    []
  );
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'red lentils, salt' }, { allergens: ['sesame'] }).contains),
    []
  );
});

test('allergenCheck catches real allergens, plurals, tags, traces, and unknown state', () => {
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'peanut butter, salt' }, { allergens: ['peanuts'] }).contains),
    ['Peanuts']
  );
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'whole wheat flour, eggs, buttermilk' }, { allergens: ['milk', 'eggs', 'gluten'] }).contains),
    ['Milk', 'Gluten (wheat, barley, rye)', 'Eggs']
  );
  assert.deepStrictEqual(
    plain(SP.allergenCheck({ ingredients_text: 'til seeds, jaggery' }, { allergens: ['sesame'] }).contains),
    ['Sesame']
  );
  const traceHit = SP.allergenCheck({ allergens_tags: [], traces_tags: ['en:milk'], ingredients_text: 'rice' }, { allergens: ['milk'] });
  assert.deepStrictEqual(plain(traceHit.contains), []);
  assert.deepStrictEqual(plain(traceHit.may), ['Milk']);
  assert.strictEqual(traceHit.unknown, false);

  const unknownHit = SP.allergenCheck({}, { allergens: ['milk'] });
  assert.strictEqual(unknownHit.unknown, true);
});

// ---- score.js: rate & reasons ----
test('rate respects NOVA 4 penalty, goals, and added sugar reason label', () => {
  const base = {
    code: '1', product_name: 'Snack', categories_tags: ['en:snacks'],
    nutriments: { 'energy-kcal_100g': 300, proteins_100g: 6, fat_100g: 8, 'saturated-fat_100g': 2, sugars_100g: 15, 'added-sugars_100g': 12, fiber_100g: 3, sodium_100g: 0.2 },
  };
  const r1 = SP.rate(base, { goals: [], allergens: [], scale: 'india' });
  const rNova = SP.rate({ ...base, nova_group: 4 }, { goals: [], allergens: [], scale: 'india' });
  assert.strictEqual(r1.score - rNova.score, 10);

  const rLowSugar = SP.rate(base, { goals: ['lowSugar'], allergens: [], scale: 'india' });
  assert.ok(rLowSugar.score < r1.score);

  const reasons = SP.reasons(r1);
  assert.ok(reasons.some((x) => x.text.includes('added sugar')));
});

// ---- store.js ----
test('store saves profile and manages basket with badge updates', () => {
  SP.saveProfile({ scale: 'uk', goals: ['lowSugar'], allergens: ['milk'] });
  const prof = SP.getProfile();
  assert.strictEqual(prof.set, true);
  assert.strictEqual(prof.scale, 'uk');
  assert.deepStrictEqual(plain(prof.goals), ['lowSugar']);

  const apple = SP.getFresh('fresh-apple');
  SP.addToBasket(apple);
  SP.addToBasket(apple);
  assert.strictEqual(SP.inBasket(apple.code), true);
  assert.strictEqual(SP.getBasket()[0].qty, 2);
  assert.strictEqual(badge.textContent, 2);
  assert.strictEqual(badge.hidden, false);

  SP.setQty(apple.code, 0);
  assert.strictEqual(SP.getBasket().length, 0);
  assert.strictEqual(badge.hidden, true);

  SP.clearProfile();
  assert.strictEqual(SP.getProfile().set, false);
});

// ---- nutriscore.js ----
test('calcNutriScore handles plain water, fresh fruit, protein cap, and sweeteners', () => {
  const water = {
    categories_tags: ['en:mineral-waters'],
    nutriments: { 'energy-kcal_100g': 0, fat_100g: 0, 'saturated-fat_100g': 0, sugars_100g: 0, proteins_100g: 0, sodium_100g: 0 },
  };
  const nw = SP.calcNutriScore(water);
  assert.strictEqual(nw.grade, 'A');
  assert.strictEqual(nw.isPlainWater, true);

  const apple = SP.getFresh('fresh-apple');
  const na = SP.calcNutriScore(apple);
  assert.strictEqual(na.grade, 'A');
  assert.strictEqual(na.missingFvl, false);

  const biscuit = {
    categories_tags: ['en:biscuits'],
    nutriments: { 'energy-kcal_100g': 480, fat_100g: 20, 'saturated-fat_100g': 10, sugars_100g: 30, proteins_100g: 7, fiber_100g: 2, sodium_100g: 0.35 },
  };
  const nb = SP.calcNutriScore(biscuit);
  assert.ok(nb.nPts >= 11);
  assert.strictEqual(nb.proteinCapped, true);
  assert.strictEqual(nb.missingFvl, true);
  assert.ok(['D', 'E'].includes(nb.grade));

  const dietSoda = {
    categories_tags: ['en:sodas'],
    ingredients_text: 'Carbonated water, acidity regulator, aspartame, acesulfame K',
    nutriments: { 'energy-kcal_100g': 1, fat_100g: 0, 'saturated-fat_100g': 0, sugars_100g: 0, proteins_100g: 0, fiber_100g: 0, sodium_100g: 0.01 },
  };
  const ns = SP.calcNutriScore(dietSoda);
  assert.strictEqual(ns.hasNns, true);
  assert.strictEqual(ns.points, 4);
  assert.strictEqual(ns.grade, 'C');
});

// ---- ml.js: ingredient processing markers ----
test('analyzeIngredients detects Indian INS codes and ultra-processed markers', () => {
  const clean = SP.analyzeIngredients({ ingredients_text: 'Whole wheat flour (100%)' });
  assert.strictEqual(clean.hasText, true);
  assert.strictEqual(clean.markers.length, 0);

  const upf = SP.analyzeIngredients({
    ingredients_text: 'Refined wheat flour, palm oil, maltodextrin, emulsifier (INS 322), INS 471, artificial flavour, sucralose',
  });
  assert.ok(upf.markers.includes('Emulsifiers'));
  assert.ok(upf.markers.includes('Maltodextrin / modified starch'));
  assert.ok(upf.markers.includes('Artificial colours / flavours'));
  assert.ok(upf.markers.includes('Non-nutritive sweeteners'));
  assert.ok(upf.insCodes.includes('INS 322') && upf.insCodes.includes('INS 471'));
  assert.strictEqual(upf.hasNns, true);
});

// ---- api.js: retry/backoff + TTL cache ----
const asyncTests = [];
const asyncTest = (name, fn) => asyncTests.push([name, fn]);

asyncTest('api retries on transient 429 and caches barcode lookup', async () => {
  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 429 };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: 1,
        product: { code: '8901234567890', product_name: 'Test Oats', nutriments: { 'energy-kcal_100g': 370 } },
      }),
    };
  };
  const { SP: apiSP, mem: apiMem } = createSP({ fetch: fakeFetch });
  const p1 = await apiSP.findByBarcode('8901234567890');
  assert.strictEqual(p1.product_name, 'Test Oats');
  assert.strictEqual(calls, 2);

  // Second lookup must hit memory cache without calling fetch again
  const p2 = await apiSP.findByBarcode('8901234567890');
  assert.strictEqual(p2.product_name, 'Test Oats');
  assert.strictEqual(calls, 2);

  // Verify product was persisted to localStorage TTL cache and sanitized
  assert.ok(Array.isArray(p1.categories_tags));
  assert.ok(apiMem.has('sahipick.cache.8901234567890'));
});

(async () => {
  for (const [name, fn] of asyncTests) {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  }
  console.log(`\nALL ${passed} CORE TESTS PASSED`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
