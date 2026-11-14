/**
 * Physics Walkie-Talkie — student pre/post test client.
 *
 * Runs the CLIL research instrument (public/test.html): the student picks the
 * phase (PRE before the campaign, POST after), signs a call sign + optional
 * room code, answers 20 questions one per screen, and the server scores the
 * attempt. The bank arrives from /api/exam/bank WITHOUT the answer key; the
 * key (correct index + explanation) only appears in the submit response, i.e.
 * after the attempt is locked in — a student can never peek before that.
 *
 * One stored attempt per (phase, room code, call sign) lives server-side, so
 * retaking a phase overwrites the old row instead of inflating class means.
 */
'use strict';

(function () {
  var MEMORY_KEY = 'physics-walkie-test-signin';

  var els = {
    phaseChip: document.getElementById('x-phase-chip'),
    screens: {
      start: document.getElementById('x-screen-start'),
      quiz: document.getElementById('x-screen-quiz'),
      result: document.getElementById('x-screen-result')
    },
    phaseRow: document.getElementById('x-phase-row'),
    nameInput: document.getElementById('x-name-input'),
    codeInput: document.getElementById('x-code-input'),
    btnStart: document.getElementById('x-btn-start'),
    startError: document.getElementById('x-start-error'),

    counter: document.getElementById('x-counter'),
    topicLine: document.getElementById('x-topic-line'),
    barFill: document.getElementById('x-bar-fill'),
    qMeta: document.getElementById('x-q-meta'),
    question: document.getElementById('x-question'),
    options: document.getElementById('x-options'),
    btnPrev: document.getElementById('x-btn-prev'),
    btnNext: document.getElementById('x-btn-next'),
    btnSubmit: document.getElementById('x-btn-submit'),
    answeredNote: document.getElementById('x-answered-note'),
    quizError: document.getElementById('x-quiz-error'),

    resultHeading: document.getElementById('x-result-heading'),
    scoreRow: document.getElementById('x-score-row'),
    resultNote: document.getElementById('x-result-note'),
    btnAgain: document.getElementById('x-btn-again'),
    review: document.getElementById('x-review')
  };

  var state = {
    bank: null,          // sanitized questions from /api/exam/bank
    phase: 'pre',
    name: '',
    roomCode: '',
    answers: [],         // picked index per question id, null when untouched
    index: 0,            // current question
    submitting: false
  };

  // ---------- tiny helpers ----------

  function show(screen) {
    Object.keys(els.screens).forEach(function (key) {
      els.screens[key].classList.toggle('x-active', key === screen);
    });
    window.scrollTo(0, 0);
  }

  function rememberSignin() {
    try {
      localStorage.setItem(MEMORY_KEY, JSON.stringify({
        phase: state.phase,
        name: state.name,
        roomCode: state.roomCode
      }));
    } catch (err) { /* private mode: memory only */ }
  }

  function recallSignin() {
    try {
      return JSON.parse(localStorage.getItem(MEMORY_KEY) || 'null') || {};
    } catch (err) {
      return {};
    }
  }

  // ---------- start screen ----------

  function setPhase(phase) {
    state.phase = phase === 'post' ? 'post' : 'pre';
    els.phaseChip.textContent = state.phase === 'post' ? 'POST-TEST' : 'PRE-TEST';
    els.phaseChip.setAttribute('data-phase', state.phase);
    Array.prototype.forEach.call(els.phaseRow.children, function (btn) {
      btn.setAttribute('data-on', btn.getAttribute('data-phase') === state.phase ? 'true' : 'false');
    });
    // Reuse whatever call sign / room code the phase was last taken with, so a
    // whole class only types their names once per session.
    var memory = recallSignin();
    if (memory.phase === state.phase) {
      els.nameInput.value = memory.name || '';
      els.codeInput.value = memory.roomCode || '';
    }
  }

  function startQuiz() {
    if (!state.bank) return; // bank still loading (or failed: Start is disabled)
    var name = els.nameInput.value.trim().slice(0, 24);
    var code = els.codeInput.value.trim().toUpperCase().slice(0, 4);
    if (!name) {
      els.startError.textContent = 'Write your name / call sign first. The researcher uses it to match your PRE and POST tests.';
      els.nameInput.focus();
      return;
    }
    if (code && code.length !== 4) {
      els.startError.textContent = 'A room frequency is exactly 4 characters (or leave it empty).';
      els.codeInput.focus();
      return;
    }
    state.name = name;
    state.roomCode = code;
    state.answers = state.bank.questions.map(function () { return null; });
    state.index = 0;
    // A finished attempt leaves `submitting` set (only a failed POST clears
    // it), which made the result screen's "take the other phase" run
    // un-submittable: the button silently did nothing.
    state.submitting = false;
    els.quizError.textContent = '';
    rememberSignin();
    els.startError.textContent = '';
    paintQuestion();
    show('quiz');
  }

  // ---------- quiz screen ----------

  function paintQuestion() {
    var q = state.bank.questions[state.index];
    var total = state.bank.questions.length;

    els.counter.textContent = 'QUESTION ' + (state.index + 1) + '/' + total;
    els.barFill.style.width = Math.round(100 * state.index / total) + '%';
    els.topicLine.textContent = q.topic ? 'topic: ' + q.topic : '';

    var typeLabel = q.type === 'vocab' ? 'CLIL VOCABULARY' : 'PHYSICS CONCEPT';
    els.qMeta.innerHTML =
      '<span class="x-chip ' + (q.type === 'vocab' ? 'x-chip-vocab' : 'x-chip-concept') + '">' +
      typeLabel + '</span>';

    els.question.textContent = q.question;

    var letters = ['A', 'B', 'C', 'D', 'E'];
    els.options.innerHTML = '';
    q.options.forEach(function (option, i) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'x-option';
      btn.setAttribute('data-on', state.answers[state.index] === i ? 'true' : 'false');
      btn.innerHTML =
        '<span class="x-option-letter">' + letters[i] + '</span>' +
        '<span></span>';
      btn.children[1].textContent = option;
      btn.addEventListener('click', function () { pick(i); });
      els.options.appendChild(btn);
    });

    refreshButtons();
  }

  function pick(i) {
    // The attempt is already on its way to the server: a late pick would only
    // make the screen disagree with what gets scored.
    if (state.submitting) return;
    state.answers[state.index] = i;
    Array.prototype.forEach.call(els.options.children, function (btn, j) {
      btn.setAttribute('data-on', j === i ? 'true' : 'false');
    });
    refreshButtons();
  }

  function refreshButtons() {
    var picked = state.answers[state.index] !== null;
    var answered = state.answers.filter(function (a) { return a !== null; }).length;
    var total = state.bank.questions.length;
    var last = state.index === total - 1;

    els.btnPrev.disabled = state.index === 0;
    els.btnNext.disabled = !picked || last;
    els.btnNext.hidden = last;
    els.btnSubmit.hidden = !last;
    els.btnSubmit.disabled = !picked;
    els.answeredNote.textContent = answered + ' of ' + total + ' answered';
  }

  function goto(delta) {
    var next = Math.min(Math.max(state.index + delta, 0), state.bank.questions.length - 1);
    if (next === state.index) return;
    state.index = next;
    paintQuestion();
  }

  function submit() {
    if (state.submitting) return;
    var unanswered = state.answers.filter(function (a) { return a === null; }).length;
    if (unanswered > 0) {
      els.quizError.textContent = unanswered + ' question(s) still open. Use BACK to reach them. An empty question counts as wrong.';
      return;
    }
    els.quizError.textContent = '';
    state.submitting = true;
    els.btnSubmit.disabled = true;

    fetch('/api/exam/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phase: state.phase,
        name: state.name,
        roomCode: state.roomCode,
        answers: state.bank.questions.map(function (q, i) {
          return { id: q.id, picked: state.answers[i] };
        })
      })
    })
      .then(function (res) {
        if (res.ok) return res.json();
        // Error bodies are JSON from the exam route, but a proxy or Express's
        // own error page answers in HTML: fall back to the status code instead
        // of surfacing a JSON parse error as the reason.
        return res.json().catch(function () { return {}; }).then(function (body) {
          throw new Error((body && body.error) || 'http_' + res.status);
        });
      })
      .then(function (result) {
        paintResult(result);
        show('result');
      })
      .catch(function (err) {
        state.submitting = false;
        els.btnSubmit.disabled = false;
        var message = err && err.message === 'name_required' ? 'The server wants a name.' :
          err && err.message === 'answers_required' ? 'No answers reached the server. Try again.' :
          'Could not reach the server (' + (err && err.message ? err.message : 'network') + '). Nothing was saved; your picks are still on screen.';
        els.quizError.textContent = message;
      });
  }

  // ---------- result screen ----------

  function paintResult(result) {
    var retake = !!result.retake;
    els.resultHeading.textContent =
      (state.phase === 'post' ? 'POST-TEST' : 'PRE-TEST') + ' · ' +
      result.score + '/' + result.total;

    els.scoreRow.innerHTML =
      scoreCard('TOTAL', result.score, '/' + result.total) +
      scoreCard('PHYSICS', result.conceptScore, '/' + result.conceptTotal) +
      scoreCard('VOCABULARY', result.vocabScore, '/' + result.vocabTotal);

    els.resultNote.textContent = retake
      ? 'Note: you already took this phase under this call sign, so this attempt REPLACED the old one. The researcher only sees your latest attempt.'
      : 'Your attempt is saved. The researcher will match it with your other test by call sign and room code.';

    els.review.innerHTML = result.review.map(function (item, i) {
      var pickedText = item.picked === null ? '— empty —' : item.options[item.picked];
      var rightText = item.options[item.correct_index];
      var verdict = item.correct ? 'x-right' : 'x-wrong';
      var mark = item.correct ? '✓' : '✗';
      return (
        '<div class="x-review-item ' + verdict + '">' +
        '<div class="x-review-q">' +
        '<span class="x-review-num">' + (i + 1) + '.</span>' +
        '<span class="x-chip ' + (item.type === 'vocab' ? 'x-chip-vocab' : 'x-chip-concept') + '">' +
        (item.type === 'vocab' ? 'VOCAB' : 'CONCEPT') + '</span>' +
        '<span>' + escapeHtml(item.question) + '</span>' +
        '</div>' +
        '<div class="x-review-ans">' + mark + ' You picked: <b>' + escapeHtml(pickedText) + '</b></div>' +
        (item.correct ? '' :
          '<div class="x-review-ans">✓ Correct: <b>' + escapeHtml(rightText) + '</b></div>') +
        '<div class="x-review-expl">' + escapeHtml(item.explanation) + '</div>' +
        '</div>'
      );
    }).join('');
  }

  function scoreCard(label, value, sub) {
    return (
      '<div class="x-score">' +
      '<div class="x-score-label">' + escapeHtml(label) + '</div>' +
      '<div class="x-score-value">' + escapeHtml(value) +
      '<span class="x-sub"> ' + escapeHtml(sub) + '</span></div>' +
      '</div>'
    );
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  // ---------- wiring ----------

  els.phaseRow.addEventListener('click', function (event) {
    var btn = event.target.closest('.x-phase-btn');
    if (btn) setPhase(btn.getAttribute('data-phase'));
  });

  els.btnStart.addEventListener('click', startQuiz);
  els.nameInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); startQuiz(); }
  });
  els.codeInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); startQuiz(); }
  });

  els.btnPrev.addEventListener('click', function () { goto(-1); });
  els.btnNext.addEventListener('click', function () { goto(1); });
  els.btnSubmit.addEventListener('click', submit);
  els.btnAgain.addEventListener('click', function () {
    setPhase(state.phase === 'post' ? 'pre' : 'post');
    show('start');
  });

  // Keyboard: 1..4 picks an option, arrows walk the questions.
  document.addEventListener('keydown', function (e) {
    if (!els.screens.quiz.classList.contains('x-active')) return;
    if (e.target.tagName === 'INPUT') return;
    // Ctrl/Cmd/Alt + digit belongs to the browser (switch tab), not the quiz.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key >= '1' && e.key <= '4') {
      var i = Number(e.key) - 1;
      if (i < state.bank.questions[state.index].options.length) pick(i);
    } else if (e.key === 'ArrowRight') {
      goto(1);
    } else if (e.key === 'ArrowLeft') {
      goto(-1);
    }
  });

  // ---------- boot ----------

  fetch('/api/exam/bank')
    .then(function (res) {
      if (!res.ok) throw new Error('http_' + res.status);
      return res.json();
    })
    .then(function (bank) {
      state.bank = bank;
      setPhase('pre');
    })
    .catch(function () {
      els.startError.textContent =
        'The question bank could not be loaded. Is the game server running? Reload the page once the radio is on air.';
      els.btnStart.disabled = true;
    });
})();
