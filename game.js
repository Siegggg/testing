/*
 * Wild Bounty Showdown — local play-credit slot (6 reels, 3-4-5-5-4-3, 3,600 ways, cascades, gold frames, free spins).
 * Files: gamblingproject.html + game.css + game.js. No network, no image/audio assets: art is inline SVG and all sound is synthesised.
 *
 * Rules and paytable follow the published PG Soft game information (pays per way in units of the 20 base bet, x1->x1024 doubling
 * multiplier, x8 free spins, Scatter pays nothing, gold frames on reels 3-4 become Wilds, max win 5,000x, feature buy 75x).
 * Reel strips are not public: the per-reel symbol weights in CONFIG were fitted by simulation to the published figures.
 *   `node game.js 2000000` re-measures RTP, hit rate, free-spin frequency and win-tier frequencies of whatever CONFIG says.
 *
 * Sections:  CONFIG + ENGINE (pure logic, also runs in Node)  ·  ART (SVG symbols)  ·  UI (DOM, animation, audio)  ·  SIMULATOR.
 * Save format (localStorage "wildBountyLocalSave"): {version: 2, balance: integer CENTAVOS, history: [{at, action, amount}]}.
 */
/* ========================== ENGINE (pure logic, no DOM) ========================== */
const CONFIG = {
  storageKey: 'wildBountyLocalSave', saveVersion: 2, startingBalance: 200,
  reelHeights: [3, 4, 5, 5, 4, 3],                       // 3,600 ways at full height
  // Official bet structure: bet = base 20 x bet size (0.01 / 0.1 / 0.5) x bet level (1..10). Stored in centavos.
  betSizes: [0.01, 0.1, 0.5], betLevels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], baseBet: 20, defaultBetCents: 100,
  featureBuyBetMultiple: 75,                             // official: cost 45.00 on a 0.60 bet
  startingMultiplier: 1, freeSpinMultiplier: 8, maxMultiplier: 1024,
  payScale: 0.05,                                        // official paytable is in units of the 20 base bet -> 1 unit = 0.05 x bet
  maxWinBetMultiple: 5000, freeSpinsAwarded: 10, extraSpinsPerScatter: 2, maxCascades: 60,
  bigWin: {big: 20, mega: 35, super: 50},                // official tiers: Big x20-35, Mega x35-50, Super Mega x50+
  // Reel profiles. Official strips are not public: these were fitted by simulation to the published targets
  // (RTP 96.75%: main 71.03% + free 25.72%; main hit rate ~28.6%; free spins ~0.44% of spins). See tools note at bottom.
  profiles: {
    base: {goldFrameChance: 0.07, scatterWeight: 1.68},
    free: {goldFrameChance: 0.078, scatterWeight: 2.2},
    buy:  {goldFrameChance: 0.13, scatterWeight: 2.2}
  },
  // Per-reel weights [reel1..reel6]; symbols are drawn independently per cell.
  symbols: [
    {id: 'bandit',   name: 'Bandit',        w: [10.3, 18.2, 8.3, 20.7, 6.2, 13.3],         pays: {3: 10, 4: 20, 5: 30, 6: 50}},
    {id: 'hat',      name: 'Cowboy Hat',    w: [10.9, 12.6, 28.3, 23.9, 14.7, 7.9],   pays: {3: 5,  4: 10, 5: 15, 6: 20}},
    {id: 'revolver', name: 'Revolver',      w: [19.9, 7.7, 33.9, 15.5, 8.8, 8.4],         pays: {3: 8,  4: 15, 5: 20, 6: 30}},
    {id: 'flask',    name: 'Whiskey Flask', w: [10.3, 20.8, 10.8, 11.0, 11.5, 13.9],   pays: {3: 5,  4: 10, 5: 15, 6: 20}},
    {id: 'a',        name: 'A',             w: [29.2, 9.2, 16.1, 13.6, 7.4, 11.0],   pays: {3: 2,  4: 4,  5: 6,  6: 10}},
    {id: 'k',        name: 'K',             w: [12.5, 45.0, 7.3, 15.4, 9.9, 11.8],   pays: {3: 2,  4: 4,  5: 6,  6: 10}},
    {id: 'q',        name: 'Q',             w: [26.4, 9.7, 10.7, 23.1, 22.1, 13.0],   pays: {3: 1,  4: 2,  5: 3,  6: 5}},
    {id: 'j',        name: 'J',             w: [20.1, 10.2, 10.6, 21.1, 8.4, 18.2],   pays: {3: 1,  4: 2,  5: 3,  6: 5}}
  ],
  wild:    {id: 'wild',    name: 'Wild',    pays: {3: 10, 4: 20, 5: 30, 6: 50}},   // pure-Wild lines pay as the top symbol
  scatter: {id: 'scatter', name: 'Scatter', pays: {3: 0, 4: 0, 5: 0, 6: 0}},       // official: Scatter only triggers Free Spins
  denominations: [
    {amount: 10, bonus: 0}, {amount: 50, bonus: 2}, {amount: 100, bonus: 5}, {amount: 200, bonus: 10},
    {amount: 500, bonus: 25}, {amount: 1000, bonus: 50}, {amount: 2000, bonus: 300},
    {amount: 5000, bonus: 1225}, {amount: 10000, bonus: 1500}, {amount: 50000, bonus: 1500}
  ]
};
CONFIG.betCents = [...new Set(CONFIG.betSizes.flatMap(sz => CONFIG.betLevels.map(lv => Math.round(CONFIG.baseBet * sz * lv * 100))))].sort((a, b) => a - b);

const Engine = (() => {
  let uid = 0, rand = Math.random;
  const setRandom = fn => { rand = fn; };
  const bySymbol = Object.fromEntries([...CONFIG.symbols, CONFIG.wild, CONFIG.scatter].map(s => [s.id, s]));

  function randomCell(col, profile) {
    const mode = CONFIG.profiles[profile];
    const total = CONFIG.symbols.reduce((s, x) => s + x.w[col], 0) + mode.scatterWeight;
    let roll = rand() * total, pick = CONFIG.scatter;
    for (const s of CONFIG.symbols) { roll -= s.w[col]; if (roll < 0) { pick = s; break; } }
    const gold = pick !== CONFIG.scatter && (col === 2 || col === 3) && rand() < mode.goldFrameChance;
    return {uid: ++uid, id: pick.id, name: pick.name, gold};
  }
  const makeGrid = (profile = 'base') => CONFIG.reelHeights.map((h, col) => Array.from({length: h}, () => randomCell(col, profile)));

  // Ways: matching symbols (Wild substitutes) on consecutive reels starting at reel 1.
  function findWays(grid) {
    const wins = [];
    for (const symbol of CONFIG.symbols) {
      let ways = 1, cells = [], columns = 0, natural = false;
      for (let col = 0; col < grid.length; col++) {
        const hit = [];
        grid[col].forEach((cell, row) => {
          if (cell.id === symbol.id || cell.id === 'wild') { hit.push({col, row}); if (cell.id === symbol.id) natural = true; }
        });
        if (!hit.length) break;
        ways *= hit.length; cells.push(...hit); columns++;
      }
      if (columns >= 3 && natural) wins.push({id: symbol.id, name: symbol.name, ways, columns, cells, amount: symbol.pays[columns] * ways * CONFIG.payScale});
    }
    // Pure-Wild lines pay from the Wild paytable.
    let ways = 1, cells = [], columns = 0;
    for (let col = 0; col < grid.length; col++) {
      const hit = [];
      grid[col].forEach((cell, row) => { if (cell.id === 'wild') hit.push({col, row}); });
      if (!hit.length) break;
      ways *= hit.length; cells.push(...hit); columns++;
    }
    if (columns >= 3) wins.push({id: 'wild', name: 'Wild', ways, columns, cells, amount: CONFIG.wild.pays[columns] * ways * CONFIG.payScale});
    return wins;
  }

  const scatterCount = grid => grid.flat().filter(c => c.id === 'scatter').length;
  const scatterPay = n => (n >= 3 ? CONFIG.scatter.pays[Math.min(n, 6)] * CONFIG.payScale : 0);

  // Winning cells vanish; winning Gold Frames become Wilds and stay; everything above falls; new cells fill the top.
  function collapse(grid, cells, profile) {
    const gone = new Set(cells.map(c => `${c.col}:${c.row}`));
    const moved = [];                                     // for animation: {uid, fromRow, toRow, col}
    const next = grid.map((reel, col) => {
      const kept = [];
      reel.forEach((cell, row) => {
        if (!gone.has(`${col}:${row}`)) kept.push({cell, row});
        else if (cell.gold) kept.push({cell: {uid: ++uid, id: 'wild', name: 'Wild', gold: false, born: true}, row});
      });
      const incoming = reel.length - kept.length;
      const fresh = Array.from({length: incoming}, () => ({...randomCell(col, profile), incoming: true}));
      const out = [...fresh.map(cell => ({cell, row: -1})), ...kept];
      out.forEach((o, i) => { if (!o.cell.incoming) moved.push({uid: o.cell.uid, fromRow: o.row, toRow: i, col}); });
      return out.map(o => o.cell);
    });
    return {grid: next, moved};
  }

  /** Resolve one complete spin into a replayable list of steps. Amounts are in multiples of the bet. */
  function resolveSpin({profile = 'base', startMultiplier, capLeft = CONFIG.maxWinBetMultiple} = {}) {
    const free = profile !== 'base';
    let multiplier = startMultiplier || (free ? CONFIG.freeSpinMultiplier : CONFIG.startingMultiplier);
    const cap = capLeft;
    const initial = makeGrid(profile);
    let grid = initial, total = 0, scatters = scatterCount(initial), awarded = 0, scatterWin = 0;
    if (scatters >= 3) {
      awarded = CONFIG.freeSpinsAwarded + (scatters - 3) * CONFIG.extraSpinsPerScatter;
      scatterWin = scatterPay(scatters) * (CONFIG.scatterUsesMultiplier ? multiplier : 1);
      total += scatterWin;
    }
    const cascades = [];
    while (cascades.length < CONFIG.maxCascades && total < cap) {
      const wins = findWays(grid);
      if (!wins.length) break;
      const cells = wins.flatMap(w => w.cells);
      const gross = wins.reduce((s, w) => s + w.amount, 0) * multiplier;
      const payout = Math.min(gross, cap - total);
      total += payout;
      const {grid: after, moved} = collapse(grid, cells, profile);
      cascades.push({grid, wins, cells, multiplier, payout, after, moved,
        framed: cells.filter(c => grid[c.col][c.row].gold).length});
      grid = after;
      multiplier = Math.min(CONFIG.maxMultiplier, multiplier * 2);
    }
    return {free, profile, initial, scatters, scatterWin, awarded, cascades, total, finalMultiplier: multiplier, capped: total >= cap};
  }
  return {resolveSpin, makeGrid, findWays, collapse, scatterCount, scatterPay, setRandom, bySymbol};
})();

