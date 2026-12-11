// Token Radar dashboard. Everything on this page comes from window.RADAR (data.js, written by
// main.ts from the sealed snapshot): the board rows, the model statistics and the farm plans.
// No network, no framework. The method section below the board states the model with the same
// computed numbers the rows carry, so the page and the board cannot drift apart.
//
// Views: launch candidates (no token recorded, not a structural product), the house watchlist,
// protocols whose token already trades, structural products, and all 758 accounted for. State
// lives in the URL hash (tab, cat, chain, conf, q, early, sort, p) so any view is linkable.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var M = DATA.method;
  var ROWS = DATA.rows;

  var TABS = [
    { id: 'candidates', label: 'Launch candidates', match: function (r) { return r.status === 'candidate' || r.status === 'watchlist'; } },
    { id: 'watchlist', label: 'Watchlist', match: function (r) { return r.status === 'watchlist'; } },
    { id: 'trading', label: 'Already trading', match: function (r) { return r.status === 'trading'; } },
    { id: 'structural', label: 'Structural', match: function (r) { return r.status === 'structural'; } },
    { id: 'all', label: 'All accounted', match: function () { return true; } },
  ];

  var state = { tab: 'candidates', q: '', cat: 'all', chain: 'all', conf: 'all', early: false, sort: 'implied', dir: -1, selected: null };

  function readHash() {
    var params = new URLSearchParams(location.hash.replace(/^#/, ''));
    if (params.get('tab')) state.tab = params.get('tab');
    if (params.get('q')) state.q = params.get('q');
    if (params.get('cat')) state.cat = params.get('cat');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('conf')) state.conf = params.get('conf');
    if (params.get('early') === '1') state.early = true;
    if (params.get('sort')) state.sort = params.get('sort');
    if (params.get('dir') === '1') state.dir = 1;
    if (params.get('p')) state.selected = params.get('p');
  }

  function writeHash() {
    var params = new URLSearchParams();
    if (state.tab !== 'candidates') params.set('tab', state.tab);
    if (state.q) params.set('q', state.q);
    if (state.cat !== 'all') params.set('cat', state.cat);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.conf !== 'all') params.set('conf', state.conf);
    if (state.early) params.set('early', '1');
    if (state.sort !== 'implied' || state.dir !== -1) { params.set('sort', state.sort); params.set('dir', String(state.dir)); }
    if (state.selected) params.set('p', state.selected);
    var hash = params.toString();
    history.replaceState(null, '', hash ? '#' + hash : location.pathname + location.search);
  }

  // -------------------------------------------------------------- formatting
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function usd(n) {
    if (n === null || n === undefined) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) {
      var millions = Math.round((n / 1e6) * 10) / 10;
      return '$' + (millions >= 100 || millions % 1 === 0 ? Math.round(millions) : millions.toFixed(1)) + 'M';
    }
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function pct(n, digits) {
    if (n === null || n === undefined) return 'n/a';
    return (n >= 0 ? '+' : '') + n.toFixed(digits === undefined ? 1 : digits) + '%';
  }
  function age(days) {
    if (days === null || days === undefined) return 'n/a';
    if (days >= 365) return (days / 365.25).toFixed(1) + 'y';
    if (days >= 30) return Math.round(days / 30.44) + 'mo';
    return days + 'd';
  }
  function mult(n) {
    if (n === null || n === undefined) return 'n/a';
    return (n < 0.01 ? n.toFixed(3) : n.toFixed(2)) + 'x';
  }
  function el(id) { return document.getElementById(id); }

  // -------------------------------------------------------------- header
  function renderHeader() {
    el('stats').innerHTML =
      stat(M.total, 'protocols accounted') +
      stat(M.candidates, 'launch candidates') +
      stat(M.watchlist + ' / ' + M.watchlist, 'watchlist covered') +
      stat(M.peers, 'peer protocols fitted');
    el('model-line').innerHTML =
      '<b>The model in one line:</b> implied value is the category peer line ' +
      '(ln market cap on ln TVL over ' + M.peers + ' token-trading peers, slope ' + M.beta.toFixed(2) +
      ', category intercepts shrunk by peer count) times damped growth, maturity and chain factors. ' +
      'Snapshot ' + esc(M.asOf) + ' from DefiLlama; watchlist floor ' + usd(M.floorUsd) + ' TVL. ' +
      'Method and cross-validated error are stated below the board.';
    function stat(value, label) {
      return '<div class="stat"><b>' + esc(value) + '</b><span>' + esc(label) + '</span></div>';
    }
  }

  function renderTabs() {
    el('tabs').innerHTML = TABS.map(function (tab) {
      var count = ROWS.filter(tab.match).length;
      var selected = state.tab === tab.id ? ' aria-selected="true"' : '';
      return '<button class="tab" data-tab="' + tab.id + '"' + selected + '>' + tab.label + '<b>' + count + '</b></button>';
    }).join('');
    Array.prototype.forEach.call(el('tabs').querySelectorAll('.tab'), function (button) {
      button.addEventListener('click', function () {
        state.tab = button.getAttribute('data-tab');
        render();
      });
    });
  }

  function renderFilters() {
    var category = el('f-category');
    if (category.options.length === 1) {
      M.categories.forEach(function (c) {
        var option = document.createElement('option');
        option.value = c.category;
        option.textContent = c.category + ' (' + c.protocols + ')';
        category.appendChild(option);
      });
      var chain = el('f-chain');
      M.chainCounts.filter(function (c) { return c.protocols >= 5; }).forEach(function (c) {
        var option = document.createElement('option');
        option.value = c.chain;
        option.textContent = c.chain + ' (' + c.protocols + ')';
        chain.appendChild(option);
      });
    }
    el('f-search').value = state.q;
    category.value = state.cat;
    el('f-chain').value = state.chain;
    el('f-confidence').value = state.conf;
    el('f-early').checked = state.early;
  }

  // -------------------------------------------------------------- board
  var COLUMNS = [
    { key: 'rank', label: 'Rank', left: true },
    { key: 'name', label: 'Protocol', left: true, sortable: false },
    { key: 'category', label: 'Category', left: true, sortable: false },
    { key: 'tvl', label: 'TVL' },
    { key: 'change7d', label: '7d' },
    { key: 'implied', label: 'Implied value' },
    { key: 'multiple', label: 'x TVL' },
    { key: 'odds', label: 'Launch odds' },
    { key: 'tier', label: 'Confidence' },
    { key: 'ageDays', label: 'Age' },
    { key: 'chains', label: 'Chains' },
  ];

  function visibleRows() {
    var tab = TABS.filter(function (t) { return t.id === state.tab; })[0] || TABS[0];
    var q = state.q.trim().toLowerCase();
    var rows = ROWS.filter(function (r) {
      if (!tab.match(r)) return false;
      if (state.cat !== 'all' && r.category !== state.cat) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) === -1) return false;
      if (state.conf !== 'all' && r.tier !== state.conf) return false;
      if (state.early && r.tvl >= M.floorUsd) return false;
      if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.indexOf(q) === -1) return false;
      return true;
    });
    var key = state.sort;
    rows.sort(function (a, b) {
      var av = key === 'chains' ? a.chains.length : a[key];
      var bv = key === 'chains' ? b.chains.length : b[key];
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (av !== bv) return (av < bv ? -1 : 1) * state.dir;
      return a.rank - b.rank;
    });
    return rows;
  }

  function badge(row) {
    if (row.status === 'watchlist') return '<span class="badge watch">WATCHLIST</span>';
    if (row.status === 'candidate' && row.tvl < M.floorUsd) return '<span class="badge early">EARLY</span>';
    if (row.status === 'structural') return '<span class="badge struct">STRUCTURAL</span>';
    if (row.status === 'trading') return '<span class="badge trade">TRADING' + (row.symbol ? ' ' + esc(row.symbol) : '') + '</span>';
    return '';
  }

  function oddsCell(row) {
    if (row.odds === null) return '<span class="dim">—</span>';
    var percent = Math.round(row.odds * 100);
    return '<span class="odds"><span class="bar"><i style="width:' + percent + '%"></i></span>' +
      '<span class="num">' + percent + '%</span></span>';
  }

  function renderBoard() {
    el('head-row').innerHTML = COLUMNS.map(function (col) {
      var arrow = state.sort === col.key ? ' <span class="arrow">' + (state.dir === -1 ? '▾' : '▴') + '</span>' : '';
      var label = col.sortable === false ? col.label : '<button data-sort="' + col.key + '">' + col.label + arrow + '</button>';
      return '<th class="' + (col.left ? 'l' : '') + '">' + label + '</th>';
    }).join('');
    Array.prototype.forEach.call(el('head-row').querySelectorAll('[data-sort]'), function (button) {
      button.addEventListener('click', function () {
        var key = button.getAttribute('data-sort');
        if (state.sort === key) state.dir = -state.dir;
        else { state.sort = key; state.dir = key === 'rank' ? 1 : -1; }
        render();
      });
    });

    var rows = visibleRows();
    el('showing').textContent = 'showing ' + rows.length + ' of ' + M.total;
    el('empty').hidden = rows.length > 0;
    el('rows').innerHTML = rows.map(function (r) {
      var change = r.change7d === null
        ? '<span class="dim">n/a</span>'
        : '<span class="' + (r.change7d >= 0 ? 'pos' : 'neg') + '">' + pct(r.change7d) + '</span>';
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.status === 'watchlist' ? ' class="watch"' : '') + '>' +
        '<td class="l rank">' + r.rank + '</td>' +
        '<td class="l proto"><b>' + esc(r.name) + '</b>' + badge(r) + '<span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td class="l cat">' + esc(r.category) + '</td>' +
        '<td class="num">' + usd(r.tvl) + '</td>' +
        '<td class="num">' + change + '</td>' +
        '<td class="num"><b>' + usd(r.implied) + '</b></td>' +
        '<td class="num">' + mult(r.multiple) + '</td>' +
        '<td>' + oddsCell(r) + '</td>' +
        '<td><span class="pill ' + r.tier + '">' + r.tier + '</span></td>' +
        '<td class="num">' + age(r.ageDays) + '</td>' +
        '<td class="num">' + r.chains.length + '</td></tr>';
    }).join('');
    Array.prototype.forEach.call(el('rows').querySelectorAll('tr'), function (tr) {
      tr.addEventListener('click', function () {
        state.selected = tr.getAttribute('data-slug');
        render();
      });
    });
  }

  // -------------------------------------------------------------- detail drawer
  function confidenceReasons(r) {
    if (r.tier === 'Observed') return 'the value is the recorded market cap, not a model estimate';
    var parts = [];
    parts.push(r.peers + ' peer' + (r.peers === 1 ? '' : 's') + ' anchor the ' + r.category + ' line');
    parts.push(usd(r.tvl) + ' of TVL backs the number');
    parts.push(r.change7d === null ? '7-day change unreported' : '7-day change reported');
    parts.push(r.ageDays === null ? 'no listing date recorded' : 'tracked for ' + age(r.ageDays));
    return parts.join('; ');
  }

  function statusLine(r) {
    if (r.status === 'watchlist') return 'Watchlist: above the ' + usd(M.floorUsd) + ' floor, no token recorded, not a wrapped or staked product.';
    if (r.status === 'candidate') return 'Launch candidate: no token recorded in the snapshot, and not a structural product.';
    if (r.status === 'structural') return 'Structural: a wrapped, staked, bridged or exchange product; a fresh launch is not the bet, so no odds are shown.';
    return 'Already trading: the token exists' + (r.symbol ? ' (' + esc(r.symbol) + ')' : '') +
      (r.tier === 'Observed' ? ' and the value shown is its recorded market cap.' : ' but the snapshot records no market cap, so the value is a model estimate.');
  }

  function renderDetail() {
    var drawer = el('drawer');
    var row = ROWS.filter(function (r) { return r.slug === state.selected; })[0];
    if (!row) {
      drawer.hidden = true;
      el('scrim').hidden = true;
      return;
    }
    var r = row;
    var breakdown;
    if (r.tier === 'Observed') {
      breakdown =
        line('Recorded market cap', usd(r.implied)) +
        line('TVL', usd(r.tvl)) +
        line('Market cap / TVL', mult(r.multiple)) +
        line('Category peers fitted', String(r.peers));
    } else {
      breakdown =
        line('TVL', usd(r.tvl)) +
        line(r.category + ' multiple at ' + usd(M.peerMedianTvl) + ' TVL (' + r.peers + ' peers)', mult(r.catMultipleRef)) +
        line('Size-curve factor at this TVL', 'x' + r.sizeFactor.toFixed(2)) +
        line('Growth factor (7d ' + pct(r.change7d) + ', damped)', 'x' + r.growthFactor.toFixed(2)) +
        line('Maturity factor (' + age(r.ageDays) + ' tracked)', 'x' + r.ageFactor.toFixed(2)) +
        line('Chain factor (' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + ')', 'x' + r.chainFactor.toFixed(2)) +
        '<tr class="total"><td>Implied value</td><td>' + usd(r.implied) + ' (' + mult(r.multiple) + ' TVL)</td></tr>';
    }
    function line(label, value) {
      return '<tr><td>' + esc(label) + '</td><td>' + esc(value) + '</td></tr>';
    }

    var oddsBlock = r.odds === null ? '' :
      '<h3>Launch odds</h3>' +
      '<p class="note"><b class="num">' + Math.round(r.odds * 100) + '%</b> of similar protocols in this snapshot ' +
      'already record a token (logistic base rate on age, TVL, chains and category; cross-validated AUC ' +
      M.oddsAuc.toFixed(2) + '). A cross-sectional share, not a promise or a timeline: age is the strongest signal, ' +
      'and ' + esc(r.name) + ' has been tracked ' + age(r.ageDays) + '.</p>';

    el('drawer-body').innerHTML =
      '<h2>' + esc(r.name) + badge(r) + '</h2>' +
      '<p class="sub">' + esc(r.category) + ' · board rank ' + r.rank + ' of ' + M.total +
      ' · <span class="mono">' + esc(r.slug) + '</span><br>' + statusLine(r) + '</p>' +
      '<div class="headline">' +
      '<div class="box"><b>' + usd(r.implied) + '</b><span>' + (r.tier === 'Observed' ? 'market cap' : 'implied value') + '</span></div>' +
      '<div class="box"><b>' + usd(r.tvl) + '</b><span>TVL, 7d ' + pct(r.change7d) + '</span></div>' +
      '<div class="box"><b>' + (r.odds === null ? '—' : Math.round(r.odds * 100) + '%') + '</b><span>launch odds</span></div>' +
      '<div class="box"><b>' + r.tier + '</b><span>confidence</span></div></div>' +
      '<h3>Valuation breakdown</h3><table class="breakdown">' + breakdown + '</table>' +
      '<p class="note">Confidence: ' + esc(confidenceReasons(r)) + '.</p>' +
      oddsBlock +
      '<h3>Farm plan</h3><ol class="steps">' +
      r.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<h3>Snapshot record</h3>' +
      '<p class="note">Chains: ' + esc(r.chains.join(', ') || 'none recorded') + '.<br>' +
      'Listed: ' + (r.listedAt ? esc(r.listedAt) + ' (' + age(r.ageDays) + ' before the snapshot)' : 'no date recorded') + '. ' +
      'Token: ' + (r.status === 'trading' ? 'recorded' + (r.symbol ? ' as ' + esc(r.symbol) : '') : 'none recorded') + '.</p>';
    drawer.hidden = false;
    el('scrim').hidden = false;
    drawer.scrollTop = 0;
  }

  // -------------------------------------------------------------- method
  function renderMethod() {
    var factor = Math.exp(M.cvMedianLogErr).toFixed(1);
    el('method').innerHTML =
      '<h2>How the radar works</h2>' +
      '<p class="lede">One sealed snapshot (' + esc(M.asOf) + ', DefiLlama), ' + M.total + ' protocols at or above $5M TVL. ' +
      'Every one is on the board: ' + M.candidates + ' launch candidates (including all ' + M.watchlist + ' watchlist protocols), ' +
      M.structural + ' structural products and ' + M.trading + ' whose token already trades. Rank is by implied value across all ' + M.total + '; ' +
      'the tabs separate still-to-come from already-trading so the candidates are never buried under giants.</p>' +
      '<div class="method-grid">' +
      card('Peer valuation',
        '<p>The peer set is the snapshot\'s own token-trading protocols with a usable market cap: <b>' + M.peers + ' peers</b>, ' +
        'with ' + M.peersExcluded + ' recorded market caps excluded as artefacts (non-positive, or a market-cap/TVL multiple outside 0.002x-20x, ' +
        'usually TVL that migrated to a newer version). Median peer multiple is <span class="mono">' + mult(M.medianMultiple) + '</span> at a ' +
        'median peer TVL of <span class="mono">' + usd(M.peerMedianTvl) + '</span>.</p>' +
        '<p>On those peers, ln(market cap) on ln(TVL) has slope <b>' + M.beta.toFixed(2) + '</b> (R² ' + M.r2.toFixed(2) + '): value grows with ' +
        'roughly the square root of TVL, so the multiple falls as protocols grow. Each category gets its own intercept, shrunk toward the ' +
        'global line by peer count (weight n/(n+6)) — a category with one peer mostly inherits the global line instead of shouting.</p>') +
      card('Adjustments and honesty',
        '<p>Three small factors sit on the category line: damped 7-day growth (0.3x the move, capped at ±30%), a maturity factor for time ' +
        'run with no token (0.88x newborn to 1.12x seasoned), and a chain premium capped at 1.08x. Every row\'s detail view shows its own factors.</p>' +
        '<p>Cross-validated on held-out peers, the typical miss is a factor of <b>' + factor + 'x</b> and ' +
        Math.round(M.cvWithin3x * 100) + '% of peers land within 3x of the line. TVL alone explains only part of market cap, ' +
        'so read implied values as orders of magnitude with a stated method, not price targets.</p>') +
      card('Launch odds',
        '<p>A logistic regression over the ' + M.oddsUniverse + ' non-structural protocols, outcome "records a token", features age, TVL, ' +
        'chain count and the category\'s leave-one-out token rate. Base rate ' + Math.round(M.oddsBaseRate * 100) + '%; cross-validated AUC <b>' +
        M.oddsAuc.toFixed(2) + '</b>, Brier ' + M.oddsBrier.toFixed(3) + ' against ' + M.oddsBaseBrier.toFixed(3) + ' for always guessing the base rate.</p>' +
        '<p>Odds are a cross-sectional share — how many similar protocols already record a token — never a timeline. ' +
        'Structural products get no odds: their token status is a design choice, not a launch decision.</p>') +
      card('Confidence and farm plans',
        '<p>Confidence grades the estimate, not the protocol: category peer count, TVL behind the number, and whether growth and age are ' +
        'reported. Recorded market caps are labelled Observed and never dressed up as model output.</p>' +
        '<p>Each of the ' + M.total + ' rows carries a farm plan generated from its category, its own chains, a ticket sized at 0.005% of its TVL ' +
        '(floored at $250, capped at $25K), its age and its token status — with cost budgets and exit triggers, and no invented points programs: ' +
        'where a plan says check for one, that check is the step.</p>') +
      '</div>' +
      '<div class="card cat-table"><h3>Category peer lines</h3>' +
      '<p>Median multiple is what peers in the category actually trade at; the shrunk line is what the model applies at the peer-median TVL of ' +
      usd(M.peerMedianTvl) + ' before the size curve. Categories with no peers inherit the global line and say so with a dash.</p>' +
      '<table><thead><tr><th class="l">Category</th><th>Protocols</th><th>Pre-token</th><th>Peers</th>' +
      '<th>Median multiple</th><th>Shrunk line</th><th>Token rate</th></tr></thead><tbody>' +
      M.categories.map(function (c) {
        return '<tr><td class="l">' + esc(c.category) + '</td><td class="num">' + c.protocols + '</td>' +
          '<td class="num">' + c.preToken + '</td><td class="num">' + c.peers + '</td>' +
          '<td class="num">' + (c.medianMultiple === null ? '—' : mult(c.medianMultiple)) + '</td>' +
          '<td class="num">' + mult(c.multipleAtRef) + '</td>' +
          '<td class="num">' + Math.round(c.tokenRate * 100) + '%</td></tr>';
      }).join('') +
      '</tbody></table></div>';
    function card(title, body) {
      return '<div class="card"><h3>' + title + '</h3>' + body + '</div>';
    }
  }

  // -------------------------------------------------------------- wiring
  function render() {
    renderTabs();
    renderFilters();
    renderBoard();
    renderDetail();
    writeHash();
  }

  el('f-search').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); writeHash(); });
  el('f-category').addEventListener('change', function (e) { state.cat = e.target.value; render(); });
  el('f-chain').addEventListener('change', function (e) { state.chain = e.target.value; render(); });
  el('f-confidence').addEventListener('change', function (e) { state.conf = e.target.value; render(); });
  el('f-early').addEventListener('change', function (e) { state.early = e.target.checked; render(); });
  function closeDetail() { state.selected = null; render(); }
  el('drawer-close').addEventListener('click', closeDetail);
  el('scrim').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.selected) closeDetail(); });

  readHash();
  renderHeader();
  renderMethod();
  render();
})();
