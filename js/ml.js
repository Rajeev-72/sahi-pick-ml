/* Sahi Pick · ml.js — runs the exported GBT models (js/model-data.js) in the browser
   with lazy loading + ingredient processing-marker analysis for Indian packs.
   1) SP.ensureModels()        → lazy-loads js/model-data.js on demand (saves 216 KB on home)
   2) SP.analyzeIngredients(p) → detects Indian INS/E additive codes and ultra-processed markers
   3) SP.mlNova(p)             → predicted NOVA group (1–4) + ingredient marker warnings
   4) SP.mlHealth(p)           → legacy Nutri-Score GBT regression (kept for parity test;
                                 UI uses exact deterministic SP.calcNutriScore instead) */
(() => {
  'use strict';

  const getModels = () => window.SP_MODELS || null;
  Object.defineProperty(SP, 'mlReady', { get: () => Boolean(getModels()), configurable: true });

  let modelLoadPromise = null;
  SP.ensureModels = () => {
    if (getModels()) return Promise.resolve(true);
    if (typeof document === 'undefined' || !document.createElement) return Promise.resolve(false);
    if (!modelLoadPromise) {
      modelLoadPromise = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = 'js/model-data.js';
        s.async = true;
        s.onload = () => resolve(Boolean(getModels()));
        s.onerror = () => { modelLoadPromise = null; resolve(false); };
        document.head.appendChild(s);
      });
    }
    return modelLoadPromise;
  };

  /* ---- Ingredient processing-marker analyzer (works even when additives_n is missing) ---- */
  const ULTRA_MARKERS = [
    { label: 'Emulsifiers', re: /\b(emulsifiers?|soy lecithin|soya lecithin|polysorbate|mono[-\s]?and\s+diglycerides|carrageenan|xanthan gum|guar gum)\b/i },
    { label: 'Maltodextrin / modified starch', re: /\b(maltodextrin|dextrose|modified\s+(?:corn|maize|food|potato|tapioca)?\s*starch|hydroly[sz]ed\s+(?:vegetable|soy|soya|plant)\s+protein)\b/i },
    { label: 'Refined sugar syrups', re: /\b(high[\s-]fructose\s+corn\s+syrup|hfcs|corn\s+syrup|invert\s+sugar\s+syrup|liquid\s+glucose|glucose\s+syrup|fructose\s+syrup)\b/i },
    { label: 'Hydrogenated / interesterified fat', re: /\b(hydrogenated|partially\s+hydrogenated|interesterified|vanaspati|shortening)\b/i },
    { label: 'Artificial colours / flavours', re: /\b(artificial\s+(?:colou?rs?|flavou?rs?|flavou?ring)|nature[-\s]identical\s+flavou?r(?:ing)?|synthetic\s+food\s+colou?rs?|flavour\s+enhancer|msg|monosodium\s+glutamate|tartrazine|sunset\s+yellow|allura\s+red)\b/i },
    { label: 'Non-nutritive sweeteners', re: /\b(aspartame|sucralose|acesulfame|saccharin|cyclamate|neotame|steviol|advantame)\b/i },
    { label: 'Preservatives / stabilisers', re: /\b(preservatives?|sodium\s+benzoate|potassium\s+sorbate|tbha|tbhq|bha|bht|sodium\s+nitrite|sodium\s+metabisulphite|acidity\s+regulator|stabilis?ers?|raising\s+agents?|humectants?|anti[-\s]?caking)\b/i },
  ];

  // Match Indian INS codes (e.g. "INS 471", "INS322(i)") and European E-numbers (e.g. "E471", "E 322")
  const CODE_RE = /\b(?:INS|E)\s*-?\s*(\d{3,4}[a-z]?)(?:\s*\([ivx]+\))?\b/gi;

  SP.analyzeIngredients = (p) => {
    const text = String((p && p.ingredients_text) || '').trim();
    if (!text) return { hasText: false, markers: [], insCodes: [], hasNns: false };
    const markers = ULTRA_MARKERS.filter((m) => m.re.test(text)).map((m) => m.label);
    const insSet = new Set();
    let match;
    CODE_RE.lastIndex = 0;
    while ((match = CODE_RE.exec(text)) !== null) {
      insSet.add(match[0].toUpperCase().replace(/\s+/g, ' ').trim());
    }
    const insCodes = Array.from(insSet).slice(0, 8);
    if (insCodes.length) markers.push(`${insCodes.length} additive code${insCodes.length === 1 ? '' : 's'} (${insCodes.slice(0, 4).join(', ')})`);
    const hasNns = markers.includes('Non-nutritive sweeteners');
    return { hasText: true, markers, insCodes, hasNns };
  };

  /* ---- GBT tree evaluation ---- */
  const walk = (t, x) => {
    let i = 0;
    while (t.l[i] !== -1) i = x[t.f[i]] <= t.t[i] ? t.l[i] : t.r[i];
    return t.v[i];
  };

  const catSet = (p) => new Set(p.categories_tags || []);
  const catStr = (p) => (p.categories_tags || []).join(' ');
  const has = (re, p) => (re.test(catStr(p)) ? 1 : 0);

  function healthVector(p) {
    const v = SP.values(p);
    const known = (x) => x !== null && x !== undefined;
    if (![v.kcal, v.fat, v.sat, v.sugar, v.protein, v.salt].every(known)) return null;
    return {
      energy_kcal: v.kcal, fat: v.fat, saturated_fat: v.sat, carbohydrates: known(v.carbs) ? v.carbs : v.sugar,
      sugars: v.sugar, proteins: v.protein, salt: v.salt, fiber: known(v.fiber) ? v.fiber : 0,
      fiber_missing: known(v.fiber) ? 0 : 1,
      is_beverage: has(/en:beverages/, p) || (p.fresh && p.group === 'drink') ? 1 : 0,
      is_cheese: has(/en:cheeses/, p), is_fat_oil: has(/en:fats|en:oils|en:butters/, p),
      is_dairy: has(/en:dairies|en:milks|en:yogurts/, p),
    };
  }

  const gradeOf = (pts, bev) => {
    const cuts = bev ? [1, 5, 9] : [-1, 2, 10, 18];
    const letters = bev ? ['B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D', 'E'];
    let i = 0; while (i < cuts.length && pts > cuts[i]) i++;
    return letters[i];
  };

  const predictHealth = (vec, M) => {
    const H = M.health;
    const x = H.features.map((k) => vec[k]);
    return H.init + H.lr * H.trees.reduce((s, t) => s + walk(t, x), 0);
  };

  SP.mlHealth = (p) => {
    const M = getModels();
    if (!M) return null;
    const vec = healthVector(p);
    if (!vec) return null;
    const points = predictHealth(vec, M);
    const parts = [
      ['sugars', 'sugar', ['sugars']], ['saturated_fat', 'saturated fat', ['saturated_fat']], ['salt', 'salt', ['salt']],
      ['energy_kcal', 'calories', ['energy_kcal']], ['proteins', 'protein', ['proteins']], ['fiber', 'fibre', ['fiber', 'fiber_missing']],
    ];
    const drivers = parts.map(([, label, keys]) => {
      const alt = { ...vec }; keys.forEach((k) => { alt[k] = 0; });
      return { label, pts: points - predictHealth(alt, M) };
    }).filter((d) => Math.abs(d.pts) >= 0.8).sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts)).slice(0, 3);
    return { points: Math.round(points * 10) / 10, grade: gradeOf(points, vec.is_beverage === 1), drivers };
  };

  SP.mlNova = (p) => {
    const M = getModels();
    if (!M || p.fresh) return null;
    const cats = catSet(p);
    if (!cats.size) return null;
    const v = SP.values(p);
    const z = (x) => (x === null || x === undefined ? 0 : x);
    const base = {
      energy_kcal: z(v.kcal), fat: z(v.fat), saturated_fat: z(v.sat), sugars: z(v.sugar), proteins: z(v.protein),
      salt: z(v.salt), fiber: z(v.fiber),
      additives_n: Number.isFinite(Number(p.additives_n)) && p.additives_n !== undefined && p.additives_n !== null ? Number(p.additives_n) : 0,
      additives_missing: p.additives_n === undefined || p.additives_n === null ? 1 : 0,
      nut_missing: [v.kcal, v.fat, v.sugar].some((q) => q === null || q === undefined) ? 1 : 0,
    };
    const N = M.nova;
    const x = N.features.map((k) => (k.startsWith('cat:') ? (cats.has(k.slice(4)) ? 1 : 0) : base[k]));
    const raw = N.prior.slice();
    N.trees.forEach((stage) => stage.forEach((t, k) => { raw[k] += N.lr * walk(t, x); }));
    const mx = Math.max(...raw), e = raw.map((r) => Math.exp(r - mx)), sum = e.reduce((a, b) => a + b, 0);
    const probs = e.map((r) => r / sum);
    let best = 0; probs.forEach((q, i) => { if (q > probs[best]) best = i; });
    const ing = SP.analyzeIngredients(p);
    const textWarning = ing.markers.length > 0 && N.classes[best] < 4;
    return {
      group: N.classes[best],
      conf: probs[best],
      probs,
      noAdditiveInfo: base.additives_missing === 1,
      markers: ing.markers,
      textWarning,
    };
  };

  SP.NOVA_TEXT = { 1: 'Unprocessed or minimally processed', 2: 'Processed culinary ingredient', 3: 'Processed food', 4: 'Ultra-processed' };
})();
