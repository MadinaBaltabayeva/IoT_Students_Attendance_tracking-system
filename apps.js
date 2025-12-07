// app.js (module)
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";
import { getDatabase, ref, onValue, get, child } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-database.js";

  const firebaseConfig = {
    apiKey: "AIzaSyBSYQtCXzfocgm8YC9et2eudYWVn-f1vhQ",
    authDomain: "attendancesystem-7fc20.firebaseapp.com",
    databaseURL: "https://attendancesystem-7fc20-default-rtdb.firebaseio.com",
    projectId: "attendancesystem-7fc20",
    storageBucket: "attendancesystem-7fc20.firebasestorage.app",
    messagingSenderId: "560514149110",
    appId: "1:560514149110:web:c2792e101f973928bb5ad7"
  };
const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
const attendanceRef = ref(db, 'attendance');

// utility: convert unix ts to date string and time string
function tsToDateTime(ts) {
  const d = new Date(ts * 1000);
  const date = d.toISOString().slice(0,10); // YYYY-MM-DD
  const time = d.toTimeString().split(' ')[0]; // HH:MM:SS
  return { date, time };
}

// Chart setup
const ctx = document.getElementById('attChart').getContext('2d');
let attChart = new Chart(ctx, {
  type: 'bar',
  data: { labels: [], datasets: [{ label: 'Visits', data: [] }] },
  options: { responsive: true, scales: { x: { title: { display: true, text: 'Date' } }, y: { beginAtZero:true } } }
});

const tableBody = document.querySelector('#recordsTable tbody');

function updateChartFromCounts(counts) {
  const labels = Object.keys(counts).sort();
  const data = labels.map(l => counts[l]);
  attChart.data.labels = labels;
  attChart.data.datasets[0].data = data;
  attChart.update();
}

// Build attendance counts per date and list of recent records
onValue(attendanceRef, snapshot => {
  const val = snapshot.val();
  if (!val) {
    tableBody.innerHTML = '<tr><td colspan="5">No records</td></tr>';
    updateChartFromCounts({});
    return;
  }
  // val is object of pushes
  const rows = [];
  const counts = {};
  for (const key in val) {
    const rec = val[key];
    // rec: { uid, name, role, ts, date }
    const ts = rec.ts || 0;
    const { date, time } = tsToDateTime(ts);
    // accumulate
    counts[date] = (counts[date] || 0) + 1;
    rows.push({ date, time, name: rec.name || '', uid: rec.uid || '', role: rec.role || '' , ts });
  }
  // sort rows descending by ts
  rows.sort((a,b) => b.ts - a.ts);

  // update table (show last 50)
  const last = rows.slice(0,50);
  tableBody.innerHTML = last.map(r => `<tr><td>${r.date}</td><td>${r.time}</td><td>${r.name}</td><td>${r.uid}</td><td>${r.role}</td></tr>`).join('');

  // update chart
  updateChartFromCounts(counts);
});
