// Flag data, quiz definitions and the server-side question/answer engine.
// The browser only ever sees opaque per-run tokens and pre-drawn SVGs, never the answer key.
import crypto from 'node:crypto';

const R = ['E40303', 'FF8C00', 'FFED00', '008026', '004CFF', '732982'];

// [name, set, stripes, extra, aliases]
const RAW = [
  ['Rainbow pride', 'c', R, null, ['rainbow', 'pride', 'gay pride', 'gilbert baker', 'lgbt', 'lgbtq']],
  ['Progress pride', 'c', R, 'progress', ['progress', 'progress flag']],
  ['Philadelphia pride', 'c', ['000000', '784F17', ...R], null, ['philadelphia', 'philly', 'more color more pride']],
  ['Original 8-stripe rainbow', 'c', ['FF69B4', 'FF0000', 'FF8E00', 'FFFF00', '008E00', '00C0C0', '400098', '8E008E'], null, ['original rainbow', '8 stripe rainbow', 'eight stripe rainbow', 'original pride', '1978 rainbow']],
  ['Lesbian', 's', ['D52D00', 'FF9A56', 'FFFFFF', 'D362A4', 'A30262'], null, ['lesbian']],
  ['Gay men (MLM)', 's', ['078D70', '26CEAA', '98E8C1', 'FFFFFF', '7BADE2', '5049CC', '3D1A78'], null, ['gay men', 'gay', 'mlm', 'vincian', 'gay man']],
  ['Bisexual', 's', ['D60270*2', '9B4F96', '0038A8*2'], null, ['bisexual', 'bi']],
  ['Pansexual', 's', ['FF218C', 'FFD800', '21B1FF'], null, ['pansexual', 'pan']],
  ['Asexual', 's', ['000000', 'A3A3A3', 'FFFFFF', '800080'], null, ['asexual', 'ace']],
  ['Aromantic', 's', ['3DA542', 'A7D379', 'FFFFFF', 'A9A9A9', '000000'], null, ['aromantic', 'aro']],
  ['Aroace', 's', ['E28C00', 'ECCD00', 'FFFFFF', '62AEDC', '203856'], null, ['aroace', 'aromantic asexual', 'aro ace']],
  ['Demisexual', 's', ['FFFFFF*13', '6E0070*2', 'D2D2D2*13'], 'demi', ['demisexual', 'demi']],
  ['Graysexual', 's', ['740194', 'AEB1AA', 'FFFFFF', 'AEB1AA', '740194'], null, ['graysexual', 'greysexual', 'gray asexual', 'grey asexual', 'grayace', 'greyace', 'gray ace', 'grey ace']],
  ['Polysexual', 's', ['F714BA', '01D66A', '1594F6'], null, ['polysexual']],
  ['Omnisexual', 's', ['FE9ACE', 'FF53BF', '200044', '6760FE', '8EA6FF'], null, ['omnisexual', 'omni']],
  ['Abrosexual', 's', ['75CA91', 'B3E4C7', 'FFFFFF', 'E695B5', 'DA446C'], null, ['abrosexual', 'abro']],
  ['Transgender', 'g', ['5BCEFA', 'F5A9B8', 'FFFFFF', 'F5A9B8', '5BCEFA'], null, ['transgender', 'trans']],
  ['Non-binary', 'g', ['FCF434', 'FFFFFF', '9C59D1', '2C2C2C'], null, ['nonbinary', 'non binary', 'enby', 'nb']],
  ['Genderfluid', 'g', ['FF76A4', 'FFFFFF', 'C011D7', '000000', '2F3CBE'], null, ['genderfluid', 'gender fluid']],
  ['Genderqueer', 'g', ['B57EDC', 'FFFFFF', '4A8123'], null, ['genderqueer', 'gender queer']],
  ['Agender', 'g', ['000000', 'BCC4C7', 'FFFFFF', 'B8F483', 'FFFFFF', 'BCC4C7', '000000'], null, ['agender']],
  ['Bigender', 'g', ['C479A2', 'EDA5CD', 'D6C7E8', 'FFFFFF', 'D6C7E8', '9AC7E8', '6D82D1'], null, ['bigender']],
  ['Demiboy', 'g', ['7F7F7F', 'C4C4C4', '9DD7EA', 'FFFFFF', '9DD7EA', 'C4C4C4', '7F7F7F'], null, ['demiboy', 'demi boy']],
  ['Demigirl', 'g', ['7F7F7F', 'C4C4C4', 'FDADC8', 'FFFFFF', 'FDADC8', 'C4C4C4', '7F7F7F'], null, ['demigirl', 'demi girl']],
  ['Androgyne', 'g', ['FE007F', '9832FF', '00B8E7'], null, ['androgyne', 'androgynous']],
  ['Pangender', 'g', ['FFF798', 'FEDDCD', 'FFEBFB', 'FFFFFF', 'FFEBFB', 'FEDDCD', 'FFF798'], null, ['pangender']],
  ['Neutrois', 'g', ['FFFFFF', '1F9F00', '000000'], null, ['neutrois']],
  ['Intersex', 'g', ['FFD800'], 'intersex', ['intersex']],
];

