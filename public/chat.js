// What two people in the office say to each other. Every line is a template
// filled with what the page already knows (titles, replies, counts): no AI
// call, and nothing is sent to the agents themselves.
(() => {
  'use strict';

  const WIDE = /[\u1100-\u115f\u2e80-\uffdc]/; // takes about two Latin letters of room
  const width = (text) => [...text].reduce((n, ch) => n + (WIDE.test(ch) ? 2 : 1), 0);
  function clip(text, max) {
    if (width(text) <= max) return text;
    let out = '', n = 1;
    for (const ch of text) {
      n += WIDE.test(ch) ? 2 : 1;
      if (n > max) break;
      out += ch;
    }
    return out.trimEnd() + '…';
  }

  // The opening of a reply: its first sentence, or two when the first is as short as "Fixed."
  function gist(reply) {
    let text = String(reply || '').trim();
    if (/^\|/.test(text)) return ''; // a table
    const numbered = /^\d+\.\s/.test(text);
    text = text.replace(/^(?:[-*•]|\d+\.)\s+/, '');
    // Up to a table, a rule, or a list (after a colon or a full sentence, so "passes - except one" stays whole).
    text = text.split(numbered ? /\s\d+\.\s/ : /\s\|\s|\s---|(?<=[:：.。!！?？])\s[-*•]\s/)[0].trim();
    let out = '';
    for (const part of text.match(/.+?(?:[。！？]+|[.!?]+(?=\s|$)|$)/g) || []) {
      if (out && width(out) >= 14) break;
      out += part;
    }
    return clip(out.trim().replace(/[:：]$/, ''), 64);
  }

  const topic = (s) => clip(String(s.title || s.prompt || '').replace(/\s+/g, ' ').trim(), 40);

  // What someone says about themselves; null when there is nothing to tell.
  function news(s, L, content) {
    const what = content && topic(s);
    if (!what) return s.today?.turns ? L.chatTurns(s.today.turns) : null;
    if (s.status === 'done') return L.chatDone(what, s.changed || 0);
    return s.status === 'interrupted' ? L.chatStopped(what) : L.chatWas(what);
  }

  // → [[speaker, text], …] where speaker 0 is a and 1 is b; empty when neither has news.
  // clash: { file } when both changed the same file. content: false leaves out titles, replies and file names.
  window.officeChat = (a, b, L, { clash = null, content = true, random = Math.random } = {}) => {
    if (clash) return [[0, L.chatClash(content && clash.file ? clip(clash.file.split(/[\\/]/).pop(), 40) : '')], [1, L.chatClashBack]];
    let first = news(a, L, content), second = news(b, L, content), me = 0;
    if (!first) { [a, b, first, second, me] = [b, a, second, first, 1]; }
    if (!first) return [];
    const you = 1 - me;
    const nod = L.chatNod[Math.floor(random() * L.chatNod.length)];
    const lines = [[me, first]];
    const result = content && a.status === 'done' && gist(a.reply);
    if (result) lines.push([you, L.chatAsk], [me, result]);
    // Two runs of one scheduled task share a title; once is enough.
    if (second && second !== first) lines.push([you, second], [me, a.project && a.project === b.project ? L.chatSame(a.project) : nod]);
    else lines.push([you, nod]);
    return lines;
  };
})();
