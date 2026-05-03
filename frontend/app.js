

'use strict';

const API_BASE   = '';   
const POLL_MS    = 8000; 
const PAGE_SIZE  = 20;

let state = {
  simulateFailure: false,
  activeTab: 'processed',
  processedPage: 0,
  filter: { client_id: '', from: '', to: '' },
};

const PRESETS = {
  standard: {
    source: 'client_A',
    payload: {
      metric: 'page_view',
      amount: '1200',
      timestamp: '2024/01/01',
    },
  },
  aliased: {
    source: 'client_B',
    payload: {
      event_type: 'purchase',
      total: '4999',
      created_at: '2024-03-15T10:30:00Z',
    },
  },
  sloppy: {
    source: 'client_C',
    payload: {
      metric: 'revenue',
      value: '$1,250.50',
      ts: '15/07/2024',
    },
  },
  minimal: {
    source: 'client_D',
    payload: {
      name: 'sign_up',
    },
  },
  extra: {
    source: 'client_E',
    payload: {
      metric: 'api_call',
      amount: 1,
      timestamp: '2024-06-01',
      region: 'eu-west-1',
      version: '2.3.1',
      user_id: 'usr_abc123',
    },
  },
  broken: {
    source: '',
    payload: null,
  },
};

const $ = id => document.getElementById(id);

const els = {
  editor:        $('jsonEditor'),
  editorError:   $('editorError'),
  formatBtn:     $('formatBtn'),
  submitBtn:     $('submitBtn'),
  responseBox:   $('responseBox'),
  responseBadge: $('responseBadge'),
  responseStatus:$('responseStatus'),
  responseBody:  $('responseBody'),
  failureToggle: $('failureToggle'),
  tabs:          $('tabs'),
  filterClient:  $('filterClient'),
  filterFrom:    $('filterFrom'),
  filterTo:      $('filterTo'),
  applyFilter:   $('applyFilter'),
  clearFilter:   $('clearFilter'),
  refreshBtn:    $('refreshBtn'),
  processedBody: $('processedBody'),
  failedBody:    $('failedBody'),
  aggBody:       $('aggBody'),
  aggOverall:    $('aggOverall'),
  processedPagination: $('processedPagination'),
  hpProcessed:   $('hpProcessed'),
  hpFailed:      $('hpFailed'),
  hpClients:     $('hpClients'),
  toastStack:    $('toastStack'),
};

window.addEventListener('DOMContentLoaded', () => {
  loadPreset('standard');
  bindEvents();
  refreshAll();
  setInterval(refreshAll, POLL_MS);
});

function bindEvents() {
  document.querySelectorAll('.chip[data-preset]').forEach(chip => {
    chip.addEventListener('click', () => loadPreset(chip.dataset.preset));
  });

  els.formatBtn.addEventListener('click', formatEditor);

  els.failureToggle.addEventListener('click', toggleFailure);
  els.failureToggle.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleFailure(); }
  });

  els.submitBtn.addEventListener('click', submitEvent);

  els.tabs.addEventListener('click', e => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    switchTab(tab.dataset.tab);
  });

  els.applyFilter.addEventListener('click', () => {
    state.filter = {
      client_id: els.filterClient.value.trim(),
      from:      els.filterFrom.value,
      to:        els.filterTo.value,
    };
    state.processedPage = 0;
    refreshAll();
  });

  els.clearFilter.addEventListener('click', () => {
    els.filterClient.value = '';
    els.filterFrom.value   = '';
    els.filterTo.value     = '';
    state.filter = { client_id: '', from: '', to: '' };
    state.processedPage = 0;
    refreshAll();
  });

  els.refreshBtn.addEventListener('click', refreshAll);
}

function loadPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  els.editor.value = JSON.stringify(p, null, 2);
  els.editorError.textContent = '';
}

function formatEditor() {
  try {
    const parsed = JSON.parse(els.editor.value);
    els.editor.value = JSON.stringify(parsed, null, 2);
    els.editorError.textContent = '';
  } catch (e) {
    els.editorError.textContent = '⚠ ' + e.message;
  }
}

function toggleFailure() {
  state.simulateFailure = !state.simulateFailure;
  els.failureToggle.setAttribute('aria-checked', String(state.simulateFailure));
  document.body.classList.toggle('failure-mode', state.simulateFailure);
  toast(
    state.simulateFailure
      ? '⚠ Failure simulation ON — next submit will trigger error path'
      : '✓ Failure simulation OFF',
    state.simulateFailure ? 'warn' : 'info',
  );
}

