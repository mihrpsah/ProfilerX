// ProfilerX engine. Runs in a Web Worker (or Node for tests). No network, no DOM.
'use strict';
const PX = (() => {
const LIMITS = { trackedValues: 1000000, setShards: 64, caseCheck: 20000, sampleLen: 200 };
const NULL_WORDS = new Set(['null', '\\n']);
const PLACEHOLDERS = new Set(['n/a', 'na', '#n/a', 'nan', 'none', 'nil', '-', '--', '?', 'unknown', 'tbd', 'not available', '#ref!', '#value!', '#div/0!', '#name?', '#null!', '#num!']);
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/* ---------- value classification ---------- */
const RE_INT = /^[+-]?\d+$/;
const RE_NUM = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const RE_GROUPED = /^[+-]?\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?$/;
const RE_MONEY = /^[+-]?\s*(?:[$€£₹¥]|rs\.?|inr|usd|eur|gbp)\s*[+-]?[\d,]*\.?\d+$|^[+-]?[\d,]*\.?\d+\s*(?:%|[$€£₹¥]|inr|usd|eur|gbp)$/i;
const TIME = '(?:[T ]+(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,]\\d+)?)?\\s*([AaPp][Mm])?\\s*(Z|[+-]\\d{2}:?\\d{2})?)?';
const RE_YMD = new RegExp('^(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})' + TIME + '$');
const RE_XXY = new RegExp('^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})' + TIME + '$');
const RE_DMON = new RegExp('^(\\d{1,2})([-/ ])([A-Za-z]{3,9})\\2(\\d{4}|\\d{2})' + TIME + '$');
const RE_MOND = new RegExp('^([A-Za-z]{3,9}) (\\d{1,2}),? (\\d{4})' + TIME + '$');
const dim = (y, m) => m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : (m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31);
const valid = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= dim(y, m);
const fullYear = y => y.length === 2 ? (+y < 50 ? 2000 + +y : 1900 + +y) : +y;
const month = s => { const m = MONTHS[s.slice(0, 3).toLowerCase()]; return m && 'january february march april may june july august september october november december sept'.split(' ').some(n => n === s.toLowerCase() || n.slice(0, 3) === s.toLowerCase()) ? m : 0; };
function clock(h, mi, s, ap) {
  if (h === undefined) return 0;
  h = +h; mi = +mi; s = +(s || 0);
  if (ap) { if (h < 1 || h > 12) return -1; h = h % 12 + (/p/i.test(ap) ? 12 : 0); }
  return h > 23 || mi > 59 || s > 59 ? -1 : h * 3600 + mi * 60 + s;
}
// Sort key: digits yyyymmdd * 86400 + seconds of day
const key = (y, m, d, t) => (y * 10000 + m * 100 + d) * 86400 + t;
// Returns {fmt, k, y} or {fmt, dm, md, y} for day/month order that the column must settle.
function parseDate(v) {
  const n = v.length;
  if (n < 6 || n > 40) return null;
  const c = v.charCodeAt(0);
  let m, t;
  if (c >= 48 && c <= 57) {
    if ((m = RE_YMD.exec(v))) {
      if (!valid(+m[1], +m[3], +m[4]) || (t = clock(m[5], m[6], m[7], m[8])) < 0) return null;
      return { fmt: `YYYY${m[2]}MM${m[2]}DD`, k: key(+m[1], +m[3], +m[4], t), y: +m[1], time: m[5] !== undefined };
    }
    if ((m = RE_XXY.exec(v))) {
      if ((t = clock(m[5], m[6], m[7], m[8])) < 0) return null;
      const y = fullYear(m[4]), a = +m[1], b = +m[3];
      const dm = valid(y, b, a) ? key(y, b, a, t) : null, md = valid(y, a, b) ? key(y, a, b, t) : null;
      if (dm === null && md === null) return null;
      return { slash: true, sep: m[2], yy: m[4].length === 2 ? 'YY' : 'YYYY', dm, md, same: a === b, y, time: m[5] !== undefined };
    }
    if ((m = RE_DMON.exec(v))) {
      const mo = month(m[3]), y = fullYear(m[4]);
      if (!mo || !valid(y, mo, +m[1]) || (t = clock(m[5], m[6], m[7], m[8])) < 0) return null;
      return { fmt: `DD${m[2]}MMM${m[2]}${m[4].length === 2 ? 'YY' : 'YYYY'}`, k: key(y, mo, +m[1], t), y, time: m[5] !== undefined };
    }
    return null;
  }
  if ((m = RE_MOND.exec(v))) {
    const mo = month(m[1]), y = +m[3];
    if (!mo || !valid(y, mo, +m[2]) || (t = clock(m[4], m[5], m[6], m[7])) < 0) return null;
    return { fmt: 'MMM DD, YYYY', k: key(y, mo, +m[2], t), y, time: m[4] !== undefined };
  }
  return null;
}

/* ---------- hashing / exact-ish distinct sets for very large columns ---------- */
function hash53(s) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}
// Open-addressing set of 53-bit hashes: 8 bytes a slot instead of ~40 for a JS Set.
class HashSet {
  constructor() { this.t = new Float64Array(1024); this.n = 0; }
  add(h) {
    h += 1; // 0 marks an empty slot
    let t = this.t, mask = t.length - 1, i = (h % 4294967291) & mask;
    while (t[i] !== 0) { if (t[i] === h) return false; i = (i + 1) & mask; }
    t[i] = h;
    if (++this.n * 1.6 > t.length) this.grow();
    return true;
  }
  grow() {
    const old = this.t, t = this.t = new Float64Array(old.length * 2), mask = t.length - 1;
    for (let j = 0; j < old.length; j++) { const h = old[j]; if (h) { let i = (h % 4294967291) & mask; while (t[i] !== 0) i = (i + 1) & mask; t[i] = h; } }
  }
}

/* ---------- column accumulator ---------- */
class Column {
  constructor(name) {
    this.name = name;
    this.nulls = this.blanks = this.filled = 0;
    this.kinds = { int: 0, dec: 0, date: 0, bool: 0, lead0: 0, text: 0 };
    this.placeholders = 0; this.placeholderSet = new Set();
    this.nativeNum = this.textNum = 0;
    this.spaces = this.money = this.long = this.sci = this.breaks = this.oddYear = this.timed = 0;
    this.minLen = Infinity; this.maxLen = 0;
    this.num = [null, null, null, null]; // min value, min text, max value, max text
    this.txt = [null, null];
    this.dates = { k: [null, '', null, ''], dm: [null, '', null, ''], md: [null, '', null, ''] };
    this.fmts = new Map();
    this.slash = { n: 0, dmOnly: 0, mdOnly: 0, same: 0, shapes: new Map() };
    this.map = new Map(); this.hashes = null; this.eg = {};
  }
  track(r, k, v) { if (r[0] === null || k < r[0]) { r[0] = k; r[1] = v; } if (r[2] === null || k > r[2]) { r[2] = k; r[3] = v; } }
  note(kind, v) { const e = this.eg[kind] || (this.eg[kind] = []); if (e.length < 3 && !e.includes(v)) e.push(v); }
  // state: 0 value, 1 null, 2 blank. native: 'n' number, 'd' date, 'b' boolean from Excel.
  add(v, quoted, native) {
    if (v === null || (v === '' && !quoted)) { this.nulls++; return; }
    const s = v.trim();
    if (s === '') { this.blanks++; return; }
    if (s.length <= 4 && NULL_WORDS.has(s.toLowerCase())) { this.nulls++; return; }
    this.filled++;
    const len = v.length;
    if (len < this.minLen) this.minLen = len;
    if (len > this.maxLen) this.maxLen = len;
    if (s.length !== len) this.spaces++;
    const seen = this.map.get(v);
    if (seen !== undefined) this.map.set(v, seen + 1);
    else if (!this.hashes) {
      this.map.set(v, 1);
      if (this.map.size >= LIMITS.trackedValues) { this.hashes = new HashSet(); for (const k of this.map.keys()) this.hashes.add(hash53(k)); }
    } else this.hashes.add(hash53(v));
    if (this.txt[0] === null || v < this.txt[0]) this.txt[0] = v;
    if (this.txt[1] === null || v > this.txt[1]) this.txt[1] = v;
    this.classify(s, native);
  }
  classify(s, native) {
    const K = this.kinds, c = s.charCodeAt(0);
    if (s.length <= 13 && PLACEHOLDERS.has(s.toLowerCase())) { this.placeholders++; if (this.placeholderSet.size < 5) this.placeholderSet.add(s); return; }
    if (native === 'n') this.nativeNum++;
    // Numbers start with a digit, sign or dot
    if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) {
      const isInt = RE_INT.test(s);
      if (isInt || RE_NUM.test(s) || RE_GROUPED.test(s)) {
        if (native !== 'n') this.textNum++;
        const digits = isInt ? s.replace(/^[+-]/, '') : '';
        if (isInt && digits.length > 1 && digits[0] === '0') { K.lead0++; this.note('lead0', s); return; }
        const x = Number(s.indexOf(',') < 0 ? s : s.replace(/,/g, ''));
        if (native !== 'n' && /e/i.test(s)) { this.sci++; this.note('sci', s); }
        const whole = isInt || (Number.isInteger(x) && !/[.e]/i.test(s));
        K[whole ? 'int' : 'dec']++;
        if (digits.length > 15) this.long++;
        this.note(whole ? 'int' : 'dec', s);
        this.track(this.num, digits.length > 15 ? BigInt(s.replace('+', '')) : x, s); // BigInt keeps long IDs in exact order
        return;
      }
    }
    const d = parseDate(s);
    if (d) {
      K.date++; this.note('date', s);
      if (d.time) this.timed++;
      if (d.y < 1900 || d.y > 2100) { this.oddYear++; this.note('oddYear', s); }
      if (d.slash) {
        const S = this.slash; S.n++;
        if (d.same) S.same++; else if (d.md === null) S.dmOnly++; else if (d.dm === null) S.mdOnly++;
        const shape = d.sep + d.yy; S.shapes.set(shape, (S.shapes.get(shape) || 0) + 1);
        if (d.dm !== null) this.track(this.dates.dm, d.dm, s);
        if (d.md !== null) this.track(this.dates.md, d.md, s);
      } else { this.fmts.set(d.fmt, (this.fmts.get(d.fmt) || 0) + 1); this.track(this.dates.k, d.k, s); }
      return;
    }
    const l = s.length <= 5 ? s.toLowerCase() : '';
    if (l === 'true' || l === 'false' || l === 'yes' || l === 'no' || l === 'y' || l === 'n') { K.bool++; this.note('bool', s); return; }
    K.text++; this.note('text', s);
    if (s.length < 40 && RE_MONEY.test(s)) { this.money++; this.note('money', s); }
    if (s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0) this.breaks++;
  }
  finish(rows) {
    const K = this.kinds, typed = this.filled - this.placeholders, issues = [];
    const say = (problem, n) => issues.push({ column: this.name, problem, rows: n });
    const clip = v => v.length > 40 ? v.slice(0, 40) + '…' : v;
    const eg = k => this.eg[k] ? ` (e.g. ${this.eg[k].map(v => `"${clip(v.replace(/\s+/g, ' '))}"`).join(', ')})` : '';
    // A type wins when it covers at least 90% of typed values.
    let type = 'Text', good = null;
    const num = K.int + K.dec;
    if (!this.filled) type = 'Empty';
    else if (!typed) type = 'Text';
    else if (K.lead0 && (K.lead0 + K.int) / typed >= 0.9) { good = K.lead0 + K.int; say(`Numbers with leading zeros${eg('lead0')}. Kept as Text so the zeros are not lost`, K.lead0); }
    else if (num / typed >= 0.9) { type = K.dec ? 'Decimal' : 'Integer'; good = num; }
    else if (K.date / typed >= 0.9) { type = this.timed ? 'Datetime' : 'Date'; good = K.date; }
    else if (K.bool / typed >= 0.9) { type = 'Boolean'; good = K.bool; }
    else if (K.text / typed >= 0.9) { good = typed; }
    const names = { int: 'whole numbers', dec: 'decimals', date: 'dates', bool: 'true/false', lead0: 'numbers with leading zeros', text: 'text' };
    if (type !== 'Empty' && typed) {
      if (good === null) {
        const parts = Object.keys(names).filter(k => K[k]).sort((a, b) => K[b] - K[a]);
        say('Mixed data types: ' + parts.map(k => `${K[k]} ${names[k]}`).join(', '), typed - K[parts[0]]);
      } else if (good < typed) {
        const inType = { Integer: ['int'], Decimal: ['int', 'dec'], Date: ['date'], Datetime: ['date'], Boolean: ['bool'], Text: ['lead0', 'int'] }[type];
        const odd = Object.keys(names).filter(k => K[k] && !inType.includes(k)).map(k => (this.eg[k] || [])[0]).filter(Boolean).slice(0, 3);
        say(`Values that are not ${type === 'Text' ? 'numeric codes' : type}, e.g. ${odd.map(v => `"${clip(v)}"`).join(', ')}`, typed - good);
      }
    }
    const isDate = type === 'Date' || type === 'Datetime';
    const numCol = type === 'Integer' || type === 'Decimal';
    let min = '', max = '';
    if (type === 'Integer' || type === 'Decimal') { min = this.num[1]; max = this.num[3]; }
    else if (isDate) {
      const S = this.slash;
      const order = S.mdOnly > S.dmOnly ? 'md' : 'dm';
      const conflict = S.dmOnly && S.mdOnly;
      const r = [null, '', null, ''];
      for (const src of [this.dates.k, this.dates[order]]) if (src[0] !== null) { this.track(r, src[0], src[1]); this.track(r, src[2], src[3]); }
      min = r[1]; max = r[3];
      const fm = new Map(this.fmts);
      const lab = o => sh => (o === 'dm' ? `DD${sh[0]}MM${sh[0]}` : `MM${sh[0]}DD${sh[0]}`) + sh.slice(1);
      for (const [sh, n] of S.shapes) fm.set(lab(order)(sh), n);
      if (conflict) say(`Day and month order is mixed: ${S.dmOnly} values only work as DD/MM and ${S.mdOnly} only as MM/DD. Min and max assume ${order === 'dm' ? 'DD/MM' : 'MM/DD'}`, Math.min(S.dmOnly, S.mdOnly));
      else if (S.n && !S.dmOnly && !S.mdOnly && S.same < S.n) say('Cannot tell DD/MM from MM/DD: no day is above 12. Min and max assume DD/MM', S.n);
      if (fm.size > 1) { const f = [...fm].sort((a, b) => b[1] - a[1]); say('Mixed date formats: ' + f.map(([k, n]) => `${k} (${n})`).join(', '), K.date - f[0][1]); }
      if (this.oddYear) say(`Year before 1900 or after 2100${eg('oddYear')}`, this.oddYear);
    } else if (this.filled) { min = this.txt[0]; max = this.txt[1]; }
    const distinct = this.hashes ? this.hashes.n : this.map.size;
    const unique = rows > 0 && this.filled === rows && distinct === rows;
    if (!this.filled) { if (rows) say('Column is empty', rows); }
    else {
      const miss = this.nulls + this.blanks;
      if (miss / rows >= 0.5) say(`${(miss / rows * 100).toFixed(1)}% of rows have no value`, miss);
      if (distinct === 1 && rows > 1) say(`Only one distinct value ("${clip([...this.map.keys()][0])}")`, this.filled);
      const dup = this.filled - distinct;
      if (dup > 0 && distinct / this.filled >= 0.9 && !isDate && type !== 'Decimal' && this.filled >= 10) say('Looks like a key but has repeated values', dup);
    }
    if (this.placeholders) say(`Placeholder text instead of a value: ${[...this.placeholderSet].map(v => `"${v}"`).join(', ')}`, this.placeholders);
    if (this.spaces) say('Leading or trailing spaces', this.spaces);
    if (this.nativeNum && this.textNum) say('Some numbers are stored as text in Excel', this.textNum);
    if (this.money) say(`Numbers with a currency or percent sign${eg('money')}`, this.money);
    if (numCol && this.long) say('Numbers longer than 15 digits. Excel rounds these if they are not kept as text', this.long);
    if (numCol && this.sci) say(`Scientific notation${eg('sci')}. Digits may already be lost`, this.sci);
    if (this.breaks) say('Line breaks inside the value', this.breaks);
    if (type === 'Text' && distinct <= LIMITS.caseCheck && !this.hashes) {
      const g = new Map();
      for (const [v, n] of this.map) { const k = v.trim().replace(/\s+/g, ' ').toLowerCase(); const e = g.get(k); if (e) { e.n += n; e.top = Math.max(e.top, n); e.v.push(v); } else g.set(k, { n, top: n, v: [v] }); }
      const hit = [...g.values()].filter(e => e.v.length > 1);
      if (hit.length) say(`Same value written differently, by capitals or spacing: ${hit.slice(0, 2).map(e => e.v.slice(0, 3).map(v => `"${clip(v)}"`).join(' / ')).join('; ')}`, hit.reduce((a, e) => a + e.n - e.top, 0));
    }
    if (this.hashes) say(`Over ${LIMITS.trackedValues.toLocaleString('en-US')} distinct values: top values may miss any that first appear late in the file`, this.filled);
    // Top 5 without sorting everything; ties keep first-seen order
    const top = [];
    for (const e of this.map) { if (top.length < 5 || e[1] > top[4][1]) { let i = top.length; while (i > 0 && top[i - 1][1] < e[1]) i--; top.splice(i, 0, e); if (top.length > 5) top.pop(); } }
    const samples = []; for (const k of this.map.keys()) { samples.push(k); if (samples.length === 5) break; }
    const numeric = type === 'Integer' || type === 'Decimal';
    const asNum = v => numeric && v && v.replace(/\D/g, '').length <= 15 ? Number(v.replace(/,/g, '')) : v;
    const cut = v => v.length > LIMITS.sampleLen ? v.slice(0, LIMITS.sampleLen) + '…' : v;
    const out = {
      name: this.name, type, rows, nulls: this.nulls, blanks: this.blanks, distinct, unique,
      min: asNum(cut(min || '')), max: asNum(cut(max || '')), minLen: this.filled ? this.minLen : null, maxLen: this.filled ? this.maxLen : null,
      top: top.map(([v, n]) => [cut(v), n]), samples: samples.map(cut), issues,
    };
    this.map = this.hashes = null;
    return out;
  }
}

