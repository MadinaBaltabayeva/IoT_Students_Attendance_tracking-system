// app.js (module) — Attendance + Sensors dashboard (fixed: category x-axis HH:MM)
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";
import { getDatabase, ref, onValue, query, limitToLast } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-database.js";

/* ====== ВАШ firebaseConfig (не менял) ====== */
const firebaseConfig = {
  apiKey: "AIzaSyBSYQtCXzfocgm8YC9et2eudYWVn-f1vhQ",
  authDomain: "attendancesystem-7fc20.firebaseapp.com",
  databaseURL: "https://attendancesystem-7fc20-default-rtdb.firebaseio.com",
  projectId: "attendancesystem-7fc20",
  storageBucket: "attendancesystem-7fc20.firebasestorage.app",
  messagingSenderId: "560514149110",
  appId: "1:560514149110:web:c2792e101f973928bb5ad7"
};
/* ============================================== */

console.log('app.js loaded');
console.log('firebaseConfig.databaseURL =', firebaseConfig.databaseURL);

let app, db;
try {
  app = initializeApp(firebaseConfig);
  db = getDatabase(app);
  console.log('Firebase initialized OK');
} catch (e) {
  console.error('Firebase init error', e);
}

// defensive DOM refs (check existence)
function getEl(id) {
  const el = document.getElementById(id);
  if (!el) console.warn(`Missing element: #${id}`);
  return el;
}

const roleCanvas = getEl('roleChart');
const legendList = getEl('legendList');

const qInput = getEl('q');
const roleFilter = getEl('roleFilter');
const dateFrom = getEl('dateFrom');
const dateTo = getEl('dateTo');
const clearBtn = getEl('clearFilters');
const exportBtn = getEl('exportCsv');
const tblBody = document.querySelector('#tbl tbody');
const recordsCount = getEl('recordsCount');

const prevBtn = getEl('prevPage');
const nextBtn = getEl('nextPage');
const pageInfo = getEl('pageInfo');
const pageSizeSelect = getEl('pageSize');

if (!roleCanvas) {
  console.error('Required canvas #roleChart not found — aborting chart init');
}

// safe getContext
function safeCtx(el) {
  try {
    return el ? el.getContext('2d') : null;
  } catch (e) {
    console.error('getContext error for element', el, e);
    return null;
  }
}

const roleCtx = safeCtx(roleCanvas);
const tempCtx = safeCtx(getEl('tempChart'));
const humCtx = safeCtx(getEl('humChart'));
const mq2Ctx = safeCtx(getEl('mq2Gauge'));

// small helper to avoid crashes if pageSizeSelect missing
let pageSize = 25;
if (pageSizeSelect && pageSizeSelect.value) pageSize = parseInt(pageSizeSelect.value);

// state
let allRecords = [];
let filtered = [];
let sortKey = 'ts';
let sortDir = -1;
let page = 1;

const palette = { deep:'#1E40AF', blue:'#2563EB', teal:'#06B6D4', sky:'#60A5FA', pale:'#BFDBFE' };

/* ====== Charts initialization with try/catch ====== */
let roleChart = null;
try {
  if (roleCtx) {
    roleChart = new Chart(roleCtx, {
      type: 'doughnut',
      data: { labels:['student','admin','other'], datasets:[{ data:[0,0,0], backgroundColor:[palette.deep,palette.blue,palette.teal], borderColor:'#fff', borderWidth:2 }] },
      options: { cutout:'60%', plugins:{legend:{display:false}, tooltip:{callbacks:{label:ctx=>{const val=ctx.raw; const total=ctx.dataset.data.reduce((a,b)=>a+b,0)||1; return `${ctx.label}: ${val} (${((val/total)*100).toFixed(1)}%)`;}}}}, animation:{duration:700} }
    });
    console.log('roleChart created');
  }
} catch (e) { console.error('roleChart init error', e); }