async function submitEvent() {
  els.editorError.textContent = '';

  let payload;
  try {
    payload = JSON.parse(els.editor.value);
  } catch (e) {
    els.editorError.textContent = '⚠ Invalid JSON: ' + e.message;
    return;
  }

  els.submitBtn.classList.add('is-loading');
  els.submitBtn.querySelector('span:last-child').textContent = 'Sending…';

  try {
    const res = await fetch(`${API_BASE}/api/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(state.simulateFailure ? { 'X-Simulate-Failure': 'true' } : {}),
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    showResponse(res.status, data);

    const toastType = res.status === 201 ? 'success'
                    : res.status === 200 ? 'warn'
                    : 'error';
    toast(
      res.status === 201 ? '✓ Event accepted and processed'
    : res.status === 200 ? '⟲ Duplicate — already processed'
    : `✗ ${data.status}: ${data.reason ?? data.message ?? 'Error'}`,
      toastType,
    );

    setTimeout(refreshAll, 400);
  } catch (err) {
    showResponse(0, { status: 'error', message: 'Network error: ' + err.message });
    toast('✗ Network error', 'error');
  } finally {
    els.submitBtn.classList.remove('is-loading');
    els.submitBtn.querySelector('span:last-child').textContent = 'Send Event';
  }
}

function showResponse(status, data) {
  els.responseBox.style.display = 'block';

  const statusLabel = data.status ?? (status >= 200 && status < 300 ? 'ok' : 'error');
  els.responseBadge.textContent = statusLabel;
  els.responseBadge.className   = 'response-badge badge-' + statusLabel;
  els.responseStatus.textContent = `HTTP ${status || '—'}`;
  els.responseBody.textContent   = JSON.stringify(data, null, 2);
}

function switchTab(name) {
  state.activeTab = name;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + name));
  refreshAll();
}

async function refreshAll() {
  await Promise.allSettled([
    loadStats(),
    state.activeTab === 'processed'    ? loadProcessed()   : Promise.resolve(),
    state.activeTab === 'failed'       ? loadFailed()      : Promise.resolve(),
    state.activeTab === 'aggregations' ? loadAggregations(): Promise.resolve(),
  ]);
}

async function loadStats() {
  try {
    const data = await apiFetch('/api/query/stats');
    setPillVal(els.hpProcessed, data.processed);
    setPillVal(els.hpFailed,    data.failed);
    setPillVal(els.hpClients,   data.clients);
  } catch (_) {}
}

function setPillVal(el, val) {
  el.querySelector('.pill-val').textContent = fmt(val);
}

async function loadProcessed() {
  try {
    const { client_id, from, to } = state.filter;
    const offset = state.processedPage * PAGE_SIZE;
    const params = new URLSearchParams({ limit: PAGE_SIZE, offset });
    if (client_id) params.set('client_id', client_id);
    if (from)      params.set('from', new Date(from).toISOString());
    if (to)        params.set('to',   new Date(to).toISOString());

    const data = await apiFetch(`/api/query/events?${params}`);
    renderProcessed(data.events ?? [], data.total ?? 0);
  } catch (err) {
    els.processedBody.innerHTML = `<tr class="empty-row"><td colspan="6">Error loading: ${esc(err.message)}</td></tr>`;
  }
}

function renderProcessed(events, total) {
  if (!events.length) {
    els.processedBody.innerHTML = '<tr class="empty-row"><td colspan="6">No events match the current filter.</td></tr>';
    els.processedPagination.innerHTML = '';
    return;
  }

  els.processedBody.innerHTML = events.map(e => `
    <tr class="row-new">
      <td><strong>${esc(e.client_id)}</strong></td>
      <td>${esc(e.metric ?? '—')}</td>
      <td class="mono">${e.amount != null ? fmtNum(e.amount) : '—'}</td>
      <td class="mono">${e.timestamp ? fmtDate(e.timestamp) : '—'}</td>
      <td class="mono">${fmtDate(e.processed_at)}</td>
      <td class="fp-cell" title="${esc(e.fingerprint)}">${e.fingerprint.slice(0, 12)}…</td>
    </tr>
  `).join('');

  // Pagination
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages <= 1) { els.processedPagination.innerHTML = ''; return; }

  els.processedPagination.innerHTML = Array.from({ length: pages }, (_, i) => `
    <button class="pg-btn ${i === state.processedPage ? 'active' : ''}" data-page="${i}">${i + 1}</button>
  `).join('');

  els.processedPagination.querySelectorAll('.pg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.processedPage = parseInt(btn.dataset.page, 10);
      loadProcessed();
    });
  });
}

async function loadFailed() {
  try {
    const data = await apiFetch('/api/query/failed?limit=50');
    renderFailed(data.events ?? []);
  } catch (err) {
    els.failedBody.innerHTML = `<tr class="empty-row"><td colspan="4">Error: ${esc(err.message)}</td></tr>`;
  }
}

function renderFailed(events) {
  if (!events.length) {
    els.failedBody.innerHTML = '<tr class="empty-row"><td colspan="4">No failures logged — system is healthy ✓</td></tr>';
    return;
  }

  els.failedBody.innerHTML = events.map(e => {
    let rawPreview = e.raw_payload;
    try { rawPreview = JSON.stringify(JSON.parse(e.raw_payload)); } catch (_) {}
    if (rawPreview.length > 80) rawPreview = rawPreview.slice(0, 80) + '…';

    return `
      <tr>
        <td><strong>${esc(e.source ?? '—')}</strong></td>
        <td style="color:#B94040">${esc(e.error)}</td>
        <td class="mono" title="${esc(e.raw_payload)}">${esc(rawPreview)}</td>
        <td class="mono">${fmtDate(e.failed_at)}</td>
      </tr>
    `;
  }).join('');
}

async function loadAggregations() {
  try {
    const { client_id, from, to } = state.filter;
    const params = new URLSearchParams();
    if (client_id) params.set('client_id', client_id);
    if (from)      params.set('from', new Date(from).toISOString());
    if (to)        params.set('to',   new Date(to).toISOString());

    const data = await apiFetch(`/api/aggregations?${params}`);
    renderAggOverall(data.overall);
    renderAggTable(data.by_client ?? []);
  } catch (err) {
    els.aggBody.innerHTML = `<tr class="empty-row"><td colspan="7">Error: ${esc(err.message)}</td></tr>`;
  }
}

function renderAggOverall(overall = {}) {
  els.aggOverall.innerHTML = `
    <div class="agg-card">
      <span class="agg-card-label">Total Events</span>
      <span class="agg-card-value">${fmt(overall.total_events)}</span>
    </div>
    <div class="agg-card">
      <span class="agg-card-label">Unique Clients</span>
      <span class="agg-card-value">${fmt(overall.unique_clients)}</span>
    </div>
    <div class="agg-card">
      <span class="agg-card-label">Total Amount</span>
      <span class="agg-card-value">${overall.total_amount != null ? fmtNum(overall.total_amount) : '—'}</span>
    </div>
    <div class="agg-card">
      <span class="agg-card-label">Avg Amount</span>
      <span class="agg-card-value">${overall.avg_amount != null ? fmtNum(overall.avg_amount, 1) : '—'}</span>
    </div>
  `;
}

function renderAggTable(rows) {
  if (!rows.length) {
    els.aggBody.innerHTML = '<tr class="empty-row"><td colspan="7">No aggregation data yet.</td></tr>';
    return;
  }

  els.aggBody.innerHTML = rows.map(r => `
    <tr>
      <td><strong>${esc(r.client_id)}</strong></td>
      <td class="mono">${fmt(r.event_count)}</td>
      <td class="mono">${r.total_amount != null ? fmtNum(r.total_amount) : '—'}</td>
      <td class="mono">${r.avg_amount   != null ? fmtNum(r.avg_amount, 2) : '—'}</td>
      <td class="mono">${r.min_amount   != null ? fmtNum(r.min_amount) : '—'}</td>
      <td class="mono">${r.max_amount   != null ? fmtNum(r.max_amount) : '—'}</td>
      <td class="mono">${r.last_seen ? fmtDate(r.last_seen) : '—'}</td>
    </tr>
  `).join('');
}

function toast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  els.toastStack.appendChild(el);
  setTimeout(() => el.remove(), 3100);
}

async function apiFetch(path) {
  const res = await fetch(API_BASE + path);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function fmt(n)            { return n != null ? Number(n).toLocaleString() : '—'; }
function fmtNum(n, dp = 0) { return Number(n).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp > 0 ? dp : 2 }); }
function fmtDate(s)        {
  if (!s) return '—';
  const d = new Date(s);
  return isNaN(d) ? s : d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}
function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
