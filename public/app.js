let token = null, role = null, charts = {}, importType = 'analysis';
const $ = (id) => document.getElementById(id);
const authHeaders = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });
const fmtKES = (n) => 'KES ' + Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg, ok = true) {
  const t = $('toast'); t.className = 'toast ' + (ok ? 'toast-ok' : 'toast-err'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), 4200);
}
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { ...authHeaders(), ...(opts.headers || {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
}
function makeChart(id, cfg) { const el = $(id); if (!el) return; if (charts[id]) charts[id].destroy(); charts[id] = new Chart(el, cfg); }

// ---------- AUTH ----------
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: $('username').value, password: $('password').value }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Login failed');
    token = d.token; const p = JSON.parse(atob(token.split('.')[1])); role = p.role;
    $('user-badge').textContent = `${p.username} (${p.role.toUpperCase()})`;
    $('avatar').textContent = (p.username[0] || 'K').toUpperCase();
    $('auth-gate').classList.add('hidden'); $('dashboard-view').classList.remove('hidden'); $('dashboard-view').classList.add('lg:flex');
    loadAll();
  } catch (err) { const el = $('auth-error'); el.textContent = err.message; el.classList.remove('hidden'); }
});
$('logout-btn').addEventListener('click', () => location.reload());
$('refresh-btn')?.addEventListener('click', loadAll);

// ---------- NAV ----------
const titles = { dashboard: ['Dashboard', 'Live water & finance overview'], monitoring: ['Water Monitoring', 'Usage trends, leak radar & telemetry'], customers: ['Customers', 'Manage client accounts'], meters: ['Meters', 'Meter registry & hardware'], billing: ['Billing & Invoices', 'Create bills, record payments, audit ledger'], reconcile: ['Meter Reconciliation', 'Gauge photos confirm each client\'s allocated meter'], finance: ['Finance', 'Revenue, collection monitor & expenses'], import: ['Data Import', 'Smart import of sales analysis workbooks and PDF reports'] };
document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.goto)));
function switchTab(tab) {
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
  $('tab-' + tab).classList.remove('hidden');
  $('page-title').textContent = titles[tab][0]; $('page-sub').textContent = titles[tab][1];
  $('sidebar').classList.add('-translate-x-full'); $('sidebar-overlay').classList.add('hidden');
  if (tab === 'finance') loadFinance(); if (tab === 'billing') loadInvoices(); if (tab === 'import') loadImports(); if (tab === 'reconcile') loadReconcile();
}
$('menu-btn')?.addEventListener('click', () => { $('sidebar').classList.remove('-translate-x-full'); $('sidebar-overlay').classList.remove('hidden'); });
$('sidebar-overlay')?.addEventListener('click', () => { $('sidebar').classList.add('-translate-x-full'); $('sidebar-overlay').classList.add('hidden'); });

// ---------- LOADERS ----------
async function loadAll() { await Promise.allSettled([loadOverview(), loadCustomers(), loadMeters(), loadInvoices(), loadFinance(), loadImports(), loadReconcile()]); }