/* ---------- table accumulator: header handling, row width, duplicates ---------- */
const HEAD_SCAN = 20;
class Table {
  constructor(file, sheet, opt) {
    this.file = file; this.sheet = sheet; this.opt = opt; this.label = sheet ? `${file} / ${sheet}` : file;
    this.buf = []; this.cols = null; this.rows = 0; this.blankRows = 0; this.hollow = 0; this.short = 0; this.wide = 0; this.dups = 0; this.set = new HashSet(); this.issues = [];
    this.line = 0;
  }
  // cells: string|null array; q: quoted flags or null; nat: native Excel kinds or null
  row(cells, q, nat) {
    this.line++;
    if (this.cols) return this.data(cells, q, nat);
    this.buf.push([cells, q, nat]);
    if (this.buf.length >= Math.max(HEAD_SCAN, this.opt.headerRow || 0)) this.start();
  }
  start() {
    const filled = r => r[0].reduce((n, v) => n + (v !== null && v.trim() !== '' ? 1 : 0), 0);
    const counts = this.buf.map(filled), most = Math.max(0, ...counts);
    let h = this.opt.headerRow;
    if (h === 0) h = -1; // no header
    else if (h > 0) h = h - 1;
    else h = counts.findIndex(n => n > 0 && n >= most * 0.8);
    const buf = this.buf; this.buf = null;
    let names = [];
    if (h >= 0 && buf[h]) names = buf[h][0].slice();
    this.headerLine = h + 1;
    const body = buf.slice(h + 1);
    const lead = h > 0 ? counts.slice(0, h).filter(Boolean).length : 0;
    if (lead) this.issues.push({ column: '', problem: `Header found on row ${h + 1}. The rows above it were skipped`, rows: lead });
    let width = names.length;
    while (width && !(names[width - 1] || '').trim()) width--;
    // Text files: the header sets the width. Excel or no header: widest row does.
    if (h < 0 || this.sheet) for (const r of body) for (let i = r[0].length; i > width; i--) if (r[0][i - 1] !== null) { width = i; break; }
    this.cols = []; this.used = new Map(); this.blankNames = 0;
    for (let i = 0; i < width; i++) this.addCol(h < 0 ? null : names[i], i, h < 0);
    for (const r of body) this.data(...r);
  }
  addCol(raw, i, noHeader) {
    let name = (raw || '').replace(/\s+/g, ' ').trim();
    if (!name) { name = `Column ${i + 1}`; if (!noHeader) this.issues.push({ column: name, problem: 'Column has no header', rows: '' }); }
    const k = name.toLowerCase(), n = (this.used.get(k) || 0) + 1; this.used.set(k, n);
    if (n > 1) { this.issues.push({ column: name, problem: `Header "${name}" appears more than once. This one is shown as "${name} (${n})"`, rows: '' }); name = `${name} (${n})`; }
    this.cols.push(new Column(name));
  }
  data(cells, q, nat) {
    const cols = this.cols;
    let n = cells.length, any = false;
    for (let i = 0; i < n; i++) if (cells[i] !== null && cells[i] !== '') { any = true; break; }
    if (!any) {
      if (this.sheet || (n <= 1 && !(q && q[0]))) { this.blankRows++; return; }
      this.hollow++; // delimiters but no values: a real row, as pandas counts it
    }
    if (this.sheet) while (cols.length < n && cells.slice(cols.length).some(v => v !== null)) { this.addCol(null, cols.length, this.headerLine === 0); const c = cols[cols.length - 1]; c.nulls = this.rows; }
    this.rows++;
    if (!this.sheet) { if (n < cols.length) this.short++; else if (n > cols.length) this.wide++; }
    let k = '';
    for (let i = 0; i < cols.length; i++) {
      const v = i < n ? cells[i] : null;
      cols[i].add(v, q !== null && q[i], nat === null ? undefined : nat[i]);
      k += (v === null || v === '' ? '' : v) + '\u0001';
    }
    for (let i = cols.length; i < n; i++) k += (cells[i] || '') + '\u0001';
    if (!this.set.add(hash53(k))) this.dups++;
  }
  finish() {
    if (!this.cols) this.start();
    this.set = null;
    const tI = this.issues.filter(i => !i.column), cI = this.issues.filter(i => i.column);
    const say = (problem, rows) => tI.push({ column: '', problem, rows });
    if (!this.rows) say(this.cols.length ? 'No data rows' : 'No data', 0);
    if (this.dups) say('Exact duplicate rows', this.dups);
    if (this.blankRows) say('Blank rows (skipped, not in the row count)', this.blankRows);
    if (this.hollow) say('Rows where every value is empty (included in the row count)', this.hollow);
    if (this.short) say(`Rows with fewer values than the ${this.cols.length} headers. Missing values are counted as null`, this.short);
    if (this.wide) say(`Rows with more values than the ${this.cols.length} headers. The extra values are not profiled`, this.wide);
    for (const x of this.extra || []) say(...x);
    const columns = this.cols.map(c => c.finish(this.rows));
    const keys = columns.filter(c => c.unique && this.rows > 1 && c.type !== 'Decimal' && c.type !== 'Date' && c.type !== 'Datetime' && c.type !== 'Boolean').map(c => c.name);
    return { file: this.file, sheet: this.sheet, label: this.label, rows: this.rows, dups: this.dups, keys, headerLine: this.headerLine, settings: this.settings || '',
      columns, issues: [...tI, ...cI, ...columns.flatMap(c => c.issues)].map(i => ({ table: this.label, ...i })) };
  }
}

