  var TIMEOUT_MS = 30000;
  var state = { token: null, user: null, menu: [], current: 'dashboard', loadCounter: 0, notifPollTimer: null };

  // ---------- Token storage (falls back to memory if the browser blocks it) ----------

  function saveToken(t) { try { sessionStorage.setItem('otto_token', t); } catch (e) {} }
  function loadToken() { try { return sessionStorage.getItem('otto_token'); } catch (e) { return null; } }
  function clearToken() { try { sessionStorage.removeItem('otto_token'); } catch (e) {} }

  // Per-browser convenience only: whether the sidebar shows icons only.
  function loadCollapsed() { try { return localStorage.getItem('otto_sidebar_collapsed') !== '0'; } catch (e) { return true; } }
  function saveCollapsed(v) { try { localStorage.setItem('otto_sidebar_collapsed', v ? '1' : '0'); } catch (e) {} }

  // ---------- Safe backend call ----------
  // Sends every call to the Otto backend on Cloudflare (worker.js).
  // Always ends with success, an error, or "No response" after 30 seconds.

  // Your Cloudflare Worker address (no slash at the end).
  var API_URL = 'https://otto-api.candb-otto.workers.dev';

  function callBackend(method, args, button, onSuccess, onError) {
    var finished = false;
    if (button) button.disabled = true;

    function finish(handler, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (button) button.disabled = false;
      handler(value);
    }

    var timer = setTimeout(function () {
      finish(onError, 'No response. Try again.');
    }, TIMEOUT_MS);

    // Only "get..." calls are retried automatically; a save is never sent twice.
    var canRetry = /^get/.test(method);

    function send(retriesLeft) {
      fetch(API_URL, {
        method: 'POST',
        // text/plain keeps this a "simple" request, so the browser makes one trip, not two
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ fn: method, args: args || [] })
      })
        .then(function (r) {
          if (!r.ok) throw new Error('Server error ' + r.status);
          return r.json();
        })
        .then(function (res) {
          if (res && res.success) {
            finish(onSuccess, res);
          } else {
            finish(onError, (res && res.message) || 'Unknown error');
          }
        })
        .catch(function () {
          if (finished) return;
          if (canRetry && retriesLeft > 0) {
            setTimeout(function () { send(retriesLeft - 1); }, 1500);
            return;
          }
          finish(onError, 'Could not reach the server. Check your internet connection and try again.');
        });
    }

    send(2);
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // Case-insensitive substring match against any of the given fields.
  function textMatches_(row, searchLower, fields) {
    if (!searchLower) return true;
    return fields.some(function (f) {
      return String(row[f] || '').toLowerCase().indexOf(searchLower) >= 0;
    });
  }

  // Filters a cached array by free-text search (across `fields`) and,
  // optionally, an exact match on one field (e.g. Status or Role).
  function filterRows_(rows, searchText, fields, exactValue, exactField) {
    var searchLower = String(searchText || '').trim().toLowerCase();
    return rows.filter(function (row) {
      if (exactValue && row[exactField] !== exactValue) return false;
      return textMatches_(row, searchLower, fields);
    });
  }

  // ---- Paging (10 rows per page) shared by every list page ----
  var PAGE_SIZE = 10;
  var pageState_ = {};
  function resetPage_(bodyId) { pageState_[bodyId] = 1; }

  // Renders one page of `rows` by calling renderFn(pageRows), then draws a
  // footer under the table: "Page 1 of 5", Previous/Next, and the total
  // row count ("Total: 12 of 48" when a search/filter is active; allCount
  // is the unfiltered count).
  function pagedRender_(bodyId, rows, renderFn, allCount) {
    var total = rows.length;
    var pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    var page = pageState_[bodyId] || 1;
    if (page > pages) page = pages;
    if (page < 1) page = 1;
    pageState_[bodyId] = page;
    renderFn(rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE));

    var body = document.getElementById(bodyId);
    if (!body) return;
    var wrap = body.closest('.table-wrap');
    if (!wrap) return;
    var footId = bodyId + 'Pager';
    var foot = document.getElementById(footId);
    if (!foot) {
      foot = document.createElement('div');
      foot.id = footId;
      foot.className = 'pager';
      wrap.parentNode.insertBefore(foot, wrap.nextSibling);
    }
    foot.textContent = '';
    var info = document.createElement('div');
    info.className = 'pager-info';
    var totalText = (allCount != null && allCount !== total)
      ? total + ' of ' + allCount + ' rows' : total + (total === 1 ? ' row' : ' rows');
    info.innerHTML = 'Page <b>' + page + '</b> of <b>' + pages + '</b> &nbsp;|&nbsp; Total: <b>' + totalText + '</b>';
    foot.appendChild(info);
    if (pages > 1) {
      var btns = document.createElement('div');
      btns.className = 'pager-btns';
      function goTo(n) { pageState_[bodyId] = n; pagedRender_(bodyId, rows, renderFn, allCount); }
      function mk(label, n, disabled, active) {
        var bt = document.createElement('button');
        bt.type = 'button'; bt.textContent = label; bt.disabled = !!disabled;
        if (active) bt.className = 'pager-active';
        bt.addEventListener('click', function () { goTo(n); });
        btns.appendChild(bt);
      }
      mk('\u2039 Previous', page - 1, page <= 1);
      // Numbered buttons: first, last, and a window around the current page.
      var shown = [];
      for (var n = 1; n <= pages; n++) {
        if (n === 1 || n === pages || Math.abs(n - page) <= 1) shown.push(n);
      }
      var last = 0;
      shown.forEach(function (n) {
        if (last && n - last > 1) {
          var gap = document.createElement('span');
          gap.textContent = '\u2026';
          btns.appendChild(gap);
        }
        mk(String(n), n, false, n === page);
        last = n;
      });
      mk('Next \u203A', page + 1, page >= pages);
      foot.appendChild(btns);
    }
  }


  // ---------- Extra list filters (Requested By, Date Range, Department, ...) ----------

  function toIsoLoose_(value) {
    var s = String(value || '').trim();
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) return m[3] + '-' + (m[2].length < 2 ? '0' + m[2] : m[2]) + '-' + (m[1].length < 2 ? '0' + m[1] : m[1]);
    return '';
  }

  function dateInRange_(value, fromIso, toIso) {
    if (!fromIso && !toIso) return true;
    var iso = toIsoLoose_(value);
    if (!iso) return false;
    if (fromIso && iso < fromIso) return false;
    if (toIso && iso > toIso) return false;
    return true;
  }

  function distinctValues_(rows, key) {
    var seen = {}, list = [];
    rows.forEach(function (r) {
      var v = String(r[key] || '').trim();
      if (v && !seen[v]) { seen[v] = true; list.push(v); }
    });
    return list.sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
  }

  // Refills a dropdown but keeps the person's current choice when it still exists.
  function refillKeep_(select, values, placeholder) {
    if (!select) return;
    var previous = select.value;
    fillSelect(select, values, null, null, placeholder);
    if (previous && values.indexOf(previous) >= 0) select.value = previous;
  }

  // Adds a second filter row under the search bar. defs: [{ id, label, type: 'select' | 'date' }]
  function buildExtraFilters_(listCard, defs, onChange) {
    var bar = el('div', 'filter-bar filter-bar-extra');
    defs.forEach(function (d) {
      var wrap = el('div', 'filter-field');
      var lab = el('label', '', d.label);
      lab.setAttribute('for', d.id);
      var control = d.type === 'date' ? el('input') : el('select');
      if (d.type === 'date') control.type = 'date';
      control.id = d.id;
      control.addEventListener('change', onChange);
      wrap.appendChild(lab);
      wrap.appendChild(control);
      bar.appendChild(wrap);
    });
    var clear = el('button', 'outline', 'Clear filters');
    clear.type = 'button';
    clear.addEventListener('click', function () {
      defs.forEach(function (d) { document.getElementById(d.id).value = ''; });
      onChange();
    });
    bar.appendChild(clear);
    var first = listCard.querySelector('.filter-bar');
    first.parentNode.insertBefore(bar, first.nextSibling);
  }

  // spec: { selects: [{ id, field }], dateField, fromId, toId }
  function applyExtraFilters_(rows, spec) {
    var picked = [];
    spec.selects.forEach(function (sel) {
      var e = document.getElementById(sel.id);
      if (e && e.value) picked.push({ field: sel.field, value: e.value });
    });
    var fe = document.getElementById(spec.fromId), te = document.getElementById(spec.toId);
    var from = fe ? fe.value : '', to = te ? te.value : '';
    return rows.filter(function (r) {
      for (var i = 0; i < picked.length; i++) {
        if (String(r[picked[i].field] || '').trim() !== picked[i].value) return false;
      }
      return dateInRange_(r[spec.dateField], from, to);
    });
  }

  function isAdminRole_() { return !!(state.user && (state.user.role === 'Admin' || state.user.role === 'Super_Admin')); }

  function addCellText(tr, text, cls) {
    var td = document.createElement('td');
    td.textContent = text;
    if (cls) td.className = cls;
    tr.appendChild(td);
    return td;
  }

  // A status cell rendered as a colored pill, instead of plain text, so
  // each status value reads at a glance. cls is one of the .status-*
  // classes (see requestStatusClass and friends below).
  function addStatusCell(tr, text, cls) {
    var td = document.createElement('td');
    var span = document.createElement('span');
    span.className = 'status-badge' + (cls ? ' ' + cls : '');
    span.textContent = text;
    td.appendChild(span);
    tr.appendChild(td);
    return td;
  }

  // A row-action button with its own icon and color per action kind
  // (see actionIconSvg below), so buttons doing different things are
  // visually distinct rather than a wall of identical gray buttons.
  function actionBtn_(kind, label) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'outline row-btn btn-' + kind;
    var icon = document.createElement('span');
    icon.className = 'btn-icon';
    icon.innerHTML = actionIconSvg(kind);
    btn.appendChild(icon);
    btn.appendChild(document.createTextNode(label));
    return btn;
  }

  function isSessionError(msg) {
    return String(msg).indexOf('session is invalid') >= 0;
  }

  // Converts a stored date (dd/MM/yyyy, or already yyyy-MM-dd) into the
  // yyyy-MM-dd format an <input type="date"> needs. Returns '' otherwise.
  function toIsoDateForInput_(value) {
    var s = String(value || '').trim();
    if (!s) return '';
    var iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return iso[1] + '-' + iso[2] + '-' + iso[3];
    var dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (dmy) {
      var dd = dmy[1].length === 1 ? '0' + dmy[1] : dmy[1];
      var mm = dmy[2].length === 1 ? '0' + dmy[2] : dmy[2];
      return dmy[3] + '-' + mm + '-' + dd;
    }
    return '';
  }

  // ---------- Menu icons (inline SVG, no external files) ----------

  function iconSvg(id) {
    var a = 'width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
    switch (id) {
      case 'dashboard':
        return '<svg ' + a + '><rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect></svg>';
      case 'gvRequests':
        return '<svg ' + a + '><rect x="5" y="3" width="14" height="18" rx="2"></rect><path d="M9 3v2h6V3"></path><line x1="8" y1="10" x2="16" y2="10"></line><line x1="8" y1="14" x2="16" y2="14"></line></svg>';
      case 'allocations':
        return '<svg ' + a + '><path d="M4 7h13l-3-3"></path><path d="M20 17H7l3 3"></path></svg>';
      case 'vehicles':
        return '<svg ' + a + '><path d="M3 13h11v5H3z"></path><path d="M14 13l3-4h3l1 4v5h-4"></path><circle cx="7" cy="18" r="1.6"></circle><circle cx="17" cy="18" r="1.6"></circle></svg>';
      case 'drivers':
        return '<svg ' + a + '><circle cx="12" cy="8" r="3.2"></circle><path d="M5 20c1.5-4 5-5 7-5s5.5 1 7 5"></path></svg>';
      case 'users':
        return '<svg ' + a + '><circle cx="9" cy="8" r="3"></circle><circle cx="17" cy="9" r="2.3"></circle><path d="M3 20c1-3.2 3.8-5 6-5s5 1.8 6 5"></path><path d="M15 15.2c1.8.3 3.5 1.6 4.3 4.3"></path></svg>';
      case 'newRequest':
        return '<svg ' + a + '><circle cx="12" cy="12" r="9"></circle><line x1="12" y1="8" x2="12" y2="16"></line><line x1="8" y1="12" x2="16" y2="12"></line></svg>';
      case 'myRequests':
        return '<svg ' + a + '><line x1="8" y1="6" x2="20" y2="6"></line><line x1="8" y1="12" x2="20" y2="12"></line><line x1="8" y1="18" x2="20" y2="18"></line><circle cx="4" cy="6" r="1"></circle><circle cx="4" cy="12" r="1"></circle><circle cx="4" cy="18" r="1"></circle></svg>';
      case 'pendingRequests':
        return '<svg ' + a + '><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg>';
      case 'managementReport':
        return '<svg ' + a + '><rect x="4" y="3" width="16" height="18" rx="2"></rect><polyline points="8 15 11 12 13 14 17 9"></polyline><line x1="8" y1="18" x2="16" y2="18"></line></svg>';
      case 'calculations':
        return '<svg ' + a + '><rect x="5" y="3" width="14" height="18" rx="2"></rect><rect x="8" y="6" width="8" height="4"></rect><line x1="8" y1="14" x2="8" y2="14.01"></line><line x1="12" y1="14" x2="12" y2="14.01"></line><line x1="16" y1="14" x2="16" y2="14.01"></line><line x1="8" y1="18" x2="8" y2="18.01"></line><line x1="12" y1="18" x2="16" y2="18"></line></svg>';
      case 'reports':
        return '<svg ' + a + '><line x1="4" y1="20" x2="20" y2="20"></line><rect x="6" y="11" width="3" height="7"></rect><rect x="11" y="7" width="3" height="11"></rect><rect x="16" y="14" width="3" height="4"></rect></svg>';
      case 'departments':
        return '<svg ' + a + '><rect x="4" y="10" width="6" height="10"></rect><rect x="14" y="4" width="6" height="16"></rect><line x1="7" y1="14" x2="7" y2="14.01"></line><line x1="17" y1="8" x2="17" y2="8.01"></line><line x1="17" y1="12" x2="17" y2="12.01"></line></svg>';
      case 'locations':
        return '<svg ' + a + '><path d="M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z"></path><circle cx="12" cy="10" r="2.5"></circle></svg>';
      default:
        return '<svg ' + a + '><circle cx="12" cy="12" r="9"></circle></svg>';
    }
  }

  // ---------- Action button icons (inline SVG, no external files) ----------

  function actionIconSvg(kind) {
    var a = 'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
    switch (kind) {
      case 'view':
        return '<svg ' + a + '><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
      case 'timeline':
        return '<svg ' + a + '><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg>';
      case 'edit':
        return '<svg ' + a + '><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
      case 'resetPassword':
        return '<svg ' + a + '><circle cx="7" cy="15" r="3.5"></circle><path d="M9.5 12.5 19 3"></path><path d="M15.5 6.5 18 9"></path></svg>';
      case 'allocate':
        return '<svg ' + a + '><rect x="6" y="3" width="12" height="18" rx="2"></rect><path d="M9 12l2 2 4-4"></path></svg>';
      case 'reject':
        return '<svg ' + a + '><circle cx="12" cy="12" r="9"></circle><line x1="9" y1="9" x2="15" y2="15"></line><line x1="15" y1="9" x2="9" y2="15"></line></svg>';
      case 'cancel':
        return '<svg ' + a + '><line x1="6" y1="6" x2="18" y2="18"></line><line x1="18" y1="6" x2="6" y2="18"></line></svg>';
      case 'startLoading':
        return '<svg ' + a + '><circle cx="12" cy="12" r="9"></circle><polyline points="8 12 12 16 16 12"></polyline><line x1="12" y1="8" x2="12" y2="16"></line></svg>';
      case 'endLoading':
        return '<svg ' + a + '><circle cx="12" cy="12" r="9"></circle><polyline points="8 12 11 15 16 9"></polyline></svg>';
      case 'reached':
        return '<svg ' + a + '><path d="M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z"></path><circle cx="12" cy="10" r="2.5"></circle></svg>';
      case 'startTrip':
        return '<svg ' + a + '><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>';
      case 'endTrip':
        return '<svg ' + a + '><path d="M5 3v18"></path><path d="M5 4h11l-2 4 2 4H5"></path></svg>';
      case 'export':
        return '<svg ' + a + '><path d="M12 3v12"></path><polyline points="7 10 12 15 17 10"></polyline><path d="M5 21h14"></path></svg>';
      default:
        return '<svg ' + a + '><circle cx="12" cy="12" r="9"></circle></svg>';
    }
  }

  // ---------- Excel export ----------

  // Same CSV-field escaping as the backend's exports (Exports.gs): wraps
  // a value in quotes, doubling any quote inside it, whenever it contains
  // a comma, quote, or newline.
  function csvField_(value) {
    var s = value === undefined || value === null ? '' : String(value);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function csvRow_(cells) { return cells.map(csvField_).join(','); }
  function buildCsvString_(headers, rows) {
    var lines = [];
    if (headers && headers.length) lines.push(csvRow_(headers));
    (rows || []).forEach(function (r) { lines.push(csvRow_(r)); });
    return '﻿' + lines.join('\r\n') + '\r\n';
  }
  function timestampForFileName_() {
    var d = new Date();
    function pad2(n) { return n < 10 ? '0' + n : String(n); }
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }

  // Builds a CSV entirely in the browser from whatever rows are passed in
  // (so it exports exactly what is currently on screen - search text and
  // status filter included - rather than re-fetching everything fresh
  // from the backend) and downloads it.
  function downloadCsv_(fileNameBase, headers, rows) {
    var csv = buildCsvString_(headers, rows);
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileNameBase + '_' + timestampForFileName_() + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  // A toolbar button that exports whatever rows rowsFn() returns right
  // now (the page's own currently-filtered list) as a CSV, using
  // mapperFn to turn each row object into one CSV row of cells.
  function exportRowsButton_(label, fileNameBase, headers, mapperFn, rowsFn) {
    var btn = actionBtn_('export', label);
    btn.addEventListener('click', function () {
      var rows = rowsFn();
      if (!rows.length) { window.alert('Nothing to export for the current search / filter.'); return; }
      downloadCsv_(fileNameBase, headers, rows.map(mapperFn));
    });
    return btn;
  }

  // Turns a base64 string the backend returned into a real file and
  // triggers a normal browser download for it. Nothing is written to
  // the user's Google Drive - the file only ever exists in the browser.
  function downloadBase64File_(base64, filename, mimeType) {
    var byteChars = atob(base64);
    var byteNumbers = new Array(byteChars.length);
    for (var i = 0; i < byteChars.length; i++) byteNumbers[i] = byteChars.charCodeAt(i);
    var byteArray = new Uint8Array(byteNumbers);
    var blob = new Blob([byteArray], { type: mimeType });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  // A toolbar button that calls an export* backend function and downloads
  // the .xlsx it returns. argsFn() builds the backend call's arguments
  // fresh each click, so it can include whatever filters are on screen.
  function exportButton_(label, method, argsFn) {
    var btn = actionBtn_('export', label);
    btn.addEventListener('click', function () {
      callBackend(method, argsFn(), btn,
        function (res) { downloadBase64File_(res.data.base64, res.data.fileName, res.data.mimeType); },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          window.alert(err);
        });
    });
    return btn;
  }

  // ---------- Notifications (bell icon in the topbar) ----------

  var notifCache = [];
  var notifPanelOpen = false;

  function timeAgo_(createdAt) {
    // CreatedAt is stored as "dd/MM/yyyy HH:mm:ss" (parseTimestamp_ in
    // Utils.gs understands that same format); falls back to the raw
    // string if it can't be parsed.
    var m = String(createdAt || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return createdAt || '';
    var d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
    var diffMs = Date.now() - d.getTime();
    if (diffMs < 0 || isNaN(diffMs)) return createdAt;
    var mins = Math.floor(diffMs / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return mins + 'm ago';
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + 'h ago';
    var days = Math.floor(hours / 24);
    if (days < 7) return days + 'd ago';
    return createdAt;
  }

  function renderNotifPanel() {
    var list = document.getElementById('notifList');
    list.textContent = '';

    // Only unread items are shown here - the bell is a "what's new"
    // list, not a permanent log, so reading an item (or "Mark all
    // read") clears it out of view rather than leaving it sitting
    // there with a different style.
    var unread = notifCache.filter(function (n) { return !n.isRead; });

    if (unread.length === 0) {
      list.appendChild(el('div', 'notif-empty', 'No new notifications.'));
      return;
    }

    unread.forEach(function (n) {
      var item = el('div', 'notif-item unread');
      item.appendChild(el('div', 'notif-type', n.type));
      item.appendChild(el('div', 'notif-msg', n.message));
      item.appendChild(el('div', 'notif-time', timeAgo_(n.createdAt)));
      item.addEventListener('click', function () { markOneNotificationRead_(n.notificationId); });
      list.appendChild(item);
    });
  }

  function updateNotifBadge_(unreadCount) {
    var badge = document.getElementById('notifBadge');
    if (unreadCount > 0) {
      badge.hidden = false;
      badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    } else {
      badge.hidden = true;
    }
  }

  function loadNotifications() {
    if (!state.token) return;
    callBackend('getMyNotifications', [state.token], null,
      function (res) {
        notifCache = res.data.notifications;
        updateNotifBadge_(res.data.unreadCount);
        if (notifPanelOpen) renderNotifPanel();
      },
      function (err) {
        // Silent: a background poll failing (e.g. a momentarily expired
        // session) should not interrupt whatever the user is doing.
        if (isSessionError(err)) stopNotificationPolling();
      });
  }

  function markOneNotificationRead_(notificationId) {
    callBackend('markNotificationRead', [state.token, { notificationId: notificationId }], null,
      function () { loadNotifications(); },
      function () { /* best-effort */ });
  }

  function toggleNotifPanel_() {
    notifPanelOpen = !notifPanelOpen;
    document.getElementById('notifPanel').hidden = !notifPanelOpen;
    if (notifPanelOpen) { renderNotifPanel(); loadNotifications(); }
  }

  function closeNotifPanel_() {
    notifPanelOpen = false;
    document.getElementById('notifPanel').hidden = true;
  }

  function startNotificationPolling() {
    loadNotifications();
    if (state.notifPollTimer) clearInterval(state.notifPollTimer);
    state.notifPollTimer = setInterval(loadNotifications, 45000);
  }

  function stopNotificationPolling() {
    if (state.notifPollTimer) { clearInterval(state.notifPollTimer); state.notifPollTimer = null; }
    notifCache = [];
    closeNotifPanel_();
    updateNotifBadge_(0);
  }

  document.getElementById('notifBellBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    toggleNotifPanel_();
  });
  document.getElementById('notifMarkAllBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    callBackend('markAllNotificationsRead', [state.token], null,
      function () { loadNotifications(); },
      function (err) { if (isSessionError(err)) showLogin(err); });
  });
  document.getElementById('notifPanel').addEventListener('click', function (e) { e.stopPropagation(); });
  document.addEventListener('click', function () { if (notifPanelOpen) closeNotifPanel_(); });

  // ---------- Views ----------

  function showOnly(name) {
    document.getElementById('startView').hidden = (name !== 'start');
    document.getElementById('loginView').hidden = (name !== 'login');
    document.getElementById('appView').hidden = (name !== 'app');
  }

  function showLogin(message) {
    state.token = null;
    state.user = null;
    clearToken();
    stopNotificationPolling();
    document.getElementById('password').value = '';
    document.getElementById('loginMsg').textContent = message || '';
    showOnly('login');
    document.getElementById('identifier').focus();
  }

  function showApp(user, menu) {
    state.user = user;
    state.menu = menu;

    document.getElementById('whoName').textContent = user.name;
    document.getElementById('whoRole').textContent = user.role;

    var nav = document.getElementById('nav');
    nav.textContent = '';
    menu.forEach(function (item) {
      var b = el('button', 'nav-item');
      b.type = 'button';
      b.setAttribute('data-id', item.id);
      b.title = item.label;

      var icon = el('span', 'icon');
      icon.innerHTML = iconSvg(item.id);
      b.appendChild(icon);
      b.appendChild(el('span', 'label', item.label));

      b.addEventListener('click', function () {
        closeMobileNav_();
        openPage(item.id);
      });
      nav.appendChild(b);
    });

    document.getElementById('appView').classList.toggle('collapsed', loadCollapsed());
    closeMobileNav_();
    showOnly('app');
    openPage('dashboard');
    startNotificationPolling();
  }

  // ---------- Sidebar: icon-only console by default, expandable on desktop ----------

  function isMobileNav_() { return !!(window.matchMedia && window.matchMedia('(max-width: 700px)').matches); }
  function closeMobileNav_() { document.getElementById('appView').classList.remove('mobile-open'); }
  window.addEventListener('resize', function () { if (!isMobileNav_()) closeMobileNav_(); });

  function toggleCollapse() {
    if (isMobileNav_()) {
      document.getElementById('appView').classList.toggle('mobile-open');
      return;
    }
    var collapsed = !document.getElementById('appView').classList.contains('collapsed');
    document.getElementById('appView').classList.toggle('collapsed', collapsed);
    saveCollapsed(collapsed);
  }

  // ---------- Pages ----------

  function openPage(id) {
    state.current = id;
    state.loadCounter++;

    var label = id;
    state.menu.forEach(function (item) { if (item.id === id) label = item.label; });
    document.getElementById('pageTitle').textContent = label;

    var buttons = document.getElementById('nav').querySelectorAll('.nav-item');
    for (var i = 0; i < buttons.length; i++) {
      var active = buttons[i].getAttribute('data-id') === id;
      buttons[i].classList.toggle('active', active);
      if (active) buttons[i].setAttribute('aria-current', 'page');
      else buttons[i].removeAttribute('aria-current');
    }

    if (id === 'dashboard') {
      loadDashboard();
    } else if (id === 'users') {
      loadUsers();
    } else if (id === 'departments') {
      loadDepartments();
    } else if (id === 'locations') {
      loadLocations();
    } else if (id === 'vehicles') {
      loadVehicles();
    } else if (id === 'drivers') {
      loadDrivers();
    } else if (id === 'newRequest') {
      loadNewRequest();
    } else if (id === 'myRequests') {
      loadMyRequests();
    } else if (id === 'pendingRequests') {
      loadRequestsList(true);
    } else if (id === 'gvRequests') {
      loadRequestsList(false);
    } else if (id === 'allocations') {
      loadAllocationsList();
    } else if (id === 'reports') {
      loadReports();
    } else if (id === 'managementReport') {
      loadManagementReport();
    } else if (id === 'calculations') {
      loadCalculations();
    } else {
      showPlaceholder(label);
    }
  }

  function showPlaceholder(label) {
    var page = document.getElementById('page');
    page.textContent = '';
    var box = el('section', 'card placeholder');
    box.appendChild(el('h2', '', label));
    box.appendChild(el('p', '', 'This module is built in a later phase.'));
    page.appendChild(box);
  }

  // ---------- Dashboard ----------

  function loadDashboard() {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    var refresh = el('button', 'outline', 'Refresh');
    refresh.type = 'button';
    head.appendChild(stamp);
    head.appendChild(refresh);
    page.appendChild(head);

    var body = el('div');
    body.appendChild(el('p', 'msg muted', 'Loading dashboard...'));
    page.appendChild(body);

    function load() {
      var thisLoad = ++state.loadCounter;
      body.textContent = '';
      body.appendChild(el('p', 'msg muted', 'Loading dashboard...'));

      callBackend('getDashboard', [state.token], refresh,
        function (res) {
          if (thisLoad !== state.loadCounter || state.current !== 'dashboard') return;
          stamp.textContent = 'Updated ' + res.data.generatedAt;
          renderDashboard(body, res.data);
        },
        function (err) {
          if (thisLoad !== state.loadCounter || state.current !== 'dashboard') return;
          if (isSessionError(err)) { showLogin(err); return; }
          body.textContent = '';
          body.appendChild(el('p', 'msg bad', err));
        });
    }

    refresh.addEventListener('click', load);
    load();
  }

  function renderDashboard(body, data) {
    body.textContent = '';

    var tiles = el('div', 'tiles');
    data.primary.forEach(function (c) {
      var tile = el('div', c.attention ? 'tile attention' : 'tile');
      tile.appendChild(el('div', 'tile-value', String(c.value)));
      tile.appendChild(el('div', 'tile-label', c.label));
      tile.appendChild(el('div', 'tile-hint', c.hint));
      tiles.appendChild(tile);
    });
    body.appendChild(tiles);

    var panel = el('section', 'panel');
    panel.appendChild(el('h3', '', data.secondaryTitle));
    data.secondary.forEach(function (s) {
      var row = el('div', 'stat-row');
      row.appendChild(el('span', 'label', s.label));
      row.appendChild(el('span', 'value', String(s.value)));
      panel.appendChild(row);
    });
    body.appendChild(panel);
  }

  // ---------- Users (Admin only) ----------

  function loadUsers() {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    var addBtn = el('button', 'outline', 'Add User');
    addBtn.type = 'button';
    head.appendChild(stamp);
    head.appendChild(addBtn);
    page.appendChild(head);

    var formCard = el('section', 'card');
    formCard.id = 'userFormCard';
    formCard.hidden = true;
    formCard.innerHTML =
      '<h2 id="ufTitle">Add User</h2>' +
      '<div class="form-grid">' +
        '<div><label for="ufEmployeeCode">Employee Code</label><input id="ufEmployeeCode" type="text"></div>' +
        '<div><label for="ufName">Name</label><input id="ufName" type="text"></div>' +
        '<div><label for="ufEmail">Email (optional)</label><input id="ufEmail" type="text"></div>' +
        '<div><label for="ufMobile">Mobile (optional)</label><input id="ufMobile" type="text"></div>' +
        '<div id="ufPasswordWrap"><label for="ufPassword">Password</label><input id="ufPassword" type="password" autocomplete="new-password"></div>' +
        '<div><label for="ufRole">Role</label><select id="ufRole"></select></div>' +
        '<div><label for="ufDepartment">Department (optional)</label><select id="ufDepartment"></select></div>' +
        '<div id="ufStatusWrap" hidden><label for="ufStatus">Status</label><select id="ufStatus"><option value="Active">Active</option><option value="Inactive">Inactive</option></select></div>' +
      '</div>' +
      '<div class="actions"><button type="button" id="ufSaveBtn">Save</button><button type="button" id="ufCancelBtn" class="outline">Cancel</button></div>' +
      '<p class="msg" id="ufMsg"></p>';
    page.appendChild(formCard);

    var listCard = el('section', 'card');
    listCard.innerHTML =
      '<h2>All Users</h2>' +
      '<div class="filter-bar">' +
        '<input type="text" id="usersSearch" placeholder="Search name, code, email, mobile, department...">' +
        '<select id="usersRoleFilter"></select>' +
        '<select id="usersStatusFilter"></select>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Code</th><th>Name</th><th>Email</th><th>Mobile</th><th>Role</th><th>Department</th><th>Status</th><th></th>' +
      '</tr></thead><tbody id="usersBody"></tbody></table></div>';
    page.appendChild(listCard);

    var usersCache = [];
    var rolesCache = [];
    var departmentsCache = [];

    function fillRoleSelect(select) {
      select.textContent = '';
      rolesCache.forEach(function (r) {
        var opt = document.createElement('option');
        opt.value = r;
        opt.textContent = r;
        select.appendChild(opt);
      });
    }

    // Includes Inactive departments so a user already assigned one
    // doesn't silently lose it, but labels them so that's clear.
    function fillDepartmentSelect(select, currentDepartmentId) {
      select.textContent = '';
      var ph = document.createElement('option');
      ph.value = '';
      ph.textContent = '(none)';
      select.appendChild(ph);
      departmentsCache.forEach(function (d) {
        if (!d.isActive && d.id !== currentDepartmentId) return;
        var opt = document.createElement('option');
        opt.value = d.id;
        opt.textContent = d.name + (d.isActive ? '' : ' (Inactive)');
        select.appendChild(opt);
      });
    }

    function openForm(userOrNull) {
      var editing = !!userOrNull;
      document.getElementById('ufTitle').textContent = editing ? 'Edit User' : 'Add User';
      formCard.setAttribute('data-editing-id', editing ? userOrNull.userId : '');

      document.getElementById('ufEmployeeCode').value = editing ? userOrNull.employeeCode : '';
      document.getElementById('ufEmployeeCode').disabled = editing;
      document.getElementById('ufName').value = editing ? userOrNull.name : '';
      document.getElementById('ufEmail').value = editing ? userOrNull.email : '';
      document.getElementById('ufMobile').value = editing ? userOrNull.mobile : '';
      fillDepartmentSelect(document.getElementById('ufDepartment'), editing ? userOrNull.departmentId : '');
      document.getElementById('ufDepartment').value = editing ? userOrNull.departmentId : '';

      fillRoleSelect(document.getElementById('ufRole'));
      document.getElementById('ufRole').value = editing ? userOrNull.role : (rolesCache.indexOf('GV_User') >= 0 ? 'GV_User' : (rolesCache[0] || ''));

      document.getElementById('ufPasswordWrap').hidden = editing;
      document.getElementById('ufPassword').value = '';

      document.getElementById('ufStatusWrap').hidden = !editing;
      if (editing) document.getElementById('ufStatus').value = userOrNull.status;

      var msg = document.getElementById('ufMsg');
      msg.textContent = '';
      msg.className = 'msg';

      formCard.hidden = false;
      document.getElementById('ufEmployeeCode').focus();
    }

    function closeForm() {
      formCard.hidden = true;
    }

    function saveForm() {
      var editingId = formCard.getAttribute('data-editing-id');
      var msg = document.getElementById('ufMsg');
      var saveBtn = document.getElementById('ufSaveBtn');
      msg.textContent = '';
      msg.className = 'msg';

      var payload = {
        employeeCode: document.getElementById('ufEmployeeCode').value.trim(),
        name: document.getElementById('ufName').value.trim(),
        email: document.getElementById('ufEmail').value.trim(),
        mobile: document.getElementById('ufMobile').value.trim(),
        role: document.getElementById('ufRole').value,
        departmentId: document.getElementById('ufDepartment').value
      };

      function onErr(err) {
        if (isSessionError(err)) { showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      }

      if (editingId) {
        payload.userId = editingId;
        payload.status = document.getElementById('ufStatus').value;
        callBackend('updateUser', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      } else {
        payload.password = document.getElementById('ufPassword').value;
        callBackend('createUser', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      }
    }

    function resetPassword(user) {
      var pw = window.prompt('New password (at least 6 characters) for ' + user.name + ':');
      if (pw === null) return;
      if (pw.length < 6) {
        window.alert('Password must be at least 6 characters.');
        return;
      }
      callBackend('setUserPassword', [state.token, { userId: user.userId, password: pw }], null,
        function () { window.alert('Password updated for ' + user.name + '.'); },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          window.alert(err);
        });
    }

    function renderList(rows) {
      pagedRender_('usersBody', rows, renderListPage, usersCache.length);
    }

    function renderListPage(rows) {
      var body = document.getElementById('usersBody');
      body.textContent = '';
      rows.forEach(function (u) {
        var tr = document.createElement('tr');
        addCellText(tr, u.employeeCode);
        addCellText(tr, u.name);
        addCellText(tr, u.email || '-');
        addCellText(tr, u.mobile || '-');
        addCellText(tr, u.role);
        addCellText(tr, u.department || '-');
        addStatusCell(tr, u.status, u.status === 'Active' ? 'status-active' : 'status-inactive');

        var actionsTd = document.createElement('td');
        var editBtn = actionBtn_('edit', 'Edit');
        editBtn.addEventListener('click', function () { openForm(u); });

        var pwBtn = actionBtn_('resetPassword', 'Reset password');
        pwBtn.addEventListener('click', function () { resetPassword(u); });

        actionsTd.appendChild(editBtn);
        actionsTd.appendChild(pwBtn);
        tr.appendChild(actionsTd);
        body.appendChild(tr);
      });
      if (rows.length === 0) {
        var tr2 = document.createElement('tr');
        addCellText(tr2, 'No users match your search.');
        body.appendChild(tr2);
      }
    }

    function applyFilters() {
      var search = document.getElementById('usersSearch').value;
      var role = document.getElementById('usersRoleFilter').value;
      var status = document.getElementById('usersStatusFilter').value;
      var filtered = filterRows_(usersCache, search, ['employeeCode', 'name', 'email', 'mobile', 'department'], role, 'role');
      if (status) filtered = filtered.filter(function (u) { return u.status === status; });
      renderList(filtered);
    }

    function loadList() {
      stamp.textContent = 'Loading...';
      callBackend('getUsers', [state.token], null,
        function (res) {
          usersCache = res.data.users;
          rolesCache = res.data.roles;
          departmentsCache = res.data.departments;
          stamp.textContent = usersCache.length + (usersCache.length === 1 ? ' user' : ' users');
          fillSelect(document.getElementById('usersRoleFilter'), rolesCache, null, null, 'All Roles');
          fillSelect(document.getElementById('usersStatusFilter'), ['Active', 'Inactive'], null, null, 'All Statuses');
          applyFilters();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          stamp.textContent = '';
          listCard.appendChild(el('p', 'msg bad', err));
        });
    }

    addBtn.addEventListener('click', function () { openForm(null); });
    document.getElementById('ufSaveBtn').addEventListener('click', saveForm);
    document.getElementById('ufCancelBtn').addEventListener('click', closeForm);
    document.getElementById('usersSearch').addEventListener('input', function () { resetPage_('usersBody'); applyFilters(); });
    document.getElementById('usersRoleFilter').addEventListener('change', function () { resetPage_('usersBody'); applyFilters(); });
    document.getElementById('usersStatusFilter').addEventListener('change', function () { resetPage_('usersBody'); applyFilters(); });

    loadList();
  }

  // ---------- Departments (Admin) ----------

  function loadDepartments() {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    var addBtn = el('button', 'outline', 'Add Department');
    addBtn.type = 'button';
    head.appendChild(stamp);
    head.appendChild(addBtn);
    page.appendChild(head);

    var formCard = el('section', 'card');
    formCard.hidden = true;
    formCard.innerHTML =
      '<h2 id="dfTitle">Add Department</h2>' +
      '<div class="form-grid">' +
        '<div><label for="dfName">Department Name</label><input id="dfName" type="text"></div>' +
        '<div><label for="dfStatus">Status</label><select id="dfStatus"><option value="true">Active</option><option value="false">Inactive</option></select></div>' +
        '<div><label for="dfRemarks">Remarks (optional)</label><input id="dfRemarks" type="text"></div>' +
      '</div>' +
      '<div class="actions"><button type="button" id="dfSaveBtn">Save</button><button type="button" id="dfCancelBtn" class="outline">Cancel</button></div>' +
      '<p class="msg" id="dfMsg"></p>';
    page.appendChild(formCard);

    var listCard = el('section', 'card');
    listCard.innerHTML =
      '<h2>All Departments</h2>' +
      '<div class="filter-bar">' +
        '<input type="text" id="deptSearch" placeholder="Search department name, remarks...">' +
        '<select id="deptStatusFilter"></select>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Department ID</th><th>Department Name</th><th>Status</th><th>Remarks</th><th></th>' +
      '</tr></thead><tbody id="deptBody"></tbody></table></div>';
    page.appendChild(listCard);

    var deptCache = [];

    function openForm(deptOrNull) {
      var editing = !!deptOrNull;
      document.getElementById('dfTitle').textContent = editing ? 'Edit Department' : 'Add Department';
      formCard.setAttribute('data-editing-id', editing ? deptOrNull.departmentId : '');

      document.getElementById('dfName').value = editing ? deptOrNull.departmentName : '';
      document.getElementById('dfStatus').value = editing ? String(deptOrNull.isActive) : 'true';
      document.getElementById('dfRemarks').value = editing ? deptOrNull.remarks : '';

      var msg = document.getElementById('dfMsg');
      msg.textContent = '';
      msg.className = 'msg';

      formCard.hidden = false;
      document.getElementById('dfName').focus();
    }

    function closeForm() { formCard.hidden = true; }

    function saveForm() {
      var editingId = formCard.getAttribute('data-editing-id');
      var msg = document.getElementById('dfMsg');
      var saveBtn = document.getElementById('dfSaveBtn');
      msg.textContent = '';
      msg.className = 'msg';

      var payload = {
        departmentName: document.getElementById('dfName').value.trim(),
        isActive: document.getElementById('dfStatus').value === 'true',
        remarks: document.getElementById('dfRemarks').value.trim()
      };

      function onErr(err) {
        if (isSessionError(err)) { showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      }

      if (editingId) {
        payload.departmentId = editingId;
        callBackend('updateDepartment', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      } else {
        callBackend('createDepartment', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      }
    }

    function renderList(rows) {
      pagedRender_('deptBody', rows, renderListPage, deptCache.length);
    }

    function renderListPage(rows) {
      var body = document.getElementById('deptBody');
      body.textContent = '';
      rows.forEach(function (d) {
        var tr = document.createElement('tr');
        addCellText(tr, d.departmentId);
        addCellText(tr, d.departmentName);
        addStatusCell(tr, d.isActive ? 'Active' : 'Inactive', d.isActive ? 'status-active' : 'status-inactive');
        addCellText(tr, d.remarks || '-');

        var actionsTd = document.createElement('td');
        var editBtn = actionBtn_('edit', 'Edit');
        editBtn.addEventListener('click', function () { openForm(d); });
        actionsTd.appendChild(editBtn);
        tr.appendChild(actionsTd);
        body.appendChild(tr);
      });
      if (rows.length === 0) {
        var tr2 = document.createElement('tr');
        addCellText(tr2, 'No departments match your search.');
        body.appendChild(tr2);
      }
    }

    function applyFilters() {
      var search = document.getElementById('deptSearch').value;
      var status = document.getElementById('deptStatusFilter').value;
      var filtered = filterRows_(deptCache, search, ['departmentName', 'remarks']);
      if (status) filtered = filtered.filter(function (d) { return String(d.isActive) === status; });
      renderList(filtered);
    }

    function loadList() {
      stamp.textContent = 'Loading...';
      callBackend('getDepartments', [state.token], null,
        function (res) {
          deptCache = res.data.departments;
          stamp.textContent = deptCache.length + (deptCache.length === 1 ? ' department' : ' departments');
          fillSelect(document.getElementById('deptStatusFilter'), [{ v: 'true', l: 'Active' }, { v: 'false', l: 'Inactive' }], 'v', 'l', 'All Statuses');
          applyFilters();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          stamp.textContent = '';
          listCard.appendChild(el('p', 'msg bad', err));
        });
    }

    addBtn.addEventListener('click', function () { openForm(null); });
    document.getElementById('dfSaveBtn').addEventListener('click', saveForm);
    document.getElementById('dfCancelBtn').addEventListener('click', closeForm);
    document.getElementById('deptSearch').addEventListener('input', function () { resetPage_('deptBody'); applyFilters(); });
    document.getElementById('deptStatusFilter').addEventListener('change', function () { resetPage_('deptBody'); applyFilters(); });

    loadList();
  }

  // ---------- Locations (Admin) ----------

  function loadLocations() {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    var addBtn = el('button', 'outline', 'Add Location');
    addBtn.type = 'button';
    head.appendChild(stamp);
    head.appendChild(addBtn);
    page.appendChild(head);

    var formCard = el('section', 'card');
    formCard.hidden = true;
    formCard.innerHTML =
      '<h2 id="lfTitle">Add Location</h2>' +
      '<div class="form-grid">' +
        '<div><label for="lfName">Location Name</label><input id="lfName" type="text"></div>' +
        '<div><label for="lfCode">Location Code (optional)</label><input id="lfCode" type="text"></div>' +
        '<div><label for="lfType">Location Type (optional)</label><input id="lfType" type="text" placeholder="e.g. Plant, Warehouse, Office"></div>' +
        '<div><label for="lfStatus">Status</label><select id="lfStatus"><option value="true">Active</option><option value="false">Inactive</option></select></div>' +
        '<div><label for="lfAddress">Address (optional)</label><input id="lfAddress" type="text"></div>' +
        '<div><label for="lfRemarks">Remarks (optional)</label><input id="lfRemarks" type="text"></div>' +
      '</div>' +
      '<div class="actions"><button type="button" id="lfSaveBtn">Save</button><button type="button" id="lfCancelBtn" class="outline">Cancel</button></div>' +
      '<p class="msg" id="lfMsg"></p>';
    page.appendChild(formCard);

    var listCard = el('section', 'card');
    listCard.innerHTML =
      '<h2>All Locations</h2>' +
      '<div class="filter-bar">' +
        '<input type="text" id="locSearch" placeholder="Search name, code, type, address...">' +
        '<select id="locStatusFilter"></select>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Location ID</th><th>Name</th><th>Code</th><th>Type</th><th>Address</th><th>Status</th><th>Remarks</th><th></th>' +
      '</tr></thead><tbody id="locBody"></tbody></table></div>';
    page.appendChild(listCard);

    var locCache = [];

    function openForm(locOrNull) {
      var editing = !!locOrNull;
      document.getElementById('lfTitle').textContent = editing ? 'Edit Location' : 'Add Location';
      formCard.setAttribute('data-editing-id', editing ? locOrNull.locationId : '');

      document.getElementById('lfName').value = editing ? locOrNull.locationName : '';
      document.getElementById('lfCode').value = editing ? locOrNull.locationCode : '';
      document.getElementById('lfType').value = editing ? locOrNull.locationType : '';
      document.getElementById('lfStatus').value = editing ? String(locOrNull.isActive) : 'true';
      document.getElementById('lfAddress').value = editing ? locOrNull.address : '';
      document.getElementById('lfRemarks').value = editing ? locOrNull.remarks : '';

      var msg = document.getElementById('lfMsg');
      msg.textContent = '';
      msg.className = 'msg';

      formCard.hidden = false;
      document.getElementById('lfName').focus();
    }

    function closeForm() { formCard.hidden = true; }

    function saveForm() {
      var editingId = formCard.getAttribute('data-editing-id');
      var msg = document.getElementById('lfMsg');
      var saveBtn = document.getElementById('lfSaveBtn');
      msg.textContent = '';
      msg.className = 'msg';

      var payload = {
        locationName: document.getElementById('lfName').value.trim(),
        locationCode: document.getElementById('lfCode').value.trim(),
        locationType: document.getElementById('lfType').value.trim(),
        isActive: document.getElementById('lfStatus').value === 'true',
        address: document.getElementById('lfAddress').value.trim(),
        remarks: document.getElementById('lfRemarks').value.trim()
      };

      function onErr(err) {
        if (isSessionError(err)) { showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      }

      if (editingId) {
        payload.locationId = editingId;
        callBackend('updateLocation', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      } else {
        callBackend('createLocation', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      }
    }

    function renderList(rows) {
      pagedRender_('locBody', rows, renderListPage, locCache.length);
    }

    function renderListPage(rows) {
      var body = document.getElementById('locBody');
      body.textContent = '';
      rows.forEach(function (l) {
        var tr = document.createElement('tr');
        addCellText(tr, l.locationId);
        addCellText(tr, l.locationName);
        addCellText(tr, l.locationCode || '-');
        addCellText(tr, l.locationType || '-');
        addCellText(tr, l.address || '-');
        addStatusCell(tr, l.isActive ? 'Active' : 'Inactive', l.isActive ? 'status-active' : 'status-inactive');
        addCellText(tr, l.remarks || '-');

        var actionsTd = document.createElement('td');
        var editBtn = actionBtn_('edit', 'Edit');
        editBtn.addEventListener('click', function () { openForm(l); });
        actionsTd.appendChild(editBtn);
        tr.appendChild(actionsTd);
        body.appendChild(tr);
      });
      if (rows.length === 0) {
        var tr2 = document.createElement('tr');
        addCellText(tr2, 'No locations match your search.');
        body.appendChild(tr2);
      }
    }

    function applyFilters() {
      var search = document.getElementById('locSearch').value;
      var status = document.getElementById('locStatusFilter').value;
      var filtered = filterRows_(locCache, search, ['locationName', 'locationCode', 'locationType', 'address', 'remarks']);
      if (status) filtered = filtered.filter(function (l) { return String(l.isActive) === status; });
      renderList(filtered);
    }

    function loadList() {
      stamp.textContent = 'Loading...';
      callBackend('getLocations', [state.token], null,
        function (res) {
          locCache = res.data.locations;
          stamp.textContent = locCache.length + (locCache.length === 1 ? ' location' : ' locations');
          fillSelect(document.getElementById('locStatusFilter'), [{ v: 'true', l: 'Active' }, { v: 'false', l: 'Inactive' }], 'v', 'l', 'All Statuses');
          applyFilters();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          stamp.textContent = '';
          listCard.appendChild(el('p', 'msg bad', err));
        });
    }

    addBtn.addEventListener('click', function () { openForm(null); });
    document.getElementById('lfSaveBtn').addEventListener('click', saveForm);
    document.getElementById('lfCancelBtn').addEventListener('click', closeForm);
    document.getElementById('locSearch').addEventListener('input', function () { resetPage_('locBody'); applyFilters(); });
    document.getElementById('locStatusFilter').addEventListener('change', function () { resetPage_('locBody'); applyFilters(); });

    loadList();
  }

  // ---------- Vehicles (Admin and FD_User) ----------

  function loadVehicles() {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    var addBtn = el('button', 'outline', 'Add Vehicle');
    addBtn.type = 'button';
    head.appendChild(stamp);
    head.appendChild(addBtn);
    page.appendChild(head);

    var formCard = el('section', 'card');
    formCard.id = 'vehicleFormCard';
    formCard.hidden = true;
    formCard.innerHTML =
      '<h2 id="vfTitle">Add Vehicle</h2>' +
      '<div class="form-grid">' +
        '<div><label for="vfVehicleNo">Vehicle No</label><input id="vfVehicleNo" type="text"></div>' +
        '<div><label for="vfType">Type</label><select id="vfType"></select></div>' +
        '<div><label for="vfSubType">Sub Type (optional)</label><input id="vfSubType" type="text"></div>' +
        '<div><label for="vfCapacity">Capacity</label><input id="vfCapacity" type="number" min="1" step="1"></div>' +
        '<div><label for="vfLocation">Current Location (optional)</label><select id="vfLocation"></select></div>' +
        '<div><label for="vfStatus">Status</label><select id="vfStatus"></select><p class="hint" id="vfStatusHint" hidden>A new vehicle always starts as Available.</p></div>' +
        '<div><label for="vfActiveFrom">Active From (optional)</label><input id="vfActiveFrom" type="date"></div>' +
        '<div><label for="vfRemarks">Remarks (optional)</label><input id="vfRemarks" type="text"></div>' +
      '</div>' +
      '<p class="hint">Allocated and On Trip are normally set automatically once the Allocations and Trip modules are built. Set them here only to correct a stuck record.</p>' +
      '<div class="actions"><button type="button" id="vfSaveBtn">Save</button><button type="button" id="vfCancelBtn" class="outline">Cancel</button></div>' +
      '<p class="msg" id="vfMsg"></p>';
    page.appendChild(formCard);

    var listCard = el('section', 'card');
    listCard.innerHTML =
      '<h2>All Vehicles</h2>' +
      '<div class="filter-bar">' +
        '<input type="text" id="vehiclesSearch" placeholder="Search vehicle no, type, location...">' +
        '<select id="vehiclesStatusFilter"></select>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Vehicle No</th><th>Type</th><th>Capacity</th><th>Location</th><th>Status</th><th>Active From</th><th>Remarks</th><th></th>' +
      '</tr></thead><tbody id="vehiclesBody"></tbody></table></div>';
    page.appendChild(listCard);

    var vehiclesCache = [];
    var statusesCache = [];
    var typesCache = [];
    var locationsCache = [];

    // Fills a dropdown from a list of names. If the record already holds a
    // value that is no longer in the list, it is kept as an extra choice so
    // editing an older vehicle never loses its current value.
    function fillNameSelect(select, names, currentValue, placeholder) {
      select.textContent = '';
      if (placeholder !== null) {
        var blank = document.createElement('option');
        blank.value = '';
        blank.textContent = placeholder;
        select.appendChild(blank);
      }
      var list = names.slice();
      if (currentValue && list.indexOf(currentValue) < 0) list.push(currentValue);
      list.forEach(function (n) {
        var opt = document.createElement('option');
        opt.value = n;
        opt.textContent = n;
        select.appendChild(opt);
      });
      select.value = currentValue || '';
    }

    function fillStatusSelect(select) {
      select.textContent = '';
      statusesCache.forEach(function (s) {
        var opt = document.createElement('option');
        opt.value = s;
        opt.textContent = s;
        select.appendChild(opt);
      });
    }

    function openForm(vehicleOrNull) {
      var editing = !!vehicleOrNull;
      document.getElementById('vfTitle').textContent = editing ? 'Edit Vehicle' : 'Add Vehicle';
      formCard.setAttribute('data-editing-id', editing ? vehicleOrNull.vehicleId : '');

      document.getElementById('vfVehicleNo').value = editing ? vehicleOrNull.vehicleNo : '';
      fillNameSelect(document.getElementById('vfType'), typesCache, editing ? vehicleOrNull.type : '', 'Select a type');
      document.getElementById('vfSubType').value = editing ? vehicleOrNull.subType : '';
      document.getElementById('vfCapacity').value = editing ? vehicleOrNull.capacity : '';
      fillNameSelect(document.getElementById('vfLocation'), locationsCache, editing ? vehicleOrNull.currentLocation : '', 'Select a location');
      document.getElementById('vfRemarks').value = editing ? vehicleOrNull.remarks : '';
      document.getElementById('vfActiveFrom').value = editing ? toIsoDateForInput_(vehicleOrNull.activeFrom) : '';

      fillStatusSelect(document.getElementById('vfStatus'));
      document.getElementById('vfStatus').value = editing ? vehicleOrNull.status : 'Available';
      // New vehicle: Status is fixed to Available. Editing: it can be changed.
      document.getElementById('vfStatus').disabled = !editing;
      document.getElementById('vfStatusHint').hidden = editing;

      var msg = document.getElementById('vfMsg');
      msg.textContent = '';
      msg.className = 'msg';

      formCard.hidden = false;
      document.getElementById('vfVehicleNo').focus();
    }

    function closeForm() {
      formCard.hidden = true;
    }

    function saveForm() {
      var editingId = formCard.getAttribute('data-editing-id');
      var msg = document.getElementById('vfMsg');
      var saveBtn = document.getElementById('vfSaveBtn');
      msg.textContent = '';
      msg.className = 'msg';

      var payload = {
        vehicleNo: document.getElementById('vfVehicleNo').value.trim(),
        type: document.getElementById('vfType').value.trim(),
        subType: document.getElementById('vfSubType').value.trim(),
        capacity: document.getElementById('vfCapacity').value.trim(),
        currentLocation: document.getElementById('vfLocation').value.trim(),
        status: document.getElementById('vfStatus').value,
        activeFrom: document.getElementById('vfActiveFrom').value,
        remarks: document.getElementById('vfRemarks').value.trim()
      };

      function onErr(err) {
        if (isSessionError(err)) { showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      }

      if (editingId) {
        payload.vehicleId = editingId;
        callBackend('updateVehicle', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      } else {
        callBackend('createVehicle', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      }
    }

    function statusClass(status) {
      if (status === 'Available') return 'status-available';
      if (status === 'Allocated') return 'status-allocated';
      if (status === 'On Trip') return 'status-ontrip';
      if (status === 'Maintenance') return 'status-maintenance';
      if (status === 'Inactive') return 'status-inactive';
      return '';
    }

    function renderList(rows) {
      pagedRender_('vehiclesBody', rows, renderListPage, vehiclesCache.length);
    }

    function renderListPage(rows) {
      var body = document.getElementById('vehiclesBody');
      body.textContent = '';
      rows.forEach(function (v) {
        var tr = document.createElement('tr');
        addCellText(tr, v.vehicleNo);
        addCellText(tr, v.type + (v.subType ? ' / ' + v.subType : ''));
        addCellText(tr, String(v.capacity));
        addCellText(tr, v.currentLocation || '-');
        addStatusCell(tr, v.status, statusClass(v.status));
        addCellText(tr, v.activeFrom || '-');
        addCellText(tr, v.remarks || '-');

        var actionsTd = document.createElement('td');
        var editBtn = actionBtn_('edit', 'Edit');
        editBtn.addEventListener('click', function () { openForm(v); });
        actionsTd.appendChild(editBtn);
        tr.appendChild(actionsTd);
        body.appendChild(tr);
      });
      if (rows.length === 0) {
        var tr2 = document.createElement('tr');
        addCellText(tr2, 'No vehicles match your search.');
        body.appendChild(tr2);
      }
    }

    function applyFilters() {
      var search = document.getElementById('vehiclesSearch').value;
      var status = document.getElementById('vehiclesStatusFilter').value;
      renderList(filterRows_(vehiclesCache, search, ['vehicleNo', 'type', 'subType', 'currentLocation', 'remarks'], status, 'status'));
    }

    function loadList() {
      stamp.textContent = 'Loading...';
      callBackend('getVehicles', [state.token], null,
        function (res) {
          vehiclesCache = res.data.vehicles;
          statusesCache = res.data.statuses;
          typesCache = res.data.types || [];
          locationsCache = res.data.locations || [];
          stamp.textContent = vehiclesCache.length + (vehiclesCache.length === 1 ? ' vehicle' : ' vehicles');
          fillSelect(document.getElementById('vehiclesStatusFilter'), statusesCache, null, null, 'All Statuses');
          applyFilters();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          stamp.textContent = '';
          listCard.appendChild(el('p', 'msg bad', err));
        });
    }

    addBtn.addEventListener('click', function () { openForm(null); });
    document.getElementById('vfSaveBtn').addEventListener('click', saveForm);
    document.getElementById('vfCancelBtn').addEventListener('click', closeForm);
    document.getElementById('vehiclesSearch').addEventListener('input', function () { resetPage_('vehiclesBody'); applyFilters(); });
    document.getElementById('vehiclesStatusFilter').addEventListener('change', function () { resetPage_('vehiclesBody'); applyFilters(); });

    loadList();
  }

  // ---------- Drivers (Admin and FD_User) ----------

  function loadDrivers() {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    var addBtn = el('button', 'outline', 'Add Driver');
    addBtn.type = 'button';
    head.appendChild(stamp);
    head.appendChild(addBtn);
    page.appendChild(head);

    var formCard = el('section', 'card');
    formCard.id = 'driverFormCard';
    formCard.hidden = true;
    formCard.innerHTML =
      '<h2 id="dfTitle">Add Driver</h2>' +
      '<div class="form-grid">' +
        '<div><label for="dfName">Driver Name</label><input id="dfName" type="text"></div>' +
        '<div><label for="dfEmployeeCode">Employee Code (optional)</label><input id="dfEmployeeCode" type="text"></div>' +
        '<div><label for="dfMobile">Mobile</label><input id="dfMobile" type="text"></div>' +
        '<div><label for="dfLicenseNo">License No</label><input id="dfLicenseNo" type="text"></div>' +
        '<div><label for="dfLicenseExpiry">License Expiry</label><input id="dfLicenseExpiry" type="date"></div>' +
        '<div><label for="dfStatus">Status</label><select id="dfStatus"></select></div>' +
        '<div><label for="dfRemarks">Remarks (optional)</label><input id="dfRemarks" type="text"></div>' +
      '</div>' +
      '<p class="hint">Allocated and On Trip are normally set automatically once the Allocations and Trip modules are built. Set them here only to correct a stuck record.</p>' +
      '<div class="actions"><button type="button" id="dfSaveBtn">Save</button><button type="button" id="dfCancelBtn" class="outline">Cancel</button></div>' +
      '<p class="msg" id="dfMsg"></p>';
    page.appendChild(formCard);

    var listCard = el('section', 'card');
    listCard.innerHTML =
      '<h2>All Drivers</h2>' +
      '<div class="filter-bar">' +
        '<input type="text" id="driversSearch" placeholder="Search emp code, name, mobile, license no...">' +
        '<select id="driversStatusFilter"></select>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Emp Code</th><th>Name</th><th>Mobile</th><th>License No</th><th>License Expiry</th><th>Status</th><th>Remarks</th><th></th>' +
      '</tr></thead><tbody id="driversBody"></tbody></table></div>';
    page.appendChild(listCard);

    var driversCache = [];
    var statusesCache = [];

    function fillStatusSelect(select) {
      select.textContent = '';
      statusesCache.forEach(function (s) {
        var opt = document.createElement('option');
        opt.value = s;
        opt.textContent = s;
        select.appendChild(opt);
      });
    }

    function openForm(driverOrNull) {
      var editing = !!driverOrNull;
      document.getElementById('dfTitle').textContent = editing ? 'Edit Driver' : 'Add Driver';
      formCard.setAttribute('data-editing-id', editing ? driverOrNull.driverId : '');

      document.getElementById('dfName').value = editing ? driverOrNull.driverName : '';
      document.getElementById('dfEmployeeCode').value = editing ? driverOrNull.employeeCode : '';
      document.getElementById('dfMobile').value = editing ? driverOrNull.mobile : '';
      document.getElementById('dfLicenseNo').value = editing ? driverOrNull.licenseNo : '';
      document.getElementById('dfLicenseExpiry').value = editing ? toIsoDateForInput_(driverOrNull.licenseExpiry) : '';
      document.getElementById('dfRemarks').value = editing ? driverOrNull.remarks : '';

      fillStatusSelect(document.getElementById('dfStatus'));
      document.getElementById('dfStatus').value = editing ? driverOrNull.status : 'Available';

      var msg = document.getElementById('dfMsg');
      msg.textContent = '';
      msg.className = 'msg';

      formCard.hidden = false;
      document.getElementById('dfName').focus();
    }

    function closeForm() {
      formCard.hidden = true;
    }

    function saveForm() {
      var editingId = formCard.getAttribute('data-editing-id');
      var msg = document.getElementById('dfMsg');
      var saveBtn = document.getElementById('dfSaveBtn');
      msg.textContent = '';
      msg.className = 'msg';

      var payload = {
        driverName: document.getElementById('dfName').value.trim(),
        employeeCode: document.getElementById('dfEmployeeCode').value.trim(),
        mobile: document.getElementById('dfMobile').value.trim(),
        licenseNo: document.getElementById('dfLicenseNo').value.trim(),
        licenseExpiry: document.getElementById('dfLicenseExpiry').value,
        status: document.getElementById('dfStatus').value,
        remarks: document.getElementById('dfRemarks').value.trim()
      };

      function onErr(err) {
        if (isSessionError(err)) { showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      }

      if (editingId) {
        payload.driverId = editingId;
        callBackend('updateDriver', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      } else {
        callBackend('createDriver', [state.token, payload], saveBtn,
          function () { closeForm(); loadList(); }, onErr);
      }
    }

    function statusClass(status) {
      if (status === 'Available') return 'status-available';
      if (status === 'Allocated') return 'status-allocated';
      if (status === 'On Trip') return 'status-ontrip';
      if (status === 'Leave') return 'status-leave';
      if (status === 'Inactive') return 'status-inactive';
      return '';
    }

    function isExpirySoon(iso) {
      if (!iso) return false;
      var days = (new Date(iso + 'T00:00:00') - new Date()) / 86400000;
      return days < 30;
    }

    function renderList(rows) {
      pagedRender_('driversBody', rows, renderListPage, driversCache.length);
    }

    function renderListPage(rows) {
      var body = document.getElementById('driversBody');
      body.textContent = '';
      rows.forEach(function (d) {
        var tr = document.createElement('tr');
        addCellText(tr, d.employeeCode || '-');
        addCellText(tr, d.driverName);
        addCellText(tr, d.mobile);
        addCellText(tr, d.licenseNo);
        addCellText(tr, d.licenseExpiry || '-', isExpirySoon(toIsoDateForInput_(d.licenseExpiry)) ? 'bad' : '');
        addStatusCell(tr, d.status, statusClass(d.status));
        addCellText(tr, d.remarks || '-');

        var actionsTd = document.createElement('td');
        var editBtn = actionBtn_('edit', 'Edit');
        editBtn.addEventListener('click', function () { openForm(d); });
        actionsTd.appendChild(editBtn);
        tr.appendChild(actionsTd);
        body.appendChild(tr);
      });
      if (rows.length === 0) {
        var tr2 = document.createElement('tr');
        addCellText(tr2, 'No drivers match your search.');
        body.appendChild(tr2);
      }
    }

    function applyFilters() {
      var search = document.getElementById('driversSearch').value;
      var status = document.getElementById('driversStatusFilter').value;
      renderList(filterRows_(driversCache, search, ['employeeCode', 'driverName', 'mobile', 'licenseNo', 'remarks'], status, 'status'));
    }

    function loadList() {
      stamp.textContent = 'Loading...';
      callBackend('getDrivers', [state.token], null,
        function (res) {
          driversCache = res.data.drivers;
          statusesCache = res.data.statuses;
          stamp.textContent = driversCache.length + (driversCache.length === 1 ? ' driver' : ' drivers');
          fillSelect(document.getElementById('driversStatusFilter'), statusesCache, null, null, 'All Statuses');
          applyFilters();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          stamp.textContent = '';
          listCard.appendChild(el('p', 'msg bad', err));
        });
    }

    addBtn.addEventListener('click', function () { openForm(null); });
    document.getElementById('dfSaveBtn').addEventListener('click', saveForm);
    document.getElementById('dfCancelBtn').addEventListener('click', closeForm);
    document.getElementById('driversSearch').addEventListener('input', function () { resetPage_('driversBody'); applyFilters(); });
    document.getElementById('driversStatusFilter').addEventListener('change', function () { resetPage_('driversBody'); applyFilters(); });

    loadList();
  }

  // ---------- GV Requests: shared helpers ----------

  function requestStatusClass(status) {
    if (status === 'Pending' || status === 'Approved') return 'status-pending';
    if (status === 'Allocated') return 'status-allocated';
    if (status === 'Reached') return 'status-reached';
    if (status === 'Loading') return 'status-loading';
    if (status === 'On Trip') return 'status-ontrip';
    if (status === 'Completed') return 'status-completed';
    if (status === 'Cancelled') return 'status-cancelled';
    if (status === 'Rejected') return 'status-rejected';
    return '';
  }

  // Combines "dd/MM/yyyy" and "hh:mm AM/PM" (a request's own fields)
  // into the "yyyy-MM-ddTHH:mm" value a datetime-local input needs.
  function combineForDateTimeLocal(dateStr, timeStr) {
    var dm = String(dateStr || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (!dm) return '';
    var yyyy = dm[3];
    var mm = dm[2].length === 1 ? '0' + dm[2] : dm[2];
    var dd = dm[1].length === 1 ? '0' + dm[1] : dm[1];

    var hh = '00';
    var mi = '00';
    var tm = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
    if (tm) {
      var h = parseInt(tm[1], 10);
      var suffix = (tm[3] || '').toUpperCase();
      if (suffix === 'PM' && h !== 12) h += 12;
      if (suffix === 'AM' && h === 12) h = 0;
      hh = h < 10 ? '0' + h : String(h);
      mi = tm[2];
    }
    return yyyy + '-' + mm + '-' + dd + 'T' + hh + ':' + mi;
  }

  // ---------- Admin: add / edit GV Request modal ----------

  var gvFormContext = { requestId: null, onDone: null };

  // "02:30 PM" (how RequiredTime is stored) -> "14:30" for a time box.
  function to24ForInput_(value) {
    var m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
    if (!m) return '';
    var h = parseInt(m[1], 10);
    var suffix = (m[3] || '').toUpperCase();
    if (suffix === 'PM' && h !== 12) h += 12;
    if (suffix === 'AM' && h === 12) h = 0;
    return (h < 10 ? '0' + h : String(h)) + ':' + m[2];
  }

  // Adds the record's current value to a dropdown if the list no longer has it.
  function ensureOption_(select, value, label) {
    if (!value) return;
    for (var i = 0; i < select.options.length; i++) if (select.options[i].value === value) return;
    select.appendChild(new Option(label || value, value));
  }

  function openGvForm(r, onDone) {
    var editing = !!r;
    gvFormContext.requestId = editing ? r.requestId : null;
    gvFormContext.onDone = onDone;

    document.getElementById('gfTitle').textContent = editing ? 'Edit ' + r.requestId : 'New GV Request';
    document.getElementById('gfHint').textContent = editing
      ? 'Requested By cannot be changed. A request can only be edited until it is allocated.'
      : 'The request is raised for the selected user and uses their department.';
    var msg = document.getElementById('gfMsg');
    msg.textContent = 'Loading...';
    msg.className = 'msg';

    ['gfPurpose', 'gfDate', 'gfTime', 'gfSubType', 'gfCapacity', 'gfGoods', 'gfRemarks'].forEach(function (id) {
      document.getElementById(id).value = '';
    });
    document.getElementById('gfSaveBtn').disabled = true;
    document.getElementById('gvFormOverlay').hidden = false;

    callBackend('getAdminGvRequestOptions', [state.token], null,
      function (res) {
        var d = res.data;
        var reqSel = document.getElementById('gfRequestedBy');
        fillSelect(reqSel, d.requesters, 'id', 'label', 'Select a user');
        fillSelect(document.getElementById('gfFrom'), d.locations, 'id', 'name', 'Select a location');
        fillSelect(document.getElementById('gfTo'), d.locations, 'id', 'name', 'Select a location');
        fillSelect(document.getElementById('gfType'), d.vehicleTypes, null, null, 'Select a vehicle type');
        fillSelect(document.getElementById('gfPriority'), d.priorities, null, null, null);

        if (editing) {
          ensureOption_(reqSel, r.requestedById, r.requestedByName);
          reqSel.value = r.requestedById;
          reqSel.disabled = true;
          ensureOption_(document.getElementById('gfFrom'), r.fromLocationId, r.fromLocationName);
          ensureOption_(document.getElementById('gfTo'), r.toLocationId, r.toLocationName);
          ensureOption_(document.getElementById('gfType'), r.requiredType);
          document.getElementById('gfFrom').value = r.fromLocationId;
          document.getElementById('gfTo').value = r.toLocationId;
          document.getElementById('gfType').value = r.requiredType;
          document.getElementById('gfPurpose').value = r.purpose || '';
          document.getElementById('gfDate').value = toIsoDateForInput_(r.requiredDate);
          document.getElementById('gfTime').value = to24ForInput_(r.requiredTime);
          document.getElementById('gfSubType').value = r.requiredSubType || '';
          document.getElementById('gfCapacity').value = r.requiredCapacity || '';
          document.getElementById('gfPriority').value = r.priority || 'Normal';
          document.getElementById('gfGoods').value = r.goodsDescription || '';
          document.getElementById('gfRemarks').value = r.remarks || '';
        } else {
          reqSel.disabled = false;
          document.getElementById('gfPriority').value = 'Normal';
        }
        msg.textContent = '';
        if (!editing && d.requesters.length === 0) {
          msg.textContent = 'There are no active GV users to raise a request for.';
          msg.className = 'msg bad';
        }
        document.getElementById('gfSaveBtn').disabled = false;
      },
      function (err) {
        if (isSessionError(err)) { closeGvForm(); showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      });
  }

  function closeGvForm() {
    document.getElementById('gvFormOverlay').hidden = true;
  }

  function submitGvForm() {
    var msg = document.getElementById('gfMsg');
    var btn = document.getElementById('gfSaveBtn');
    msg.textContent = '';
    msg.className = 'msg';

    var payload = {
      purpose: document.getElementById('gfPurpose').value.trim(),
      fromLocationId: document.getElementById('gfFrom').value,
      toLocationId: document.getElementById('gfTo').value,
      requiredDate: document.getElementById('gfDate').value,
      requiredTime: document.getElementById('gfTime').value,
      requiredType: document.getElementById('gfType').value,
      requiredSubType: document.getElementById('gfSubType').value.trim(),
      requiredCapacity: document.getElementById('gfCapacity').value.trim(),
      priority: document.getElementById('gfPriority').value,
      goodsDescription: document.getElementById('gfGoods').value.trim(),
      remarks: document.getElementById('gfRemarks').value.trim()
    };

    function done() {
      closeGvForm();
      if (gvFormContext.onDone) gvFormContext.onDone();
    }
    function onErr(err) {
      if (isSessionError(err)) { closeGvForm(); showLogin(err); return; }
      msg.textContent = err;
      msg.className = 'msg bad';
    }

    if (gvFormContext.requestId) {
      payload.requestId = gvFormContext.requestId;
      callBackend('updateGvRequest', [state.token, payload], btn, done, onErr);
    } else {
      payload.requestedBy = document.getElementById('gfRequestedBy').value;
      callBackend('adminCreateGvRequest', [state.token, payload], btn, done, onErr);
    }
  }

  // ---------- Change my password (every role) ----------

  function openPasswordModal() {
    ['pwCurrent', 'pwNew', 'pwConfirm'].forEach(function (id) { document.getElementById(id).value = ''; });
    var msg = document.getElementById('pwMsg');
    msg.textContent = '';
    msg.className = 'msg';
    document.getElementById('pwSaveBtn').disabled = false;
    document.getElementById('pwOverlay').hidden = false;
    document.getElementById('pwCurrent').focus();
  }

  function closePasswordModal() {
    document.getElementById('pwOverlay').hidden = true;
  }

  function submitPasswordChange() {
    var msg = document.getElementById('pwMsg');
    var btn = document.getElementById('pwSaveBtn');
    var current = document.getElementById('pwCurrent').value;
    var next = document.getElementById('pwNew').value;
    var confirmPw = document.getElementById('pwConfirm').value;
    msg.className = 'msg bad';

    if (!current || !next || !confirmPw) { msg.textContent = 'Fill in all three password boxes.'; return; }
    if (next.length < 6) { msg.textContent = 'New password must be at least 6 characters.'; return; }
    if (next !== confirmPw) { msg.textContent = 'New password and Confirm password do not match.'; return; }
    msg.textContent = '';

    callBackend('changeMyPassword', [state.token, { currentPassword: current, newPassword: next, confirmPassword: confirmPw }], btn,
      function () {
        msg.textContent = 'Password changed. Use the new password next time you sign in.';
        msg.className = 'msg ok';
        btn.disabled = true;
        setTimeout(closePasswordModal, 1800);
      },
      function (err) {
        if (isSessionError(err)) { closePasswordModal(); showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      });
  }

  // ---------- Allocate modal ----------

  var allocContext = { requestId: null, onDone: null };

  function openAllocateModal(r, onDone) {
    allocContext.requestId = r.requestId;
    allocContext.onDone = onDone;

    document.getElementById('allocTitle').textContent = 'Allocate for ' + r.requestId;
    var msg = document.getElementById('allocMsg');
    msg.textContent = '';
    msg.className = 'msg';
    document.getElementById('allocRemarks').value = '';
    // Planned Start must be now or later: use the required time, or the current time if that has already passed
    var nowLocal = nowIstLocal_();
    var startEl = document.getElementById('allocStart');
    startEl.min = nowLocal;
    var wanted = combineForDateTimeLocal(r.requiredDate, r.requiredTime);
    startEl.value = (wanted && wanted >= nowLocal) ? wanted : nowLocal;
    loadAllocExtras_(r);

    var vehSel = document.getElementById('allocVehicle');
    var drvSel = document.getElementById('allocDriver');
    vehSel.textContent = '';
    drvSel.textContent = '';
    vehSel.appendChild(new Option('Loading...', ''));
    drvSel.appendChild(new Option('Loading...', ''));

    document.getElementById('allocateOverlay').hidden = false;

    callBackend('getAllocationOptions', [state.token, { requiredType: r.requiredType }], null,
      function (res) {
        fillSelect(vehSel, res.data.vehicles, 'id', 'label', 'Select a vehicle');
        fillSelect(drvSel, res.data.drivers, 'id', 'label', 'Select a driver');
        if (res.data.vehicles.length === 0) {
          msg.textContent = 'No Available ' + r.requiredType + ' vehicles right now.';
          msg.className = 'msg bad';
        } else if (res.data.drivers.length === 0) {
          msg.textContent = 'No Available drivers right now.';
          msg.className = 'msg bad';
        }
      },
      function (err) {
        if (isSessionError(err)) { showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      });
  }

  // Current India time as yyyy-mm-ddThh:mm (the format of a date-time box)
  function nowIstLocal_() {
    return new Date(Date.now() + 19800000).toISOString().slice(0, 16);
  }

  // Other Pending requests of the same vehicle type that can travel on the same vehicle
  function loadAllocExtras_(r) {
    var wrap = document.getElementById('allocExtraWrap');
    var list = document.getElementById('allocExtraList');
    list.textContent = '';
    wrap.hidden = true;
    callBackend('getGvRequests', [state.token], null,
      function (res) {
        var others = (res.data.requests || []).filter(function (x) {
          return x.allocatable && x.requestId !== r.requestId && x.requiredType === r.requiredType;
        });
        if (!others.length) return;
        others.forEach(function (x) {
          var row = document.createElement('label');
          row.className = 'extra-row';
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.value = x.requestId;
          row.appendChild(cb);
          row.appendChild(document.createTextNode(' ' + x.requestId + ' \u2013 ' + x.requestedByName + ' \u2013 ' +
            x.fromLocationName + ' \u2192 ' + x.toLocationName + ' \u2013 ' + x.requiredDate + ' ' + x.requiredTime));
          list.appendChild(row);
        });
        wrap.hidden = false;
      },
      function () { /* the extra list is optional; ignore errors */ });
  }

  function closeAllocateModal() {
    document.getElementById('allocateOverlay').hidden = true;
  }

  function submitAllocation() {
    var msg = document.getElementById('allocMsg');
    var btn = document.getElementById('allocSaveBtn');
    msg.textContent = '';
    msg.className = 'msg';

    var plannedValue = document.getElementById('allocStart').value;
    if (plannedValue && plannedValue < nowIstLocal_()) {
      msg.textContent = 'Planned Start cannot be earlier than the current date and time.';
      msg.className = 'msg bad';
      return;
    }
    var extraIds = Array.prototype.map.call(document.querySelectorAll('#allocExtraList input:checked'), function (cb) { return cb.value; });
    var payload = {
      requestId: allocContext.requestId,
      extraRequestIds: extraIds,
      vehicleId: document.getElementById('allocVehicle').value,
      driverId: document.getElementById('allocDriver').value,
      plannedStartDateTime: plannedValue,
      remarks: document.getElementById('allocRemarks').value.trim()
    };

    callBackend('createAllocation', [state.token, payload], btn,
      function () {
        closeAllocateModal();
        if (allocContext.onDone) allocContext.onDone();
      },
      function (err) {
        if (isSessionError(err)) { showLogin(err); return; }
        msg.textContent = err;
        msg.className = 'msg bad';
      });
  }

  function openRequestView(r) {
    document.getElementById('viewTitle').textContent = 'Request ' + r.requestId;
    var body = document.getElementById('viewBody');
    body.textContent = '';

    var fields = [
      ['Requested By', r.requestedByName],
      ['Department', r.departmentName || '-'],
      ['From', r.fromLocationName],
      ['To', r.toLocationName],
      ['Required Date', r.requiredDate],
      ['Required Time', r.requiredTime],
      ['Purpose', r.purpose],
      ['Goods Description', r.goodsDescription || '-'],
      ['Vehicle Type', r.requiredType],
      ['Vehicle Sub Type', r.requiredSubType || '-'],
      ['Passenger / Load Count', r.requiredCapacity],
      ['Priority', r.priority || '-'],
      ['Remarks', r.remarks || '-'],
      ['Status', r.status],
      ['Vehicle', r.vehicleNo || '-'],
      ['Driver', r.driverName || '-'],
      ['Driver Mobile', r.driverMobile || '-'],
      ['Reached Point', r.reachedDateTime || '-'],
      ['Loading Start', r.loadingStartDateTime || '-'],
      ['Loading End', r.loadingEndDateTime || '-'],
      ['Trip Start', r.actualStartDateTime || '-'],
      ['Trip End', r.actualEndDateTime || '-'],
      ['Reject Reason', r.rejectReason || '-'],
      ['Created At', r.createdAt],
      ['Updated At', r.updatedAt],
      ['Updated By', r.updatedByName || '-']
    ];

    fields.forEach(function (f) {
      var row = el('div', 'view-row');
      row.appendChild(el('span', 'label', f[0]));
      row.appendChild(el('span', 'value', String(f[1] === undefined || f[1] === null || f[1] === '' ? '-' : f[1])));
      body.appendChild(row);
    });

    document.getElementById('viewOverlay').hidden = false;
  }

  function closeRequestView() {
    document.getElementById('viewOverlay').hidden = true;
  }

  // ---------- Request Timeline (Gantt + detail) ----------

  var TIMELINE_COLORS = {
    raised: '#6b7480',
    allocated: '#2f6fed',
    reached: '#f2c230',
    loadingStart: '#e08a1e',
    loadingEnd: '#c96a12',
    tripStart: '#1f7a4d',
    tripEnd: '#1d4fc4'
  };

  function openRequestTimeline(requestId) {
    var overlay = document.getElementById('timelineOverlay');
    var body = document.getElementById('timelineBody');
    document.getElementById('timelineTitle').textContent = 'Timeline – ' + requestId;
    body.textContent = '';
    body.appendChild(el('p', 'hint', 'Loading timeline...'));
    overlay.hidden = false;

    callBackend('getRequestTimeline', [state.token, { requestId: requestId }], null,
      function (res) { renderRequestTimeline(body, res.data); },
      function (err) {
        if (isSessionError(err)) { showLogin(err); return; }
        body.textContent = '';
        var p = el('p', 'msg bad', err);
        body.appendChild(p);
      });
  }

  function closeRequestTimeline() {
    document.getElementById('timelineOverlay').hidden = true;
  }

  function renderRequestTimeline(body, data) {
    body.textContent = '';

    var meta = el('div', 'timeline-meta');
    meta.appendChild(el('span', null, 'Vehicle: ' + (data.vehicleNo || '-') + (data.vehicleType ? ' (' + data.vehicleType + ')' : '')));
    meta.appendChild(el('span', null, 'Driver: ' + (data.driverName || '-')));
    meta.appendChild(el('span', null, 'Status: ' + data.status));
    body.appendChild(meta);

    if (data.isCancelled) {
      body.appendChild(el('p', 'msg bad', 'The allocation shown below was Cancelled; its timeline stops at the point it was cancelled.'));
    }

    // ---- Plan vs Actual: Required vs Planned vs when the vehicle actually reached ----
    var pva = data.planVsActual;
    if (pva && (pva.requiredDateTime || pva.plannedStartDateTime || pva.reachedDateTime)) {
      var pvaPanel = el('div', 'panel');
      pvaPanel.appendChild(el('h3', null, 'Plan vs Actual'));

      function pvaRow(label, valueText, gap) {
        var row = el('div', 'stat-row');
        row.appendChild(el('span', 'label', label));
        var valueSpan = el('span', 'value', valueText || '-');
        if (gap) {
          var badge = el('span', gap.ms > 0 ? 'bad' : 'ok', ' (' + gap.label + ')');
          valueSpan.appendChild(badge);
        }
        row.appendChild(valueSpan);
        pvaPanel.appendChild(row);
      }

      pvaRow('Required Date & Time', pva.requiredDateTime, null);
      pvaRow('Planned Start', pva.plannedStartDateTime, pva.requiredToPlanned);
      pvaRow('Vehicle Reached (Actual)', pva.reachedDateTime, pva.plannedToReached);

      body.appendChild(pvaPanel);
    }

    if (!data.stages.length) {
      body.appendChild(el('p', 'hint', 'No stages have happened yet for this request.'));
      return;
    }

    body.appendChild(el('p', 'timeline-total',
      data.stages.length > 1 ? 'Total elapsed: ' + data.totalDuration : 'Only one stage recorded so far.'));

    // ---- Visualisation 1: Gantt-style bar, one row per stage-to-stage segment ----
    var gantt = el('div', 'gantt');
    var totalMs = data.totalDurationMs > 0 ? data.totalDurationMs : 1;

    data.stages.forEach(function (s, i) {
      var row = el('div', 'gantt-row');
      row.appendChild(el('span', 'gantt-row-label', s.label));

      var track = el('div', 'gantt-track');
      if (i > 0) {
        var prev = data.stages[i - 1];
        var left = (prev.offsetMs / totalMs) * 100;
        var width = Math.max(((s.offsetMs - prev.offsetMs) / totalMs) * 100, 0.6);
        var seg = el('div', 'gantt-seg');
        seg.style.left = left + '%';
        seg.style.width = width + '%';
        seg.style.background = TIMELINE_COLORS[s.key] || 'var(--primary)';
        seg.title = s.label + ': ' + s.gapFromPrevious + ' since ' + prev.label;
        track.appendChild(seg);
      }
      var dot = el('div', 'gantt-dot');
      dot.style.left = ((s.offsetMs / totalMs) * 100) + '%';
      dot.style.background = TIMELINE_COLORS[s.key] || 'var(--primary)';
      dot.title = s.label + ': ' + s.timestamp;
      track.appendChild(dot);

      row.appendChild(track);
      gantt.appendChild(row);
    });
    body.appendChild(gantt);

    var legend = el('div', 'gantt-legend');
    data.stages.forEach(function (s) {
      var item = el('span', null, '');
      var swatch = el('i', null, '');
      swatch.style.background = TIMELINE_COLORS[s.key] || 'var(--primary)';
      item.appendChild(swatch);
      item.appendChild(document.createTextNode(s.label));
      legend.appendChild(item);
    });
    gantt.appendChild(legend);

    // ---- Visualisation 2: detail data table ----
    var wrap = el('div', 'table-wrap');
    var table = document.createElement('table');
    table.className = 'timeline-table';
    var thead = document.createElement('thead');
    thead.innerHTML = '<tr><th>Stage</th><th>Date &amp; Time</th><th>Gap From Previous Stage</th></tr>';
    table.appendChild(thead);
    var tbody = document.createElement('tbody');
    data.stages.forEach(function (s) {
      var tr = document.createElement('tr');
      addCellText(tr, s.label);
      addCellText(tr, s.timestamp);
      addCellText(tr, s.gapFromPrevious);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    body.appendChild(wrap);
  }

  function fillSelect(select, options, valueKey, labelKey, placeholder) {
    select.textContent = '';
    if (placeholder) {
      var ph = document.createElement('option');
      ph.value = '';
      ph.textContent = placeholder;
      select.appendChild(ph);
    }
    options.forEach(function (o) {
      var opt = document.createElement('option');
      opt.value = valueKey ? o[valueKey] : o;
      opt.textContent = labelKey ? o[labelKey] : o;
      select.appendChild(opt);
    });
  }

  /**
   * Renders a table of GV Requests into tbody. opts controls which
   * columns and action buttons appear, since My Requests, Pending
   * Requests and GV Requests (admin) share almost the same table.
   */
  function renderRequestsTable(tbody, rows, opts, onChanged) {
    tbody.textContent = '';

    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      addCellText(tr, r.requestId);
      if (opts.showRequester) {
        addCellText(tr, r.requestedByName);
      }
      addCellText(tr, r.fromLocationName + ' \u2192 ' + r.toLocationName);
      addCellText(tr, r.requiredDate + ' ' + r.requiredTime);
      addCellText(tr, r.purpose);
      addCellText(tr, r.requiredType + (r.requiredCapacity ? ' (' + r.requiredCapacity + ')' : ''));
      addCellText(tr, r.priority || '-');
      addStatusCell(tr, r.status, requestStatusClass(r.status));
      addCellText(tr, r.remarks || '-');

      var actionsTd = document.createElement('td');

      var viewBtn = actionBtn_('view', 'View');
      viewBtn.addEventListener('click', function () { openRequestView(r); });
      actionsTd.appendChild(viewBtn);

      var timelineBtn = actionBtn_('timeline', 'Timeline');
      timelineBtn.addEventListener('click', function () { openRequestTimeline(r.requestId); });
      actionsTd.appendChild(timelineBtn);

      if (opts.allowReject && r.reviewable) {
        var rejectBtn = actionBtn_('reject', 'Reject');
        rejectBtn.addEventListener('click', function () {
          var reason = window.prompt('Reason for rejecting request ' + r.requestId + ':');
          if (reason === null) return;
          if (!reason.trim()) { window.alert('A reason is required.'); return; }
          rejectBtn.disabled = true;
          callBackend('rejectGvRequest', [state.token, { requestId: r.requestId, reason: reason.trim() }], rejectBtn,
            function () { onChanged(); },
            function (err) {
              rejectBtn.disabled = false;
              if (isSessionError(err)) { showLogin(err); return; }
              window.alert(err);
            });
        });
        actionsTd.appendChild(rejectBtn);
      }

      if (opts.allowEdit && r.editable) {
        var editReqBtn = actionBtn_('edit', 'Edit');
        editReqBtn.addEventListener('click', function () { openGvForm(r, onChanged); });
        actionsTd.appendChild(editReqBtn);
      }

      if (opts.allowAllocate && r.allocatable) {
        var allocBtn = actionBtn_('allocate', 'Allocate');
        allocBtn.addEventListener('click', function () { openAllocateModal(r, onChanged); });
        actionsTd.appendChild(allocBtn);
      }

      if (opts.allowLoadingActions && r.canStartLoading) {
        var startLoadBtn = actionBtn_('startLoading', 'Start Loading');
        startLoadBtn.addEventListener('click', function () {
          startLoadBtn.disabled = true;
          callBackend('startLoading', [state.token, { allocationId: r.allocationId }], startLoadBtn,
            function () { onChanged(); },
            function (err) {
              startLoadBtn.disabled = false;
              if (isSessionError(err)) { showLogin(err); return; }
              window.alert(err);
            });
        });
        actionsTd.appendChild(startLoadBtn);
      }

      if (opts.allowLoadingActions && r.canEndLoading) {
        var endLoadBtn = actionBtn_('endLoading', 'End Loading');
        endLoadBtn.addEventListener('click', function () {
          endLoadBtn.disabled = true;
          callBackend('endLoading', [state.token, { allocationId: r.allocationId }], endLoadBtn,
            function () { onChanged(); },
            function (err) {
              endLoadBtn.disabled = false;
              if (isSessionError(err)) { showLogin(err); return; }
              window.alert(err);
            });
        });
        actionsTd.appendChild(endLoadBtn);
      }

      if (opts.allowCancel && r.cancellable) {
        var cancelBtn = actionBtn_('cancel', 'Cancel');
        cancelBtn.addEventListener('click', function () {
          if (!window.confirm('Cancel request ' + r.requestId + '?')) return;
          cancelBtn.disabled = true;
          callBackend('cancelGvRequest', [state.token, { requestId: r.requestId }], cancelBtn,
            function () { onChanged(); },
            function (err) {
              cancelBtn.disabled = false;
              if (isSessionError(err)) { showLogin(err); return; }
              window.alert(err);
            });
        });
        actionsTd.appendChild(cancelBtn);
      }

      tr.appendChild(actionsTd);
      tbody.appendChild(tr);
    });
  }

  // ---------- New GV Request (GV_User) ----------

  function loadNewRequest() {
    var page = document.getElementById('page');
    page.textContent = '';

    var formCard = el('section', 'card');
    formCard.innerHTML =
      '<h2>New GV Request</h2>' +
      '<p class="hint">Department is taken from your account.</p>' +
      '<div class="form-grid">' +
        '<div><label for="nrDepartment">Department</label><input id="nrDepartment" type="text" disabled></div>' +
        '<div><label for="nrPurpose">Purpose</label><input id="nrPurpose" type="text"></div>' +
        '<div><label for="nrFrom">From Location</label><select id="nrFrom"></select></div>' +
        '<div><label for="nrTo">To Location</label><select id="nrTo"></select></div>' +
        '<div><label for="nrDate">Required Date</label><input id="nrDate" type="date"></div>' +
        '<div><label for="nrTime">Required Time</label><input id="nrTime" type="time"></div>' +
        '<div><label for="nrType">Vehicle Type</label><select id="nrType"></select></div>' +
        '<div><label for="nrSubType">Vehicle Sub Type (optional)</label><input id="nrSubType" type="text" placeholder="e.g. Truck, Mini Truck, Container"></div>' +
        '<div><label for="nrCapacity">Passenger / Load Count</label><input id="nrCapacity" type="number" min="1" step="1"></div>' +
        '<div><label for="nrPriority">Priority</label><select id="nrPriority"></select></div>' +
        '<div><label for="nrGoods">Goods Description (optional)</label><input id="nrGoods" type="text"></div>' +
        '<div><label for="nrRemarks">Remarks (optional)</label><input id="nrRemarks" type="text"></div>' +
      '</div>' +
      '<div class="actions"><button type="button" id="nrSubmitBtn">Submit Request</button></div>' +
      '<p class="msg" id="nrMsg"></p>';
    page.appendChild(formCard);

    function resetForm() {
      document.getElementById('nrPurpose').value = '';
      document.getElementById('nrFrom').value = '';
      document.getElementById('nrTo').value = '';
      document.getElementById('nrDate').value = '';
      document.getElementById('nrTime').value = '';
      document.getElementById('nrSubType').value = '';
      document.getElementById('nrCapacity').value = '';
      document.getElementById('nrGoods').value = '';
      document.getElementById('nrRemarks').value = '';
    }

    function loadOptions() {
      callBackend('getGvRequestFormOptions', [state.token], null,
        function (res) {
          document.getElementById('nrDepartment').value = res.data.department || '(not set on your account)';
          fillSelect(document.getElementById('nrFrom'), res.data.locations, 'id', 'name', 'Select a location');
          fillSelect(document.getElementById('nrTo'), res.data.locations, 'id', 'name', 'Select a location');
          fillSelect(document.getElementById('nrType'), res.data.vehicleTypes, null, null, 'Select a vehicle type');
          fillSelect(document.getElementById('nrPriority'), res.data.priorities, null, null, null);
          document.getElementById('nrPriority').value = 'Normal';
          var msg = document.getElementById('nrMsg');
          if (res.data.locations.length === 0) {
            msg.textContent = 'No locations are set up yet. Ask an Admin to add locations before submitting a request.';
            msg.className = 'msg bad';
          } else if (res.data.vehicleTypes.length === 0) {
            msg.textContent = 'No vehicle types are set up yet. Ask an Admin to add a vehicle before submitting a request.';
            msg.className = 'msg bad';
          }
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          var msg = document.getElementById('nrMsg');
          msg.textContent = err;
          msg.className = 'msg bad';
        });
    }

    function submitForm() {
      var msg = document.getElementById('nrMsg');
      var btn = document.getElementById('nrSubmitBtn');
      msg.textContent = '';
      msg.className = 'msg';

      var payload = {
        purpose: document.getElementById('nrPurpose').value.trim(),
        fromLocationId: document.getElementById('nrFrom').value,
        toLocationId: document.getElementById('nrTo').value,
        requiredDate: document.getElementById('nrDate').value,
        requiredTime: document.getElementById('nrTime').value,
        requiredType: document.getElementById('nrType').value.trim(),
        requiredSubType: document.getElementById('nrSubType').value.trim(),
        requiredCapacity: document.getElementById('nrCapacity').value.trim(),
        priority: document.getElementById('nrPriority').value,
        goodsDescription: document.getElementById('nrGoods').value.trim(),
        remarks: document.getElementById('nrRemarks').value.trim()
      };

      callBackend('createGvRequest', [state.token, payload], btn,
        function (res) {
          msg.textContent = 'Request ' + res.data.requestId + ' submitted.';
          msg.className = 'msg ok';
          resetForm();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          msg.textContent = err;
          msg.className = 'msg bad';
        });
    }

    document.getElementById('nrSubmitBtn').addEventListener('click', submitForm);
    loadOptions();
  }

  // ---------- My Requests (GV_User) ----------

  function loadMyRequests() {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    head.appendChild(stamp);
    page.appendChild(head);

    var listCard = el('section', 'card');
    listCard.innerHTML =
      '<h2>My Requests</h2>' +
      '<div class="filter-bar">' +
        '<input type="text" id="myReqSearch" placeholder="Search request id, purpose, route...">' +
        '<select id="myReqStatusFilter"></select>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Request ID</th><th>Route</th><th>Required</th><th>Purpose</th><th>Type (Qty)</th><th>Priority</th><th>Status</th><th>Remarks</th><th></th>' +
      '</tr></thead><tbody id="myReqBody"></tbody></table></div>';
    page.appendChild(listCard);

    var myReqCache = [];

    function applyFilters() {
      var search = document.getElementById('myReqSearch').value;
      var status = document.getElementById('myReqStatusFilter').value;
      var filtered = filterRows_(myReqCache, search, ['requestId', 'purpose', 'fromLocationName', 'toLocationName'], status, 'status');
      pagedRender_('myReqBody', filtered, function (pageRows) {
        renderRequestsTable(document.getElementById('myReqBody'), pageRows,
          { showRequester: false, allowCancel: true, allowLoadingActions: true }, load);
      }, myReqCache.length);
    }

    function distinctStatuses_(rows) {
      var seen = {}, list = [];
      rows.forEach(function (r) { if (!seen[r.status]) { seen[r.status] = true; list.push(r.status); } });
      return list;
    }

    function load() {
      stamp.textContent = 'Loading...';
      callBackend('getMyGvRequests', [state.token], null,
        function (res) {
          myReqCache = res.data.requests;
          stamp.textContent = myReqCache.length + (myReqCache.length === 1 ? ' request' : ' requests');
          fillSelect(document.getElementById('myReqStatusFilter'), distinctStatuses_(myReqCache), null, null, 'All Statuses');
          applyFilters();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          stamp.textContent = '';
          listCard.appendChild(el('p', 'msg bad', err));
        });
    }

    document.getElementById('myReqSearch').addEventListener('input', function () { resetPage_('myReqBody'); applyFilters(); });
    document.getElementById('myReqStatusFilter').addEventListener('change', function () { resetPage_('myReqBody'); applyFilters(); });

    load();
  }

  // ---------- Pending Requests (FD_User) and GV Requests (Admin) ----------

  function loadRequestsList(pendingOnly) {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    head.appendChild(stamp);
    // Admin's GV Requests page: Admin can raise a request for a GV user
    if (!pendingOnly && isAdminRole_()) {
      var newReqBtn = el('button', 'outline', 'New Request');
      newReqBtn.type = 'button';
      newReqBtn.addEventListener('click', function () { openGvForm(null, load); });
      head.appendChild(newReqBtn);
    }
    page.appendChild(head);

    var listCard = el('section', 'card');
    listCard.innerHTML =
      '<h2>' + (pendingOnly ? 'Pending Requests' : 'All GV Requests') + '</h2>' +
      '<div class="filter-bar">' +
        '<input type="text" id="reqListSearch" placeholder="Search request id, requester, purpose, route...">' +
        (pendingOnly ? '' : '<select id="reqListStatusFilter"></select>') +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Request ID</th><th>Requested By</th><th>Route</th><th>Required</th><th>Purpose</th><th>Type (Qty)</th><th>Priority</th><th>Status</th><th>Remarks</th><th></th>' +
      '</tr></thead><tbody id="reqListBody"></tbody></table></div>';
    page.appendChild(listCard);

    var reqListCurrentFiltered = [];
    var reqListExportHeaders = ['Request ID', 'Requested On', 'Requested By', 'Mobile', 'Department',
      'Required Date', 'Required Time', 'From', 'To', 'Purpose', 'Goods Description',
      'Vehicle Type', 'Sub Type', 'Capacity', 'Priority', 'Status', 'Remarks', 'Reject Reason',
      'Updated At', 'Updated By'];
    function reqListExportMapper_(v) {
      return [v.requestId, v.requestDateTime, v.requestedByName, v.requestedByMobile, v.departmentName,
        v.requiredDate, v.requiredTime, v.fromLocationName, v.toLocationName, v.purpose, v.goodsDescription,
        v.requiredType, v.requiredSubType, v.requiredCapacity, v.priority, v.status, v.remarks, v.rejectReason,
        v.updatedAt, v.updatedByName];
    }
    listCard.querySelector('.filter-bar').appendChild(
      exportRowsButton_('Export to Excel', pendingOnly ? 'Pending_Requests' : 'GV_Requests',
        reqListExportHeaders, reqListExportMapper_, function () { return reqListCurrentFiltered; }));

    var reqExtraSpec = { selects: [{ id: 'rqBy', field: 'requestedByName' }, { id: 'rqDept', field: 'departmentName' }],
      dateField: 'requiredDate', fromId: 'rqFrom', toId: 'rqTo' };
    buildExtraFilters_(listCard, [
      { id: 'rqBy', label: 'Requested By', type: 'select' },
      { id: 'rqFrom', label: 'Required From', type: 'date' },
      { id: 'rqTo', label: 'Required To', type: 'date' },
      { id: 'rqDept', label: 'Department', type: 'select' }
    ], function () { resetPage_('reqListBody'); applyFilters(); });

    var baseRows = [];

    function applyFilters() {
      var search = document.getElementById('reqListSearch').value;
      var statusEl = document.getElementById('reqListStatusFilter');
      var status = statusEl ? statusEl.value : '';
      var filtered = filterRows_(baseRows, search, ['requestId', 'requestedByName', 'purpose', 'fromLocationName', 'toLocationName', 'remarks'], status, 'status');
      filtered = applyExtraFilters_(filtered, reqExtraSpec);
      reqListCurrentFiltered = filtered;
      pagedRender_('reqListBody', filtered, function (pageRows) {
        renderRequestsTable(document.getElementById('reqListBody'), pageRows,
          { showRequester: true, allowReject: true, allowCancel: true, allowAllocate: true,
            allowEdit: !pendingOnly && isAdminRole_() }, load);
      }, baseRows.length);
    }

    function distinctStatuses_(rows) {
      var seen = {}, list = [];
      rows.forEach(function (r) { if (!seen[r.status]) { seen[r.status] = true; list.push(r.status); } });
      return list;
    }

    function load() {
      stamp.textContent = 'Loading...';
      callBackend('getGvRequests', [state.token], null,
        function (res) {
          baseRows = pendingOnly
            ? res.data.requests.filter(function (r) { return r.status === 'Pending'; })
            : res.data.requests;
          stamp.textContent = baseRows.length + (baseRows.length === 1 ? ' request' : ' requests');
          var statusEl = document.getElementById('reqListStatusFilter');
          if (statusEl) fillSelect(statusEl, distinctStatuses_(baseRows), null, null, 'All Statuses');
          refillKeep_(document.getElementById('rqBy'), distinctValues_(baseRows, 'requestedByName'), 'All Requesters');
          refillKeep_(document.getElementById('rqDept'), distinctValues_(baseRows, 'departmentName'), 'All Departments');
          applyFilters();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          stamp.textContent = '';
          listCard.appendChild(el('p', 'msg bad', err));
        });
    }

    document.getElementById('reqListSearch').addEventListener('input', function () { resetPage_('reqListBody'); applyFilters(); });
    var reqListStatusFilterEl = document.getElementById('reqListStatusFilter');
    if (reqListStatusFilterEl) reqListStatusFilterEl.addEventListener('change', function () { resetPage_('reqListBody'); applyFilters(); });

    load();
  }

  // ---------- Allocations (Admin and FD_User) ----------

  function allocationStatusClass(status) {
    if (status === 'Allocated') return 'status-allocated';
    if (status === 'Reached') return 'status-reached';
    if (status === 'Loading') return 'status-loading';
    if (status === 'On Trip') return 'status-ontrip';
    if (status === 'Completed') return 'status-completed';
    if (status === 'Cancelled') return 'status-cancelled';
    return '';
  }

  function allocationActionButton_(kind, label, method, allocationId, onDone) {
    var btn = actionBtn_(kind, label);
    btn.addEventListener('click', function () {
      btn.disabled = true;
      callBackend(method, [state.token, { allocationId: allocationId }], btn,
        function () { onDone(); },
        function (err) {
          btn.disabled = false;
          if (isSessionError(err)) { showLogin(err); return; }
          window.alert(err);
        });
    });
    return btn;
  }

  function loadAllocationsList() {
    var page = document.getElementById('page');
    page.textContent = '';

    var head = el('div', 'page-head');
    var stamp = el('span', 'stamp', '');
    head.appendChild(stamp);
    page.appendChild(head);

    var listCard = el('section', 'card');
    listCard.innerHTML =
      '<h2>' + ((state.user && state.user.role === 'Driver') ? 'My Trips' : 'Allocations') + '</h2>' +
      '<div class="filter-bar">' +
        '<input type="text" id="allocSearch" placeholder="Search allocation id, request id, requester, route, vehicle, driver...">' +
        '<select id="allocStatusFilter"></select>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Allocation ID</th><th>Request</th><th>Requested By</th><th>Requester Mobile</th><th>Requested On</th><th>Route</th><th>Vehicle</th><th>Driver</th><th>Driver Mobile</th><th>Planned Start</th><th>Status</th><th>Allocated By</th><th>Remarks</th><th></th>' +
      '</tr></thead><tbody id="allocListBody"></tbody></table></div>';
    page.appendChild(listCard);

    var allocCurrentFiltered = [];
    var allocExportHeaders = ['Allocation ID', 'Request ID', 'Route', 'Requested By', 'Requester Mobile',
      'Vehicle No', 'Vehicle Type', 'Driver', 'Driver Mobile', 'Allocated By', 'Allocated On',
      'Planned Start', 'Reached', 'Loading Start', 'Loading End', 'Trip Start', 'Trip End',
      'Status', 'Remarks', 'Updated At', 'Updated By'];
    function allocExportMapper_(a) {
      return [a.allocationId, a.requestId,
        (a.requestFromLocationName && a.requestToLocationName) ? (a.requestFromLocationName + ' → ' + a.requestToLocationName) : '-',
        a.requestedByName || '-', a.requestedByMobile || '-', a.vehicleNo, a.vehicleType, a.driverName,
        a.driverMobile || '-', a.allocatedByName, a.allocationDateTime, a.plannedStartDateTime,
        a.reachedDateTime, a.loadingStartDateTime, a.loadingEndDateTime, a.actualStartDateTime,
        a.actualEndDateTime, a.status, a.remarks, a.updatedAt, a.updatedByName];
    }
    listCard.querySelector('.filter-bar').appendChild(
      exportRowsButton_('Export to Excel', 'Allocations', allocExportHeaders, allocExportMapper_,
        function () { return allocCurrentFiltered; }));

    var isDriverUser_ = !!(state.user && state.user.role === 'Driver');
    var allocExtraSpec = { selects: [{ id: 'alBy', field: 'requestedByName' }, { id: 'alDept', field: 'requestDepartmentName' },
        { id: 'alAllocBy', field: 'allocatedByName' }].concat(isDriverUser_ ? [] : [{ id: 'alDriver', field: 'driverName' }]),
      dateField: 'plannedStartDateTime', fromId: 'alFrom', toId: 'alTo' };
    buildExtraFilters_(listCard, [
      { id: 'alBy', label: 'Requested By', type: 'select' },
      { id: 'alFrom', label: 'Planned From', type: 'date' },
      { id: 'alTo', label: 'Planned To', type: 'date' },
      { id: 'alDept', label: 'Department', type: 'select' },
      { id: 'alAllocBy', label: 'Allocated By', type: 'select' }
    ].concat(isDriverUser_ ? [] : [{ id: 'alDriver', label: 'Driver Name', type: 'select' }]),
    function () { resetPage_('allocListBody'); applyFilters(); });

    var allocCache = [];

    function distinctStatuses_(rows) {
      var seen = {}, list = [];
      rows.forEach(function (r) { if (!seen[r.status]) { seen[r.status] = true; list.push(r.status); } });
      return list;
    }

    function renderAllocRows(rows) {
      pagedRender_('allocListBody', rows, renderAllocPage, allocCache.length);
    }

    function renderAllocPage(rows) {
      var body = document.getElementById('allocListBody');
      body.textContent = '';
      rows.forEach(function (a) {
        var tr = document.createElement('tr');
        addCellText(tr, a.allocationId);
        addCellText(tr, a.requestId + (a.requestPurpose ? ' \u2013 ' + a.requestPurpose : '') +
          (a.sharedWith && a.sharedWith.length ? ' (shares vehicle with ' + a.sharedWith.join(', ') + ')' : ''));
        addCellText(tr, a.requestedByName || '-');
        addCellText(tr, a.requestedByMobile || '-');
        addCellText(tr, a.requestDateTime || '-');
        addCellText(tr, (a.requestFromLocationName && a.requestToLocationName)
          ? (a.requestFromLocationName + ' \u2192 ' + a.requestToLocationName) : '-');
        addCellText(tr, a.vehicleNo);
        addCellText(tr, a.driverName);
        addCellText(tr, a.driverMobile || '-');
        addCellText(tr, a.plannedStartDateTime);
        addStatusCell(tr, a.status, allocationStatusClass(a.status));
        addCellText(tr, a.allocatedByName);
        addCellText(tr, a.remarks || '-');

        var actionsTd = document.createElement('td');
        var allocTimelineBtn = actionBtn_('timeline', 'Timeline');
        allocTimelineBtn.addEventListener('click', function (requestId) {
          return function () { openRequestTimeline(requestId); };
        }(a.requestId));
        actionsTd.appendChild(allocTimelineBtn);
        if (a.canMarkReached) {
          actionsTd.appendChild(allocationActionButton_('reached', 'Vehicle Reached', 'markVehicleReached', a.allocationId, load));
        }
        if (a.canStartTrip) {
          actionsTd.appendChild(allocationActionButton_('startTrip', 'Start Trip', 'startTrip', a.allocationId, load));
        }
        if (a.canEndTrip) {
          actionsTd.appendChild(allocationActionButton_('endTrip', 'End Trip', 'endTrip', a.allocationId, load));
        }
        tr.appendChild(actionsTd);

        body.appendChild(tr);
      });
      if (rows.length === 0) {
        var tr2 = document.createElement('tr');
        addCellText(tr2, 'No allocations match your search.');
        body.appendChild(tr2);
      }
    }

    function applyFilters() {
      var search = document.getElementById('allocSearch').value;
      var status = document.getElementById('allocStatusFilter').value;
      var filtered = filterRows_(allocCache, search, ['allocationId', 'requestId', 'requestedByName', 'requestedByMobile', 'requestFromLocationName', 'requestToLocationName', 'vehicleNo', 'driverName', 'driverMobile', 'allocatedByName', 'remarks'], status, 'status');
      filtered = applyExtraFilters_(filtered, allocExtraSpec);
      allocCurrentFiltered = filtered;
      renderAllocRows(filtered);
    }

    function load() {
      stamp.textContent = 'Loading...';
      callBackend('getAllocations', [state.token], null,
        function (res) {
          allocCache = res.data.allocations;
          stamp.textContent = allocCache.length + (allocCache.length === 1 ? ' allocation' : ' allocations');
          fillSelect(document.getElementById('allocStatusFilter'), distinctStatuses_(allocCache), null, null, 'All Statuses');
          refillKeep_(document.getElementById('alBy'), distinctValues_(allocCache, 'requestedByName'), 'All Requesters');
          refillKeep_(document.getElementById('alDept'), distinctValues_(allocCache, 'requestDepartmentName'), 'All Departments');
          refillKeep_(document.getElementById('alAllocBy'), distinctValues_(allocCache, 'allocatedByName'), 'All Allocators');
          refillKeep_(document.getElementById('alDriver'), distinctValues_(allocCache, 'driverName'), 'All Drivers');
          applyFilters();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          stamp.textContent = '';
          listCard.appendChild(el('p', 'msg bad', err));
        });
    }

    document.getElementById('allocSearch').addEventListener('input', function () { resetPage_('allocListBody'); applyFilters(); });
    document.getElementById('allocStatusFilter').addEventListener('change', function () { resetPage_('allocListBody'); applyFilters(); });

    load();
  }

  // ---------- Management Report (Super_Admin) ----------

  var MR_COMPANY = 'Otto Clothing Pvt Ltd';
  var MR_TITLE = 'Transport Vehicle Allocation Report';

  function mrPad2_(n) { return n < 10 ? '0' + n : String(n); }
  function mrIso_(d) { return d.getFullYear() + '-' + mrPad2_(d.getMonth() + 1) + '-' + mrPad2_(d.getDate()); }

  function mrQuickRange_(key) {
    var t = new Date();
    t = new Date(t.getFullYear(), t.getMonth(), t.getDate());
    if (key === 'today') return { from: mrIso_(t), to: mrIso_(t) };
    if (key === 'yesterday') { var y = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1); return { from: mrIso_(y), to: mrIso_(y) }; }
    if (key === 'last7') { var s = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 6); return { from: mrIso_(s), to: mrIso_(t) }; }
    if (key === 'month') { var m = new Date(t.getFullYear(), t.getMonth(), 1); return { from: mrIso_(m), to: mrIso_(t) }; }
    return null;
  }

  // Minutes -> "45m", "2h 10m", "1d 3h"
  function mrDur_(ms) {
    if (ms === null || ms === undefined) return '–';
    var mins = Math.round(Math.abs(ms) / 60000);
    if (mins < 1) return '0m';
    var d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    if (d > 0) return d + 'd' + (h ? ' ' + h + 'h' : '');
    if (h > 0) return h + 'h' + (m ? ' ' + m + 'm' : '');
    return m + 'm';
  }
  // Plan-vs-actual gaps: + means later than the earlier step, - means earlier
  function mrSigned_(ms) {
    if (ms === null || ms === undefined) return '–';
    if (Math.abs(ms) < 60000) return 'On time';
    return (ms > 0 ? '+' : '−') + mrDur_(ms);
  }

  // Weighted average of several { ms, n } results
  function mrMerge_(list) {
    var sum = 0, n = 0;
    list.forEach(function (v) { if (v && v.n) { sum += v.ms * v.n; n += v.n; } });
    return n ? { ms: Math.round(sum / n), n: n } : { ms: null, n: 0 };
  }

  // Collapses everything past the first maxRows - 1 groups into one "Others" row
  function mrLimitGroups_(groups, maxRows) {
    if (!maxRows || groups.length <= maxRows) return groups;
    var keep = groups.slice(0, maxRows - 1), rest = groups.slice(maxRows - 1);
    var o = { label: 'Others (' + rest.length + ')', total: 0, allocated: 0, pending: 0, inProgress: 0, completed: 0, cancelled: 0, rejected: 0, process: {}, gaps: {} };
    rest.forEach(function (g) {
      o.total += g.total; o.allocated += g.allocated; o.pending += g.pending; o.inProgress += g.inProgress;
      o.completed += g.completed; o.cancelled += g.cancelled; o.rejected += g.rejected;
    });
    ['requestToAllocation', 'loading', 'trip'].forEach(function (k) { o.process[k] = mrMerge_(rest.map(function (g) { return g.process[k]; })); });
    ['requiredToPlanned', 'plannedToReached', 'reachedToLoadStart', 'loadEndToTripStart'].forEach(function (k) { o.gaps[k] = mrMerge_(rest.map(function (g) { return g.gaps[k]; })); });
    o.timeline = { requests: 0, allocated: 0, completed: 0, stages: {} };
    rest.forEach(function (g) { o.timeline.requests += g.timeline.requests; o.timeline.allocated += g.timeline.allocated; o.timeline.completed += g.timeline.completed; });
    Object.keys(rest[0].timeline.stages).forEach(function (k) { o.timeline.stages[k] = mrMerge_(rest.map(function (g) { return g.timeline.stages[k]; })); });
    return keep.concat([o]);
  }

  function mrDeltaEl_(cur, prev, higherIsBetter) {
    var d = el('div', 'mr-delta');
    if (!prev && !cur) { d.className += ' neutral'; d.textContent = '– no change'; return d; }
    if (!prev) { d.className += ' neutral'; d.textContent = 'new · none before'; return d; }
    var pct = Math.round(((cur - prev) / prev) * 100);
    if (pct === 0) { d.className += ' neutral'; d.textContent = '– same as previous (' + prev + ')'; return d; }
    var good = (pct > 0) === higherIsBetter;
    d.className += good ? ' good' : ' bad';
    d.textContent = (pct > 0 ? '▲ +' : '▼ ') + pct + '% vs previous (' + prev + ')';
    return d;
  }

  // Share of the requests raised, as a whole-number percentage ('' when there are no requests)
  function mrPct_(n, total) {
    return total ? Math.round((n / total) * 100) + '%' : '';
  }

  function mrKpi_(label, value, sub, pct) {
    var c = el('div', 'mr-kpi');
    c.appendChild(el('div', 'mr-kpi-label', label));
    var v = el('div', 'mr-kpi-value', String(value));
    if (pct) v.appendChild(el('span', 'mr-pct', pct));
    c.appendChild(v);
    if (sub) c.appendChild(sub);
    return c;
  }
  function mrNote_(text) { return el('div', 'mr-kpi-note', text); }

  function mrSection_(title, note) {
    var h = el('div', 'mr-sec-head');
    h.appendChild(el('h3', '', title));
    if (note) h.appendChild(el('span', 'mr-sec-note', note));
    return h;
  }

  function mrKpiGrid_(cols) {
    var g = el('div', 'mr-kpis');
    g.style.setProperty('--cols', String(cols));
    return g;
  }

  function mrRequestKpis_(data) {
    var c = data.stats.current, p = data.stats.previous;
    var g = mrKpiGrid_(6);
    g.appendChild(mrKpi_('Total Request', c.total, mrDeltaEl_(c.total, p.total, true), c.total ? '100%' : ''));
    g.appendChild(mrKpi_('Pending', c.pending, mrDeltaEl_(c.pending, p.pending, false), mrPct_(c.pending, c.total)));
    g.appendChild(mrKpi_('Allocated', c.allocated, mrDeltaEl_(c.allocated, p.allocated, true), mrPct_(c.allocated, c.total)));
    g.appendChild(mrKpi_('In Progress', c.inProgress, mrDeltaEl_(c.inProgress, p.inProgress, true), mrPct_(c.inProgress, c.total)));
    g.appendChild(mrKpi_('Completed', c.completed, mrDeltaEl_(c.completed, p.completed, true), mrPct_(c.completed, c.total)));
    g.appendChild(mrKpi_('Cancelled', c.cancelled, mrDeltaEl_(c.cancelled, p.cancelled, false), mrPct_(c.cancelled, c.total)));
    var wrap = el('div');
    wrap.appendChild(g);
    wrap.appendChild(el('div', 'mr-foot', 'Total = Pending + Allocated + In Progress (Reached, Loading, On Trip) + Completed + Cancelled. Cancelled includes Rejected: ' + c.rejected + ' now, ' + p.rejected + ' in the previous period.'));
    return wrap;
  }

  function mrProcessKpis_(data) {
    var p = data.process;
    var g = mrKpiGrid_(3);
    g.appendChild(mrKpi_('Avg. Request to Allocation', mrDur_(p.requestToAllocation.ms), mrNote_('Raised → vehicle allocated · ' + p.requestToAllocation.n + ' trips')));
    g.appendChild(mrKpi_('Avg. Loading Time', mrDur_(p.loading.ms), mrNote_('Loading start → end · ' + p.loading.n + ' trips')));
    g.appendChild(mrKpi_('Avg. Trip Time', mrDur_(p.trip.ms), mrNote_('Trip start → end · ' + p.trip.n + ' trips')));
    return g;
  }

  function mrGapKpis_(data) {
    var x = data.gaps;
    var g = mrKpiGrid_(4);
    g.appendChild(mrKpi_('Required vs Planned', mrSigned_(x.requiredToPlanned.ms), mrNote_('Planned start vs required time · ' + x.requiredToPlanned.n + ' trips')));
    g.appendChild(mrKpi_('Planned vs Actual Reached', mrSigned_(x.plannedToReached.ms), mrNote_('Reached vs planned start · ' + x.plannedToReached.n + ' trips')));
    g.appendChild(mrKpi_('Reached vs Load Start', mrDur_(x.reachedToLoadStart.ms), mrNote_('Reached → loading starts · ' + x.reachedToLoadStart.n + ' trips')));
    g.appendChild(mrKpi_('Load End vs Trip Start', mrDur_(x.loadEndToTripStart.ms), mrNote_('Loading ends → trip starts · ' + x.loadEndToTripStart.n + ' trips')));
    return g;
  }

  function mrTable_(headers, rows, totalRow) {
    var wrap = el('div', 'mr-table-wrap');
    var t = el('table', 'mr-table');
    var thead = el('thead'), htr = el('tr');
    headers.forEach(function (h, i) { var th = el('th', i === 0 ? 'left' : '', h); htr.appendChild(th); });
    thead.appendChild(htr);
    t.appendChild(thead);
    var tb = el('tbody');
    function addRow(cells, cls) {
      var tr = el('tr', cls || '');
      cells.forEach(function (c, i) {
        if (c && typeof c === 'object') {
          var td = el('td', i === 0 ? 'left' : '', String(c.t));
          if (c.s) td.appendChild(el('span', 'mr-pct', c.s));
          tr.appendChild(td);
        } else {
          tr.appendChild(el('td', i === 0 ? 'left' : '', String(c)));
        }
      });
      tb.appendChild(tr);
    }
    rows.forEach(function (r) { addRow(r); });
    if (!rows.length) {
      var tr0 = el('tr'); var td0 = el('td', 'left', 'No requests in this period.'); td0.colSpan = headers.length; tr0.appendChild(td0); tb.appendChild(tr0);
    }
    if (totalRow && rows.length) addRow(totalRow, 'total');
    t.appendChild(tb);
    wrap.appendChild(t);
    return wrap;
  }

  function mrGroupColLabel_(data) { return data.groupBy === 'user' ? 'User' : 'Department'; }

  function mrStatusTable_(data, maxRows) {
    var groups = mrLimitGroups_(data.groups, maxRows);
    function line(label, x) {
      function cell(n) { return { t: n, s: mrPct_(n, x.total) }; }
      return [label, x.total, cell(x.pending), cell(x.allocated), cell(x.inProgress), cell(x.completed), cell(x.cancelled)];
    }
    var rows = groups.map(function (g) { return line(g.label, g); });
    var c = data.stats.current;
    return mrTable_([mrGroupColLabel_(data), 'Total Request', 'Pending', 'Allocated', 'In Progress', 'Completed', 'Cancelled'],
      rows, line('Total', c));
  }

  function mrProcessTable_(data, maxRows) {
    var groups = mrLimitGroups_(data.groups, maxRows);
    function line(label, p, g) {
      return [label, mrDur_(p.requestToAllocation.ms), mrDur_(p.loading.ms), mrDur_(p.trip.ms),
        mrSigned_(g.requiredToPlanned.ms), mrSigned_(g.plannedToReached.ms), mrDur_(g.reachedToLoadStart.ms), mrDur_(g.loadEndToTripStart.ms)];
    }
    var rows = groups.map(function (g) { return line(g.label, g.process, g.gaps); });
    return mrTable_([mrGroupColLabel_(data), 'Request to Allocation', 'Avg. Loading', 'Avg. Trip', 'Required vs Planned', 'Planned vs Reached', 'Reached vs Load Start', 'Load End vs Trip Start'],
      rows, line('All', data.process, data.gaps));
  }

  function mrBarChart_(title, items, maxBars, color) {
    var box = el('div', 'mr-chart');
    box.appendChild(el('div', 'mr-chart-title', title));
    var list = items.slice(0, maxBars);
    if (!list.length) { box.appendChild(el('div', 'mr-chart-empty', 'No trips in this period.')); return box; }
    var max = 0;
    list.forEach(function (i) { if (i.count > max) max = i.count; });
    list.forEach(function (i) {
      var row = el('div', 'mr-bar-row');
      row.appendChild(el('div', 'mr-bar-label', i.label));
      var track = el('div', 'mr-bar-track');
      var bar = el('div', 'mr-bar-fill');
      bar.style.width = Math.max(3, Math.round((i.count / max) * 100)) + '%';
      bar.style.background = color;
      track.appendChild(bar);
      row.appendChild(track);
      row.appendChild(el('div', 'mr-bar-val', String(i.count)));
      box.appendChild(row);
    });
    box.appendChild(el('div', 'mr-chart-foot', 'Total trips per ' + (title.indexOf('Vehicle') === 0 ? 'vehicle' : 'driver')));
    return box;
  }

  function mrCharts_(data, maxBars) {
    var row = el('div', 'mr-charts');
    row.appendChild(mrBarChart_('Vehicle-wise Total Trips', data.vehicleTrips, maxBars, '#f8a51a'));
    row.appendChild(mrBarChart_('Driver-wise Total Trips', data.driverTrips, maxBars, '#6f9c82'));
    return row;
  }

  function mrInsights_(data) {
    var ol = el('ol', 'mr-insights');
    data.insights.forEach(function (t, i) { var li = el('li'); li.appendChild(el('span', 'mr-num', String(i + 1))); li.appendChild(el('span', '', t)); ol.appendChild(li); });
    return ol;
  }

  function mrFilterBar_(data) {
    var wrap = el('div');
    var bar = el('div', 'mr-filterbar');
    var a = el('div'); a.innerHTML = 'Date range: <b></b>'; a.querySelector('b').textContent = data.period.label;
    var b = el('div'); b.innerHTML = 'Department: <b></b>'; b.querySelector('b').textContent = data.department ? data.department.name : 'All Departments';
    bar.appendChild(a); bar.appendChild(b);
    wrap.appendChild(bar);
    wrap.appendChild(el('div', 'mr-compare', 'Compared with the previous period: ' + data.previous.label));
    return wrap;
  }

  function mrGroupNote_(data) {
    return data.groupBy === 'user' ? 'user-wise for ' + (data.department ? data.department.name : '') : 'department-wise';
  }

  // The whole report as page-like sections (used on screen)
  function mrBuildScreen_(data) {
    var doc = el('div', 'mr-doc');
    var t = el('div', 'mr-title', MR_TITLE);
    doc.appendChild(t);
    doc.appendChild(el('div', 'mr-rule'));
    doc.appendChild(mrFilterBar_(data));
    doc.appendChild(mrSection_('Request Summary', 'vs previous period'));
    doc.appendChild(mrRequestKpis_(data));
    doc.appendChild(mrSection_('Process Time', 'average per trip'));
    doc.appendChild(mrProcessKpis_(data));
    doc.appendChild(mrSection_('Process Gap Time', '+ later · − earlier'));
    doc.appendChild(mrGapKpis_(data));
    doc.appendChild(mrSection_('Request Status', mrGroupNote_(data)));
    doc.appendChild(mrStatusTable_(data, 0));
    doc.appendChild(mrSection_('Process Time and Gap Time', mrGroupNote_(data)));
    doc.appendChild(mrProcessTable_(data, 0));
    doc.appendChild(mrSection_('Trips by Vehicle and Driver', 'top 10'));
    doc.appendChild(mrCharts_(data, 10));
    doc.appendChild(mrSection_('Key Insights', ''));
    doc.appendChild(mrInsights_(data));
    return doc;
  }


  // ----- Timeline Summary (department wise): the same stages as a request's Timeline -----

  var MR_TL_HEAD_ = {
    raisedToAllocated: 'Request → Allocation', allocatedToReached: 'Allocation → Reached',
    reachedToLoadStart: 'Reached → Load Start', loading: 'Loading Time',
    readyToTripStart: 'Ready → Trip Start', trip: 'Trip Time', total: 'Total (Request → Completed)'
  };
  var MR_TL_COLORS_ = { raisedToAllocated: '#f8a51a', allocatedToReached: '#0b2014', reachedToLoadStart: '#6f9c82',
    loading: '#c8433c', readyToTripStart: '#2f6fed', trip: '#b08d1e' };

  function mrTimelineTable_(data, maxRows) {
    var groups = mrLimitGroups_(data.groups, maxRows);
    var stages = data.timelineStages;
    function line(label, tl) {
      var row = [label, tl.requests, tl.completed];
      stages.forEach(function (s) {
        var v = tl.stages[s.key];
        row.push({ t: mrDur_(v.ms), s: v.n ? '(' + v.n + ')' : '' });
      });
      return row;
    }
    var heads = [mrGroupColLabel_(data), 'Requests', 'Completed'].concat(stages.map(function (s) { return MR_TL_HEAD_[s.key] || s.label; }));
    var rows = groups.map(function (g) { return line(g.label, g.timeline); });
    var wrap = mrTable_(heads, rows, line('All', data.timeline));
    wrap.classList.add('mr-tl-table');
    return wrap;
  }

  // One bar showing where the time goes, from request to trip end (average of all requests)
  function mrTimelineBar_(data) {
    var box = el('div', 'mr-tlbar-box');
    var stages = data.timelineStages.filter(function (s) { return s.key !== 'total'; });
    var total = 0;
    stages.forEach(function (s) { var v = data.timeline.stages[s.key]; if (v.ms) total += v.ms; });
    if (!total) { box.appendChild(el('div', 'mr-chart-empty', 'No timeline data in this period yet.')); return box; }
    var bar = el('div', 'mr-tlbar');
    stages.forEach(function (s) {
      var v = data.timeline.stages[s.key];
      if (!v.ms) return;
      var seg = el('div', 'mr-tlseg');
      seg.style.width = Math.max(1.5, (v.ms / total) * 100) + '%';
      seg.style.background = MR_TL_COLORS_[s.key] || '#999';
      seg.title = (MR_TL_HEAD_[s.key] || s.label) + ': ' + mrDur_(v.ms);
      bar.appendChild(seg);
    });
    box.appendChild(bar);
    var legend = el('div', 'mr-tllegend');
    stages.forEach(function (s) {
      var v = data.timeline.stages[s.key];
      var item = el('span', 'mr-tlitem');
      var dot = el('i', 'mr-tldot'); dot.style.background = MR_TL_COLORS_[s.key] || '#999';
      item.appendChild(dot);
      item.appendChild(document.createTextNode((MR_TL_HEAD_[s.key] || s.label) + ': ' + (v.ms ? mrDur_(v.ms) : '-')));
      legend.appendChild(item);
    });
    box.appendChild(legend);
    var tot = data.timeline.stages.total;
    box.appendChild(el('div', 'mr-tlnote', 'Average total from request to trip completed: ' + (tot.ms ? mrDur_(tot.ms) : '-') + (tot.n ? ' (' + tot.n + ' completed requests)' : '')));
    return box;
  }

  var MR_TL_NOTE_ = 'Average time spent between the stages of the request timeline (the same stages the Timeline button shows for one request). The figure in brackets is the number of requests counted. Loading stages apply to Goods Vehicles only.';

  function mrBuildTimelineScreen_(data) {
    var doc = el('div', 'mr-doc');
    doc.appendChild(el('div', 'mr-title', MR_TITLE + ' – Timeline Summary'));
    doc.appendChild(el('div', 'mr-rule'));
    doc.appendChild(mrFilterBar_(data));
    doc.appendChild(mrSection_('Average Timeline', 'all requests in the period'));
    doc.appendChild(mrTimelineBar_(data));
    doc.appendChild(mrSection_('Timeline Summary', mrGroupNote_(data)));
    doc.appendChild(mrTimelineTable_(data, 0));
    doc.appendChild(el('div', 'mr-foot', MR_TL_NOTE_));
    return doc;
  }

  function mrBuildTimelinePdfPages_(data, opts) {
    var tight = opts.tight ? ' tight' : '';
    var p = el('div', 'mr-page' + tight), b = el('div', 'mr-body');
    b.appendChild(mrPdfHeader_());
    b.appendChild(el('div', 'mr-title', MR_TITLE));
    b.appendChild(el('div', 'mr-subtitle', 'Timeline Summary'));
    b.appendChild(el('div', 'mr-rule'));
    b.appendChild(mrFilterBar_(data));
    b.appendChild(mrSection_('Average Timeline', 'all requests in the period'));
    b.appendChild(mrTimelineBar_(data));
    b.appendChild(mrSection_('Timeline Summary', mrGroupNote_(data)));
    b.appendChild(mrTimelineTable_(data, opts.rows));
    b.appendChild(el('div', 'mr-foot', MR_TL_NOTE_));
    p.appendChild(b);
    p.appendChild(mrPdfFooter_(data, 1, 1));
    return [p];
  }

  // ----- PDF: exactly two A4 pages in the same look as the factory production report -----

  function mrPdfHeader_() {
    var h = el('div', 'mr-header');
    var logo = el('img', 'mr-logo-client'); logo.src = 'client-logo.png'; logo.alt = '';
    logo.onerror = function () { logo.style.visibility = 'hidden'; };
    var name = el('div', 'mr-company', MR_COMPANY);
    var pw = el('img', 'mr-logo-powered'); pw.src = 'powered-by-logo.png'; pw.alt = '';
    pw.onerror = function () { pw.style.visibility = 'hidden'; };
    h.appendChild(logo); h.appendChild(name); h.appendChild(pw);
    var wrap = el('div');
    wrap.appendChild(h);
    wrap.appendChild(el('div', 'mr-rule thick'));
    return wrap;
  }

  function mrPdfFooter_(data, pageNo, totalPages) {
    var f = el('div', 'mr-pdf-footer');
    f.appendChild(el('span', '', 'Generated ' + data.generatedAt + ' · Otto Transport System'));
    f.appendChild(el('span', '', 'Page ' + pageNo + ' of ' + (totalPages || 2)));
    return f;
  }

  function mrBuildPdfPages_(data, opts) {
    var tight = opts.tight ? ' tight' : '';
    var p1 = el('div', 'mr-page' + tight), b1 = el('div', 'mr-body');
    b1.appendChild(mrPdfHeader_());
    b1.appendChild(el('div', 'mr-title', MR_TITLE));
    b1.appendChild(el('div', 'mr-rule'));
    b1.appendChild(mrFilterBar_(data));
    b1.appendChild(mrSection_('Request Summary', data.period.label + ' · change vs ' + data.previous.label));
    b1.appendChild(mrRequestKpis_(data));
    b1.appendChild(mrSection_('Process Time', 'average per trip'));
    b1.appendChild(mrProcessKpis_(data));
    b1.appendChild(mrSection_('Process Gap Time', '+ later · − earlier than the previous step'));
    b1.appendChild(mrGapKpis_(data));
    b1.appendChild(mrSection_('Request Status', mrGroupNote_(data)));
    b1.appendChild(mrStatusTable_(data, opts.rows));
    p1.appendChild(b1);
    p1.appendChild(mrPdfFooter_(data, 1));

    var p2 = el('div', 'mr-page' + tight), b2 = el('div', 'mr-body');
    var run = el('div', 'mr-runhead');
    run.appendChild(el('b', '', MR_TITLE));
    run.appendChild(el('span', '', data.period.label + (data.department ? ' · ' + data.department.name : ' · All Departments')));
    b2.appendChild(run);
    b2.appendChild(el('div', 'mr-rule thick'));
    b2.appendChild(mrSection_('Process Time and Gap Time', mrGroupNote_(data)));
    b2.appendChild(mrProcessTable_(data, opts.rows));
    b2.appendChild(mrSection_('Trips by Vehicle and Driver', 'top ' + opts.bars));
    b2.appendChild(mrCharts_(data, opts.bars));
    b2.appendChild(mrSection_('Key Insights', 'from the data above'));
    b2.appendChild(mrInsights_(data));
    p2.appendChild(b2);
    p2.appendChild(mrPdfFooter_(data, 2));
    return [p1, p2];
  }

  function mrImagesReady_(root) {
    var imgs = Array.prototype.slice.call(root.querySelectorAll('img'));
    return Promise.all(imgs.map(function (im) {
      if (im.complete) return null;
      return new Promise(function (res) { im.addEventListener('load', res); im.addEventListener('error', res); });
    }));
  }

  // Export as PDF: the two A4 pages are built in a hidden area, then the browser's
  // own print window opens with only those pages (Destination: Save as PDF).
  // Text stays sharp, and no outside library is needed.
  function mrExportPdf_(data, button, mode) {
    var stage = document.getElementById('mrPrintRoot');
    if (stage) stage.parentNode.removeChild(stage);
    stage = el('div', 'mr-pdf-stage');
    stage.id = 'mrPrintRoot';
    document.body.appendChild(stage);

    // Try the normal layout first; if a page would overflow, use smaller settings until both pages fit.
    var attempts = [
      { rows: 12, bars: 8, tight: false }, { rows: 10, bars: 8, tight: true },
      { rows: 8, bars: 6, tight: true }, { rows: 6, bars: 5, tight: true }
    ];
    for (var i = 0; i < attempts.length; i++) {
      stage.textContent = '';
      var pages = mode === 'timeline' ? mrBuildTimelinePdfPages_(data, attempts[i]) : mrBuildPdfPages_(data, attempts[i]);
      pages.forEach(function (p) { stage.appendChild(p); });
      var fits = pages.every(function (p) { var b = p.querySelector('.mr-body'); return b.scrollHeight <= b.clientHeight + 1; });
      if (fits) break;
    }

    var oldTitle = document.title;
    document.title = 'Transport_Vehicle_Allocation_Report' + (mode === 'timeline' ? '_Timeline' : '') + '_' + data.period.from + (data.period.to !== data.period.from ? '_to_' + data.period.to : '');
    function cleanup() {
      window.removeEventListener('afterprint', cleanup);
      document.title = oldTitle;
      var st = document.getElementById('mrPrintRoot');
      if (st && st.parentNode) st.parentNode.removeChild(st);
    }
    window.addEventListener('afterprint', cleanup);

    mrImagesReady_(stage).then(function () {
      window.print();
    });
  }

  function mrExportCsv_(data) {
    var c = data.stats.current, p = data.stats.previous;
    function chg(a, b) { return b ? Math.round(((a - b) / b) * 100) + '%' : ''; }
    var rows = [];
    rows.push([MR_TITLE]);
    rows.push(['Company', MR_COMPANY]);
    rows.push(['Date range', data.period.label]);
    rows.push(['Department', data.department ? data.department.name : 'All Departments']);
    rows.push(['Compared with', data.previous.label]);
    rows.push(['Generated', data.generatedAt]);
    rows.push([]);
    rows.push(['REQUEST SUMMARY']);
    rows.push(['Metric', 'This period', '% of requests raised', 'Previous period', 'Change']);
    [['Total Request', 'total'], ['Pending', 'pending'], ['Allocated', 'allocated'], ['In Progress (Reached, Loading, On Trip)', 'inProgress'], ['Completed', 'completed'], ['Cancelled (includes Rejected)', 'cancelled'], ['   of which Rejected', 'rejected']].forEach(function (m) {
      rows.push([m[0], c[m[1]], mrPct_(c[m[1]], c.total), p[m[1]], chg(c[m[1]], p[m[1]])]);
    });
    rows.push([]);
    rows.push(['PROCESS TIME AND GAP TIME (average, minutes)']);
    rows.push(['Metric', 'Average minutes', 'Trips counted']);
    function mins(v) { return v.ms === null ? '' : Math.round(v.ms / 60000); }
    rows.push(['Request to Allocation', mins(data.process.requestToAllocation), data.process.requestToAllocation.n]);
    rows.push(['Loading Time', mins(data.process.loading), data.process.loading.n]);
    rows.push(['Trip Time', mins(data.process.trip), data.process.trip.n]);
    rows.push(['Required vs Planned (+ later / - earlier)', mins(data.gaps.requiredToPlanned), data.gaps.requiredToPlanned.n]);
    rows.push(['Planned vs Actual Reached (+ later / - earlier)', mins(data.gaps.plannedToReached), data.gaps.plannedToReached.n]);
    rows.push(['Reached vs Load Start', mins(data.gaps.reachedToLoadStart), data.gaps.reachedToLoadStart.n]);
    rows.push(['Load End vs Trip Start', mins(data.gaps.loadEndToTripStart), data.gaps.loadEndToTripStart.n]);
    rows.push([]);
    rows.push([(data.groupBy === 'user' ? 'USER-WISE' : 'DEPARTMENT-WISE') + ' REQUEST STATUS']);
    rows.push([mrGroupColLabel_(data), 'Total Request', 'Pending', 'Allocated', 'In Progress', 'Completed', 'Cancelled (incl. Rejected)', 'of which Rejected', 'Pending %', 'Allocated %', 'In Progress %', 'Completed %', 'Cancelled %']);
    function statusLine(label, g) {
      return [label, g.total, g.pending, g.allocated, g.inProgress, g.completed, g.cancelled, g.rejected,
        mrPct_(g.pending, g.total), mrPct_(g.allocated, g.total), mrPct_(g.inProgress, g.total), mrPct_(g.completed, g.total), mrPct_(g.cancelled, g.total)];
    }
    data.groups.forEach(function (g) { rows.push(statusLine(g.label, g)); });
    rows.push(statusLine('Total', c));
    rows.push([]);
    rows.push([(data.groupBy === 'user' ? 'USER-WISE' : 'DEPARTMENT-WISE') + ' PROCESS TIME AND GAP TIME (average, minutes)']);
    rows.push([mrGroupColLabel_(data), 'Request to Allocation', 'Avg Loading', 'Avg Trip', 'Required vs Planned', 'Planned vs Reached', 'Reached vs Load Start', 'Load End vs Trip Start']);
    data.groups.forEach(function (g) {
      rows.push([g.label, mins(g.process.requestToAllocation), mins(g.process.loading), mins(g.process.trip),
        mins(g.gaps.requiredToPlanned), mins(g.gaps.plannedToReached), mins(g.gaps.reachedToLoadStart), mins(g.gaps.loadEndToTripStart)]);
    });
    rows.push([]);
    rows.push([(data.groupBy === 'user' ? 'USER-WISE' : 'DEPARTMENT-WISE') + ' TIMELINE SUMMARY (average, minutes)']);
    rows.push([mrGroupColLabel_(data), 'Requests', 'Completed'].concat(data.timelineStages.map(function (s) { return MR_TL_HEAD_[s.key] || s.label; })));
    function tlLine(label, tl) {
      return [label, tl.requests, tl.completed].concat(data.timelineStages.map(function (s) { return mins(tl.stages[s.key]); }));
    }
    data.groups.forEach(function (g) { rows.push(tlLine(g.label, g.timeline)); });
    rows.push(tlLine('All', data.timeline));
    rows.push([]);
    rows.push(['VEHICLE-WISE TOTAL TRIPS']);
    rows.push(['Vehicle', 'Trips']);
    data.vehicleTrips.forEach(function (v) { rows.push([v.label, v.count]); });
    rows.push([]);
    rows.push(['DRIVER-WISE TOTAL TRIPS']);
    rows.push(['Driver', 'Trips']);
    data.driverTrips.forEach(function (v) { rows.push([v.label, v.count]); });
    rows.push([]);
    rows.push(['KEY INSIGHTS']);
    data.insights.forEach(function (t, i) { rows.push([(i + 1) + '. ' + t]); });
    downloadCsv_('Management_Report_' + data.period.from + (data.period.to !== data.period.from ? '_to_' + data.period.to : ''), null, rows);
  }

  // ----- Pending Requests (vehicle not yet allotted): every open request, no date limit -----

  var PR_TITLE = 'Pending Request Report';
  var PR_NOTE = 'All requests with status Pending or Approved that have no vehicle allotted yet, whatever date they were raised. Overdue = required date and time has already passed. Waiting = time since the request was raised.';
  var PR_C = { brand: '#f8a51a', ink: '#0b2014', muted: '#5f6b7a', band: '#e6f0e9', line: '#dce2ea', soft: '#eceeef', bad: '#c8463b', badSoft: '#fbe4e1' };

  // India wall-clock time is kept in the UTC fields, so it is right on any device
  function prNowMs_() { return Date.now() + 330 * 60000; }

  // 'dd/MM/yyyy' or 'yyyy-MM-dd', plus '14:30:00' or '02:30 PM' -> ms, or null
  function prMs_(dateText, timeText) {
    var iso = toIsoLoose_(dateText);
    if (!iso) return null;
    var t = String(timeText || '').match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
    var p = iso.split('-'), h = 0, m = 0;
    if (t) {
      h = Number(t[1]); m = Number(t[2]);
      if (t[3]) h = (h % 12) + (t[3].toUpperCase() === 'PM' ? 12 : 0);
    }
    return Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]), h, m);
  }

  function prNice_(ms) {
    if (ms === null) return '–';
    var d = new Date(ms), h = d.getUTCHours();
    return mrPad2_(d.getUTCDate()) + '-' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()] + '-' + d.getUTCFullYear() +
      ' ' + mrPad2_(h % 12 || 12) + ':' + mrPad2_(d.getUTCMinutes()) + (h < 12 ? ' AM' : ' PM');
  }

  // Turns the request list into the report: only vehicle-not-allotted rows, earliest required first
  function prBuild_(requests, nowMs, deptId, deptName) {
    var rows = requests.filter(function (r) {
      return r.allocatable && (!deptId || String(r.departmentId).trim() === deptId);
    }).map(function (r) {
      var raised = prMs_(r.requestDateTime, String(r.requestDateTime || '').replace(/^\S+\s*/, ''));
      // A request without a time counts as due at the end of that day
      var required = prMs_(r.requiredDate, r.requiredTime || '23:59');
      return {
        id: String(r.requestId), raised: raised, required: required,
        by: String(r.requestedByName || ''), mobile: String(r.requestedByMobile || ''), dept: String(r.departmentName || ''),
        from: String(r.fromLocationName || ''), to: String(r.toLocationName || ''),
        type: String(r.requiredType || ''), subType: String(r.requiredSubType || ''), load: String(r.requiredCapacity || ''),
        purpose: String(r.purpose || ''), goods: String(r.goodsDescription || ''), remarks: String(r.remarks || ''),
        priority: String(r.priority || 'Normal'), urgent: /^urgent$/i.test(String(r.priority || '').trim()),
        waiting: raised === null ? null : Math.max(0, nowMs - raised),
        overdue: required !== null && required < nowMs ? nowMs - required : 0
      };
    }).sort(function (a, b) {
      var x = a.required === null ? Infinity : a.required, y = b.required === null ? Infinity : b.required;
      return x === y ? (a.id < b.id ? -1 : 1) : (x < y ? -1 : 1);
    });
    var longest = null;
    rows.forEach(function (r) { if (r.waiting !== null && (longest === null || r.waiting > longest)) longest = r.waiting; });
    return {
      rows: rows, asOn: prNice_(nowMs), deptName: deptName || 'All Departments',
      kpis: [
        { label: 'Total Pending', value: String(rows.length), note: 'Vehicle not yet allotted' },
        { label: 'Urgent', value: String(rows.filter(function (r) { return r.urgent; }).length), note: 'Priority marked Urgent' },
        { label: 'Overdue', value: String(rows.filter(function (r) { return r.overdue; }).length), note: 'Required time already passed', bad: true },
        { label: 'Longest Waiting', value: mrDur_(longest), note: 'Since the request was raised' }
      ]
    };
  }

  // One definition of the columns, used by the screen, the PDF and the image.
  // get() returns lines: { t: text, k: 'bold' | 'muted' | 'bad' | 'pill' }
  var PR_COLS = [
    { h: 'S.No', w: 34, get: function (r, i) { return [{ t: String(i + 1) }]; } },
    { h: 'Request ID', w: 76, get: function (r) { return [{ t: r.id, k: 'bold' }]; } },
    { h: 'Requested On', w: 86, get: function (r) { return [{ t: prNice_(r.raised) }]; } },
    { h: 'Requested By', w: 116, get: function (r) { return [{ t: r.by }, { t: r.mobile, k: 'muted' }]; } },
    { h: 'Department', w: 100, get: function (r) { return [{ t: r.dept || '–' }]; } },
    { h: 'From → To', w: 172, get: function (r) { return [{ t: r.from }, { t: '→ ' + r.to }]; } },
    { h: 'Required On', w: 104, get: function (r) { return [{ t: prNice_(r.required), k: 'bold' }, { t: r.overdue ? 'Overdue ' + mrDur_(r.overdue) : '', k: 'bad' }]; } },
    { h: 'Vehicle / Load', w: 98, get: function (r) { return [{ t: r.type + (r.subType ? ' (' + r.subType + ')' : '') }, { t: r.load ? 'Count: ' + r.load : '', k: 'muted' }]; } },
    { h: 'Purpose', w: 144, get: function (r) { return [{ t: r.purpose }, { t: r.goods, k: 'muted' }]; } },
    { h: 'Priority', w: 64, get: function (r) { return [{ t: r.priority, k: r.urgent ? 'pill' : '' }]; } },
    { h: 'Waiting', w: 65, get: function (r) { return [{ t: mrDur_(r.waiting), k: 'bold' }]; } }
  ];

  function prRenderScreen_(out, rep) {
    var doc = el('div', 'mr-doc');
    doc.appendChild(el('div', 'mr-title', PR_TITLE));
    doc.appendChild(el('div', 'mr-rule'));
    var bar = el('div', 'mr-filterbar');
    [['As on: ', rep.asOn], ['Department: ', rep.deptName]].forEach(function (x) {
      var d = el('div', '', x[0]); d.appendChild(el('b', '', x[1])); bar.appendChild(d);
    });
    doc.appendChild(bar);
    var g = mrKpiGrid_(4);
    g.style.marginTop = '14px';
    rep.kpis.forEach(function (k) {
      var card = mrKpi_(k.label, k.value, mrNote_(k.note));
      if (k.bad && k.value !== '0') card.querySelector('.mr-kpi-value').classList.add('mr-pend-bad');
      g.appendChild(card);
    });
    doc.appendChild(g);
    doc.appendChild(mrSection_('Vehicle Not Yet Allotted', 'earliest required date first'));

    var wrap = el('div', 'mr-table-wrap table-wrap'), t = el('table', 'mr-table mr-pend-table');
    var thead = el('thead'), htr = el('tr'), tb = el('tbody');
    PR_COLS.forEach(function (c) { htr.appendChild(el('th', '', c.h)); });
    thead.appendChild(htr); t.appendChild(thead);
    tb.id = 'mrPendBody';
    t.appendChild(tb); wrap.appendChild(t); doc.appendChild(wrap);
    doc.appendChild(el('div', 'mr-foot', PR_NOTE));
    out.appendChild(doc);

    if (!rep.rows.length) {
      var tr0 = el('tr'), td0 = el('td', '', 'No pending requests. Every request has a vehicle allotted.');
      td0.colSpan = PR_COLS.length; tr0.appendChild(td0); tb.appendChild(tr0);
      return;
    }
    pagedRender_('mrPendBody', rep.rows, function (pageRows) {
      tb.textContent = '';
      pageRows.forEach(function (r) {
        var tr = el('tr'), i = rep.rows.indexOf(r);
        PR_COLS.forEach(function (c) {
          var td = el('td');
          c.get(r, i).forEach(function (ln) {
            if (!ln.t) return;
            var d = el('div');
            d.appendChild(el('span', ln.k ? 'mr-pl-' + ln.k : '', ln.t));
            td.appendChild(d);
          });
          tr.appendChild(td);
        });
        tb.appendChild(tr);
      });
    });
  }

  // --- Drawing the report (C&B theme, no logos) on a canvas; the PDF and the image share it ---

  var PR_W = 1123, PR_H = 794, PR_M = 32, PR_LH = 14;   // A4 landscape at 96 dpi
  var PR_HEAD_FIRST = 254, PR_HEAD_NEXT = 50, PR_TH = 26, PR_FOOT = 58;

  function prFont_(size, weight) { return (weight || 400) + ' ' + size + 'px "Segoe UI", system-ui, Roboto, Arial, sans-serif'; }

  function prWrap_(ctx, text, width) {
    var lines = [], line = '';
    String(text).split(/\s+/).forEach(function (word) {
      if (!word) return;
      var next = line ? line + ' ' + word : word;
      if (ctx.measureText(next).width <= width) { line = next; return; }
      if (line) lines.push(line);
      // A single word longer than the column is cut into pieces
      while (ctx.measureText(word).width > width && word.length > 1) {
        var n = word.length - 1;
        while (n > 1 && ctx.measureText(word.slice(0, n)).width > width) n--;
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
    });
    if (line) lines.push(line);
    return lines;
  }

  function prLineFont_(k) { return prFont_(k === 'muted' ? 10 : 10.5, k === 'bold' || k === 'bad' || k === 'pill' ? 700 : 400); }

  // Wraps every cell once, giving each row its height
  function prMeasure_(rep) {
    var ctx = document.createElement('canvas').getContext('2d');
    return rep.rows.map(function (r, i) {
      var most = 1;
      var cells = PR_COLS.map(function (c) {
        var lines = [];
        c.get(r, i).forEach(function (ln) {
          if (!ln.t) return;
          ctx.font = prLineFont_(ln.k);
          prWrap_(ctx, ln.t, c.w - (ln.k === 'pill' ? 20 : 12)).forEach(function (t) { lines.push({ t: t, k: ln.k }); });
        });
        if (lines.length > most) most = lines.length;
        return lines;
      });
      return { cells: cells, h: most * PR_LH + 11 };
    });
  }

  // Splits the measured rows into pages that are at most pageH high
  function prPaginate_(rows, pageH) {
    var pages = [[]], used = PR_HEAD_FIRST + PR_TH + PR_FOOT;
    rows.forEach(function (r) {
      if (used + r.h > pageH && pages[pages.length - 1].length) {
        pages.push([]);
        used = PR_HEAD_NEXT + PR_TH + PR_FOOT;
      }
      pages[pages.length - 1].push(r);
      used += r.h;
    });
    return pages;
  }

  function prRound_(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function prDrawPage_(rep, rows, pageNo, pageCount, height, scale) {
    var cv = document.createElement('canvas');
    cv.width = Math.floor(PR_W * scale); cv.height = Math.floor(height * scale);
    var ctx = cv.getContext('2d');
    if (!ctx) throw new Error('canvas');
    ctx.scale(scale, scale);
    ctx.textBaseline = 'alphabetic';
    var inner = PR_W - PR_M * 2, right = PR_W - PR_M;
    function text(t, x, y, font, color, align) { ctx.font = font; ctx.fillStyle = color || PR_C.ink; ctx.textAlign = align || 'left'; ctx.fillText(t, x, y); }
    function rect(x, y, w, h, color) { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); }
    function pair(label, value, x, y, align) {
      var a = prFont_(12), b = prFont_(12, 700);
      ctx.font = b; var bw = ctx.measureText(value).width;
      ctx.font = a; var aw = ctx.measureText(label).width;
      var left = align === 'right' ? x - aw - bw : x;
      text(label, left, y, a); text(value, left + aw, y, b);
    }
    rect(0, 0, PR_W, height, '#ffffff');

    var y;
    if (pageNo === 1) {
      text(MR_COMPANY, PR_W / 2, 50, '900 26px "Segoe UI Black", "Segoe UI", system-ui, Roboto, Arial, sans-serif', PR_C.ink, 'center');
      rect(PR_M, 63, inner, 3, PR_C.brand);
      text(PR_TITLE, PR_W / 2, 92, prFont_(19, 700), PR_C.ink, 'center');
      ctx.fillStyle = PR_C.band; prRound_(ctx, PR_M, 104, inner, 28, 6); ctx.fill();
      pair('As on: ', rep.asOn, PR_M + 12, 122);
      pair('Department: ', rep.deptName, right - 12, 122, 'right');
      var gap = 12, tw = (inner - gap * 3) / 4;
      rep.kpis.forEach(function (k, i) {
        var x = PR_M + i * (tw + gap);
        ctx.strokeStyle = PR_C.line; ctx.lineWidth = 1; prRound_(ctx, x + 0.5, 142.5, tw - 1, 74, 10); ctx.stroke();
        text(k.label, x + 14, 161, prFont_(12.5, 600));
        text(k.value, x + 14, 189, '900 26px "Segoe UI Black", "Segoe UI", system-ui, Roboto, Arial, sans-serif', k.bad && k.value !== '0' ? PR_C.bad : PR_C.ink);
        text(k.note, x + 14, 207, prFont_(11), PR_C.muted);
      });
      text('Vehicle Not Yet Allotted', PR_M, 240, prFont_(15, 700));
      text('earliest required date first', right, 240, prFont_(11), PR_C.muted, 'right');
      y = PR_HEAD_FIRST;
    } else {
      text(PR_TITLE, PR_M, 34, prFont_(12, 700));
      text('As on ' + rep.asOn + ' · ' + rep.deptName, right, 34, prFont_(11), PR_C.muted, 'right');
      y = PR_HEAD_NEXT;
    }
    rect(PR_M, y - 8, inner, 2, PR_C.brand);

    rect(PR_M, y, inner, PR_TH, PR_C.brand);
    var cx = PR_M;
    PR_COLS.forEach(function (c) { text(c.h, cx + 6, y + 17, prFont_(11, 700)); cx += c.w; });
    y += PR_TH;

    rows.forEach(function (r) {
      var x = PR_M;
      r.cells.forEach(function (lines, ci) {
        lines.forEach(function (ln, li) {
          var ly = y + 16 + li * PR_LH, font = prLineFont_(ln.k), tx = x + 6;
          if (ln.k === 'pill') {
            ctx.font = font;
            ctx.fillStyle = PR_C.badSoft; prRound_(ctx, tx, ly - 11, ctx.measureText(ln.t).width + 12, 15, 7); ctx.fill();
            tx += 6;
          }
          text(ln.t, tx, ly, font, ln.k === 'muted' ? PR_C.muted : (ln.k === 'bad' || ln.k === 'pill' ? PR_C.bad : PR_C.ink));
        });
        x += PR_COLS[ci].w;
      });
      y += r.h;
      rect(PR_M, y - 1, inner, 1, PR_C.soft);
    });

    text(PR_NOTE, PR_M, height - 38, prFont_(9.5), PR_C.muted);
    rect(PR_M, height - 28, inner, 1, PR_C.soft);
    text('Generated ' + rep.asOn + ' · Otto Transport System', PR_M, height - 13, prFont_(10), PR_C.muted);
    if (pageCount > 1) text('Page ' + pageNo + ' of ' + pageCount, right, height - 13, prFont_(10), PR_C.muted, 'right');
    return cv;
  }

  // A small PDF file with one full-page picture per A4 landscape page
  function prPdfBlob_(jpegs) {
    var parts = [], offsets = [], length = 0;
    function add(x) {
      if (typeof x === 'string') { var b = new Uint8Array(x.length); for (var i = 0; i < x.length; i++) b[i] = x.charCodeAt(i) & 255; x = b; }
      parts.push(x); length += x.length;
    }
    function obj(n, body) { offsets[n] = length; add(n + ' 0 obj\n' + body); }
    var kids = jpegs.map(function (j, i) { return (3 + i * 3) + ' 0 R'; }).join(' ');
    add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    obj(2, '<< /Type /Pages /Count ' + jpegs.length + ' /Kids [' + kids + '] >>\nendobj\n');
    jpegs.forEach(function (j, i) {
      var p = 3 + i * 3, draw = 'q 841.89 0 0 595.28 0 0 cm /Im0 Do Q';
      obj(p, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 841.89 595.28] /Resources << /XObject << /Im0 ' + (p + 2) + ' 0 R >> >> /Contents ' + (p + 1) + ' 0 R >>\nendobj\n');
      obj(p + 1, '<< /Length ' + draw.length + ' >>\nstream\n' + draw + '\nendstream\nendobj\n');
      obj(p + 2, '<< /Type /XObject /Subtype /Image /Width ' + j.w + ' /Height ' + j.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + j.bytes.length + ' >>\nstream\n');
      add(j.bytes); add('\nendstream\nendobj\n');
    });
    var start = length, count = 3 + jpegs.length * 3, xref = 'xref\n0 ' + count + '\n0000000000 65535 f \n';
    for (var n = 1; n < count; n++) xref += ('0000000000' + offsets[n]).slice(-10) + ' 00000 n \n';
    add(xref + 'trailer\n<< /Size ' + count + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF');
    return new Blob(parts, { type: 'application/pdf' });
  }

  function prSaveBlob_(blob, name) {
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  }
  function prFileName_(ext) { return 'Pending_Request_Report_' + timestampForFileName_() + ext; }

  function prDownloadPdf_(rep) {
    var pages = prPaginate_(prMeasure_(rep), PR_H);
    var jpegs = pages.map(function (rows, i) {
      var cv = prDrawPage_(rep, rows, i + 1, pages.length, PR_H, 2.5);
      var bin = atob(cv.toDataURL('image/jpeg', 0.93).split(',')[1]);
      var bytes = new Uint8Array(bin.length);
      for (var k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      var out = { bytes: bytes, w: cv.width, h: cv.height };
      cv.width = cv.height = 0;   // frees memory on phones
      return out;
    });
    prSaveBlob_(prPdfBlob_(jpegs), prFileName_('.pdf'));
  }

  // One long picture with every row. A very long list becomes a few pictures so the text stays readable.
  function prDownloadImage_(rep) {
    var pages = prPaginate_(prMeasure_(rep), 6000), base = prFileName_('');
    pages.forEach(function (rows, i) {
      var h = (i ? PR_HEAD_NEXT : PR_HEAD_FIRST) + PR_TH + PR_FOOT;
      rows.forEach(function (r) { h += r.h; });
      // Phones refuse pictures above about 16 million pixels
      var scale = Math.min(2, Math.sqrt(16000000 / (PR_W * h)));
      prDrawPage_(rep, rows, i + 1, pages.length, h, scale).toBlob(function (blob) {
        if (!blob) { window.alert('The image could not be created. Please use Download PDF.'); return; }
        setTimeout(function () { prSaveBlob_(blob, base + (pages.length > 1 ? '_part' + (i + 1) : '') + '.png'); }, i * 600);
      }, 'image/png');
    });
  }

  function prExportCsv_(rep) {
    downloadCsv_('Pending_Request_Report',
      ['S.No', 'Request ID', 'Requested On', 'Requested By', 'Mobile', 'Department', 'From', 'To', 'Required On', 'Overdue', 'Vehicle Type', 'Sub Type', 'Passenger / Load Count', 'Purpose', 'Goods Description', 'Priority', 'Waiting', 'Remarks'],
      rep.rows.map(function (r, i) {
        return [i + 1, r.id, prNice_(r.raised), r.by, r.mobile, r.dept, r.from, r.to, prNice_(r.required), r.overdue ? mrDur_(r.overdue) : '',
          r.type, r.subType, r.load, r.purpose, r.goods, r.priority, mrDur_(r.waiting), r.remarks];
      }));
  }

  function loadManagementReport() {
    var page = document.getElementById('page');
    page.textContent = '';

    var controls = el('section', 'card mr-controls');
    controls.innerHTML =
      '<div class="mr-controls-top">' +
        '<h2>Management Report</h2>' +
        '<div class="mr-export-btns">' +
          '<button type="button" class="outline" id="mrCsvBtn" disabled>Export as CSV</button>' +
          '<button type="button" class="outline" id="mrImgBtn" disabled hidden>Download Image</button>' +
          '<button type="button" id="mrPdfBtn" disabled>Export as PDF</button>' +
        '</div>' +
      '</div>' +
      '<div class="mr-quick" id="mrQuick">' +
        '<button type="button" class="outline" data-q="today">Today</button>' +
        '<button type="button" class="outline" data-q="yesterday">Yesterday</button>' +
        '<button type="button" class="outline" data-q="last7">Last 7 Days</button>' +
        '<button type="button" class="outline" data-q="month">This Month</button>' +
      '</div>' +
      '<div class="mr-filter-row">' +
        '<div class="filter-field" id="mrFromWrap"><label for="mrFrom">From</label><input type="date" id="mrFrom"></div>' +
        '<div class="filter-field" id="mrToWrap"><label for="mrTo">To</label><input type="date" id="mrTo"></div>' +
        '<div class="filter-field"><label for="mrDept">Department</label><select id="mrDept"></select></div>' +
        '<button type="button" id="mrApplyBtn">Apply</button>' +
      '</div>';
    page.appendChild(controls);

    var tabs = el('div', 'mr-tabs');
    tabs.innerHTML = '<button type="button" data-tab="summary" class="mr-tab-on">Summary</button>' +
      '<button type="button" data-tab="timeline" class="mr-tab">Timeline Summary</button>' +
      '<button type="button" data-tab="pending" class="mr-tab">Pending Requests</button>';
    page.appendChild(tabs);

    var msg = el('p', 'msg muted', '');
    page.appendChild(msg);
    var out = el('div');
    page.appendChild(out);

    var current = null;
    var pending = null;          // { requests, nowMs } for the Pending Requests tab
    var pendingLoad = 0;
    var activeTab = 'summary';
    var notes = { report: null, pending: null };   // each data set keeps its own message
    function setNote(which, text, bad) {
      notes[which] = { text: text, bad: !!bad };
      showNote();
    }
    function showNote() {
      var n = notes[activeTab === 'pending' ? 'pending' : 'report'] || { text: '' };
      msg.className = n.bad ? 'msg bad' : 'msg muted';
      msg.textContent = n.text;
    }
    function pendingReport() {
      var deptName = deptEl.value && deptEl.selectedIndex >= 0 ? deptEl.options[deptEl.selectedIndex].textContent : '';
      return prBuild_(pending.requests, pending.nowMs, deptEl.value, deptName);
    }
    function renderOut() {
      var isPending = activeTab === 'pending';
      out.textContent = '';
      Array.prototype.forEach.call(tabs.querySelectorAll('button'), function (b) {
        b.className = b.getAttribute('data-tab') === activeTab ? 'mr-tab-on' : 'mr-tab';
      });
      // Pending Requests always shows everything still open, so the dates do not apply there
      ['mrQuick', 'mrFromWrap', 'mrToWrap'].forEach(function (id) { document.getElementById(id).hidden = isPending; });
      imgBtn.hidden = !isPending;
      pdfBtn.textContent = isPending ? 'Download PDF' : 'Export as PDF';
      applyBtn.textContent = isPending ? 'Refresh' : 'Apply';
      showNote();
      if (isPending) {
        var rep = pending ? pendingReport() : null;
        csvBtn.disabled = pdfBtn.disabled = imgBtn.disabled = !(rep && rep.rows.length);
        if (rep) prRenderScreen_(out, rep);
        return;
      }
      csvBtn.disabled = pdfBtn.disabled = !current;
      if (current) out.appendChild(activeTab === 'timeline' ? mrBuildTimelineScreen_(current) : mrBuildScreen_(current));
    }
    function loadPending() {
      var thisLoad = ++pendingLoad;
      pending = null;
      setNote('pending', 'Loading pending requests...');
      renderOut();
      callBackend('getGvRequests', [state.token], null,
        function (res) {
          if (thisLoad !== pendingLoad || !document.body.contains(out)) return;
          pending = { requests: res.data.requests || [], nowMs: prNowMs_() };
          resetPage_('mrPendBody');
          setNote('pending', '');
          if (activeTab === 'pending') renderOut();
        },
        function (err) {
          if (thisLoad !== pendingLoad || !document.body.contains(out)) return;
          if (isSessionError(err)) { showLogin(err); return; }
          setNote('pending', err, true);
        });
    }
    tabs.addEventListener('click', function (e) {
      var t = e.target && e.target.getAttribute && e.target.getAttribute('data-tab');
      if (!t) return;
      activeTab = t;
      if (t === 'pending') loadPending(); else renderOut();
    });
    var fromEl = document.getElementById('mrFrom'), toEl = document.getElementById('mrTo'), deptEl = document.getElementById('mrDept');
    var csvBtn = document.getElementById('mrCsvBtn'), pdfBtn = document.getElementById('mrPdfBtn'), imgBtn = document.getElementById('mrImgBtn'), applyBtn = document.getElementById('mrApplyBtn');

    function markQuick() {
      Array.prototype.forEach.call(document.querySelectorAll('#mrQuick button'), function (b) {
        var r = mrQuickRange_(b.getAttribute('data-q'));
        var on = r && r.from === fromEl.value && r.to === toEl.value;
        b.className = on ? 'mr-quick-on' : 'outline';
      });
    }

    function load() {
      if (!fromEl.value || !toEl.value) { setNote('report', 'Choose both dates.', true); return; }
      if (fromEl.value > toEl.value) { setNote('report', 'From date cannot be after To date.', true); return; }
      markQuick();
      setNote('report', 'Loading report...');
      if (activeTab !== 'pending') { csvBtn.disabled = true; pdfBtn.disabled = true; }
      var thisLoad = ++state.loadCounter;
      callBackend('getManagementReport', [state.token, { fromDate: fromEl.value, toDate: toEl.value, departmentId: deptEl.value }], applyBtn,
        function (res) {
          if (thisLoad !== state.loadCounter || state.current !== 'managementReport') return;
          current = res.data;
          setNote('report', '');
          if (activeTab !== 'pending') renderOut();
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          setNote('report', err, true);
        });
    }

    document.getElementById('mrQuick').addEventListener('click', function (e) {
      var q = e.target && e.target.getAttribute && e.target.getAttribute('data-q');
      if (!q) return;
      var r = mrQuickRange_(q);
      fromEl.value = r.from; toEl.value = r.to;
      load();
    });
    applyBtn.addEventListener('click', function () { if (activeTab === 'pending') loadPending(); else load(); });
    deptEl.addEventListener('change', function () {
      if (activeTab === 'pending' && pending) { resetPage_('mrPendBody'); renderOut(); }
      load();
    });
    csvBtn.addEventListener('click', function () {
      if (activeTab === 'pending') { if (pending) prExportCsv_(pendingReport()); return; }
      if (current) mrExportCsv_(current);
    });
    pdfBtn.addEventListener('click', function () {
      if (activeTab === 'pending') { if (pending) prDownloadPdf_(pendingReport()); return; }
      if (current) mrExportPdf_(current, pdfBtn, activeTab);
    });
    imgBtn.addEventListener('click', function () { if (pending) prDownloadImage_(pendingReport()); });

    var today = mrQuickRange_('today');
    fromEl.value = today.from; toEl.value = today.to;

    // Departments for the filter come from the Users page data call
    callBackend('getDepartments', [state.token], null,
      function (res) {
        var list = (res.data.departments || []).filter(function (d) { return d.isActive !== false; });
        fillSelect(deptEl, list, 'departmentId', 'departmentName', 'All Departments');
        load();
      },
      function () { fillSelect(deptEl, [], 'id', 'name', 'All Departments'); load(); });
  }



  // ---------- Calculations guide (Super Admin only) ----------

  function loadCalculations() {
    var page = document.getElementById('page');
    page.textContent = '';
    var card = el('section', 'card');
    card.innerHTML =
      '<div class="mr-controls-top"><h2>Calculations</h2></div>' +
      '<p class="muted">How every number in this app is calculated: Management Report, Dashboard, Reports and allocation rules.</p>' +
      '<div class="filter-bar"><input type="text" id="calcSearch" placeholder="Search a calculation, e.g. pending, loading, late..."></div>' +
      '<p class="msg muted" id="calcMsg">Loading...</p><div id="calcBody"></div>';
    page.appendChild(card);

    var sections = [];
    var thisLoad = ++state.loadCounter;

    function render() {
      var q = document.getElementById('calcSearch').value.trim().toLowerCase();
      var body = document.getElementById('calcBody');
      body.textContent = '';
      var shown = 0;
      sections.forEach(function (s) {
        var items = s.items.filter(function (i) {
          if (!q) return true;
          return (i.name + ' ' + i.formula + ' ' + i.note + ' ' + i.where + ' ' + s.title).toLowerCase().indexOf(q) >= 0;
        });
        if (!items.length) return;
        shown += items.length;
        var sec = el('div', 'calc-section');
        sec.appendChild(el('h3', '', s.title));
        if (s.intro) sec.appendChild(el('p', 'muted', s.intro));
        var wrap = el('div', 'table-wrap');
        var t = el('table', 'calc-table');
        var thead = el('thead');
        var htr = el('tr');
        ['Item', 'How it is calculated', 'Notes', 'Where used'].forEach(function (h) { htr.appendChild(el('th', '', h)); });
        thead.appendChild(htr);
        t.appendChild(thead);
        var tb = el('tbody');
        items.forEach(function (i) {
          var tr = el('tr');
          tr.appendChild(el('td', 'calc-name', i.name));
          tr.appendChild(el('td', '', i.formula));
          tr.appendChild(el('td', '', i.note || '-'));
          tr.appendChild(el('td', '', i.where || '-'));
          tb.appendChild(tr);
        });
        t.appendChild(tb);
        wrap.appendChild(t);
        sec.appendChild(wrap);
        body.appendChild(sec);
      });
      if (!shown) body.appendChild(el('p', 'muted', 'Nothing matches your search.'));
    }

    document.getElementById('calcSearch').addEventListener('input', render);

    callBackend('getCalculationGuide', [state.token], null,
      function (res) {
        if (thisLoad !== state.loadCounter || state.current !== 'calculations') return;
        sections = res.data.sections || [];
        document.getElementById('calcMsg').textContent = '';
        render();
      },
      function (err) {
        if (isSessionError(err)) { showLogin(err); return; }
        var m = document.getElementById('calcMsg');
        m.className = 'msg bad';
        m.textContent = err;
      });
  }

  // ---------- Reports (Admin) ----------

  function loadReports() {
    var page = document.getElementById('page');
    page.textContent = '';

    var filterCard = el('section', 'card');
    filterCard.innerHTML =
      '<h2>Reports</h2>' +
      '<p class="hint">Leave both dates blank to include everything.</p>' +
      '<div class="form-grid">' +
        '<div><label for="rpFrom">From Date (optional)</label><input id="rpFrom" type="date"></div>' +
        '<div><label for="rpTo">To Date (optional)</label><input id="rpTo" type="date"></div>' +
      '</div>' +
      '<div class="actions"><button type="button" id="rpApplyBtn">Apply</button><button type="button" id="rpResetBtn" class="outline">Reset</button></div>' +
      '<p class="msg" id="rpMsg"></p>';
    page.appendChild(filterCard);

    filterCard.querySelector('.actions').appendChild(
      exportButton_('Export to Excel', 'exportReportsExcel', function () {
        return [state.token, {
          fromDate: document.getElementById('rpFrom').value,
          toDate: document.getElementById('rpTo').value
        }];
      }));

    var summaryCard = el('section', 'card');
    summaryCard.innerHTML = '<h2>Summary</h2><div class="tiles" id="rpTiles"></div>';
    page.appendChild(summaryCard);

    var statusCard = el('section', 'card');
    statusCard.innerHTML =
      '<h2>Requests by Status</h2>' +
      '<div class="table-wrap"><table><thead><tr><th>Status</th><th>Count</th></tr></thead><tbody id="rpStatusBody"></tbody></table></div>';
    page.appendChild(statusCard);

    var vehicleCard = el('section', 'card');
    vehicleCard.innerHTML =
      '<h2>Vehicle Utilization</h2>' +
      '<div class="table-wrap"><table><thead><tr><th>Vehicle</th><th>Total Trips</th><th>Completed</th><th>Cancelled</th></tr></thead><tbody id="rpVehicleBody"></tbody></table></div>';
    page.appendChild(vehicleCard);

    var driverCard = el('section', 'card');
    driverCard.innerHTML =
      '<h2>Driver Utilization</h2>' +
      '<div class="table-wrap"><table><thead><tr><th>Driver</th><th>Total Trips</th><th>Completed</th><th>Cancelled</th></tr></thead><tbody id="rpDriverBody"></tbody></table></div>';
    page.appendChild(driverCard);

    var requestsCard = el('section', 'card');
    requestsCard.innerHTML =
      '<h2>Requests in Range</h2>' +
      '<div class="table-wrap"><table><thead><tr><th>Request ID</th><th>Required Date</th><th>Requested By</th><th>Department</th><th>Route</th><th>Status</th><th>Remarks</th></tr></thead><tbody id="rpRequestsBody"></tbody></table></div>';
    page.appendChild(requestsCard);

    function renderTiles(summary) {
      var tiles = document.getElementById('rpTiles');
      tiles.textContent = '';
      [
        { label: 'Total Requests', value: summary.totalRequests },
        { label: 'Pending', value: summary.pending },
        { label: 'Completed', value: summary.completed },
        { label: 'Cancelled', value: summary.cancelled },
        { label: 'Rejected', value: summary.rejected },
        { label: 'Total Allocations', value: summary.totalAllocations }
      ].forEach(function (it) {
        var tile = el('div', 'tile');
        tile.appendChild(el('div', 'tile-value', String(it.value)));
        tile.appendChild(el('div', 'tile-label', it.label));
        tiles.appendChild(tile);
      });
    }

    function renderStatusTable(rows) {
      var body = document.getElementById('rpStatusBody');
      body.textContent = '';
      rows.forEach(function (r) {
        var tr = document.createElement('tr');
        addStatusCell(tr, r.status, requestStatusClass(r.status));
        addCellText(tr, String(r.count));
        body.appendChild(tr);
      });
    }

    function renderUtilTable(bodyId, rows) {
      var body = document.getElementById(bodyId);
      body.textContent = '';
      if (rows.length === 0) {
        var tr = document.createElement('tr');
        addCellText(tr, 'No data for this range.');
        body.appendChild(tr);
        return;
      }
      rows.forEach(function (r) {
        var row = document.createElement('tr');
        addCellText(row, r.label);
        addCellText(row, String(r.total));
        addCellText(row, String(r.completed));
        addCellText(row, String(r.cancelled));
        body.appendChild(row);
      });
    }

    function renderRequestsTableSimple(rows) {
      pagedRender_('rpRequestsBody', rows, renderRequestsSimplePage, rows.length);
    }

    function renderRequestsSimplePage(rows) {
      var body = document.getElementById('rpRequestsBody');
      body.textContent = '';
      if (rows.length === 0) {
        var tr = document.createElement('tr');
        addCellText(tr, 'No requests in this range.');
        body.appendChild(tr);
        return;
      }
      rows.forEach(function (r) {
        var row = document.createElement('tr');
        addCellText(row, r.requestId);
        addCellText(row, r.requiredDate);
        addCellText(row, r.requestedByName);
        addCellText(row, r.departmentName || '-');
        addCellText(row, r.fromLocationName + ' \u2192 ' + r.toLocationName);
        addStatusCell(row, r.status, requestStatusClass(r.status));
        addCellText(row, r.remarks || '-');
        body.appendChild(row);
      });
    }

    function load() {
      resetPage_('rpRequestsBody');
      var msg = document.getElementById('rpMsg');
      msg.textContent = 'Loading...';
      msg.className = 'msg';

      var payload = {
        fromDate: document.getElementById('rpFrom').value,
        toDate: document.getElementById('rpTo').value
      };

      callBackend('getReportsData', [state.token, payload], document.getElementById('rpApplyBtn'),
        function (res) {
          msg.textContent = '';
          renderTiles(res.data.summary);
          renderStatusTable(res.data.requestsByStatus);
          renderUtilTable('rpVehicleBody', res.data.vehicleUtilization);
          renderUtilTable('rpDriverBody', res.data.driverUtilization);
          renderRequestsTableSimple(res.data.requests);
        },
        function (err) {
          if (isSessionError(err)) { showLogin(err); return; }
          msg.textContent = err;
          msg.className = 'msg bad';
        });
    }

    document.getElementById('rpApplyBtn').addEventListener('click', load);
    document.getElementById('rpResetBtn').addEventListener('click', function () {
      document.getElementById('rpFrom').value = '';
      document.getElementById('rpTo').value = '';
      load();
    });

    load();
  }

  // ---------- Sign in / out ----------

  function doLogin() {
    var identifier = document.getElementById('identifier').value.trim();
    var password = document.getElementById('password').value;
    var msg = document.getElementById('loginMsg');
    var btn = document.getElementById('loginBtn');

    if (!identifier || !password) {
      msg.textContent = 'Enter your Email or Employee Code, and your password.';
      return;
    }

    msg.textContent = '';
    btn.textContent = 'Signing in...';

    callBackend('login', [identifier, password], btn,
      function (res) {
        btn.textContent = 'Sign in';
        state.token = res.data.token;
        saveToken(res.data.token);
        document.getElementById('password').value = '';
        showApp(res.data.user, res.data.menu);
      },
      function (err) {
        btn.textContent = 'Sign in';
        msg.textContent = err;
      });
  }

  function doLogout() {
    var token = state.token;
    showLogin('You have signed out.');
    if (token) {
      callBackend('logout', [token], null, function () {}, function () {});
    }
  }

  // ---------- Start ----------

  function start() {
    var token = loadToken();
    if (!token) {
      showLogin('');
      return;
    }

    showOnly('start');
    callBackend('getCurrentUser', [token], null,
      function (res) {
        state.token = token;
        showApp(res.data.user, res.data.menu);
      },
      function () {
        showLogin('Your session has ended. Please sign in again.');
      });
  }

  document.getElementById('loginBtn').addEventListener('click', doLogin);
  document.getElementById('logoutBtn').addEventListener('click', doLogout);
  document.getElementById('collapseBtn').addEventListener('click', toggleCollapse);
  document.getElementById('sidebarBackdrop').addEventListener('click', closeMobileNav_);
  document.getElementById('viewCloseBtn').addEventListener('click', closeRequestView);
  document.getElementById('allocCloseBtn').addEventListener('click', closeAllocateModal);
  document.getElementById('allocCancelBtn').addEventListener('click', closeAllocateModal);
  document.getElementById('allocSaveBtn').addEventListener('click', submitAllocation);
  document.getElementById('timelineCloseBtn').addEventListener('click', closeRequestTimeline);
  document.getElementById('gfCloseBtn').addEventListener('click', closeGvForm);
  document.getElementById('gfCancelBtn').addEventListener('click', closeGvForm);
  document.getElementById('gfSaveBtn').addEventListener('click', submitGvForm);
  document.getElementById('gvFormOverlay').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) closeGvForm();
  });
  document.getElementById('pwBtn').addEventListener('click', openPasswordModal);
  document.getElementById('pwCloseBtn').addEventListener('click', closePasswordModal);
  document.getElementById('pwCancelBtn').addEventListener('click', closePasswordModal);
  document.getElementById('pwSaveBtn').addEventListener('click', submitPasswordChange);
  document.getElementById('pwConfirm').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') submitPasswordChange();
  });
  document.getElementById('pwOverlay').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) closePasswordModal();
  });
  document.getElementById('allocateOverlay').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) closeAllocateModal();
  });
  document.getElementById('viewOverlay').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) closeRequestView();
  });
  document.getElementById('timelineOverlay').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) closeRequestTimeline();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!document.getElementById('viewOverlay').hidden) closeRequestView();
    if (!document.getElementById('allocateOverlay').hidden) closeAllocateModal();
    if (!document.getElementById('timelineOverlay').hidden) closeRequestTimeline();
    if (!document.getElementById('gvFormOverlay').hidden) closeGvForm();
    if (!document.getElementById('pwOverlay').hidden) closePasswordModal();
  });
  document.getElementById('password').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') doLogin();
  });
  document.getElementById('identifier').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') doLogin();
  });

  start();
