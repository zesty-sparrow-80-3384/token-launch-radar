// Token Launch Radar — the dashboard. Renders window.RADAR (written by
// main.ts as data.js) with no network: no fetch, no imports, no links out.
// State lives in the URL hash, so a filtered view or one protocol's detail
// is a shareable link: #tab=board|live, #q=, #cat=, #sort=, #p=<slug>.

(function () {
  'use strict';

  var data = window.RADAR;
  var meta = data.meta;
  var rows = data.rows;
  var live = data.live;

  var boardSection = document.querySelector('.board');
  var liveSection = document.getElementById('liveSection');
  var boardBody = document.getElementById('boardBody');
  var liveBody = document.getElementById('liveBody');
  var emptyState = document.getElementById('emptyState');
  var countLine = document.getElementById('countLine');
  var qInput = document.getElementById('q');
  var catSelect = document.getElementById('cat');
  var sortSelect = document.getElementById('sort');
  var tabBoard = document.getElementById('tabBoard');
  var tabLive = document.getElementById('tabLive');
  var dialog = document.getElementById('detail');
  var detailTitle = document.getElementById('detailTitle');
  var detailBody = document.getElementById('detailBody');

  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + n;
  }

  function pct(x) {
    if (x === null || x === undefined) return '\u2014';
    var sign = x > 0 ? '+' : '';
    return sign + x.toFixed(1) + '%';
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Why this rank, in one line: the two numbers the fitted curve
  // actually ranks on — the curve's effective multiple at this TVL,
  // and the value netted at the 10th percentile of held-out
  // predictions. Age and chain count no longer drive the rank.
  function whyText(r) {
    var parts = [];
    parts.push('curve multiple ' + r.fittedMultiple.toFixed(3));
    parts.push('P10 ' + money(r.p10ValueUsd));
    return parts.join(' \u00b7 ');
  }

  // A chain list that stays readable: the first few, then a count.
  // Some protocols run on forty chains; listing them all buries the dialog.
  function chainList(chains) {
    if (chains.length <= 6) return chains.join(', ');
    return chains.slice(0, 6).join(', ') + ' +' + (chains.length - 6) + ' more';
  }

  function readHash() {
    var out = { tab: 'board', q: '', cat: '', sort: 'value', p: '' };
    var raw = window.location.hash.replace(/^#/, '');
    raw.split('&').forEach(function (pair) {
      var kv = pair.split('=');
      if (kv.length !== 2) return;
      var key = decodeURIComponent(kv[0]);
      var value = decodeURIComponent(kv[1].replace(/\+/g, ' '));
      if (key in out) out[key] = value;
    });
    return out;
  }

  function writeHash(state) {
    var parts = [];
    if (state.tab !== 'board') parts.push('tab=' + state.tab);
    if (state.q) parts.push('q=' + encodeURIComponent(state.q));
    if (state.cat) parts.push('cat=' + encodeURIComponent(state.cat));
    if (state.sort !== 'value') parts.push('sort=' + state.sort);
    if (state.p) parts.push('p=' + state.p);
    var next = parts.length > 0 ? '#' + parts.join('&') : '#';
    if (window.location.hash !== next) {
      history.replaceState(null, '', next);
    }
  }

  function sortedRows(state) {
    var list = rows.slice();
    if (state.q) {
      var q = state.q.toLowerCase();
      list = list.filter(function (r) {
        return r.name.toLowerCase().indexOf(q) !== -1 || r.slug.indexOf(q) !== -1;
      });
    }
    if (state.cat) {
      list = list.filter(function (r) { return r.category === state.cat; });
    }
    var sorters = {
      value: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      growth: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); },
      age: function (a, b) { return b.age_days - a.age_days; },
      name: function (a, b) { return a.name < b.name ? -1 : 1; },
    };
    list.sort(sorters[state.sort] || sorters.value);
    return list;
  }

  function renderBoard(state) {
    var list = sortedRows(state);
    var html = '';
    list.forEach(function (r) {
      var change = r.change_7d === null
        ? '<span>\u2014</span>'
        : '<span class="' + (r.change_7d >= 0 ? 'up' : 'down') + '">' + pct(r.change_7d) + '</span>';
      html += '<tr>'
        + '<td class="num rank">' + r.rank + '</td>'
        + '<td><button type="button" class="rowlink" data-slug="' + esc(r.slug) + '">' + esc(r.name) + '</button>'
        + '<small>' + esc(r.slug) + '</small>'
        + (r.watchlist ? '<span class="tag">Watchlist</span>' : '') + '</td>'
        + '<td>' + esc(r.category || '\u2014') + '</td>'
        + '<td>' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</td>'
        + '<td class="num"><span class="money">' + money(r.tvl_usd) + '</span></td>'
        + '<td class="num">' + change + '</td>'
        + '<td class="num"><span class="money">' + money(r.implied_value_usd) + '</span></td>'
        + '<td class="why">' + esc(whyText(r)) + '</td>'
        + '</tr>';
    });
    boardBody.innerHTML = html;
    emptyState.hidden = list.length > 0;
    document.getElementById('boardTable').hidden = list.length === 0;
    countLine.textContent = list.length === rows.length
      ? rows.length + ' protocols on the board, ranked by implied value.'
      : list.length + ' of ' + rows.length + ' protocols match these filters.';
  }

  function renderLive() {
    var html = '';
    live.forEach(function (r) {
      html += '<tr>'
        + '<td><span class="name">' + esc(r.name) + '</span><small>' + esc(r.slug) + '</small></td>'
        + '<td>' + esc(r.category || '\u2014') + '</td>'
        + '<td>' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</td>'
        + '<td class="num"><span class="money">' + money(r.tvl_usd) + '</span></td>'
        + '<td class="num"><span class="money">' + money(r.mcap_usd) + '</span></td>'
        + '</tr>';
    });
    liveBody.innerHTML = html;
    countLine.textContent = live.length + ' protocols whose token already trades, by market cap. They are set aside here, never mixed into the board.';
  }

  function openDetail(slug) {
    var r = null;
    rows.forEach(function (row) { if (row.slug === slug) r = row; });
    if (!r) return;
    detailTitle.textContent = r.name;
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    detailBody.innerHTML =
      '<p>' + esc(r.category || 'No category recorded') + ' \u00b7 ' + esc(chainList(r.chains))
      + ' \u00b7 records no token \u00b7 snapshot of ' + esc(meta.as_of) + '</p>'
      + '<h3>Why rank ' + r.rank + '</h3>'
      + '<dl>'
      + '<dt>Implied value</dt><dd>' + money(r.implied_value_usd) + '</dd>'
      + '<dt>TVL</dt><dd>' + money(r.tvl_usd) + '</dd>'
      + '<dt>Curve multiple</dt><dd>' + r.fittedMultiple.toFixed(3) + ' (fitted, not a category table)</dd>'
      + '<dt>P10 value</dt><dd>' + money(r.p10ValueUsd) + ' (10th percentile of held-out predictions)</dd>'
      + '<dt>7-day change</dt><dd>' + pct(r.change_7d) + '</dd>'
      + '<dt>Tracked for</dt><dd>' + r.age_days + ' days</dd>'
      + '<dt>Chains</dt><dd>' + r.chains.length + '</dd>'
      + '</dl>'
      + '<p>Implied value = 10<sup>' + meta.fit.a.toFixed(4) + ' + ' + meta.fit.b.toFixed(4)
      + ' &times; log10 TVL</sup>.</p>'
      + '<h3>How to farm it</h3><ol>' + steps + '</ol>';
    if (!dialog.open) dialog.showModal();
    document.getElementById('closeDetail').focus();
  }

  function closeDetail() {
    if (dialog.open) dialog.close();
    var state = readHash();
    state.p = '';
    writeHash(state);
  }

  function applyState(state) {
    qInput.value = state.q;
    catSelect.value = state.cat;
    sortSelect.value = state.sort;
    var isLive = state.tab === 'live';
    tabBoard.setAttribute('aria-selected', String(!isLive));
    tabLive.setAttribute('aria-selected', String(isLive));
    boardSection.hidden = isLive;
    liveSection.hidden = !isLive;
    document.querySelector('.filters').style.display = isLive ? 'none' : '';
    if (isLive) renderLive();
    else renderBoard(state);
    if (state.p) openDetail(state.p);
    else if (dialog.open) dialog.close();
  }

  function currentState() {
    return {
      tab: tabLive.getAttribute('aria-selected') === 'true' ? 'live' : 'board',
      q: qInput.value.trim(),
      cat: catSelect.value,
      sort: sortSelect.value,
      p: readHash().p,
    };
  }

  function syncFromControls() {
    var state = currentState();
    writeHash(state);
    applyState(state);
  }

  // Category list, from the board itself, in the order it appears.
  var seenCat = {};
  rows.forEach(function (r) {
    if (r.category && !seenCat[r.category]) {
      seenCat[r.category] = true;
      var opt = document.createElement('option');
      opt.value = r.category;
      opt.textContent = r.category;
      catSelect.appendChild(opt);
    }
  });

  // The held-out check, rendered from the numbers main.ts computed at
  // build time. Nothing here is hardcoded: if the snapshot changed, the
  // line would change with it. The fitted curve is reported next to TVL
  // alone and the old category-multiple model on purpose — the check is
  // modest, and the page says so.
  var validation = meta.validation;
  var validationEl = document.getElementById('validationLine');
  if (validation) {
    var fourFold = validation.fourFold;
    var walkForward = validation.walkForward;
    var leaveOneOut = validation.leaveOneOut;
    validationEl.textContent =
      'Out-of-sample check on the ' + validation.heldOut + ' live-token protocols in board-eligible categories. '
      + 'Four folds (each held out once): the fitted curve predicts a held-out market cap with median error '
      + fourFold.loglog.medianFactorError.toFixed(1) + '\u00d7, rank correlation '
      + fourFold.loglog.spearman.toFixed(2) + ', ' + Math.round(fourFold.loglog.within2x * 100)
      + '% within 2\u00d7. Walk-forward (older protocols train, newer ones test, ' + walkForward.heldOut
      + ' held out): median error ' + walkForward.loglog.medianFactorError.toFixed(1)
      + '\u00d7, rank correlation ' + walkForward.loglog.spearman.toFixed(2) + ', '
      + Math.round(walkForward.loglog.within2x * 100) + '% within 2\u00d7. Leave-one-out ('
      + leaveOneOut.heldOut + ' held out one at a time): median error '
      + leaveOneOut.loglog.medianFactorError.toFixed(1) + '\u00d7, rank correlation '
      + leaveOneOut.loglog.spearman.toFixed(2) + ', ' + Math.round(leaveOneOut.loglog.within2x * 100)
      + '% within 2\u00d7. TVL alone: ' + fourFold.tvlOnly.medianFactorError.toFixed(1) + '\u00d7 / '
      + walkForward.tvlOnly.medianFactorError.toFixed(1) + '\u00d7 / '
      + leaveOneOut.tvlOnly.medianFactorError.toFixed(1) + '\u00d7. The old category-multiple model: '
      + fourFold.multiple.medianFactorError.toFixed(1) + '\u00d7 / '
      + walkForward.multiple.medianFactorError.toFixed(1) + '\u00d7 / '
      + leaveOneOut.multiple.medianFactorError.toFixed(1) + '\u00d7. Terms fitted and then '
      + validation.termTests.map(function (t) {
        return t.term + ' \u2014 ' + t.verdict + ' (with the term: median error '
          + t.fourFoldMedianError.toFixed(1) + '\u00d7 / ' + t.walkForwardMedianError.toFixed(1)
          + '\u00d7 / ' + t.looMedianError.toFixed(1) + '\u00d7; rank correlation '
          + t.fourFoldSpearman.toFixed(2) + ' / ' + t.walkForwardSpearman.toFixed(2) + ' / '
          + t.looSpearman.toFixed(2) + ')';
      }).join('; ') + '. The fitted curve (slope ' + meta.fit.b.toFixed(2)
      + ') is a weak prior, not a price forecast \u2014 the board ranks by the fitted curve, and every farm '
      + 'plan is netted at the leave-one-out 10th percentile (' + validation.p10Factor.toFixed(3)
      + '\u00d7 the fitted value).';
  } else {
    validationEl.textContent = 'No held-out check: this snapshot holds too few live-token protocols to split.';
  }

  document.getElementById('metaLine').textContent =
    'Snapshot of ' + meta.as_of + ' \u00b7 ' + meta.protocols + ' protocols tracked \u00b7 '
    + meta.watchlist + ' on the watchlist \u00b7 floor $' + (meta.floor_usd / 1e6).toFixed(0)
    + 'M TVL \u00b7 model ' + meta.model + '.';
  document.getElementById('footNote').textContent = meta.note;

  qInput.addEventListener('input', syncFromControls);
  catSelect.addEventListener('change', syncFromControls);
  sortSelect.addEventListener('change', syncFromControls);
  tabBoard.addEventListener('click', function () {
    var state = currentState();
    state.tab = 'board';
    state.p = '';
    writeHash(state);
    applyState(state);
  });
  tabLive.addEventListener('click', function () {
    var state = currentState();
    state.tab = 'live';
    state.p = '';
    writeHash(state);
    applyState(state);
  });
  document.getElementById('clearFilters').addEventListener('click', function () {
    history.replaceState(null, '', '#');
    applyState(readHash());
    qInput.focus();
  });
  boardBody.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-slug]');
    if (!button) return;
    var state = currentState();
    state.p = button.getAttribute('data-slug');
    writeHash(state);
    openDetail(state.p);
  });
  document.getElementById('closeDetail').addEventListener('click', closeDetail);
  dialog.addEventListener('close', function () {
    var state = readHash();
    if (state.p) {
      state.p = '';
      writeHash(state);
    }
  });
  window.addEventListener('hashchange', function () { applyState(readHash()); });

  applyState(readHash());
})();
