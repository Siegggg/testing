/*
 * Wild Bounty Showdown — local play-credit slot (6 reels, 3-4-5-5-4-3, 3,600 ways, cascades, gold frames, free spins).
 * Files: gamblingproject.html + game.css + game.js. No network, no image assets: all art is inline SVG built in Art below.
 *
 * Sections:  CONFIG + ENGINE (pure logic, also runs in Node)  ·  ART (SVG symbols)  ·  UI (DOM, animation, audio)  ·  SIMULATOR.
 * Save format (localStorage "wildBountyLocalSave"): {version: 2, balance: integer CENTAVOS, history: [{at, action, amount}]}.
 *   Version 1 saves (whole pesos) are migrated automatically.
 * Odds: official reel strips are not public, so symbol weights are tuned estimates.
 *   Run `node game.js 2000000` to measure RTP / hit rate / free-spin frequency of whatever CONFIG currently says.
 */
/* ========================== ENGINE (pure logic, no DOM) ========================== */
const CONFIG = {
  storageKey: 'wildBountyLocalSave', saveVersion: 2, startingBalance: 200,
  reelHeights: [3, 4, 5, 5, 4, 3],                       // 3,600 ways at full height
  bets: [1, 2, 3, 5, 8, 10, 20, 50, 100], initialBetIndex: 0,
  featureBuyBetMultiple: 75,
  startingMultiplier: 1, freeSpinMultiplier: 8, maxMultiplier: 1024,
  payScale: 0.0189,                                        // paytable units are x0.05 of the bet (matches reference wins like 0.35 on a 1.00 bet)
  maxWinBetMultiple: 5000, freeSpinsAwarded: 10, extraSpinsPerScatter: 2,
  maxCascades: 40,
  scatterUsesMultiplier: false,                          // scatter pays flat bet multiples
  bigWin: {big: 20, mega: 50, super: 100},               // win/bet thresholds for celebration tiers
  // Tuned by Monte-Carlo (8M+ spins): ~96% RTP, ~47% hit rate, free spins ~1 in 243 spins, buy ~93%.
  // Official reel strips are not public, so these weights are estimates; re-run the simulator after editing.
  base: {goldFrameChance: 0.07, scatterWeight: 1.25},
  free: {goldFrameChance: 0.13, scatterWeight: 2.2},
  symbols: [
    {id: 'bandit',   name: 'Bandit',       weight: 8,  pays: {3: 10, 4: 20, 5: 30, 6: 50}},
    {id: 'hat',      name: 'Cowboy Hat',   weight: 10, pays: {3: 5,  4: 10, 5: 15, 6: 20}},
    {id: 'revolver', name: 'Revolver',     weight: 9,  pays: {3: 8,  4: 15, 5: 20, 6: 30}},
    {id: 'flask',    name: 'Whiskey Flask',weight: 10, pays: {3: 5,  4: 10, 5: 15, 6: 20}},
    {id: 'a',        name: 'A',            weight: 13, pays: {3: 2,  4: 4,  5: 6,  6: 10}},
    {id: 'k',        name: 'K',            weight: 13, pays: {3: 2,  4: 4,  5: 6,  6: 10}},
    {id: 'q',        name: 'Q',            weight: 14, pays: {3: 1,  4: 2,  5: 3,  6: 5}},
    {id: 'j',        name: 'J',            weight: 14, pays: {3: 1,  4: 2,  5: 3,  6: 5}}
  ],
  wild:    {id: 'wild',    name: 'Wild',    pays: {3: 10, 4: 20, 5: 30, 6: 50}},
  scatter: {id: 'scatter', name: 'Scatter', pays: {3: 8, 4: 15, 5: 20, 6: 30}},
  denominations: [
    {amount: 10, bonus: 0}, {amount: 50, bonus: 2}, {amount: 100, bonus: 5}, {amount: 200, bonus: 10},
    {amount: 500, bonus: 25}, {amount: 1000, bonus: 50}, {amount: 2000, bonus: 300},
    {amount: 5000, bonus: 1225}, {amount: 10000, bonus: 1500}, {amount: 50000, bonus: 1500}
  ]
};