if (typeof module !== 'undefined') module.exports = {CONFIG, Engine};

/* ========================== ART (inline SVG, no external assets) ========================== */
const Art = (() => {
  const FONT = "'Rockwell','Rockwell Extra Bold','Cooper Black',Georgia,'Times New Roman',serif";
  const grad = (id, stops, x2 = 0, y2 = 1) =>
    `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  const radial = (id, stops) =>
    `<radialGradient id="${id}" cx=".5" cy=".4" r=".7">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</radialGradient>`;

  const letter = (ch, g, edge) => {
    const t = (extra, tr = '') => `<text x="50" y="80" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="90" ${extra} ${tr}>${ch}</text>`;
    return t('fill="#1c0f08" stroke="#1c0f08" stroke-width="12" stroke-linejoin="round"', 'transform="translate(1.5 3.5)"') +
      t(`fill="${edge}" stroke="${edge}" stroke-width="8.5" stroke-linejoin="round"`) +
      t(`fill="url(#${g})" stroke="url(#${g})" stroke-width="3.6" stroke-linejoin="round"`) +
      t('fill="none" stroke="#fff" stroke-opacity=".4" stroke-width="1.1"', 'transform="translate(-1 -1)"');
  };

  const bar = (x, y, w, h, d) => `
    <path d="M${x + 3} ${y + d}L${x + d + 3} ${y}H${x + w + d - 3}L${x + w - 3} ${y + d}Z" fill="url(#gBarTop)" stroke="#7a4410" stroke-width=".8" stroke-linejoin="round"/>
    <path d="M${x} ${y + d + 2}Q${x} ${y + d} ${x + 3} ${y + d}H${x + w - 3}Q${x + w} ${y + d} ${x + w} ${y + d + 2}L${x + w - 2} ${y + d + h}H${x + 2}Z" fill="url(#gBarFront)" stroke="#7a4410" stroke-width=".9" stroke-linejoin="round"/>
    <path d="M${x + 5} ${y + d + 3}H${x + w - 7}" stroke="#fff6bf" stroke-opacity=".8" stroke-width="1.6" stroke-linecap="round"/>`;

  const star = (cx, cy, r, fill, stroke) => {
    const pts = Array.from({length: 10}, (_, i) => {
      const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * .45 : r;
      return `${(cx + Math.cos(a) * rr).toFixed(1)},${(cy + Math.sin(a) * rr).toFixed(1)}`;
    }).join(' ');
    return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1" stroke-linejoin="round"/>`;
  };

  const ribbon = (text, y = 86, w = 70) => `
    <g transform="translate(50 ${y})"><path d="M${-w / 2} -9 H${w / 2} L${w / 2 + 4} 0 L${w / 2} 9 H${-w / 2} L${-w / 2 - 4} 0Z" fill="#4a2512" stroke="#f0cd7a" stroke-width="1.4" stroke-linejoin="round"/>
    <text y="4.6" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="12.5" letter-spacing=".6" fill="url(#gGoldText)" stroke="#2a1208" stroke-width=".6">${text}</text></g>`;

  const defs = `<defs>
    ${grad('gGold', [[0, '#fff4ad'], [.5, '#e8b447'], [1, '#8f5a22']])}
    ${grad('gGoldText', [[0, '#fffbd0'], [1, '#f1b83f']])}
    ${grad('gBarTop', [[0, '#fff7c4'], [1, '#f7d56a']])}
    ${grad('gBarFront', [[0, '#f7cd55'], [.55, '#d9962d'], [1, '#98601d']])}
    ${grad('gLetA', [[0, '#fff29a'], [.55, '#f0c342'], [1, '#c4862a']])}
    ${grad('gLetK', [[0, '#f59a85'], [.55, '#d95a4b'], [1, '#98312c']])}
    ${grad('gLetQ', [[0, '#bfe5c2'], [.55, '#79b389'], [1, '#43795a']])}
    ${grad('gLetJ', [[0, '#bcd8f0'], [.55, '#6f9bc4'], [1, '#41688f']])}
    ${grad('gHat', [[0, '#ef7bb2'], [.5, '#c04a8c'], [1, '#6d2262']])}
    ${grad('gHatBrim', [[0, '#d95f9d'], [1, '#6b2161']])}
    ${grad('gGlass', [[0, '#f4fbff'], [1, '#a9cde0']])}
    ${grad('gWhisky', [[0, '#f7a640'], [.6, '#c9611a'], [1, '#8a3510']])}
    ${grad('gSteel', [[0, '#f2f6fa'], [.5, '#a8b3c0'], [1, '#5c6672']])}
    ${grad('gGlove', [[0, '#e0534a'], [.6, '#a62a2e'], [1, '#6a1520']])}
    ${grad('gBandana', [[0, '#f0564b'], [.6, '#bb2a2d'], [1, '#7c1823']])}
    ${grad('gSkin', [[0, '#ffe0c4'], [1, '#e8a883']])}
    ${grad('gHair', [[0, '#7a3b24'], [1, '#3a1810']])}
    ${grad('gBrown', [[0, '#7b5133'], [1, '#3a2315']])}
    ${grad('gWhiteHat', [[0, '#ffffff'], [1, '#dcd3c2']])}
    ${grad('gVest', [[0, '#a05cc0'], [1, '#5a2d86']])}
    ${grad('gWildBg', [[0, '#7a5a2a'], [1, '#2a1a0c']])}
    ${grad('gFrame', [[0, '#fff0a0'], [.45, '#eab640'], [1, '#9a6024']])}
  </defs>`;

  const symbols = {
    a: letter('A', 'gLetA', '#6b4513'),
    k: letter('K', 'gLetK', '#4c1713'),
    q: letter('Q', 'gLetQ', '#1f4430'),
    j: letter('J', 'gLetJ', '#1c3a58'),
    hat: `
      <ellipse cx="50" cy="84" rx="34" ry="5" fill="#000" opacity=".28"/>
      <path d="M31 60C27 34 37 16 50 17C63 16 73 34 69 60Z" fill="url(#gHat)" stroke="#43123c" stroke-width="2" stroke-linejoin="round"/>
      <path d="M50 17C47 24 47 30 50 36C53 30 53 24 50 17Z" fill="#6d2262" opacity=".55"/>
      <path d="M30 56C40 62 60 62 70 56L70.6 62C60 68 40 68 29.4 62Z" fill="#43123c"/>
      <path d="M5 62C12 49 30 55 50 58C70 55 88 49 95 62C93 76 72 83 50 83C28 83 7 76 5 62Z" fill="url(#gHatBrim)" stroke="#43123c" stroke-width="2" stroke-linejoin="round"/>
      <path d="M12 62C26 70 74 70 88 62" fill="none" stroke="#ffb8da" stroke-opacity=".55" stroke-width="1.6" stroke-linecap="round"/>
      ${star(50, 66, 8.5, 'url(#gFrame)', '#6b3a13')}
      <path d="M36 28C38 24 42 21 46 20" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2.4" stroke-linecap="round"/>`,
    flask: `
      <ellipse cx="50" cy="90" rx="26" ry="4.5" fill="#000" opacity=".3"/>
      <path d="M40 22H60V40C74 46 80 58 78 74C77 86 68 90 50 90C32 90 23 86 22 74C20 58 26 46 40 40Z" fill="url(#gGlass)" fill-opacity=".38" stroke="#dff2ff" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M26 66C26 56 32 50 41 47H59C68 50 74 56 74 66C74 80 68 87 50 87C32 87 26 80 26 66Z" fill="url(#gWhisky)"/>
      <path d="M26 66C36 61 44 70 54 65C62 61 68 64 74 66L74 70C74 80 68 87 50 87C32 87 26 80 26 70Z" fill="#8a3510" opacity=".4"/>
      <rect x="41" y="10" width="18" height="14" rx="3" fill="#8b5a2f" stroke="#4a2a12" stroke-width="2"/>
      <path d="M44 14V21M50 14V21M56 14V21" stroke="#4a2a12" stroke-opacity=".45" stroke-width="1.2"/>
      <path d="M31 54C28 62 28 70 31 78" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="3" stroke-linecap="round"/>
      <path d="M44 27V38" stroke="#fff" stroke-opacity=".6" stroke-width="2.4" stroke-linecap="round"/>`,
    revolver: `
      <ellipse cx="52" cy="90" rx="32" ry="4.5" fill="#000" opacity=".28"/>
      <g stroke-linejoin="round" stroke-linecap="round">
        <path d="M14 66C12 52 22 46 34 48L52 54C62 57 64 70 57 79C50 88 26 90 18 82C15 78 14 72 14 66Z" fill="url(#gGlove)" stroke="#40101a" stroke-width="2.2"/>
        <path d="M24 56C22 62 22 68 25 74M33 56C31 63 32 70 35 77M43 59C41 65 42 72 45 78" fill="none" stroke="#40101a" stroke-opacity=".55" stroke-width="1.6"/>
        <path d="M30 47L77 24L88 22L90 31L83 35L62 42L56 55L46 55Z" fill="url(#gSteel)" stroke="#2e3640" stroke-width="2.2"/>
        <path d="M80 26L86 25" stroke="#fff" stroke-width="2"/>
        <circle cx="52" cy="45" r="10.5" fill="url(#gSteel)" stroke="#2e3640" stroke-width="2.2"/>
        <circle cx="52" cy="45" r="4" fill="#2e3640"/>
        <circle cx="52" cy="37.5" r="2" fill="#2e3640"/><circle cx="58.5" cy="41" r="2" fill="#2e3640"/><circle cx="45.5" cy="41" r="2" fill="#2e3640"/>
        <path d="M30 47L22 40L28 37L36 44Z" fill="url(#gSteel)" stroke="#2e3640" stroke-width="2"/>
        <path d="M38 62Q44 72 52 66" fill="none" stroke="#2e3640" stroke-width="2.4"/>
        <path d="M60 31L78 24" stroke="#fff" stroke-opacity=".7" stroke-width="2"/>
      </g>`,
    bandit: `
      <ellipse cx="50" cy="91" rx="34" ry="4.5" fill="#000" opacity=".3"/>
      <path d="M13 96C14 78 30 72 50 72C70 72 86 78 87 96Z" fill="url(#gBrown)" stroke="#20110a" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M50 72L40 96M50 72L60 96" stroke="#20110a" stroke-opacity=".6" stroke-width="1.6"/>
      <path d="M72 14L84 92" stroke="#2c1a0e" stroke-width="5.5" stroke-linecap="round"/>
      <path d="M72 14L84 92" stroke="#d29a42" stroke-width="2.4" stroke-linecap="round"/>
      <ellipse cx="50" cy="52" rx="20" ry="22" fill="url(#gSkin)" stroke="#6b3a24" stroke-width="2"/>
      <path d="M30 51C38 60 62 60 70 51L67 76C58 85 42 85 33 76Z" fill="url(#gBandana)" stroke="#4c0f19" stroke-width="2" stroke-linejoin="round"/>
      <path d="M36 62C46 68 56 68 64 62" fill="none" stroke="#4c0f19" stroke-opacity=".5" stroke-width="1.6"/>
      <path d="M62 76L74 88L64 85Z" fill="#bb2a2d" stroke="#4c0f19" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="M36 47Q41 44 46 47M54 47Q59 44 64 47" fill="none" stroke="#2a140c" stroke-width="3" stroke-linecap="round"/>
      <ellipse cx="41" cy="49.5" rx="3" ry="2" fill="#2a140c"/><ellipse cx="59" cy="49.5" rx="3" ry="2" fill="#2a140c"/>
      <path d="M14 37C26 26 74 26 86 37C80 45 20 45 14 37Z" fill="url(#gBrown)" stroke="#20110a" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M30 34C28 12 72 12 70 34Z" fill="url(#gBrown)" stroke="#20110a" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M30 31H70" stroke="#c9a05c" stroke-width="3.5"/>
      <path d="M22 35C34 40 66 40 78 35" fill="none" stroke="#fff" stroke-opacity=".18" stroke-width="2"/>`,
    scatter: `
      <ellipse cx="50" cy="78" rx="38" ry="5" fill="#000" opacity=".28"/>
      ${bar(8, 46, 40, 17, 9)}${bar(52, 46, 40, 17, 9)}${bar(30, 25, 40, 17, 9)}
      <circle cx="30" cy="22" r="1.7" fill="#fff"/><circle cx="72" cy="42" r="1.4" fill="#fff"/><path d="M50 8V16M46 12H54" stroke="#fff6bf" stroke-width="1.6" stroke-linecap="round"/>
      ${ribbon('SCATTER', 84, 76)}`,
    wild: `
      <rect x="9" y="11" width="82" height="78" rx="6" fill="url(#gWildBg)"/>
      <g transform="translate(50 50) scale(.82) translate(-50 -52)">
      <path d="M22 44C14 70 20 94 40 98H60C80 94 86 70 78 44Z" fill="url(#gHair)" stroke="#220c07" stroke-width="2" stroke-linejoin="round"/>
      <path d="M26 86C32 74 68 74 74 86L76 100H24Z" fill="url(#gVest)" stroke="#2b1346" stroke-width="2" stroke-linejoin="round"/>
      <ellipse cx="50" cy="53" rx="17" ry="20" fill="url(#gSkin)" stroke="#8a4a30" stroke-width="2"/>
      <path d="M33 46C38 40 48 38 56 38C62 38 66 42 67 48C62 44 54 43 46 45C40 47 36 50 33 56Z" fill="url(#gHair)"/>
      <path d="M38 54Q42 51.5 46 54M54 54Q58 51.5 62 54" fill="none" stroke="#2a140c" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="42" cy="55.5" r="1.7" fill="#2a140c"/><circle cx="58" cy="55.5" r="1.7" fill="#2a140c"/>
      <path d="M44 66Q50 70.5 56 66Q50 68 44 66Z" fill="#c92d46" stroke="#8b1630" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M12 40C26 28 74 28 88 40C82 49 18 49 12 40Z" fill="url(#gWhiteHat)" stroke="#8c7d63" stroke-width="2" stroke-linejoin="round"/>
      <path d="M30 38C28 12 72 12 70 38Z" fill="url(#gWhiteHat)" stroke="#8c7d63" stroke-width="2" stroke-linejoin="round"/>
      <path d="M30.5 34H69.5" stroke="#b58a46" stroke-width="3.4"/>
      ${star(50, 26, 7.5, 'url(#gFrame)', '#6b3a13')}</g>
      <use href="#s-frame" width="100" height="100"/>
      ${ribbon('WILD', 90, 44)}`
  };

  // Golden sheriff-badge frame (drawn once, reused on any framed symbol)
  const frame = `
    <rect x="4" y="6" width="92" height="88" rx="9" fill="none" stroke="#5c3510" stroke-width="7"/>
    <rect x="4" y="6" width="92" height="88" rx="9" fill="none" stroke="url(#gFrame)" stroke-width="5"/>
    <rect x="9" y="11" width="82" height="78" rx="5" fill="none" stroke="#6b3a13" stroke-opacity=".7" stroke-width="1.4"/>
    <path d="M42 6H58L50 -1Z" fill="url(#gFrame)" stroke="#5c3510" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M42 94H58L50 101Z" fill="url(#gFrame)" stroke="#5c3510" stroke-width="1.4" stroke-linejoin="round"/>
    ${star(50, 6, 4.2, '#fff6b0', '#6b3a13')}${star(50, 94, 4.2, '#fff6b0', '#6b3a13')}
    <path d="M8 12L14 12M8 12L8 18M92 12L86 12M92 12L92 18M8 88L14 88M8 88L8 82M92 88L86 88M92 88L92 82" stroke="#fff6b0" stroke-width="1.6" stroke-linecap="round" fill="none"/>`;

  const icons = {
    spin: `<path d="M50 16A34 34 0 0 1 82 38" fill="none" stroke="url(#gGold)" stroke-width="9" stroke-linecap="round"/><path d="M92 28L84 50L66 38Z" fill="url(#gGold)"/><path d="M50 84A34 34 0 0 1 18 62" fill="none" stroke="url(#gGold)" stroke-width="9" stroke-linecap="round"/><path d="M8 72L16 50L34 62Z" fill="url(#gGold)"/>`,
    wallet: `<rect x="14" y="26" width="72" height="50" rx="8" fill="#f1d089" stroke="#6b3a13" stroke-width="5"/><rect x="58" y="42" width="34" height="20" rx="6" fill="#c98f3d" stroke="#6b3a13" stroke-width="5"/><circle cx="70" cy="52" r="4" fill="#fff0b2"/>`,
    coin: `<circle cx="50" cy="50" r="34" fill="url(#gGold)" stroke="#6b3a13" stroke-width="6"/><circle cx="50" cy="50" r="22" fill="none" stroke="#6b3a13" stroke-opacity=".6" stroke-width="4"/><path d="M50 36V64M42 44H56Q60 44 60 49T56 54H42" fill="none" stroke="#6b3a13" stroke-width="5" stroke-linecap="round" stroke-opacity=".75"/>`,
    skull: `<path d="M6 30C16 28 22 34 28 42M94 30C84 28 78 34 72 42" fill="none" stroke="#e8dcc0" stroke-width="7" stroke-linecap="round"/><path d="M26 44C26 22 74 22 74 44C74 56 66 62 62 68V80H38V68C34 62 26 56 26 44Z" fill="#efe5cb" stroke="#6b5a3a" stroke-width="3" stroke-linejoin="round"/><ellipse cx="39" cy="50" rx="7" ry="8" fill="#2a1a10"/><ellipse cx="61" cy="50" rx="7" ry="8" fill="#2a1a10"/><path d="M50 58L45 68H55Z" fill="#2a1a10"/><path d="M42 74V80M50 74V80M58 74V80" stroke="#6b5a3a" stroke-width="2"/>`,
    win: `<rect x="14" y="20" width="72" height="60" rx="8" fill="#e6b657" stroke="#6b3a13" stroke-width="5"/><path d="M50 30L56 44L71 45L60 55L63 70L50 62L37 70L40 55L29 45L44 44Z" fill="#fff3b0" stroke="#6b3a13" stroke-width="3" stroke-linejoin="round"/>`
  };

  const sprite = () => `<svg id="artSprite" width="0" height="0" style="position:absolute;pointer-events:none" aria-hidden="true">${defs}
    ${Object.entries(symbols).map(([id, body]) => `<symbol id="s-${id}" viewBox="0 0 100 100" overflow="visible">${body}</symbol>`).join('')}
    <symbol id="s-frame" viewBox="0 0 100 100" overflow="visible">${frame}</symbol>
    ${Object.entries(icons).map(([id, body]) => `<symbol id="i-${id}" viewBox="0 0 100 100">${body}</symbol>`).join('')}
  </svg>`;
  const use = (id, cls = 'sym') => `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true"><use href="#${id}"/></svg>`;
  return {sprite, use, symbols};
})();

