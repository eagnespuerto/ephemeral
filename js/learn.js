// "Read observations" tab: a guided walk through a set of astrometric observations,
// built for visual intuition. Four steps: one line, the arc in time, the track on the
// sky (with a planet check for moons), and what the speed says about distance.
import { radecToVec, vecToRadec, bodyGeo, norm, D2R, R2D, fmtRA, fmtDec } from './astro.js';
import { takeDate, takeAngle } from './parse.js';
import { CanvasView } from './canvas.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const EXAMPLES = {
  neo: {
    file: 'data/learn/2014JV79.txt', label: 'NEO · 2014 JV79',
    blurb: 'A near-Earth asteroid found by DECam in May 2014. Two nights, four exposures each.',
  },
  tno: {
    file: 'data/learn/2026ED138.csv', label: 'TNO · 2026 ED138',
    blurb: 'A distant trans-Neptunian object. DECam saw it from 2016, Rubin in 2026. A plain table: date, RA, Dec, station.',
  },
  bennu: {
    file: 'data/learn/Bennu.txt', label: 'NEO · 101955 Bennu',
    blurb: 'The asteroid OSIRIS-REx sampled. Found by LINEAR (704) in September 1999, then seen at its Earth passes in 2005, 2011–12 and 2024–25.',
  },
  minimoon: {
    file: 'data/learn/2026QQ8.txt', label: 'Mini-moon · 2026 QQ8',
    blurb: 'A metre-sized rock that Earth captured for a few months in 2026. These are all its MPC positions, August to November.',
  },
  ceres: {
    file: 'data/learn/Ceres.txt', label: 'Main belt · Ceres',
    blurb: 'The first asteroid. Piazzi\'s positions from Palermo in January 1801, then CCD nights around the 2025 October opposition.',
  },
  pluto: {
    file: 'data/learn/Pluto.txt', label: 'Kuiper belt · Pluto',
    blurb: 'A 1914 precovery plate, Tombaugh\'s 1930 discovery plates from Lowell, and CCD nights in 2023.',
  },
  moon: {
    file: 'data/learn/Himalia.txt', label: 'Moon · Himalia (Jupiter VI)',
    blurb: 'Jupiter\'s largest irregular moon. Plates from 1894 and 1904 (Perrine at Lick), then CCD nights in 2010 and 2023.',
  },
};

// Hill radius of each planet in au: inside it, the planet's pull beats the Sun's.
const PLANETS = { Mars: 0.0066, Jupiter: 0.355, Saturn: 0.436, Uranus: 0.47, Neptune: 0.77 };

const NOTE2 = {
  C: 'CCD or CMOS image', c: 'CCD, corrected', A: 'photographic, reduced in B1950 and converted to J2000',
  P: 'photographic plate', M: 'micrometer', T: 'meridian or transit circle', B: 'bright-limb observation',
  S: 'taken from a spacecraft (a second line follows)', V: 'roving observer (a second line follows)',
  R: 'radar', X: 'replaced discovery observation', E: 'occultation', H: 'Hipparcos', n: 'video frames',
  ' ': 'not given (photographic by default)',
};
const BANDS = { V: 'Johnson V', R: 'Cousins R', B: 'Johnson B', G: 'Gaia G', g: 'Sloan g', r: 'Sloan r', i: 'Sloan i', z: 'Sloan z', w: 'Pan-STARRS w', o: 'ATLAS orange', c: 'ATLAS cyan', L: 'LSST / wide', Y: 'Y band', u: 'Sloan u' };

// ---------- reading ----------
function readObs80(text) {
  const lines = text.split(/\r?\n/).filter(l => l.length >= 80 && /^\d{4} \d\d \d\d\.\d+/.test(l.slice(15, 32)));
  const rows = [];
  for (const l of lines) {
    if ('sSvVrR'.includes(l[14]) && l[14] === l[14].toLowerCase()) continue; // second line of a pair
    const d = takeDate(l.slice(15, 32)), ra = takeAngle(l.slice(32, 44), true), dec = takeAngle(l.slice(44, 56), false);
    if (!d || !ra || !dec) continue;
    rows.push({ t: d.t, ra: ra.deg, dec: dec.deg, mag: parseFloat(l.slice(65, 70)) || null, site: l.slice(77, 80).trim(), line: l });
  }
  return rows;
}