const Engine = (() => {
  let uid = 0, rand = Math.random;
  const setRandom = fn => { rand = fn; };
  const bySymbol = Object.fromEntries([...CONFIG.symbols, CONFIG.wild, CONFIG.scatter].map(s => [s.id, s]));

  function randomCell(col, free) {
    const mode = free ? CONFIG.free : CONFIG.base;
    const total = CONFIG.symbols.reduce((s, x) => s + x.weight, 0) + mode.scatterWeight;
    let roll = rand() * total, pick = CONFIG.scatter;
    for (const s of CONFIG.symbols) { roll -= s.weight; if (roll < 0) { pick = s; break; } }
    const gold = pick !== CONFIG.scatter && (col === 2 || col === 3) && rand() < mode.goldFrameChance;
    return {uid: ++uid, id: pick.id, name: pick.name, gold};
  }
  const makeGrid = free => CONFIG.reelHeights.map((h, col) => Array.from({length: h}, () => randomCell(col, free)));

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
  function collapse(grid, cells, free) {
    const gone = new Set(cells.map(c => `${c.col}:${c.row}`));
    const moved = [];                                     // for animation: {uid, fromRow, toRow, col}
    const next = grid.map((reel, col) => {
      const kept = [];
      reel.forEach((cell, row) => {
        if (!gone.has(`${col}:${row}`)) kept.push({cell, row});
        else if (cell.gold) kept.push({cell: {uid: ++uid, id: 'wild', name: 'Wild', gold: false, born: true}, row});
      });
      const incoming = reel.length - kept.length;
      const fresh = Array.from({length: incoming}, () => ({...randomCell(col, free), incoming: true}));
      const out = [...fresh.map(cell => ({cell, row: -1})), ...kept];
      out.forEach((o, i) => { if (!o.cell.incoming) moved.push({uid: o.cell.uid, fromRow: o.row, toRow: i, col}); });
      return out.map(o => o.cell);
    });
    return {grid: next, moved};
  }

  /** Resolve one complete spin into a replayable list of steps. Amounts are in multiples of the bet. */
  function resolveSpin({free = false, startMultiplier, capLeft = CONFIG.maxWinBetMultiple} = {}) {
    let multiplier = startMultiplier || (free ? CONFIG.freeSpinMultiplier : CONFIG.startingMultiplier);
    const cap = capLeft;
    const initial = makeGrid(free);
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
      const {grid: after, moved} = collapse(grid, cells, free);
      cascades.push({grid, wins, cells, multiplier, payout, after, moved,
        framed: cells.filter(c => grid[c.col][c.row].gold).length});
      grid = after;
      multiplier = Math.min(CONFIG.maxMultiplier, multiplier * 2);
    }
    return {free, initial, scatters, scatterWin, awarded, cascades, total, finalMultiplier: multiplier, capped: total >= cap};
  }
  return {resolveSpin, makeGrid, findWays, collapse, scatterCount, scatterPay, setRandom, bySymbol};
})();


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
      <path d="M22 44C14 70 20 94 40 98H60C80 94 86 70 78 44Z" fill="url(#gHair)" stroke="#220c07" stroke-width="2" stroke-linejoin="round"/>
      <path d="M26 86C32 74 68 74 74 86L76 100H24Z" fill="url(#gVest)" stroke="#2b1346" stroke-width="2" stroke-linejoin="round"/>
      <path d="M50 76L42 100M50 76L58 100" stroke="#2b1346" stroke-opacity=".6" stroke-width="1.6"/>
      <ellipse cx="50" cy="53" rx="17" ry="20" fill="url(#gSkin)" stroke="#8a4a30" stroke-width="2"/>
      <path d="M33 46C38 40 48 38 56 38C62 38 66 42 67 48C62 44 54 43 46 45C40 47 36 50 33 56Z" fill="url(#gHair)"/>
      <path d="M38 54Q42 51.5 46 54M54 54Q58 51.5 62 54" fill="none" stroke="#2a140c" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="42" cy="55.5" r="1.7" fill="#2a140c"/><circle cx="58" cy="55.5" r="1.7" fill="#2a140c"/>
      <path d="M44 66Q50 70.5 56 66Q50 68 44 66Z" fill="#c92d46" stroke="#8b1630" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M12 40C26 28 74 28 88 40C82 49 18 49 12 40Z" fill="url(#gWhiteHat)" stroke="#8c7d63" stroke-width="2" stroke-linejoin="round"/>
      <path d="M30 38C28 12 72 12 70 38Z" fill="url(#gWhiteHat)" stroke="#8c7d63" stroke-width="2" stroke-linejoin="round"/>
      <path d="M30.5 34H69.5" stroke="#b58a46" stroke-width="3.4"/>
      ${star(50, 26, 7.5, 'url(#gFrame)', '#6b3a13')}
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
  let state, betIndex = CONFIG.initialBetIndex;
  let busy = false, mode = 'base', turbo = false, fast = false, bonusPending = false;
  let freeLeft = 0, freeTotalCents = 0, roundUnits = 0, autoLeft = 0, idleTimer = 0, idleIndex = 0;
  let soundOn = true, ctx = null, master = null, STEP = 60, countRaf = 0, toastTimer = 0, winResolve = null;
  let curGrid = null;

  /* ---------- money ---------- */
  const money = c => (c / 100).toLocaleString('en-PH', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const pesos = n => n.toLocaleString('en-PH');
  const stakeCents = () => CONFIG.bets[betIndex] * 100;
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

  /* ---------- audio (synthesised; no files) ---------- */
  function audio() {
    if (!soundOn) return null;
    try {
      const A = window.AudioContext || window.webkitAudioContext; if (!A) return null;
      if (!ctx) {
        ctx = new A(); master = ctx.createGain(); master.gain.value = .85;
        const comp = ctx.createDynamicsCompressor(); master.connect(comp); comp.connect(ctx.destination);
      }
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    } catch (e) { return null; }
  }
  function noise(dur, f0, f1, vol, delay = 0, type = 'lowpass') {
    const c = audio(); if (!c) return; const t = c.currentTime + delay;
    const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = buf; f.type = type; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(80, f1), t + dur);
    g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(vol, t + .03); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + dur + .02);
  }
  function tone(freq, dur, delay = 0, vol = .04, pan = 0, shape = 'bell') {
    const c = audio(); if (!c) return; const t = c.currentTime + delay;
    const p = c.createStereoPanner ? c.createStereoPanner() : c.createGain(); if (p.pan) p.pan.setValueAtTime(pan, t); p.connect(master);
    (shape === 'bell' ? [[1, .68], [2.006, .23], [3.98, .09]] : [[1, 1]]).forEach(([r, lv], i) => {
      const o = c.createOscillator(), g = c.createGain(); o.type = shape === 'saw' ? 'sawtooth' : 'sine';
      o.frequency.setValueAtTime(freq * r, t); if (i) o.detune.setValueAtTime(i === 1 ? 3 : -5, t);
      g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(vol * lv, t + .012); g.gain.exponentialRampToValueAtTime(.0001, t + dur * (i ? .66 : 1));
      o.connect(g); g.connect(p); o.start(t); o.stop(t + dur + .03);
    });
  }
  const thud = (d = 0, v = .05) => { tone(96, .2, d, v, 0, 'sine'); noise(.14, 1500, 240, v * .55, d, 'bandpass'); };
  function sfx(kind, n = 0) {
    if (kind === 'spin') { noise(.7, 2600, 300, .022); tone(78, .6, 0, .016, 0, 'sine'); }
    else if (kind === 'stop') thud(0, .05);
    else if (kind === 'click') tone(660, .07, 0, .03, 0, 'sine');
    else if (kind === 'scatter') { tone(880, .5, 0, .04); tone(1318.5, .6, .06, .03); }
    else if (kind === 'riser') noise(.8, 400, 5200, .035, 0, 'bandpass');
    else if (kind === 'win') { const base = [523.25, 587.33, 659.25, 783.99, 880, 1046.5][Math.min(n, 5)]; [1, 1.25, 1.5, 2].forEach((m, i) => tone(base * m, .6, i * .09, .032, (i - 1.5) * .12)); }
    else if (kind === 'vanish') { noise(.25, 3500, 700, .02, 0, 'highpass'); }
    else if (kind === 'drop') { noise(.3, 1800, 350, .02); thud(.07, .035); tone(392, .3, .08, .02, -.18); tone(587.33, .4, .15, .016, .18); }
    else if (kind === 'wild') { noise(.5, 600, 4800, .03); [659.25, 880, 1174.7].forEach((h, i) => tone(h, .8, i * .08, .035)); }
    else if (kind === 'free') { noise(.7, 500, 4200, .025); [392, 493.88, 587.33, 783.99, 987.77].forEach((h, i) => tone(h, .95, i * .12, .038, (i - 2) * .12)); thud(.5); }
    else if (kind === 'big') { [392, 523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((h, i) => tone(h, 1.1, i * .13, .04, (i - 2.5) * .15)); noise(1, 800, 6000, .03, 0, 'bandpass'); }
    else if (kind === 'tick') tone(1760, .05, 0, .014, 0, 'sine');
  }
  function toggleSound() {
    soundOn = !soundOn; $('soundToggle').textContent = soundOn ? '🔊' : '🔇'; $('soundToggle').setAttribute('aria-pressed', String(soundOn)); if (soundOn) sfx('win');
  }

  /* ---------- small UI helpers ---------- */
  function toast(msg) {
    const el = $('toast'); el.textContent = msg; el.style.display = 'block'; clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3000);
  }
  function show(id) {
    document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
    const t = $(id); if (t) t.classList.add('active');
    if (id !== 'game') stopAuto(); else requestAnimationFrame(measure);
  }
  const SC = Art.use('s-scatter', 'ico'), WD = Art.use('s-wild', 'ico');
  const IDLE = [
    () => `3 OR MORE ${SC} TRIGGER 10 FREE SPINS`, () => 'MULTIPLIER DOUBLES AFTER EVERY WIN!',
    () => 'WIN UP TO 3600 WAYS!', () => `GET ${WD} WITH GOLD FRAMED SYMBOLS`
  ];
  function setPlank(html, {win = false, instant = false} = {}) {
    const el = $('plankText'), plank = $('plank'); plank.classList.toggle('win', win);
    if (instant) { el.innerHTML = html; return; }
    el.classList.add('swap'); setTimeout(() => { el.innerHTML = html; el.classList.remove('swap'); }, 120);
  }
  function startIdleTimer() {
    clearInterval(idleTimer);
    idleTimer = setInterval(() => { if (busy || bonusPending) return; idleIndex++; setPlank(IDLE[idleIndex % IDLE.length]()); }, 3600);
  }
  function startIdle() { setPlank(IDLE[idleIndex % IDLE.length](), {instant: true}); startIdleTimer(); }
  function countTo(from, to, ms, onUpdate) {
    cancelAnimationFrame(countRaf);
    if (reducedMotion || from === to || ms <= 0) { onUpdate(to); return Promise.resolve(); }
    return new Promise(res => {
      const t0 = performance.now(); let lastTick = 0;
      const step = now => {
        const k = Math.min(1, (now - t0) / (ms * speed())), e = 1 - Math.pow(1 - k, 3);
        onUpdate(Math.round(from + (to - from) * e));
        if (now - lastTick > 90 && k < 1) { sfx('tick'); lastTick = now; }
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
    $('stage').style.setProperty('--stepPx', STEP + 'px');
  }
  function makeCell(c, row) {
    const el = document.createElement('div');
    el.className = 'cell' + (c.gold ? ' gold' : ''); el.dataset.uid = c.uid; el.dataset.row = row;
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
      const s = document.createElement('i'), a = Math.random() * Math.PI * 2, d = STEP * (.5 + Math.random() * .6);
      s.className = 'spark'; s.style.left = x + 'px'; s.style.top = y + 'px';
      s.style.setProperty('--dx', Math.cos(a) * d + 'px'); s.style.setProperty('--dy', Math.sin(a) * d + 'px');
      fx.append(s); setTimeout(() => s.remove(), 700);
    }
  }
  function multPop(x) {
    if (x < 2 || reducedMotion) return; const el = document.createElement('div'); el.className = 'mult-pop'; el.textContent = '×' + x;
    $('fx').append(el); setTimeout(() => el.remove(), 1000);
  }
  function shake() { const b = $('board'); b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake'); }

  /* ---------- spin presentation ---------- */
  async function animateLanding(result) {
    const reels = [...$('reels').children];
    reels.forEach((r, i) => startSpinning(r, CONFIG.reelHeights[i])); curGrid = null;
    $('spin').classList.add('busy'); sfx('spin');
    let landed = 0;
    await wait(turbo ? 280 : 520);
    for (let i = 0; i < reels.length; i++) {
      landReel(reels[i], result.initial[i]); sfx('stop');
      const hits = result.initial[i].filter(c => c.id === 'scatter').length;
      if (hits) {
        landed += hits; sfx('scatter');
        result.initial[i].forEach((c, r) => { if (c.id === 'scatter') cellAt(i, r).classList.add('scatter-hit'); });
      }
      const next = reels[i + 1];
      if (next && landed >= 2 && !fast) {                        // scatter anticipation: slow the last reels and light them up
        next.classList.add('anticipate'); sfx('riser'); setPlank(`ONE MORE ${SC} !`, {instant: true});
        await wait(i >= 3 ? 760 : 520);
      } else if (next) await wait(turbo ? 55 : 125);
    }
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
        wilds++; el.classList.add('morph'); el.classList.remove('gold'); el.innerHTML = Art.use('s-wild', 'sym'); burst(el, 5); return null;
      }
      burst(el, 6);
      return el.animate([{transform: 'scale(1)', opacity: 1}, {transform: 'scale(1.18)', opacity: 1, offset: .3}, {transform: 'scale(.1)', opacity: 0}],
        {duration: reducedMotion ? 1 : 300, fill: 'forwards', easing: 'ease-in'}).finished.catch(() => 0);
    });
    sfx('vanish'); if (wilds) { sfx('wild'); shake(); }
    await Promise.all(anims.filter(Boolean)); await wait(wilds ? 520 : 120);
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
    if (result.scatters >= 3) {
      sfx('free'); await wait(500);
      if (result.scatterWin > 0) { cum += result.scatterWin; const to = toCents(cum); await countTo(shown, to, 500, v => { setWinChip(v); setWinPlank(v); }); shown = to; }
    }
    let n = 0;
    for (const cas of result.cascades) {
      const keys = markWins(cas.cells); cum += cas.payout; const to = toCents(cum);
      setLadder(cas.multiplier); multPop(cas.multiplier); sfx('win', n++);
      await Promise.all([countTo(shown, to, 520, v => { setWinChip(v); setWinPlank(v); }), wait(780)]); shown = to;
      await vanish(cas); await collapse(cas);
      setLadder(Math.min(CONFIG.maxMultiplier, cas.multiplier * 2), true);
    }
    const final = toCents(result.total); if (final !== shown) { setWinChip(final); setWinPlank(final); }
    return final;
  }
  const setWinPlank = c => { if (c > 0) setPlank(`WIN ${money(c)}`, {win: true, instant: true}); };

  /* ---------- controls state ---------- */
  function setControls() {
    const free = mode === 'free', auto = autoLeft > 0;
    $('spin').disabled = bonusPending || (busy && !auto && free); $('spin').classList.toggle('auto-on', auto); $('spinCount').textContent = auto ? autoLeft : '';
    $('spin').setAttribute('aria-label', auto ? 'Stop autoplay' : 'Spin');
    document.querySelectorAll('[data-bet-step]').forEach(b => { b.disabled = busy || free || bonusPending; });
    $('featureBuy').disabled = busy || free || bonusPending; $('autoBtn').disabled = busy && !auto || free;
  }
  function changeBet(d) {
    if (busy) return; betIndex = Math.max(0, Math.min(CONFIG.bets.length - 1, betIndex + d)); $('bet').textContent = money(stakeCents()); sfx('click');
  }
  function toggleTurbo() {
    turbo = !turbo; $('turboBtn').setAttribute('aria-pressed', String(turbo)); $('turboLabel').textContent = turbo ? 'ON' : 'OFF'; sfx('click');
  }
  function stopAuto() { autoLeft = 0; if ($('spinCount')) setControls(); }

  /* ---------- base game ---------- */
  async function spinBase() {
    if (busy || bonusPending || mode !== 'base') return;
    const stake = stakeCents();
    if (state.balance < stake) { toast('Not enough play credits for that bet.'); stopAuto(); return; }
    busy = true; fast = false; clearInterval(idleTimer); setControls();
    setPlank(IDLE[idleIndex % IDLE.length](), {instant: true});
    const before = state.balance; let charged = false;
    try {
      const result = Engine.resolveSpin({free: false});
      setBalance(state.balance - stake); save('bet', stake); charged = true;
      const won = await playResult(result, false);
      if (won > 0) { setBalance(state.balance + won); save('win', won); }
      if (result.awarded) {
        freeLeft = result.awarded; roundUnits = result.total; freeTotalCents = 0; bonusPending = true; stopAuto();
        setPlank('FREE SPINS WON!', {instant: true}); sfx('free'); await wait(1100); showBonusIntro();
      } else if (result.total >= CONFIG.bigWin.big) {
        await showWinOverlay({cents: won, units: result.total, collect: false});
      } else if (won > 0) await wait(250);
      if (!bonusPending) setPlank(won ? `TOTAL WIN ${money(won)}` : IDLE[0](), {instant: true});
    } catch (err) {
      console.error('Spin error', err);
      if (charged) { setBalance(before); save('spin-refund', stake); }
      toast('Spin could not complete. Your balance has been restored.'); stopAuto();
    } finally {
      busy = false; setControls(); $('spin').classList.remove('busy');
      if (!bonusPending) startIdleTimer();
    }
  }
  async function autoLoop() {
    while (autoLeft > 0 && mode === 'base' && !bonusPending) {
      autoLeft--; setControls(); await spinBase(); if (autoLeft <= 0 || bonusPending) break; await wait(450);
    }
    setControls();
  }
  function onSpinPress() {
    sfx('click');
    if (busy) { if (autoLeft > 0) { stopAuto(); toast('Autoplay stopped.'); } fast = true; return; }   // tap during a spin = skip ahead
    if (autoLeft > 0) { stopAuto(); return; }
    spinBase();
  }
  function startAuto(n) {
    $('autoModal').classList.add('hidden'); if (busy || bonusPending || mode !== 'base') return;
    if (state.balance < stakeCents()) { toast('Not enough play credits for that bet.'); return; }
    autoLeft = n; setControls(); autoLoop();
  }

  /* ---------- feature / free spins ---------- */
  function showBonusIntro() { $('bonusCount').textContent = freeLeft; $('bonusModal').classList.remove('hidden'); setControls(); }
  function openFeatureBuy() {
    if (busy || mode !== 'base' || bonusPending) return;
    $('featureCost').textContent = money(stakeCents() * CONFIG.featureBuyBetMultiple); $('featureModal').classList.remove('hidden');
  }
  function buyFeature() {
    if (busy || mode !== 'base' || bonusPending) return;
    const cost = stakeCents() * CONFIG.featureBuyBetMultiple;
    if (state.balance < cost) { toast(`Feature Buy costs ₱${money(cost)}; your balance is too low.`); return; }
    $('featureModal').classList.add('hidden'); stopAuto();
    setBalance(state.balance - cost); save('feature-buy', cost);
    freeLeft = CONFIG.freeSpinsAwarded; roundUnits = 0; freeTotalCents = 0; bonusPending = true; sfx('free'); showBonusIntro();
  }
  function setFreePanel() {
    const last = freeLeft === 1; $('freePanel').classList.toggle('last', last);
    $('freeLabel').innerHTML = last ? 'LAST FREE SPIN' : 'REMAINING<br>FREE SPINS';
    const b = $('freeLeft'); b.textContent = freeLeft; b.classList.remove('tick'); void b.offsetWidth; b.classList.add('tick');
  }
  async function startBonus() {
    if (!bonusPending) return;
    $('bonusModal').classList.add('hidden'); bonusPending = false; busy = true; mode = 'free'; fast = false;
    $('stage').dataset.mode = 'free'; setLadder(CONFIG.freeSpinMultiplier); clearInterval(idleTimer); setControls();
    requestAnimationFrame(measure); sfx('free');
    const stake = stakeCents(), cap = CONFIG.maxWinBetMultiple; let maxed = false;
    try {
      await rawWait(900);
      while (freeLeft > 0 && !maxed) {
        setFreePanel(); setPlank('MULTIPLIER DOUBLES AFTER EVERY WIN!', {instant: true}); fast = false; await wait(450);
        const res = Engine.resolveSpin({free: true, capLeft: Math.max(0, cap - roundUnits)});
        const won = await playResult(res, true);
        if (won > 0) { setBalance(state.balance + won); save('win', won); freeTotalCents += won; }
        roundUnits += res.total; maxed = roundUnits >= cap;
        if (res.awarded && !maxed) { freeLeft += res.awarded; setPlank(`+${res.awarded} FREE SPINS!`, {instant: true}); sfx('free'); setFreePanel(); await wait(1000); }
        freeLeft--; await wait(520);
      }
      freeLeft = 0; setFreePanel();
      await showWinOverlay({cents: freeTotalCents, units: freeTotalCents / stake, collect: true, total: true, maxed});
    } catch (err) {
      console.error('Free spins error', err); toast('Free spins ended unexpectedly. Your balance is safe.');
    } finally {
      freeLeft = 0; mode = 'base'; busy = false; fast = false; $('stage').dataset.mode = 'base'; setLadder(1); setWinChip(freeTotalCents);
      requestAnimationFrame(measure); setControls(); $('freePanel').classList.remove('last');
      setPlank(`TOTAL WIN ${money(freeTotalCents)}`, {instant: true}); setTimeout(() => { if (!busy) startIdle(); }, 3500);
    }
  }

  /* ---------- big win / total win overlay ---------- */
  function tierFor(units, maxed) {
    if (maxed) return 'MAX WIN'; const t = CONFIG.bigWin;
    return units >= t.super ? 'SUPER MEGA WIN' : units >= t.mega ? 'MEGA WIN' : units >= t.big ? 'BIG WIN' : null;
  }
  function showWinOverlay({cents, units, collect, total = false, maxed = false}) {
    return new Promise(resolve => {
      const tier = tierFor(units, maxed), card = $('winCard');
      $('winTitle').textContent = total ? 'TOTAL WIN' : tier; $('winMult').textContent = total && tier ? tier : (units >= 1 ? `${units >= 100 ? Math.round(units) : units.toFixed(1)}× YOUR BET` : '');
      $('winAmount').textContent = '0.00'; card.classList.remove('done'); $('winCollect').textContent = 'COLLECT';
      $('winModal').classList.remove('hidden'); $('winCollect').focus({preventScroll: true});
      const rain = $('coinRain'); rain.replaceChildren();
      if (!reducedMotion) for (let i = 0; i < 28; i++) {
        const c = document.createElement('i'); c.className = 'coin'; c.style.left = Math.random() * 100 + '%';
        c.style.animationDuration = (1.6 + Math.random() * 1.8) + 's'; c.style.animationDelay = Math.random() * 1.6 + 's'; rain.append(c);
      }
      sfx('big'); let finished = false, auto = 0;
      const finish = () => {
        if (finished) return; finished = true; cancelAnimationFrame(countRaf); $('winAmount').textContent = money(cents); card.classList.add('done');
        if (autoLeft > 0 && !collect) auto = setTimeout(() => winResolve && winResolve(), 1800);
      };
      winResolve = () => { clearTimeout(auto); $('winModal').classList.add('hidden'); winResolve = null; resolve(); };
      card.onclick = e => { if (!finished && e.target.id !== 'winCollect') finish(); };
      const ms = Math.min(4200, 1400 + Math.log10(Math.max(1, units)) * 1100);
      countTo(0, cents, ms, v => { $('winAmount').textContent = money(v); }).then(finish);
    });
  }

  /* ---------- paytable / auto menu ---------- */
  function fmtPay(v) { return v >= 1 ? v.toFixed(2) : v >= .1 ? v.toFixed(2) : v.toFixed(3); }
  function buildPaytable() {
    const rows = [...CONFIG.symbols].sort((a, b) => b.pays[3] - a.pays[3]);
    const item = (id, name, pays) => `<div class="pay-item">${Art.use('s-' + id, 'sym').replace('class="sym"', 'class="pay-sym" style="position:static"')}<dl><h3>${name}</h3>${[6, 5, 4, 3].map(n => `<dt>${n}×</dt><dd>${fmtPay(pays[n] * CONFIG.payScale)}</dd>`).join('')}</dl></div>`;
    $('payGrid').innerHTML = [item('wild', 'Wild (substitutes)', CONFIG.wild.pays), item('scatter', 'Scatter (pays anywhere)', CONFIG.scatter.pays), ...rows.map(s => item(s.id, s.name, s.pays))].join('');
    $('autoGrid').innerHTML = [10, 25, 50, 100, 250, 500].map(n => `<button data-auto="${n}">${n}</button>`).join('');
  }

  /* ---------- wallet ---------- */
  function walletMode(which) {
    $('depositTab').classList.toggle('selected', which === 'deposit'); $('withdrawTab').classList.toggle('selected', which === 'withdraw');
    $('denoms').style.display = which === 'deposit' ? 'grid' : 'none'; $('withdrawForm').style.display = which === 'withdraw' ? 'flex' : 'none';
    $('walletNote').textContent = which === 'deposit' ? 'Choose play credits to add to your local balance.' : 'Withdraw simulated play credits from your local balance.';
  }
  function deposit(amount, bonus) {
    const credit = (amount + bonus) * 100;
    if (!Number.isSafeInteger(credit) || credit <= 0 || state.balance > Number.MAX_SAFE_INTEGER - credit) { toast('Invalid deposit amount.'); return; }
    setBalance(state.balance + credit); save('deposit', credit); toast(`Added ₱${pesos(amount + bonus)} play credits including ₱${pesos(bonus)} voucher.`);
  }
  function withdraw() {
    const input = $('withdrawAmount'), cents = Math.round(parseFloat(input.value) * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) { toast('Enter an amount greater than zero.'); return; }
    if (cents > state.balance) { toast('Withdrawal exceeds your play balance.'); return; }
    setBalance(state.balance - cents); save('withdraw', cents); input.value = ''; toast(`₱${money(cents)} play credits withdrawn.`);
  }

  /* ---------- init ---------- */
  function openGame() {
    show('game'); if (!curGrid && !busy) buildReels(Engine.makeGrid(false)); setLadder(mode === 'free' ? CONFIG.freeSpinMultiplier : 1); setControls();
    if (!busy && !bonusPending) startIdle();
  }
  const anyModalOpen = () => [...document.querySelectorAll('.modal')].some(m => !m.classList.contains('hidden'));
  function init() {
    state = loadState(); setBalance(state.balance); $('bet').textContent = money(stakeCents()); setWinChip(0);
    buildLadder(); buildReels(Engine.makeGrid(false)); buildPaytable(); setControls();
    CONFIG.denominations.forEach(item => {
      const b = document.createElement('button'); b.className = `denom${item.bonus ? '' : ' no-bonus'}`; b.dataset.value = item.amount;
      b.innerHTML = `${item.bonus ? `<b>+₱${pesos(item.bonus)} Voucher</b>` : ''}₱${pesos(item.amount)}`;
      b.addEventListener('click', () => deposit(item.amount, item.bonus)); $('denoms').append(b);
    });
    new ResizeObserver(measure).observe($('stage'));
    const actions = {
      'open-game': openGame, 'open-wallet': () => show('wallet'), spin: onSpinPress, 'buy-feature': openFeatureBuy,
      'confirm-feature': buyFeature, 'cancel-feature': () => $('featureModal').classList.add('hidden'), 'toggle-sound': toggleSound,
      'toggle-turbo': toggleTurbo, 'start-bonus': startBonus, withdraw, 'open-auto': () => { if (!busy) $('autoModal').classList.remove('hidden'); },
      'close-auto': () => $('autoModal').classList.add('hidden'), 'open-pay': () => $('payModal').classList.remove('hidden'),
      'close-pay': () => $('payModal').classList.add('hidden'), 'collect-win': () => { sfx('click'); winResolve && winResolve(); }
    };
    document.addEventListener('click', e => {
      const a = e.target.closest('[data-action],[data-bet-step],[data-show],[data-wallet-mode],[data-auto]'); if (!a) return;
      if (a.dataset.auto) return startAuto(Number(a.dataset.auto));
      if (a.dataset.action) { if (a.dataset.action === 'spin' || a.dataset.action === 'open-game') audio(); return actions[a.dataset.action] && actions[a.dataset.action](); }
      if (a.dataset.betStep) return changeBet(Number(a.dataset.betStep));
      if (a.dataset.show) return show(a.dataset.show);
      if (a.dataset.walletMode) return walletMode(a.dataset.walletMode);
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { ['featureModal', 'autoModal', 'payModal'].forEach(id => $(id).classList.add('hidden')); }
      const active = $('game').classList.contains('active'), tag = document.activeElement && document.activeElement.tagName;
      if ((e.code === 'Space' || e.code === 'Enter') && active && !anyModalOpen() && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(tag)) { e.preventDefault(); if (mode === 'base') onSpinPress(); }
      if (e.code === 'Enter' && !$('winModal').classList.contains('hidden') && winResolve) { /* handled by focused COLLECT button */ }
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden && ctx && ctx.state === 'running') ctx.suspend(); });
  }
  init();
  return {Engine, CONFIG, state: () => state};
}

