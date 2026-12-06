// Extract only claims present in the uploaded PDF. No filename, clock,
// verification URL, or generic AI-generated claim is used for these fields.
const months = 'January February March April May June July August September October November December'.split(' ');
const month = months.map(m => m.slice(0, 3) + (m.length > 3 ? '(?:' + m.slice(3) + ')?' : '')).join('|');
const yr = '(?:19|20)\\d{2}';
const namedDay = '\\d{1,2}(?:st|nd|rd|th)?';
const gap = '[ .-]+';
const namedMonth = '(?:' + month + ')\\.?';
const datePattern = new RegExp('\\b(?:' + yr + '-\\d{2}-\\d{2}|\\d{1,2}[/.~-]\\d{1,2}[/.~-]' + yr +
  '|' + namedDay + gap + namedMonth + gap + yr +
  '|' + namedMonth + gap + namedDay + '[ ,.-]+' + yr +
  '|' + namedMonth + gap + yr + ')\\b', 'gi');
const clean = (line) => String(line || '').replace(/\s+/g, ' ').trim();

function formatDate(token) {
  token = clean(token).replace(/(\d)(?:st|nd|rd|th)\b/gi, '$1');
  let y, m, d;
  const iso = token.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const numeric = token.match(/^(\d{1,2})[/.~-](\d{1,2})[/.~-](\d{4})$/);
  if (iso) [, y, m, d] = iso.map(Number);
  else if (numeric) {
    const [, a, b, year] = numeric.map(Number);
    // Without a clear format, 03/04 could mean either March or April.
    if (a <= 12 && b <= 12 && a !== b) return '';
    [y, m, d] = [year, a > 12 ? b : a, a > 12 ? a : b];
  } else {
    const mon = token.match(new RegExp('\\b(' + month + ')\\b', 'i'));
    if (!mon) return '';
    m = months.findIndex(v => v.toLowerCase().startsWith(mon[0].toLowerCase())) + 1;
    const numbers = token.match(/\d+/g).map(Number);
    y = numbers.pop();
    d = numbers.pop();
  }
  if (!(m >= 1 && m <= 12)) return '';
  if (d !== undefined) {
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCDate() !== d || date.getUTCMonth() + 1 !== m) return '';
    return d + ' ' + months[m - 1] + ' ' + y;
  }
  return months[m - 1] + ' ' + y;
}

function dateFrom(lines, kind) {
  const preferred = kind === 'achievement'
    ? /\b(?:award(?:ed)?|achievement|event|competition|held|result|won)\b/i
    : /\b(?:issued|issue|completed|completion|certification|certified|awarded)\b/i;
  const dateLabel = /\b(?:date|issued on|completed on|awarded on|held on|on|from|period|dates)\b/i;
  const blocked = /\b(?:expir\w*|valid until|valid through|renewal|birth|printed|downloaded)\b/i;
  const candidates = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hasLabel = preferred.test(line) || dateLabel.test(line);
    if (blocked.test(line) && !hasLabel) continue;
    let source = line;
    const end = line.search(/\b(?:expir\w*|valid until|valid through|renewal|birth|printed|downloaded)\b/i);
    if (end !== -1) source = line.slice(0, end);
    if (!source) continue;
    const dates = Array.from(source.matchAll(datePattern));
    if (!dates.length) continue;
    const previous = lines[i - 1] || '';
    const label = hasLabel ? source : previous.length < 50 && dates[0].index < 3 ? previous : '';
    if (blocked.test(label)) continue;
    const score = preferred.test(label) ? 3 : dateLabel.test(label) ? 2 : 1;
    if (dates.length === 1) {
      const date = dates[0];
      const start = source.slice(0, date.index).match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*[-–—]\s*$/i);
      const endDate = date[0].match(new RegExp('^' + namedDay + gap + '(' + namedMonth + gap + yr + ')$', 'i'));
      if (start && endDate) {
        const first = formatDate(start[1] + ' ' + endDate[1]);
        const last = formatDate(date[0]);
        candidates.push({ score, value: first && last && Number(start[1]) <= Number.parseInt(last, 10) ? first + ' – ' + last : '' });
        continue;
      }
    }
    if (dates.length === 2) {
      const sep = source.slice(dates[0].index + dates[0][0].length, dates[1].index);
      if (/^\s*(?:to|through|[-–—])\s*$/i.test(sep)) {
        const pair = dates.map(x => formatDate(x[0]));
        candidates.push({ score, value: pair.every(Boolean) ? pair.join(' – ') : '' });
        continue;
      }
    }
    for (const date of dates) candidates.push({ score, value: formatDate(date[0]) });
  }
  if (!candidates.length) return '';
  const strongest = Math.max(...candidates.map(x => x.score));
  const values = [...new Set(candidates.filter(x => x.score === strongest).map(x => x.value))];
  return values.length === 1 ? values[0] : '';
}

function suggestProofFields(text, kind) {
  const lines = String(text || '').slice(0, 40000).split(/\r?\n+/).map(clean).filter(Boolean);
  const date = dateFrom(lines, kind);
  const body = lines.join('\n');
  const labels = /^(?:description|course description|topics covered|skills covered|key competencies|award citation|achievement summary|reason for award|recognition|project summary)\s*:\s*/i;
  const tagged = lines.flatMap((line, i) => {
    if (!labels.test(line)) return [];
    const after = line.replace(labels, '');
    if (after) return [after];
    const next = lines[i + 1];
    return next && !/^[\w /-]{2,28}:/.test(next) ? [next] : [];
  });
  const prose = lines.filter(line => !labels.test(line) &&
    !/^(?:(?:issue|expiry|event|award|completion) date|expires|issued on|credential id|serial number|valid until|verify online)\s*:/i.test(line));
  const sentences = prose.join(' ').split(/(?<=[.!?])\s+/);
  const claims = sentences.filter(s =>
    /\b(?:successfully completed|completed (?:the|a|an)|awarded (?:to|for|first|second|third)|in recognition of|secured|won|achieved|placed|earned|covered|demonstrated|for (?:winning|completing|participating|placing))\b/i.test(s) &&
    !/\b(?:https?:\/\/|credential id|serial number|verify online)\b/i.test(s) && s.length <= 330
  );
  const evidence = [...new Set([...tagged, ...claims].map(clean).filter(s =>
    s.length >= 12 && !/https?:\/\/|\b[\w.+-]+@[\w.-]+\.\w+\b/.test(s)
  ))];
  const title = lines.map(line => line.match(/^(?:event|competition|award|achievement|course|program) (?:name|title)\s*:\s*(.{4,110})$/i)?.[1]).find(Boolean) || '';
  const description = evidence.slice(0, 3).map(s => s.length > 250 ? s.slice(0, 247).replace(/\s+\S*$/, '') + '…' : /[.!?]$/.test(s) ? s : s + '.').join(' ');
  return { date, description, title, hasText: /\p{L}/u.test(body) };
}

module.exports = { suggestProofFields };