// ---- makeTimeSeries: use category x-axis (labels: "HH:MM") ----
function makeTimeSeries(ctx, label, color) {
  if (!ctx) return null;
  try {
    return new Chart(ctx, {
      type: 'line',
      data: { labels: [], datasets: [{ label, data: [], borderColor: color, backgroundColor: color + '33', tension:0.25, pointRadius:2, fill:true }] },
      options: {
        responsive:true,
        plugins:{legend:{display:false}},
        scales: {
          x: { type: 'category', ticks: { maxRotation: 0, autoSkip: true } },
          y: { beginAtZero:false, grace:'10%' }
        },
        interaction: { intersect:false, mode:'index' }
      }
    });
  } catch (e) {
    console.error('makeTimeSeries error', e);
    return null;
  }
}

const tempChart = makeTimeSeries(tempCtx, 'Temperature (°C)', palette.blue);
const humChart = makeTimeSeries(humCtx, 'Humidity (%)', palette.teal);

let mq2Gauge = null;
try {
  if (mq2Ctx) {
    mq2Gauge = new Chart(mq2Ctx, {
      type:'doughnut',
      data: { labels:['value','rest'], datasets:[{ data:[0,100], backgroundColor:[palette.deep,'#e6eefc'], borderWidth:0 }] },
      options: { cutout:'80%', plugins:{legend:{display:false}, tooltip:{enabled:false}} }
    });
  }
} catch (e) { console.error('mq2Gauge init error', e); }

function setMQ2Label(val) {
  const label = getEl('mq2Label');
  if (!label) return;
  let status = 'Normal', color = '#10b981';
  if (val > 300) { status = 'Danger'; color = '#ef4444'; }
  else if (val > 180) { status = 'Warning'; color = '#f59e0b'; }
  label.innerHTML = `MQ-2: ${val} — <span style="color:${color};font-weight:600">${status}</span>`;
}

/* ---------- helpers ---------- */
function normalizeRole(r) {
  if (!r) return 'other';
  const rr = String(r).toLowerCase();
  if (rr.includes('student')) return 'student';
  if (rr.includes('admin')) return 'admin';
  return 'other';
}

// NEW: normalizeTs converts incoming ts (ms or s, string or number) to seconds (integer)
function normalizeTs(raw) {
  if (raw === null || raw === undefined) return 0;
  // if object (unexpected), try to extract numeric
  if (typeof raw === 'object') {
    // e.g. sometimes we might see {"sv":"timestamp"} or similar; return 0
    try {
      if (raw['.sv']) return 0;
    } catch (e) {}
    return 0;
  }
  const n = Number(raw);
  if (isNaN(n)) return 0;
  // heuristics:
  // if > 1e12 -> milliseconds (ms) -> convert to seconds
  if (n > 1e12) return Math.floor(n / 1000);
  // if between 1e9 and 1e12, likely milliseconds or seconds; treat >1e10 as ms
  if (n > 1e10) return Math.floor(n / 1000);
  // else treat as seconds
  return Math.floor(n);
}

function tsToDateTime(tsSec) {
  // tsSec is seconds (integer)
  if (!tsSec || tsSec === 0) return { date:'—', time:'—' };
  const d = new Date(tsSec * 1000);
  const date = d.toISOString().slice(0,10);
  const time = d.toTimeString().split(' ')[0];
  return { date, time };
}

function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]); }

// format HH:MM given seconds
function formatHHMM(tsSec) {
  const d = new Date(tsSec * 1000);
  const hh = String(d.getHours()).padStart(2,'0');
  const mm = String(d.getMinutes()).padStart(2,'0');
  return `${hh}:${mm}`;
}

