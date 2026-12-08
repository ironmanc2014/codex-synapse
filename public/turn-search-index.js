import { assistantText, userText } from './graph.js';

const EXCERPT_LENGTH = 150;
const LOW_SURROGATE = /[\uDC00-\uDFFF]/u;

const compact = text => text.replace(/\s+/gu, ' ').trim();
const escapePattern = text => text.replace(/[.*+?^$(){}|[\]\\]/gu, '\\$&');

function turnText(turn) {
  return {
    question: compact(userText(turn)),
    reply: compact(assistantText(turn)),
  };
}

function timestamp(value) {
  if (typeof value === 'number') return value < 10_000_000_000 ? value * 1_000 : value;
  return Date.parse(value) || 0;
}

function findHit(entry, terms, phrase) {
  let firstQuestion;
  let firstReply;
  let questionTerms = 0;
  let replyTerms = 0;
  for (const term of terms) {
    const question = term.exec(entry.question);
    const reply = term.exec(entry.reply);
    if (!question && !reply) return null;
    if (question) {
      questionTerms += 1;
      if (!firstQuestion || question.index < firstQuestion.index) firstQuestion = question;
    }
    if (reply) {
      replyTerms += 1;
      if (!firstReply || reply.index < firstReply.index) firstReply = reply;
    }
  }

  const questionPhrase = terms.length === 1 ? firstQuestion : phrase.exec(entry.question);
  const replyPhrase = terms.length === 1 ? firstReply : phrase.exec(entry.reply);
  if (questionPhrase) return {entry, field: 'question', anchor: questionPhrase, phraseRank: 2, questionTerms};
  if (replyPhrase) return {entry, field: 'reply', anchor: replyPhrase, phraseRank: 1, questionTerms};
  if (questionTerms >= replyTerms) return {entry, field: 'question', anchor: firstQuestion, phraseRank: 0, questionTerms};
  return {entry, field: 'reply', anchor: firstReply, phraseRank: 0, questionTerms};
}

function excerpt(text, anchor, highlights) {
  const width = EXCERPT_LENGTH - 2;
  const before = Math.max(0, Math.min(42, width - anchor[0].length));
  let start = Math.max(0, Math.min(anchor.index - before, text.length - width));
  let end = Math.min(text.length, start + width);
  if (LOW_SURROGATE.test(text.charAt(start))) start += 1;
  if (LOW_SURROGATE.test(text.charAt(end))) end -= 1;

  const segments = [];
  let cursor = start;
  if (start > 0) segments.push({text: '…', match: false});
  highlights.lastIndex = start;
  for (let match = highlights.exec(text); match && match.index < end; match = highlights.exec(text)) {
    if (match.index > cursor) segments.push({text: text.slice(cursor, match.index), match: false});
    cursor = Math.min(end, match.index + match[0].length);
    segments.push({text: text.slice(match.index, cursor), match: true});
  }
  if (cursor < end) segments.push({text: text.slice(cursor, end), match: false});
  if (end < text.length) segments.push({text: '…', match: false});
  return segments;
}

export function createTurnSearchIndex() {
  const entries = new Map();
  const truncatedByThread = new Map();

  function reset(nodes) {
    entries.clear();
    truncatedByThread.clear();
    for (const {key, thread, turn, ordinal} of nodes) {
      if (!turn || entries.has(key)) continue;
      const text = turnText(turn);
      if (!text.question && !text.reply && !turn.truncated) continue;
      const entry = {
        key, threadId: thread.id, ordinal: ordinal ?? 0,
        time: timestamp(turn.startedAt ?? turn.completedAt ?? thread.updatedAt),
        ...text,
      };
      entries.set(key, entry);
      if (turn.truncated) {
        if (!truncatedByThread.has(thread.id)) truncatedByThread.set(thread.id, new Map());
        truncatedByThread.get(thread.id).set(turn.id, entry);
      }
    }
  }

  function fill(threadId, turns) {
    const truncated = truncatedByThread.get(threadId);
    if (!truncated) return;
    for (const turn of turns) {
      const entry = truncated.get(turn.id);
      if (!entry) continue;
      Object.assign(entry, turnText(turn));
      if (!turn.truncated) truncated.delete(turn.id);
    }
    if (truncated.size === 0) truncatedByThread.delete(threadId);
  }

  function search(query, {threadId, keys, limit = 60} = {}) {
    const cleaned = compact(query);
    if (!cleaned) return {total: 0, hits: []};
    const words = [...new Set(cleaned.split(' '))];
    const terms = words.map(word => new RegExp(escapePattern(word), 'iu'));
    const phrase = new RegExp(escapePattern(cleaned), 'iu');
    const matches = [];
    for (const entry of entries.values()) {
      if (keys ? !keys.has(entry.key) : threadId != null && entry.threadId !== threadId) continue;
      const hit = findHit(entry, terms, phrase);
      if (hit) matches.push(hit);
    }

    matches.sort((left, right) =>
      right.phraseRank - left.phraseRank ||
      right.questionTerms - left.questionTerms ||
      right.entry.time - left.entry.time ||
      right.entry.ordinal - left.entry.ordinal
    );

    const highlights = new RegExp(words.sort((left, right) => right.length - left.length).map(escapePattern).join('|'), 'giu');
    const hits = matches.slice(0, Math.max(0, limit)).map(({entry, field, anchor}) => ({
      key: entry.key,
      field,
      excerpt: excerpt(entry[field], anchor, highlights),
    }));
    return {total: matches.length, hits};
  }

  return {reset, fill, search};
}