export const FLAGS = RAW.map(([name, set, stripes, extra, aliases], id) => ({ id, name, set, stripes, extra, aliases }));

const SETS = { all: 'All flags', s: 'Sexuality & romance', g: 'Gender & sex', c: 'Rainbow & community' };

export const QUIZZES = [
  ...Object.entries(SETS).map(([set, t]) => ({ id: `find-${set}`, mode: 'find', set, title: `Find the flag: ${t}`, short: 'Find the flag', blurb: 'Click the flag that matches the name.' })),
  ...Object.entries(SETS).map(([set, t]) => ({ id: `name-${set}`, mode: 'name', set, title: `Name the flag: ${t}`, short: 'Name the flag', blurb: 'Pick the right name from four.' })),
  { id: 'type-all', mode: 'type', set: 'all', title: 'Type the name: All flags', short: 'Type the name', blurb: 'No choices. Type what the flag is called.' },
  { id: 'sprint-10', mode: 'name', set: 'all', count: 10, title: 'Quick 10-flag sprint', short: 'Sprint', blurb: '10 random flags, four choices each. Go fast.' },
  { id: 'colour-builder', mode: 'colour', set: 'plain', count: 10, title: 'Colour builder', short: 'Colour builder', blurb: 'Rebuild 10 flags stripe by stripe from a palette.' },
].map(q => ({ ...q, setName: SETS[q.set] || 'Striped flags' }));

export const quizById = id => QUIZZES.find(q => q.id === id);

const parse = s => s.map(t => { const [c, w] = t.split('*'); return [c, +w || 1]; });

export function svg(f) {
  const ws = parse(f.stripes), W = ws.reduce((a, b) => a + b[1], 0);
  let y = 0, o = '';
  for (const [c, w] of ws) { const h = 200 * w / W; o += `<rect x="0" y="${y.toFixed(2)}" width="300" height="${(h + .8).toFixed(2)}" fill="#${c}"/>`; y += h; }
  if (f.extra === 'progress') for (const [c, t] of [['000000', 172], ['784F17', 154], ['5BCEFA', 136], ['F5A9B8', 118], ['FFFFFF', 100]]) o += `<polygon points="0,0 ${t - 100},0 ${t},100 ${t - 100},200 0,200" fill="#${c}"/>`;
  if (f.extra === 'demi') o += '<polygon points="0,0 100,100 0,200" fill="#000"/>';
  if (f.extra === 'intersex') o += '<circle cx="150" cy="100" r="46" fill="none" stroke="#7902AA" stroke-width="16"/>';
  return `<svg viewBox="0 0 300 200" preserveAspectRatio="none" aria-hidden="true">${o}</svg>`;
}