/* ---------- UI: filters, pagination, export (keeps your existing logic) ---------- */
function applyFilters() {
  if (!qInput) return;
  const q = qInput.value.trim().toLowerCase();
  const role = roleFilter ? roleFilter.value : 'all';
  const df = dateFrom ? dateFrom.value : null;
  const dt = dateTo ? dateTo.value : null;
  filtered = allRecords.filter(rec => {
    if (q && !(rec.name.toLowerCase().includes(q) || rec.uid.toLowerCase().includes(q))) return false;
    if (role !== 'all' && rec.role !== role) return false;
    if (df && rec.date < df) return false;
    if (dt && rec.date > dt) return false;
    return true;
  });
  filtered.sort((a,b) => {
    let va = a[sortKey], vb = b[sortKey];
    if (sortKey === 'date' || sortKey === 'time') { va = a.ts; vb = b.ts; }
    if (va < vb) return -1 * sortDir;
    if (va > vb) return 1 * sortDir;
    return 0;
  });
  page = 1;
  renderPage();
}

function renderPage() {
  if (!tblBody) return;
  const total = filtered.length;
  if (pageSizeSelect && pageSizeSelect.value) pageSize = parseInt(pageSizeSelect.value) || pageSize;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (page > totalPages) page = totalPages;
  const start = (page -1) * pageSize;
  const end = Math.min(total, start + pageSize);
  const slice = filtered.slice(start, end);
  tblBody.innerHTML = slice.map(r => `<tr><td>${r.date}</td><td>${r.time}</td><td>${escapeHtml(r.name)}</td><td>${r.uid}</td><td>${r.role}</td></tr>`).join('');
  if (pageInfo) pageInfo.innerText = `${page} / ${totalPages} (${total} записей)`;
  if (recordsCount) recordsCount.innerText = `Загружено: ${allRecords.length}`;
}

/* attach UI handlers defensively */
try {
  document.querySelectorAll('#tbl thead th').forEach(th => {
    th.addEventListener('click', () => {
      const key = th.dataset.key || 'ts';
      sortKey = (key === 'date' || key === 'time') ? 'ts' : key;
      sortDir = (sortKey === key) ? -sortDir : -1;
      document.querySelectorAll('#tbl thead th .sort').forEach(s=>s.textContent='');
      th.querySelector('.sort').textContent = sortDir === -1 ? '↓' : '↑';
      applyFilters();
    });
  });
} catch (e) { console.warn('table header attach error', e); }

if (prevBtn) prevBtn.addEventListener('click', ()=>{ if(page>1){ page--; renderPage(); }});
if (nextBtn) nextBtn.addEventListener('click', ()=>{ const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize)); if(page < totalPages){ page++; renderPage(); }});
if (pageSizeSelect) pageSizeSelect.addEventListener('change', ()=>{ page = 1; applyFilters(); });
[qInput, roleFilter, dateFrom, dateTo].forEach(el => { if (el) el.addEventListener('input', debounce(()=>applyFilters(),200)); });
if (clearBtn) clearBtn.addEventListener('click', ()=>{ if (qInput) qInput.value=''; if (roleFilter) roleFilter.value='all'; if (dateFrom) dateFrom.value=''; if (dateTo) dateTo.value=''; applyFilters(); });
if (exportBtn) exportBtn.addEventListener('click', ()=>{ const csv = buildCSV(filtered); downloadCSV(csv, `attendance_${(new Date()).toISOString().slice(0,10)}.csv`); });

function buildCSV(rows){ const header=['date','time','name','uid','role']; const lines=[header.join(',')]; for(const r of rows) lines.push([r.date,r.time,`"${r.name.replace(/"/g,'""')}"`,r.uid,r.role].join(',')); return lines.join('\n'); }
function downloadCSV(text, filename){ const blob = new Blob([text], {type:'text/csv;charset=utf-8;'}); const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = filename; document.body.appendChild(link); link.click(); link.remove(); }
function debounce(fn, ms=300){ let t; return (...a)=>{ clearTimeout(t); t = setTimeout(()=>fn(...a), ms); }; }

/* ---------- Real-time data import (with logging & error handling) ---------- */
console.log('Setting up Realtime listeners...');
importDataRealtime();

