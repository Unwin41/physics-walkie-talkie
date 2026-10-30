/**
 * CLIL pre/post test (public/test.html).
 *
 * The instrument lives in exam-bank.json at the PROJECT ROOT, not under
 * public/: the file holds the answer key, and everything under public/ is
 * statically downloadable. The server loads it once, hands out sanitized
 * questions only (no correct_index, no explanation) and scores submissions
 * here, so the key never reaches a student browser before the test is done.
 */
'use strict';

const EXAM_BANK = require('../exam-bank.json');
const { httpRateLimit } = require('./limits');

// A class may sit behind one school NAT address, so the cap is per address
// but sized for a whole room submitting in the same minute.
const submitLimit = httpRateLimit(60, 1);

/** Questions exactly as students may see them: no correct_index, no explanation. */
const EXAM_PUBLIC_QUESTIONS = EXAM_BANK.questions.map((q) => ({
  id: q.id,
  type: q.type,
  topic: q.topic,
  question: q.question,
  options: q.options.slice()
}));

const EXAM_CONCEPT_TOTAL = EXAM_BANK.questions.filter((q) => q.type === 'concept').length;
const EXAM_VOCAB_TOTAL = EXAM_BANK.questions.length - EXAM_CONCEPT_TOTAL;
const EXAM_QUESTION_IDS = EXAM_BANK.questions.map((q) => q.id);

/** Dedupe key: phase + room code + case-blind call sign. A retake overwrites
 *  only its own phase's attempt, so re-testing cannot inflate class means. */
function examKey(phase, roomCode, name) {
  return [
    phase === 'post' ? 'post' : 'pre',
    String(roomCode || '').trim().toUpperCase(),
    String(name || '').trim().toLowerCase()
  ].join('|');
}

/** Raw PRE/POST rows for the teacher snapshot, oldest first. `items` is the
 *  0/1 correctness vector aligned to EXAM_QUESTION_IDS. */
function examRows(examStore) {
  return Array.from(examStore.attempts.values())
    .sort((a, b) => a.submittedAt - b.submittedAt)
    .map((attempt) => ({
      phase: attempt.phase,
      name: attempt.name,
      roomCode: attempt.roomCode,
      submittedAt: attempt.submittedAt,
      score: attempt.score,
      total: attempt.total,
      conceptScore: attempt.conceptScore,
      vocabScore: attempt.vocabScore,
      retake: !!attempt.retake,
      items: (attempt.answers || []).map((a) => a.correct)
    }));
}

function mountExam(app, examStore) {
  /** The whole instrument with the key stripped. No teacher key: every student
   *  page needs it to run the test, and it carries nothing private. */
  app.get('/api/exam/bank', (req, res) => {
    res.json({
      version: EXAM_BANK.version,
      instrument: EXAM_BANK.instrument,
      questions: EXAM_PUBLIC_QUESTIONS
    });
  });

  /**
   * Score a PRE or POST attempt server-side. The client sends one picked index
   * per question id; anything malformed simply counts as wrong instead of
   * erroring a whole classroom out of the test. The response carries the full
   * review (correct index + explanation per question) — this is the single
   * moment the key may travel: after the attempt is locked in and scored.
   */
  app.post('/api/exam/submit', submitLimit, async (req, res) => {
    const body = req.body || {};
    const phase = body.phase === 'post' ? 'post' : 'pre';
    const name = String(body.name || '').trim().slice(0, 24);
    const roomCode = String(body.roomCode || '').trim().toUpperCase().slice(0, 4);
    const submitted = Array.isArray(body.answers) ? body.answers : [];

    if (!name) return res.status(400).json({ error: 'name_required' });
    if (!submitted.length) return res.status(400).json({ error: 'answers_required' });

    const items = EXAM_BANK.questions.map((q) => {
      const given = submitted.find((a) => a && a.id === q.id);
      const pickedNum = given ? Number(given.picked) : NaN;
      const picked = Number.isInteger(pickedNum) && pickedNum >= 0 && pickedNum < q.options.length
        ? pickedNum
        : null;
      return {
        id: q.id,
        type: q.type,
        topic: q.topic,
        picked,
        correct: picked === q.correct_index ? 1 : 0
      };
    });

    const score = items.reduce((sum, item) => sum + item.correct, 0);
    const conceptScore = items.reduce((s, it) => s + (it.correct && it.type === 'concept' ? 1 : 0), 0);

    // One stored attempt per (phase, room, call sign): a retake overwrites only
    // its own phase's row, so class means cannot be inflated by re-testing.
    const key = examKey(phase, roomCode, name);
    const retake = examStore.attempts.has(key);
    examStore.attempts.set(key, {
      phase,
      name,
      roomCode: roomCode || null,
      submittedAt: Date.now(),
      score,
      total: EXAM_BANK.questions.length,
      conceptScore,
      vocabScore: score - conceptScore,
      retake,
      answers: items.map((it) => ({ id: it.id, picked: it.picked, correct: it.correct }))
    });
    // The answer sheet is on disk before the student sees the review.
    await examStore.save();

    res.json({
      phase,
      score,
      total: EXAM_BANK.questions.length,
      conceptScore,
      conceptTotal: EXAM_CONCEPT_TOTAL,
      vocabScore: score - conceptScore,
      vocabTotal: EXAM_VOCAB_TOTAL,
      retake,
      review: EXAM_BANK.questions.map((q, i) => ({
        id: q.id,
        type: q.type,
        topic: q.topic,
        question: q.question,
        options: q.options,
        picked: items[i].picked,
        correct_index: q.correct_index,
        correct: items[i].correct === 1,
        explanation: q.explanation
      }))
    });
  });
}

module.exports = { mountExam, examRows, examKey, EXAM_QUESTION_IDS };
