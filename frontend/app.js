// ─── CONFIG ────────────────────────────────────────────────
const API_BASE = (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ? `${window.location.protocol}//${window.location.hostname}:5000/api`
  : 'https://rent-flow-backend.onrender.com/api';

const PAGE_PARAMS = new URLSearchParams(window.location.search);
const LOCATION_ID = (PAGE_PARAMS.get('locationId') || PAGE_PARAMS.get('location_id') || '').trim();
const LOCATION_TOKEN = (PAGE_PARAMS.get('token') || '').trim();

function locationHeaders(extra = {}) {
  return {
    ...extra,
    'X-Location-Id': LOCATION_ID,
    'X-Location-Token': LOCATION_TOKEN
  };
}

function hasLocationAuth() {
  return Boolean(LOCATION_ID && LOCATION_TOKEN);
}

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

// Status words the API actually stores. Completed/paid are settled.
// Pending, unpaid, and deposit (plus the other open-balance words below)
// are money still owed. Anything else, including a blank status, is left out.
const BALANCE_DUE_STATUSES = new Set([
  'pending',
  'unpaid',
  'deposit',
  'partial',
  'partially paid',
  'partial payment',
  'open',
  'due',
  'balance due',
  'invoiced',
  'outstanding',
  'owed'
]);

const CLOSED_STATUSES = new Set(['refunded', 'void', 'voided', 'cancelled', 'canceled']);

let tableTransactions = [];

function normalizedStatus(status) {
  return String(status || '').trim().toLowerCase();
}

function isBalanceDue(tx) {
  return BALANCE_DUE_STATUSES.has(normalizedStatus(tx.status));
}

function isClosedOut(tx) {
  return CLOSED_STATUSES.has(normalizedStatus(tx.status));
}

function isUpcoming(tx, now) {
  if (isClosedOut(tx)) return false;
  const when = new Date(tx.date);
  if (Number.isNaN(when.getTime())) return false;
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  return when > endOfToday;
}

function sumAmounts(rows) {
  return rows.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
}

// Mirrors the transactions API: date inputs are parsed as UTC midnights.
function inDateQueryRange(tx, startDate, endDate) {
  if (!startDate || !endDate) return true;
  const when = new Date(tx.date);
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (Number.isNaN(when.getTime()) || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return false;
  }
  return when >= start && when <= end;
}

function uniqueProducts(rows) {
  const names = new Set();
  rows.forEach(tx => {
    const name = String(tx.product || '').trim();
    if (name) names.add(name);
  });
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

// ─── FETCH WITH ERROR HANDLING & RETRY ─────────────────────
async function apiFetch(endpoint, retries = 2) {
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(API_BASE + endpoint, { headers: locationHeaders() });
      if (res.status === 401 || res.status === 403) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      console.error(`API Error [${endpoint}] attempt ${i + 1}:`, err.message);
      if (err.status === 401 || err.status === 403) return null;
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

function loadPeriodCounts(apiData, transactions) {
  if (!Array.isArray(transactions)) {
    PERIODS.forEach(period => setPeriodCount(period, '—'));
    return;
  }

  PERIODS.forEach(period => {
    const { count, matched } = countMatchingTotal(transactions, period, apiData[period]);
    setPeriodCount(period, matched ? transactionLabel(count) : '—');
  });
}

function renderLedgerInsights(transactions) {
  const upcomingEl = document.getElementById('upcomingBooked');
  const pendingEl = document.getElementById('pendingBalance');
  const upcomingSub = document.getElementById('upcomingBookedSub');
  const pendingSub = document.getElementById('pendingBalanceSub');
  if (!upcomingEl || !pendingEl || !upcomingSub || !pendingSub) return;

  if (!Array.isArray(transactions)) {
    upcomingEl.textContent = '—';
    pendingEl.textContent = '—';
    upcomingSub.textContent = 'Could not load bookings';
    pendingSub.textContent = 'Could not load balances';
    return;
  }

  const now = new Date();
  const upcoming = transactions.filter(tx => isUpcoming(tx, now));
  const pending = transactions.filter(tx => isBalanceDue(tx));
  upcomingEl.textContent = formatCurrency(sumAmounts(upcoming));
  pendingEl.textContent = formatCurrency(sumAmounts(pending));
  upcomingSub.textContent = upcoming.length
    ? `${transactionLabel(upcoming.length)} dated after today`
    : 'No bookings dated after today';
  pendingSub.textContent = pending.length
    ? `${transactionLabel(pending.length)} marked pending, unpaid, or deposit`
    : 'No pending or unpaid balances';
}

// ─── LOAD DASHBOARD STATS ──────────────────────────────────
async function loadStats(startDate = '', endDate = '', transactions = null) {
  let url = '/stats/overview';
  if (startDate && endDate) url += `?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`;

  const result = await apiFetch(url);
  renderLedgerInsights(transactions);
  if (!result || !result.success) {
    PERIODS.forEach(period => setPeriodCount(period, '—'));
    return;
  }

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
  loadPeriodCounts(d, transactions);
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
function renderTransactions(rows, emptyMessage) {
  const tbody = document.getElementById('txTableBody');
  const cards = document.getElementById('txCards');
  const message = emptyMessage || 'No transactions found';

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row">${escapeHtml(message)}</td></tr>`;
    cards.innerHTML = `<p class="empty-row">${escapeHtml(message)}</p>`;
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

function setEmptyState(isEmpty) {
  const charts = document.getElementById('chartsSection');
  const table = document.getElementById('transactionsSection');
  const empty = document.getElementById('emptyState');
  if (charts) charts.classList.toggle('is-hidden', isEmpty);
  if (table) table.classList.toggle('is-hidden', isEmpty);
  if (empty) empty.classList.toggle('is-hidden', !isEmpty);
  if (isEmpty) {
    if (productChart) {
      productChart.destroy();
      productChart = null;
    }
    if (typeChart) {
      typeChart.destroy();
      typeChart = null;
    }
    productChartData = null;
    typeChartData = null;
  }
}

function populateProductFilter(rows) {
  const select = document.getElementById('txProductFilter');
  if (!select) return;
  const current = select.value;
  const products = uniqueProducts(rows);
  const all = document.createElement('option');
  all.value = '';
  all.textContent = 'All products';
  select.replaceChildren(all);
  products.forEach(name => {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    select.appendChild(option);
  });
  select.value = products.includes(current) ? current : '';
}

function isTableFilterActive() {
  const period = document.getElementById('txPeriod');
  const product = document.getElementById('txProductFilter');
  return Boolean(period && period.value && period.value !== 'all') || Boolean(product && product.value);
}

function filteredTransactions() {
  const periodEl = document.getElementById('txPeriod');
  const productEl = document.getElementById('txProductFilter');
  const period = periodEl ? periodEl.value : 'all';
  const product = productEl ? productEl.value : '';
  const now = new Date();
  return tableTransactions.filter(tx => {
    if (product && String(tx.product || '') !== product) return false;
    if (period && period !== 'all') {
      const { start, end } = periodBounds(period, now, false);
      const when = new Date(tx.date);
      if (Number.isNaN(when.getTime()) || when < start || when > end) return false;
    }
    return true;
  });
}

function renderFilteredTransactions() {
  const rows = filteredTransactions();
  const filtering = isTableFilterActive();
  renderTransactions(rows, filtering ? 'No transactions match this filter' : 'No transactions found');
  const meta = document.getElementById('txFilterMeta');
  const exportBtn = document.getElementById('exportCsv');
  const total = tableTransactions.length;
  if (meta) {
    const noun = total === 1 ? 'transaction' : 'transactions';
    meta.textContent = total ? `Showing ${rows.length} of ${total} ${noun}` : '';
  }
  if (exportBtn) exportBtn.disabled = rows.length === 0;
}

function exportFilteredCsv() {
  const rows = filteredTransactions();
  if (!rows.length) return;
  const header = ['Date', 'Customer', 'Product', 'Category', 'Amount', 'Status'];
  const body = rows.map(tx => [
    formatDate(tx.date),
    tx.customer || '',
    tx.product || '',
    tx.type || '',
    (Number(tx.amount) || 0).toFixed(2),
    tx.status || ''
  ]);
  const csv = [header, ...body].map(cols => cols.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `rent-flow-transactions-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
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
  if (!hasLocationAuth()) {
    setEmptyState(true);
    tableTransactions = [];
    const meta = document.getElementById('txFilterMeta');
    const exportBtn = document.getElementById('exportCsv');
    if (meta) meta.textContent = '';
    if (exportBtn) exportBtn.disabled = true;
    document.getElementById('lastTransaction').textContent = 'Open this dashboard from your GoHighLevel sub-account';
    document.getElementById('overallCount').textContent = 'No location token';
    return;
  }
  const transactions = await fetchAllTransactions();
  if (token !== loadToken) return;

  if (!Array.isArray(transactions)) {
    setEmptyState(true);
    tableTransactions = [];
    const meta = document.getElementById('txFilterMeta');
    const exportBtn = document.getElementById('exportCsv');
    if (meta) meta.textContent = '';
    if (exportBtn) exportBtn.disabled = true;
    document.getElementById('lastTransaction').textContent = 'This dashboard link is not valid for this sub-account';
    document.getElementById('overallCount').textContent = 'Could not load transactions';
    return;
  }

  const accountEmpty = transactions.length === 0;
  setEmptyState(accountEmpty);

  const tasks = [loadStats(start, end, transactions)];
  if (!accountEmpty) {
    tasks.push(loadProductChart(start, end), loadTypeChart(start, end));
  }
  await Promise.all(tasks);
  if (token !== loadToken) return;

  if (!Array.isArray(transactions) || accountEmpty) {
    tableTransactions = [];
    const meta = document.getElementById('txFilterMeta');
    const exportBtn = document.getElementById('exportCsv');
    if (meta) meta.textContent = '';
    if (exportBtn) exportBtn.disabled = true;
    if (!accountEmpty) renderTransactions([]);
    chartMode = isCompact() ? 'compact' : 'wide';
    return;
  }

  tableTransactions = transactions.filter(tx => inDateQueryRange(tx, start, end));
  populateProductFilter(tableTransactions);
  renderFilteredTransactions();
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
      headers: locationHeaders({ 'Content-Type': 'application/json' }),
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
  const period = document.getElementById('txPeriod');
  const product = document.getElementById('txProductFilter');
  const exportBtn = document.getElementById('exportCsv');
  if (period) period.addEventListener('change', renderFilteredTransactions);
  if (product) product.addEventListener('change', renderFilteredTransactions);
  if (exportBtn) exportBtn.addEventListener('click', exportFilteredCsv);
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