function readTable(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim() && !/^\s*#/.test(l));
  let head = null;
  const rows = [];
  for (const l of lines) {
    const c = l.split(/\s*,\s*|\t/).map(x => x.trim());
    if (!head && /[a-z]/i.test(c[0]) && !takeDate(c[0])) { head = c.map(x => x.toLowerCase()); continue; }
    const col = re => head ? head.findIndex(h => re.test(h)) : -1;
    const iT = Math.max(col(/^(date|time|utc|jd|epoch)/), 0), iRA = col(/^ra/), iDec = col(/^dec/), iS = col(/^(stn|site|code|obs)/);
    const d = takeDate(c[iT]);
    const ra = takeAngle(c[iRA >= 0 ? iRA : 1] || '', true), dec = takeAngle(c[iDec >= 0 ? iDec : 2] || '', false);
    if (!d || !ra || !dec) continue;
    rows.push({ t: d.t, ra: ra.deg, dec: dec.deg, mag: null, site: iS >= 0 ? c[iS] : '', line: null });
  }
  return rows;
}

function readAny(text) {
  const rows = readObs80(text);
  return (rows.length ? rows : readTable(text)).sort((a, b) => a.t - b.t);
}

// Group observations into visits: a gap of more than 3 days starts a new one.
function visits(rows) {
  const out = [];
  for (const r of rows) {
    const v = out[out.length - 1];
    if (v && r.t - v.rows[v.rows.length - 1].t < 3 * 864e5) v.rows.push(r); else out.push({ rows: [r] });
  }
  return out;
}

const sepDeg = (a, b) => {
  const u = radecToVec(a.ra, a.dec), w = radecToVec(b.ra, b.dec);
  return Math.acos(Math.min(1, u[0] * w[0] + u[1] * w[1] + u[2] * w[2])) * R2D;
};
const planetAt = (name, t) => vecToRadec(bodyGeo(name, t));
const elongation = r => sepDeg(r, vecToRadec(bodyGeo('Sun', r.t)));

// Sky rate of an object on a circular orbit of radius r au, seen at opposition (deg/day).
// Earth's speed is 0.9856 deg/day of arc around the Sun; the object moves at 1/sqrt(r) of that.
const rateAtOpposition = r => 0.9856 * (1 - 1 / Math.sqrt(r)) / (r - 1);
// Fastest that formula gets is 0.493 deg/day, as r -> 1. Anything quicker has to be close to Earth.
const MAX_OPP_RATE = 0.4928;
function distanceFromRate(rate) {
  if (rate >= MAX_OPP_RATE) return null;
  let lo = 1.0001, hi = 2000;
  for (let i = 0; i < 80; i++) { const m = Math.sqrt(lo * hi); if (rateAtOpposition(m) > rate) lo = m; else hi = m; }
  return Math.sqrt(lo * hi);
}

// Name the part of the Solar System at heliocentric distance r (au).
function zoneFor(r) {
  // Broad labels on purpose: the distance comes from one rate and a circular-orbit guess.
  if (r < 1.3) return 'near Earth\'s orbit';
  if (r < 2.0) return 'between Earth and the main belt';
  if (r < 3.5) return 'the main asteroid belt';
  if (r < 6.5) return 'around Jupiter\'s distance';
  if (r < 28) return 'among the giant planets (Centaur territory)';
  if (r < 55) return 'the Kuiper belt';
  return 'beyond the Kuiper belt';
}

function rates(rows) {
  const out = [];
  for (const v of visits(rows)) {
    const a = v.rows[0], b = v.rows[v.rows.length - 1];
    const dt = (b.t - a.t) / 864e5;
    if (dt < 10 / 1440) continue;
    const rate = sepDeg(a, b) / dt;
    const pa = Math.atan2((b.ra - a.ra) * Math.cos(a.dec * D2R), b.dec - a.dec) * R2D;
    out.push({ t: a.t, rate, pa: (pa + 360) % 360, elong: elongation(a), n: v.rows.length, site: a.site });
  }
  return out;
}

// Does every position sit inside one planet's Hill sphere? Then it is very likely a moon.
function hostPlanet(rows) {
  let best = null;
  for (const [name, hill] of Object.entries(PLANETS)) {
    let worst = 0;
    for (const r of rows) {
      const p = planetAt(name, r.t);
      worst = Math.max(worst, sepDeg(r, p) / (Math.atan(hill / p.dist) * R2D));
    }
    if (!best || worst < best.worst) best = { name, hill, worst };
  }
  return best && best.worst < 1 ? best : null;
}

