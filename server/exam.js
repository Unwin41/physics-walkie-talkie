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
const { httpRateLimit, cleanText } = require('./limits');

const EXAM_NAME_MAX = 24;
const ROOM_CODE_LENGTH = 4;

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

const EXAM_TOTAL = EXAM_BANK.questions.length;
const EXAM_CONCEPT_TOTAL = EXAM_BANK.questions.filter((q) => q.type === 'concept').length;
const EXAM_VOCAB_TOTAL = EXAM_TOTAL - EXAM_CONCEPT_TOTAL;

/** Dedupe key: phase + room code + case-blind call sign. A retake overwrites
 *  only its own phase's attempt, so re-testing cannot inflate class means. */
function examKey(phase, roomCode, name) {
  // The submit handler has already trimmed and upper-cased the fields.
  return [phase, roomCode, name.toLowerCase()].join('|');
}

function mountExam(app, examStore) {
  /** The whole instrument with the key stripped. Open to all: every student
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
    const name = cleanText(body.name, EXAM_NAME_MAX);
    const roomCode = cleanText(body.roomCode, ROOM_CODE_LENGTH).toUpperCase();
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
    const vocabScore = score - conceptScore;

    const key = examKey(phase, roomCode, name);
    const retake = examStore.attempts.has(key);
    examStore.attempts.set(key, {
      phase,
      name,
      roomCode: roomCode || null,
      submittedAt: Date.now(),
      score,
      total: EXAM_TOTAL,
      conceptScore,
      vocabScore,
      retake,
      answers: items.map((it) => ({ id: it.id, picked: it.picked, correct: it.correct }))
    });
    // The answer sheet is on disk before the student sees the review.
    await examStore.save();

    res.json({
      phase,
      score,
      total: EXAM_TOTAL,
      conceptScore,
      conceptTotal: EXAM_CONCEPT_TOTAL,
      vocabScore,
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

module.exports = { mountExam };
