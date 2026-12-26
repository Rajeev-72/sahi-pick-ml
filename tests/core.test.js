// node tests/core.test.js — unit tests for utils, store, fresh, and score engines.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

function createSP() {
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
    document: { querySelector: (sel) => (sel.includes('count') ? badge : null) },
  };
  ctx.SP = {};
  ctx.window.SP = ctx.SP;
  vm.createContext(ctx);
  ['js/utils.js', 'js/store.js', 'js/fresh.js', 'js/score.js'].forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  });
  return { SP: ctx.SP, badge };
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

console.log(`\nALL ${passed} CORE TESTS PASSED`);