async function loadOverview() {
  try {
    const o = await api('/api/stats/overview');
    const kpis = [
      ['💧', 'Total consumption', Number(o.totalConsumption).toLocaleString() + ' m³', 'bg-sky-100'],
      ['👥', 'Customers', o.customers, 'bg-violet-100'], ['🎛️', 'Meters', o.meters, 'bg-cyan-100'],
      ['💰', 'Collected', fmtKES(o.collected), 'bg-emerald-100'], ['🧾', 'Outstanding', fmtKES(o.outstanding), 'bg-amber-100'],
      ['📈', 'Collection rate', o.collectionRate + '%', 'bg-blue-100'], ['⚠️', 'Leak alerts', o.leakAlerts, 'bg-red-100'],
      ['🏦', 'Net balance', fmtKES(o.netBalance), 'bg-teal-100'],
    ];
    $('kpi-grid').innerHTML = kpis.map(([i, l, v, bg]) => `<div class="kpi"><div class="kpi-icon ${bg}">${i}</div><div><p class="kpi-val">${v}</p><p class="kpi-lbl">${l}</p></div></div>`).join('');
    const trend = await api('/api/stats/usage-trend');
    makeChart('chart-usage', { type: 'line', data: { labels: trend.daily.map(d => d.day), datasets: [{ label: 'Consumption (m³)', data: trend.daily.map(d => d.consumption), borderColor: '#0284c7', backgroundColor: 'rgba(14,165,233,.15)', fill: true, tension: .4 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } } });
    makeChart('chart-monthly', { type: 'bar', data: { labels: trend.monthly.map(d => d.month), datasets: [{ label: 'Consumption', data: trend.monthly.map(d => d.consumption), backgroundColor: '#0ea5e9', borderRadius: 6 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } } });
    makeChart('chart-revenue', { type: 'line', data: { labels: trend.daily.map(d => d.day), datasets: [{ label: 'Revenue KES', data: trend.daily.map(d => d.revenue), borderColor: '#059669', backgroundColor: 'rgba(16,185,129,.12)', fill: true, tension: .4 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } } });
    const inv = await api('/api/admin/invoices').catch(() => ({ summary: { paid: 0, unpaid: 0 } }));
    makeChart('chart-status', { type: 'doughnut', data: { labels: ['Collected', 'Outstanding'], datasets: [{ data: [o.collected, o.outstanding], backgroundColor: ['#10b981', '#f59e0b'] }] }, options: { responsive: true, maintainAspectRatio: false, cutout: '62%' } });
    const top = await api('/api/stats/top-consumers');
    $('top-consumers').innerHTML = top.slice(0, 5).map(t => `<div class="flex items-center gap-3"><div class="w-9 h-9 rounded-full bg-sky-100 text-sky-700 flex items-center justify-center text-xs font-bold">${esc((t.full_name || '?')[0])}</div><div class="flex-1 min-w-0"><p class="text-sm font-bold text-slate-800 truncate">${esc(t.full_name)}</p><p class="text-xs text-slate-400">${esc(t.meter_number || '—')}</p></div><p class="text-sm font-extrabold text-sky-700">${Number(t.totalConsumption).toLocaleString()} m³</p></div>`).join('') || '<p class="text-sm text-slate-400">No data yet — log a reading or import invoices.</p>';
    $('top-table').innerHTML = top.map(t => `<tr><td class="font-semibold">${esc(t.full_name)}</td><td>${esc(t.meter_number || '—')}</td><td class="font-bold text-sky-700">${Number(t.totalConsumption).toLocaleString()} m³</td><td>${fmtKES(t.totalBilled)}</td><td>${t.invoiceCount}</td></tr>`).join('');
    const leaks = await api('/api/stats/leak-alerts');
    $('leak-count').textContent = leaks.length;
    $('leak-list').innerHTML = leaks.slice(0, 5).map(l => `<div class="rounded-xl bg-red-50 border border-red-100 px-4 py-3"><p class="text-sm font-bold text-red-800">${esc(l.full_name)} • ${esc(l.meter_number)}</p><p class="text-xs text-red-600 mt-0.5">${Number(l.consumption).toLocaleString()} units • ${fmtKES(l.amount_due)} • ${new Date(l.created_at).toLocaleDateString()}</p></div>`).join('') || '<p class="text-sm text-slate-400">No leak alerts 🎉</p>';
  } catch (e) { console.error(e); }
}

let allCustomers = [];
async function loadCustomers() {
  try { allCustomers = await api('/api/customers'); renderCustomers($('cust-search').value || ''); } catch (e) { console.error(e); }
}
function renderCustomers(q = '') {
  const f = allCustomers.filter(c => (c.full_name + c.phone).toLowerCase().includes(q.toLowerCase()));
  $('customers-table-body').innerHTML = f.map(c => `<tr><td class="text-slate-400">${c.customer_id}</td><td class="font-semibold text-slate-900">${esc(c.full_name)}</td><td>${esc(c.phone)}</td><td>${esc(c.email || '—')}</td><td>${esc(c.account_number || '—')}</td><td><span class="pill pill-${c.status || 'active'}">${c.status || 'active'}</span></td><td class="text-right whitespace-nowrap"><button class="link" onclick="editCustomer(${c.customer_id})">Edit</button> <button class="link !text-red-600" onclick="delCustomer(${c.customer_id})">Delete</button></td></tr>`).join('') || '<tr><td colspan="7" class="text-center text-slate-400 py-6">No customers</td></tr>';
}
$('cust-search')?.addEventListener('input', (e) => renderCustomers(e.target.value));

async function loadMeters() {
  try {
    const m = await api('/api/meters');
    $('meters-table-body').innerHTML = m.map(x => `<tr><td class="text-slate-400">${x.meter_id}</td><td><span class="font-mono text-xs font-bold bg-slate-100 px-2 py-1 rounded-md">${esc(x.meter_number)}</span></td><td>${esc(x.full_name || 'Owner #' + x.customer_id)}</td><td class="font-bold text-sky-700">${Number(x.last_reading_value).toLocaleString()} units</td><td><span class="pill pill-${x.status || 'active'}">${x.status || 'active'}</span></td><td class="text-right whitespace-nowrap"><button class="link" onclick="editMeter(${x.meter_id})">Edit</button> <button class="link !text-red-600" onclick="delMeter(${x.meter_id})">Delete</button></td></tr>`).join('') || '<tr><td colspan="6" class="text-center text-slate-400 py-6">No meters</td></tr>';
  } catch (e) { console.error(e); }
}

async function loadInvoices() {
  try {
    const st = $('invoice-filter').value;
    const d = await api('/api/admin/invoices' + (st ? '?status=' + encodeURIComponent(st) : ''));
    const s = d.summary || {};
    $('invoice-summary').innerHTML = [['Total billed', fmtKES(s.total)], ['Collected', fmtKES(s.paid)], ['Outstanding', fmtKES(s.unpaid)], ['Invoices', s.count || 0]].map(([l, v]) => `<div class="rounded-xl bg-slate-50 border px-4 py-3"><p class="kpi-val !text-lg">${v}</p><p class="kpi-lbl">${l}</p></div>`).join('');
    $('invoices-table-body').innerHTML = (d.records || []).map(i => `<tr><td>#${i.invoice_id}</td><td class="font-semibold">${esc(i.full_name)}</td><td class="font-mono text-xs">${esc(i.meter_number)}</td><td>${Number(i.consumption).toLocaleString()} m³</td><td class="font-bold">${fmtKES(i.amount_due)}</td><td><span class="pill pill-${String(i.status).toLowerCase()}">${i.status}</span></td><td class="text-xs">${new Date(i.created_at).toLocaleDateString()}</td><td class="text-right"><button class="link !text-red-600" onclick="delInvoice(${i.invoice_id})">Delete</button></td></tr>`).join('') || '<tr><td colspan="8" class="text-center text-slate-400 py-6">No invoices</td></tr>';
  } catch (e) { console.error(e); }
}
$('invoice-filter')?.addEventListener('change', loadInvoices);

async function loadFinance() {
  try {
    const f = await api('/api/finance/summary');
    const k = [['Total billed', fmtKES(f.totalBilled), 'bg-sky-100', '🧾'], ['Collected', fmtKES(f.totalCollected), 'bg-emerald-100', '💰'], ['Outstanding', fmtKES(f.outstanding), 'bg-amber-100', '⏳'], ['Expenses', fmtKES(f.totalExpenses), 'bg-red-100', '🧱'], ['Net profit', fmtKES(f.netProfit), 'bg-teal-100', '📈']];
    $('finance-kpis').innerHTML = k.map(([l, v, bg, i]) => `<div class="kpi"><div class="kpi-icon ${bg}">${i}</div><div><p class="kpi-val">${v}</p><p class="kpi-lbl">${l}</p></div></div>`).join('');
    makeChart('chart-finance', { type: 'bar', data: { labels: f.monthly.map(m => m.month), datasets: [{ label: 'Billed', data: f.monthly.map(m => m.billed), backgroundColor: '#0ea5e9', borderRadius: 6 }, { label: 'Expenses', data: f.monthlyExpenses.map(m => m.expenses), backgroundColor: '#f43f5e', borderRadius: 6 }] }, options: { responsive: true, maintainAspectRatio: false } });
    makeChart('chart-methods', { type: 'doughnut', data: { labels: f.byMethod.map(m => m.payment_method), datasets: [{ data: f.byMethod.map(m => m.total), backgroundColor: ['#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6', '#64748b'] }] }, options: { responsive: true, maintainAspectRatio: false, cutout: '60%' } });
    loadMonitor();
    const pays = await api('/api/finance/payments');
    $('payments-table').innerHTML = pays.map(p => `<tr><td class="font-mono text-xs">${esc(p.transaction_reference)}</td><td>${esc(p.full_name)}</td><td class="font-bold">${fmtKES(p.amount_paid)}</td><td>${esc(p.payment_method)}</td></tr>`).join('') || '<tr><td colspan="4" class="text-center text-slate-400 py-4">No payments</td></tr>';
    const ex = await api('/api/finance/expenses');
    $('expenses-table').innerHTML = ex.map(x => `<tr><td class="text-xs">${x.expense_date}</td><td>${esc(x.category)}</td><td>${esc(x.description)}</td><td class="font-bold">${fmtKES(x.amount)}</td><td><button class="link !text-red-600" onclick="delExpense(${x.expense_id})">✕</button></td></tr>`).join('') || '<tr><td colspan="5" class="text-center text-slate-400 py-4">No expenses</td></tr>';
  } catch (e) { console.error(e); }
}

// ---------- MODAL CRUD ----------
let modalType = '', modalId = null;
const modal = $('data-modal');
function openModal(title, html) { $('modal-title').textContent = title; $('modal-fields-container').innerHTML = html; modal.classList.remove('hidden'); modal.classList.add('flex'); }
function closeModal() { modal.classList.add('hidden'); modal.classList.remove('flex'); }
$('close-modal-btn').addEventListener('click', closeModal);
modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

$('open-customer-modal').addEventListener('click', () => { modalType = 'cust_add'; openModal('Register customer', `<div><label class="lbl">Full name</label><input id="m-name" class="inp" required></div><div><label class="lbl">Phone</label><input id="m-phone" class="inp" required placeholder="+2547…"></div><div><label class="lbl">Email</label><input id="m-email" class="inp"></div><div><label class="lbl">Address</label><input id="m-addr" class="inp"></div><div><label class="lbl">Account №</label><input id="m-acc" class="inp"></div>`); });
window.editCustomer = (id) => { const c = allCustomers.find(x => x.customer_id === id); if (!c) return; modalType = 'cust_edit'; modalId = id; openModal('Edit customer #' + id, `<div><label class="lbl">Full name</label><input id="m-name" class="inp" value="${esc(c.full_name)}" required></div><div><label class="lbl">Phone</label><input id="m-phone" class="inp" value="${esc(c.phone)}" required></div><div><label class="lbl">Email</label><input id="m-email" class="inp" value="${esc(c.email || '')}"></div><div><label class="lbl">Address</label><input id="m-addr" class="inp" value="${esc(c.address || '')}"></div><div><label class="lbl">Account №</label><input id="m-acc" class="inp" value="${esc(c.account_number || '')}"></div>`); };
$('open-meter-modal').addEventListener('click', () => { modalType = 'mtr_add'; openModal('Register meter', `<div><label class="lbl">Meter №</label><input id="m-num" class="inp" required placeholder="KAHUNGU-MTR-001"></div><div><label class="lbl">Customer ID</label><input id="m-cust" type="number" class="inp" required></div><div><label class="lbl">Initial reading</label><input id="m-base" type="number" step="0.01" class="inp" value="0"></div>`); });
window.editMeter = async (id) => { const m = (await api('/api/meters')).find(x => x.meter_id === id); if (!m) return; modalType = 'mtr_edit'; modalId = id; openModal('Edit meter #' + id, `<div><label class="lbl">Meter №</label><input id="m-num" class="inp" value="${esc(m.meter_number)}" required></div><div><label class="lbl">Last reading</label><input id="m-base" type="number" step="0.01" class="inp" value="${m.last_reading_value}" required></div>`); };
$('open-expense-modal')?.addEventListener('click', () => { modalType = 'exp_add'; openModal('Add expense', `<div><label class="lbl">Category</label><input id="m-cat" class="inp" value="Operations"></div><div><label class="lbl">Description</label><input id="m-desc" class="inp" required></div><div><label class="lbl">Amount (KES)</label><input id="m-amt" type="number" step="0.01" class="inp" required></div><div><label class="lbl">Date</label><input id="m-date" type="date" class="inp" value="${new Date().toISOString().slice(0, 10)}"></div>`); });

$('modal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    if (modalType === 'cust_add') await api('/api/customers', { method: 'POST', body: JSON.stringify({ fullName: $('m-name').value, phone: $('m-phone').value, email: $('m-email').value, address: $('m-addr').value, accountNumber: $('m-acc').value }) });
    if (modalType === 'cust_edit') await api(`/api/customers/${modalId}`, { method: 'PUT', body: JSON.stringify({ fullName: $('m-name').value, phone: $('m-phone').value, email: $('m-email').value, address: $('m-addr').value, accountNumber: $('m-acc').value }) });
    if (modalType === 'mtr_add') await api('/api/meters', { method: 'POST', body: JSON.stringify({ meterNumber: $('m-num').value, customerId: parseInt($('m-cust').value), lastReadingValue: parseFloat($('m-base').value || 0) }) });
    if (modalType === 'mtr_edit') await api(`/api/meters/${modalId}`, { method: 'PUT', body: JSON.stringify({ meterNumber: $('m-num').value, lastReadingValue: parseFloat($('m-base').value) }) });
    if (modalType === 'exp_add') await api('/api/finance/expenses', { method: 'POST', body: JSON.stringify({ category: $('m-cat').value, description: $('m-desc').value, amount: parseFloat($('m-amt').value), expenseDate: $('m-date').value }) });
    closeModal(); toast('Saved ✓'); loadAll();
  } catch (err) { toast(err.message, false); }
});
window.delCustomer = async (id) => { if (!confirm('Delete this customer?')) return; await api(`/api/customers/${id}`, { method: 'DELETE' }); loadCustomers(); };
window.delMeter = async (id) => { if (!confirm('Delete this meter?')) return; await api(`/api/meters/${id}`, { method: 'DELETE' }); loadMeters(); };
window.delInvoice = async (id) => { if (!confirm('Delete this invoice?')) return; await api(`/api/invoices/${id}`, { method: 'DELETE' }); loadInvoices(); loadOverview(); };
window.delExpense = async (id) => { if (!confirm('Delete expense?')) return; await api(`/api/finance/expenses/${id}`, { method: 'DELETE' }); loadFinance(); };

// ---------- READING / PAY ----------
async function submitReading(custEl, meterEl, curEl, outEl) {
  try {
    const d = await api('/api/meter-reading', { method: 'POST', body: JSON.stringify({ customerId: parseInt($(custEl).value), meterId: parseInt($(meterEl).value), currentReading: parseFloat($(curEl).value) }) });
    const o = $(outEl); o.classList.remove('hidden');
    o.className = 'mt-4 rounded-xl px-4 py-3 text-sm font-medium ' + (d.data.leakDetected ? 'bg-red-50 text-red-700 border border-red-100' : 'bg-emerald-50 text-emerald-700 border border-emerald-100');
    o.innerHTML = d.data.leakDetected ? `⚠️ <b>Leak alert:</b> ${esc(d.warning)}<br>Invoice #${d.data.invoiceId} • ${fmtKES(d.data.totalDueKES)}` : `✅ Invoice #${d.data.invoiceId} • ${d.data.consumptionUnits} m³ • ${fmtKES(d.data.totalDueKES)}`;
    toast('Invoice created ✓'); loadAll();
  } catch (err) { const o = $(outEl); o.classList.remove('hidden'); o.className = 'mt-4 rounded-xl px-4 py-3 text-sm font-medium bg-red-50 text-red-700 border border-red-100'; o.textContent = '❌ ' + err.message; }
}
$('reading-form').addEventListener('submit', (e) => { e.preventDefault(); submitReading('read-cust-id', 'read-meter-id', 'read-current', 'radar-output'); });
$('reading-form-2').addEventListener('submit', (e) => { e.preventDefault(); submitReading('r2-cust', 'r2-meter', 'r2-current', 'radar-output-2'); });
$('pay-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const d = await api('/api/pay-invoice', { method: 'POST', body: JSON.stringify({ invoiceId: parseInt($('pay-invoice-id').value), transactionRef: $('pay-ref').value, amountPaid: parseFloat($('pay-amount').value) }) });
    const o = $('pay-output'); o.classList.remove('hidden'); o.className = 'mt-3 rounded-xl px-4 py-3 text-sm font-medium bg-emerald-50 text-emerald-700 border border-emerald-100';
    o.textContent = `💰 Invoice #${d.data.invoiceId} marked PAID via ${d.data.transactionRef}`; toast('Payment posted ✓'); loadAll();
  } catch (err) { const o = $('pay-output'); o.classList.remove('hidden'); o.className = 'mt-3 rounded-xl px-4 py-3 text-sm font-medium bg-red-50 text-red-700 border border-red-100'; o.textContent = '❌ ' + err.message; }
});

