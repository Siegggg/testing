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
  // Bet ladder in pesos (stored as centavos below).
  betLadder: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 500, 800, 1000, 2500, 5000], defaultBetCents: 100,
  featureBuyBetMultiple: 75,                             // official: cost 45.00 on a 0.60 bet
  // Feature Buy guarantees 3+ Scatters (10 spins) with a chance of 4 / 5 / 6 Scatters = 12 / 14 / 16 spins (max 16).
  buyScatterOdds: [[3, .88], [4, .10], [5, .017], [6, .003]], maxScatters: 6,
  startingMultiplier: 1, freeSpinMultiplier: 8, maxMultiplier: 1024,
  payScale: 0.05,                                        // official paytable is in units of the 20 base bet -> 1 unit = 0.05 x bet
  maxWinBetMultiple: 5000, freeSpinsAwarded: 10, extraSpinsPerScatter: 2, maxCascades: 60,
  bigWin: {big: 20, mega: 35, super: 50},                // official tiers: Big x20-35, Mega x35-50, Super Mega x50+
  // Reel profiles. Official strips are not public: these were fitted by simulation to the published targets
  // (RTP 96.75%: main 71.03% + free 25.72%; main hit rate ~28.6%; free spins ~0.44% of spins). See tools note at bottom.
  profiles: {
    base: {goldFrameChance: 0.07, scatterWeight: 1.68},
    free: {goldFrameChance: 0.078, scatterWeight: 2.2},
    buy:  {goldFrameChance: 0.135, scatterWeight: 2.2}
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
CONFIG.betCents = CONFIG.betLadder.map(p => p * 100);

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
      awarded = CONFIG.freeSpinsAwarded + (Math.min(scatters, CONFIG.maxScatters) - 3) * CONFIG.extraSpinsPerScatter;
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
  /** Feature Buy trigger: a scatter-guaranteed landing (3-6 Scatters, never pays by itself) with no accidental line wins. */
  function buyTrigger() {
    let roll = rand(), n = 3; for (const [k, p] of CONFIG.buyScatterOdds) { roll -= p; if (roll < 0) { n = k; break; } }
    for (let tries = 0; tries < 200; tries++) {
      const grid = makeGrid('base'), spots = grid.flatMap((r, col) => r.map((_, row) => [col, row]));
      for (let i = 0; i < n; i++) { const [col, row] = spots.splice(Math.floor(rand() * spots.length), 1)[0]; grid[col][row] = {uid: ++uid, id: 'scatter', name: 'Scatter', gold: false}; }
      if (!findWays(grid).length) return {initial: grid, scatters: n, awarded: CONFIG.freeSpinsAwarded + (n - 3) * CONFIG.extraSpinsPerScatter, cascades: [], total: 0, scatterWin: 0};
    }
    throw new Error('Could not build a buy trigger grid');
  }
  /** A calm starting board for display only: fewer than 3 Scatters and no winning ways. */
  function idleGrid() { for (let i = 0; i < 100; i++) { const g = makeGrid('base'); if (scatterCount(g) < 3 && !findWays(g).length) return g; } return makeGrid('base'); }
  return {resolveSpin, buyTrigger, idleGrid, makeGrid, findWays, collapse, scatterCount, scatterPay, setRandom, bySymbol};
})();

if (typeof module !== 'undefined') module.exports = {CONFIG, Engine};

