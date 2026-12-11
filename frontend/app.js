// ─── CONFIG ────────────────────────────────────────────────
const API_BASE = 'https://rent-flow-backend.onrender.com/api';

const PERIODS = ['lastMonth', 'thisMonth', 'lastQuarter', 'thisQuarter', 'lastYear', 'thisYear'];

// Navy, green, and slate — matched to the LevelUp launch palette.
const CHART_COLORS = [
  '#0E182C',
  '#22C55E',
  '#1E4E8C',
  '#64748B',
  '#86EFAC',
  '#94A3B8',
  '#334E6F',
  '#166534'
];

const CHART_FONT = { family: "'DM Sans', sans-serif", size: 12 };
const TICK_COLOR = '#5c6b80';
const GRID_COLOR = '#e6ecf2';

// ─── CHART INSTANCES ───────────────────────────────────────
let productChart = null;
let typeChart = null;
let productChartData = null;
let typeChartData = null;
let chartMode = null;
let loadToken = 0;

if (window.Chart) {
  Chart.defaults.font.family = "'DM Sans', sans-serif";
  Chart.defaults.color = TICK_COLOR;
  Chart.defaults.animation = false;
}

// ─── FORMAT HELPERS ────────────────────────────────────────
function formatCurrency(num) {
  return '$' + parseFloat(num || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function transactionLabel(count) {
  const n = Number(count) || 0;
  return `${n} transaction${n === 1 ? '' : 's'}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusKey(status) {
  const key = String(status || 'pending').toLowerCase();
  if (key === 'completed' || key === 'pending' || key === 'refunded') return key;
  return 'pending';
}

function isCompact() {
  return window.innerWidth < 760;
}

// ─── FETCH WITH ERROR HANDLING & RETRY ─────────────────────
async function apiFetch(endpoint, retries = 2) {
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(API_BASE + endpoint);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      console.error(`API Error [${endpoint}] attempt ${i + 1}:`, err.message);
      if (i < retries) {
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }
  return null;
}

// Period windows mirror backend/routes/stats.js getPeriodDates.
// The overview API returns dollar totals for these windows but not counts,
// so counts are derived here from the same Completed transactions.
function periodBounds(period, now, utc) {
  const y = utc ? now.getUTCFullYear() : now.getFullYear();
  const m = utc ? now.getUTCMonth() : now.getMonth();
  const make = (year, month, day, h, min, s) => utc
    ? new Date(Date.UTC(year, month, day, h, min, s))
    : new Date(year, month, day, h, min, s);

  switch (period) {
    case 'thisMonth':
      return { start: make(y, m, 1, 0, 0, 0), end: make(y, m + 1, 0, 23, 59, 59) };
    case 'lastMonth':
      return { start: make(y, m - 1, 1, 0, 0, 0), end: make(y, m, 0, 23, 59, 59) };
    case 'thisQuarter': {
      const q = Math.floor(m / 3);
      return { start: make(y, q * 3, 1, 0, 0, 0), end: make(y, q * 3 + 3, 0, 23, 59, 59) };
    }
    case 'lastQuarter': {
      const lq = Math.floor(m / 3) - 1;
      const lqYear = lq < 0 ? y - 1 : y;
      const lqAdj = lq < 0 ? 3 : lq;
      return { start: make(lqYear, lqAdj * 3, 1, 0, 0, 0), end: make(lqYear, lqAdj * 3 + 3, 0, 23, 59, 59) };
    }
    case 'thisYear':
      return { start: make(y, 0, 1, 0, 0, 0), end: make(y, 11, 31, 23, 59, 59) };
    case 'lastYear':
      return { start: make(y - 1, 0, 1, 0, 0, 0), end: make(y - 1, 11, 31, 23, 59, 59) };
    default:
      return { start: new Date(0), end: now };
  }
}

function summarizePeriod(transactions, period, utc, now) {
  const { start, end } = periodBounds(period, now, utc);
  let count = 0;
  let total = 0;
  for (const tx of transactions) {
    if (tx.status !== 'Completed') continue;
    const when = new Date(tx.date);
    if (Number.isNaN(when.getTime()) || when < start || when > end) continue;
    count += 1;
    total += Number(tx.amount) || 0;
  }
  return { count, total };
}

function countMatchingTotal(transactions, period, apiTotal) {
  const now = new Date();
  const local = summarizePeriod(transactions, period, false, now);
  const utc = summarizePeriod(transactions, period, true, now);
  const target = Number(apiTotal) || 0;
  const localDiff = Math.abs(local.total - target);
  const utcDiff = Math.abs(utc.total - target);
  const localOk = localDiff <= 0.05;
  const utcOk = utcDiff <= 0.05;

  if (utcOk && !localOk) return { count: utc.count, matched: true };
  if (localOk && !utcOk) return { count: local.count, matched: true };
  if (localOk && utcOk) return { count: utc.count, matched: true };

  const closer = localDiff <= utcDiff ? local : utc;
  console.warn(`Period ${period} transaction sum does not match the API total`, {
    apiTotal: target,
    local,
    utc
  });
  return { count: closer.count, matched: false };
}

async function fetchAllTransactions() {
  const limit = 100;
  const all = [];
  for (let page = 1; page <= 20; page += 1) {
    const result = await apiFetch(`/transactions?limit=${limit}&page=${page}`);
    if (!result || !result.success || !Array.isArray(result.data)) return null;
    all.push(...result.data);
    const pages = result.pagination && result.pagination.pages ? result.pagination.pages : 1;
    if (page >= pages) return all;
  }
  return all;
}

function setPeriodCount(period, text) {
  const el = document.getElementById(period + 'Count');
  if (el) el.textContent = text;
}

async function loadPeriodCounts(apiData) {
  const transactions = await fetchAllTransactions();
  if (!transactions) {
    PERIODS.forEach(period => setPeriodCount(period, '—'));
    return;
  }

  PERIODS.forEach(period => {
    const { count, matched } = countMatchingTotal(transactions, period, apiData[period]);
    setPeriodCount(period, matched ? transactionLabel(count) : '—');
  });
}

// ─── LOAD DASHBOARD STATS ──────────────────────────────────
async function loadStats(startDate = '', endDate = '') {
  let url = '/stats/overview';
  if (startDate && endDate) url += `?startDate=${startDate}&endDate=${endDate}`;

  const result = await apiFetch(url);
  if (!result || !result.success) return;

  const d = result.data;

  document.getElementById('overallRevenue').textContent = formatCurrency(d.overallRevenue);
  document.getElementById('overallCount').textContent = `across ${transactionLabel(d.totalTransactions)}`;
  document.getElementById('totalTransactions').textContent = d.totalTransactions;
  document.getElementById('avgPerTransaction').textContent = formatCurrency(d.avgPerTransaction);
  document.getElementById('lastMonth').textContent = formatCurrency(d.lastMonth);
  document.getElementById('thisMonth').textContent = formatCurrency(d.thisMonth);
  document.getElementById('lastQuarter').textContent = formatCurrency(d.lastQuarter);
  document.getElementById('thisQuarter').textContent = formatCurrency(d.thisQuarter);
  document.getElementById('lastYear').textContent = formatCurrency(d.lastYear);
  document.getElementById('thisYear').textContent = formatCurrency(d.thisYear);

  if (d.lastTransactionDate) {
    document.getElementById('lastTransaction').textContent =
      `Last transaction ${formatDate(d.lastTransactionDate)}`;
  } else {
    document.getElementById('lastTransaction').textContent = 'No transactions yet';
  }

  // Period dollars ignore the date picker (same as the API). Counts use that same window.
  await loadPeriodCounts(d);
}

// ─── CHARTS ────────────────────────────────────────────────
function wrapLabel(label, max) {
  const text = String(label || 'Unknown');
  if (text.length <= max) return text;
  const words = text.split(' ');
  const lines = [];
  let line = '';
  words.forEach(word => {
    const next = line ? `${line} ${word}` : word;
    if (next.length > max && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  });
  if (line) lines.push(line);
  return lines.length > 1 ? lines : text;
}

function chartTooltip() {
  return {
    backgroundColor: '#0E182C',
    titleFont: { family: "'DM Sans', sans-serif", size: 13 },
    bodyFont: { family: "'DM Sans', sans-serif", size: 13 },
    padding: 10,
    cornerRadius: 8,
    callbacks: {
      label: ctx => ' $' + Number(ctx.raw || 0).toFixed(2)
    }
  };
}

function renderProductChart() {
  if (!productChartData) return;
  const labels = productChartData.labels;
  const amounts = productChartData.amounts;
  const compact = isCompact();
  const wrap = document.getElementById('productChartWrap');
  wrap.style.height = compact ? Math.max(280, labels.length * 52 + 36) + 'px' : '320px';

  if (productChart) productChart.destroy();

  const ctx = document.getElementById('productChart').getContext('2d');
  productChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Revenue ($)',
        data: amounts,
        backgroundColor: labels.map((_, i) => CHART_COLORS[i % CHART_COLORS.length]),
        borderRadius: 6,
        borderSkipped: false,
        maxBarThickness: compact ? 22 : 48
      }]
    },
    options: {
      indexAxis: compact ? 'y' : 'x',
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8, right: 8, bottom: compact ? 4 : 8, left: 0 } },
      plugins: {
        legend: { display: false },
        tooltip: chartTooltip()
      },
      scales: compact ? {
        x: {
          ticks: { color: TICK_COLOR, font: CHART_FONT, callback: v => '$' + v },
          grid: { color: GRID_COLOR },
          border: { color: GRID_COLOR }
        },
        y: {
          ticks: {
            color: TICK_COLOR,
            font: CHART_FONT,
            autoSkip: false,
            callback(value) { return wrapLabel(this.getLabelForValue(value), 22); }
          },
          grid: { display: false },
          border: { display: false }
        }
      } : {
        x: {
          ticks: {
            color: TICK_COLOR,
            font: CHART_FONT,
            maxRotation: 0,
            autoSkip: false,
            callback(value) { return wrapLabel(this.getLabelForValue(value), 14); }
          },
          grid: { display: false },
          border: { color: GRID_COLOR }
        },
        y: {
          ticks: { color: TICK_COLOR, font: CHART_FONT, callback: v => '$' + v },
          grid: { color: GRID_COLOR },
          border: { display: false }
        }
      }
    }
  });
}

function renderTypeChart() {
  if (!typeChartData) return;
  const compact = isCompact();
  const wrap = document.getElementById('typeChartWrap');
  wrap.style.height = compact ? '340px' : '320px';

  if (typeChart) typeChart.destroy();

  const ctx = document.getElementById('typeChart').getContext('2d');
  typeChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: typeChartData.labels,
      datasets: [{
        data: typeChartData.amounts,
        backgroundColor: typeChartData.labels.map((_, i) => CHART_COLORS[i % CHART_COLORS.length]),
        borderColor: '#ffffff',
        borderWidth: 2,
        hoverOffset: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8, bottom: 8 } },
      plugins: {
        legend: {
          position: compact ? 'bottom' : 'right',
          labels: {
            color: TICK_COLOR,
            font: CHART_FONT,
            padding: 14,
            boxWidth: 12,
            boxHeight: 12,
            usePointStyle: true
          }
        },
        tooltip: chartTooltip()
      }
    }
  });
}

function renderCharts() {
  chartMode = isCompact() ? 'compact' : 'wide';
  renderProductChart();
  renderTypeChart();
}

async function loadProductChart(startDate = '', endDate = '') {
  let url = '/stats/by-product';
  if (startDate && endDate) url += `?startDate=${startDate}&endDate=${endDate}`;

  const result = await apiFetch(url);
  if (!result || !result.success) return;

  productChartData = {
    labels: result.data.map(r => r._id || 'Unknown'),
    amounts: result.data.map(r => r.totalAmount)
  };
  renderProductChart();
}

async function loadTypeChart(startDate = '', endDate = '') {
  let url = '/stats/by-type';
  if (startDate && endDate) url += `?startDate=${startDate}&endDate=${endDate}`;

  const result = await apiFetch(url);
  if (!result || !result.success) return;

  typeChartData = {
    labels: result.data.map(r => r._id || 'Unknown'),
    amounts: result.data.map(r => r.totalAmount)
  };
  renderTypeChart();
}

// ─── LOAD TRANSACTIONS TABLE ───────────────────────────────
function renderTransactions(rows) {
  const tbody = document.getElementById('txTableBody');
  const cards = document.getElementById('txCards');

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-row">No transactions found</td></tr>';
    cards.innerHTML = '<p class="empty-row">No transactions found</p>';
    return;
  }

  tbody.innerHTML = rows.map(tx => {
    const status = statusKey(tx.status);
    return `
      <tr>
        <td>${escapeHtml(formatDate(tx.date))}</td>
        <td>${escapeHtml(tx.customer || '—')}</td>
        <td>${escapeHtml(tx.product || '—')}</td>
        <td>${escapeHtml(tx.type || '—')}</td>
        <td class="tx-amount">${escapeHtml(formatCurrency(tx.amount))}</td>
        <td><span class="badge badge-${status}">${escapeHtml(tx.status || '—')}</span></td>
      </tr>
    `;
  }).join('');

  cards.innerHTML = rows.map(tx => {
    const status = statusKey(tx.status);
    return `
      <article class="tx-card">
        <div class="tx-card-top">
          <span class="tx-card-date">${escapeHtml(formatDate(tx.date))}</span>
          <span class="badge badge-${status}">${escapeHtml(tx.status || '—')}</span>
        </div>
        <div class="tx-card-customer">${escapeHtml(tx.customer || '—')}</div>
        <div class="tx-card-product">${escapeHtml(tx.product || '—')}</div>
        <div class="tx-card-meta">${escapeHtml(tx.type || '—')}</div>
        <div class="tx-card-amount">${escapeHtml(formatCurrency(tx.amount))}</div>
      </article>
    `;
  }).join('');
}

async function loadTransactions(startDate = '', endDate = '') {
  let url = '/transactions?limit=20';
  if (startDate && endDate) url += `&startDate=${startDate}&endDate=${endDate}`;

  const result = await apiFetch(url);
  if (!result || !result.success || result.data.length === 0) {
    renderTransactions([]);
    return;
  }
  renderTransactions(result.data);
}

// ─── APPLY / CLEAR FILTER ──────────────────────────────────
function applyFilter() {
  const start = document.getElementById('startDate').value;
  const end = document.getElementById('endDate').value;
  if (!start || !end) { alert('Please select both start and end dates'); return; }
  loadAll(start, end);
}

function clearFilter() {
  document.getElementById('startDate').value = '';
  document.getElementById('endDate').value = '';
  loadAll();
}

async function loadAll(start = '', end = '') {
  const token = ++loadToken;
  await Promise.all([
    loadStats(start, end),
    loadProductChart(start, end),
    loadTypeChart(start, end),
    loadTransactions(start, end)
  ]);
  if (token !== loadToken) return;
  chartMode = isCompact() ? 'compact' : 'wide';
}

// ─── ADD TRANSACTION MODAL ─────────────────────────────────
function openModal() {
  document.getElementById('modalOverlay').classList.add('active');
  document.getElementById('txDate').value = new Date().toISOString().split('T')[0];
}

function closeModal(e) {
  if (!e || e.target === document.getElementById('modalOverlay') || e.type === 'keydown') {
    document.getElementById('modalOverlay').classList.remove('active');
  }
}

async function submitTransaction() {
  const payload = {
    date: document.getElementById('txDate').value,
    customer: document.getElementById('txCustomer').value.trim(),
    product: document.getElementById('txProduct').value.trim(),
    type: document.getElementById('txType').value,
    amount: parseFloat(document.getElementById('txAmount').value),
    status: document.getElementById('txStatus').value,
    notes: document.getElementById('txNotes').value.trim()
  };

  if (!payload.date || !payload.customer || !payload.product || !payload.amount) {
    alert('Please fill in all required fields (Date, Customer, Product, Amount)');
    return;
  }
  if (isNaN(payload.amount) || payload.amount <= 0) {
    alert('Please enter a valid amount');
    return;
  }

  try {
    const res = await fetch(API_BASE + '/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.success) {
      closeModal();
      ['txDate','txCustomer','txProduct','txAmount','txNotes'].forEach(id => {
        document.getElementById(id).value = '';
      });
      loadAll();
      alert('Transaction saved successfully!');
    } else {
      alert('Error: ' + (data.message || 'Could not save transaction'));
    }
  } catch (err) {
    alert('Network error. Please try again.');
    console.error(err);
  }
}

// ─── INITIALIZE ────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  loadAll();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal(e);
});

window.addEventListener('resize', () => {
  const next = isCompact() ? 'compact' : 'wide';
  if (next !== chartMode && (productChartData || typeChartData)) {
    renderCharts();
  }
});