const rint = n => crypto.randomInt(n);
export const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = rint(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const tok = () => crypto.randomBytes(6).toString('base64url');

// Flags with plain equal-ish stripes and at least 3 of them: good for the colour builder.
const plainFlags = () => FLAGS.filter(f => !f.extra && f.stripes.length >= 3);
const poolFor = q => q.set === 'plain' ? plainFlags() : FLAGS.filter(f => q.set === 'all' || f.set === q.set);
const colours = f => parse(f.stripes).map(([c]) => c);

// Build the full private state of a new run.
export function newRunState(q) {
  const pool = poolFor(q);
  let order = shuffle(pool);
  if (q.count) order = order.slice(0, q.count);
  const st = { mode: q.mode, i: 0, tries: 0, firstTry: 0, misses: 0, times: [], qs: [] };
  if (q.mode === 'find') {
    st.tokens = Object.fromEntries(pool.map(f => [f.id, tok()]));
    st.board = shuffle(pool).map(f => f.id);
  }
  for (const f of order) {
    const item = { f: f.id };
    if (q.mode === 'name') {
      const others = shuffle(pool.filter(x => x.id !== f.id)).slice(0, 3);
      item.opts = shuffle([f, ...others]).map(x => ({ t: tok(), f: x.id }));
    }
    if (q.mode === 'colour') {
      const want = colours(f);
      const extra = shuffle([...new Set(FLAGS.flatMap(colours))].filter(c => !want.includes(c))).slice(0, Math.max(4, 10 - new Set(want).size));
      item.palette = shuffle([...new Set([...want, ...extra])]);
    }
    st.qs.push(item);
  }
  return st;
}

// What the browser is allowed to see for the run as a whole.
export function publicStart(st) {
  const out = { mode: st.mode, total: st.qs.length };
  if (st.mode === 'find') out.board = st.board.map(id => ({ t: st.tokens[id], svg: svg(FLAGS[id]) }));
  return out;
}

// What the browser is allowed to see for the current question.
export function publicQuestion(st) {
  const q = st.qs[st.i]; if (!q) return null;
  const f = FLAGS[q.f];
  switch (st.mode) {
    case 'find': return { prompt: f.name };
    case 'name': return { svg: svg(f), options: q.opts.map(o => ({ t: o.t, name: FLAGS[o.f].name })) };
    case 'type': return { svg: svg(f) };
    case 'colour': return { prompt: f.name, stripes: f.stripes.length, palette: q.palette.map(c => '#' + c) };
  }
}

const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
export function typedMatches(f, input) {
  const s = norm(input); if (!s) return false;
  const cands = [norm(f.name), ...f.aliases.map(norm), norm(f.name).replace(/ flag$/, '')];
  return cands.some(c => c === s || c === s.replace(/ flag$/, '') || (c.length >= 6 && lev(c, s) <= 1) || (c.length >= 10 && lev(c, s) <= 2));
}

export function isCorrect(st, answer) {
  const q = st.qs[st.i], f = FLAGS[q.f];
  switch (st.mode) {
    case 'find': return answer === st.tokens[q.f];
    case 'name': return q.opts.some(o => o.t === answer && o.f === q.f);
    case 'type': return typedMatches(f, answer);
    case 'colour': {
      const want = colours(f).map(c => c.toUpperCase());
      return Array.isArray(answer) && answer.length === want.length && answer.every((c, k) => String(c).replace('#', '').toUpperCase() === want[k]);
    }
  }
  return false;
}

// The minimum believable time for one answer, in ms. Used by the anti-cheat check.
export function minHumanMs(st, idx) {
  const f = FLAGS[st.qs[idx].f];
  switch (st.mode) {
    case 'find': return 350;
    case 'name': return 300;
    case 'type': return 250 + 45 * f.name.length * 0.6;
    case 'colour': return 200 * f.stripes.length;
  }
  return 300;
}

export function revealFor(st) {
  const q = st.qs[st.i], f = FLAGS[q.f];
  if (st.mode === 'find') return { hint: st.tokens[q.f] };
  if (st.mode === 'name') return { hint: q.opts.find(o => o.f === q.f).t };
  if (st.mode === 'type') return { answer: f.name };
  if (st.mode === 'colour') return { answer: colours(f).map(c => '#' + c) };
}

export const flagName = st => FLAGS[st.qs[st.i].f].name;