function importDataRealtime() {
  if (!db) { console.error('No database instance available'); return; }

  const attRef = ref(db, 'attendance');
  const usersRef = ref(db, 'users');

  let usersMap = {};

  try {
    onValue(usersRef, snap => {
      try {
        usersMap = snap.val() || {};
        console.log('users snapshot keys:', Object.keys(usersMap || {}).length);
        if (allRecords.length > 0) {
          allRecords = allRecords.map(r => {
            if ((!r.name || r.name === '—') && usersMap[r.uid] && usersMap[r.uid].name) r.name = usersMap[r.uid].name;
            if ((!r.role || r.role === 'unknown') && usersMap[r.uid] && usersMap[r.uid].role) r.role = usersMap[r.uid].role;
            return r;
          });
          applyFilters();
        }
      } catch (e) { console.error('users onValue handler error', e); }
    }, err => { console.error('users onValue error', err); });
  } catch (e) { console.error('users listener attach error', e); }

  // attendance listener
  try {
    onValue(attRef, snap => {
      try {
        const val = snap.val() || {};
        console.log('attendance snapshot size:', Object.keys(val || {}).length);
        const out = [];
        const counts = { student:0, admin:0, other:0 };
        for (const k in val) {
          const rec = val[k];
          // robust ts handling: normalize to seconds
          const ts = normalizeTs(rec.ts);
          const dt = tsToDateTime(ts);
          let name = rec.name || (usersMap[rec.uid] && usersMap[rec.uid].name) || '—';
          let role = rec.role || (usersMap[rec.uid] && usersMap[rec.uid].role) || (rec.role ? rec.role : 'unknown');
          role = normalizeRole(role);
          out.push({ date: dt.date, time: dt.time, name, uid: rec.uid, role, ts });
          counts[role] = (counts[role] || 0) + 1;
        }
        out.sort((a,b)=> b.ts - a.ts);
        allRecords = out;
        // update role chart
        if (roleChart) {
          const dataArr = [counts.student||0, counts.admin||0, counts.other||0];
          roleChart.data.datasets[0].data = dataArr;
          roleChart.update();
          renderLegend(['student','admin','other'], dataArr, [palette.deep, palette.blue, palette.teal]);
        }
        applyFilters();
      } catch (e) { console.error('attendance onValue handler error', e); if (recordsCount) recordsCount.innerText = 'Ошибка чтения'; }
    }, err => { console.error('attendance onValue error', err); if (recordsCount) recordsCount.innerText = 'Ошибка чтения'; });
  } catch (e) { console.error('attendance listener attach error', e); }

  // sensors: current (live updates)
  try {
    const curRef = ref(db, 'sensors/current');
    onValue(curRef, snap => {
      try {
        const cur = snap.val();
        if (!cur) return;
        const ts = normalizeTs(cur.ts) || Math.floor(Date.now() / 1000);
        const hhmm = formatHHMM(ts);

        // TEMPERATURE — если истории нет, добавляем первую точку вручную
        if (cur.temperature !== undefined && tempChart) {
          const t = parseFloat(cur.temperature);
          const hasTempHistory = tempChart.data && Array.isArray(tempChart.data.labels) && tempChart.data.labels.length > 0;
          if (!hasTempHistory) {
            tempChart.data.labels = [hhmm];
            tempChart.data.datasets[0].data = [t];
            tempChart.update();
          } else {
            pushPoint(tempChart, ts, t);
          }
        }

        // HUMIDITY — если истории нет, добавляем первую точку вручную
        if (cur.humidity !== undefined && humChart) {
          const h = parseFloat(cur.humidity);
          const hasHumHistory = humChart.data && Array.isArray(humChart.data.labels) && humChart.data.labels.length > 0;
          if (!hasHumHistory) {
            humChart.data.labels = [hhmm];
            humChart.data.datasets[0].data = [h];
            humChart.update();
          } else {
            pushPoint(humChart, ts, h);
          }
        }

        // MQ2 (у тебя уже работает)
        if (cur.mq2 !== undefined && mq2Gauge) {
          const v = parseFloat(cur.mq2);
          const total = Math.max(1, v + 100);
          mq2Gauge.data.datasets[0].data = [v, total - v];
          mq2Gauge.update();
          setMQ2Label(v);
        }
      } catch (e) { console.error('sensors current handler error', e); }
    }, err => { console.error('sensors current listener error', err); });
  } catch (e) { console.error('sensors current attach error', e); }

  // sensors history — last N points
  try {
    const N = 200;
    const tempQ = query(ref(db, 'sensors_log/temperature'), limitToLast(N));
    const humQ  = query(ref(db, 'sensors_log/humidity'), limitToLast(N));
    const mq2Q  = query(ref(db, 'sensors_log/mq2'), limitToLast(N));

    onValue(tempQ, snap => {
      try {
        const v = snap.val() || {};
        const arr = Object.values(v || {}).map(o=>({ts: normalizeTs(o.ts), v:o.value})).sort((a,b)=>a.ts - b.ts);
        if (tempChart) {
          tempChart.data.labels = arr.map(x => formatHHMM(x.ts));
          tempChart.data.datasets[0].data = arr.map(x => x.v);
          tempChart.update();
        }
      } catch (e) { console.error('tempQ handler error', e); }
    });

    onValue(humQ, snap => {
      try {
        const v = snap.val() || {};
        const arr = Object.values(v || {}).map(o=>({ts: normalizeTs(o.ts), v:o.value})).sort((a,b)=>a.ts - b.ts);
        if (humChart) {
          humChart.data.labels = arr.map(x => formatHHMM(x.ts));
          humChart.data.datasets[0].data = arr.map(x => x.v);
          humChart.update();
        }
      } catch (e) { console.error('humQ handler error', e); }
    });

    onValue(mq2Q, snap => {
      try {
        const v = snap.val() || {};
        const arr = Object.values(v || {}).map(o=>({ts: normalizeTs(o.ts), v:o.value})).sort((a,b)=>a.ts - b.ts);
        if (arr.length && mq2Gauge) {
          const last = arr[arr.length-1].v;
          const total = Math.max(1, last + 100);
          mq2Gauge.data.datasets[0].data = [last, total - last];
          mq2Gauge.update();
          setMQ2Label(last);
        }
      } catch (e) { console.error('mq2Q handler error', e); }
    });
  } catch (e) { console.error('sensors history attach error', e); }
}

