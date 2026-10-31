/**
 * Physics Walkie-Talkie — Teacher Console client.
 *
 * Live read-only classroom view: every open room, its two seats, the mission
 * both players are on and a short activity trail, polled from the server's
 * /api/teacher/rooms snapshot. The endpoint (like this page) only ever sees
 * finished facts — names, codes, star counts, outcomes — never the hidden
 * half of any mission, so a student watching the console learns nothing that
 * would break the information gap.
 *
 * The same single snapshot carries the CLIL pre/post test attempts (exams +
 * examQuestionIds). The console pairs PRE<->POST rows by room code + call
 * sign, shows mean-gain statistics and exports two CSV files (mission
 * results, exam results with one 1/0 column per question) for the research
 * report — written client-side, BOM included so Turkish Excel opens it as
 * UTF-8 with ';' separators.
 *
 * Turkish UI: the intended reader is the teacher running the CLIL lab, while
 * the game itself stays in English on purpose.
 */
'use strict';

(function () {
  var POLL_MS = 2000;
  var KEY_STORAGE = 'physics-walkie-teacher-key';
  var LOG_ROWS = 5;

  var TYPE_META = {
    physics: { label: 'KUVVET GÖREVİ', cls: 't-chip-physics' },
    quiz: { label: 'UZAY SINAVI', cls: 't-chip-quiz' },
    shadow: { label: 'GÖLGE LAB', cls: 't-chip-shadow' },
    mirror: { label: 'AYNA LAB', cls: 't-chip-mirror' },
    ramp: { label: 'RAMPA LAB', cls: 't-chip-ramp' }
  };

  var els = {
    summary: document.getElementById('t-summary'),
    status: document.getElementById('t-status'),
    grid: document.getElementById('t-room-grid'),
    empty: document.getElementById('t-empty'),
    btnAuto: document.getElementById('t-btn-auto'),
    btnRefresh: document.getElementById('t-btn-refresh'),
    keyOverlay: document.getElementById('t-key-overlay'),
    keyForm: document.getElementById('t-key-form'),
    keyInput: document.getElementById('t-key-input'),
    keyError: document.getElementById('t-key-error'),
    boardSection: document.getElementById('t-board-section'),
    boardTable: document.getElementById('t-board-table'),
    boardRecords: document.getElementById('t-board-records'),
    examSection: document.getElementById('t-exam-section'),
    examStats: document.getElementById('t-exam-stats'),
    examTable: document.getElementById('t-exam-table'),
    examUnpaired: document.getElementById('t-exam-unpaired'),
    examNote: document.getElementById('t-exam-note'),
    btnCsvRooms: document.getElementById('t-btn-csv-rooms'),
    btnCsvExams: document.getElementById('t-btn-csv-exams')
  };

  var state = {
    data: null,
    lastRenderJson: '',
    key: localStorage.getItem(KEY_STORAGE) || '',
    auto: true,
    timer: null,
    inFlight: false,
    error: false,
    keyPromptOpen: false
  };

  // ---------- helpers ----------

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function relTime(t, now) {
    var s = Math.max(0, Math.floor((now - t) / 1000));
    if (s < 45) return s + ' sn önce';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' dk önce';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' sa önce';
    return Math.floor(h / 24) + ' gün önce';
  }

  function clockTime(t) {
    return new Date(t).toLocaleTimeString('tr-TR', { hour12: false });
  }

  function typeChip(levelType, surfaceType) {
    var meta = TYPE_META[levelType] || TYPE_META.physics;
    var label = meta.label;
    if (levelType === 'physics' && surfaceType) {
      label = 'KUVVET · ' + String(surfaceType).toUpperCase();
    }
    return '<span class="t-chip ' + meta.cls + '">' + escapeHtml(label) + '</span>';
  }

  function seatRow(roleLabel, seat, vacantText) {
    var dot = 't-dot-off';
    if (seat) dot = seat.connected ? 't-dot-on' : 't-dot-hold';
    var name = seat ? escapeHtml(seat.name) : '<span class="t-seat-name t-vacant">' + vacantText + '</span>';
    var title = !seat
      ? 'Boş koltuk'
      : seat.connected ? 'Bağlı' : 'Koltuk tutuluyor — 10 sn içinde dönerse devam eder';
    return (
      '<div class="t-seat">' +
      '<span class="t-seat-role">' + roleLabel + '</span>' +
      '<span class="t-seat-name">' + name + '</span>' +
      '<span class="t-dot ' + dot + '" title="' + title + '"></span>' +
      '</div>'
    );
  }

  function starsGlyph(n) {
    return '★★★'.slice(0, n) + '☆☆☆'.slice(0, 3 - n);
  }

  // ---------- rendering ----------

  function paintSummary(data) {
    var rooms = data.rooms;
    var connectedSeats = 0;
    var totalStars = 0;
    rooms.forEach(function (room) {
      if (room.guide && room.guide.connected) connectedSeats += 1;
      if (room.operator && room.operator.connected) connectedSeats += 1;
      for (var n in room.levelStars) {
        if (Object.prototype.hasOwnProperty.call(room.levelStars, n)) {
          totalStars += room.levelStars[n] || 0;
        }
      }
    });
    var finished = rooms.filter(function (room) { return room.finished; }).length;
    els.summary.innerHTML =
      statCard('AKTİF FREKANS', rooms.length, '') +
      statCard('BAĞLI ÖĞRENCİ', connectedSeats, '/' + (rooms.length * 2)) +
      statCard('TOPLAM YILDIZ', totalStars, '/' + (rooms.length * 3 * data.totalLevels)) +
      statCard('TAMAMLANAN KAMPANYA', finished, '');
  }

  function statCard(label, value, sub) {
    return (
      '<div class="t-stat">' +
      '<div class="t-stat-label">' + label + '</div>' +
      '<div class="t-stat-value">' + value +
      (sub ? '<span class="t-sub">' + escapeHtml(sub) + '</span>' : '') +
      '</div></div>'
    );
  }

  function paintStatus(data) {
    var left = state.auto
      ? 'Saniyede yarım kez yenileniyor · ' + data.rooms.length + ' oda'
      : 'Canlı yenileme kapalı — YENİLE düğmesine basın';
    var right = data.now ? 'Son güncelleme ' + clockTime(data.now) : '';
    if (data.teacherKeyRequired) {
      left += ' · Anahtarlı mod';
    }
    var html = '<span>' + escapeHtml(left) + '</span><span>' + escapeHtml(right) + '</span>';
    if (state.error) {
      html = '<span class="t-error">Bağlantı koptu — yeniden deneniyor...</span>';
    }
    els.status.innerHTML = html;
  }

  function paintStarGrid(room, totalLevels) {
    var cells = '';
    for (var n = 1; n <= totalLevels; n += 1) {
      var stars = room.levelStars[n] || 0;
      var locked = n > room.unlockedLevels && !room.finished;
      cells += (
        '<div class="t-cell t-s' + stars + (locked ? ' t-locked' : '') + '" ' +
        'title="Görev ' + n + ' — ' + stars + '/3 yıldız">' +
        '<span>' + n + '</span>' +
        '<span class="t-cell-stars">' + starsGlyph(stars) + '</span>' +
        '</div>'
      );
    }
    return '<div class="t-stars">' + cells + '</div>';
  }

  function paintLog(room) {
    var entries = (room.log || []).slice(-LOG_ROWS).reverse();
    if (!entries.length) {
      return '<ul class="t-log"><li class="t-log-empty">Henüz etkinlik yok</li></ul>';
    }
    var rows = entries.map(function (entry) {
      return (
        '<li>' +
        '<span class="t-log-time">' + clockTime(entry.t) + '</span>' +
        '<span>' + escapeHtml(entry.msg) + '</span>' +
        '</li>'
      );
    });
    return '<ul class="t-log">' + rows.join('') + '</ul>';
  }

  function roomCard(room, data) {
    var finished = room.finished
      ? '<span class="t-chip t-chip-done" title="Tüm görevler tamamlandı">KAMPANYA ✓</span>'
      : '';
    var savedChip = room.saved
      ? '<span class="t-chip t-chip-saved" title="Sunucu yeniden başladı — frekans kayıttan devam edebilir">KAYITLI</span>'
      : '';
    return (
      '<article class="t-room">' +
      '<div class="t-room-head">' +
      '<div>' +
      '<div class="t-room-code">' + escapeHtml(room.id) + '</div>' +
      '<div class="t-room-age">' + escapeHtml(relTime(room.createdAt, data.now)) + ' açıldı</div>' +
      '</div>' +
      finished +
      savedChip +
      typeChip(room.levelType, room.surfaceType) +
      '</div>' +
      seatRow('GUIDE', room.guide, '— boş koltuk —') +
      seatRow('OPERATÖR', room.operator, '— boş koltuk —') +
      '<div class="t-mission">' +
      '<div class="t-mission-head">' +
      '<span class="t-mission-num">GÖREV ' + room.levelNumber + '/' + data.totalLevels + '</span>' +
      '<span class="t-concept" title="' + escapeHtml(room.physicsConcept || '') + '">' +
      escapeHtml(room.physicsConcept || '') + '</span>' +
      '</div>' +
      '<div class="t-bar" title="' + room.unlockedLevels + '/' + data.totalLevels + ' görev açık">' +
      '<div class="t-bar-fill" style="width:' +
      Math.round(100 * room.unlockedLevels / data.totalLevels) + '%"></div>' +
      '</div>' +
      '</div>' +
      paintStarGrid(room, data.totalLevels) +
      paintLog(room) +
      '</article>'
    );
  }

  function render() {
    var data = state.data;
    if (!data) return;
    var json = JSON.stringify(data);
    if (json === state.lastRenderJson) {
      paintStatus(data); // stamp beat may change even when rooms don't
    } else {
      state.lastRenderJson = json;
      paintSummary(data);
      paintStatus(data);

      els.grid.innerHTML = (data.rooms || []).map(function (room) {
        return roomCard(room, data);
      }).join('');
      els.empty.hidden = (data.rooms || []).length > 0;
      paintLeaderboard(data);
      paintExams(data);
    }
  }

  // ---------- en hızlı ekipler (leaderboard) ----------

  /** Seconds as "12.3 sn" or "2:05.4" once past a minute. */
  function fmtTime(seconds) {
    if (seconds < 60) return seconds.toFixed(1) + ' sn';
    var m = Math.floor(seconds / 60);
    var rest = seconds - m * 60;
    return m + ':' + (rest < 10 ? '0' : '') + rest.toFixed(1);
  }

  /** "Guide & Operator" call signs; an empty seat drops out of the label. */
  function teamName(room) {
    var names = [room.guide, room.operator]
      .filter(Boolean)
      .map(function (seat) { return seat.name; });
    return names.length ? names.join(' & ') : '—';
  }

  /** One row per room with at least one timed solve, best first. */
  function leaderboardRows(data) {
    var rows = [];
    (data.rooms || []).forEach(function (room) {
      var times = room.levelTimes || {};
      var solved = 0;
      var total = 0;
      for (var n in times) {
        if (Object.prototype.hasOwnProperty.call(times, n) && typeof times[n] === 'number') {
          solved += 1;
          total += times[n];
        }
      }
      if (solved) rows.push({ room: room, solved: solved, total: total });
    });
    rows.sort(function (a, b) {
      return (b.solved - a.solved) || (a.total - b.total) || a.room.id.localeCompare(b.room.id);
    });
    return rows;
  }

  function paintLeaderboard(data) {
    var rows = leaderboardRows(data);
    els.boardSection.hidden = rows.length === 0;
    if (!rows.length) return;

    var body = rows.map(function (row, i) {
      var rank = i + 1;
      return (
        '<tr>' +
        '<td><span class="t-rank' + (rank <= 3 ? ' t-rank-' + rank : '') + '">' + rank + '</span></td>' +
        '<td class="t-team">' + escapeHtml(teamName(row.room)) + '<small>' + escapeHtml(row.room.id) + '</small></td>' +
        '<td class="t-num">' + row.solved + '/' + data.totalLevels + '</td>' +
        '<td class="t-num">' + fmtTime(row.total) + '</td>' +
        '<td class="t-num">' + fmtTime(row.total / row.solved) + '</td>' +
        '</tr>'
      );
    });
    els.boardTable.innerHTML =
      '<table class="t-table"><thead><tr>' +
      '<th>SIRA</th><th>EKİP</th><th class="t-num">ÇÖZÜLEN</th>' +
      '<th class="t-num">TOPLAM SÜRE</th><th class="t-num">ORT. / GÖREV</th>' +
      '</tr></thead><tbody>' + body.join('') + '</tbody></table>';

    var cells = '';
    for (var n = 1; n <= data.totalLevels; n += 1) {
      var best = null;
      rows.forEach(function (row) {
        var t = row.room.levelTimes[n];
        if (typeof t === 'number' && (!best || t < best.time)) best = { time: t, room: row.room };
      });
      cells += best
        ? '<div class="t-record" title="Görev ' + n + ' rekoru">' +
          '<div class="t-record-num">GÖREV ' + n + '</div>' +
          '<div class="t-record-time">' + fmtTime(best.time) + '</div>' +
          '<div class="t-record-team">' + escapeHtml(teamName(best.room)) + '</div>' +
          '</div>'
        : '<div class="t-record t-record-empty">' +
          '<div class="t-record-num">GÖREV ' + n + '</div>' +
          '<div>henüz çözülmedi</div>' +
          '</div>';
    }
    els.boardRecords.innerHTML = cells;
  }

  // ---------- ön / son test (research layer) ----------

  /** Pairing key: room code + case-blind call sign, exactly how the teacher
   *  matches a student's PRE and POST attempt (no room code = shared pool). */
  function pairKey(attempt) {
    return String(attempt.roomCode || '').trim().toUpperCase() + '|' +
      String(attempt.name || '').trim().toLowerCase();
  }

  /**
   * Group the snapshot's exam rows: two entries sharing a key form a PRE->POST
   * pair, everything else stays a single-phase attempt. The server sends the
   * rows sorted by submit time, so a (theoretically impossible) duplicate key
   * would resolve to the latest attempt — same rule as the server's overwrite.
   */
  function groupExams(exams) {
    var byKey = {};
    var order = [];
    exams.forEach(function (attempt) {
      var key = pairKey(attempt);
      if (!byKey[key]) { byKey[key] = {}; order.push(key); }
      byKey[key][attempt.phase === 'post' ? 'post' : 'pre'] = attempt;
    });

    var pairs = [];
    var singles = [];
    order.forEach(function (key) {
      var row = byKey[key];
      if (row.pre && row.post) pairs.push(row);
      else singles.push(row.pre || row.post);
    });
    return { pairs: pairs, singles: singles };
  }

  function pct(score, total) {
    return total ? Math.round(100 * score / total) : 0;
  }

  function fmt1(value) {
    return (Math.round(value * 10) / 10).toFixed(1);
  }

  function signed1(value) {
    return (value >= 0 ? '+' : '') + fmt1(value);
  }

  function phaseChip(phase) {
    return phase === 'post'
      ? '<span class="t-chip t-chip-mirror">SON</span>'
      : '<span class="t-chip t-chip-quiz">ÖN</span>';
  }

  function paintExams(data) {
    var exams = data.exams || [];
    if (!exams.length) {
      els.examSection.hidden = true;
      return;
    }
    els.examSection.hidden = false;

    var groups = groupExams(exams);
    var pairs = groups.pairs;
    var total = exams[0].total || 20;

    // Mean-gain statistics over PAIRED students only — the single-submission
    // rows cannot speak about learning, so they stay out of the means.
    var sumPre = 0, sumPost = 0, sumConcept = 0, sumVocab = 0;
    pairs.forEach(function (row) {
      sumPre += row.pre.score;
      sumPost += row.post.score;
      sumConcept += row.post.conceptScore - row.pre.conceptScore;
      sumVocab += row.post.vocabScore - row.pre.vocabScore;
    });
    var n = pairs.length;
    var meanPre = n ? sumPre / n : 0;
    var meanPost = n ? sumPost / n : 0;

    els.examStats.innerHTML =
      statCard('EŞLEŞEN ÖĞRENCİ', n, '') +
      statCard('ÖN TEST ORT.', pct(meanPre, total), '% puan') +
      statCard('SON TEST ORT.', pct(meanPost, total), '% puan') +
      statCard('ORTALAMA KAZANIM', signed1(meanPost - meanPre), 'puan') +
      statCard('KAVRAM KAZANIMI', signed1(n ? sumConcept / n : 0), 'puan') +
      statCard('KELİME KAZANIMI', signed1(n ? sumVocab / n : 0), 'puan');

    // Paired table: one row per student, PRE -> POST with the raw gain.
    var pairRows = pairs.map(function (row) {
      var gain = row.post.score - row.pre.score;
      var gainClass = gain > 0 ? 't-gain-plus' : gain < 0 ? 't-gain-minus' : '';
      return (
        '<tr>' +
        '<td>' + escapeHtml(row.pre.name) + '</td>' +
        '<td>' + escapeHtml(row.pre.roomCode || '—') + '</td>' +
        '<td class="t-num">' + row.pre.score + '/' + total + '</td>' +
        '<td class="t-num">' + row.post.score + '/' + total + '</td>' +
        '<td class="t-num ' + gainClass + '">' + signed1(gain) + '</td>' +
        '<td>' + escapeHtml(relTime(row.post.submittedAt, data.now)) + '</td>' +
        '</tr>'
      );
    });
    els.examTable.innerHTML = pairs.length
      ? '<table class="t-table"><thead><tr>' +
        '<th>ÖĞRENCİ</th><th>ODA</th><th>ÖN</th><th>SON</th><th>KAZANIM</th><th>SON GİRİŞ</th>' +
        '</tr></thead><tbody>' + pairRows.join('') + '</tbody></table>'
      : '<div class="t-table-note">Henüz eşleşen öğrenci yok — aynı öğrenci hem ÖN hem SON testini aynı ' +
        'oda kodu + adla girince burada listelenir.</div>';

    var singleRows = groups.singles.map(function (attempt) {
      return (
        '<tr>' +
        '<td>' + escapeHtml(attempt.name) + '</td>' +
        '<td>' + escapeHtml(attempt.roomCode || '—') + '</td>' +
        '<td>' + phaseChip(attempt.phase) + '</td>' +
        '<td class="t-num">' + attempt.score + '/' + attempt.total + '</td>' +
        '<td class="t-num">' + pct(attempt.score, attempt.total) + '%</td>' +
        '<td>' + escapeHtml(relTime(attempt.submittedAt, data.now)) + '</td>' +
        '</tr>'
      );
    });
    els.examUnpaired.innerHTML = groups.singles.length
      ? '<table class="t-table"><thead><tr>' +
        '<th>ÖĞRENCİ</th><th>ODA</th><th>FAZ</th><th>PUAN</th><th>BAŞARI</th><th>GİRİŞ</th>' +
        '</tr></thead><tbody>' + singleRows.join('') + '</tbody></table>'
      : '';

    els.examNote.textContent =
      'CSV: TESTLER dosyasında her soru için 1 (doğru) / 0 (yanlış) sütunu (q1..q' +
      (data.examQuestionIds || []).length + ') vardır — madde analizi Excel/Python ile yapılabilir. ' +
      'Tekrar girişler (mukerrer=1) sunucuda önceki denemenin ÜZERİNE yazar, sınıf ortalaması şişmez.';
  }

  // ---------- CSV export (client-side, Excel-TR friendly) ----------

  function csvEscape(value) {
    var s = value === null || value === undefined ? '' : String(value);
    // Student-typed text (call signs, room codes) must not run as an Excel
    // formula: "=HYPERLINK(...)" as a name would execute on the teacher's PC.
    // Numbers stay numbers — only strings get the leading apostrophe.
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",;\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /** ';' separated (Turkish Excel's list separator) + BOM + CRLF. */
  function csvString(head, rows) {
    var lines = [head.map(csvEscape).join(';')];
    rows.forEach(function (row) {
      lines.push(row.map(csvEscape).join(';'));
    });
    return '\uFEFF' + lines.join('\r\n');
  }

  function iso(t) {
    return new Date(t).toISOString();
  }

  function fileStamp() {
    var d = new Date();
    var pad = function (x) { return (x < 10 ? '0' : '') + x; };
    return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      '-' + pad(d.getHours()) + pad(d.getMinutes());
  }

  function downloadCsv(name, text) {
    var blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 500);
  }

  /** One row per room: seats, progress, and a stars column per mission. */
  function buildRoomsCsv(data) {
    var levelCount = data.totalLevels || 0;
    var head = ['oda_kodu', 'olusturma', 'son_etkinlik', 'kayitli', 'bitirdi',
      'rehber', 'operator', 'gorev_no', 'gorev_tipi', 'yuzey', 'acik_gorev', 'toplam_yildiz'];
    for (var i = 1; i <= levelCount; i++) head.push('gorev' + i + '_yildiz');

    var rows = (data.rooms || []).map(function (room) {
      var base = [
        room.id,
        iso(room.createdAt),
        iso(room.lastActivity),
        room.saved ? 1 : 0,
        room.finished ? 1 : 0,
        room.guide ? room.guide.name : '',
        room.operator ? room.operator.name : '',
        room.levelNumber,
        room.levelType,
        room.surfaceType || '',
        room.unlockedLevels,
        null
      ];
      var stars = 0;
      var starCols = [];
      for (var n = 1; n <= levelCount; n++) {
        var s = room.levelStars[n] || 0;
        starCols.push(s);
        stars += s;
      }
      base[11] = stars;
      return base.concat(starCols);
    });
    return csvString(head, rows);
  }

  /**
   * One row per exam attempt, BOTH phases: identity, score lines, the pairing
   * verdict and one 1/0 column per question (aligned with examQuestionIds) so
   * item analysis runs straight off the export. `kazanim` is filled only when
   * this row's owner has the opposite phase too.
   */
  function buildExamsCsv(data) {
    var qids = data.examQuestionIds || [];
    var exams = data.exams || [];
    var groups = groupExams(exams);
    var gains = {};
    groups.pairs.forEach(function (row) {
      gains[pairKey(row.pre)] = row.post.score - row.pre.score;
    });

    var head = ['faz', 'ogrenci', 'oda_kodu', 'gonderim', 'puan', 'toplam', 'yuzde',
      'kavram_puan', 'kelime_puan', 'mukerrer', 'eslesti', 'kazanim'];
    for (var i = 0; i < qids.length; i++) head.push('q' + (i + 1) + '_' + qids[i]);

    var rows = exams.map(function (attempt) {
      var gain = gains[pairKey(attempt)];
      return [
        attempt.phase,
        attempt.name,
        attempt.roomCode || '',
        iso(attempt.submittedAt),
        attempt.score,
        attempt.total,
        pct(attempt.score, attempt.total),
        attempt.conceptScore,
        attempt.vocabScore,
        attempt.retake ? 1 : 0,
        gain === undefined ? 0 : 1,
        gain === undefined ? '' : gain
      ].concat((attempt.items || []).slice(0, qids.length));
    });
    return csvString(head, rows);
  }

  // ---------- polling ----------

  // The key rides in a header, never in the URL: query strings end up in
  // server, proxy and browser-history logs.
  function snapshotUrl() {
    return new URL('api/teacher/rooms', window.location.href);
  }

  function snapshotHeaders() {
    return state.key ? { 'X-Teacher-Key': state.key } : {};
  }

  function showKeyPrompt(message) {
    state.keyPromptOpen = true;
    els.keyOverlay.classList.add('t-open');
    els.keyError.textContent = message || '';
    els.keyInput.focus();
  }

  function hideKeyPrompt() {
    state.keyPromptOpen = false;
    els.keyOverlay.classList.remove('t-open');
    els.keyError.textContent = '';
  }

  function tick() {
    if (state.inFlight) return Promise.resolve();
    state.inFlight = true;
    return fetch(snapshotUrl(), { cache: 'no-store', headers: snapshotHeaders() })
      .then(function (res) {
        if (res.status === 401) throw { unauthorized: true, res: res };
        if (!res.ok) throw new Error('http_' + res.status);
        return res.json();
      })
      .then(function (data) {
        state.data = data;
        state.error = false;
        if (state.keyPromptOpen) hideKeyPrompt();
        render();
      })
      .catch(function (err) {
        if (err && err.unauthorized) {
          if (!state.keyPromptOpen) {
            state.key = '';
            localStorage.removeItem(KEY_STORAGE);
            showKeyPrompt('Anahtar hatalı ya da eksik. Yeniden deneyin.');
          }
          return;
        }
        if (!state.keyPromptOpen) {
          state.error = true;
          if (state.data) paintStatus(state.data);
        }
      })
      .finally(function () {
        state.inFlight = false;
      });
  }

  // ---------- wiring ----------

  els.btnAuto.addEventListener('click', function () {
    state.auto = !state.auto;
    els.btnAuto.setAttribute('data-on', state.auto ? 'true' : 'false');
    render();
  });

  els.btnRefresh.addEventListener('click', tick);

  els.btnCsvRooms.addEventListener('click', function () {
    if (!state.data) return;
    downloadCsv('pwt-gorevler-' + fileStamp() + '.csv', buildRoomsCsv(state.data));
  });

  els.btnCsvExams.addEventListener('click', function () {
    if (!state.data) return;
    downloadCsv('pwt-testler-' + fileStamp() + '.csv', buildExamsCsv(state.data));
  });

  els.keyForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var key = els.keyInput.value.trim();
    if (!key) return;
    state.key = key;
    fetch(snapshotUrl(), { cache: 'no-store' })
      .then(function (res) {
        if (res.status === 401) {
          showKeyPrompt('Anahtar kabul edilmedi.');
          return;
        }
        localStorage.setItem(KEY_STORAGE, key);
        hideKeyPrompt();
        return tick();
      });
  });

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && state.auto) tick();
  });

  state.timer = setInterval(function () {
    if (state.auto && !document.hidden) tick();
  }, POLL_MS);

  tick();
})();