// ---------- drawing helpers ----------
const yearColor = (t, t0, t1) => {
  const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0.5;
  return `hsl(${200 - 170 * f}, 85%, ${62 - 6 * f}%)`;
};
const fmtDate = t => new Date(t).toISOString().slice(0, 10);
const fmtSpan = ms => {
  const d = ms / 864e5;
  if (d < 1) return `${(d * 24).toFixed(1)} hours`;
  if (d < 400) return `${d.toFixed(d < 10 ? 1 : 0)} days`;
  return `${(d / 365.25).toFixed(1)} years`;
};
const fmtRate = degDay => {
  const ah = degDay * 3600 / 24;
  return ah >= 60 ? `${(degDay).toFixed(2)}°/day (${ah.toFixed(0)}″/h)` : `${ah.toFixed(ah < 10 ? 2 : 1)}″/h`;
};

// ---------- the tab ----------
export function initLearn(obscodes) {
  const root = $('#learn');
  const s = { key: 'moon', rows: [], host: null, relative: false };
  const views = {};

  root.innerHTML = `
  <div class="learn-wrap">
    <section class="learn-intro">
      <h2>Read a set of observations</h2>
      <p>Astrometry is a list of times and sky positions. Four pictures turn that list into a feel for the object: what one line says, how long the arc is, where it went on the sky, and how fast it moved.</p>
      <div class="chips" id="l-chips">
        ${Object.entries(EXAMPLES).map(([k, e]) => `<button class="chip" data-k="${k}">${esc(e.label)}</button>`).join('')}
        <button class="chip" data-k="own">Paste your own</button>
      </div>
      <p class="hint" id="l-blurb"></p>
      <textarea id="l-own" rows="6" spellcheck="false" hidden placeholder="Paste MPC 80-column lines, or a table of date, RA, Dec[, station]"></textarea>
    </section>

    <section class="learn-step">
      <h3><span class="n">1</span> One line, field by field</h3>
      <div id="l-line-pick" class="line-pick"></div>
      <pre id="l-line" class="obs-line"></pre>
      <div id="l-fields" class="fields"></div>
    </section>

    <section class="learn-step">
      <h3><span class="n">2</span> When was it seen?</h3>
      <canvas id="l-time" class="l-cv short"></canvas>
      <p id="l-time-text" class="say"></p>
    </section>

    <section class="learn-step">
      <h3><span class="n">3</span> Where did it go on the sky?</h3>
      <div class="row-btns" id="l-sky-btns"></div>
      <canvas id="l-sky" class="l-cv"></canvas>
      <p id="l-sky-text" class="say"></p>
    </section>

    <section class="learn-step">
      <h3><span class="n">4</span> Speed tells distance</h3>
      <canvas id="l-rate" class="l-cv short"></canvas>
      <p id="l-rate-text" class="say"></p>
    </section>
  </div>`;

  views.time = new CanvasView($('#l-time'), () => drawTime());
  views.sky = new CanvasView($('#l-sky'), () => drawSky());
  views.rate = new CanvasView($('#l-rate'), () => drawRate());

  root.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => pick(b.dataset.k)));
  $('#l-own').addEventListener('input', () => load($('#l-own').value));

  async function pick(k) {
    s.key = k;
    root.querySelectorAll('.chip').forEach(b => b.classList.toggle('on', b.dataset.k === k));
    $('#l-own').hidden = k !== 'own';
    $('#l-blurb').textContent = k === 'own' ? 'Nothing leaves your browser.' : EXAMPLES[k].blurb;
    if (k === 'own') return load($('#l-own').value);
    const text = await (await fetch(EXAMPLES[k].file)).text();
    if (s.key === k) load(text); // ignore a slow fetch for an example the user already left
  }

  function load(text) {
    s.rows = readAny(text || '');
    s.host = s.rows.length ? hostPlanet(s.rows) : null;
    s.relative = !!s.host;
    renderLines();
    drawTime(); drawSky(); drawRate();
  }

  // ---- step 1 ----
  function renderLines() {
    const withLine = s.rows.filter(r => r.line);
    const pickEl = $('#l-line-pick');
    if (!withLine.length) {
      pickEl.innerHTML = '';
      $('#l-line').innerHTML = '';
      $('#l-fields').innerHTML = s.rows.length
        ? '<p class="say">This set is a plain table (date, RA, Dec, station), so each row is already split up. The 80-column format packs the same facts, and a few more, into fixed columns. Pick the NEO or the moon to see one.</p>'
        : '<p class="say">Nothing to read yet.</p>';
      return;
    }
    // A few lines spread through the set.
    const idx = [...new Set([0, 1, Math.floor(withLine.length / 2), withLine.length - 1])].filter(i => i < withLine.length);
    pickEl.innerHTML = idx.map((i, j) => `<button class="ghost small${j === 0 ? ' on' : ''}" data-i="${i}">${fmtDate(withLine[i].t)} · ${esc(withLine[i].site)}</button>`).join('');
    pickEl.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      pickEl.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      showLine(withLine[+b.dataset.i]);
    }));
    showLine(withLine[idx[0]]);
  }

  function showLine(r) {
    const l = r.line;
    const desig = l.slice(0, 12);
    const sat = /^[JSUNM]\d{3}S/.test(desig);
    const planet = { J: 'Jupiter', S: 'Saturn', U: 'Uranus', N: 'Neptune', M: 'Mars' }[desig[0]];
    const code = l.slice(77, 80), site = obscodes[code];
    const band = l[70];
    const fields = [
      [0, 12, 'Designation', sat ? `<b>${esc(desig.trim())}</b> is a natural satellite: ${planet}, satellite ${+desig.slice(1, 4)}.`
        : desig.slice(0, 5).trim()
          ? `Columns 1–5 hold the minor-planet number <b>${esc(desig.slice(0, 5))}</b>, packed: a leading letter stands for 10 000s (A = 10, D = 13), so <code>D4340</code> is 134340 Pluto, <code>A1955</code> is 101955 Bennu and <code>00001</code> is 1 Ceres.${desig.slice(5).trim() ? ` Columns 6–12 still carry the old provisional designation, <code>${esc(desig.slice(5).trim())}</code>.` : ''}`
          : `Columns 6–12 hold a packed provisional designation, <b>${esc(desig.trim())}</b>. <code>K14J79V</code> is 2014 JV79: K = 20, 14 = year, J = first half of May, then V and 79 for the order of discovery.`],
      [12, 13, 'Discovery', l[12] === '*' ? '<b>*</b> marks the discovery observation.' : 'Blank: not the discovery line. A <b>*</b> here marks discovery.'],
      [13, 14, 'Note 1', l[13].trim() ? `<b>${esc(l[13])}</b> is a note from the observer (for example K = stacked frames, 5 = a program code).` : 'Blank: no observer note.'],
      [14, 15, 'Method', `<b>${esc(l[14])}</b>: ${esc(NOTE2[l[14]] || 'see the MPC format notes')}.`],
      [15, 32, 'Time (UTC)', `Year, month and decimal day. ${new Date(r.t).toISOString().replace('T', ' ').slice(0, 19)} UTC. More decimals means a better clock.`],
      [32, 44, 'RA', `Right ascension, J2000, in hours, minutes and seconds: ${esc(fmtRA(r.ra))}.`],
      [44, 56, 'Dec', `Declination, J2000, in degrees, arcminutes and arcseconds: ${esc(fmtDec(r.dec))}.`],
      [65, 71, 'Magnitude', l.slice(65, 70).trim() ? `<b>${esc(l.slice(65, 70).trim())}</b> in ${esc(BANDS[band] || band || 'an unstated band')}. Bigger is fainter.` : 'Blank: no brightness on this line. Most observers give it once per night.'],
      [71, 77, 'Catalogue, ref', l.slice(71, 77).trim() ? `<code>${esc(l.slice(71, 77))}</code>: star catalogue code and the MPC's publication reference.` : 'Blank here.'],
      [77, 80, 'Station', `<b>${esc(code)}</b>${site ? `: ${esc(site[0])}` : ''}.`],
    ];
    let html = '', last = 0;
    fields.forEach(([a, b], i) => {
      if (a > last) html += esc(l.slice(last, a));
      html += `<span class="f f${i}" data-f="${i}">${esc(l.slice(a, b))}</span>`;
      last = b;
    });
    $('#l-line').innerHTML = html;
    $('#l-fields').innerHTML = fields.map(([, , name, text], i) => `<div class="fd" data-f="${i}"><span class="sw f${i}"></span><b>${name}</b><span>${text}</span></div>`).join('');
    const hl = i => root.querySelectorAll('[data-f]').forEach(e => e.classList.toggle('hot', e.dataset.f === i));
    root.querySelectorAll('#l-line .f, #l-fields .fd').forEach(e => {
      e.addEventListener('mouseenter', () => hl(e.dataset.f));
      e.addEventListener('mouseleave', () => hl(null));
    });
  }

  // ---- step 2 ----
  function drawTime() {
    const v = views.time;
    if (!v) return;
    const c = v.begin('#0a0f1d');
    if (!s.rows.length) return v.message('No observations');
    const t0 = s.rows[0].t, t1 = s.rows[s.rows.length - 1].t, pad = 30;
    const x = t => pad + (t1 > t0 ? (t - t0) / (t1 - t0) : 0.5) * (v.w - 2 * pad);
    const y = v.h / 2;
    c.strokeStyle = '#2a3557'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(pad, y); c.lineTo(v.w - pad, y); c.stroke();
    // year ticks
    const y0 = new Date(t0).getUTCFullYear(), y1 = new Date(t1).getUTCFullYear();
    const every = [1, 2, 5, 10, 20, 50].find(k => (y1 - y0) / k <= 10) || 100;
    c.fillStyle = '#8a96b8'; c.font = '11px system-ui'; c.textAlign = 'center';
    for (let yr = Math.ceil(y0 / every) * every; yr <= y1; yr += every) {
      const xx = x(Date.UTC(yr, 0, 1));
      if (xx < pad || xx > v.w - pad) continue;
      c.fillRect(xx, y - 4, 1, 8); c.fillText(yr, xx, y + 20);
    }
    const vs = visits(s.rows);
    vs.forEach(g => {
      const xx = x(g.rows[0].t), h = Math.min(34, 8 + 4 * g.rows.length);
      c.fillStyle = yearColor(g.rows[0].t, t0, t1);
      c.fillRect(xx - 1.5, y - h, 3, h);
    });
    const nights = new Set(s.rows.map(r => Math.floor(r.t / 864e5 - 0.5))).size;
    const sites = [...new Set(s.rows.map(r => r.site).filter(Boolean))];
    let say = `${s.rows.length} positions on ${nights} nights, in ${vs.length} visit${vs.length === 1 ? "" : "s"}, from ${sites.length} station${sites.length === 1 ? '' : 's'} (${sites.slice(0, 6).join(', ')}${sites.length > 6 ? ', …' : ''}). The arc is <b>${fmtSpan(t1 - t0)}</b>. Bar height grows with the number of positions in a visit.`;
    if (t1 - t0 < 7 * 864e5) say += ' An arc this short fits many orbits. That is why a new object goes to the NEO Confirmation Page and needs more nights.';
    else if (t1 - t0 > 5 * 365.25 * 864e5) say += ' Several years means several oppositions, so the orbit is pinned down well. Old plates like these stretch the arc even more.';
    $('#l-time-text').innerHTML = say;
  }

  // ---- step 3 ----
  function drawSky() {
    const btns = $('#l-sky-btns');
    btns.innerHTML = s.host ? `<button class="ghost small${s.relative ? '' : ' on'}" data-m="sky">On the sky</button><button class="ghost small${s.relative ? ' on' : ''}" data-m="rel">Around ${s.host.name}</button>` : '';
    btns.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { s.relative = b.dataset.m === 'rel'; drawSky(); }));
    const v = views.sky;
    if (!v) return;
    const c = v.begin('#0a0f1d');
    if (!s.rows.length) return v.message('No observations');
    if (s.relative && s.host) return drawRelative(v, c);

    const t0 = s.rows[0].t, t1 = s.rows[s.rows.length - 1].t;
    // Unwrap RA around the first point so a track across 0h stays in one piece.
    const ra0 = s.rows[0].ra;
    const ras = s.rows.map(r => ra0 + ((r.ra - ra0 + 540) % 360) - 180);
    let lo = Math.min(...ras), hi = Math.max(...ras), dlo = Math.min(...s.rows.map(r => r.dec)), dhi = Math.max(...s.rows.map(r => r.dec));
    const full = hi - lo > 120;
    if (full) { lo = 0; hi = 360; dlo = -90; dhi = 90; }
    const midDec = (dlo + dhi) / 2, k = full ? 1 : Math.cos(midDec * D2R);
    const padDeg = full ? 0 : Math.max(0.02, 0.15 * Math.max((hi - lo) * k, dhi - dlo));
    let w = (hi - lo) * k + 2 * padDeg, h = dhi - dlo + 2 * padDeg;
    const sc = Math.min((v.w - 50) / w, (v.h - 40) / h);
    const cx = v.w / 2, cy = v.h / 2, mra = (lo + hi) / 2, mdec = (dlo + dhi) / 2;
    const P = (ra, dec) => {
      const dra = full ? ra - mra : ((ra - mra + 540) % 360) - 180;
      return [cx - dra * k * sc, cy - (dec - mdec) * sc];
    };
    // grid labels
    c.strokeStyle = '#18213d'; c.lineWidth = 1;
    c.strokeRect(cx - w * sc / 2, cy - h * sc / 2, w * sc, h * sc);
    // ecliptic
    c.strokeStyle = 'rgba(255,230,109,0.45)'; c.setLineDash([5, 4]); c.beginPath();
    let first = true, prevX = null;
    for (let L = 0; L <= 360; L += 0.25) {
      const e = 23.4393 * D2R, l = L * D2R;
      const rd = vecToRadec([Math.cos(l), Math.sin(l) * Math.cos(e), Math.sin(l) * Math.sin(e)]);
      const [px, py] = P(rd.ra, rd.dec);
      if (first || (prevX !== null && Math.abs(px - prevX) > v.w / 2)) c.moveTo(px, py); else c.lineTo(px, py);
      first = false; prevX = px;
    }
    c.stroke(); c.setLineDash([]);
    // planet at each time (moons only)
    if (s.host) {
      c.strokeStyle = 'rgba(255,255,255,0.5)';
      for (const r of s.rows) { const p = planetAt(s.host.name, r.t); const [px, py] = P(p.ra, p.dec); c.beginPath(); c.arc(px, py, 6, 0, 7); c.stroke(); }
    }
    // track, joined within a visit
    for (const g of visits(s.rows)) {
      c.strokeStyle = yearColor(g.rows[0].t, t0, t1); c.lineWidth = 1.5; c.beginPath();
      g.rows.forEach((r, i) => { const [px, py] = P(r.ra, r.dec); i ? c.lineTo(px, py) : c.moveTo(px, py); });
      c.stroke();
    }
    for (const r of s.rows) {
      const [px, py] = P(r.ra, r.dec);
      c.fillStyle = yearColor(r.t, t0, t1); c.beginPath(); c.arc(px, py, 2.6, 0, 7); c.fill();
    }
    c.fillStyle = '#8a96b8'; c.font = '11px system-ui'; c.textAlign = 'left';
    c.fillText('E ←   RA increases to the left, as on a sky map   → W', 10, v.h - 8);
    c.textAlign = 'right'; c.fillStyle = 'rgba(255,230,109,0.7)'; c.fillText('- - ecliptic', v.w - 10, 16);
    legendYears(c, v, t0, t1);

    const off = s.rows.map(r => {
      const e = 23.4393 * D2R, u = radecToVec(r.ra, r.dec);
      return Math.asin(-u[1] * Math.sin(e) + u[2] * Math.cos(e)) * R2D;
    });
    const meanLat = off.reduce((a, b) => a + b, 0) / off.length;
    let say = full
      ? 'Over the whole arc the object went around the sky. '
      : `The track covers ${((hi - lo) * k).toFixed(2)}° by ${(dhi - dlo).toFixed(2)}°. `;
    say += `On average it sits ${Math.abs(meanLat).toFixed(1)}° ${meanLat >= 0 ? 'north' : 'south'} of the ecliptic, the plane the planets share. `;
    if (Math.abs(meanLat) > 10 && !s.host) say += 'That is far off the plane: the orbit must be tilted a lot, or the object is very close to Earth. ';
    if (s.host) say += `The white rings are ${s.host.name} at the same times. Every position stays inside ${s.host.name}'s Hill sphere, where its gravity beats the Sun's, so the object travels with the planet: <b>it is a moon</b>. Click <i>Around ${s.host.name}</i> to take the planet's motion out.`;
    else if (visits(s.rows).length > 2 && !full) say += 'When Earth overtakes a slow outer object, the track runs backwards for a while (retrograde) and then turns again. Those turns are Earth\'s own orbit, seen in the object.';
    $('#l-sky-text').innerHTML = say;
  }

  function drawRelative(v, c) {
    const t0 = s.rows[0].t, t1 = s.rows[s.rows.length - 1].t;
    const pts = s.rows.map(r => {
      const p = planetAt(s.host.name, r.t);
      const dra = ((r.ra - p.ra + 540) % 360) - 180;
      return { x: dra * Math.cos(p.dec * D2R) * 60, y: (r.dec - p.dec) * 60, t: r.t, dist: p.dist };
    });
    const dists = pts.map(p => p.dist).sort((a, b) => a - b), dMed = dists[dists.length >> 1];
    const hill = Math.atan(s.host.hill / dMed) * R2D * 60;
    const maxOff = Math.max(...pts.map(p => Math.hypot(p.x, p.y)));
    const R = Math.max(hill * 1.08, maxOff * 1.15);
    const sc = (Math.min(v.w, v.h) / 2 - 24) / R, cx = v.w / 2, cy = v.h / 2;
    const P = (x, y) => [cx - x * sc, cy - y * sc];
    c.strokeStyle = 'rgba(94,200,255,0.5)'; c.setLineDash([4, 4]);
    c.beginPath(); c.arc(cx, cy, hill * sc, 0, 7); c.stroke();
    c.beginPath(); c.arc(cx, cy, hill * 0.5 * sc, 0, 7); c.stroke(); c.setLineDash([]);
    c.fillStyle = '#ffe1b0'; c.beginPath(); c.arc(cx, cy, 6, 0, 7); c.fill();
    c.fillStyle = '#8a96b8'; c.font = '11px system-ui'; c.textAlign = 'center';
    c.fillText(`Hill sphere (${hill.toFixed(0)}′ at ${dMed.toFixed(1)} au)`, cx, cy - hill * sc - 6);
    c.fillText('half of it', cx, cy - hill * 0.5 * sc - 6);
    c.fillText(s.host.name, cx, cy + 20);
    for (const p of pts) {
      const [px, py] = P(p.x, p.y);
      c.fillStyle = yearColor(p.t, t0, t1); c.beginPath(); c.arc(px, py, 3, 0, 7); c.fill();
    }
    c.textAlign = 'left'; c.fillText('E ←  offsets from the planet, in arcminutes', 10, v.h - 8);
    legendYears(c, v, t0, t1);
    const maxDeg = maxOff / 60;
    $('#l-sky-text').innerHTML = `Here ${s.host.name} sits still in the middle and each position is drawn as its offset from the planet at that moment. ${fmtSpan(t1 - t0)} of travel around the sky collapse into a small cloud, no more than <b>${maxDeg.toFixed(2)}°</b> from the planet. Moons on stable orbits stay well inside half of the Hill sphere (inner dashed ring). Positions spread around the planet because we catch the moon at different points of its orbit, and from different angles as Earth and ${s.host.name} move.`;
  }

  function legendYears(c, v, t0, t1) {
    if (t1 - t0 < 864e5) return;
    const w = 150, x = v.w - w - 10, y = 26;
    for (let i = 0; i < w; i++) { c.fillStyle = yearColor(t0 + (t1 - t0) * i / w, t0, t1); c.fillRect(x + i, y, 1, 6); }
    c.fillStyle = '#8a96b8'; c.font = '10px system-ui'; c.textAlign = 'left'; c.fillText(fmtDate(t0).slice(0, t1 - t0 > 400 * 864e5 ? 4 : 10), x, y + 17);
    c.textAlign = 'right'; c.fillText(fmtDate(t1).slice(0, t1 - t0 > 400 * 864e5 ? 4 : 10), x + w, y + 17);
  }

  // ---- step 4 ----
  function drawRate() {
    const v = views.rate;
    if (!v) return;
    const c = v.begin('#0a0f1d');
    const rs = rates(s.rows);
    if (!rs.length) { v.message('Needs two positions of one visit at least 10 minutes apart'); $('#l-rate-text').innerHTML = ''; return; }
    const pad = 30, lo = Math.log10(0.003), hi = Math.log10(60);
    const x = r => pad + (Math.log10(r) - lo) / (hi - lo) * (v.w - 2 * pad);
    const y = v.h * 0.58;
    // background: what a circular orbit at opposition would do
    const marks = [[1.2, 'Earth-crossing zone'], [2.7, 'main belt'], [5.2, 'Jupiter'], [9.5, 'Saturn'], [30, 'Neptune'], [45, 'Kuiper belt']];
    c.fillStyle = 'rgba(255,107,107,0.12)'; c.fillRect(x(MAX_OPP_RATE), y - 26, v.w - pad - x(MAX_OPP_RATE), 40);
    c.strokeStyle = '#2a3557'; c.beginPath(); c.moveTo(pad, y); c.lineTo(v.w - pad, y); c.stroke();
    c.font = '10.5px system-ui'; c.textAlign = 'center';
    marks.forEach(([r, name], i) => {
      const xx = x(rateAtOpposition(r));
      c.fillStyle = '#8a96b8'; c.fillRect(xx, y - 3, 1, 6);
      c.fillText(name, xx, y + (i % 2 ? 30 : 18));
    });
    c.fillStyle = 'rgba(255,140,140,0.8)'; c.textAlign = 'left'; c.fillText('too fast for any orbit beyond Earth', x(MAX_OPP_RATE) + 4, y - 30);
    c.fillStyle = '#8a96b8'; c.textAlign = 'left'; c.fillText('slow (far)', pad, v.h - 6); c.textAlign = 'right'; c.fillText('fast (near)', v.w - pad, v.h - 6);
    // planet reference for moons
    if (s.host) {
      for (const r of rs) {
        const a = planetAt(s.host.name, r.t), b = planetAt(s.host.name, r.t + 864e5);
        c.strokeStyle = 'rgba(255,255,255,0.6)'; c.beginPath(); c.arc(x(Math.max(sepDeg(a, b), 0.0031)), y, 7, 0, 7); c.stroke();
      }
    }
    const t0 = s.rows[0].t, t1 = s.rows[s.rows.length - 1].t;
    rs.forEach(r => {
      c.fillStyle = yearColor(r.t, t0, t1);
      c.beginPath(); c.arc(x(Math.min(Math.max(r.rate, 0.0031), 59)), y, 4, 0, 7); c.fill();
    });

    const fast = rs.reduce((a, b) => (b.rate > a.rate ? b : a));
    const slow = rs.reduce((a, b) => (b.rate < a.rate ? b : a));
    const best = rs.reduce((a, b) => (b.elong > a.elong ? b : a)); // nearest to opposition
    const r = distanceFromRate(best.rate);
    let say = `Each dot is one visit: the distance moved between its first and last position, divided by the time. Rates run from ${fmtRate(slow.rate)} to ${fmtRate(fast.rate)}. `;
    say += 'The scale shows how fast something on a circular orbit moves when it is opposite the Sun. Near opposition, Earth\'s own motion is what we mostly see, so closer objects sweep past faster, like trees beside a road. ';
    if (r === null) {
      say += `On ${fmtDate(best.t)} it moved at ${fmtRate(best.rate)}, which no object beyond Earth can do at opposition. <b>It was close to Earth.</b>`;
      if (fast.rate > 5) say += ` At its fastest it crossed ${fmtRate(fast.rate)}: several Moon widths an hour. Only something a few lunar distances away moves like that, and its position then depends on where on Earth you stand (parallax).`;
    } else {
      const zone = zoneFor(r);
      say += `The visit closest to opposition (${fmtDate(best.t)}, ${best.elong.toFixed(0)}° from the Sun) gives about <b>${r.toFixed(r < 10 ? 1 : 0)} au</b> from the Sun${zone ? `: <b>${esc(zone)}</b>` : ''}.`;
      if (best.elong < 150) say += ' That visit is far from opposition, so take the number loosely: away from opposition objects slow down and stop before they turn.';
    }
    if (s.host) say += ` White rings: ${s.host.name}'s own rate at the same times. The moon keeps pace with its planet.`;
    $('#l-rate-text').innerHTML = say;
  }

  pick(s.key);
}