/* ========================== GAME UI (browser only) ========================== */
function bootGame() {
  const $ = id => document.getElementById(id);
  const LADDER = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];
  const reducedMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.body.insertAdjacentHTML('afterbegin', Art.sprite());

  /* ---------- state ---------- */
  let state, betIndex = Math.max(0, CONFIG.betCents.indexOf(CONFIG.defaultBetCents));
  let busy = false, mode = 'base', turbo = false, fast = false, bonusPending = false;
  let freeLeft = 0, freeTotalCents = 0, roundUnits = 0, autoLeft = 0, idleTimer = 0, idleIndex = 0;
  let buyMode = false, spaceHeld = false, autoBase = 0, autoLoss = 0, autoGain = 0, autoSingle = 0, lastWinCents = 0, splashDone = false;
  let soundOn = true, ctx = null, master = null, STEP = 60, countRaf = 0, toastTimer = 0, winResolve = null;
  let curGrid = null;

  /* ---------- money ---------- */
  const money = c => (c / 100).toLocaleString('en-PH', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const pesos = n => n.toLocaleString('en-PH');
  const stakeCents = () => CONFIG.betCents[betIndex];
  const toCents = units => Math.round(units * stakeCents());

  function freshState() { return {version: CONFIG.saveVersion, balance: CONFIG.startingBalance * 100, history: []}; }
  function loadState() {
    try {
      const raw = localStorage.getItem(CONFIG.storageKey); if (!raw) return freshState();
      const s = JSON.parse(raw);
      if (!s || !Number.isSafeInteger(s.balance) || s.balance < 0) return freshState();
      if (s.version === 1) return {version: CONFIG.saveVersion, balance: s.balance * 100, history: []}; // v1 stored whole pesos
      if (s.version !== CONFIG.saveVersion || !Array.isArray(s.history)) return freshState();
      return {version: s.version, balance: s.balance, history: s.history.filter(x => x && typeof x.action === 'string' && Number.isSafeInteger(x.amount)).slice(-40)};
    } catch (e) { console.warn('Could not read save; starting fresh.', e); return freshState(); }
  }
  function save(action, amount) {
    state.history.push({at: new Date().toISOString(), action, amount}); state.history = state.history.slice(-40);
    try { localStorage.setItem(CONFIG.storageKey, JSON.stringify(state)); } catch (e) { console.warn('Could not persist save.', e); }
  }
  function setBalance(c) {
    if (!Number.isSafeInteger(c) || c < 0) throw new Error('Balance must be a non-negative integer.');
    state.balance = c; document.querySelectorAll('[data-balance]').forEach(el => { el.textContent = money(c); });
  }
  const setWinChip = c => { $('winTotal').textContent = money(c); };

  /* ---------- timing ---------- */
  const speed = () => (reducedMotion ? .3 : 1) * (turbo ? .5 : 1) * (fast ? .3 : 1);
  const wait = ms => new Promise(r => setTimeout(r, ms * speed()));
  const rawWait = ms => new Promise(r => setTimeout(r, ms));

  /* ---------- audio: fully synthesised (plucked guitar, brass, coins, gunshots, reverb) ---------- */
  let musicOn = true, comp = null, sfxBus = null, musicBus = null, revIn = null, musicTimer = 0, musicMode = null, nextNoteAt = 0, musicStep = 0, musicWanted = false;
  const ksCache = new Map(), hz = n => 440 * Math.pow(2, (n - 69) / 12);
  function audio() {
    if (!soundOn && !musicOn) return null;
    try {
      const A = window.AudioContext || window.webkitAudioContext; if (!A) return null;
      if (!ctx) {
        ctx = new A({latencyHint: 'interactive'}); comp = ctx.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 4; comp.knee.value = 12; comp.connect(ctx.destination);
        master = ctx.createGain(); master.gain.value = .9; master.connect(comp);
        sfxBus = ctx.createGain(); sfxBus.connect(master); musicBus = ctx.createGain(); musicBus.gain.value = .55; musicBus.connect(master);
        const conv = ctx.createConvolver(), len = Math.floor(ctx.sampleRate * 1.9), ir = ctx.createBuffer(2, len, ctx.sampleRate);
        for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
        conv.buffer = ir; revIn = ctx.createGain(); revIn.gain.value = 1; revIn.connect(conv); const rv = ctx.createGain(); rv.gain.value = .5; conv.connect(rv); rv.connect(master);
      }
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    } catch (e) { return null; }
  }
  function route(node, rev = .18, dest = sfxBus) {
    node.connect(dest); if (rev > 0 && revIn) { const s = ctx.createGain(); s.gain.value = rev; node.connect(s); s.connect(revIn); }
  }
  function osc(type, f0, f1, delay, dur, vol, {rev = .15, attack = .008, dest, detune = 0, lp} = {}) {
    if (!soundOn && !dest) return; const c = audio(); if (!c) return; const t = c.currentTime + delay;
    const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur); if (detune) o.detune.value = detune;
    g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    let n = o; if (lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; o.connect(f); n = f; }
    n.connect(g); route(g, rev, dest || sfxBus); o.start(t); o.stop(t + dur + .03);
  }
  function nz(delay, dur, f0, f1, vol, {type = 'bandpass', q = 1, rev = .12, attack = .01, dest} = {}) {
    if (!soundOn && !dest) return; const c = audio(); if (!c) return; const t = c.currentTime + delay;
    const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); s.buffer = buf; f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); if (f1) f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    s.connect(f); f.connect(g); route(g, rev, dest || sfxBus); s.start(t); s.stop(t + dur + .02);
  }
  function ksBuffer(freq, dur = 1.6) {                                   // Karplus-Strong plucked string
    const key = Math.round(freq * 10) + ':' + dur; if (ksCache.has(key)) return ksCache.get(key);
    const sr = ctx.sampleRate, N = Math.max(2, Math.round(sr / freq)), buf = ctx.createBuffer(1, Math.floor(sr * dur), sr), d = buf.getChannelData(0), line = new Float32Array(N);
    for (let i = 0; i < N; i++) line[i] = (Math.random() * 2 - 1) * (1 - i / N * .3); let idx = 0;
    for (let i = 0; i < d.length; i++) { d[i] = line[idx]; const nx = (idx + 1) % N; line[idx] = (line[idx] + line[nx]) * .4985; idx = nx; const fade = Math.min(1, (d.length - i) / (sr * .08)); d[i] *= fade; }
    ksCache.set(key, buf); return buf;
  }
  function pluck(freq, delay, vol, {dest = sfxBus, rev = .25, dur = 1.6, lp = 5200} = {}) {
    const c = audio(); if (!c) return; const s = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter();
    s.buffer = ksBuffer(freq, dur); f.type = 'lowpass'; f.frequency.value = lp; g.gain.value = vol; s.connect(f); f.connect(g); route(g, rev, dest); s.start(c.currentTime + delay);
  }
  const brass = (freq, delay, dur, vol, rev = .3) => { [0, 7, -6].forEach(dt => osc('sawtooth', freq, freq, delay, dur, vol / 3, {attack: .05, detune: dt, lp: 2200, rev})); };
  const coin = (delay = 0, v = .05) => { const f = 2600 + Math.random() * 1800; osc('sine', f, f * 1.01, delay, .22, v, {attack: .002, rev: .35}); osc('sine', f * 1.505, f * 1.505, delay, .16, v * .6, {attack: .002, rev: .3}); nz(delay, .05, 6500, 3500, v * .6, {type: 'highpass', rev: .1}); };
  const thud = (delay = 0, v = .12, f = 110) => { osc('sine', f, f * .45, delay, .22, v, {attack: .003, rev: .05}); nz(delay, .07, 1400, 300, v * .45, {rev: .05}); };
  function sfx(kind, n = 0) {
    if (!soundOn) return;
    switch (kind) {
      case 'click': thud(0, .06, 330); break;
      case 'spin': nz(0, .55, 500, 3200, .05, {q: .8, rev: .1, attack: .12}); for (let i = 0; i < 5; i++) nz(i * .07, .03, 3000, 2500, .05, {type: 'highpass', rev: 0}); break;
      case 'stop': thud(0, .13, 130 - n * 6); nz(0, .05, 2400, 800, .05, {rev: .05}); break;
      case 'scatter': { const base = 1046.5 * Math.pow(2, [0, 4, 7, 12, 16, 19][Math.min(n, 5)] / 12); osc('triangle', base, base, 0, .7, .09, {rev: .5}); osc('sine', base * 2, base * 2, .04, .6, .05, {rev: .5}); nz(0, .5, 7000, 9000, .035, {type: 'highpass', rev: .4}); break; }
      case 'riser': nz(0, .9, 300, 6500, .08, {q: 2, rev: .3, attack: .5}); osc('sawtooth', 220, 880, 0, .9, .035, {lp: 1600, attack: .5}); break;
      case 'win': { const sc = [0, 4, 7, 12, 16, 19, 24]; const root = 523.25 * Math.pow(2, Math.min(n, 4) / 12 * 2); sc.slice(0, 4 + Math.min(n, 3)).forEach((st, i) => osc('triangle', root * Math.pow(2, st / 12), root * Math.pow(2, st / 12), i * .06, .5, .06, {rev: .4})); for (let i = 0; i < 4 + n * 2; i++) coin(i * .045, .04); break; }
      case 'vanish': nz(0, .22, 5000, 900, .07, {type: 'highpass', rev: .2}); osc('sine', 900, 300, 0, .14, .05); break;
      case 'drop': thud(0, .1, 150); thud(.07, .08, 175); thud(.14, .06, 200); nz(0, .25, 1600, 350, .04); break;
      case 'mult': { const r = 196 * Math.pow(2, Math.min(n, 10) / 12 * 1.5); brass(r, 0, .5, .13); brass(r * 1.5, .02, .5, .1); thud(0, .18, 90); nz(0, .35, 400, 5000, .05, {q: .7, attack: .1}); break; }
      case 'gun': nz(0, .12, 5000, 900, .22, {type: 'highpass', rev: .35, attack: .002}); osc('sine', 170, 38, 0, .4, .3, {attack: .002, rev: .3}); osc('sine', 2400, 280, .03, .5, .05, {rev: .6}); break;
      case 'wild': sfx('gun'); [659.25, 880, 1318.5].forEach((h, i) => osc('triangle', h, h, .12 + i * .07, .7, .06, {rev: .5})); break;
      case 'free': { [196, 246.94, 293.66, 392].forEach((h, i) => brass(h, i * .14, 1.0, .12)); [392, 493.88, 587.33, 783.99].forEach((h, i) => brass(h, .6 + i * .12, 1.1, .1)); nz(0, 1.7, 500, 7000, .08, {type: 'bandpass', q: .6, attack: .9, rev: .5}); thud(.6, .3, 80); osc('sine', 98, 98, .6, 1.8, .12, {rev: .5}); break; }
      case 'big': { const ch = [[196, 293.66, 392], [220, 329.63, 440], [261.63, 392, 523.25], [293.66, 440, 587.33]]; ch.forEach((c3, i) => c3.forEach(h => brass(h, i * .28, .85, .1, .45))); for (let i = 0; i < 18; i++) coin(.2 + i * .06, .045); nz(0, 1.2, 600, 8000, .07, {attack: .6, rev: .5}); thud(0, .35, 70); break; }
      case 'collect': for (let i = 0; i < 8; i++) coin(i * .035, .05); thud(0, .12, 220); break;
      case 'tick': coin(0, .022); break;
      case 'error': osc('square', 160, 120, 0, .2, .05, {lp: 700}); break;
    }
  }
  /* music: looping plucked-guitar western vamp; faster & fuller for free spins */
  const THEMES = {
    base: {bpm: 96, kick: false, chords: [[45, [57, 60, 64, 69]], [41, [53, 57, 60, 65]], [48, [60, 64, 67, 72]], [40, [52, 56, 59, 64]]], lead: [[69, 72, 71, 69], [67, 64, 65, 64], [64, 67, 69, 67], [68, 64, 66, 68]]},
    free: {bpm: 124, kick: true, chords: [[38, [50, 53, 57, 62]], [46, [58, 62, 65, 70]], [41, [53, 57, 60, 65]], [48, [55, 60, 64, 67]]], lead: [[74, 77, 76, 74], [77, 74, 72, 70], [72, 69, 70, 72], [67, 72, 74, 76]]}
  };
  const ARP = [0, 1, 2, 1, 3, 2, 1, 2];
  function schedMusic() {
    if (!ctx || !musicOn || !musicMode) return; const th = THEMES[musicMode], step = 60 / th.bpm / 2;
    while (nextNoteAt < ctx.currentTime + .35) {
      const t = Math.max(0, nextNoteAt - ctx.currentTime), bar = Math.floor(musicStep / 8) % 4, st = musicStep % 8, [bass, tones] = th.chords[bar], free = musicMode === 'free';
      if (st === 0 || st === 4 || (free && st % 2 === 0)) pluck(hz(bass), t, st === 0 ? .55 : .38, {dest: musicBus, dur: 1.2, lp: 900, rev: .1});
      pluck(hz(tones[ARP[st]]), t, free ? .3 : .24, {dest: musicBus, dur: 1.3, lp: 4200, rev: .35});
      if (st === 0 || st === 4 || (free && st % 2 === 0)) { osc('sine', 85, 38, t, .16, free ? .26 : .1, {dest: musicBus, attack: .003, rev: 0}); }
      if (st % 2 === 1) nz(t, .05, 7000, 7000, free ? .07 : .045, {type: 'highpass', dest: musicBus, rev: .05});
      if (free && (st === 2 || st === 6)) { nz(t, .13, 1800, 900, .1, {dest: musicBus, q: .8, rev: .25}); }
      if (st % 2 === 0 && (Math.floor(musicStep / 8) % 2 === 1 || free)) { const ln = th.lead[bar][st / 2]; osc('triangle', hz(ln), hz(ln), t, step * 3.6, free ? .07 : .05, {dest: musicBus, attack: .03, rev: .45, lp: 2600}); osc('sine', hz(ln) * 1.003, hz(ln) * 1.003, t, step * 3.6, .03, {dest: musicBus, attack: .08, rev: .45}); }
      nextNoteAt += step; musicStep++;
    }
  }
  function setMusic(modeName) {
    musicWanted = !!modeName; if (!modeName || !musicOn || !soundOn && false) { clearInterval(musicTimer); musicTimer = 0; musicMode = null; return; }
    const c = audio(); if (!c) return; if (musicMode === modeName && musicTimer) return;
    musicMode = modeName; musicStep = 0; nextNoteAt = c.currentTime + .1; clearInterval(musicTimer); musicTimer = setInterval(schedMusic, 70); schedMusic();
  }
  function duckMusic(on) { if (!ctx) return; musicBus.gain.cancelScheduledValues(ctx.currentTime); musicBus.gain.linearRampToValueAtTime(on ? .18 : .55, ctx.currentTime + .4); }
  function updateSoundButtons() {
    const any = soundOn || musicOn; $('soundToggle').textContent = any ? '🔊' : '🔇'; $('soundToggle').setAttribute('aria-pressed', String(any));
    const a = $('menuSound'), b = $('menuMusic'); if (a) a.textContent = 'SOUND FX: ' + (soundOn ? 'ON' : 'OFF'); if (b) b.textContent = 'MUSIC: ' + (musicOn ? 'ON' : 'OFF');
  }
  function toggleSound() {
    const turnOn = !(soundOn || musicOn); soundOn = turnOn; musicOn = turnOn; updateSoundButtons();
    if (turnOn) { setMusic(mode === 'free' ? 'free' : 'base'); sfx('win'); } else setMusic(null);
  }
  function toggleSfx() { soundOn = !soundOn; updateSoundButtons(); if (soundOn) sfx('click'); }
  function toggleMusic() { musicOn = !musicOn; updateSoundButtons(); if (musicOn) setMusic(mode === 'free' ? 'free' : 'base'); else setMusic(null); }

  /* ---------- small UI helpers ---------- */
  function toast(msg) {
    const el = $('toast'); el.textContent = msg; el.style.display = 'block'; clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3000);
  }
  function show(id) {
    document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
    const t = $(id); if (t) t.classList.add('active');
    if (id !== 'game') { stopAuto(); setMusic(null); } else requestAnimationFrame(measure);
  }
  const SC = Art.use('s-scatter', 'ico'), WD = Art.use('s-wild', 'ico');
  const IDLE = [
    () => `3 OR MORE ${SC} TRIGGER 10 FREE SPINS`, () => 'MULTIPLIER DOUBLES AFTER EVERY WIN!',
    () => 'WIN UP TO 3600 WAYS!', () => `GET ${WD} WITH GOLD FRAMED SYMBOLS`
  ];
  function setPlank(html, {win = false, big = false, instant = false} = {}) {
    const el = $('plankText'), plank = $('plank'); plank.classList.toggle('win', win); plank.classList.toggle('big', big);
    if (instant) { el.innerHTML = html; return; }
    el.classList.add('swap'); setTimeout(() => { el.innerHTML = html; el.classList.remove('swap'); }, 120);
  }
  function startIdleTimer() {
    clearInterval(idleTimer);
    idleTimer = setInterval(() => { if (busy || bonusPending) return; idleIndex++; setPlank(IDLE[idleIndex % IDLE.length]()); }, 3600);
  }
  function startIdle() { setPlank(IDLE[idleIndex % IDLE.length](), {instant: true}); startIdleTimer(); }
  function countTo(from, to, ms, onUpdate, tickSound = true) {
    cancelAnimationFrame(countRaf);
    if (reducedMotion || from === to || ms <= 0) { onUpdate(to); return Promise.resolve(); }
    return new Promise(res => {
      const t0 = performance.now(); let lastTick = 0;
      const step = now => {
        const k = Math.min(1, (now - t0) / (ms * speed())), e = 1 - Math.pow(1 - k, 3);
        onUpdate(Math.round(from + (to - from) * e));
        if (tickSound && now - lastTick > 85 && k < 1) { sfx('tick'); lastTick = now; }
        if (k < 1) countRaf = requestAnimationFrame(step); else res();
      };
      countRaf = requestAnimationFrame(step);
    });
  }

  /* ---------- multiplier ladder ---------- */
  function buildLadder() {
    $('ladder').innerHTML = LADDER.map(x => `<span data-x="${x}"${x >= 512 ? ' class="hot"' : ''}>×${x}</span>`).join('');
    setLadder(1);
  }
  function setLadder(x, bump = false) {
    const idx = Math.max(0, LADDER.indexOf(x)), n = LADDER.length;
    document.querySelectorAll('#ladder span').forEach((el, i) => {
      const off = ((i - idx + n + 5) % n) - 5, abs = Math.abs(off);
      el.style.setProperty('--off', off); el.dataset.abs = abs; el.classList.toggle('cur', off === 0);
      el.style.visibility = abs <= 2 ? 'visible' : 'hidden';
      if (off === 0 && bump) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
    });
  }

  /* ---------- reels ---------- */
  function measure() {
    const c = document.querySelector('#reels .cell'); if (!c) return;
    const r = c.getBoundingClientRect(); if (!r.height) return;
    const gap = parseFloat(getComputedStyle(c.parentElement).rowGap) || 0; STEP = r.height + gap;
  }
  function makeCell(c, row) {
    const el = document.createElement('div');
    el.className = 'cell' + (c.gold ? ' gold' : '') + (c.id === 'wild' ? ' is-wild' : '') + (c.id === 'scatter' ? ' is-scatter' : ''); el.dataset.uid = c.uid; el.dataset.row = row;
    el.innerHTML = Art.use('s-' + c.id, 'sym') + (c.gold ? Art.use('s-frame', 'frame') : ''); return el;
  }
  function buildReels(grid) {
    const root = $('reels'); root.replaceChildren();
    grid.forEach((cells, col) => {
      const reel = document.createElement('div'); reel.className = 'reel'; reel.dataset.col = col; reel.style.setProperty('--n', cells.length);
      const strip = document.createElement('div'); strip.className = 'strip';
      cells.forEach((c, r) => strip.append(makeCell(c, r))); reel.append(strip); root.append(reel);
    });
    curGrid = grid; requestAnimationFrame(measure);
  }
  const cellAt = (col, row) => $('reels').children[col].firstElementChild.children[row];
  function randomFiller() {
    const pool = [...CONFIG.symbols.map(s => s.id), 'scatter']; return {uid: -1, id: pool[Math.floor(Math.random() * pool.length)], gold: false};
  }
  function startSpinning(reel, n) {
    const m = n + 2, strip = reel.firstElementChild; strip.replaceChildren();
    const seq = Array.from({length: m}, randomFiller);
    [...seq, ...seq].forEach((c, i) => strip.append(makeCell(c, i)));
    reel.style.setProperty('--m', m); reel.classList.add('spinning'); reel.classList.remove('anticipate');
  }
  function landReel(reel, cells) {
    const strip = reel.firstElementChild; reel.classList.remove('spinning', 'anticipate'); strip.replaceChildren();
    cells.forEach((c, r) => strip.append(makeCell(c, r)));
    if (!reducedMotion) strip.animate(
      [{transform: `translateY(${-.62 * STEP}px)`}, {transform: `translateY(${.07 * STEP}px)`, offset: .6}, {transform: 'translateY(0)'}],
      {duration: 240 / (turbo ? 1.6 : 1), easing: 'cubic-bezier(.3,.7,.4,1)'});
  }

  /* ---------- fx ---------- */
  function cellCenter(el) {
    const b = $('board').getBoundingClientRect(), r = el.getBoundingClientRect();
    return {x: r.left - b.left + r.width / 2, y: r.top - b.top + r.height / 2};
  }
  function burst(el, n = 7) {
    if (reducedMotion) return; const {x, y} = cellCenter(el), fx = $('fx');
    for (let i = 0; i < n; i++) {
      const s = document.createElement('i'), a = Math.random() * Math.PI * 2, d = STEP * (.5 + Math.random() * .7);
      s.className = 'spark'; s.style.left = x + 'px'; s.style.top = y + 'px';
      s.style.setProperty('--dx', Math.cos(a) * d + 'px'); s.style.setProperty('--dy', Math.sin(a) * d + 'px');
      fx.append(s); setTimeout(() => s.remove(), 700);
    }
  }
  function muzzleFlash(el) {
    if (reducedMotion) return; const {x, y} = cellCenter(el), f = document.createElement('i'); f.className = 'muzzle'; f.style.left = x + 'px'; f.style.top = y + 'px';
    $('fx').append(f); setTimeout(() => f.remove(), 500);
  }
  function shockwave() {
    if (reducedMotion) return; const s = document.createElement('i'); s.className = 'shock'; $('fx').append(s); setTimeout(() => s.remove(), 900);
  }
  function multPop(x) {
    if (x < 2 || reducedMotion) return; const el = document.createElement('div'); el.className = 'mult-pop'; el.textContent = '×' + x;
    $('fx').append(el); setTimeout(() => el.remove(), 1000); shockwave();
  }
  function coinFountain(units) {
    if (reducedMotion) return; const n = Math.min(30, 4 + Math.round(units * 1.4)), fx = $('fx'), pb = $('board').getBoundingClientRect(), pr = $('plank').getBoundingClientRect();
    for (let i = 0; i < n; i++) {
      const c = document.createElement('i'); c.className = 'fcoin'; c.style.left = (pr.left + pr.width * (.2 + Math.random() * .6) - pb.left) + 'px'; c.style.top = (pr.top - pb.top) + 'px';
      c.style.setProperty('--dx', (Math.random() - .5) * STEP * 3 + 'px'); c.style.setProperty('--up', -(STEP * (1.6 + Math.random() * 3.4)) + 'px');
      c.style.setProperty('--dur', (.9 + Math.random() * .7) + 's'); c.style.animationDelay = Math.random() * .25 + 's'; fx.append(c); setTimeout(() => c.remove(), 2000);
    }
  }
  function shake() { const b = $('board'); b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake'); }
  function flash(kind = 'gold') { const v = $('vignette'); v.className = 'vignette'; void v.offsetWidth; v.className = 'vignette flash ' + kind; }

  /* ---------- spin presentation ---------- */
  async function animateLanding(result) {
    const reels = [...$('reels').children];
    reels.forEach((r, i) => startSpinning(r, CONFIG.reelHeights[i])); curGrid = null;
    $('spin').classList.add('busy'); sfx('spin');
    let landed = 0;
    await wait(turbo ? 280 : 520);
    for (let i = 0; i < reels.length; i++) {
      landReel(reels[i], result.initial[i]); sfx('stop', i);
      const hits = result.initial[i].filter(c => c.id === 'scatter').length;
      if (hits) {
        landed += hits; sfx('scatter', landed - 1);
        result.initial[i].forEach((c, r) => { if (c.id === 'scatter') cellAt(i, r).classList.add('scatter-hit'); });
      }
      const next = reels[i + 1];
      if (next && landed >= 2 && landed < 3 && !fast) {         // scatter anticipation: slow the remaining reels and light them up
        reels.slice(i + 1).forEach(r => r.classList.add('anticipate')); sfx('riser'); setPlank(`ONE MORE ${SC} !`, {instant: true});
        await wait(i >= 3 ? 820 : 600);
      } else if (next) await wait(turbo ? 55 : 125);
    }
    reels.forEach(r => r.classList.remove('anticipate'));
    curGrid = result.initial; $('spin').classList.remove('busy'); await wait(260);
  }
  function markWins(cells) {
    const set = new Set(cells.map(c => `${c.col}:${c.row}`)); $('reels').classList.add('has-win');
    set.forEach(k => { const [c, r] = k.split(':').map(Number); cellAt(c, r).classList.add('win'); });
    return set;
  }
  async function vanish(cascade) {
    const grid = cascade.grid; let wilds = 0;
    const anims = cascade.cells.map(({col, row}) => {
      const el = cellAt(col, row), cell = grid[col][row];
      el.classList.remove('win');
      if (cell.gold) {                                         // gold frame -> Wild, stays on the reels
        wilds++; el.classList.add('morph'); el.classList.remove('gold'); el.innerHTML = Art.use('s-wild', 'sym'); burst(el, 8); muzzleFlash(el); return null;
      }
      burst(el, 7);
      return el.animate([{transform: 'scale(1)', opacity: 1}, {transform: 'scale(1.18)', opacity: 1, offset: .3}, {transform: 'scale(.1)', opacity: 0}],
        {duration: reducedMotion ? 1 : 300, fill: 'forwards', easing: 'ease-in'}).finished.catch(() => 0);
    });
    sfx('vanish'); if (wilds) { sfx('wild'); shake(); flash('gold'); }
    await Promise.all(anims.filter(Boolean)); await wait(wilds ? 560 : 120);
  }
  async function collapse(cascade) {
    const moved = new Map(cascade.moved.map(m => [m.uid, m])); $('reels').classList.remove('has-win');
    const after = cascade.after;
    after.forEach((cells, col) => {
      const strip = $('reels').children[col].firstElementChild; strip.replaceChildren();
      const incoming = cells.filter(c => c.incoming).length;
      cells.forEach((c, row) => {
        const el = makeCell(c, row); strip.append(el);
        let from = 0; if (c.incoming) from = -incoming * STEP; else { const m = moved.get(c.uid); if (m) from = (m.fromRow - m.toRow) * STEP; }
        if (!from || reducedMotion) return;
        const dur = 280 + Math.abs(from / STEP) * 55, over = STEP * .05;
        el.animate([{transform: `translateY(${from}px)`}, {transform: `translateY(${over}px)`, offset: .82}, {transform: 'translateY(0)'}],
          {duration: dur / (turbo ? 1.6 : 1), delay: col * 28 / (turbo ? 2 : 1), easing: 'cubic-bezier(.45,0,.75,.6)', fill: 'backwards'});
      });
    });
    curGrid = after; sfx('drop'); await wait(560);
  }

  /** Plays back a precomputed spin; returns cents won (rounded once, from the true unit total). */
  async function playResult(result, free) {
    let cum = 0, shown = 0;
    const base = free ? CONFIG.freeSpinMultiplier : CONFIG.startingMultiplier;
    setLadder(base); setWinChip(0);
    await animateLanding(result);
    if (result.scatters >= 3) { sfx('free'); flash('gold'); shockwave(); await wait(700); }
    let n = 0;
    for (const cas of result.cascades) {
      const keys = markWins(cas.cells); cum += cas.payout; const to = toCents(cum);
      setLadder(cas.multiplier); multPop(cas.multiplier); sfx('win', n); if (cas.multiplier >= 2) sfx('mult', LADDER.indexOf(cas.multiplier)); n++;
      if (cas.payout / 1 >= 3) { shake(); coinFountain(cas.payout); } else coinFountain(cas.payout);
      await Promise.all([countTo(shown, to, 520, v => { setWinChip(v); setWinPlank(v, cum); }), wait(800)]); shown = to;
      await vanish(cas); await collapse(cas);
      setLadder(Math.min(CONFIG.maxMultiplier, cas.multiplier * 2), true);
    }
    const final = toCents(result.total); if (final !== shown) { setWinChip(final); setWinPlank(final, result.total); }
    return final;
  }
  const setWinPlank = (c, units) => { if (c > 0) setPlank(`WIN ${money(c)}`, {win: true, big: units >= CONFIG.bigWin.big, instant: true}); };

  /* ---------- controls state ---------- */
  function setControls() {
    const free = mode === 'free', auto = autoLeft > 0;
    $('spin').disabled = bonusPending || (busy && !auto && free); $('spin').classList.toggle('auto-on', auto); $('spinCount').textContent = auto ? autoLeft : '';
    $('spin').setAttribute('aria-label', auto ? 'Stop autoplay' : 'Spin');
    document.querySelectorAll('[data-bet-step]').forEach(b => { b.disabled = busy || free || bonusPending; });
    $('featureBuy').disabled = busy || free || bonusPending; $('autoBtn').disabled = (busy && !auto) || free;
  }
  function changeBet(d) {
    if (busy) return; betIndex = Math.max(0, Math.min(CONFIG.betCents.length - 1, betIndex + d)); $('bet').textContent = money(stakeCents()); sfx('click');
  }
  function toggleTurbo() {
    turbo = !turbo; $('turboBtn').setAttribute('aria-pressed', String(turbo)); $('turboLabel').textContent = turbo ? 'ON' : 'OFF'; sfx('click');
  }
  function stopAuto() { autoLeft = 0; if ($('spinCount')) setControls(); }

  /* ---------- base game ---------- */
  async function spinBase() {
    if (busy || bonusPending || mode !== 'base') return;
    const stake = stakeCents();
    if (state.balance < stake) { toast('Not enough play credits for that bet.'); sfx('error'); stopAuto(); return; }
    busy = true; fast = false; lastWinCents = 0; clearInterval(idleTimer); setControls();
    setPlank(IDLE[idleIndex % IDLE.length](), {instant: true});
    const before = state.balance; let charged = false;
    try {
      const result = Engine.resolveSpin({profile: 'base'});
      setBalance(state.balance - stake); save('bet', stake); charged = true;
      const won = await playResult(result, false); lastWinCents = won;
      if (won > 0) { setBalance(state.balance + won); save('win', won); }
      if (result.awarded) {
        freeLeft = result.awarded; roundUnits = result.total; freeTotalCents = 0; buyMode = false; bonusPending = true; stopAuto();
        setPlank('FREE SPINS WON!', {instant: true}); await wait(1100); showBonusIntro();
      } else if (result.total >= CONFIG.bigWin.big) {
        await showWinOverlay({cents: won, units: result.total, total: false});
      } else if (won > 0) await wait(250);
      if (!bonusPending) setPlank(won ? `TOTAL WIN ${money(won)}` : IDLE[0](), {instant: true});
    } catch (err) {
      console.error('Spin error', err);
      if (charged) { setBalance(before); save('spin-refund', stake); }
      toast('Spin could not complete. Your balance has been restored.'); stopAuto();
    } finally {
      busy = false; setControls(); $('spin').classList.remove('busy');
      if (!bonusPending) {
        startIdleTimer();
        if (spaceHeld && autoLeft === 0 && mode === 'base' && $('game').classList.contains('active')) setTimeout(() => { if (spaceHeld) spinBase(); }, 140);
      }
    }
  }
  function autoShouldStop() {
    const bal = state.balance;
    if (autoLoss && autoBase - bal >= autoLoss * 100) return 'Autoplay stopped: loss limit reached.';
    if (autoGain && bal - autoBase >= autoGain * 100) return 'Autoplay stopped: profit target reached.';
    if (autoSingle && lastWinCents >= autoSingle * 100) return 'Autoplay stopped: a single win exceeded your limit.';
    return '';
  }
  async function autoLoop() {
    while (autoLeft > 0 && mode === 'base' && !bonusPending) {
      autoLeft--; setControls(); await spinBase(); if (autoLeft <= 0 || bonusPending) break;
      const why = autoShouldStop(); if (why) { stopAuto(); toast(why); break; }
      await wait(450);
    }
    setControls();
  }
  function onSpinPress() {
    sfx('click');
    if (busy) { if (autoLeft > 0) { stopAuto(); toast('Autoplay stopped.'); } fast = true; return; }   // tap during a spin = stop the reels / skip ahead
    if (autoLeft > 0) { stopAuto(); return; }
    spinBase();
  }
  function startAuto(n) {
    $('autoModal').classList.add('hidden'); if (busy || bonusPending || mode !== 'base') return;
    if (state.balance < stakeCents()) { toast('Not enough play credits for that bet.'); return; }
    const num = id => Math.max(0, parseFloat($(id).value) || 0);
    autoLoss = num('autoLoss'); autoGain = num('autoGain'); autoSingle = num('autoSingle'); autoBase = state.balance;
    autoLeft = n; setControls(); autoLoop();
  }

  /* ---------- feature / free spins ---------- */
  function showBonusIntro() { $('bonusCount').textContent = freeLeft; $('bonusModal').classList.remove('hidden'); flash('gold'); sfx('free'); setControls(); }
  function openFeatureBuy() {
    if (busy || mode !== 'base' || bonusPending) return;
    $('featureCost').textContent = money(stakeCents() * CONFIG.featureBuyBetMultiple); $('featureModal').classList.remove('hidden'); sfx('click');
  }
  function buyFeature() {
    if (busy || mode !== 'base' || bonusPending) return;
    const cost = stakeCents() * CONFIG.featureBuyBetMultiple;
    if (state.balance < cost) { toast(`Feature Buy costs ₱${money(cost)}; your balance is too low.`); sfx('error'); return; }
    $('featureModal').classList.add('hidden'); stopAuto();
    setBalance(state.balance - cost); save('feature-buy', cost);
    freeLeft = CONFIG.freeSpinsAwarded; roundUnits = 0; freeTotalCents = 0; buyMode = true; bonusPending = true; showBonusIntro();
  }
  function setFreePanel() {
    const last = freeLeft === 1; $('freePanel').classList.toggle('last', last);
    $('freeLabel').innerHTML = last ? 'LAST FREE SPIN' : 'REMAINING<br>FREE SPINS';
    const b = $('freeLeft'); b.textContent = freeLeft; b.classList.remove('tick'); void b.offsetWidth; b.classList.add('tick');
  }
  async function startBonus() {
    if (!bonusPending) return;
    $('bonusModal').classList.add('hidden'); bonusPending = false; busy = true; mode = 'free'; fast = false; sfx('click');
    $('stage').dataset.mode = 'free'; setLadder(CONFIG.freeSpinMultiplier); clearInterval(idleTimer); setControls(); setMusic('free');
    requestAnimationFrame(measure);
    const stake = stakeCents(), cap = CONFIG.maxWinBetMultiple, profile = buyMode ? 'buy' : 'free'; let maxed = false;
    try {
      await rawWait(900);
      while (freeLeft > 0 && !maxed) {
        setFreePanel(); setPlank('MULTIPLIER DOUBLES AFTER EVERY WIN!', {instant: true}); fast = false; await wait(450);
        const res = Engine.resolveSpin({profile, capLeft: Math.max(0, cap - roundUnits)});
        const won = await playResult(res, true);
        if (won > 0) { setBalance(state.balance + won); save('win', won); freeTotalCents += won; }
        roundUnits += res.total; maxed = roundUnits >= cap;
        if (res.awarded && !maxed) { freeLeft += res.awarded; setPlank(`+${res.awarded} FREE SPINS!`, {instant: true}); flash('gold'); setFreePanel(); await wait(1000); }
        freeLeft--; await wait(520);
      }
      freeLeft = 0; setFreePanel();
      await showWinOverlay({cents: freeTotalCents, units: freeTotalCents / stake, total: true, maxed});
    } catch (err) {
      console.error('Free spins error', err); toast('Free spins ended unexpectedly. Your balance is safe.');
    } finally {
      freeLeft = 0; mode = 'base'; busy = false; fast = false; buyMode = false; $('stage').dataset.mode = 'base'; setLadder(1); setWinChip(freeTotalCents);
      requestAnimationFrame(measure); setControls(); $('freePanel').classList.remove('last'); setMusic('base');
      setPlank(`TOTAL WIN ${money(freeTotalCents)}`, {instant: true}); setTimeout(() => { if (!busy) startIdle(); }, 3500);
    }
  }

  /* ---------- big win / total win overlay ---------- */
  function tierFor(units, maxed) {
    const t = CONFIG.bigWin;
    if (maxed) return {name: 'MAX WIN', cls: 't-max', stars: 3};
    if (units >= t.super) return {name: 'SUPER MEGA WIN', cls: 't-super', stars: 3};
    if (units >= t.mega) return {name: 'MEGA WIN', cls: 't-mega', stars: 2};
    if (units >= t.big) return {name: 'BIG WIN', cls: 't-big', stars: 1};
    return null;
  }
  function showWinOverlay({cents, units, total = false, maxed = false}) {
    return new Promise(resolve => {
      const tier = tierFor(units, maxed), card = $('winCard');
      card.className = 'win-card ' + (tier ? tier.cls : 't-total') + (total ? ' is-total' : '');
      $('winTitle').textContent = total ? 'TOTAL WIN' : tier.name; $('winStars').textContent = tier ? '★'.repeat(tier.stars) : '';
      $('winMult').textContent = total && tier ? tier.name : (units >= 1 ? `${units >= 100 ? Math.round(units) : units.toFixed(1)}× YOUR BET` : '');
      $('winAmount').textContent = '0.00'; $('winCollect').textContent = 'COLLECT';
      $('winModal').classList.remove('hidden'); $('winCollect').focus({preventScroll: true}); duckMusic(true); flash('gold');
      const rain = $('coinRain'); rain.replaceChildren();
      if (!reducedMotion) for (let i = 0; i < (tier ? 46 : 26); i++) {
        const c = document.createElement('i'); c.className = 'coin'; c.style.left = Math.random() * 100 + '%'; const sz = 14 + Math.random() * 18; c.style.width = c.style.height = sz + 'px';
        c.style.animationDuration = (1.5 + Math.random() * 1.8) + 's'; c.style.animationDelay = Math.random() * 1.8 + 's'; rain.append(c);
      }
      sfx('big'); let finished = false, auto = 0;
      const finish = () => {
        if (finished) return; finished = true; cancelAnimationFrame(countRaf); $('winAmount').textContent = money(cents); card.classList.add('done'); sfx('collect');
        if (autoLeft > 0 && !total) auto = setTimeout(() => winResolve && winResolve(), 1800);
      };
      winResolve = () => { clearTimeout(auto); $('winModal').classList.add('hidden'); duckMusic(false); winResolve = null; resolve(); };
      card.onclick = e => { if (!finished && e.target.id !== 'winCollect') finish(); };
      const ms = Math.min(5200, 1600 + Math.log10(Math.max(1, units)) * 1300);
      countTo(0, cents, ms, v => { $('winAmount').textContent = money(v); }).then(finish);
    });
  }

  /* ---------- splash ---------- */
  function showSplash() {
    if (splashDone) return; splashDone = true; const sp = $('splash'); sp.classList.remove('hidden');
    const hide = () => { sp.classList.add('out'); setTimeout(() => sp.classList.add('hidden'), 600); sp.onclick = null; };
    sp.onclick = hide; setTimeout(hide, 2800);
  }

  /* ---------- paytable / menus ---------- */
  function fmtPay(v) { return v >= 1 ? v.toFixed(2) : v >= .1 ? v.toFixed(2) : v.toFixed(3); }
  function buildPaytable() {
    const rows = [...CONFIG.symbols].sort((a, b) => b.pays[3] - a.pays[3]);
    const item = (id, name, pays, note) => `<div class="pay-item">${Art.use('s-' + id, 'sym').replace('class="sym"', 'class="pay-sym" style="position:static"')}<dl><h3>${name}</h3>${pays ? [6, 5, 4, 3].map(n => `<dt>${n}×</dt><dd>${fmtPay(pays[n] * CONFIG.payScale)}</dd>`).join('') : `<dt style="grid-column:1/-1;font-weight:500">${note}</dt>`}</dl></div>`;
    $('payGrid').innerHTML = [item('wild', 'Wild', null, 'Substitutes for all symbols except Scatter'), item('scatter', 'Scatter', null, '3+ anywhere trigger Free Spins'), ...rows.map(s => item(s.id, s.name, s.pays))].join('');
    $('autoGrid').innerHTML = [10, 25, 50, 100, 250, 500].map(n => `<button data-auto="${n}">${n}</button>`).join('');
  }
  function openBet() {
    if (busy || mode !== 'base') return; const grid = $('betGrid');
    grid.innerHTML = CONFIG.betCents.map((c, i) => `<button data-bet-index="${i}" class="${i === betIndex ? 'sel' : ''}">${money(c)}</button>`).join('');
    $('betModal').classList.remove('hidden'); sfx('click');
  }
  function setBetIndex(i) { betIndex = i; $('bet').textContent = money(stakeCents()); $('betModal').classList.add('hidden'); sfx('click'); }
  const HIST = {bet: ['BET', -1], win: ['WIN', 1], 'feature-buy': ['FEATURE BUY', -1], deposit: ['DEPOSIT', 1], withdraw: ['WITHDRAW', -1], 'spin-refund': ['REFUND', 1]};
  function openHistory() {
    const rows = [...state.history].reverse().map(h => { const [label, sign] = HIST[h.action] || [h.action.toUpperCase(), 1]; const t = new Date(h.at);
      return `<li class="${sign > 0 ? 'plus' : 'minus'}"><span>${isNaN(t) ? '' : t.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'})}</span><b>${label}</b><em>${sign > 0 ? '+' : '−'}${money(h.amount)}</em></li>`; }).join('');
    $('historyList').innerHTML = rows || '<li class="empty">No games played yet.</li>'; closeAll(); $('historyModal').classList.remove('hidden'); sfx('click');
  }
  const closeAll = () => ['featureModal', 'autoModal', 'payModal', 'rulesModal', 'historyModal', 'menuModal', 'betModal'].forEach(id => $(id).classList.add('hidden'));
  const openModal = id => { closeAll(); $(id).classList.remove('hidden'); sfx('click'); };

  /* ---------- wallet ---------- */
  function walletMode(which) {
    $('depositTab').classList.toggle('selected', which === 'deposit'); $('withdrawTab').classList.toggle('selected', which === 'withdraw');
    $('denoms').style.display = which === 'deposit' ? 'grid' : 'none'; $('withdrawForm').style.display = which === 'withdraw' ? 'flex' : 'none';
    $('walletNote').textContent = which === 'deposit' ? 'Choose play credits to add to your local balance.' : 'Withdraw simulated play credits from your local balance.';
  }
  function deposit(amount, bonus) {
    const credit = (amount + bonus) * 100;
    if (!Number.isSafeInteger(credit) || credit <= 0 || state.balance > Number.MAX_SAFE_INTEGER - credit) { toast('Invalid deposit amount.'); return; }
    setBalance(state.balance + credit); save('deposit', credit); sfx('collect'); toast(`Added ₱${pesos(amount + bonus)} play credits including ₱${pesos(bonus)} voucher.`);
  }
  function withdraw() {
    const input = $('withdrawAmount'), cents = Math.round(parseFloat(input.value) * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) { toast('Enter an amount greater than zero.'); return; }
    if (cents > state.balance) { toast('Withdrawal exceeds your play balance.'); return; }
    setBalance(state.balance - cents); save('withdraw', cents); input.value = ''; toast(`₱${money(cents)} play credits withdrawn.`);
  }

  /* ---------- init ---------- */
  function openGame() {
    show('game'); if (!curGrid && !busy) buildReels(Engine.makeGrid('base')); setLadder(mode === 'free' ? CONFIG.freeSpinMultiplier : 1); setControls();
    audio(); setMusic(mode === 'free' ? 'free' : 'base'); showSplash();
    if (!busy && !bonusPending) startIdle();
  }
  const anyModalOpen = () => [...document.querySelectorAll('.modal')].some(m => !m.classList.contains('hidden'));
  function init() {
    state = loadState(); setBalance(state.balance); $('bet').textContent = money(stakeCents()); setWinChip(0);
    buildLadder(); buildReels(Engine.makeGrid('base')); buildPaytable(); setControls(); updateSoundButtons();
    CONFIG.denominations.forEach(item => {
      const b = document.createElement('button'); b.className = `denom${item.bonus ? '' : ' no-bonus'}`; b.dataset.value = item.amount;
      b.innerHTML = `${item.bonus ? `<b>+₱${pesos(item.bonus)} Voucher</b>` : ''}₱${pesos(item.amount)}`;
      b.addEventListener('click', () => deposit(item.amount, item.bonus)); $('denoms').append(b);
    });
    new ResizeObserver(measure).observe($('stage'));
    $('board').addEventListener('pointerdown', () => { if (busy) fast = true; });
    const actions = {
      'open-game': openGame, 'open-wallet': () => show('wallet'), spin: onSpinPress, 'buy-feature': openFeatureBuy,
      'confirm-feature': buyFeature, 'cancel-feature': () => $('featureModal').classList.add('hidden'), 'toggle-sound': toggleSound,
      'toggle-turbo': toggleTurbo, 'start-bonus': startBonus, withdraw, 'open-auto': () => { if (!busy) openModal('autoModal'); },
      'open-pay': () => openModal('payModal'), 'open-rules': () => openModal('rulesModal'), 'open-history': openHistory, 'open-menu': () => openModal('menuModal'),
      'open-bet': openBet, 'bet-max': () => setBetIndex(CONFIG.betCents.length - 1), 'toggle-sfx': toggleSfx, 'toggle-music': toggleMusic, 'close-modal': closeAll,
      'collect-win': () => { sfx('collect'); winResolve && winResolve(); }
    };
    document.addEventListener('click', e => {
      const a = e.target.closest('[data-action],[data-bet-step],[data-show],[data-wallet-mode],[data-auto],[data-bet-index]'); if (!a) return;
      if (a.dataset.betIndex) return setBetIndex(Number(a.dataset.betIndex));
      if (a.dataset.auto) return startAuto(Number(a.dataset.auto));
      if (a.dataset.action) { if (a.dataset.action === 'spin' || a.dataset.action === 'open-game') audio(); return actions[a.dataset.action] && actions[a.dataset.action](); }
      if (a.dataset.betStep) return changeBet(Number(a.dataset.betStep));
      if (a.dataset.show) return show(a.dataset.show);
      if (a.dataset.walletMode) return walletMode(a.dataset.walletMode);
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') closeAll();
      const active = $('game').classList.contains('active'), tag = document.activeElement && document.activeElement.tagName;
      if (e.code === 'Space' && active && !anyModalOpen() && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(tag)) {
        e.preventDefault(); if (e.repeat) { spaceHeld = true; return; }
        spaceHeld = true; if (mode === 'base') onSpinPress();
      } else if (e.code === 'Enter' && active && !anyModalOpen() && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(tag)) { e.preventDefault(); if (mode === 'base') onSpinPress(); }
    });
    document.addEventListener('keyup', e => { if (e.code === 'Space') spaceHeld = false; });
    document.addEventListener('visibilitychange', () => { if (!ctx) return; if (document.hidden && ctx.state === 'running') ctx.suspend(); else if (!document.hidden && ctx.state === 'suspended') ctx.resume(); });
  }
  init();
  return {Engine, CONFIG, state: () => state};
}