/* ---------- legend render ---------- */
function renderLegend(labels,data,colors){
  if (!legendList) return;
  legendList.innerHTML = '';
  const total = data.reduce((a,b)=>a+b,0);
  labels.forEach((lab,i)=>{
    const li = document.createElement('li'); li.className='legend-item';
    const sw = document.createElement('div'); sw.className='swatch'; sw.style.background = colors[i];
    const meta = document.createElement('div'); meta.className='meta';
    const label = document.createElement('div'); label.className='label'; label.textContent = lab.charAt(0).toUpperCase()+lab.slice(1);
    const sub = document.createElement('div'); sub.className='sub'; const val = data[i]||0; sub.textContent = `${val} записей • ${total?((val/total)*100).toFixed(1)+'%':'0%'}`;
    meta.appendChild(label); meta.appendChild(sub);
    li.appendChild(sw); li.appendChild(meta);
    legendList.appendChild(li);
  });
}

/* ---------- small helper pushPoint ---------- */
function pushPoint(chart, tsSec, val, maxPoints=200) {
  if (!chart) return;
  try {
    const label = formatHHMM(tsSec);
    chart.data.labels.push(label);
    chart.data.datasets[0].data.push(val);
    if (chart.data.labels.length > maxPoints) { chart.data.labels.shift(); chart.data.datasets[0].data.shift(); }
    chart.update('none');
  } catch (e) { console.error('pushPoint error', e); }
}