/* ========================== ART (inline SVG, no external assets) ========================== */
const Art = (() => {
  const FONT = "'Rockwell','Rockwell Extra Bold','Cooper Black',Georgia,'Times New Roman',serif";
  const grad = (id, stops, x2 = 0, y2 = 1) => `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  const gradU = (id, y1, y2, stops) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="${y1}" x2="0" y2="${y2}">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  const radial = (id, stops, cx = .5, cy = .35, r = .75) => `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</radialGradient>`;

  /* Slab-serif wood-type letters built from strokes: shadow, outline, edge, face, bevel highlight, grain. */
  const LETTERS = {
    a: [['M20 84L50 17L80 84', 13], ['M30 65H70', 10], ['M8 85H34M66 85H92', 8]],
    k: [['M27 16V84', 13], ['M76 15L37 53', 11], ['M45 47L79 85', 12.5], ['M12 16H42M12 84H42', 8], ['M62 16H90M66 85H92', 8]],
    q: [['M50 15C30 15 21 32 21 49C21 67 32 81 50 81C68 81 79 67 79 49C79 32 70 15 50 15Z', 13], ['M57 65L85 91', 11]],
    j: [['M65 16V60C65 76 55 82 43 82C30 82 22 74 19 62', 13], ['M38 16H91', 8], ['M10 62H30', 6]]
  };
  const strokes = (list, w0, attr) => list.map(([d, w]) => `<path d="${d}" fill="none" stroke-width="${w + w0}" ${attr}/>`).join('');
  const letter = (key, g, edge, hi) => {
    const L = LETTERS[key], common = 'stroke-linejoin="miter" stroke-miterlimit="2.6" stroke-linecap="butt"';
    return `<g ${common}>
      <g transform="translate(2.2 4.2)" opacity=".5">${strokes(L, 9, 'stroke="#000"')}</g>
      ${strokes(L, 7, 'stroke="#190d07"')}${strokes(L, 3.4, `stroke="${edge}"`)}${strokes(L, 0, `stroke="url(#${g})"`)}
      ${strokes(L, 0, 'stroke="url(#pGrain)" opacity=".16"')}
      <g transform="translate(-1.5 -1.5)" opacity=".38">${L.map(([d, w]) => `<path d="${d}" fill="none" stroke="${hi}" stroke-width="${w * .26}"/>`).join('')}</g>
      <g transform="translate(1.6 2.2)" opacity=".16">${L.map(([d, w]) => `<path d="${d}" fill="none" stroke="#000" stroke-width="${w * .22}"/>`).join('')}</g>
    </g>`;
  };

  const star = (cx, cy, r, fill, stroke, sw = 1) => {
    const pts = Array.from({length: 10}, (_, i) => { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * .46 : r; return `${(cx + Math.cos(a) * rr).toFixed(1)},${(cy + Math.sin(a) * rr).toFixed(1)}`; }).join(' ');
    return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  };
  const ribbon = (text, y = 86, w = 70, fs = 12.5) => `<g transform="translate(50 ${y})">
    <path d="M${-w / 2 - 5} -8 L${-w / 2 + 3} -8 L${-w / 2 + 3} 8 L${-w / 2 - 5} 8 L${-w / 2 - 1} 0Z M${w / 2 + 5} -8 L${w / 2 - 3} -8 L${w / 2 - 3} 8 L${w / 2 + 5} 8 L${w / 2 + 1} 0Z" fill="#3a1b0e" stroke="#e8c26a" stroke-width="1"/>
    <rect x="${-w / 2}" y="-9.5" width="${w}" height="19" rx="2.5" fill="url(#gRibbon)" stroke="#f0cf7e" stroke-width="1.5"/>
    <rect x="${-w / 2 + 2}" y="-7.6" width="${w - 4}" height="3.4" rx="1.5" fill="#fff" opacity=".16"/>
    <text y="${fs * .34}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="${fs}" letter-spacing=".7" fill="#2a1208" transform="translate(.4 .9)" opacity=".7">${text}</text>
    <text y="${fs * .34}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="${fs}" letter-spacing=".7" fill="url(#gGoldText)" stroke="#3a1b0e" stroke-width=".5">${text}</text></g>`;

  const bar = (x, y, w, h, d, mark) => `
    <path d="M${x + 4} ${y + d}L${x + d + 4} ${y}H${x + w + d - 4}L${x + w - 4} ${y + d}Z" fill="url(#gBarTop)" stroke="#7a4410" stroke-width=".9" stroke-linejoin="round"/>
    <path d="M${x} ${y + d + 3}Q${x} ${y + d} ${x + 4} ${y + d}H${x + w - 4}Q${x + w} ${y + d} ${x + w} ${y + d + 3}L${x + w - 3} ${y + d + h}H${x + 3}Z" fill="url(#gBarFront)" stroke="#7a4410" stroke-width="1" stroke-linejoin="round"/>
    <path d="M${x + 5} ${y + d + 3.2}H${x + w - 8}" stroke="#fff8c9" stroke-opacity=".9" stroke-width="1.7" stroke-linecap="round"/>
    <path d="M${x + 4} ${y + d + h - 2.6}H${x + w - 5}" stroke="#7a4410" stroke-opacity=".45" stroke-width="1.4" stroke-linecap="round"/>
    <text x="${x + w / 2}" y="${y + d + h / 2 + 3.6}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="8.5" fill="#8a5518" opacity=".7">${mark}</text>`;

  const defs = `<defs>
    ${grad('gGold', [[0, '#fff4ad'], [.5, '#e8b447'], [1, '#8f5a22']])}
    ${grad('gGoldText', [[0, '#fffbd6'], [.5, '#ffe27a'], [1, '#e8a62e']])}
    ${grad('gRibbon', [[0, '#7a3f1f'], [1, '#3a1b0e']])}
    ${grad('gBarTop', [[0, '#fffbd0'], [1, '#f7d56a']])}
    ${grad('gBarFront', [[0, '#fbd55e'], [.5, '#dd9a2e'], [1, '#9a601d']])}
    ${gradU('gLetA', 12, 88, [[0, '#fffbc4'], [.3, '#ffe066'], [.65, '#e8a92d'], [1, '#a8651c']])}
    ${gradU('gLetK', 12, 88, [[0, '#ffc4b0'], [.3, '#f0705e'], [.65, '#cc4538'], [1, '#8a2a24']])}
    ${gradU('gLetQ', 12, 88, [[0, '#d8f5d6'], [.3, '#8fcc9d'], [.65, '#58a074'], [1, '#2f6a4c']])}
    ${gradU('gLetJ', 12, 88, [[0, '#d6ecff'], [.3, '#86b6e4'], [.65, '#5688bd'], [1, '#2f5784']])}
    <pattern id="pGrain" width="100" height="5" patternUnits="userSpaceOnUse"><path d="M0 1.2H100M0 3.6H100" stroke="#000" stroke-opacity=".28" stroke-width=".7"/></pattern>
    ${grad('gHat', [[0, '#f288bd'], [.45, '#c4488f'], [1, '#6a2060']])}
    ${grad('gHatBrim', [[0, '#e46aa8'], [.5, '#b03a80'], [1, '#601a58']])}
    ${grad('gGlass', [[0, '#f8fdff'], [1, '#a9cde0']])}
    ${grad('gWhisky', [[0, '#ffbc4a'], [.55, '#d8701c'], [1, '#8a3510']])}
    ${grad('gSteel', [[0, '#fafcff'], [.45, '#b4bfcc'], [1, '#58626e']])}
    ${grad('gWalnut', [[0, '#a86a3a'], [1, '#4a2612']])}
    ${grad('gGlove', [[0, '#ee5a50'], [.55, '#b32d31'], [1, '#6a1520']])}
    ${grad('gBandana', [[0, '#f56a5c'], [.55, '#c02a2e'], [1, '#7a1622']])}
    ${grad('gSkin', [[0, '#ffe6cf'], [1, '#e2a47e']])}
    ${grad('gSkinDark', [[0, '#e8b48e'], [1, '#b87a58']])}
    ${grad('gHair', [[0, '#9a4a2a'], [1, '#3a1810']])}
    ${grad('gBrown', [[0, '#86593a'], [.6, '#5a3a24'], [1, '#2e1a0e']])}
    ${grad('gPoncho', [[0, '#c9803a'], [1, '#6a3a1a']])}
    ${grad('gWhiteHat', [[0, '#ffffff'], [1, '#d6cbb6']])}
    ${grad('gVest', [[0, '#b36ad4'], [1, '#5a2d86']])}
    ${grad('gWildBg', [[0, '#8a6a34'], [1, '#2a1a0c']])}
    ${grad('gFrame', [[0, '#fff3a6'], [.45, '#eebc44'], [1, '#9a6024']])}
    ${radial('gGlow', [[0, '#fff', .55], [1, '#fff', 0]])}
  </defs>`;

  const sym = {
    a: letter('a', 'gLetA', '#7a4a14', '#fffde0'),
    k: letter('k', 'gLetK', '#531a14', '#ffe0d6'),
    q: letter('q', 'gLetQ', '#1c4a30', '#eaffe9'),
    j: letter('j', 'gLetJ', '#1a3c5e', '#eaf5ff'),

    hat: `
      <ellipse cx="50" cy="88" rx="38" ry="5.5" fill="#000" opacity=".3"/>
      <path d="M4 65C10 50 30 56 50 58C70 56 90 50 96 65C94 79 72 87 50 87C28 87 6 79 4 65Z" fill="url(#gHatBrim)" stroke="#3a0f34" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M9 66C24 75 76 75 91 66" fill="none" stroke="#ffc0e0" stroke-opacity=".55" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M8 62C20 54 34 60 50 61" fill="none" stroke="#ff9fcf" stroke-opacity=".4" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M30 63C24 40 31 19 44 15.5C49 14 51 14 56 15.5C69 19 76 40 70 63Z" fill="url(#gHat)" stroke="#3a0f34" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M50 15C46 24 45 33 50 42C55 33 54 24 50 15Z" fill="#5a1850" opacity=".6"/>
      <path d="M34 36C36 28 40 21 45 18" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="3" stroke-linecap="round"/>
      <path d="M29.6 55C41 62 59 62 70.4 55L71 63C59 69.5 41 69.5 29 63Z" fill="#3a1235" stroke="#1d0719" stroke-width="1.2"/>
      <circle cx="39" cy="63.5" r="2.1" fill="url(#gFrame)"/><circle cx="50" cy="65" r="2.1" fill="url(#gFrame)"/><circle cx="61" cy="63.5" r="2.1" fill="url(#gFrame)"/>
      ${star(50, 75, 8.6, 'url(#gFrame)', '#5b3010', 1.2)}`,

    flask: `
      <ellipse cx="50" cy="91" rx="28" ry="4.6" fill="#000" opacity=".32"/>
      <path d="M39 24H61V38C76 44 82 57 80 73C79 86 69 91 50 91C31 91 21 86 20 73C18 57 24 44 39 38Z" fill="url(#gGlass)" fill-opacity=".34" stroke="#e3f4ff" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M24 66C24 55 31 48 41 45H59C69 48 76 55 76 66C76 81 69 88 50 88C31 88 24 81 24 66Z" fill="url(#gWhisky)"/>
      <path d="M24 64C34 58 42 68 52 63C61 58 68 62 76 64V70C76 81 69 88 50 88C31 88 24 81 24 70Z" fill="#7a2c0c" opacity=".38"/>
      <path d="M26 60C34 53 66 53 74 60" fill="none" stroke="#ffe0a0" stroke-opacity=".8" stroke-width="1.6"/>
      <rect x="31" y="66" width="38" height="17" rx="2" fill="#f1e1b4" stroke="#7a5a2a" stroke-width="1.2"/>
      <path d="M35 72H65M35 77H58" stroke="#8a2a1a" stroke-width="1.8" stroke-linecap="round"/>
      <rect x="38" y="19" width="24" height="9" rx="2.4" fill="url(#gSteel)" stroke="#3a4450" stroke-width="1.6"/>
      <rect x="41" y="8" width="18" height="13" rx="3" fill="url(#gWalnut)" stroke="#3a1a0a" stroke-width="2"/>
      <path d="M45 11V19M50 11V19M55 11V19" stroke="#2a1208" stroke-opacity=".5" stroke-width="1.2"/>
      <path d="M26 56C23 64 23 74 27 82" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M44 32V40" stroke="#fff" stroke-opacity=".7" stroke-width="2.6" stroke-linecap="round"/><circle cx="72" cy="52" r="1.6" fill="#fff" opacity=".8"/>`,

    revolver: `
      <ellipse cx="52" cy="93" rx="34" ry="4.6" fill="#000" opacity=".3"/>
      <g stroke-linejoin="round" stroke-linecap="round">
        <g transform="translate(4 -2) rotate(-34 30 60)">
          <path d="M40 40H94Q98 40 98 44V47Q98 51 94 51H40Z" fill="url(#gSteel)" stroke="#2a323c" stroke-width="2.4"/>
          <path d="M44 42.6H94" stroke="#fff" stroke-width="1.7" opacity=".9"/><path d="M92 36.5V40" stroke="#2a323c" stroke-width="3.4"/>
          <path d="M12 37H44V57H12Z" fill="url(#gSteel)" stroke="#2a323c" stroke-width="2.4"/>
          <rect x="20" y="33" width="26" height="26" rx="5" fill="url(#gSteel)" stroke="#2a323c" stroke-width="2.4"/>
          <circle cx="33" cy="46" r="3" fill="#2a323c"/><circle cx="33" cy="38.5" r="1.8" fill="#2a323c"/><circle cx="33" cy="53.5" r="1.8" fill="#2a323c"/><circle cx="26" cy="46" r="1.8" fill="#2a323c"/><circle cx="40" cy="46" r="1.8" fill="#2a323c"/>
          <path d="M12 38L2 29L10 26L21 35Z" fill="url(#gSteel)" stroke="#2a323c" stroke-width="2.2"/>
          <path d="M13 57L20 84Q13 92 2 87L5 59Z" fill="url(#gWalnut)" stroke="#2a1208" stroke-width="2.4"/>
          <path d="M9 64L12 82" stroke="#e8b27a" stroke-opacity=".6" stroke-width="1.8"/>
          <path d="M30 59Q37 71 47 59" fill="none" stroke="#2a323c" stroke-width="2.8"/><path d="M35 59L37 64" stroke="#2a323c" stroke-width="2.2"/>
        </g>
        <g transform="translate(-3 14) scale(.8)">
          <path d="M10 70C8 56 20 50 33 53L51 58C62 62 63 76 56 84C49 92 26 93 17 86C13 82 11 76 10 70Z" fill="url(#gGlove)" stroke="#40101a" stroke-width="3"/>
          <path d="M20 59C17 66 18 73 22 80M30 58C27 66 28 74 32 82M41 61C38 68 39 75 43 82" fill="none" stroke="#40101a" stroke-opacity=".6" stroke-width="2.2"/>
          <path d="M14 66C15 60 21 56 28 55" fill="none" stroke="#ffb0a6" stroke-opacity=".6" stroke-width="2.6"/>
        </g>
      </g>`,

    bandit: `
      <ellipse cx="50" cy="93" rx="36" ry="4.6" fill="#000" opacity=".32"/>
      <path d="M8 97C9 78 28 71 50 71C72 71 91 78 92 97Z" fill="url(#gPoncho)" stroke="#2a1608" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M22 84L30 97M36 78L42 97M64 78L58 97M78 84L70 97" stroke="#3a1c0a" stroke-opacity=".55" stroke-width="2.2"/>
      <path d="M70 12L86 94" stroke="#241309" stroke-width="6" stroke-linecap="round"/><path d="M70 12L86 94" stroke="#e0a64c" stroke-width="2.6" stroke-linecap="round"/><path d="M69 12L85 92" stroke="#fff" stroke-opacity=".5" stroke-width=".9"/>
      <ellipse cx="50" cy="52" rx="21" ry="23" fill="url(#gSkin)" stroke="#6a3a22" stroke-width="2.2"/>
      <path d="M62 36C72 44 72 62 62 72C66 60 66 46 62 36Z" fill="#b87a58" opacity=".5"/>
      <path d="M28 50C37 61 63 61 72 50L68 78C58 88 42 88 32 78Z" fill="url(#gBandana)" stroke="#4a0e18" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M36 63C46 70 56 70 66 63M40 74C48 79 58 79 64 73" fill="none" stroke="#4a0e18" stroke-opacity=".5" stroke-width="1.6"/>
      <path d="M50 55C47 61 47 65 50 68" fill="none" stroke="#fff" stroke-opacity=".25" stroke-width="2"/>
      <path d="M60 78L77 92L64 88Z" fill="#c02a2e" stroke="#4a0e18" stroke-width="1.8" stroke-linejoin="round"/>
      <path d="M33 46Q40 41 47 46M53 46Q60 41 67 46" fill="none" stroke="#2a140c" stroke-width="3.4" stroke-linecap="round"/>
      <ellipse cx="40.5" cy="50.5" rx="4" ry="2.7" fill="#fff"/><ellipse cx="59.5" cy="50.5" rx="4" ry="2.7" fill="#fff"/>
      <circle cx="41.4" cy="50.7" r="2" fill="#2a140c"/><circle cx="58.6" cy="50.7" r="2" fill="#2a140c"/><circle cx="42" cy="50" r=".7" fill="#fff"/><circle cx="59.2" cy="50" r=".7" fill="#fff"/>
      <path d="M11 38C24 27 76 27 89 38C82 47 18 47 11 38Z" fill="url(#gBrown)" stroke="#1d0f07" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M29 35C26 11 74 11 71 35Z" fill="url(#gBrown)" stroke="#1d0f07" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M50 12C47 18 47 24 50 29" fill="none" stroke="#1d0f07" stroke-opacity=".6" stroke-width="2"/>
      <path d="M29.6 32H70.4" stroke="#d6aa62" stroke-width="4"/><circle cx="50" cy="32" r="2.6" fill="url(#gFrame)" stroke="#5b3010" stroke-width=".8"/>
      <path d="M18 37C32 43 68 43 82 37" fill="none" stroke="#fff" stroke-opacity=".2" stroke-width="2"/>
      <path d="M33 22C36 17 41 14 46 14" fill="none" stroke="#fff" stroke-opacity=".3" stroke-width="2.4" stroke-linecap="round"/>`,

    scatter: `
      <ellipse cx="50" cy="80" rx="42" ry="5.5" fill="#000" opacity=".3"/>
      <circle cx="50" cy="48" r="42" fill="url(#gGlow)" opacity=".22"/>
      ${bar(6, 47, 41, 17, 9, '999')}${bar(53, 47, 41, 17, 9, '999')}${bar(29.5, 24, 41, 17, 9, '999')}
      <path d="M32 18L34 12L36 18L42 20L36 22L34 28L32 22L26 20Z" fill="#fff" opacity=".95"/><path d="M72 36L73.4 32L74.8 36L79 37.4L74.8 38.8L73.4 43L72 38.8L67.8 37.4Z" fill="#fff" opacity=".9"/>
      ${ribbon('SCATTER', 85, 74, 12.2)}`,

    wild: `
      <rect x="9" y="11" width="82" height="78" rx="6" fill="url(#gWildBg)"/>
      <rect x="9" y="11" width="82" height="78" rx="6" fill="url(#gGlow)" opacity=".35"/>
      <g transform="translate(50 50) scale(.84) translate(-50 -52)">
        <path d="M21 44C12 72 18 96 40 100H60C82 96 88 72 79 44Z" fill="url(#gHair)" stroke="#220c07" stroke-width="2" stroke-linejoin="round"/>
        <path d="M24 60C22 76 26 88 34 94M76 60C78 76 74 88 66 94" fill="none" stroke="#c0683a" stroke-opacity=".5" stroke-width="2"/>
        <path d="M25 88C32 75 68 75 75 88L77 102H23Z" fill="url(#gVest)" stroke="#2b1346" stroke-width="2" stroke-linejoin="round"/>
        <path d="M44 76L50 100L56 76" fill="#f3ece0" stroke="#8a7a62" stroke-width="1.4"/><path d="M36 82L42 100M64 82L58 100" stroke="#2b1346" stroke-opacity=".5" stroke-width="1.4"/>
        <path d="M42 66H58V76Q50 82 42 76Z" fill="url(#gSkinDark)"/>
        <ellipse cx="50" cy="54" rx="17.5" ry="20.5" fill="url(#gSkin)" stroke="#8a4a30" stroke-width="2"/>
        <path d="M60 40C66 47 66 62 58 72C62 62 62 50 60 40Z" fill="#c88a68" opacity=".45"/>
        <path d="M32 47C37 40 48 37 57 37C64 37 68 41 69 49C63 44 54 43 46 45C40 47 35 51 32 58Z" fill="url(#gHair)"/>
        <path d="M36.5 54.5Q41.5 51 46.5 54.5M53.5 54.5Q58.5 51 63.5 54.5" fill="none" stroke="#2a140c" stroke-width="2.4" stroke-linecap="round"/>
        <ellipse cx="41.5" cy="57" rx="3.2" ry="2.3" fill="#fff"/><ellipse cx="58.5" cy="57" rx="3.2" ry="2.3" fill="#fff"/><circle cx="41.8" cy="57" r="1.8" fill="#3a6a8a"/><circle cx="58.2" cy="57" r="1.8" fill="#3a6a8a"/><circle cx="41.8" cy="57" r=".9" fill="#101820"/><circle cx="58.2" cy="57" r=".9" fill="#101820"/>
        <path d="M50 58L48.6 64H51.4" fill="none" stroke="#b87a58" stroke-width="1.2" stroke-linecap="round"/>
        <path d="M43.5 68Q50 73 56.5 68Q50 70 43.5 68Z" fill="#d12f4a" stroke="#8b1630" stroke-width="1.2" stroke-linejoin="round"/><path d="M45 68.4Q50 70 55 68.4" stroke="#ff9aa8" stroke-width=".8" fill="none"/>
        <path d="M11 41C26 28 74 28 89 41C83 50 17 50 11 41Z" fill="url(#gWhiteHat)" stroke="#8c7d63" stroke-width="2" stroke-linejoin="round"/>
        <path d="M30 39C28 11 72 11 70 39Z" fill="url(#gWhiteHat)" stroke="#8c7d63" stroke-width="2" stroke-linejoin="round"/>
        <path d="M50 12C47 18 47 24 50 30" fill="none" stroke="#8c7d63" stroke-opacity=".6" stroke-width="1.6"/>
        <path d="M30.4 35H69.6" stroke="#9a6a30" stroke-width="3.6"/><path d="M36 22C38 18 42 15 46 14" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" opacity=".9"/>
        ${star(50, 26.5, 7.8, 'url(#gFrame)', '#6b3a13', 1.1)}
      </g>
      <use href="#s-frame" width="100" height="100"/>
      ${ribbon('WILD', 90, 44, 12.5)}`
  };

  const frame = `
    <rect x="4" y="6" width="92" height="88" rx="9" fill="none" stroke="#4a280c" stroke-width="8"/>
    <rect x="4" y="6" width="92" height="88" rx="9" fill="none" stroke="url(#gFrame)" stroke-width="5.4"/>
    <rect x="3" y="5" width="94" height="90" rx="10" fill="none" stroke="#fff6bf" stroke-opacity=".5" stroke-width=".9"/>
    <rect x="9.5" y="11.5" width="81" height="77" rx="5" fill="none" stroke="#6b3a13" stroke-opacity=".75" stroke-width="1.5"/>
    <path d="M41 6H59L50 -2Z" fill="url(#gFrame)" stroke="#4a280c" stroke-width="1.5" stroke-linejoin="round"/>
    <path d="M41 94H59L50 102Z" fill="url(#gFrame)" stroke="#4a280c" stroke-width="1.5" stroke-linejoin="round"/>
    ${star(50, 5.5, 4.6, '#fff6b0', '#6b3a13')}${star(50, 94.5, 4.6, '#fff6b0', '#6b3a13')}
    <path d="M8 13H15M8 13V20M92 13H85M92 13V20M8 87H15M8 87V80M92 87H85M92 87V80" stroke="#fff6b0" stroke-width="1.8" stroke-linecap="round" fill="none"/>
    <circle cx="9" cy="14" r="1.6" fill="#fff6b0" stroke="#6b3a13" stroke-width=".6"/><circle cx="91" cy="14" r="1.6" fill="#fff6b0" stroke="#6b3a13" stroke-width=".6"/><circle cx="9" cy="86" r="1.6" fill="#fff6b0" stroke="#6b3a13" stroke-width=".6"/><circle cx="91" cy="86" r="1.6" fill="#fff6b0" stroke="#6b3a13" stroke-width=".6"/>`;

  const icons = {
    spin: `<path d="M50 14A36 36 0 0 1 84 38" fill="none" stroke="#5a2d0c" stroke-width="13" stroke-linecap="round"/><path d="M50 14A36 36 0 0 1 84 38" fill="none" stroke="url(#gGold)" stroke-width="9" stroke-linecap="round"/><path d="M95 27L86 52L66 38Z" fill="url(#gGold)" stroke="#5a2d0c" stroke-width="3" stroke-linejoin="round"/><path d="M50 86A36 36 0 0 1 16 62" fill="none" stroke="#5a2d0c" stroke-width="13" stroke-linecap="round"/><path d="M50 86A36 36 0 0 1 16 62" fill="none" stroke="url(#gGold)" stroke-width="9" stroke-linecap="round"/><path d="M5 73L14 48L34 62Z" fill="url(#gGold)" stroke="#5a2d0c" stroke-width="3" stroke-linejoin="round"/>`,
    wallet: `<rect x="12" y="26" width="76" height="52" rx="9" fill="#f1d089" stroke="#6b3a13" stroke-width="5"/><rect x="58" y="42" width="36" height="21" rx="6" fill="#c98f3d" stroke="#6b3a13" stroke-width="5"/><circle cx="70" cy="52.5" r="4" fill="#fff0b2"/>`,
    coin: `<circle cx="50" cy="50" r="36" fill="url(#gGold)" stroke="#6b3a13" stroke-width="6"/><circle cx="50" cy="50" r="23" fill="none" stroke="#6b3a13" stroke-opacity=".6" stroke-width="4"/><path d="M50 35V65M41 43H57Q61 43 61 48T57 53H41" fill="none" stroke="#6b3a13" stroke-width="5" stroke-linecap="round" stroke-opacity=".75"/>`,
    skull: `<path d="M5 31C16 27 23 34 29 43M95 31C84 27 77 34 71 43" fill="none" stroke="#6b5a3a" stroke-width="9" stroke-linecap="round"/><path d="M5 31C16 27 23 34 29 43M95 31C84 27 77 34 71 43" fill="none" stroke="#efe5cb" stroke-width="6" stroke-linecap="round"/><path d="M26 45C26 22 74 22 74 45C74 57 66 62 62 68V81H38V68C34 62 26 57 26 45Z" fill="#efe5cb" stroke="#6b5a3a" stroke-width="3" stroke-linejoin="round"/><ellipse cx="39" cy="50" rx="7" ry="8" fill="#2a1a10"/><ellipse cx="61" cy="50" rx="7" ry="8" fill="#2a1a10"/><path d="M50 58L45 68H55Z" fill="#2a1a10"/><path d="M42 74V81M50 74V81M58 74V81" stroke="#6b5a3a" stroke-width="2"/>`,
    win: `<rect x="12" y="20" width="76" height="60" rx="9" fill="#e6b657" stroke="#6b3a13" stroke-width="5"/><path d="M50 30L56 44L71 45L60 55L63 70L50 62L37 70L40 55L29 45L44 44Z" fill="#fff3b0" stroke="#6b3a13" stroke-width="3" stroke-linejoin="round"/>`
  };

  const sprite = () => `<svg id="artSprite" width="0" height="0" style="position:absolute;pointer-events:none" aria-hidden="true">${defs}
    ${Object.entries(sym).map(([id, body]) => `<symbol id="s-${id}" viewBox="0 0 100 100" overflow="visible">${body}</symbol>`).join('')}
    <symbol id="s-frame" viewBox="0 0 100 100" overflow="visible">${frame}</symbol>
    ${Object.entries(icons).map(([id, body]) => `<symbol id="i-${id}" viewBox="0 0 100 100">${body}</symbol>`).join('')}
  </svg>`;
  const use = (id, cls = 'sym') => `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true"><use href="#${id}"/></svg>`;
  return {sprite, use};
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

  /* ---------- audio: fully synthesised (guitar, harmonica, bass, drums, brass, coins, gunshots, reverb) ---------- */
  let musicOn = true, comp = null, sfxBus = null, musicBus = null, revIn = null, musicTimer = 0, musicMode = null, nextNoteAt = 0, musicStep = 0, musicWanted = false;
  const ksCache = new Map(), hz = n => 440 * Math.pow(2, (n - 69) / 12);
  function audio() {
    if (!soundOn && !musicOn) return null;
    try {
      const A = window.AudioContext || window.webkitAudioContext; if (!A) return null;
      if (!ctx) {
        ctx = new A({latencyHint: 'interactive'}); comp = ctx.createDynamicsCompressor(); comp.threshold.value = -18; comp.ratio.value = 5; comp.knee.value = 14; comp.attack.value = .004; comp.release.value = .2; comp.connect(ctx.destination);
        master = ctx.createGain(); master.gain.value = .92; master.connect(comp);
        sfxBus = ctx.createGain(); sfxBus.connect(master); musicBus = ctx.createGain(); musicBus.gain.value = .6; musicBus.connect(master);
        const conv = ctx.createConvolver(), len = Math.floor(ctx.sampleRate * 2.2), ir = ctx.createBuffer(2, len, ctx.sampleRate);
        for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); let lp = 0; for (let i = 0; i < len; i++) { lp += ((Math.random() * 2 - 1) - lp) * (.55 - .5 * i / len); d[i] = lp * 2.2 * Math.pow(1 - i / len, 2.3); } }
        conv.buffer = ir; revIn = ctx.createGain(); revIn.gain.value = 1; revIn.connect(conv); const rv = ctx.createGain(); rv.gain.value = .55; conv.connect(rv); rv.connect(master);
      }
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    } catch (e) { return null; }
  }
  function route(node, rev = .18, dest = sfxBus, pan = 0) {
    let n = node; if (pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; node.connect(p); n = p; }
    n.connect(dest); if (rev > 0 && revIn) { const s = ctx.createGain(); s.gain.value = rev; n.connect(s); s.connect(revIn); }
  }
  function osc(type, f0, f1, delay, dur, vol, {rev = .15, attack = .008, dest, detune = 0, lp, pan = 0, vib = 0} = {}) {
    if (!soundOn && !dest) return; const c = audio(); if (!c) return; const t = c.currentTime + delay;
    const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur); if (detune) o.detune.value = detune;
    if (vib) { const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = 5.3; lg.gain.value = vib; l.connect(lg); lg.connect(o.detune); l.start(t); l.stop(t + dur + .05); }
    g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    let n = o; if (lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; o.connect(f); n = f; }
    n.connect(g); route(g, rev, dest || sfxBus, pan); o.start(t); o.stop(t + dur + .03);
  }
  function nz(delay, dur, f0, f1, vol, {type = 'bandpass', q = 1, rev = .12, attack = .01, dest, pan = 0} = {}) {
    if (!soundOn && !dest) return; const c = audio(); if (!c) return; const t = c.currentTime + delay;
    const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); s.buffer = buf; f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); if (f1) f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    s.connect(f); f.connect(g); route(g, rev, dest || sfxBus, pan); s.start(t); s.stop(t + dur + .02);
  }
  function ksBuffer(freq, dur = 1.6, bright = .4985) {                    // Karplus-Strong plucked string
    const key = Math.round(freq * 10) + ':' + dur + ':' + bright; if (ksCache.has(key)) return ksCache.get(key);
    const sr = ctx.sampleRate, N = Math.max(2, Math.round(sr / freq)), buf = ctx.createBuffer(1, Math.floor(sr * dur), sr), d = buf.getChannelData(0), line = new Float32Array(N);
    for (let i = 0; i < N; i++) line[i] = (Math.random() * 2 - 1) * (1 - i / N * .3); let idx = 0;
    for (let i = 0; i < d.length; i++) { d[i] = line[idx]; const nx = (idx + 1) % N; line[idx] = (line[idx] + line[nx]) * bright; idx = nx; d[i] *= Math.min(1, (d.length - i) / (sr * .08)); }
    ksCache.set(key, buf); return buf;
  }
  function pluck(freq, delay, vol, {dest = sfxBus, rev = .25, dur = 1.6, lp = 5200, pan = 0, bright = .4985} = {}) {
    const c = audio(); if (!c) return; const s = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter();
    s.buffer = ksBuffer(freq, dur, bright); f.type = 'lowpass'; f.frequency.value = lp; g.gain.value = vol; s.connect(f); f.connect(g); route(g, rev, dest, pan); s.start(c.currentTime + delay);
  }
  const brass = (freq, delay, dur, vol, rev = .3, dest) => { [0, 8, -7].forEach((dt, i) => osc('sawtooth', freq, freq, delay, dur, vol / 3, {attack: .05, detune: dt, lp: 2400 + i * 300, rev, dest})); osc('square', freq / 2, freq / 2, delay, dur, vol / 6, {attack: .06, lp: 900, rev, dest}); };
  const bell = (freq, delay, vol, dur = 1.1, rev = .5) => {                  // FM bell
    const c = audio(); if (!c || !soundOn) return; const t = c.currentTime + delay, car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), g = c.createGain();
    car.frequency.value = freq; mod.frequency.value = freq * 3.51; mg.gain.setValueAtTime(freq * 2.2, t); mg.gain.exponentialRampToValueAtTime(1, t + dur * .8);
    mod.connect(mg); mg.connect(car.frequency); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(vol, t + .004); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    car.connect(g); route(g, rev); car.start(t); mod.start(t); car.stop(t + dur + .05); mod.stop(t + dur + .05);
  };
  const coin = (delay = 0, v = .05) => {                                     // metallic coin: inharmonic partials + tick
    const f = 2300 + Math.random() * 1500, pan = (Math.random() - .5) * .8;
    [[1, 1, .28], [2.76, .6, .2], [5.4, .35, .14], [8.93, .18, .09]].forEach(([r, a, d]) => osc('sine', f * r, f * r, delay, d, v * a, {attack: .001, rev: .35, pan}));
    nz(delay, .035, 7000, 4000, v * .7, {type: 'highpass', rev: .1, pan});
  };
  const thud = (delay = 0, v = .12, f = 110, pan = 0) => { osc('sine', f, f * .42, delay, .24, v, {attack: .003, rev: .06, pan}); nz(delay, .08, 1500, 260, v * .5, {rev: .05, pan}); };
  const crash = (delay = 0, v = .08, dur = 2) => { nz(delay, dur, 7000, 5000, v, {type: 'highpass', rev: .5, attack: .005}); nz(delay, dur * .6, 3000, 1500, v * .5, {type: 'bandpass', q: .4, rev: .4, attack: .005}); };
  function sfx(kind, n = 0) {
    if (!soundOn) return;
    switch (kind) {
      case 'click': thud(0, .05, 360); nz(0, .03, 4000, 2500, .03, {type: 'highpass', rev: 0}); break;
      case 'spin': nz(0, .6, 400, 3400, .045, {q: .7, rev: .1, attack: .15}); for (let i = 0; i < 9; i++) { nz(i * (.075 - i * .004), .025, 3200, 2600, .05, {type: 'highpass', rev: 0}); } osc('sine', 70, 140, 0, .5, .03, {lp: 400}); break;
      case 'stop': { const pan = (n - 2.5) * .22; thud(0, .15, 140 - n * 7, pan); nz(0, .06, 2600, 900, .06, {rev: .05, pan}); osc('triangle', 1700 - n * 60, 1500 - n * 60, 0, .1, .03, {attack: .001, rev: .2, pan}); break; }
      case 'scatter': { const m = [0, 4, 7, 12, 16, 19][Math.min(n, 5)], f = 1046.5 * Math.pow(2, m / 12); bell(f, 0, .09, 1.4); bell(f * 2.003, .05, .04, 1.1); nz(0, .7, 7000, 10000, .04, {type: 'highpass', rev: .5}); break; }
      case 'riser': nz(0, 1, 250, 7500, .09, {q: 2.2, rev: .35, attack: .6}); osc('sawtooth', 160, 760, 0, 1, .045, {lp: 1800, attack: .6}); osc('sine', 80, 160, 0, 1, .09, {attack: .5}); break;
      case 'win': { const sc = [0, 4, 7, 12, 16, 19, 24], root = 523.25 * Math.pow(2, [0, 2, 4, 5, 7, 9, 11][Math.min(n, 6)] / 12); sc.slice(0, 4 + Math.min(n, 3)).forEach((st, i) => bell(root * Math.pow(2, st / 12), i * .055, .05, .9)); for (let i = 0; i < 5 + n * 2; i++) coin(i * .04, .045); break; }
      case 'vanish': nz(0, .3, 6000, 800, .07, {type: 'highpass', rev: .25}); osc('sine', 1100, 260, 0, .16, .05); osc('triangle', 2200, 600, 0, .12, .025, {rev: .3}); break;
      case 'drop': thud(0, .1, 150); thud(.07, .08, 175); thud(.14, .06, 200); nz(0, .28, 1800, 330, .04); coin(.05, .02); break;
      case 'mult': { const r = 174.6 * Math.pow(2, Math.min(n, 10) / 12 * 1.5); brass(r, 0, .55, .14); brass(r * 1.5, .02, .55, .11); brass(r * 2, .04, .5, .08); thud(0, .22, 85); nz(0, .4, 400, 6000, .06, {q: .7, attack: .12}); crash(0, .03, .8); break; }
      case 'gun': nz(0, .14, 6000, 800, .26, {type: 'highpass', rev: .45, attack: .002}); osc('sine', 180, 36, 0, .5, .34, {attack: .002, rev: .35}); nz(0, .35, 900, 120, .12, {type: 'lowpass', rev: .4}); osc('sine', 2600, 300, .04, .6, .05, {rev: .7}); break;
      case 'wild': sfx('gun'); [659.25, 880, 1318.5].forEach((h, i) => bell(h, .12 + i * .07, .06, 1.1)); break;
      case 'free': { [196, 246.94, 293.66, 392].forEach((h, i) => brass(h, i * .14, 1.1, .13)); [392, 493.88, 587.33, 783.99].forEach((h, i) => brass(h, .6 + i * .12, 1.2, .11)); crash(.55, .09, 2.4); nz(0, 1.7, 400, 7500, .08, {attack: 1}); thud(.6, .34, 78); osc('sine', 98, 98, .6, 2, .13, {rev: .5}); [1568, 1975.5, 2349.3].forEach((h, i) => bell(h, .7 + i * .09, .05, 1.6)); break; }
      case 'big': { const ch = [[196, 293.66, 392], [220, 329.63, 440], [261.63, 392, 523.25], [293.66, 440, 587.33], [392, 587.33, 783.99]]; ch.forEach((c3, i) => c3.forEach(h => brass(h, i * .26, i === 4 ? 1.5 : .8, .105, .5))); for (let i = 0; i < 16; i++) nz(i * .045, .05, 2200, 1200, .03 + i * .004, {rev: .2}); crash(1.2, .1, 2.8); for (let i = 0; i < 22; i++) coin(.3 + i * .055, .05); thud(0, .38, 68); thud(1.2, .4, 62); break; }
      case 'collect': for (let i = 0; i < 9; i++) coin(i * .035, .055); bell(1318.5, 0, .06, .8); thud(0, .12, 220); break;
      case 'tick': coin(0, .02); break;
      case 'error': osc('square', 170, 110, 0, .22, .05, {lp: 700}); osc('square', 150, 100, .13, .22, .05, {lp: 700}); break;
    }
  }
  /* music: a looping western vamp (A minor, 8 bars). Free spins = same tune transposed up a fourth, faster, with drums, pad and brass. */
  const CH = {Am: {b: 45, v: [57, 60, 64, 69]}, F: {b: 41, v: [53, 57, 60, 65]}, G: {b: 43, v: [55, 59, 62, 67]}, Dm: {b: 38, v: [53, 57, 62, 65]}, E: {b: 40, v: [52, 56, 59, 64]}};
  const PROG = ['Am', 'Am', 'F', 'G', 'Am', 'Dm', 'F', 'E'];
  const MEL = [[[0, 76, 3], [3, 74, 1], [4, 72, 2], [6, 69, 2]], [[0, 69, 4], [4, 72, 2], [6, 71, 2]], [[0, 72, 3], [3, 69, 1], [4, 65, 2], [6, 69, 2]], [[0, 71, 3], [3, 67, 1], [4, 62, 4]],
    [[0, 76, 3], [3, 79, 1], [4, 77, 2], [6, 76, 2]], [[0, 74, 3], [3, 77, 1], [4, 76, 2], [6, 74, 2]], [[0, 72, 3], [3, 69, 1], [4, 72, 2], [6, 76, 2]], [[0, 71, 2], [2, 68, 2], [4, 71, 2], [6, 64, 2]]];
  const STRUM = {0: 1, 2: .55, 3: .8, 5: .8, 6: .6, 7: .75};
  const THEMES = {base: {bpm: 94, shift: 0}, free: {bpm: 128, shift: 5}};
  function strum(notes, t, vol, up, {dest = musicBus, lp = 3800, rev = .3} = {}) {
    const order = up ? [...notes].reverse() : notes; order.forEach((m, i) => pluck(hz(m), t + i * .014, vol * (1 - i * .04), {dest, dur: 1.4, lp, rev, pan: -.15 + i * .08}));
  }
  function harmonica(m, t, dur, vol, dest = musicBus) {
    const f = hz(m), c = audio(); if (!c) return; const at = c.currentTime + t;
    [-6, 6].forEach(dt => { const o = c.createOscillator(), l = c.createOscillator(), lg = c.createGain(), bp = c.createBiquadFilter(), g = c.createGain();
      o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = dt; l.frequency.value = 5.4; lg.gain.setValueAtTime(0, at); lg.gain.linearRampToValueAtTime(14, at + dur * .6); l.connect(lg); lg.connect(o.detune);
      bp.type = 'bandpass'; bp.frequency.value = Math.min(3200, f * 3.2); bp.Q.value = 1.6;
      g.gain.setValueAtTime(.0001, at); g.gain.linearRampToValueAtTime(vol, at + .06); g.gain.setTargetAtTime(vol * .7, at + .1, .1); g.gain.exponentialRampToValueAtTime(.0001, at + dur);
      o.connect(bp); bp.connect(g); route(g, .4, dest); o.start(at); l.start(at); o.stop(at + dur + .05); l.stop(at + dur + .05); });
    nz(t, dur, 3200, 3200, vol * .12, {dest, type: 'bandpass', q: .8, rev: .2, attack: .05});
  }
  const kick = (t, v) => { osc('sine', 150, 42, t, .18, v, {dest: musicBus, attack: .002, rev: 0}); nz(t, .02, 3000, 1000, v * .4, {dest: musicBus, rev: 0}); };
  const snare = (t, v) => { nz(t, .16, 2200, 1200, v, {dest: musicBus, q: .7, rev: .3, attack: .002}); osc('triangle', 200, 140, t, .1, v * .6, {dest: musicBus, attack: .001, rev: .1}); };
  const shaker = (t, v) => nz(t, .045, 8500, 8500, v, {type: 'highpass', dest: musicBus, rev: .05, attack: .004});
  function schedMusic() {
    if (!ctx || !musicOn || !musicMode) return; const th = THEMES[musicMode], step = 60 / th.bpm / 2, free = musicMode === 'free', sh = th.shift;
    while (nextNoteAt < ctx.currentTime + .4) {
      const t = Math.max(0, nextNoteAt - ctx.currentTime), bar = Math.floor(musicStep / 8) % 8, st = musicStep % 8, ch = CH[PROG[bar]], loop = Math.floor(musicStep / 64), swing = st % 2 ? step * .08 : 0, tt = t + swing;
      if (STRUM[st] && (free || st !== 2 || bar % 2)) strum(ch.v.map(n => n + sh), tt, (free ? .3 : .24) * STRUM[st], st === 3 || st === 5 || st === 7);
      if (st === 0 || st === 4 || (free && st % 2 === 0) || (!free && st === 6 && bar % 2)) { pluck(hz(ch.b + sh), tt, st === 0 ? .62 : .46, {dest: musicBus, dur: 1.1, lp: 700, rev: .08, bright: .497}); osc('sine', hz(ch.b + sh + 12), hz(ch.b + sh + 12), tt, .5, .06, {dest: musicBus, rev: 0}); }
      if (st === 0 || st === 4) kick(t, free ? .34 : .16);
      if (free && (st === 2 || st === 6)) snare(t, .12); else if (!free && st === 4) snare(t, .035);
      if (st % 2 === 1 || free) shaker(t, free ? .06 : .04 + (st === 3 ? .02 : 0));
      if (free && st === 0) { if (bar % 4 === 0) nz(t, 1.2, 8000, 6000, .05, {type: 'highpass', dest: musicBus, rev: .4, attack: .003}); }
      if (free && (st === 0 || st === 3) && bar % 2 === 0) ch.v.slice(1).forEach(n => osc('sawtooth', hz(n + sh), hz(n + sh), t, step * 1.6, .03, {dest: musicBus, attack: .02, lp: 2200, rev: .3}));
      if (free && st === 0) ch.v.slice(0, 3).forEach(n => osc('sawtooth', hz(n + sh - 12), hz(n + sh - 12), t, step * 8, .022, {dest: musicBus, attack: .35, lp: 800, rev: .5}));
      if (!free && st === 0 && bar === 0) osc('sine', hz(ch.b + 24), hz(ch.b + 24), t, .8, .02, {dest: musicBus, rev: .6});
      MEL[bar].forEach(([s0, m, len]) => { if (s0 === st && (loop % 2 === 1 || bar >= 4 || free)) harmonica(m + sh + (free ? 0 : 0), tt, len * step * .95, free ? .085 : .07); });
      nextNoteAt += step; musicStep++;
    }
  }
  function setMusic(modeName) {
    musicWanted = !!modeName; if (!modeName || !musicOn) { clearInterval(musicTimer); musicTimer = 0; musicMode = null; return; }
    const c = audio(); if (!c) return; if (musicMode === modeName && musicTimer) return;
    musicMode = modeName; musicStep = 0; nextNoteAt = c.currentTime + .12; clearInterval(musicTimer); musicTimer = setInterval(schedMusic, 70); schedMusic();
  }
  function duckMusic(on) { if (!ctx) return; musicBus.gain.cancelScheduledValues(ctx.currentTime); musicBus.gain.linearRampToValueAtTime(on ? .16 : .6, ctx.currentTime + .4); }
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
  async function buyFeature() {
    if (busy || mode !== 'base' || bonusPending) return;
    const cost = stakeCents() * CONFIG.featureBuyBetMultiple;
    if (state.balance < cost) { toast(`Feature Buy costs ₱${money(cost)}; your balance is too low.`); sfx('error'); return; }
    $('featureModal').classList.add('hidden'); stopAuto(); busy = true; fast = false; clearInterval(idleTimer); setControls();
    const before = state.balance; let charged = false;
    try {
      const trig = Engine.buyTrigger();                          // guaranteed 3+ Scatters: 10 spins, +2 per extra Scatter (max 16)
      setBalance(state.balance - cost); save('feature-buy', cost); charged = true;
      setLadder(1); setWinChip(0); setPlank('FEATURE BUY', {instant: true});
      await animateLanding(trig); sfx('free'); flash('gold'); shockwave(); setPlank('FREE SPINS WON!', {instant: true}); await wait(1200);
      freeLeft = trig.awarded; roundUnits = 0; freeTotalCents = 0; buyMode = true; bonusPending = true; showBonusIntro();
    } catch (err) {
      console.error('Feature buy error', err); if (charged) { setBalance(before); save('spin-refund', cost); } toast('Feature Buy could not complete. Your balance has been restored.');
    } finally { busy = false; $('spin').classList.remove('busy'); setControls(); }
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
    grid.innerHTML = CONFIG.betCents.map((c, i) => `<button data-bet-index="${i}" class="${i === betIndex ? 'sel' : ''}${c > state.balance ? ' dim' : ''}">${pesos(c / 100)}</button>`).join('');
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
    show('game'); if (!curGrid && !busy) buildReels(Engine.idleGrid()); setLadder(mode === 'free' ? CONFIG.freeSpinMultiplier : 1); setControls();
    audio(); setMusic(mode === 'free' ? 'free' : 'base'); showSplash();
    if (!busy && !bonusPending) startIdle();
  }
  const anyModalOpen = () => [...document.querySelectorAll('.modal')].some(m => !m.classList.contains('hidden'));
  function init() {
    state = loadState(); setBalance(state.balance); $('bet').textContent = money(stakeCents()); setWinChip(0);
    buildLadder(); buildReels(Engine.idleGrid()); buildPaytable(); setControls(); updateSoundButtons();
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
  const M = Math.max(1, Math.floor(N / 8)); let fb = 0; let buySpins = 0; for (let i = 0; i < M; i++) { const tr = Engine.buyTrigger(); buySpins += tr.awarded; fb += playFree(tr.awarded, 0, 'buy'); }
  const f = (x, d = 2) => +x.toFixed(d), one = n => (n ? Math.round(N / n) : null);
  const out = {spins: N, RTP_pct: f((base + fs) / N * 100), mainGameRTP_pct: f(base / N * 100), freeSpinsRTP_pct: f(fs / N * 100), hitRate_pct: f(hits / N * 100),
    freeSpinsTrigger_pct: f(trig / N * 100, 3), featureBuyRTP_pct: f(fb / M / CONFIG.featureBuyBetMultiple * 100, 1), featureBuyAvgSpinsAwarded: f(buySpins / M, 2), bigWin_oneIn: one(big), megaWin_oneIn: one(mega), superMegaWin_oneIn: one(sup)};
  console.log(JSON.stringify(out, null, 2)); return out;
}

/* ========================== BOOT ========================== */
if (typeof document !== 'undefined') bootGame();
else if (typeof module !== 'undefined') { module.exports = {CONFIG, Engine, runSimulation}; if (require.main === module) runSimulation(+process.argv[2] || 1e6, +process.argv[3] || 12345); }
