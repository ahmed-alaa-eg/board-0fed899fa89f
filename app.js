/* AHMED ALAA — single page dashboard. All numbers come from data.enc.json. */
(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var D = null;                 // decrypted data
  var stale = false;            // served from cache while offline
  var fetchedAt = null;
  var doneMap = {};             // local task completions
  var route = '/';

  var DAY = 86400000;
  var now = function () { return Date.now(); };

  /* ---------- storage helpers ---------- */
  function loadDone() {
    try { doneMap = JSON.parse(localStorage.getItem('amr.done.v1') || '{}'); } catch (e) { doneMap = {}; }
  }
  function saveDone() {
    try { localStorage.setItem('amr.done.v1', JSON.stringify(doneMap)); } catch (e) {}
  }

  /* ---------- crypto ---------- */
  function b64ToBuf(b64) {
    var bin = atob(b64), len = bin.length, buf = new Uint8Array(len);
    for (var i = 0; i < len; i++) buf[i] = bin.charCodeAt(i);
    return buf;
  }
  function bufToB64(buf) {
    var bytes = new Uint8Array(buf), s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  async function deriveKey(pw, salt, iter) {
    var base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']
    );
  }
  async function decryptPayload(blob, key) {
    var ct = b64ToBuf(blob.ct);
    var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBuf(blob.iv) }, key, ct);
    var bytes = new Uint8Array(plain);
    if (blob.z === 'gzip') {
      if (typeof DecompressionStream === 'undefined') throw new Error('browser');
      var ds = new DecompressionStream('gzip');
      var stream = new Blob([bytes]).stream().pipeThrough(ds);
      var text = await new Response(stream).text();
      return JSON.parse(text);
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  /* ---------- office feed (public constant key, see refresh/README.md) ---------- */
  // This key is deliberately published: it only protects office.enc.json from a casual reader,
  // not from anyone who reads this file. It exists so the refresh job needs no handover.
  var OFFICE_KEY = 'ahmed-alaa-tarsana-office-v1';
  async function mergeOffice(data) {
    try {
      var r = await fetch('office.enc.json?t=' + now(), { cache: 'no-store' });
      if (!r.ok) return;
      var b = await r.json();
      var h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(OFFICE_KEY));
      var k = await crypto.subtle.importKey('raw', h, 'AES-GCM', false, ['decrypt']);
      var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBuf(b.iv) }, k, b64ToBuf(b.ct));
      var office = JSON.parse(new TextDecoder().decode(plain));
      if (office && office.agents && office.agents.length) data.office = office;
    } catch (e) { /* fall back to the copy inside the encrypted payload */ }
  }

  /* ---------- pages feed (public constant key, see refresh/README.md) ---------- */
  var PAGES_KEY = 'ahmed-alaa-pages-v1';
  async function mergePages(data) {
    try {
      var r = await fetch('pages.enc.json?t=' + now(), { cache: 'no-store' });
      if (!r.ok) return;
      var b = await r.json();
      var h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PAGES_KEY));
      var k = await crypto.subtle.importKey('raw', h, 'AES-GCM', false, ['decrypt']);
      var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBuf(b.iv) }, k, b64ToBuf(b.ct));
      var pages = JSON.parse(new TextDecoder().decode(plain));
      if (Array.isArray(pages) && pages.length) data.pages = pages;
    } catch (e) { /* fall back to the copy inside the encrypted payload */ }
  }

  /* ---------- data load ---------- */
  async function fetchBlob() {
    try {
      var r = await fetch('data.enc.json?t=' + now(), { cache: 'no-store' });
      if (!r.ok) throw new Error('http');
      stale = (r.headers.get('x-amr-cache') === 'hit') || !navigator.onLine;
      fetchedAt = now();
      return await r.json();
    } catch (e) {
      if (window.caches) {
        var c = await caches.match('data.enc.json');
        if (c) { stale = true; return await c.json(); }
      }
      throw e;
    }
  }

  async function unlock(pw, silent) {
    var blob = await fetchBlob();
    var key;
    if (pw) {
      key = await deriveKey(pw, b64ToBuf(blob.salt), blob.iter);
    } else {
      var raw = sessionStorage.getItem('amr.key');
      if (!raw) throw new Error('nopw');
      key = await crypto.subtle.importKey('raw', b64ToBuf(raw), 'AES-GCM', true, ['decrypt']);
    }
    var data = await decryptPayload(blob, key);
    var exported = await crypto.subtle.exportKey('raw', key);
    sessionStorage.setItem('amr.key', bufToB64(exported));
    await mergeOffice(data);
    await mergePages(data);
    D = data;
    start();
  }

  /* ---------- stats ---------- */
  function isDone(t) {
    return t.status === 'done' || !!doneMap[t.id];
  }
  function doneAt(t) {
    if (doneMap[t.id]) return new Date(doneMap[t.id]).getTime();
    return t.done ? new Date(t.done).getTime() : null;
  }
  function weekStart() { return now() - 7 * DAY; }
  function stats() {
    var tasks = D.tasks, ws = weekStart();
    var open = tasks.filter(function (t) { return !isDone(t); });
    var closed7 = tasks.filter(function (t) { var d = doneAt(t); return isDone(t) && d && d >= ws; });
    var added7 = tasks.filter(function (t) { return new Date(t.created).getTime() >= ws; });
    var waiting = D.followups.filter(function (f) { return f.kind === 'approval' || f.kind === 'user'; });
    return {
      open: open.length,
      closed7: closed7.length,
      added7: added7.length,
      waiting: waiting.length,
      projects: D.projects.filter(function (p) { return p.state === 'شغال'; }).length,
      totalProjects: D.projects.length,
      openList: open,
      closed7List: closed7
    };
  }
  function projectName(id) {
    var p = D.projects.filter(function (x) { return x.id === id; })[0];
    return p ? p.name : 'شغل متفرق';
  }
  function daysAgo(iso) {
    if (!iso) return null;
    return Math.floor((now() - new Date(iso).getTime()) / DAY);
  }
  function fmtDate(iso) {
    try {
      return new Date(iso).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
    } catch (e) { return iso; }
  }
  function fmtShort(iso) {
    try { return new Date(iso).toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' }); }
    catch (e) { return iso; }
  }
  function fmtTime(iso) {
    try { return new Date(iso).toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit' }); }
    catch (e) { return ''; }
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; });
  }

  /* ---------- shell ---------- */
  function start() {
    $('#gate').hidden = true;
    $('#app').hidden = false;
    var d = new Date();
    $('#todayLabel').textContent = d.toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
    if (stale) {
      var b = $('#staleBadge');
      b.hidden = false;
      b.textContent = 'النت مقطوع — دي بيانات محفوظة من ' + fmtDate(D.generated_at) + ' الساعة ' + fmtTime(D.generated_at) + '. مش بيانات جديدة.';
    }
    window.addEventListener('hashchange', routeNow);
    routeNow();
  }

  function routeNow() {
    var h = location.hash.replace(/^#/, '') || '/';
    if (h !== '/') h = h.replace(/\/$/, '');
    route = h;
    document.querySelectorAll('.tabbar a').forEach(function (a) {
      a.classList.toggle('on', a.getAttribute('data-tab') === route);
    });
    var v = $('#view');
    v.innerHTML = '';
    var fn = pages[route] || pages['/'];
    fn(v);
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  /* ---------- views ---------- */
  var pages = {};

  pages['/'] = function (v) {
    var s = stats();
    var hero = document.createElement('section');
    hero.className = 'hero';
    var focus = [];
    var arabic = function (x) { return /[\u0600-\u06FF]/.test(x); };
    D.followups.filter(function (f) { return f.kind === 'approval'; }).slice(0, 1).forEach(function (f) { focus.push(f.title); });
    s.openList.filter(function (t) { return arabic(t.title); })
      .sort(function (a, b) { return new Date(a.created) - new Date(b.created); })
      .slice(0, 2).forEach(function (t) { focus.push(t.title); });
    hero.innerHTML =
      '<span class="kicker">' + esc(D.generated_label) + '</span>' +
      '<h2>أنا فين النهاردة</h2>' +
      '<p>' + (focus.length ? esc(focus.join(' · ')) : 'مفيش حاجة مستنية منك دلوقتي.') + '</p>';
    v.appendChild(hero);

    var st = document.createElement('div');
    st.className = 'stats';
    st.innerHTML =
      tile('gold', s.open, 'مهمة مفتوحة', 'شاملة شغل قديم') +
      tile('cyan', s.closed7, 'اتقفلت آخر ٧ أيام', 'من سجل المهام') +
      tile('violet', s.waiting, 'مستنية ردك', 'موافقات وخطوات منك') +
      tile('ok', s.projects, 'مشروع شغال', 'من ' + s.totalProjects + ' مشروع');
    v.appendChild(st);

    var sec = document.createElement('section');
    sec.className = 'sec';
    sec.innerHTML = '<div class="sec-head"><h3>المشاريع</h3><span>' + D.projects.length + ' مشروع</span></div>';
    var grid = document.createElement('div');
    grid.className = 'pgrid';
    D.projects.forEach(function (p, i) {
      var total = p.open + p.closed7;
      var pct = total ? Math.round((p.closed7 / total) * 100) : 0;
      var card = document.createElement('a');
      card.href = '#/projects';
      card.className = 'pcard';
      card.style.animationDelay = (i * 40) + 'ms';
      card.innerHTML =
        '<div class="row1"><h4>' + esc(p.name) + '</h4><span class="pill ' + (p.state === 'شغال' ? 'on' : 'watch') + '">' + esc(p.state) + '</span></div>' +
        '<p>' + esc(p.summary) + '</p>' +
        '<div class="meter"><i style="width:' + pct + '%"></i></div>' +
        '<div class="pmeta"><span><b>' + p.open + '</b> مفتوحة</span><span><b>' + p.closed7 + '</b> اتقفلت (٧ أيام)</span><span><b>' + p.total + '</b> إجمالي</span></div>';
      grid.appendChild(card);
    });
    sec.appendChild(grid);
    v.appendChild(sec);

    var quick = document.createElement('section');
    quick.className = 'sec';
    quick.innerHTML = '<div class="sec-head"><h3>على السريع</h3></div>' +
      '<div class="wgrid">' +
      qlink('#/forget', 'حاجات ممكن أنساها', D.forget.length) +
      qlink('#/week', 'كارت الأسبوع', s.closed7 + ' اتقفلت') +
      qlink('#/activity', 'سجل النشاط', 'آخر ٧ أيام') +
      qlink('#/ideas', 'الأفكار', D.ideas.length + ' فكرة') +
      qlink('#/office', 'مكتب الترسانة', 'صورة المكتب وآخر نشاط لكل قسم') +
      qlink('#/pages', 'صفحاتي وقنواتي', (D.pages || []).length + ' صفحة') +
      '</div>';
    v.appendChild(quick);
  };

  function tile(cls, num, label, note) {
    return '<div class="stat ' + cls + '"><b>' + num + '</b><div class="lbl">' + esc(label) + '</div><div class="note">' + esc(note) + '</div></div>';
  }
  function qlink(href, label, meta) {
    return '<a class="fcard" href="' + href + '"><h4>' + esc(label) + '</h4><p>' + esc(meta) + '</p></a>';
  }

  var taskFilter = 'all';
  pages['/tasks'] = function (v) {
    var s = stats();
    var list = s.openList.slice();
    var wrap = document.createElement('section');
    wrap.className = 'sec';
    wrap.innerHTML = '<div class="sec-head"><h3>المهام الذكية</h3><span>' + s.open + ' مفتوحة · ' + s.closed7 + ' اتقفلت ٧ أيام</span></div>';

    var chips = document.createElement('div');
    chips.className = 'chips';
    [['all', 'الكل'], ['old', 'الأقدم'], ['user', 'مستنية منك'], ['week', 'اتضافت الأسبوع'], ['done', 'اللي خلص']].forEach(function (c) {
      var b = document.createElement('button');
      b.className = 'chip' + (taskFilter === c[0] ? ' on' : '');
      b.textContent = c[1];
      b.onclick = function () { taskFilter = c[0]; routeNow(); };
      chips.appendChild(b);
    });
    wrap.appendChild(chips);

    var rows = document.createElement('div');
    rows.className = 'tlist';
    var show = list;
    if (taskFilter === 'old') show = list.slice().sort(function (a, b) { return new Date(a.created) - new Date(b.created); });
    if (taskFilter === 'user') show = list.filter(function (t) { return t.owner === 'user'; });
    if (taskFilter === 'week') show = list.filter(function (t) { return new Date(t.created).getTime() >= weekStart(); });
    if (taskFilter === 'done') show = D.tasks.filter(function (t) { return isDone(t); })
      .sort(function (a, b) { return (doneAt(b) || 0) - (doneAt(a) || 0); }).slice(0, 40);

    if (!show.length) rows.innerHTML = '<div class="big-empty">مفيش مهام في الفلتر ده.</div>';
    show.forEach(function (t, i) {
      rows.appendChild(taskRow(t, i));
    });
    wrap.appendChild(rows);
    v.appendChild(wrap);
  };

  function taskRow(t, i) {
    var d = document.createElement('div');
    d.className = 'trow' + (isDone(t) ? ' done' : '');
    d.style.animationDelay = Math.min(i * 18, 240) + 'ms';
    var age = daysAgo(t.created);
    var when = isDone(t) ? ('اتقفلت ' + (doneAt(t) ? fmtShort(new Date(doneAt(t)).toISOString()) : 'قبل كده')) : (age === 0 ? 'اتضافت النهاردة' : 'مفتوحة من ' + age + ' يوم');
    d.innerHTML =
      '<button class="tcheck" aria-label="اقفل المهمة">' + (isDone(t) ? '✓' : '') + '</button>' +
      '<div style="flex:1">' +
      '<div class="tt">' + esc(t.title) + '</div>' +
      '<div class="tmeta"><span class="tag ' + (t.owner === 'user' ? 'user' : 'agent') + '">' + (t.owner === 'user' ? 'مستنية منك' : 'شغال عليها') + '</span>' +
      '<span class="tag">' + esc(projectName(t.project)) + '</span><span>' + esc(when) + '</span></div>' +
      '</div>';
    d.querySelector('.tcheck').onclick = function (e) {
      e.stopPropagation();
      toggleTask(t);
    };
    return d;
  }

  function toggleTask(t) {
    if (isDone(t) && t.status === 'open') {
      delete doneMap[t.id];
    } else if (!isDone(t)) {
      doneMap[t.id] = new Date().toISOString();
      celebrate();
    } else {
      delete doneMap[t.id];
    }
    saveDone();
    routeNow();
  }

  pages['/forget'] = function (v) {
    var items = D.forget.slice().sort(function (a, b) {
      var ax = a.when ? new Date(a.when).getTime() : Infinity;
      var bx = b.when ? new Date(b.when).getTime() : Infinity;
      return ax - bx;
    });
    var sec = document.createElement('section');
    sec.className = 'sec';
    sec.innerHTML = '<div class="sec-head"><h3>حاجات ممكن أنساها</h3><span>' + items.length + ' حاجة</span></div>';
    if (!items.length) sec.innerHTML += '<div class="big-empty">مفيش حاجة مستعجلة.</div>';
    items.forEach(function (f) {
      var c = document.createElement('div');
      c.className = 'fcard';
      c.innerHTML = '<h4>' + esc(f.title) + '</h4><p>' + esc(f.note || '') + '</p>' +
        (f.when ? '<span class="when">⏱ ' + esc(fmtDate(f.when)) + ' — ' + esc(fmtTime(f.when)) + '</span>' : '');
      sec.appendChild(c);
    });
    v.appendChild(sec);
  };

  pages['/projects'] = function (v) {
    var s = stats();
    var sec = document.createElement('section');
    sec.className = 'sec';
    sec.innerHTML = '<div class="sec-head"><h3>المشاريع</h3><span>' + D.projects.length + ' مشروع · ' + s.open + ' مهمة مفتوحة</span></div>';

    var grid = document.createElement('div');
    grid.className = 'pgrid';
    D.projects.forEach(function (p, i) {
      var total = p.open + p.closed7;
      var pct = total ? Math.round((p.closed7 / total) * 100) : 0;
      var c = document.createElement('div');
      c.className = 'pcard';
      c.style.animationDelay = (i * 40) + 'ms';
      c.innerHTML = '<div class="row1"><h4>' + esc(p.name) + '</h4><span class="pill ' + (p.state === 'شغال' ? 'on' : 'watch') + '">' + esc(p.state) + '</span></div>' +
        '<p>' + esc(p.summary) + '</p>' +
        '<div class="meter"><i style="width:' + pct + '%"></i></div>' +
        '<div class="pmeta"><span><b>' + p.open + '</b> مفتوحة</span><span><b>' + p.closed7 + '</b> اتقفلت (٧ أيام)</span><span><b>' + p.total + '</b> إجمالي</span></div>';
      grid.appendChild(c);
    });
    sec.appendChild(grid);
    v.appendChild(sec);

    var kan = document.createElement('section');
    kan.className = 'sec';
    kan.innerHTML = '<div class="sec-head"><h3>كانبان</h3><span>اسحب بالعرض</span></div>';
    var board = document.createElement('div');
    board.className = 'kan';
    var cols = [
      { k: 'wait', t: 'مستني ردك', f: function (t) { return t.owner === 'user'; } },
      { k: 'work', t: 'شغال عليها', f: function (t) { return t.owner !== 'user'; } },
      { k: 'done', t: 'اتقفلت (٧ أيام)', f: function (t) { var d = doneAt(t); return isDone(t) && d && d >= weekStart(); } }
    ];
    cols.forEach(function (col) {
      var items = D.tasks.filter(col.f).slice(0, 12);
      var c = document.createElement('div');
      c.className = 'kcol';
      c.innerHTML = '<h5><span>' + col.t + '</span><span>' + items.length + '</span></h5>';
      items.forEach(function (t) {
        var k = document.createElement('div');
        k.className = 'kcard';
        k.innerHTML = esc(t.title) + '<div class="tiny muted" style="margin-top:4px">' + esc(projectName(t.project)) + '</div>';
        c.appendChild(k);
      });
      board.appendChild(c);
    });
    kan.appendChild(board);
    v.appendChild(kan);
  };

  pages['/followups'] = function (v) {
    var sec = document.createElement('section');
    sec.className = 'sec';
    var appr = D.followups.filter(function (f) { return f.kind === 'approval'; });
    var user = D.followups.filter(function (f) { return f.kind === 'user'; });
    sec.innerHTML = '<div class="sec-head"><h3>المتابعات</h3><span>' + D.followups.length + ' حاجة مستنية</span></div>';
    if (!D.followups.length) sec.innerHTML += '<div class="big-empty">مفيش حاجة مستنية منك.</div>';
    appr.forEach(function (f) {
      var c = document.createElement('div');
      c.className = 'fcard';
      c.innerHTML = '<h4>' + esc(f.title) + '</h4><p>' + esc(f.note) + '</p><span class="when">⏳ منتظر موافقتك</span>';
      sec.appendChild(c);
    });
    user.forEach(function (f) {
      var c = document.createElement('div');
      c.className = 'fcard';
      c.innerHTML = '<h4>' + esc(f.title) + '</h4><p>' + esc(f.note) + '</p><span class="when">↩ مستني خطوة منك</span>';
      sec.appendChild(c);
    });
    v.appendChild(sec);
  };

  pages['/ideas'] = function (v) {
    var sec = document.createElement('section');
    sec.className = 'sec';
    sec.innerHTML = '<div class="sec-head"><h3>الأفكار</h3><span>' + D.ideas.length + ' فكرة</span></div>';
    D.ideas.forEach(function (i) {
      var c = document.createElement('div');
      c.className = 'fcard';
      c.innerHTML = '<h4>' + esc(i.title) + '</h4><p>' + esc(i.note) + '</p><span class="when">' + esc(i.state) + '</span>';
      sec.appendChild(c);
    });
    v.appendChild(sec);
  };

  pages['/activity'] = function (v) {
    var ws = weekStart();
    var events = [];
    D.tasks.forEach(function (t) {
      if (new Date(t.created).getTime() >= ws) events.push({ at: t.created, kind: 'added', title: t.title, project: projectName(t.project) });
      var d = doneAt(t);
      if (isDone(t) && d && d >= ws) events.push({ at: new Date(d).toISOString(), kind: 'done', title: t.title, project: projectName(t.project) });
    });
    events.sort(function (a, b) { return new Date(b.at) - new Date(a.at); });
    var sec = document.createElement('section');
    sec.className = 'sec';
    sec.innerHTML = '<div class="sec-head"><h3>سجل النشاط</h3><span>' + events.length + ' حركة في ٧ أيام</span></div>';
    if (!events.length) sec.innerHTML += '<div class="big-empty">مفيش حركة مسجّلة.</div>';
    var byDay = {};
    events.forEach(function (e) {
      var k = new Date(e.at).toISOString().slice(0, 10);
      (byDay[k] = byDay[k] || []).push(e);
    });
    Object.keys(byDay).sort().reverse().forEach(function (k) {
      var day = document.createElement('div');
      day.className = 'day';
      day.innerHTML = '<h5>' + esc(fmtDate(k + 'T12:00:00')) + ' · ' + byDay[k].length + '</h5>';
      byDay[k].forEach(function (e) {
        var d = document.createElement('div');
        d.className = 'ev ' + e.kind;
        d.innerHTML = '<i></i><div>' + esc(e.title) + '<small>' + (e.kind === 'done' ? 'اتقفلت' : 'اتضافت') + ' · ' + esc(e.project) + ' · ' + esc(fmtTime(e.at)) + '</small></div>';
        day.appendChild(d);
      });
      sec.appendChild(day);
    });
    v.appendChild(sec);
  };

  function linkHost(u) {
    try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return 'رابط'; }
  }
  function linkHandle(u) {
    try {
      var x = new URL(u), h = x.hostname.replace(/^www\./, '');
      if (/youtube\.com$/.test(h) && x.pathname.indexOf('/@') === 0) return x.pathname.slice(1);
      if (/instagram\.com$/.test(h)) return x.pathname.replace(/\//g, '') || h;
      if (/facebook\.com$/.test(h)) return 'facebook';
      return h;
    } catch (e) { return 'رابط'; }
  }

  pages['/pages'] = function (v) {
    var list = D.pages || [];
    var sec = document.createElement('section');
    sec.className = 'sec';
    sec.innerHTML = '<div class="sec-head"><h3>صفحاتي وقنواتي</h3><span>' + list.length + ' رابط</span></div>' +
      '<p class="tiny muted" style="margin:-4px 0 12px">كل كارت بيفتح الصفحة الحقيقية.</p>';
    if (!list.length) sec.innerHTML += '<div class="big-empty">مفيش صفحات مضافة.</div>';
    list.forEach(function (p, i) {
      var a = document.createElement('a');
      a.className = 'fcard pagecard';
      a.href = p.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.animationDelay = Math.min(i * 35, 240) + 'ms';
      a.innerHTML = '<h4>' + esc(p.name) + '</h4>' +
        '<p>' + esc(p.platform || linkHost(p.url)) + '</p>' +
        '<span class="when">↗ ' + esc(p.handle || linkHandle(p.url)) + '</span>';
      sec.appendChild(a);
    });
    v.appendChild(sec);
  };

  /* ---------- الترسانة: 3D office ---------- */
  var ST = { on: { ar: 'حديث', c: '#3ddc97' }, wait: { ar: 'ساعات', c: '#ffb454' }, off: { ar: 'قديم', c: '#6b7a99' } };
  function refTime() { return D.office && D.office.built_at ? new Date(D.office.built_at).getTime() : now(); }
  function agentState(a) {
    if (a.status === 'completed') return 'off';
    var mins = (refTime() - new Date(a.lastAt).getTime()) / 60000;
    if (mins <= 45) return 'on';
    if (mins <= 720) return 'wait';
    return 'off';
  }
  function agoAr(iso) {
    var mins = Math.max(0, Math.round((refTime() - new Date(iso).getTime()) / 60000));
    if (mins < 2) return 'قبل أقل من دقيقتين';
    if (mins < 60) return 'قبل ' + mins + ' دقيقة';
    var h = Math.round(mins / 60);
    if (h < 24) return 'قبل ' + h + ' ساعة';
    var d = Math.round(h / 24);
    return d === 1 ? 'قبل يوم' : 'قبل ' + d + ' أيام';
  }
  function deskSVG(x, y, dept, job, st, i) {
    var c = ST[st].c, dim = st === 'off' ? 0.55 : 1;
    var s = '<g class="desk" data-i="' + i + '" opacity="' + dim + '">';
    s += '<ellipse class="floor-ring" cx="' + x + '" cy="' + (y + 44) + '" rx="76" ry="30" stroke="' + c + '"/>';
    s += '<polygon points="' + (x - 75) + ',' + y + ' ' + x + ',' + (y - 34) + ' ' + (x + 75) + ',' + y + ' ' + x + ',' + (y + 34) + '" fill="#1b2742" stroke="#2d3d63"/>';
    s += '<polygon points="' + (x - 75) + ',' + y + ' ' + x + ',' + (y + 34) + ' ' + x + ',' + (y + 34 + 34) + ' ' + (x - 75) + ',' + (y + 34) + '" fill="#131d33"/>';
    s += '<polygon points="' + (x + 75) + ',' + y + ' ' + x + ',' + (y + 34) + ' ' + x + ',' + (y + 34 + 34) + ' ' + (x + 75) + ',' + (y + 34) + '" fill="#0f1728"/>';
    // monitor
    s += '<ellipse cx="' + x + '" cy="' + (y + 52) + '" rx="86" ry="22" fill="#05080f" opacity="0.55"/>';
    s += '<rect class="mon" x="' + (x - 36) + '" y="' + (y - 56) + '" width="72" height="44" rx="7" fill="#0a1020" stroke="#33456e"/>';
    s += '<rect class="screen" x="' + (x - 31) + '" y="' + (y - 51) + '" width="62" height="34" rx="4" fill="' + c + '"/>';
    s += '<rect x="' + (x - 5) + '" y="' + (y - 12) + '" width="10" height="10" fill="#26314c"/>';
    // chair + figure behind desk
    s += '<circle cx="' + (x + 48) + '" cy="' + (y - 74) + '" r="10" fill="#e7ecf9"/>';
    s += '<path d="M' + (x + 34) + ' ' + (y - 50) + ' q14 -20 28 0 z" fill="#cfd8ee"/>';
    // labels (upright)
    s += '<text class="d-dept" x="' + x + '" y="' + (y - 128) + '" text-anchor="middle" direction="rtl">' + esc(dept) + '</text>';
    s += '<text class="d-job" x="' + x + '" y="' + (y - 104) + '" text-anchor="middle" direction="rtl">' + esc(job) + '</text>';
    s += '<text class="d-st" x="' + x + '" y="' + (y - 84) + '" text-anchor="middle" direction="rtl" fill="' + c + '">' + ST[st].ar + '</text>';
    s += '</g>';
    return s;
  }

  pages['/office'] = function (v) {
    var o = D.office;
    if (!o) { v.innerHTML = '<div class="big-empty">مفيش بيانات للمكتب.</div>'; return; }
    var all = [o.boss].concat(o.agents);
    var states = all.map(agentState);
    var counts = { on: 0, wait: 0, off: 0 };
    states.forEach(function (s) { counts[s]++; });

    var sec = document.createElement('section');
    sec.className = 'sec';
    sec.innerHTML = '<div class="sec-head"><h3>مكتب الترسانة</h3><span>' + all.length + ' مكتب</span></div>';

    var asof = document.createElement('div');
    asof.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;border-radius:14px;border:1px solid rgba(255,180,84,.45);background:rgba(255,180,84,.10);margin-bottom:10px';
    asof.innerHTML = '<span style="font-size:13px;font-weight:700;color:#ffb454">صورة البيانات</span>' +
      '<span style="font-size:12.5px;color:#dbe3f5;text-align:left">آخر تحديث: ' + esc(fmtTime(o.built_at)) + ' · ' + esc(fmtDate(o.built_at)) + '</span>';
    sec.appendChild(asof);

    var strip = document.createElement('div');
    strip.className = 'ostrip';
    strip.innerHTML = ['on', 'wait', 'off'].map(function (k) {
      return '<div class="ostat"><i style="background:' + ST[k].c + '"></i><b>' + counts[k] + '</b><span>' + ST[k].ar + '</span></div>';
    }).join('');
    sec.appendChild(strip);

    // ---- isometric scene ----
    var rowH = 186, xL = 196, xR = 512, top = 150;
    var rows = Math.ceil(all.length / 2);
    var H = top + rows * rowH + 40;
    var svg = '<svg class="office" viewBox="0 0 700 ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="مكتب الترسانة">';
    svg += '<defs><filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>';
    svg += '<linearGradient id="fl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#101a30"/><stop offset="1" stop-color="#080d1a"/></linearGradient></defs>';
    svg += '<rect x="0" y="0" width="700" height="' + H + '" fill="url(#fl)"/>';
    // iso floor grid
    var g = '<g stroke="#1d2a47" stroke-width="1" opacity="0.55">';
    for (var i = -12; i < 24; i++) {
      var x0 = i * 80;
      g += '<line x1="' + x0 + '" y1="0" x2="' + (x0 + H * 0.5) + '" y2="' + H + '"/>';
      g += '<line x1="' + x0 + '" y1="0" x2="' + (x0 - H * 0.5) + '" y2="' + H + '"/>';
    }
    svg += g + '</g>';
    // desks
    all.forEach(function (a, i) {
      var col = i % 2, row = Math.floor(i / 2);
      var x = col === 0 ? xL : xR;
      var y = top + row * rowH + (col === 1 ? 26 : 0);
      svg += deskSVG(x, y, a.dept, a.job, states[i], i);
    });
    svg += '</svg>';
    var scene = document.createElement('div');
    scene.className = 'oscene';
    scene.innerHTML = svg;
    sec.appendChild(scene);

    var note = document.createElement('p');
    note.className = 'tiny muted';
    note.style.margin = '8px 0 0';
    note.textContent = 'الأرقام دي صورة وقت التجميع اللي فوق، مش لحظية. الكلمة تحت كل مكتب بتقول آخر نشاط لكل قسم قبل الوقت ده: «حديث» لو اشتغل في آخر ٤٥ دقيقة، «ساعات» لو خلال ١٢ ساعة، «قديم» لو أقدم. اضغط على مكتب تشوف تفاصيله تحت.';
    sec.appendChild(note);

    // ---- arsenal names ----
    var ar = document.createElement('div');
    ar.className = 'sec';
    ar.innerHTML = '<div class="sec-head"><h3>أسماء الترسانة</h3></div>';
    (o.arsenal || []).forEach(function (p) {
      var c = document.createElement('div');
      c.className = 'fcard';
      c.innerHTML = '<h4>' + esc(p.name) + '</h4><p>' + esc(p.role) + '</p>';
      ar.appendChild(c);
    });
    sec.appendChild(ar);

    // ---- detail cards ----
    var list = document.createElement('div');
    list.className = 'sec';
    list.innerHTML = '<div class="sec-head"><h3>كل مكتب بتفاصيله</h3></div>';
    all.forEach(function (a, i) {
      var st = states[i];
      var c = document.createElement('div');
      c.className = 'ocard';
      c.id = 'ocard-' + i;
      c.innerHTML = '<div class="orow"><h4>' + esc(a.dept) + '</h4>' +
        '<span class="opill" style="color:' + ST[st].c + ';border-color:' + ST[st].c + '55;background:' + ST[st].c + '1a">' + ST[st].ar + '</span></div>' +
        '<p>' + esc(a.job) + '</p><span class="tiny muted">آخر نشاط ' + esc(agoAr(a.lastAt)) + ' · ' + esc(fmtTime(a.lastAt)) + '</span>';
      list.appendChild(c);
    });
    sec.appendChild(list);
    v.appendChild(sec);

    scene.querySelectorAll('.desk').forEach(function (d) {
      d.addEventListener('click', function () {
        var i = +d.getAttribute('data-i');
        document.querySelectorAll('.ocard').forEach(function (c) { c.classList.remove('sel'); });
        var card = document.getElementById('ocard-' + i);
        if (card) { card.classList.add('sel'); card.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      });
    });
  };

  pages['/week'] = function (v) {
    var s = stats();
    var ws = weekStart();
    var perProject = D.projects.map(function (p) {
      var closed = D.tasks.filter(function (t) {
        var d = doneAt(t); return t.project === p.id && isDone(t) && d && d >= ws;
      }).length;
      return { name: p.name, closed: closed, open: D.tasks.filter(function (t) { return t.project === p.id && !isDone(t); }).length };
    }).sort(function (a, b) { return b.closed - a.closed; });
    var top = perProject.filter(function (p) { return p.closed > 0; }).slice(0, 3);
    var mover = top[0];

    var sec = document.createElement('section');
    sec.className = 'sec';
    sec.innerHTML = '<div class="sec-head"><h3>الأسبوع</h3><span>آخر ٧ أيام</span></div>' +
      '<div class="stats">' +
      tile('cyan', s.added7, 'مهمة اتضافت', 'خلال ٧ أيام') +
      tile('ok', s.closed7, 'مهمة اتقفلت', 'خلال ٧ أيام') +
      tile('gold', s.open, 'مفتوح دلوقتي', 'شامل شغل قديم') +
      tile('violet', mover ? mover.name : '—', 'أكتر مشروع اتحرك', mover ? mover.closed + ' مهمة اتقفلت' : 'مفيش حركة') +
      '</div>';

    var wc = document.createElement('div');
    wc.className = 'wcard';
    wc.innerHTML = '<canvas id="weekCanvas" width="1080" height="1350"></canvas>';
    sec.appendChild(wc);

    var btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent = 'حمّل كارت الأسبوع ١٠٨٠×١٣٥٠';
    btn.onclick = function () {
      var c = document.getElementById('weekCanvas');
      var a = document.createElement('a');
      a.download = 'amrsaiedai-week-' + new Date().toISOString().slice(0, 10) + '.png';
      a.href = c.toDataURL('image/png');
      a.click();
    };
    sec.appendChild(btn);

    var note = document.createElement('p');
    note.className = 'tiny muted';
    note.style.marginTop = '10px';
    note.textContent = 'الكارت بيتولد من نفس بيانات اللوحة: مفيش أسماء مهام ولا أرقام مكتوبة بالإيد.';
    sec.appendChild(note);

    v.appendChild(sec);
    drawWeek(s, top, mover);
  };

  /* ---------- weekly card ---------- */
  function drawWeek(s, top, mover) {
    var c = document.getElementById('weekCanvas');
    if (!c) return;
    var x = c.getContext('2d');
    var W = 1080, H = 1350;
    x.direction = 'rtl';
    x.textAlign = 'right';

    var g = x.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#0b1226'); g.addColorStop(.55, '#0a0f1e'); g.addColorStop(1, '#070a14');
    x.fillStyle = g; x.fillRect(0, 0, W, H);

    var glow = x.createRadialGradient(W * .82, 60, 20, W * .82, 60, 620);
    glow.addColorStop(0, 'rgba(154,124,255,.35)'); glow.addColorStop(1, 'rgba(154,124,255,0)');
    x.fillStyle = glow; x.fillRect(0, 0, W, H);
    var glow2 = x.createRadialGradient(120, H - 80, 20, 120, H - 80, 560);
    glow2.addColorStop(0, 'rgba(77,227,255,.22)'); glow2.addColorStop(1, 'rgba(77,227,255,0)');
    x.fillStyle = glow2; x.fillRect(0, 0, W, H);

    x.fillStyle = '#e6c068';
    x.font = '600 34px "Segoe UI", Tahoma, sans-serif';
    x.fillText('AHMED ALAA', W - 84, 118);
    x.fillStyle = '#eef2ff';
    x.font = '700 58px "Segoe UI", Tahoma, sans-serif';
    x.fillText('حصيلة الأسبوع', W - 84, 200);
    x.fillStyle = '#94a3c4';
    x.font = '400 30px "Segoe UI", Tahoma, sans-serif';
    var from = new Date(now() - 7 * DAY), to = new Date();
    x.fillText('من ' + from.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' }) + ' إلى ' + to.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' }), W - 84, 254);

    x.strokeStyle = 'rgba(255,255,255,.12)'; x.lineWidth = 2;
    x.beginPath(); x.moveTo(84, 300); x.lineTo(W - 84, 300); x.stroke();

    var items = [
      { n: s.added7, t: 'مهمة اتضافت', c: '#4de3ff' },
      { n: s.closed7, t: 'مهمة اتقفلت', c: '#3ddc97' },
      { n: s.open, t: 'مفتوحة (شاملة شغل قديم)', c: '#e6c068' },
      { n: s.projects, t: 'مشروع شغال', c: '#9a7cff' }
    ];
    items.forEach(function (it, i) {
      var col = i % 2, row = Math.floor(i / 2);
      var bx = W - 84 - col * 470, by = 360 + row * 220;
      x.fillStyle = 'rgba(255,255,255,.05)';
      roundRect(x, bx - 420, by, 420, 190, 28); x.fill();
      x.strokeStyle = 'rgba(255,255,255,.10)'; x.stroke();
      x.fillStyle = it.c;
      x.font = '800 92px "Segoe UI", Tahoma, sans-serif';
      x.fillText(String(it.n), bx - 40, by + 108);
      x.fillStyle = '#cfd9f2';
      x.font = '400 30px "Segoe UI", Tahoma, sans-serif';
      x.fillText(it.t, bx - 40, by + 156);
    });

    x.fillStyle = '#eef2ff';
    x.font = '700 38px "Segoe UI", Tahoma, sans-serif';
    x.fillText('أعلى المشاريع حركة', W - 84, 880);

    if (!top.length) {
      x.fillStyle = '#94a3c4';
      x.font = '400 30px "Segoe UI", Tahoma, sans-serif';
      x.fillText('مفيش مشروع اتقفل فيه شغل الأسبوع ده.', W - 84, 936);
    }
    top.forEach(function (p, i) {
      var y = 940 + i * 92;
      x.fillStyle = 'rgba(255,255,255,.05)';
      roundRect(x, 84, y - 46, W - 168, 76, 20); x.fill();
      x.fillStyle = '#4de3ff';
      roundRect(x, 84, y - 46, Math.max(120, (W - 168) * (p.closed / Math.max(1, top[0].closed))), 76, 20); x.fill();
      x.fillStyle = '#08111f';
      x.font = '600 28px "Segoe UI", Tahoma, sans-serif';
      x.fillText(p.name + ' · ' + p.closed, W - 116, y + 2);
    });

    x.fillStyle = '#94a3c4';
    x.font = '400 26px "Segoe UI", Tahoma, sans-serif';
    x.fillText('الأرقام كلها محسوبة من بيانات الشغل الحقيقية · ' + D.generated_label, W - 84, H - 78);
  }
  function roundRect(x, a, b, w, h, r) {
    x.beginPath();
    x.moveTo(a + r, b); x.lineTo(a + w - r, b); x.quadraticCurveTo(a + w, b, a + w, b + r);
    x.lineTo(a + w, b + h - r); x.quadraticCurveTo(a + w, b + h, a + w - r, b + h);
    x.lineTo(a + r, b + h); x.quadraticCurveTo(a, b + h, a, b + h - r);
    x.lineTo(a, b + r); x.quadraticCurveTo(a, b, a + r, b); x.closePath();
  }

  /* ---------- celebration ---------- */
  function celebrate() {
    var r = $('#ring');
    r.hidden = false;
    if (navigator.vibrate) navigator.vibrate(18);
    var t = $('#toast');
    t.hidden = false; t.textContent = 'اتقفلت ✓';
    setTimeout(function () { r.hidden = true; }, 1400);
    setTimeout(function () { t.hidden = true; }, 1600);
  }

  /* ---------- gate wiring ---------- */
  var form = $('#gateForm');
  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var pw = $('#pw').value.trim();
    if (!pw) return;
    $('#gateBtn').disabled = true;
    try {
      await unlock(pw);
    } catch (err) {
      $('#gateErr').hidden = false;
      $('.gate-card').classList.add('shake');
      setTimeout(function () { $('.gate-card').classList.remove('shake'); }, 400);
      $('#gateBtn').disabled = false;
    }
  });

  $('#lockBtn').onclick = function () {
    sessionStorage.removeItem('amr.key');
    location.reload();
  };
  $('#moreBtn').onclick = function () { $('#sheet').hidden = false; };
  $('#sheetClose').onclick = function () { $('#sheet').hidden = true; };
  $('#sheet').addEventListener('click', function (e) {
    if (e.target.id === 'sheet') $('#sheet').hidden = true;
    if (e.target.tagName === 'A') $('#sheet').hidden = true;
  });

  /* ---------- boot ---------- */
  loadDone();
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }
  (async function () {
    try {
      await unlock(null, true);           // session key present
    } catch (e) {
      $('#gate').hidden = false;          // ask for password
    }
  })();
})();