/* ========================== SIMULATOR (node game.js 1000000) ========================== */
function runSimulation(N = 1e6, seed = 12345) {
  let a = seed >>> 0;
  Engine.setRandom(() => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; });
  const cap = CONFIG.maxWinBetMultiple;
  const playFree = (spins, pre, profile) => {
    let left = spins, win = 0, played = 0;
    while (left > 0 && pre + win < cap && played < 400) {
      const r = Engine.resolveSpin({profile, capLeft: cap - pre - win}); win += r.total; left--; played++; if (r.awarded) left += r.awarded;
    }
    return win;
  };
  let base = 0, fs = 0, hits = 0, trig = 0, big = 0, mega = 0, sup = 0;
  for (let i = 0; i < N; i++) {
    const r = Engine.resolveSpin({profile: 'base'}); base += r.total; if (r.total > 0) hits++;
    let t = r.total; if (r.awarded) { trig++; const w = playFree(r.awarded, r.total, 'free'); fs += w; t += w; }
    if (t >= CONFIG.bigWin.super) sup++; else if (t >= CONFIG.bigWin.mega) mega++; else if (t >= CONFIG.bigWin.big) big++;
  }
  const M = Math.max(1, Math.floor(N / 8)); let fb = 0; for (let i = 0; i < M; i++) fb += playFree(CONFIG.freeSpinsAwarded, 0, 'buy');
  const f = (x, d = 2) => +x.toFixed(d), one = n => (n ? Math.round(N / n) : null);
  const out = {spins: N, RTP_pct: f((base + fs) / N * 100), mainGameRTP_pct: f(base / N * 100), freeSpinsRTP_pct: f(fs / N * 100), hitRate_pct: f(hits / N * 100),
    freeSpinsTrigger_pct: f(trig / N * 100, 3), featureBuyRTP_pct: f(fb / M / CONFIG.featureBuyBetMultiple * 100, 1), bigWin_oneIn: one(big), megaWin_oneIn: one(mega), superMegaWin_oneIn: one(sup)};
  console.log(JSON.stringify(out, null, 2)); return out;
}

/* ========================== BOOT ========================== */
if (typeof document !== 'undefined') bootGame();
else if (typeof module !== 'undefined') { module.exports = {CONFIG, Engine, runSimulation}; if (require.main === module) runSimulation(+process.argv[2] || 1e6, +process.argv[3] || 12345); }