/* ---------- delimited text ---------- */
class DelimParser {
  constructor(delim, onRow) { this.d = delim; this.onRow = onRow; this.cells = []; this.q = []; this.anyQ = false; this.tail = ''; this.state = 0; this.acc = ''; this.wasQ = false; this.pos = 0; }
  // states: 0 field start, 1 plain, 2 in quotes, 3 just closed a quote
  push(chunk) {
    const s = this.tail + chunk; this.tail = '';
    const d = this.d, dc = d ? d.charCodeAt(0) : -1, n = s.length;
    let i = 0;
    while (i < n) {
      if (this.state === 2) {
        const e = s.indexOf('"', i);
        if (e < 0) { this.acc += s.slice(i); return; }
        if (e === n - 1) { this.acc += s.slice(i, e); this.tail = '"'; return; }
        if (s.charCodeAt(e + 1) === 34) { this.acc += s.slice(i, e + 1); i = e + 2; continue; }
        this.acc += s.slice(i, e); i = e + 1; this.state = 3; continue;
      }
      if (this.state === 0 && s.charCodeAt(i) === 34 && d) { this.state = 2; this.wasQ = true; this.anyQ = true; i++; continue; }
      let j = i, c = 0;
      while (j < n && (c = s.charCodeAt(j)) !== dc && c !== 10 && c !== 13) j++;
      if (j > i) { this.acc = this.acc === '' ? s.slice(i, j) : this.acc + s.slice(i, j); if (this.state === 0) this.state = 1; }
      if (j === n) return;
      if (c === 13 && j === n - 1) { this.tail = '\r'; return; }
      this.field();
      if (c === dc) i = j + 1;
      else { this.end(); i = j + (c === 13 && s.charCodeAt(j + 1) === 10 ? 2 : 1); }
    }
  }
  field() { this.cells.push(this.acc); this.q.push(this.wasQ); this.acc = ''; this.wasQ = false; this.state = 0; }
  end() { const c = this.cells, q = this.anyQ ? this.q : null; this.cells = []; this.q = []; this.anyQ = false; this.onRow(c, q, null); }
  finish() {
    const open = this.state === 2 && this.tail !== '"';
    if (this.tail === '"' && this.state === 2) this.state = 3;
    this.tail = '';
    if (this.cells.length || this.acc !== '' || this.wasQ) { this.field(); this.end(); }
    return open;
  }
}
const DELIMS = [',', '\t', '|', ';', '~', '^', '\u0001'];
const DELIM_NAMES = { ',': 'comma', '\t': 'tab', '|': 'pipe', ';': 'semicolon', '~': 'tilde', '^': 'caret', '\u0001': '\\x01', '': 'none' };
function guessDelim(text, whole) {
  if (!whole) { const cut = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')); if (cut > 0) text = text.slice(0, cut); }
  let best = '', score = 0;
  for (const d of DELIMS) {
    const freq = new Map(); let rows = 0;
    const p = new DelimParser(d, c => { if (c.length === 1 && !c[0].trim()) return; rows++; freq.set(c.length, (freq.get(c.length) || 0) + 1); });
    p.push(text); p.finish();
    let mode = 1, hits = 0;
    for (const [w, k] of freq) if (w > 1 && k > hits) { mode = w; hits = k; }
    const s = rows ? (hits / rows) * (1 + Math.log2(mode) / 10) : 0;
    if (mode > 1 && hits / rows >= 0.5 && s > score) { best = d; score = s; }
  }
  return best;
}
function guessEncoding(b) {
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return 'utf-8';
  if (b[0] === 0xFF && b[1] === 0xFE) return 'utf-16le';
  if (b[0] === 0xFE && b[1] === 0xFF) return 'utf-16be';
  let even = 0, odd = 0; const n = Math.min(b.length, 4096);
  for (let i = 0; i < n; i++) if (b[i] === 0) (i & 1 ? odd++ : even++);
  if (odd > n * 0.2) return 'utf-16le';
  if (even > n * 0.2) return 'utf-16be';
  return 'utf-8';
}
async function profileText(file, name, opt, progress) {
  const head = new Uint8Array(await file.slice(0, 262144).arrayBuffer());
  let enc = opt.encoding || guessEncoding(head), fallback = !opt.encoding && enc === 'utf-8';
  const headText = e => new TextDecoder(e).decode(head);
  let delim = opt.delim;
  if (delim === undefined || delim === null) delim = guessDelim(headText(enc), file.size <= head.length);
  for (;;) {
    const table = new Table(name, '', opt), parser = new DelimParser(delim, (c, q, n) => table.row(c, q, n));
    const dec = new TextDecoder(enc, { fatal: fallback });
    let bad = 0;
    try {
      const step = 4 << 20;
      for (let at = 0; at < file.size; at += step) {
        const text = dec.decode(new Uint8Array(await file.slice(at, at + step).arrayBuffer()), { stream: true });
        if (!fallback) for (let i = text.indexOf('\uFFFD'); i >= 0; i = text.indexOf('\uFFFD', i + 1)) bad++;
        parser.push(text);
        progress(Math.min(1, (at + step) / file.size));
      }
      parser.push(dec.decode());
    } catch (e) {
      if (fallback && e instanceof TypeError) { enc = 'windows-1252'; fallback = false; continue; }
      throw e;
    }
    table.extra = [];
    if (parser.finish()) table.extra.push(['A quote mark is opened but never closed, so rows after it may be merged. Check the end of the file', '']);
    if (enc === 'windows-1252' && !opt.encoding) table.extra.push(['File is not valid UTF-8. It was read as Windows-1252, so check accented characters', '']);
    if (bad) table.extra.push([`Characters that could not be read as ${enc}`, bad]);
    if (!delim && file.size) table.extra.push(['No delimiter found, so each line is read as one column. Fixed-width files are not split', '']);
    table.settings = `${DELIM_NAMES[delim] || `"${delim}"`}, ${enc}`;
    return [table.finish()];
  }
}

/* ---------- Excel ---------- */
const p2 = n => String(n).padStart(2, '0');
function excelValue(c, XLSX, d1904) {
  if (!c || c.t === 'z' || c.v === undefined || c.v === null) return [null];
  if (c.t === 'n') {
    if (c.z && XLSX.SSF.is_date(c.z)) {
      const d = XLSX.SSF.parse_date_code(c.v, { date1904: d1904 });
      if (d) {
        const t = d.H || d.M || d.S ? `${p2(d.H)}:${p2(d.M)}:${p2(Math.floor(d.S))}` : '';
        if (c.v < 1 && c.v >= 0) return [t || '00:00:00', 't'];
        return [`${d.y}-${p2(d.m)}-${p2(d.d)}${t ? ' ' + t : ''}`, 'd'];
      }
    }
    return [String(c.v), 'n'];
  }
  if (c.t === 'b') return [c.v ? 'TRUE' : 'FALSE', 'b'];
  if (c.t === 'e') return [c.w || '#ERROR', 'e'];
  return [String(c.v)];
}
async function profileExcel(file, name, opt, progress, XLSX) {
  const buf = await file.arrayBuffer(); progress(0.1);
  let wb;
  try { wb = XLSX.read(buf, { dense: true, cellNF: true, cellFormula: false, cellHTML: false, cellText: false }); }
  catch (e) { throw new Error(/password|encrypt/i.test(e.message) ? 'This workbook is password protected. Save a copy without the password and try again.' : `Could not read this workbook: ${e.message}`); }
  progress(0.5);
  const d1904 = !!(wb.Workbook && wb.Workbook.WBProps && wb.Workbook.WBProps.date1904), out = [];
  wb.SheetNames.forEach((sn, si) => {
    const ws = wb.Sheets[sn], data = ws && (ws['!data'] || (Array.isArray(ws) ? ws : null));
    const meta = wb.Workbook && wb.Workbook.Sheets && wb.Workbook.Sheets[si];
    if (!data) return; // chart sheets
    const t = new Table(name, sn, opt); t.extra = [];
    for (let r = 0; r < data.length; r++) {
      const row = data[r] || [], cells = [], nat = [], q = [];
      for (let c = 0; c < row.length; c++) { const x = excelValue(row[c], XLSX, d1904); cells.push(x[0]); nat.push(x[1]); q.push(x[0] === ''); }
      while (cells.length && cells[cells.length - 1] === null) cells.pop();
      t.row(cells, q, nat);
    }
    if (meta && meta.Hidden) t.extra.push(['Sheet is hidden in the workbook', '']);
    if ((ws['!merges'] || []).length) t.extra.push(['Merged cells: only the top-left cell of each keeps its value', ws['!merges'].length]);
    t.settings = 'Excel sheet'; delete wb.Sheets[sn];
    out.push(t.finish()); progress(0.5 + 0.5 * (si + 1) / wb.SheetNames.length);
  });
  return out;
}
async function profile(file, name, opt, progress, XLSX) {
  const sig = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const zip = sig[0] === 0x50 && sig[1] === 0x4B && sig[2] === 3, ole = sig[0] === 0xD0 && sig[1] === 0xCF;
  return zip || ole ? profileExcel(file, name, opt, progress, XLSX) : profileText(file, name, opt, progress);
}

/* ---------- deliverable ---------- */
const oneLine = v => v.replace(/\r\n?|\n/g, ' \u21B5 '); // one listed value per line in the cell
const SUMMARY = [
  ['File name', 34, t => t.file], ['Sheet', 20, t => t.sheet], ['Row count', 15, t => t.rows, '#,##0'], ['Column count', 18, t => t.columns.length, '#,##0'],
  ['Duplicate rows', 19, t => t.dups, '#,##0', 'Rows that exactly repeat an earlier row. The first one is not counted.'],
  ['Likely key columns', 44, t => t.keys.join(', ') || 'None found', null, 'Single columns that are filled and different on every row. Combinations of columns are not tested.'],
];
const PROFILE = [
  ['Table', 30, (t) => t.label], ['Column name', 26, (t, c) => c.name],
  ['Data type', 14, (t, c) => c.type, null, 'The type that at least 90% of the values fit, leaving out placeholders such as N/A. Otherwise Text.'],
  ['Total rows', 15, (t, c) => c.rows, '#,##0'],
  ['Null count', 15, (t, c) => c.nulls, '#,##0', 'Empty cells, and the text NULL or \\N.'],
  ['Null %', 13, (t, c) => c.rows ? c.nulls / c.rows : null, '0.0%'],
  ['Blank count', 16, (t, c) => c.blanks, '#,##0', 'Only spaces, or an empty pair of quotes. Not included in the null count.'],
  ['Distinct count', 18, (t, c) => c.distinct, '#,##0', 'Different values, leaving out nulls and blanks. Capitals and spaces make a value different.'],
  ['Distinct %', 15, (t, c) => c.rows ? c.distinct / c.rows : null, '0.0%', 'Distinct count divided by total rows.'],
  ['Unique', 12, (t, c) => c.unique ? 'Yes' : 'No', null, 'Yes when every row has a value and no value repeats.'],
  ['Min value', 23, (t, c) => c.min, null, 'By number, date or alphabet, depending on the data type. Values that do not fit the type are left out.'],
  ['Max value', 23, (t, c) => c.max],
  ['Min length', 15, (t, c) => c.minLen, '#,##0'], ['Max length', 15, (t, c) => c.maxLen, '#,##0'],
  ['Top 5 values (count)', 34, (t, c) => c.top.map(([v, n]) => `${oneLine(v)} (${n})`).join('\n')],
  ['Sample values', 30, (t, c) => c.samples.map(oneLine).join('\n'), null, 'The first 5 different values in the file.'],
  ['Business description', 36, () => ''], ['Comments', 30, () => ''],
];
const ISSUES = [['Table', 34, i => i.table], ['Column', 26, i => i.column || 'Whole table'], ['Problem found', 92, i => i.problem], ['Rows affected', 18, i => i.rows === '' ? null : i.rows, '#,##0']];
// Excel rejects control characters, half emoji, over-long cells and infinite numbers
const clean = v => typeof v === 'number' && !Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.slice(0, 32000).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').replace(/_x(?=[0-9A-Fa-f]{4}_)/g, '_x005F_x').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '\u25A1').replace(/\r\n?/g, '\n') : v;
// Navy, slate and white, with one muted red for problems.
const INK = 'FF1F2937', NAVY = 'FF1F3A5F', BLUE = 'FF5B7A9D', STEEL = 'FFE9EFF6', PALE = 'FFF5F8FB', SOFT = 'FF5F6B7A', RED = 'FFA63A35', WHITE = 'FFFFFFFF';
const solid = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const face = (size, argb = INK, bold = false) => ({ name: 'Segoe UI', size, bold, color: { argb } });
const STRONG = new Set(['File name', 'Column name', 'Column']), MINE = new Set(['Business description', 'Comments']);
async function workbook(tables, ExcelJS) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'ProfilerX'; wb.created = new Date();
  const hair = { style: 'thin', color: { argb: 'FFDCE3EB' } }, edge = { style: 'medium', color: { argb: BLUE } };
  const sheet = (name, tab, defs, rows, freeze, top, group) => {
    const ws = wb.addWorksheet(name, {
      properties: { tabColor: { argb: tab } }, views: [freeze === null ? { showGridLines: false } : { state: 'frozen', xSplit: freeze, ySplit: top, showGridLines: false }],
      pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${top}:${top}`, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
      headerFooter: { oddFooter: `&L${name}&RPage &P of &N` },
    });
    defs.forEach((d, i) => { ws.getColumn(i + 1).width = d[1]; });
    const h = ws.getRow(top); h.height = 34;
    defs.forEach((d, i) => {
      const c = h.getCell(i + 1); c.value = d[0]; c.font = face(10, WHITE, true); c.fill = solid(MINE.has(d[0]) ? BLUE : NAVY);
      c.alignment = { vertical: 'middle', wrapText: true, horizontal: d[3] ? 'right' : 'left', indent: d[3] ? 2 : 1 }; // room for the filter arrow
      if (d[4]) c.note = d[4];
    });
    let last = null;
    rows.forEach((r, n) => {
      const vals = defs.map(d => clean(d[2](...r))), row = ws.getRow(top + 1 + n), fresh = n > 0 && group && group(r) !== last;
      last = group && group(r);
      const lines = vals.map((v, i) => typeof v === 'string' ? v.split('\n').reduce((k, l) => k + Math.max(1, Math.ceil(l.length * 0.95 / (defs[i][1] - 3))), 0) : 1);
      row.height = Math.min(360, 15 * Math.max(1, ...lines) + 9);
      defs.forEach((d, i) => {
        const c = row.getCell(i + 1), v = vals[i]; c.value = v === '' ? null : v;
        c.font = face(10, INK, STRONG.has(d[0]));
        if (d[0] === 'Table' || d[0] === 'Sample values' || v === 'No' || v === 'None found' || (d[3] && v === 0)) c.font = face(10, SOFT);
        if (d[0] === 'Duplicate rows' && v > 0) c.font = face(10, RED, true);
        if (d[0] === 'Data type' && v === 'Empty') c.font = face(10, RED, true);
        c.alignment = { vertical: 'middle', wrapText: true, horizontal: d[3] ? 'right' : 'left', indent: d[3] ? 2 : 1 };
        c.border = { top: fresh ? edge : hair, bottom: hair };
        c.numFmt = d[3] || (typeof v === 'number' ? 'General' : '@');
        if (MINE.has(d[0])) c.fill = solid(PALE);
      });
    });
    const end = Math.max(top, top + rows.length);
    ws.autoFilter = { from: { row: top, column: 1 }, to: { row: end, column: defs.length } };
    // In-cell bars, always on a 0 to 100% scale
    if (rows.length) for (const [rank, [head, argb]] of [['Null %', 'FFEBC4B0'], ['Distinct %', 'FFB9CDE3']].entries()) {
      const i = defs.findIndex(d => d[0] === head); if (i < 0) continue;
      const L = ws.getColumn(i + 1).letter;
      ws.addConditionalFormatting({ ref: `${L}${top + 1}:${L}${end}`, rules: [{ type: 'dataBar', priority: rank + 1, gradient: false, border: false, minLength: 0, maxLength: 100, color: { argb }, cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }] }] });
    }
    return ws;
  };
  const sum = f => tables.reduce((n, t) => n + f(t), 0), issues = sum(t => t.issues.length), files = new Set(tables.map(t => t.file)).size;
  const ws = sheet('Summary', NAVY, SUMMARY, tables.map(t => [t]), null, 8, null);
  const cols = SUMMARY.length, paint = (r, height, argb) => { ws.getRow(r).height = height; for (let c = 1; c <= cols; c++) ws.getRow(r).getCell(c).fill = solid(argb); };
  paint(1, 14, NAVY); paint(2, 36, NAVY); paint(3, 20, NAVY); paint(4, 14, NAVY); paint(5, 48, STEEL); paint(6, 26, STEEL); ws.getRow(7).height = 18;
  const put = (at, value, font, vertical = 'middle', numFmt) => { const c = ws.getCell(at); c.value = value; c.font = font; c.alignment = { vertical, horizontal: 'left', indent: 1 }; if (numFmt) c.numFmt = numFmt; };
  ws.mergeCells(2, 1, 2, cols); ws.mergeCells(3, 1, 3, cols); ws.mergeCells('C5:E5'); ws.mergeCells('C6:E6');
  put('A2', 'Data profile', face(24, WHITE, true));
  const d = new Date(), mon = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  put('A3', clean(`${files === 1 ? tables[0].file : files + ' files'}, profiled ${d.getDate()} ${mon[d.getMonth()]} ${d.getFullYear()}`), face(11, 'FFC6D3E1'));
  [['A', 'Total rows', sum(t => t.rows)], ['B', 'Columns', sum(t => t.columns.length)], ['C', 'Duplicate rows', sum(t => t.dups)], ['F', 'Issues found', issues]].forEach(([c, label, n]) => {
    put(c + '5', n, face(26, c === 'F' && n ? RED : NAVY, true), 'bottom', '#,##0'); put(c + '6', label, face(10, SOFT), 'top');
  });
  sheet('Column profile', BLUE, PROFILE, tables.flatMap(t => t.columns.map(c => [t, c])), 2, 1, r => r[0].label);
  sheet('Issues', RED, ISSUES, tables.flatMap(t => t.issues.map(i => [i])), 0, 1, r => r[0].table);
  return wb.xlsx.writeBuffer();
}
return { profile, workbook, LIMITS, DELIM_NAMES };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PX;
// Profiles every file and reports through post(). Used by the worker, and by the page itself where workers are blocked.
PX.run = async (data, post, XLSX, ExcelJS) => {
  const tables = [];
  try {
    for (const [i, f] of data.files.entries()) {
      const send = p => post({ type: 'progress', i, p });
      send(0);
      try { const t = await PX.profile(f.file, f.name, f.opt, send, XLSX); tables.push(...t); post({ type: 'file', i, info: t.map(x => x.settings + (x.headerLine ? `, header on row ${x.headerLine}` : ', no header')) }); }
      catch (e) { if (e && e.stopped) throw e; post({ type: 'fileError', i, message: e.message }); }
    }
    const buf = tables.length ? await PX.workbook(tables, ExcelJS) : null;
    post({ type: 'done', tables, buf }, buf ? [buf.buffer || buf] : []);
  } catch (e) { if (!(e && e.stopped)) post({ type: 'fatal', message: e.message }); }
};
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => PX.run(data, (m, t) => self.postMessage(m, t || []), self.XLSX, self.ExcelJS);
}
