/* Sahi Pick · nutriscore.js — deterministic Nutri-Score 2023 calculation.
   Replaces the GBT regression approximation in the UI with exact arithmetic
   (0 KB model weights, 100% reproducible, transparent point drivers).
   Implements general foods & beverages per 100 g / 100 ml.
   Note: fruits/veg/legumes/nuts % is read from Open Food Facts estimates when present. */
(() => {
  'use strict';

  const ptsFrom = (val, cuts) => {
    let pts = 0;
    for (let i = 0; i < cuts.length; i++) {
      if (val > cuts[i]) pts++;
      else break;
    }
    return pts;
  };

  // Nutri-Score 2023 thresholds (per 100 g / 100 ml)
  const FOOD = {
    energyKj: [335, 670, 1005, 1340, 1675, 2010, 2345, 2680, 3015, 3350],
    sat:      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    sugar:    [3.4, 6.8, 10.2, 13.6, 17, 20.4, 23.8, 27.2, 30.6, 34, 37.4, 40.8, 44.2, 47.6, 51],
    salt:     [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0, 2.2, 2.4, 2.6, 2.8, 3.0, 3.2, 3.4, 3.6, 3.8, 4.0],
    fiber:    [3.0, 4.1, 5.2, 6.3, 7.4],
    protein:  [2.4, 4.8, 7.2, 9.6, 12.0, 14.0, 17.0],
    fvl:      [40, 60, 80], // 0, 1, 2, 5 pts (see map below)
  };

  const BEV = {
    energyKj: [30, 90, 150, 210, 240, 270, 300, 330, 360, 390],
    sugar:    [0.5, 2.0, 3.5, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0],
    sat:      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    salt:     FOOD.salt,
    fiber:    FOOD.fiber,
    protein:  [1.2, 1.5, 1.8, 2.1, 2.4, 2.7, 3.0],
  };

  const fvlPoints = (pct) => (pct > 80 ? 5 : pct > 60 ? 2 : pct > 40 ? 1 : 0);

  const SWEETENER_RE = /\b(aspartame|sucralose|acesulfame|saccharin|cyclamate|neotame|steviol|stevia|advantame|ins\s*9(?:5[0-6]|60|61|62|69)|e\s*9(?:5[0-6]|60|61|62|69))\b/i;

  SP.calcNutriScore = (p) => {
    const v = SP.values(p);
    const n = p.nutriments || {};
    const known = (x) => x !== null && x !== undefined;
    if (![v.kcal, v.sat, v.sugar, v.protein, v.salt].every(known)) return null;

    const cats = (p.categories_tags || []).join(' ');
    const isPlainWater = !p.fresh && /en:(waters|spring-waters|mineral-waters)\b/.test(cats) && v.kcal <= 1 && v.sugar === 0;
    const isBev = /en:(beverages|drinks|juices|waters|sodas|milks|plant-based-beverages|drinking-yogurts)\b/.test(cats)
      || (p.fresh && (p.group === 'drink' || p.code === 'fresh-milk'));
    const isCheese = /en:cheeses\b/.test(cats);
    const isRedMeat = /en:(red-meats|beef|pork|lamb|mutton)\b/.test(cats);

    const energyKj = known(SP.toNumber(n['energy-kj_100g'])) ? SP.toNumber(n['energy-kj_100g']) : v.kcal * 4.184;
    const fiber = known(v.fiber) ? v.fiber : 0;

    // Fruits/veg/legumes/nuts % from Open Food Facts estimate (or 100 for fresh fruit/veg/nuts)
    let fvlRaw = SP.toNumber(n['fruits-vegetables-legumes-estimate-from-ingredients_100g']);
    if (fvlRaw === null) fvlRaw = SP.toNumber(n['fruits-vegetables-nuts-estimate-from-ingredients_100g']);
    if (fvlRaw === null && p.fresh && ['fruit', 'vegetable', 'nuts'].includes(p.group)) fvlRaw = 100;
    const missingFvl = fvlRaw === null;
    const fvl = fvlRaw === null ? 0 : Math.max(0, Math.min(100, fvlRaw));

    const text = String(p.ingredients_text || '');
    const hasNns = isBev && SWEETENER_RE.test(text);

    if (isPlainWater) {
      return { points: 0, grade: 'A', isBeverage: true, isPlainWater: true, nPts: 0, pPts: 0, drivers: [], missingFvl: false, hasNns: false };
    }

    const neg = isBev
      ? [
          ['calories', ptsFrom(energyKj, BEV.energyKj)],
          ['sugar', ptsFrom(v.sugar, BEV.sugar)],
          ['saturated fat', ptsFrom(v.sat, BEV.sat)],
          ['salt', ptsFrom(v.salt, BEV.salt)],
          ...(hasNns ? [['sweeteners', 4]] : []),
        ]
      : [
          ['calories', ptsFrom(energyKj, FOOD.energyKj)],
          ['saturated fat', ptsFrom(v.sat, FOOD.sat)],
          ['sugar', ptsFrom(v.sugar, FOOD.sugar)],
          ['salt', ptsFrom(v.salt, FOOD.salt)],
        ];

    const nPts = neg.reduce((s, [, x]) => s + x, 0);

    const fibPts = ptsFrom(fiber, isBev ? BEV.fiber : FOOD.fiber);
    const fvlPts = fvlPoints(fvl);
    let protPts = ptsFrom(v.protein, isBev ? BEV.protein : FOOD.protein);
    if (isRedMeat) protPts = Math.min(protPts, 2);

    // 2023 rule: for general foods with N >= 11, protein is excluded (unless cheese or FVL > 80%).
    const proteinCounted = isBev || isCheese || nPts < 11 || fvl > 80;
    const countedProt = proteinCounted ? protPts : 0;

    const pos = [
      ['fibre', fibPts],
      ['fruit & veg', fvlPts],
      ['protein', countedProt],
    ];
    const pPts = pos.reduce((s, [, x]) => s + x, 0);
    const points = nPts - pPts;

    let grade;
    if (isBev) {
      grade = points <= 2 ? 'B' : points <= 6 ? 'C' : points <= 9 ? 'D' : 'E';
    } else {
      grade = points <= 0 ? 'A' : points <= 2 ? 'B' : points <= 10 ? 'C' : points <= 18 ? 'D' : 'E';
    }

    const drivers = [
      ...neg.filter(([, x]) => x > 0).map(([label, x]) => ({ label, pts: x })),
      ...pos.filter(([, x]) => x > 0).map(([label, x]) => ({ label, pts: -x })),
    ].sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts)).slice(0, 4);

    return { points, grade, isBeverage: isBev, isPlainWater: false, nPts, pPts, drivers, missingFvl, hasNns, proteinCapped: !proteinCounted && protPts > 0 };
  };
})();