// ---------- COLLECTION MONITOR ----------
$('monitor-apply')?.addEventListener('click', loadMonitor);
async function loadMonitor() {
  try {
    const pct = parseFloat($('monitor-threshold').value) || 90;
    const d = await api(`/api/revenue/monitor?threshold=${(pct / 100).toFixed(2)}`);
    const flagged = d.flaggedMonths + d.flaggedQuarters;
    $('monitor-kpis').innerHTML = [
      ['📊', 'Average meter payment / month', fmtKES(d.averageMeterPayment), 'bg-sky-100'],
      ['🎯', `Floor (${Math.round(d.threshold * 100)}% of avg)`, fmtKES(d.floor), 'bg-violet-100'],
      ['🚩', 'Under-collected months', d.flaggedMonths + ' of ' + d.monthsRecorded, d.flaggedMonths ? 'bg-red-100' : 'bg-emerald-100'],
      ['📉', 'Under-quota quarters', d.flaggedQuarters, flagged ? 'bg-red-100' : 'bg-emerald-100'],
    ].map(([i, l, v, bg]) => `<div class="kpi"><div class="kpi-icon ${bg}">${i}</div><div><p class="kpi-val !text-base">${v}</p><p class="kpi-lbl">${l}</p></div></div>`).join('');

    const months = d.months;
    makeChart('chart-monitor', {
      type: 'bar',
      data: {
        labels: months.map(m => `${String(m.period_month).padStart(2, '0')}/${m.period_year}`),
        datasets: [
          { type: 'bar', label: 'Meter payment (KES)', data: months.map(m => m.meter_payment), borderRadius: 6,
            backgroundColor: months.map(m => m.status === 'Under-collected' ? '#ef4444' : m.status === 'No data' ? '#cbd5e1' : '#0ea5e9') },
          { type: 'line', label: 'Average', data: months.map(() => d.averageMeterPayment), borderColor: '#0f172a', borderDash: [6, 4], pointRadius: 0, fill: false },
          { type: 'line', label: 'Flag floor', data: months.map(() => d.floor), borderColor: '#f97316', pointRadius: 0, fill: false },
        ],
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } },
    });

    const badge = (st) => `<span class="pill ${st === 'Under-collected' ? 'pill-overdue' : st === 'OK' ? 'pill-paid' : st === 'In progress' ? 'pill-partial' : 'pill-inactive'}">${st}</span>`;
    const dev = (v) => v === null ? '—' : `<span class="${v < 0 ? 'text-red-600' : 'text-emerald-600'} font-semibold">${v > 0 ? '+' : ''}${v}%</span>`;
    $('monitor-months').innerHTML = months.map(m => `<tr><td class="font-semibold">${new Date(Date.UTC(m.period_year, m.period_month - 1, 1)).toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })}</td><td>${m.meter_payment === null ? '—' : fmtKES(m.meter_payment)}</td><td>${dev(m.variancePct)}</td><td>${badge(m.status)}</td></tr>`).join('') || '<tr><td colspan="4" class="text-center text-slate-400 py-4">Import an Analysis workbook or the Sales PDF to see months</td></tr>';
    $('monitor-quarters').innerHTML = d.quarters.map(q => `<tr><td class="font-semibold">Q${q.quarter} ${q.period_year}</td><td>${fmtKES(q.total)}</td><td>${q.quota === null ? '—' : fmtKES(q.quota)}</td><td>${badge(q.status)}</td></tr>`).join('') || '<tr><td colspan="4" class="text-center text-slate-400 py-4">No quarterly reports yet</td></tr>';
  } catch (e) { console.error(e); }
}