/* ========================== SIMULATOR (node game.js 1000000) ========================== */
function runSimulation(N = 1e6, seed = 12345) {
  let a = seed >>> 0;
  Engine.setRandom(() => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; });
  const cap = CONFIG.maxWinBetMultiple;
  const playFree = (spins, pre = 0) => {
    let left = spins, win = 0, played = 0;
    while (left > 0 && pre + win < cap && played < 500) {
      const r = Engine.resolveSpin({free: true, capLeft: cap - pre - win}); win += r.total; left--; played++; if (r.awarded) left += r.awarded;
    }
    return {win, played};
  };
  let base = 0, fs = 0, hits = 0, trig = 0, max = 0;
  for (let i = 0; i < N; i++) {
    const r = Engine.resolveSpin({free: false}); base += r.total; if (r.total > 0) hits++;
    let t = r.total; if (r.awarded) { trig++; const f = playFree(r.awarded, r.total); fs += f.win; t += f.win; } if (t > max) max = t;
  }
  const M = Math.max(1, Math.floor(N / 10)); let fb = 0; for (let i = 0; i < M; i++) fb += playFree(CONFIG.freeSpinsAwarded).win;
  const out = {spins: N, RTP_pct: +((base + fs) / N * 100).toFixed(2), baseRTP_pct: +(base / N * 100).toFixed(2), freeSpinsRTP_pct: +(fs / N * 100).toFixed(2),
    hitRate_pct: +(hits / N * 100).toFixed(2), freeSpinsEvery: trig ? Math.round(N / trig) : null, featureBuyRTP_pct: +(fb / M / CONFIG.featureBuyBetMultiple * 100).toFixed(2), maxWin_x: Math.round(max)};
  console.log(JSON.stringify(out, null, 2)); return out;
}

/* ========================== BOOT ========================== */
if (typeof document !== 'undefined') bootGame();
else if (typeof module !== 'undefined') { module.exports = {CONFIG, Engine, runSimulation}; if (require.main === module) runSimulation(+process.argv[2] || 1e6, +process.argv[3] || 12345); }