// ---------- RECONCILIATION ----------
let reconItems = [];
const reconPill = (s) => ({ 'Confirmed': 'pill-paid', 'Mismatch': 'pill-overdue', 'Stale photo': 'pill-unpaid', 'Missing photo': 'pill-inactive' })[s] || 'pill-inactive';
async function loadReconcile() {
  try {
    const d = await api('/api/reconciliation');
    reconItems = d.items;
    const sm = d.summary;
    $('recon-kpis').innerHTML = [['👥', 'Meters', sm.total, 'bg-sky-100'], ['✅', 'Confirmed', sm.confirmed, 'bg-emerald-100'], ['⚠️', 'Mismatch', sm.mismatch, 'bg-red-100'], ['🕒', 'Stale photos', sm.stale, 'bg-amber-100'], ['📷', 'Missing photo', sm.missing, 'bg-slate-200']]
      .map(([i, l, v, bg]) => `<div class="kpi"><div class="kpi-icon ${bg}">${i}</div><div><p class="kpi-val">${v}</p><p class="kpi-lbl">${l}</p></div></div>`).join('');
    renderRecon();
  } catch (e) { console.error(e); }
}
function renderRecon() {
  const f = $('recon-filter').value, q = ($('recon-search').value || '').toLowerCase();
  const rows = reconItems.filter(r => (!f || r.status === f) && ((r.meterNumber + ' ' + (r.customerName || '')).toLowerCase().includes(q)));
  $('recon-body').innerHTML = rows.map(r => {
    const gauge = r.latestPhoto ? (r.latestPhoto.gaugeReading === null ? '<span class="text-slate-400">not noted</span>' : `<b>${Number(r.latestPhoto.gaugeReading).toLocaleString()}</b>${r.difference !== null && r.difference !== undefined ? ` <span class="text-xs ${r.difference > 0 ? 'text-red-600' : 'text-slate-500'}">(${r.difference > 0 ? '+' : ''}${r.difference})</span>` : ''}`) : '—';
    const when = r.latestPhoto ? `${new Date(r.latestPhoto.capturedAt).toLocaleDateString()} <span class="text-xs text-slate-400">· ${r.ageDays}d ago</span>` : '—';
    return `<tr>
      <td><span class="font-mono text-xs font-bold bg-slate-100 px-2 py-1 rounded-md">${esc(r.meterNumber)}</span></td>
      <td><p class="font-semibold text-slate-900">${esc(r.customerName || 'Unassigned')}</p><p class="text-xs text-slate-400">${esc(r.phone || '')}</p></td>
      <td>${Number(r.recordedReading).toLocaleString()}</td>
      <td>${gauge}</td>
      <td><span class="pill ${reconPill(r.status)}">${r.status}</span></td>
      <td class="text-xs">${when}</td>
      <td class="text-right whitespace-nowrap"><button class="btn-primary !py-2 !px-3 !text-xs" onclick="openCapture(${r.meterId})">📷 Capture</button> <button class="link ml-2" onclick="openGallery(${r.meterId})">Photos (${r.photoCount})</button></td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="text-center text-slate-400 py-6">No meters match</td></tr>';
}
$('recon-filter').addEventListener('change', renderRecon);
$('recon-search').addEventListener('input', renderRecon);

// ---- capture (live camera or native camera/file picker) ----
let capMeter = null, capFile = null, capStream = null;
const capModal = $('capture-modal');
function stopCamera() { if (capStream) { capStream.getTracks().forEach(t => t.stop()); capStream = null; } $('cap-video').srcObject = null; $('cap-video').classList.add('hidden'); $('cap-snap').classList.add('hidden'); }
function setPreview(file) {
  capFile = file;
  const url = URL.createObjectURL(file);
  const img = $('cap-preview'); img.src = url; img.classList.remove('hidden');
  $('cap-placeholder').classList.add('hidden'); $('cap-retake').classList.remove('hidden'); $('cap-save').disabled = false;
  stopCamera();
}
function resetCapture() {
  stopCamera(); capFile = null;
  const img = $('cap-preview'); if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  img.removeAttribute('src'); img.classList.add('hidden');
  $('cap-placeholder').classList.remove('hidden'); $('cap-retake').classList.add('hidden');
  $('cap-save').disabled = true; $('cap-error').classList.add('hidden'); $('cap-file').value = '';
}
window.openCapture = (meterId) => {
  const r = reconItems.find(x => x.meterId === meterId); if (!r) return;
  capMeter = meterId; resetCapture();
  $('cap-sub').textContent = `${r.meterNumber} · ${r.customerName || 'Unassigned client'} · recorded ${Number(r.recordedReading).toLocaleString()} units`;
  $('cap-gauge').value = ''; $('cap-note').value = '';
  capModal.classList.remove('hidden'); capModal.classList.add('flex');
};
function closeCapture() { stopCamera(); capModal.classList.add('hidden'); capModal.classList.remove('flex'); }
$('cap-close').addEventListener('click', closeCapture);
$('cap-cancel').addEventListener('click', closeCapture);
capModal.addEventListener('click', (e) => { if (e.target === capModal) closeCapture(); });
$('cap-open-cam').addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getUserMedia) return toast('Live camera not supported here — use "Choose / take photo".', false);
  try {
    capStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const v = $('cap-video'); v.srcObject = capStream; v.classList.remove('hidden'); $('cap-snap').classList.remove('hidden');
    $('cap-placeholder').classList.add('hidden');
  } catch (e) { toast('Camera permission denied or unavailable — use "Choose / take photo".', false); }
});
$('cap-snap').addEventListener('click', () => {
  const v = $('cap-video'); if (!v.videoWidth) return;
  const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  c.toBlob((b) => { if (b) setPreview(new File([b], `gauge-${Date.now()}.jpg`, { type: 'image/jpeg' })); }, 'image/jpeg', 0.92);
});
$('cap-file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) setPreview(f); });
$('cap-retake').addEventListener('click', () => { resetCapture(); });

// Downscale large phone photos so uploads stay small (max 1600px, JPEG q=0.8).
async function shrinkImage(file, maxDim = 1600, quality = 0.8) {
  if (file.size < 400 * 1024 && /jpeg|png|webp/.test(file.type)) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', quality));
    return new File([blob], 'gauge.jpg', { type: 'image/jpeg' });
  } finally { URL.revokeObjectURL(url); }
}
$('cap-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!capFile || !capMeter) return;
  const btn = $('cap-save'); btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const file = await shrinkImage(capFile);
    const fd = new FormData(); fd.append('photo', file, file.name);
    if ($('cap-gauge').value !== '') fd.append('gauge_reading', $('cap-gauge').value);
    if ($('cap-note').value.trim()) fd.append('note', $('cap-note').value.trim());
    const r = await fetch(`/api/meters/${capMeter}/photos`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Upload failed');
    closeCapture(); toast('Gauge photo saved ✓'); loadReconcile();
  } catch (err) { const el = $('cap-error'); el.textContent = err.message; el.classList.remove('hidden'); }
  finally { btn.disabled = !capFile; btn.textContent = 'Save photo'; }
});

// ---- gallery ----
let galUrls = [];
window.openGallery = async (meterId) => {
  const r = reconItems.find(x => x.meterId === meterId); if (!r) return;
  $('gal-title').textContent = `Photos · ${r.meterNumber}`;
  $('gal-sub').textContent = `${r.customerName || 'Unassigned client'} · recorded ${Number(r.recordedReading).toLocaleString()} units`;
  const grid = $('gal-grid'); grid.innerHTML = '<p class="text-sm text-slate-400 col-span-full">Loading…</p>';
  $('gallery-modal').classList.remove('hidden'); $('gallery-modal').classList.add('flex');
  try {
    const photos = await api(`/api/meters/${meterId}/photos`);
    galUrls.forEach(u => URL.revokeObjectURL(u)); galUrls = [];
    if (!photos.length) { grid.innerHTML = '<p class="text-sm text-slate-400 col-span-full">No photos yet — use Capture to add one.</p>'; return; }
    const cards = await Promise.all(photos.map(async (p) => {
      const res = await fetch(`/api/photos/${p.photo_id}`, { headers: { Authorization: `Bearer ${token}` } });
      const url = URL.createObjectURL(await res.blob()); galUrls.push(url);
      const gauge = p.gauge_reading === null ? 'gauge not noted' : `gauge ${Number(p.gauge_reading).toLocaleString()}`;
      return `<div class="rounded-xl overflow-hidden border bg-slate-50"><img src="${url}" class="w-full h-32 object-cover" alt="gauge"><div class="p-2 text-xs"><p class="font-bold text-slate-700">${new Date(p.captured_at).toLocaleString()}</p><p class="text-slate-500">${gauge}</p><p class="text-slate-400 truncate">${esc(p.captured_by || '')}${p.note ? ' · ' + esc(p.note) : ''}</p>${role === 'admin' ? `<button class="link !text-red-600 mt-1" onclick="delPhoto(${p.photo_id}, ${meterId})">Delete</button>` : ''}</div></div>`;
      }));
    grid.innerHTML = cards.join('');
  } catch (err) { grid.innerHTML = `<p class="text-sm text-red-600 col-span-full">${esc(err.message)}</p>`; }
};
function closeGallery() { $('gallery-modal').classList.add('hidden'); $('gallery-modal').classList.remove('flex'); galUrls.forEach(u => URL.revokeObjectURL(u)); galUrls = []; }
$('gal-close').addEventListener('click', closeGallery);
$('gallery-modal').addEventListener('click', (e) => { if (e.target.id === 'gallery-modal') closeGallery(); });
window.delPhoto = async (id, meterId) => { if (!confirm('Delete this photo?')) return; await api(`/api/photos/${id}`, { method: 'DELETE' }); await openGallery(meterId); loadReconcile(); };

// ---------- EXCEL / PDF IMPORT ----------
const templates = {
  analysis: null,
  invoices: { headers: ['full_name', 'phone', 'meter_number', 'previous_reading', 'current_reading', 'amount_due', 'status', 'due_date'], sample: ['Sandra Mwangi', '+254712345678', 'KAHUNGU-MTR-001', 140, 175.5, 2207.5, 'Unpaid', '2026-12-31'], help: 'Customers & meters are auto-created if missing. <code>amount_due</code> optional — tariff auto-calculated if blank. <code>status</code>: Paid / Unpaid / Partial / Overdue.' },
  customers: { headers: ['full_name', 'phone', 'email', 'address', 'account_number'], sample: ['Sandra Mwangi', '+254712345678', 'sandra@example.com', 'Kahungu, Nairobi', 'ACC-001'], help: 'Matched by phone or name — existing customers are reused, not duplicated.' },
  payments: { headers: ['invoice_id', 'transaction_reference', 'amount_paid', 'payment_method', 'payment_date'], sample: [1, 'RE567XY89Z', 2450, 'M-Pesa', '2026-11-20'], help: 'Marks the invoice as Paid. <code>payment_method</code>: M-Pesa / Cash / Bank / Card.' },
  expenses: { headers: ['category', 'description', 'amount', 'expense_date'], sample: ['Operations', 'Pump fuel', 8500, '2026-11-15'], help: 'Operational costs for profit calculations.' },
};
const ANALYSIS_HELP = `<p><b>Upload your existing files as they are</b> — no reformatting needed.</p>
<ul class="list-disc pl-5 space-y-1"><li><b>Analysis workbook (.xlsx):</b> every sheet is scanned. A <code>Month</code> header followed by <i>Direct sales</i>, <i>New connections</i> and <i>Meter payment</i> columns starts a monthly table. Blocks headed by <code>Q1 2024</code>, <code>Q2 2024</code>… are read as quarterly reports. Column positions don't matter.</li>
<li><b>Sales &amp; Quarterly Summary (.pdf):</b> dated monthly rows (e.g. <i>October 2026 7,000 16,840 86,400</i>) and the quarterly table are read automatically.</li>
<li>Re-importing an updated file overwrites the matching months and quarters, so corrections (e.g. a revised September) are safe.</li></ul>
<p class="text-xs text-slate-500">Undated monthly tables use the start year (or the earliest quarter label). Set it above if the detected year is wrong.</p>`;
function renderTemplateHelp() {
  const t = templates[importType];
  if (!t) { $('template-help').innerHTML = ANALYSIS_HELP; return; }
  $('template-help').innerHTML = `<p>${t.help}</p><p class="mt-2"><span class="font-bold text-slate-700">Columns:</span> <code class="bg-slate-100 px-1.5 py-0.5 rounded text-xs">${t.headers.join(', ')}</code></p>`;
}
document.querySelectorAll('#import-type-btns .chip').forEach(b => b.addEventListener('click', () => { document.querySelectorAll('#import-type-btns .chip').forEach(x => x.classList.remove('active')); b.classList.add('active'); importType = b.dataset.type; $('start-year-wrap').classList.toggle('hidden', importType !== 'analysis'); $('download-template').classList.toggle('hidden', importType === 'analysis'); renderTemplateHelp(); }));
renderTemplateHelp();
$('download-template').addEventListener('click', () => {
  const t = templates[importType]; if (!t) return; const ws = XLSX.utils.aoa_to_sheet([t.headers, t.sample]); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Template'); XLSX.writeFile(wb, `kahungu-${importType}-template.xlsx`);
});
const dz = $('drop-zone'), fi = $('file-input');
dz.addEventListener('click', () => fi.click());
dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('border-sky-500', 'bg-sky-50'); });
dz.addEventListener('dragleave', () => dz.classList.remove('border-sky-500', 'bg-sky-50'));
dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('border-sky-500', 'bg-sky-50'); if (e.dataTransfer.files[0]) uploadFile(e.dataTransfer.files[0]); });
fi.addEventListener('change', () => { if (fi.files[0]) uploadFile(fi.files[0]); });
async function uploadFile(file) {
  const out = $('import-result'); out.classList.remove('hidden'); out.className = 'mt-4 rounded-xl px-4 py-3 text-sm bg-sky-50 text-sky-800 border border-sky-100'; out.textContent = `⏳ Uploading ${file.name} as "${importType}"…`;
  try {
    const fd = new FormData(); fd.append('file', file);
    const sy = $('start-year').value.trim();
    const qs = `type=${importType}` + (importType === 'analysis' && sy ? `&startYear=${encodeURIComponent(sy)}` : '');
    const r = await fetch(`/api/finance/import?${qs}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Import failed');
    out.className = 'mt-4 rounded-xl px-4 py-3 text-sm bg-emerald-50 text-emerald-800 border border-emerald-100';
    if (d.type === 'analysis') {
      const x = d.detected || {};
      out.innerHTML = `✅ <b>Detected ${x.monthlyRows} monthly row(s) and ${x.quarterlyRows} quarter(s)</b> from ${d.format === 'pdf' ? 'the PDF report' : 'the workbook'}` +
        (x.years?.length ? ` — years ${x.years.join(', ')}` : '') + `. Saved to the revenue ledger.` +
        (d.warnings?.length ? `<br><span class="text-xs text-amber-700">⚠️ ${d.warnings.map(esc).join('<br>⚠️ ')}</span>` : '');
    } else {
      out.innerHTML = `✅ <b>${d.inserted} inserted</b>, ${d.skipped} skipped of ${d.total} rows.` + (d.errors?.length ? `<br><span class="text-xs">${d.errors.slice(0, 5).map(esc).join('<br>')}</span>` : '');
    }
    toast('Import complete ✓'); loadAll(); loadMonitor();
  } catch (err) { out.className = 'mt-4 rounded-xl px-4 py-3 text-sm bg-red-50 text-red-700 border border-red-100'; out.textContent = '❌ ' + err.message; }
}
async function loadImports() {
  try {
    const rows = await api('/api/finance/imports');
    $('imports-list').innerHTML = rows.slice(0, 8).map(r => `<div class="flex justify-between gap-2 rounded-lg bg-slate-50 border px-3 py-2"><span><b>${esc(r.import_type)}</b> • ${esc(r.filename || '')}</span><span class="text-slate-500">${r.rows_inserted}/${r.rows_total} ✓</span></div>`).join('') || '<p class="text-slate-400">No imports yet.</p>';
  } catch {}
}
