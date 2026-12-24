/* =========================================================================
 * Kahungu Water Supplies — Unified Responsive SPA Console
 * ========================================================================= */

// The session token lives in sessionStorage, so it is cleared when the tab closes and
// the user must sign in again. Older builds stored it in localStorage; drop that copy.
localStorage.removeItem('kahungu_token');

const state = {
    token: sessionStorage.getItem('kahungu_token') || null,
    user: null,
    permissions: {
        canView: true,
        canAdd: false,
        canEdit: false,
        canManipulate: false,
        canDelete: false,
        canViewLogs: false,
        canManageUsers: false
    },
    currentView: 'overview',
    customers: [],
    meters: [],
    invoices: [],
    transactions: [],
    importFile: null,
    importPreview: null,
    importMode: 'analysis',
    recon: { items: [] },
    gallery: { urls: [], meterId: null },
    capture: { meterId: null, file: null, stream: null },
    charts: {}
};

// =========================================================================
// UTILITIES
// =========================================================================

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatKES(val) {
    const num = parseFloat(val || 0);
    return `KES ${num.toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function formatDate(val) {
    if (!val) return '-';
    return String(val).slice(0, 10);
}

function formatDateTime(val) {
    if (!val) return '-';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);
    return d.toLocaleString('en-KE', {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const styles = {
        success: 'bg-emerald-900 text-emerald-50 border-emerald-700',
        error: 'bg-rose-900 text-rose-50 border-rose-700',
        warn: 'bg-amber-900 text-amber-50 border-amber-700',
        info: 'bg-slate-900 text-slate-50 border-slate-700'
    };
    const toast = document.createElement('div');
    toast.className = `toast-enter pointer-events-auto rounded-xl border px-4 py-3 text-xs font-medium shadow-lg flex items-center justify-between gap-3 ${styles[type] || styles.info}`;
    toast.innerHTML = `<span>${esc(message)}</span><button class="opacity-70 hover:opacity-100 font-bold" onclick="this.parentElement.remove()">✕</button>`;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 4500);
}

async function apiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (state.token) {
        headers['Authorization'] = `Bearer ${state.token}`;
    }
    if (!(options.body instanceof FormData) && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, { ...options, headers });
    const contentType = res.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
        const data = await res.json();
        if (!res.ok) {
            if (res.status === 401 && url !== '/api/auth/login') {
                handleLogout(false);
            }
            throw new Error(data.error || `Request failed (${res.status})`);
        }
        return data;
    }

    if (!res.ok) {
        throw new Error(`Request failed (${res.status})`);
    }
    return res;
}

// =========================================================================
// INITIALIZATION & AUTHENTICATION
// =========================================================================

document.addEventListener('DOMContentLoaded', async () => {
    setupAuthTabs();
    setupDropzone();

    if (state.token) {
        try {
            const me = await apiFetch('/api/auth/me');
            enterApp(me.user, me.permissions);
            return;
        } catch {
            sessionStorage.removeItem('kahungu_token');
            state.token = null;
        }
    }
});

function setupAuthTabs() {
    const tabSignin = document.getElementById('tab-signin');
    const tabSignup = document.getElementById('tab-signup');
    const loginForm = document.getElementById('login-form');
    const regForm = document.getElementById('register-form');

    tabSignin.addEventListener('click', () => {
        tabSignin.className = 'flex-1 pb-3 text-sm font-semibold border-b-2 border-sky-600 text-sky-600 transition';
        tabSignup.className = 'flex-1 pb-3 text-sm font-semibold border-b-2 border-transparent text-slate-500 hover:text-slate-800 transition';
        loginForm.classList.remove('hidden');
        regForm.classList.add('hidden');
        hideAuthMessages();
    });

    tabSignup.addEventListener('click', () => {
        tabSignup.className = 'flex-1 pb-3 text-sm font-semibold border-b-2 border-sky-600 text-sky-600 transition';
        tabSignin.className = 'flex-1 pb-3 text-sm font-semibold border-b-2 border-transparent text-slate-500 hover:text-slate-800 transition';
        regForm.classList.remove('hidden');
        loginForm.classList.add('hidden');
        hideAuthMessages();
    });
}

function hideAuthMessages() {
    document.getElementById('auth-error').classList.add('hidden');
    document.getElementById('auth-success').classList.add('hidden');
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAuthMessages();
    const errEl = document.getElementById('auth-error');
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;

    try {
        const res = await apiFetch('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ username, password })
        });
        state.token = res.token;
        sessionStorage.setItem('kahungu_token', res.token);

        const me = await apiFetch('/api/auth/me');
        enterApp(me.user, me.permissions);
        showToast(`Welcome back, ${me.user.fullName || me.user.username}`, 'success');
    } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
    }
});

document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAuthMessages();
    const errEl = document.getElementById('auth-error');
    const okEl = document.getElementById('auth-success');

    try {
        await apiFetch('/api/auth/register', {
            method: 'POST',
            body: JSON.stringify({
                fullName: document.getElementById('reg-fullname').value.trim(),
                username: document.getElementById('reg-username').value.trim(),
                password: document.getElementById('reg-password').value
            })
        });
        okEl.textContent = 'View-only account created! You can now sign in.';
        okEl.classList.remove('hidden');
        document.getElementById('register-form').reset();
        setTimeout(() => document.getElementById('tab-signin').click(), 900);
    } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
    }
});

document.getElementById('logout-btn').addEventListener('click', () => handleLogout(true));

function handleLogout(notify = true) {
    // Ends the session on the server as well (best effort), so the token stops working everywhere.
    if (notify && state.token) {
        fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${state.token}` } }).catch(() => {});
    }
    state.token = null;
    state.user = null;
    sessionStorage.removeItem('kahungu_token');
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('auth-gate').classList.remove('hidden');
    document.getElementById('login-form').reset();
    if (notify) showToast('Signed out cleanly.', 'info');
}

function enterApp(user, permissions) {
    state.user = user;
    state.permissions = permissions;

    document.getElementById('auth-gate').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');

    document.getElementById('sidebar-username').textContent = user.fullName || user.username;
    const rolePill = document.getElementById('sidebar-role-pill');
    const mobileBadge = document.getElementById('mobile-role-badge');
    const roleMap = {
        super_admin: { label: 'SUPER ADMIN', cls: 'bg-purple-500/20 text-purple-300 border border-purple-400/30' },
        admin: { label: 'ADMIN', cls: 'bg-sky-500/20 text-sky-300 border border-sky-400/30' },
        user: { label: 'USER (VIEW)', cls: 'bg-slate-600/40 text-slate-300 border border-slate-500/40' }
    };
    const roleStyle = roleMap[user.role] || roleMap.user;
    rolePill.textContent = roleStyle.label;
    rolePill.className = `inline-block mt-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${roleStyle.cls}`;
    mobileBadge.textContent = roleStyle.label;
    mobileBadge.className = `lg:hidden text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-full ${roleStyle.cls}`;

    applyRbacUiState();
    switchView('overview');
}

function applyRbacUiState() {
    const { canAdd, canViewLogs, canManageUsers } = state.permissions;

    const superNav = document.getElementById('superadmin-nav-section');
    if (canViewLogs || canManageUsers) {
        superNav.classList.remove('hidden');
    } else {
        superNav.classList.add('hidden');
    }

    const readonlyBanner = document.getElementById('readonly-banner');
    if (!canAdd) {
        readonlyBanner.classList.remove('hidden');
        readonlyBanner.classList.add('flex');
    } else {
        readonlyBanner.classList.add('hidden');
        readonlyBanner.classList.remove('flex');
    }

    document.querySelectorAll('[data-perm="add"]').forEach((el) => {
        if (canAdd) el.classList.remove('hidden');
        else el.classList.add('hidden');
    });
}

// =========================================================================
// NAVIGATION & VIEW ROUTER
// =========================================================================

const VIEW_META = {
    overview: { title: 'Overview & Analytics', subtitle: 'Revenue mix (2023–2026), cash flow & leak radar' },
    finance: { title: 'Financial Management', subtitle: 'Manage ledger entries, import Excel/CSV & export reports' },
    operations: { title: 'Water Operations', subtitle: 'Subscribers, meter hardware registry & leak telemetry' },
    invoices: { title: 'Invoices & Billing', subtitle: 'Billed utility statements and cash collection settlements' },
    logs: { title: 'System Audit Logs', subtitle: 'Tamper-evident security & data manipulation trail (Super Admin)' },
    reconcile: { title: 'Meter Reconciliation', subtitle: 'Gauge photos confirm each client\'s allocated meter and reading. Use Capture on a meter to take its gauge photo' },
    users: { title: 'Users & RBAC Control', subtitle: 'Provision staff accounts and assign permission roles' }
};

function toggleMobileSidebar(open) {
    const sidebar = document.getElementById('sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (open) {
        sidebar.classList.remove('-translate-x-full');
        backdrop.classList.remove('hidden');
    } else {
        sidebar.classList.add('-translate-x-full');
        backdrop.classList.add('hidden');
    }
}

function switchView(viewName) {
    if ((viewName === 'logs' || viewName === 'users') && !state.permissions.canViewLogs) {
        showToast('Access denied: Super Admin clearance required.', 'error');
        return;
    }

    state.currentView = viewName;
    toggleMobileSidebar(false);

    document.querySelectorAll('.view-panel').forEach((sec) => sec.classList.add('hidden'));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('.nav-item').forEach((btn) => {
        const active = btn.dataset.nav === viewName;
        btn.className = active
            ? 'nav-item w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-semibold bg-sky-600 text-white shadow-sm transition'
            : 'nav-item w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition';
    });

    document.querySelectorAll('.mobile-nav-item').forEach((btn) => {
        const active = btn.dataset.nav === viewName;
        btn.className = active
            ? 'mobile-nav-item flex flex-col items-center justify-center gap-1 text-[10px] font-bold text-sky-400'
            : 'mobile-nav-item flex flex-col items-center justify-center gap-1 text-[10px] font-medium text-slate-400 hover:text-slate-200';
    });

    const meta = VIEW_META[viewName] || VIEW_META.overview;
    document.getElementById('page-title').textContent = meta.title;
    document.getElementById('page-subtitle').textContent = meta.subtitle;

    refreshCurrentView();
}

function refreshCurrentView() {
    switch (state.currentView) {
        case 'overview':
            loadFinanceAnalytics();
            loadFinanceOverview();
            break;
        case 'finance':
            loadFinanceTransactions();
            loadImportBatches();
            loadCollectionMonitor();
            break;
        case 'reconcile':
            loadReconciliation();
            break;
        case 'operations':
            loadCustomers();
            loadMeters();
            break;
        case 'invoices':
            loadInvoices();
            break;
        case 'logs':
            loadSystemLogs();
            break;
        case 'users':
            loadUsers();
            break;
    }
}

async function refreshAllData(notify = false) {
    await refreshCurrentView();
    if (notify) showToast('Data refreshed.', 'success');
}

// =========================================================================
// VIEW 1: OVERVIEW & CHART.JS ANALYTICS
// =========================================================================

async function loadFinanceAnalytics() {
    const year = document.getElementById('overview-year-filter')?.value || 'all';
    try {
        const data = await apiFetch(`/api/finance/analytics?year=${encodeURIComponent(year)}`);
        const { kpis } = data;

        document.getElementById('kpi-total-income').textContent = formatKES(kpis.totalIncome);
        const meterSharePct = kpis.totalIncome > 0 ? Math.round((kpis.meterPaymentsTotal / kpis.totalIncome) * 1000) / 10 : 0;
        document.getElementById('kpi-meter-share').textContent = `Meter Payments: ${formatKES(kpis.meterPaymentsTotal)} (${meterSharePct}%)`;
        document.getElementById('kpi-total-expense').textContent = formatKES(kpis.totalExpense);
        document.getElementById('kpi-tx-count').textContent = `${kpis.transactionCount} ledger entries`;
        document.getElementById('kpi-net-balance').textContent = formatKES(kpis.netBalance);
        document.getElementById('kpi-profit-margin').textContent = `Operating Margin: ${kpis.profitMargin}%`;
        document.getElementById('kpi-unpaid').textContent = formatKES(kpis.unpaidReceivables);
        document.getElementById('kpi-ops-summary').textContent = `${kpis.activeMeters} Meters • ${kpis.leakAlerts} Leak Alert${kpis.leakAlerts === 1 ? '' : 's'}`;

        const leakBanner = document.getElementById('overview-leak-banner');
        if (kpis.leakAlerts > 0) {
            leakBanner.classList.remove('hidden');
            document.getElementById('overview-leak-title').textContent = `Water Leakage Radar: ${kpis.leakAlerts} Anomaly Alert${kpis.leakAlerts === 1 ? '' : 's'} Active`;
            document.getElementById('overview-leak-desc').textContent = `Consumption >= 2x historical cycle average detected. Inspect flagged invoices and verify meter lines.`;
        } else {
            leakBanner.classList.add('hidden');
        }

        renderCashflowChart(data.monthlySeries);
        renderRevenueMixChart(data.revenueMix);
        renderQuarterlyChart(data.quarterlySeries);
        renderRevenueExpenseChart(data.kpis);
        renderWaterTrendChart(data.waterConsumptionSeries);
        renderAnnualSummaryTable(data.annualSummary);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function destroyChart(key) {
    if (state.charts[key]) {
        state.charts[key].destroy();
        delete state.charts[key];
    }
}

function renderCashflowChart(series) {
    destroyChart('cashflow');
    const ctx = document.getElementById('chart-cashflow');
    state.charts.cashflow = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: series.map((s) => s.month),
            datasets: [
                {
                    label: 'Meter Payments',
                    data: series.map((s) => s.meterPayments),
                    backgroundColor: 'rgba(2, 132, 199, 0.88)',
                    stack: 'inflow',
                    borderRadius: 3
                },
                {
                    label: 'Direct Sales',
                    data: series.map((s) => s.directSales),
                    backgroundColor: 'rgba(245, 158, 11, 0.85)',
                    stack: 'inflow',
                    borderRadius: 3
                },
                {
                    type: 'line',
                    label: 'Expenses',
                    data: series.map((s) => s.expense),
                    borderColor: '#f43f5e',
                    backgroundColor: 'rgba(244, 63, 94, 0.1)',
                    borderWidth: 2,
                    tension: 0.3,
                    pointRadius: 2
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } },
            scales: {
                x: { stacked: true, ticks: { maxRotation: 45, font: { size: 10 } } },
                y: {
                    stacked: true,
                    beginAtZero: true,
                    ticks: { callback: (v) => `${Math.round(v / 1000)}k` }
                }
            }
        }
    });
}

function renderRevenueMixChart(mix) {
    destroyChart('revenueMix');
    const ctx = document.getElementById('chart-revenue-mix');
    const colors = ['#0284c7', '#10b981', '#f59e0b', '#8b5cf6'];
    state.charts.revenueMix = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: mix.map((m) => `${m.stream} (${m.share}%)`),
            datasets: [{
                data: mix.map((m) => m.total),
                backgroundColor: colors,
                borderWidth: 2,
                borderColor: '#ffffff'
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '62%',
            plugins: {
                legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } }
            }
        }
    });
}

function renderQuarterlyChart(quarters) {
    destroyChart('quarterly');
    const ctx = document.getElementById('chart-quarterly');
    state.charts.quarterly = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: quarters.map((q) => q.quarter),
            datasets: [
                {
                    label: 'Meter Payments',
                    data: quarters.map((q) => q.meterPayments),
                    backgroundColor: '#0284c7',
                    stack: 'q'
                },
                {
                    label: 'Direct Sales',
                    data: quarters.map((q) => q.directSales),
                    backgroundColor: '#f59e0b',
                    stack: 'q'
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } },
            scales: {
                x: { stacked: true, ticks: { font: { size: 10 } } },
                y: { stacked: true, beginAtZero: true, ticks: { callback: (v) => `${Math.round(v / 1000)}k` } }
            }
        }
    });
}

function renderRevenueExpenseChart(kpis) {
    destroyChart('expensesCat');
    const ctx = document.getElementById('chart-expenses-cat');
    const income = Number(kpis.totalIncome) || 0;
    const expense = Number(kpis.totalExpense) || 0;
    const total = income + expense;
    const empty = total === 0;
    state.charts.expensesCat = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: empty ? ['No data'] : ['Revenue', 'Expenses'],
            datasets: [{
                data: empty ? [1] : [income, expense],
                backgroundColor: empty ? ['#e2e8f0'] : ['#10b981', '#f43f5e'],
                borderWidth: 2,
                borderColor: '#ffffff'
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '62%',
            plugins: {
                legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } },
                tooltip: {
                    callbacks: {
                        label: (c) => `${c.label}: ${formatKES(c.raw)} (${total ? Math.round((c.raw / total) * 1000) / 10 : 0}%)`
                    }
                }
            }
        }
    });
}

function renderWaterTrendChart(series) {
    destroyChart('waterTrend');
    const ctx = document.getElementById('chart-water-trend');
    state.charts.waterTrend = new Chart(ctx, {
        type: 'line',
        data: {
            labels: series.map((s) => s.month),
            datasets: [
                {
                    label: 'Billed (KES)',
                    data: series.map((s) => s.amountBilled),
                    borderColor: '#0ea5e9',
                    backgroundColor: 'rgba(14, 165, 233, 0.14)',
                    fill: true,
                    tension: 0.35,
                    yAxisID: 'y'
                },
                {
                    label: 'Units (m³)',
                    data: series.map((s) => s.unitsConsumed),
                    borderColor: '#6366f1',
                    borderDash: [5, 5],
                    tension: 0.35,
                    yAxisID: 'y1'
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } },
            scales: {
                y: { position: 'left', beginAtZero: true },
                y1: { position: 'right', beginAtZero: true, grid: { drawOnChartArea: false } }
            }
        }
    });
}

function renderAnnualSummaryTable(rows) {
    const tbody = document.getElementById('annual-summary-tbody');
    if (!rows || rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400">No annual data available.</td></tr>`;
        return;
    }

    const totals = rows.reduce((acc, r) => ({
        directSales: acc.directSales + r.directSales,
        newConnections: acc.newConnections + r.newConnections,
        meterPayments: acc.meterPayments + r.meterPayments,
        totalIncome: acc.totalIncome + r.totalIncome,
        totalExpense: acc.totalExpense + r.totalExpense
    }), { directSales: 0, newConnections: 0, meterPayments: 0, totalIncome: 0, totalExpense: 0 });

    tbody.innerHTML = rows.map((r) => `
        <tr class="hover:bg-slate-50">
            <td class="px-4 py-3 font-bold text-slate-900">${r.year}${r.year === 2026 ? ' <span class="text-[10px] font-semibold text-sky-600">(YTD)</span>' : ''}</td>
            <td class="px-4 py-3 text-right text-slate-600">${r.directSales.toLocaleString()}</td>
            <td class="px-4 py-3 text-right text-slate-600">${r.newConnections.toLocaleString()}</td>
            <td class="px-4 py-3 text-right font-semibold text-sky-700">${r.meterPayments.toLocaleString()}</td>
            <td class="px-4 py-3 text-right font-bold text-slate-900">${r.totalIncome.toLocaleString()}</td>
            <td class="px-4 py-3 text-right text-rose-600">${r.totalExpense.toLocaleString()}</td>
            <td class="px-4 py-3 text-right font-semibold ${r.yoyChange === null ? 'text-slate-400' : r.yoyChange >= 0 ? 'text-emerald-600' : 'text-amber-600'}">
                ${r.yoyChange === null ? '—' : `${r.yoyChange > 0 ? '+' : ''}${r.yoyChange}%`}
            </td>
        </tr>
    `).join('') + `
        <tr class="bg-slate-50 font-bold text-slate-900 border-t-2 border-slate-200">
            <td class="px-4 py-3">Total</td>
            <td class="px-4 py-3 text-right">${totals.directSales.toLocaleString()}</td>
            <td class="px-4 py-3 text-right">${totals.newConnections.toLocaleString()}</td>
            <td class="px-4 py-3 text-right text-sky-700">${totals.meterPayments.toLocaleString()}</td>
            <td class="px-4 py-3 text-right text-emerald-700">${totals.totalIncome.toLocaleString()}</td>
            <td class="px-4 py-3 text-right text-rose-700">${totals.totalExpense.toLocaleString()}</td>
            <td class="px-4 py-3 text-right text-slate-400">—</td>
        </tr>
    `;
}

// =========================================================================
// VIEW 2: FINANCIAL LEDGER & SPREADSHEET IMPORT/EXPORT
// =========================================================================

async function loadFinanceTransactions() {
    const search = document.getElementById('fin-search').value.trim();
    const type = document.getElementById('fin-filter-type').value;
    const year = document.getElementById('fin-filter-year').value;
    const status = document.getElementById('fin-filter-status').value;

    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (type !== 'all') params.set('type', type);
    if (year !== 'all') params.set('year', year);
    if (status !== 'all') params.set('status', status);

    try {
        const rows = await apiFetch(`/api/finance/transactions?${params.toString()}`);
        state.transactions = rows;

        const totalIn = rows.filter((r) => r.type === 'income').reduce((s, r) => s + parseFloat(r.amount), 0);
        const totalOut = rows.filter((r) => r.type === 'expense').reduce((s, r) => s + parseFloat(r.amount), 0);
        document.getElementById('fin-summary-line').textContent =
            `${rows.length} entries • Income: ${formatKES(totalIn)} • Expenses: ${formatKES(totalOut)} • Net: ${formatKES(totalIn - totalOut)}`;

        const tbody = document.getElementById('finance-table-body');
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">No financial transactions match your filters.</td></tr>`;
            return;
        }

        const { canEdit, canManipulate, canDelete } = state.permissions;

        tbody.innerHTML = rows.map((tx) => {
            const isIncome = tx.type === 'income';
            const typeBadge = isIncome
                ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">Income</span>`
                : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">Expense</span>`;

            const statusCls = tx.status === 'Reconciled'
                ? 'bg-purple-50 text-purple-700 border-purple-200'
                : tx.status === 'Pending'
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-sky-50 text-sky-700 border-sky-200';

            const isProtected = tx.status === 'Reconciled' || tx.source === 'billing_payment';
            const allowEdit = canEdit && (!isProtected || canManipulate);

            return `
                <tr class="hover:bg-slate-50/80 transition">
                    <td class="px-3 sm:px-4 py-3 font-mono-code text-[11px] sm:text-xs text-slate-600 whitespace-nowrap">
                        <div>${esc(formatDate(tx.transaction_date))}</div>
                        <div class="sm:hidden mt-1">${typeBadge}</div>
                    </td>
                    <td class="px-3 sm:px-4 py-3 hidden sm:table-cell">${typeBadge}</td>
                    <td class="px-3 sm:px-4 py-3 max-w-[180px] sm:max-w-xs">
                        <div class="font-semibold text-slate-900 truncate">${esc(tx.category)}</div>
                        <div class="text-[11px] text-slate-500 truncate" title="${esc(tx.description)}">${esc(tx.description)}</div>
                    </td>
                    <td class="px-3 sm:px-4 py-3 text-xs text-slate-500 hidden md:table-cell">
                        <div>${esc(tx.payment_method)}</div>
                        ${tx.reference_code ? `<div class="font-mono-code text-[11px] text-slate-400">${esc(tx.reference_code)}</div>` : ''}
                    </td>
                    <td class="px-3 sm:px-4 py-3 hidden sm:table-cell"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusCls}">${esc(tx.status)}</span></td>
                    <td class="px-3 sm:px-4 py-3 text-right font-mono-code font-bold tabular-nums ${isIncome ? 'text-emerald-700' : 'text-rose-700'} whitespace-nowrap">
                        ${isIncome ? '+' : '-'}${esc(formatKES(tx.amount))}
                    </td>
                    <td class="px-3 sm:px-4 py-3 text-right whitespace-nowrap space-x-2">
                        ${allowEdit ? `<button onclick="openFinanceModal(${tx.transaction_id})" class="text-sky-600 hover:text-sky-800 font-semibold text-xs">Edit</button>` : ''}
                        ${canDelete ? `<button onclick="deleteFinanceTransaction(${tx.transaction_id})" class="text-rose-600 hover:text-rose-800 font-semibold text-xs">Delete</button>` : ''}
                        ${!allowEdit && !canDelete ? `<span class="text-[11px] text-slate-400">${isProtected && canEdit ? 'Locked' : 'View'}</span>` : ''}
                    </td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function loadImportBatches() {
    try {
        const batches = await apiFetch('/api/finance/imports');
        const tbody = document.getElementById('import-batches-body');
        if (batches.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400">No spreadsheets imported yet.</td></tr>`;
            return;
        }
        const { canManipulate } = state.permissions;
        tbody.innerHTML = batches.map((b) => `
            <tr class="hover:bg-slate-50">
                <td class="px-3 sm:px-4 py-3 font-mono-code text-slate-500">#${b.batch_id}</td>
                <td class="px-3 sm:px-4 py-3 font-semibold text-slate-800 truncate max-w-[140px]">${esc(b.filename)}</td>
                <td class="px-3 sm:px-4 py-3">${b.row_count}</td>
                <td class="px-3 sm:px-4 py-3 text-emerald-700 font-medium hidden sm:table-cell">${esc(formatKES(b.total_income))}</td>
                <td class="px-3 sm:px-4 py-3 text-rose-700 font-medium hidden sm:table-cell">${esc(formatKES(b.total_expense))}</td>
                <td class="px-3 sm:px-4 py-3 hidden md:table-cell">${esc(b.imported_by)}</td>
                <td class="px-3 sm:px-4 py-3 text-right">
                    ${canManipulate
                        ? `<button onclick="rollbackImportBatch(${b.batch_id}, '${esc(b.filename)}')" class="text-rose-600 hover:text-rose-800 font-semibold">Rollback</button>`
                        : `<span class="text-slate-400">Super Admin</span>`}
                </td>
            </tr>
        `).join('');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function openFinanceModal(txId = null) {
    const existing = txId ? state.transactions.find((t) => t.transaction_id === txId) : null;
    const isSuper = state.permissions.canManipulate;

    openGenericModal(existing ? `Edit Financial Entry #${txId}` : 'Add Financial Transaction', `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Date</label>
                <input type="date" id="m-fin-date" value="${existing ? formatDate(existing.transaction_date) : new Date().toISOString().slice(0, 10)}" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Type</label>
                <select id="m-fin-type" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
                    <option value="income" ${existing?.type === 'income' ? 'selected' : ''}>Income</option>
                    <option value="expense" ${existing?.type === 'expense' ? 'selected' : ''}>Expense</option>
                </select>
            </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Category</label>
                <input type="text" id="m-fin-category" list="fin-cat-suggestions" value="${esc(existing?.category || '')}" placeholder="e.g. Meter Payments" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
                <datalist id="fin-cat-suggestions">
                    <option value="Meter Payments"><option value="New Connections"><option value="Direct Sales">
                    <option value="Electricity & Pumping"><option value="Maintenance & Repairs"><option value="Staff Salaries">
                    <option value="Equipment & Pipes"><option value="Chemicals & Treatment"><option value="Office & Admin">
                </datalist>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Amount (KES)</label>
                <input type="number" step="0.01" min="0.01" id="m-fin-amount" value="${existing ? existing.amount : ''}" placeholder="15000.00" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
            </div>
        </div>
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Description</label>
            <input type="text" id="m-fin-desc" value="${esc(existing?.description || '')}" placeholder="Detailed description of transaction" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Method</label>
                <select id="m-fin-method" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
                    ${['M-Pesa', 'Bank Transfer', 'Cash', 'Cheque', 'Card'].map((m) => `<option value="${m}" ${existing?.payment_method === m ? 'selected' : ''}>${m}</option>`).join('')}
                </select>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Reference</label>
                <input type="text" id="m-fin-ref" value="${esc(existing?.reference_code || '')}" placeholder="REF-123" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Status</label>
                <select id="m-fin-status" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
                    <option value="Completed" ${existing?.status === 'Completed' ? 'selected' : ''}>Completed</option>
                    <option value="Pending" ${existing?.status === 'Pending' ? 'selected' : ''}>Pending</option>
                    ${isSuper ? `<option value="Reconciled" ${existing?.status === 'Reconciled' ? 'selected' : ''}>Reconciled (Locked)</option>` : ''}
                </select>
            </div>
        </div>
    `, async () => {
        const payload = {
            transactionDate: document.getElementById('m-fin-date').value,
            type: document.getElementById('m-fin-type').value,
            category: document.getElementById('m-fin-category').value,
            amount: parseFloat(document.getElementById('m-fin-amount').value),
            description: document.getElementById('m-fin-desc').value,
            paymentMethod: document.getElementById('m-fin-method').value,
            referenceCode: document.getElementById('m-fin-ref').value,
            status: document.getElementById('m-fin-status').value
        };
        if (existing) {
            await apiFetch(`/api/finance/transactions/${existing.transaction_id}`, { method: 'PUT', body: JSON.stringify(payload) });
            showToast('Transaction updated.', 'success');
        } else {
            await apiFetch('/api/finance/transactions', { method: 'POST', body: JSON.stringify(payload) });
            showToast('Transaction recorded.', 'success');
        }
        loadFinanceTransactions();
    });
}

async function deleteFinanceTransaction(id) {
    if (!confirm('Delete this financial transaction permanently?')) return;
    try {
        await apiFetch(`/api/finance/transactions/${id}`, { method: 'DELETE' });
        showToast('Transaction deleted.', 'success');
        loadFinanceTransactions();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function rollbackImportBatch(batchId, filename) {
    if (!confirm(`Rollback batch #${batchId} (${filename}) and delete all transactions created by it?`)) return;
    try {
        await apiFetch(`/api/finance/imports/${batchId}`, { method: 'DELETE' });
        showToast(`Batch #${batchId} rolled back.`, 'success');
        loadFinanceTransactions();
        loadImportBatches();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function downloadWithAuth(url, filename) {
    try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${state.token}` } });
        if (!res.ok) throw new Error('Download failed.');
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objectUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(objectUrl);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function downloadTemplate(format, template = 'ledger') {
    downloadWithAuth(`/api/finance/template?format=${format}&template=${template}`, `kahungu_${template}_template.${format}`);
}

function downloadFinanceExport(format) {
    downloadWithAuth(`/api/finance/export?format=${format}`, `kahungu_financial_ledger.${format}`);
}

// =========================================================================
// SPREADSHEET IMPORT WIZARD
// =========================================================================

function openSpreadsheetImportModal() {
    state.importFile = null;
    state.importPreview = null;
    document.getElementById('analysis-result').classList.add('hidden');
    setImportMode(state.importMode || 'analysis');
    document.getElementById('import-file-input').value = '';
    document.getElementById('import-file-label').textContent = 'Tap or drag & drop an Excel / CSV spreadsheet';
    document.getElementById('import-preview-section').classList.add('hidden');
    document.getElementById('commit-import-btn').disabled = true;

    const modal = document.getElementById('import-modal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function setImportMode(mode) {
    state.importMode = mode;
    const on = 'px-3 py-1.5 rounded-lg bg-slate-900 text-white shadow-sm';
    const off = 'px-3 py-1.5 rounded-lg text-slate-600 hover:text-slate-900';
    document.getElementById('import-mode-analysis').className = mode === 'analysis' ? on : off;
    document.getElementById('import-mode-ledger').className = mode === 'ledger' ? on : off;
    document.getElementById('analysis-year-wrap').classList.toggle('hidden', mode !== 'analysis');
    document.getElementById('analysis-help').classList.toggle('hidden', mode !== 'analysis');
    document.getElementById('import-file-input').accept = mode === 'analysis' ? '.xlsx,.xls,.csv,.pdf' : '.xlsx,.xls,.csv';
    document.getElementById('import-file-label').textContent = mode === 'analysis'
        ? 'Tap or drag & drop the Analysis workbook or Sales PDF'
        : 'Tap or drag & drop an Excel / CSV spreadsheet';
    document.getElementById('import-preview-section').classList.toggle('hidden', mode === 'analysis' || !state.importPreview);
}

// Sales analysis: the server finds the Month tables and quarter blocks itself and writes them to the ledger.
async function runAnalysisImport(file) {
    const box = document.getElementById('analysis-result');
    const showBox = (cls, html) => { box.className = `text-sm rounded-xl px-4 py-3 border ${cls}`; box.innerHTML = html; };
    showBox('bg-sky-50 border-sky-200 text-sky-900', `Reading <b>${esc(file.name)}</b>…`);
    document.getElementById('import-file-label').textContent = `Selected: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
    const formData = new FormData();
    formData.append('file', file);
    const startYear = document.getElementById('analysis-start-year').value.trim();
    const qs = startYear ? `?startYear=${encodeURIComponent(startYear)}` : '';
    try {
        const d = await apiFetch(`/api/revenue/import-analysis${qs}`, { method: 'POST', body: formData });
        const x = d.detected || {};
        const warn = (d.warnings || []).map((w) => `<div class="text-xs text-amber-800">⚠ ${esc(w)}</div>`).join('');
        showBox('bg-emerald-50 border-emerald-200 text-emerald-900',
            `<b>Imported ${esc(d.filename)}</b> (${d.format === 'pdf' ? 'PDF report' : 'workbook'}).<br>` +
            `Found <b>${x.monthlyRows}</b> monthly row(s) and <b>${x.quarterlyRows}</b> quarter(s)` +
            (x.years?.length ? `, years ${x.years.join(', ')}` : '') + '.<br>' +
            `Ledger: ${x.ledgerInserted} added, ${x.ledgerUpdated} updated.` + (warn ? `<div class="mt-2 space-y-1">${warn}</div>` : ''));
        showToast('Sales analysis imported.', 'success');
        await Promise.allSettled([loadFinanceTransactions(), loadImportBatches(), loadCollectionMonitor(), loadFinanceAnalytics()]);
    } catch (err) {
        showBox('bg-rose-50 border-rose-200 text-rose-800', `❌ ${esc(err.message)}`);
    }
}

function closeImportModal() {
    const modal = document.getElementById('import-modal');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
}

function setupDropzone() {
    const dropzone = document.getElementById('import-dropzone');
    const fileInput = document.getElementById('import-file-input');

    fileInput.addEventListener('change', (e) => {
        if (e.target.files?.[0]) handleSelectedSpreadsheet(e.target.files[0]);
    });

    dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dropzone-active');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dropzone-active'));
    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dropzone-active');
        if (e.dataTransfer.files?.[0]) handleSelectedSpreadsheet(e.dataTransfer.files[0]);
    });
}

async function handleSelectedSpreadsheet(file, customMapping = null) {
    if (state.importMode === 'analysis') return runAnalysisImport(file);
    state.importFile = file;
    document.getElementById('import-file-label').textContent = `Selected: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;

    const formData = new FormData();
    formData.append('file', file);
    if (customMapping) {
        formData.append('mapping', JSON.stringify(customMapping));
    }

    try {
        const preview = await apiFetch('/api/finance/import/preview', { method: 'POST', body: formData });
        state.importPreview = preview;
        renderImportPreview(preview);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function reparseImportPreview() {
    if (!state.importFile) return;
    const mapping = {};
    ['date', 'type', 'category', 'description', 'amount', 'reference_code', 'payment_method', 'status'].forEach((field) => {
        const sel = document.getElementById(`map-${field}`);
        if (sel && sel.value) mapping[field] = sel.value;
    });
    handleSelectedSpreadsheet(state.importFile, mapping);
}

function renderImportPreview(preview) {
    document.getElementById('import-preview-section').classList.remove('hidden');

    const formatBadge = document.getElementById('import-format-badge');
    const mapWrapper = document.getElementById('import-mapping-wrapper');
    if (preview.detectedFormat === 'kahungu_monthly_matrix') {
        formatBadge.textContent = 'Detected Format: Kahungu Monthly Revenue Matrix (Direct Sales, New Connections, Meter Payment) — automatically unpivoted into stream rows.';
        mapWrapper.classList.add('hidden');
    } else {
        formatBadge.textContent = 'Detected Format: Standard Financial Ledger (Income / Expense rows).';
        mapWrapper.classList.remove('hidden');
    }

    const fields = [
        { key: 'date', label: 'Date' },
        { key: 'type', label: 'Type (Inc/Exp)' },
        { key: 'category', label: 'Category' },
        { key: 'description', label: 'Description' },
        { key: 'amount', label: 'Amount' },
        { key: 'reference_code', label: 'Reference' },
        { key: 'payment_method', label: 'Method' },
        { key: 'status', label: 'Status' }
    ];

    document.getElementById('import-mapping-grid').innerHTML = fields.map((f) => `
        <div>
            <label class="block text-[11px] font-semibold text-slate-500 mb-1">${f.label}</label>
            <select id="map-${f.key}" class="w-full px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs">
                <option value="">-- Ignore --</option>
                ${preview.headers.map((h) => `<option value="${esc(h)}" ${preview.mapping[f.key] === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}
            </select>
        </div>
    `).join('');

    document.getElementById('import-stats-bar').innerHTML = `
        <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
            <div class="text-[11px] text-emerald-700 font-semibold">Valid Entries</div>
            <div class="text-lg font-extrabold text-emerald-800">${preview.validCount}</div>
        </div>
        <div class="p-3 rounded-xl bg-rose-50 border border-rose-200">
            <div class="text-[11px] text-rose-700 font-semibold">Skipped / Errors</div>
            <div class="text-lg font-extrabold text-rose-800">${preview.errorCount}</div>
        </div>
        <div class="p-3 rounded-xl bg-sky-50 border border-sky-200">
            <div class="text-[11px] text-sky-700 font-semibold">Income Total</div>
            <div class="text-sm font-extrabold text-sky-900 mt-1">${formatKES(preview.totalIncome)}</div>
        </div>
        <div class="p-3 rounded-xl bg-amber-50 border border-amber-200">
            <div class="text-[11px] text-amber-700 font-semibold">Expense Total</div>
            <div class="text-sm font-extrabold text-amber-900 mt-1">${formatKES(preview.totalExpense)}</div>
        </div>
    `;

    const errBox = document.getElementById('import-errors-box');
    if (preview.errors.length > 0) {
        errBox.classList.remove('hidden');
        errBox.innerHTML = `<strong>Validation Notes (${preview.errorCount} skipped rows):</strong>` +
            preview.errors.slice(0, 5).map((e) => `<div>Row ${e.rowNumber}: ${esc(e.issues.join('; '))}</div>`).join('');
    } else {
        errBox.classList.add('hidden');
    }

    document.getElementById('import-preview-tbody').innerHTML = preview.previewRows.map((r) => `
        <tr>
            <td class="px-3 py-2 font-mono-code">${esc(r.transaction_date)}</td>
            <td class="px-3 py-2 font-semibold ${r.type === 'income' ? 'text-emerald-700' : 'text-rose-700'}">${esc(r.type)}</td>
            <td class="px-3 py-2">${esc(r.category)}</td>
            <td class="px-3 py-2">${esc(r.description)}</td>
            <td class="px-3 py-2 text-right font-mono-code font-semibold">${esc(formatKES(r.amount))}</td>
        </tr>
    `).join('');

    const commitBtn = document.getElementById('commit-import-btn');
    commitBtn.disabled = preview.validCount === 0;
    commitBtn.textContent = `Import ${preview.validCount} Valid Rows`;
}

async function commitSpreadsheetImport() {
    if (!state.importFile) return;
    const formData = new FormData();
    formData.append('file', state.importFile);

    if (state.importPreview?.detectedFormat !== 'kahungu_monthly_matrix') {
        const mapping = {};
        ['date', 'type', 'category', 'description', 'amount', 'reference_code', 'payment_method', 'status'].forEach((field) => {
            const sel = document.getElementById(`map-${field}`);
            if (sel && sel.value) mapping[field] = sel.value;
        });
        formData.append('mapping', JSON.stringify(mapping));
    }

    try {
        const res = await apiFetch('/api/finance/import', { method: 'POST', body: formData });
        closeImportModal();
        showToast(`Successfully imported ${res.importedCount} transactions!`, 'success');
        loadFinanceTransactions();
        loadImportBatches();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

// =========================================================================
// VIEW 3: WATER OPERATIONS (CUSTOMERS, METERS & TELEMETRY)
// =========================================================================

async function loadCustomers() {
    const search = document.getElementById('cust-search')?.value.trim() || '';
    try {
        const rows = await apiFetch(`/api/customers${search ? `?search=${encodeURIComponent(search)}` : ''}`);
        state.customers = rows;

        const { canEdit, canDelete } = state.permissions;
        const tbody = document.getElementById('customers-table-body');
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">No customers found.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((c) => `
            <tr class="hover:bg-slate-50">
                <td class="px-3 sm:px-4 py-3 font-mono-code text-xs text-slate-500 hidden sm:table-cell">${esc(c.account_number || `#${c.customer_id}`)}</td>
                <td class="px-3 sm:px-4 py-3">
                    <div class="font-semibold text-slate-900">${esc(c.full_name)}</div>
                    <div class="text-[11px] text-slate-500">${esc(c.phone)} <span class="sm:hidden">&bull; ${esc(c.account_number || '')}</span></div>
                </td>
                <td class="px-3 sm:px-4 py-3 text-xs text-slate-500 hidden md:table-cell">${esc(c.location || '-')}</td>
                <td class="px-3 sm:px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700">${esc(c.status || 'Active')}</span></td>
                <td class="px-3 sm:px-4 py-3 text-right space-x-2 whitespace-nowrap">
                    ${canEdit ? `<button onclick="openCustomerModal(${c.customer_id})" class="text-sky-600 hover:text-sky-800 font-semibold text-xs">Edit</button>` : ''}
                    ${canDelete ? `<button onclick="deleteCustomer(${c.customer_id})" class="text-rose-600 hover:text-rose-800 font-semibold text-xs">Delete</button>` : ''}
                    ${!canEdit && !canDelete ? '<span class="text-xs text-slate-400">View</span>' : ''}
                </td>
            </tr>
        `).join('');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function loadMeters() {
    try {
        const rows = await apiFetch('/api/meters');
        state.meters = rows;

        const select = document.getElementById('read-meter-select');
        if (select) {
            select.innerHTML = rows.map((m) =>
                `<option value="${m.meter_id}" data-cust="${m.customer_id}">${esc(m.meter_number)} — ${esc(m.full_name || 'Unassigned')} (Last: ${m.last_reading_value})</option>`
            ).join('');
        }

        const { canAdd, canEdit, canDelete } = state.permissions;
        const tbody = document.getElementById('meters-table-body');
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">No meters registered.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((m) => `
            <tr class="hover:bg-slate-50">
                <td class="px-3 sm:px-4 py-3">
                    <span class="font-mono-code text-xs font-bold bg-slate-100 px-2 py-1 rounded-md">${esc(m.meter_number)}</span>
                    <div class="sm:hidden text-[11px] text-slate-500 mt-1">${esc(m.full_name || `Customer #${m.customer_id}`)}</div>
                </td>
                <td class="px-3 sm:px-4 py-3 font-medium hidden sm:table-cell">${esc(m.full_name || `Customer #${m.customer_id}`)}</td>
                <td class="px-3 sm:px-4 py-3 font-mono-code text-xs font-semibold text-sky-700">${parseFloat(m.last_reading_value).toLocaleString()} units</td>
                <td class="px-3 sm:px-4 py-3 hidden sm:table-cell"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-700">${esc(m.status || 'Active')}</span></td>
                <td class="px-3 sm:px-4 py-3 text-right space-x-2 whitespace-nowrap">
                    ${canAdd ? `<button onclick="openCaptureModal(${m.meter_id})" class="text-emerald-700 hover:text-emerald-900 font-semibold text-xs">Photo</button>` : ''}
                    ${canEdit ? `<button onclick="openMeterModal(${m.meter_id})" class="text-sky-600 hover:text-sky-800 font-semibold text-xs">Edit</button>` : ''}
                    ${canDelete ? `<button onclick="deleteMeter(${m.meter_id})" class="text-rose-600 hover:text-rose-800 font-semibold text-xs">Delete</button>` : ''}
                    ${!canEdit && !canDelete ? '<span class="text-xs text-slate-400">View</span>' : ''}
                </td>
            </tr>
        `).join('');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

// Opens the Record Meter Reading form, which creates the invoice.
function goToInvoiceGenerator() {
    switchView('operations');
    document.getElementById('reading-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.getElementById('read-current')?.focus();
}

function openCustomerModal(customerId = null) {
    const existing = customerId ? state.customers.find((c) => c.customer_id === customerId) : null;
    openGenericModal(existing ? `Edit Customer #${customerId}` : 'Register New Customer', `
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Full Name</label>
            <input type="text" id="m-cust-name" value="${esc(existing?.full_name || '')}" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Phone Number</label>
                <input type="text" id="m-cust-phone" value="${esc(existing?.phone || '')}" placeholder="+254712345678" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Account Number</label>
                <input type="text" id="m-cust-acct" value="${esc(existing?.account_number || '')}" placeholder="Auto if blank" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
            </div>
        </div>
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Service Location / Zone</label>
            <input type="text" id="m-cust-loc" value="${esc(existing?.location || '')}" placeholder="Kahungu North" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
        </div>
    `, async () => {
        const payload = {
            fullName: document.getElementById('m-cust-name').value,
            phone: document.getElementById('m-cust-phone').value,
            accountNumber: document.getElementById('m-cust-acct').value,
            location: document.getElementById('m-cust-loc').value
        };
        if (existing) {
            await apiFetch(`/api/customers/${existing.customer_id}`, { method: 'PUT', body: JSON.stringify(payload) });
            showToast('Customer updated.', 'success');
        } else {
            await apiFetch('/api/customers', { method: 'POST', body: JSON.stringify(payload) });
            showToast('Customer registered.', 'success');
        }
        loadCustomers();
        loadMeters();
    });
}

// Bulk import: Excel or CSV with Account number, Full name, Phone (required), Location, Status.
function openCustomerImportModal() {
    openGenericModal('Import customers', `
        <div class="text-xs text-slate-600 space-y-2">
            <p>Columns: <b>Account number</b> (optional), <b>Full name</b> and <b>Phone</b> (required), <b>Location</b> and <b>Status</b> (optional).</p>
            <p>A row whose account number already exists updates that customer, so you can re-import an updated sheet. Format the phone column as text in Excel so leading zeros are kept.</p>
            <div class="flex gap-4 pt-1">
                <button type="button" onclick="downloadCustomerTemplate('xlsx')" class="text-sky-700 hover:text-sky-900 font-semibold">Download Excel template</button>
                <button type="button" onclick="downloadCustomerTemplate('csv')" class="text-sky-700 hover:text-sky-900 font-semibold">Download CSV template</button>
            </div>
        </div>
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">File (.xlsx, .xls or .csv, up to 4 MB)</label>
            <input type="file" id="cust-import-file" accept=".xlsx,.xls,.csv" class="w-full text-xs">
        </div>`,
        importCustomers, 'Import');
}

function downloadCustomerTemplate(format) {
    downloadWithAuth(`/api/customers/import/template?format=${format}`, `customers_template.${format}`);
}

async function importCustomers() {
    const file = document.getElementById('cust-import-file')?.files?.[0];
    if (!file) throw new Error('Choose a file first.');
    const body = new FormData();
    body.append('file', file);
    const res = await fetch('/api/customers/import', { method: 'POST', headers: { Authorization: `Bearer ${state.token}` }, body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const detail = (data.errors || []).slice(0, 3).map((e) => `row ${e.row}: ${e.error}`).join(' · ');
        throw new Error([data.error || `Import failed (${res.status})`, detail].filter(Boolean).join(' '));
    }
    const skipped = data.skipped ? `, ${data.skipped} row${data.skipped === 1 ? '' : 's'} skipped` : '';
    const firstSkip = data.errors?.[0] ? ` First: row ${data.errors[0].row}, ${data.errors[0].error}` : '';
    showToast(`${data.inserted} added, ${data.updated} updated${skipped}.${firstSkip}`, data.skipped ? 'info' : 'success');
    loadCustomers();
}

async function deleteCustomer(id) {
    if (!confirm('Delete this customer and all linked meters/invoices?')) return;
    try {
        await apiFetch(`/api/customers/${id}`, { method: 'DELETE' });
        showToast('Customer deleted.', 'success');
        loadCustomers();
        loadMeters();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function openMeterModal(meterId = null) {
    const existing = meterId ? state.meters.find((m) => m.meter_id === meterId) : null;
    const isSuper = state.permissions.canManipulate;

    openGenericModal(existing ? `Edit Meter #${meterId}` : 'Register Water Meter', `
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Meter Serial Number</label>
            <input type="text" id="m-mtr-num" value="${esc(existing?.meter_number || '')}" placeholder="KHG-MTR-010" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
        </div>
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Assigned Customer</label>
            <select id="m-mtr-cust" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
                ${state.customers.map((c) => `<option value="${c.customer_id}" ${existing?.customer_id === c.customer_id ? 'selected' : ''}>${esc(c.full_name)} (${esc(c.account_number || c.customer_id)})</option>`).join('')}
            </select>
        </div>
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">
                ${existing ? 'Baseline Reading Override (Super Admin Only)' : 'Initial Reading Baseline'}
            </label>
            <input type="number" step="0.01" id="m-mtr-base" value="${existing ? existing.last_reading_value : '0'}" ${existing && !isSuper ? 'disabled' : ''} class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs disabled:bg-slate-100 disabled:text-slate-400">
        </div>
    `, async () => {
        const payload = {
            meterNumber: document.getElementById('m-mtr-num').value,
            customerId: parseInt(document.getElementById('m-mtr-cust').value, 10)
        };
        if (!existing || isSuper) {
            payload.lastReadingValue = parseFloat(document.getElementById('m-mtr-base').value || 0);
        }
        if (existing) {
            await apiFetch(`/api/meters/${existing.meter_id}`, { method: 'PUT', body: JSON.stringify(payload) });
            showToast('Meter updated.', 'success');
        } else {
            await apiFetch('/api/meters', { method: 'POST', body: JSON.stringify(payload) });
            showToast('Meter registered.', 'success');
        }
        loadMeters();
    });
}

async function deleteMeter(id) {
    if (!confirm('Delete this water meter?')) return;
    try {
        await apiFetch(`/api/meters/${id}`, { method: 'DELETE' });
        showToast('Meter deleted.', 'success');
        loadMeters();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

document.getElementById('reading-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const sel = document.getElementById('read-meter-select');
    const meterId = parseInt(sel.value, 10);
    const customerId = parseInt(sel.options[sel.selectedIndex]?.dataset.cust, 10);
    const currentReading = parseFloat(document.getElementById('read-current').value);
    const output = document.getElementById('radar-output');

    try {
        const res = await apiFetch('/api/meter-reading', {
            method: 'POST',
            body: JSON.stringify({ customerId, meterId, currentReading })
        });
        output.classList.remove('hidden', 'bg-rose-50', 'text-rose-800', 'bg-sky-50', 'text-sky-800');
        if (res.data.leakDetected) {
            output.classList.add('bg-rose-50', 'text-rose-800');
            output.innerHTML = `<strong>⚠️ LEAK ALERT:</strong> ${esc(res.warning)}<br>Invoice #${res.data.invoiceId} • Due: ${formatKES(res.data.totalDueKES)}`;
            showToast('Leak anomaly flagged on invoice!', 'warn');
        } else {
            output.classList.add('bg-sky-50', 'text-sky-800');
            output.innerHTML = `<strong>✅ Invoice #${res.data.invoiceId} Created</strong><br>Usage: ${res.data.consumptionUnits} units • Due: ${formatKES(res.data.totalDueKES)}`;
            showToast('Meter reading recorded & invoice generated.', 'success');
        }
        document.getElementById('reading-form').reset();
        loadMeters();
    } catch (err) {
        output.classList.remove('hidden', 'bg-sky-50', 'text-sky-800');
        output.classList.add('bg-rose-50', 'text-rose-800');
        output.textContent = err.message;
    }
});

// =========================================================================
// VIEW 4: INVOICES & PAYMENT SETTLEMENT
// =========================================================================

// Downloads the PDF invoice. Requires an admin or super admin session.
async function downloadInvoicePdf(invoiceId) {
    try {
        const res = await fetch(`/api/invoices/${invoiceId}/pdf`, {
            headers: { Authorization: `Bearer ${state.token}` }
        });
        if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data.error || `Could not create the PDF (${res.status}).`);
        }
        const url = URL.createObjectURL(await res.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = `invoice-${invoiceId}.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function loadInvoices() {
    const status = document.getElementById('inv-filter-status')?.value || 'All';
    const search = document.getElementById('inv-search')?.value.trim() || '';
    const params = new URLSearchParams();
    if (status !== 'All') params.set('status', status);
    if (search) params.set('search', search);

    try {
        const res = await apiFetch(`/api/invoices?${params.toString()}`);
        state.invoices = res.records;

        document.getElementById('inv-kpi-total').textContent = formatKES(res.summary.total);
        document.getElementById('inv-kpi-paid').textContent = formatKES(res.summary.paid);
        document.getElementById('inv-kpi-unpaid').textContent = formatKES(res.summary.unpaid);
        document.getElementById('inv-kpi-leaks').textContent = res.summary.leak_alerts;

        const { canAdd, canManipulate, canDelete } = state.permissions;
        const tbody = document.getElementById('invoices-table-body');
        if (res.records.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400">No invoices found.</td></tr>`;
            return;
        }

        tbody.innerHTML = res.records.map((inv) => {
            const statusPill = inv.status === 'Paid'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : inv.status === 'Voided'
                    ? 'bg-slate-100 text-slate-600 border-slate-300'
                    : 'bg-amber-50 text-amber-700 border-amber-200';
            return `
                <tr class="hover:bg-slate-50">
                    <td class="px-3 sm:px-4 py-3 font-mono-code font-bold">#${inv.invoice_id}</td>
                    <td class="px-3 sm:px-4 py-3">
                        <div class="font-semibold text-slate-900">${esc(inv.full_name || `Cust #${inv.customer_id}`)}</div>
                        <div class="font-mono-code text-[11px] text-slate-500">${esc(inv.meter_number || `#${inv.meter_id}`)}</div>
                    </td>
                    <td class="px-3 sm:px-4 py-3 text-xs text-slate-500 hidden md:table-cell">${inv.previous_reading} &rarr; ${inv.current_reading}</td>
                    <td class="px-3 sm:px-4 py-3 text-xs whitespace-nowrap">
                        ${inv.consumption} m&sup3;
                        ${inv.leak_detected ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-bold text-[10px]">LEAK</span>' : ''}
                    </td>
                    <td class="px-3 sm:px-4 py-3 text-right font-mono-code font-bold tabular-nums whitespace-nowrap">${esc(formatKES(inv.amount_due))}</td>
                    <td class="px-3 sm:px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusPill}">${esc(inv.status)}</span></td>
                    <td class="px-3 sm:px-4 py-3 text-right space-x-2 whitespace-nowrap">
                        ${canAdd ? `<button onclick="downloadInvoicePdf(${inv.invoice_id})" class="text-sky-700 hover:text-sky-900 font-semibold text-xs">PDF</button>` : ''}
                        ${canAdd && inv.status === 'Unpaid' ? `<button onclick="openPayInvoiceModal(${inv.invoice_id}, ${inv.amount_due})" class="text-emerald-600 hover:text-emerald-800 font-semibold text-xs">Pay</button>` : ''}
                        ${canManipulate ? `<button onclick="openOverrideInvoiceModal(${inv.invoice_id}, '${esc(inv.status)}')" class="text-purple-600 hover:text-purple-800 font-semibold text-xs">Override</button>` : ''}
                        ${canDelete ? `<button onclick="deleteInvoice(${inv.invoice_id})" class="text-rose-600 hover:text-rose-800 font-semibold text-xs">Delete</button>` : ''}
                    </td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function openPayInvoiceModal(invoiceId, amountDue) {
    openGenericModal(`Settle Invoice #${invoiceId}`, `
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Transaction Reference (M-Pesa / Bank)</label>
            <input type="text" id="m-pay-ref" placeholder="e.g., MPESA-TX8910" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Amount Paid (KES)</label>
                <input type="number" step="0.01" id="m-pay-amt" value="${amountDue}" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Method</label>
                <select id="m-pay-method" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
                    <option value="M-Pesa">M-Pesa</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Cash">Cash</option>
                </select>
            </div>
        </div>
    `, async () => {
        await apiFetch('/api/pay-invoice', {
            method: 'POST',
            body: JSON.stringify({
                invoiceId,
                transactionRef: document.getElementById('m-pay-ref').value,
                amountPaid: parseFloat(document.getElementById('m-pay-amt').value),
                paymentMethod: document.getElementById('m-pay-method').value
            })
        });
        showToast(`Invoice #${invoiceId} settled & synced to Financial Ledger.`, 'success');
        loadInvoices();
    });
}

function openOverrideInvoiceModal(invoiceId, currentStatus) {
    openGenericModal(`Super Admin Override — Invoice #${invoiceId}`, `
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Target Invoice Status</label>
            <select id="m-inv-status" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
                <option value="Unpaid" ${currentStatus === 'Unpaid' ? 'selected' : ''}>Unpaid</option>
                <option value="Paid" ${currentStatus === 'Paid' ? 'selected' : ''}>Paid</option>
                <option value="Voided" ${currentStatus === 'Voided' ? 'selected' : ''}>Voided</option>
            </select>
        </div>
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Audit Reason</label>
            <input type="text" id="m-inv-reason" placeholder="Reason for manual status manipulation" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
        </div>
    `, async () => {
        await apiFetch(`/api/invoices/${invoiceId}/status`, {
            method: 'PATCH',
            body: JSON.stringify({
                status: document.getElementById('m-inv-status').value,
                reason: document.getElementById('m-inv-reason').value
            })
        });
        showToast(`Invoice #${invoiceId} status overridden.`, 'success');
        loadInvoices();
    });
}

async function deleteInvoice(id) {
    if (!confirm(`Delete invoice #${id} permanently?`)) return;
    try {
        await apiFetch(`/api/invoices/${id}`, { method: 'DELETE' });
        showToast('Invoice deleted.', 'success');
        loadInvoices();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

// =========================================================================
// VIEW 5: SYSTEM LOGS (SUPER ADMIN ONLY)
// =========================================================================

async function loadSystemLogs() {
    const severity = document.getElementById('log-severity')?.value || 'ALL';
    const search = document.getElementById('log-search')?.value.trim() || '';
    const params = new URLSearchParams({ severity, limit: '150' });
    if (search) params.set('search', search);

    try {
        const res = await apiFetch(`/api/logs?${params.toString()}`);
        document.getElementById('log-kpi-total').textContent = res.stats.total_events;
        document.getElementById('log-kpi-critical').textContent = res.stats.critical_events;
        document.getElementById('log-kpi-security').textContent = res.stats.security_events;
        document.getElementById('log-kpi-warn').textContent = res.stats.warning_events;

        const tbody = document.getElementById('logs-table-body');
        if (res.logs.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400">No system logs matching filters.</td></tr>`;
            return;
        }
        tbody.innerHTML = res.logs.map((l) => {
            const sevCls = {
                CRITICAL: 'bg-purple-100 text-purple-800',
                SECURITY: 'bg-rose-100 text-rose-800',
                WARN: 'bg-amber-100 text-amber-800',
                INFO: 'bg-slate-100 text-slate-700'
            }[l.severity] || 'bg-slate-100 text-slate-700';

            const detailsStr = typeof l.details === 'string' ? l.details : JSON.stringify(l.details || {});
            return `
                <tr class="hover:bg-slate-50">
                    <td class="px-3 sm:px-4 py-2.5 text-slate-500 whitespace-nowrap">${esc(formatDateTime(l.created_at))}</td>
                    <td class="px-3 sm:px-4 py-2.5"><span class="px-2 py-0.5 rounded font-bold text-[10px] ${sevCls}">${esc(l.severity)}</span></td>
                    <td class="px-3 sm:px-4 py-2.5"><span class="font-semibold text-slate-800">${esc(l.actor_username)}</span> <span class="text-slate-400">(${esc(l.actor_role)})</span></td>
                    <td class="px-3 sm:px-4 py-2.5 font-semibold text-sky-700">${esc(l.action)}</td>
                    <td class="px-3 sm:px-4 py-2.5 text-slate-600 hidden md:table-cell">${esc(l.entity_type || '-')}${l.entity_id ? ` #${esc(l.entity_id)}` : ''}</td>
                    <td class="px-3 sm:px-4 py-2.5 text-slate-500 max-w-xs truncate hidden lg:table-cell" title="${esc(detailsStr)}">${esc(detailsStr)}</td>
                    <td class="px-3 sm:px-4 py-2.5 text-slate-400 hidden lg:table-cell">${esc(l.ip_address || '-')}</td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

// =========================================================================
// VIEW 6: USERS & RBAC (SUPER ADMIN ONLY)
// =========================================================================

async function loadUsers() {
    try {
        const users = await apiFetch('/api/users');
        state.usersList = users;
        const tbody = document.getElementById('users-table-body');
        tbody.innerHTML = users.map((u) => {
            const roleBadge = {
                super_admin: 'bg-purple-100 text-purple-800',
                admin: 'bg-sky-100 text-sky-800',
                user: 'bg-slate-100 text-slate-700'
            }[u.role] || 'bg-slate-100 text-slate-700';

            return `
                <tr class="hover:bg-slate-50">
                    <td class="px-3 sm:px-4 py-3">
                        <div class="font-mono-code font-semibold text-slate-900">${esc(u.username)}</div>
                        <div class="sm:hidden text-[11px] text-slate-500">${esc(u.full_name || '-')}</div>
                    </td>
                    <td class="px-3 sm:px-4 py-3 hidden sm:table-cell">${esc(u.full_name || '-')}</td>
                    <td class="px-3 sm:px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-bold uppercase ${roleBadge}">${esc(u.role)}</span></td>
                    <td class="px-3 sm:px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${u.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}">${u.is_active ? 'Active' : 'Disabled'}</span></td>
                    <td class="px-3 sm:px-4 py-3 text-xs text-slate-500 hidden md:table-cell">${esc(formatDateTime(u.last_login_at))}</td>
                    <td class="px-3 sm:px-4 py-3 text-right space-x-2 whitespace-nowrap">
                        <button onclick="openUserModal(${u.user_id})" class="text-sky-600 hover:text-sky-800 font-semibold text-xs">Edit</button>
                        ${u.user_id !== state.user.userId ? `<button onclick="signOutUser(${u.user_id}, '${esc(u.username)}')" class="text-amber-600 hover:text-amber-800 font-semibold text-xs">Sign out</button>` : ''}
                        ${u.user_id !== state.user.userId ? `<button onclick="deleteUser(${u.user_id}, '${esc(u.username)}')" class="text-rose-600 hover:text-rose-800 font-semibold text-xs">Delete</button>` : ''}
                    </td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function openUserModal(userId = null) {
    const existing = userId ? (state.usersList || []).find((u) => u.user_id === userId) : null;
    openGenericModal(existing ? `Edit User: ${existing.username}` : 'Provision Staff Account', `
        ${!existing ? `
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Username</label>
            <input type="text" id="m-usr-name" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
        </div>` : ''}
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Full Name</label>
            <input type="text" id="m-usr-full" value="${esc(existing?.full_name || '')}" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">RBAC Role</label>
                <select id="m-usr-role" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
                    <option value="user" ${existing?.role === 'user' ? 'selected' : ''}>User (View Only)</option>
                    <option value="admin" ${existing?.role === 'admin' ? 'selected' : ''}>Admin (Add &amp; Edit)</option>
                    <option value="super_admin" ${existing?.role === 'super_admin' ? 'selected' : ''}>Super Admin (Full Control)</option>
                </select>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Account Status</label>
                <select id="m-usr-active" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
                    <option value="true" ${existing?.is_active !== false ? 'selected' : ''}>Active</option>
                    <option value="false" ${existing?.is_active === false ? 'selected' : ''}>Disabled</option>
                </select>
            </div>
        </div>
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">${existing ? 'Reset Password (leave blank to keep current)' : 'Initial Password (min 6 chars)'}</label>
            <input type="password" id="m-usr-pass" minlength="6" ${existing ? '' : 'required'} class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs">
        </div>
    `, async () => {
        const payload = {
            fullName: document.getElementById('m-usr-full').value,
            role: document.getElementById('m-usr-role').value,
            isActive: document.getElementById('m-usr-active').value === 'true'
        };
        const pass = document.getElementById('m-usr-pass').value;
        if (pass) payload.password = pass;

        if (existing) {
            await apiFetch(`/api/users/${existing.user_id}`, { method: 'PUT', body: JSON.stringify(payload) });
            showToast('User account updated.', 'success');
        } else {
            payload.username = document.getElementById('m-usr-name').value;
            await apiFetch('/api/users', { method: 'POST', body: JSON.stringify(payload) });
            showToast('User provisioned.', 'success');
        }
        loadUsers();
    });
}

async function deleteUser(id, username) {
    if (!confirm(`Delete user "${username}"?`)) return;
    try {
        await apiFetch(`/api/users/${id}`, { method: 'DELETE' });
        showToast('User deleted.', 'success');
        loadUsers();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

// =========================================================================
// GENERIC MODAL HELPER
// =========================================================================

let activeModalSubmitHandler = null;

function openGenericModal(title, fieldsHtml, onSubmit, submitLabel = 'Save Changes') {
    document.getElementById('generic-modal-title').textContent = title;
    document.getElementById('generic-modal-fields').innerHTML = fieldsHtml;
    document.getElementById('generic-modal-submit').textContent = submitLabel;
    activeModalSubmitHandler = onSubmit;
    const modal = document.getElementById('generic-modal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function closeGenericModal() {
    const modal = document.getElementById('generic-modal');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    activeModalSubmitHandler = null;
}

document.getElementById('generic-modal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeModalSubmitHandler) return;
    try {
        await activeModalSubmitHandler();
        closeGenericModal();
    } catch (err) {
        showToast(err.message, 'error');
    }
});



// =========================================================================
// OVERVIEW: MONTHLY & QUARTERLY FIGURES + EXCEL IMPORT
// =========================================================================

const finOverview = { mode: 'monthly', data: null, parsed: null };
const MONTH_LOOKUP = { january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12 };
const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function setFinanceOverviewMode(mode) {
    finOverview.mode = mode;
    document.getElementById('fin-ov-mode-monthly').className = mode === 'monthly' ? 'px-3 py-2 bg-sky-600 text-white transition' : 'px-3 py-2 bg-white text-slate-600 hover:bg-slate-50 transition';
    document.getElementById('fin-ov-mode-quarterly').className = mode === 'quarterly' ? 'px-3 py-2 bg-sky-600 text-white transition' : 'px-3 py-2 bg-white text-slate-600 hover:bg-slate-50 transition';
    renderFinanceOverview();
}

// Zero and missing values are shown softly, so real dips stand out from missing data.
function finCell(v) {
    if (v === null || v === undefined) return '<span class="text-gray-400">—</span>';
    if (Number(v) === 0) return '<span class="text-gray-400">0</span>';
    return `<span class="text-slate-700">${Number(v).toLocaleString()}</span>`;
}

function renderFinanceOverview() {
    const d = finOverview.data;
    if (!d) return;
    const k = d.kpis;
    const kes = (v) => `KES ${Number(v || 0).toLocaleString()}`;
    document.getElementById('fin-ov-total').textContent = kes(k.grand_total);
    document.getElementById('fin-ov-meter').textContent = kes(k.meter_payment_total);
    document.getElementById('fin-ov-direct').textContent = kes(k.direct_sales_total);
    document.getElementById('fin-ov-new').textContent = kes(k.new_connections_total);

    const multiYear = d.year === 'all';
    const body = document.getElementById('fin-ov-table');
    const rows = finOverview.mode === 'monthly' ? d.monthly : d.quarterly;
    document.getElementById('fin-ov-label-head').textContent = finOverview.mode === 'monthly' ? 'Month' : 'Quarter';
    if (!rows.length) {
        body.innerHTML = '<tr><td colspan="5" class="px-3 py-4 text-center text-slate-400">No figures yet. Import the monthly Excel file to fill this in.</td></tr>';
        return;
    }
    body.innerHTML = rows.map((r) => {
        const label = finOverview.mode === 'monthly'
            ? `${MONTH_NAMES_SHORT[r.month_num - 1]}${multiYear ? ' ' + r.year : ''}`
            : `Q${r.quarter}${multiYear ? ' ' + r.year : ''}`;
        return `<tr>
            <td class="px-3 py-2 font-semibold text-slate-800 whitespace-nowrap">${esc(label)}</td>
            <td class="px-3 py-2 text-right whitespace-nowrap">${finCell(r.direct_sales)}</td>
            <td class="px-3 py-2 text-right whitespace-nowrap">${finCell(r.new_connections)}</td>
            <td class="px-3 py-2 text-right whitespace-nowrap">${finCell(r.meter_payment)}</td>
            <td class="px-3 py-2 text-right whitespace-nowrap font-bold text-slate-900">${finCell(r.total_revenue)}</td>
        </tr>`;
    }).join('');
}

async function loadFinanceOverview() {
    const sel = document.getElementById('fin-ov-year');
    if (!sel) return;
    try {
        finOverview.data = await apiFetch(`/api/finance/overview?year=${encodeURIComponent(sel.value)}`);
        renderFinanceOverview();
    } catch (err) {
        document.getElementById('fin-ov-table').innerHTML = `<tr><td colspan="5" class="px-3 py-4 text-center text-rose-700">${esc(err.message)}</td></tr>`;
    }
}

function openMonthlyImport() {
    finOverview.parsed = null;
    document.getElementById('monthly-import-file').value = '';
    document.getElementById('monthly-import-status').textContent = '';
    document.getElementById('monthly-import-preview').classList.add('hidden');
    document.getElementById('monthly-import-preview-body').innerHTML = '';
    document.getElementById('monthly-import-confirm').disabled = true;
    const modal = document.getElementById('monthly-import-modal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function closeMonthlyImport() {
    const modal = document.getElementById('monthly-import-modal');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
}

// Turns a cell into a number: blank -> 0, commas and KES stripped. Returns NaN for text.
function finNumber(v) {
    if (v === null || v === undefined || String(v).trim() === '') return 0;
    return Number(String(v).replace(/[,\sKES]/gi, ''));
}

// Reads the first sheet, finds the header row and the columns by name, fills the year down,
// and returns clean rows: { year, month_num, month_name, direct_sales, new_connections, meter_payment }.
function parseMonthlyRows(aoa) {
    const norm = (v) => String(v ?? '').trim().toLowerCase();
    const headerIdx = aoa.findIndex((row) => row.some((c) => norm(c) === 'month') && row.some((c) => /direct/.test(norm(c))));
    if (headerIdx < 0) throw new Error('No header row found. Expected columns named Year, Month, Direct sales, New connections and Meter payment.');
    const header = aoa[headerIdx].map(norm);
    const col = (test) => header.findIndex((h) => test(h));
    const cYear = col((h) => h === 'year');
    const cMonth = col((h) => h === 'month');
    const cDirect = col((h) => h.includes('direct'));
    const cNew = col((h) => h.includes('connection'));
    const cMeter = col((h) => h.includes('meter'));
    if (cYear < 0) throw new Error('No Year column found.');

    const rows = [];
    const warnings = [];
    let year = null;
    for (const row of aoa.slice(headerIdx + 1)) {
        if (!row || row.every((c) => String(c ?? '').trim() === '')) continue;
        const y = finNumber(row[cYear]);
        if (Number.isFinite(y) && y >= 2000 && y <= 2100) year = y;   // forward-fill the year
        const monthText = String(row[cMonth] ?? '').trim().toLowerCase();
        const monthNum = MONTH_LOOKUP[monthText];
        const amounts = [row[cDirect], row[cNew], row[cMeter]].map(finNumber);
        if ([row[cDirect], row[cNew], row[cMeter]].every((c) => String(c ?? '').trim() === '')) continue; // no numbers at all
        if (!monthNum) { warnings.push(`Skipped "${row[cMonth]}": not a month name.`); continue; }
        if (!year) { warnings.push(`Skipped ${row[cMonth]}: no year above it.`); continue; }
        if (amounts.some((a) => !Number.isFinite(a) || a < 0)) { warnings.push(`Skipped ${row[cMonth]} ${year}: an amount is not a number.`); continue; }
        rows.push({ year, month_num: monthNum, month_name: MONTH_NAMES_SHORT[monthNum - 1], direct_sales: amounts[0], new_connections: amounts[1], meter_payment: amounts[2] });
    }
    return { rows, warnings };
}

async function previewMonthlyFile(file) {
    const status = document.getElementById('monthly-import-status');
    const preview = document.getElementById('monthly-import-preview');
    const confirmBtn = document.getElementById('monthly-import-confirm');
    finOverview.parsed = null;
    confirmBtn.disabled = true;
    preview.classList.add('hidden');
    if (!file) return;
    if (typeof XLSX === 'undefined') { status.textContent = 'The Excel reader did not load. Check the connection and reload.'; return; }
    try {
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null, raw: true });
        const { rows, warnings } = parseMonthlyRows(aoa);
        if (!rows.length) throw new Error('No rows with figures were found.');
        finOverview.parsed = rows;
        status.innerHTML = `<b>${rows.length}</b> month(s) ready. Showing the first 5.` + (warnings.length ? `<div class="text-amber-700 mt-1">${warnings.map(esc).join('<br>')}</div>` : '');
        document.getElementById('monthly-import-preview-body').innerHTML = rows.slice(0, 5).map((r) => `<tr>
            <td class="px-3 py-2">${r.year}</td><td class="px-3 py-2">${r.month_name}</td>
            <td class="px-3 py-2 text-right">${r.direct_sales.toLocaleString()}</td>
            <td class="px-3 py-2 text-right">${r.new_connections.toLocaleString()}</td>
            <td class="px-3 py-2 text-right">${r.meter_payment.toLocaleString()}</td></tr>`).join('');
        preview.classList.remove('hidden');
        confirmBtn.disabled = false;
    } catch (err) {
        status.innerHTML = `<span class="text-rose-700">${esc(err.message)}</span>`;
    }
}

async function confirmMonthlyImport() {
    if (!finOverview.parsed) return;
    const btn = document.getElementById('monthly-import-confirm');
    btn.disabled = true;
    try {
        const res = await apiFetch('/api/finance/monthly-import', { method: 'POST', body: JSON.stringify({ rows: finOverview.parsed }) });
        showToast(`Imported ${res.importedCount} month(s).`, 'success');
        closeMonthlyImport();
        loadFinanceOverview();
        loadFinanceAnalytics();
    } catch (err) {
        showToast(err.message, 'error');
        btn.disabled = false;
    }
}

// =========================================================================
// COLLECTION MONITOR (meter payments vs average, quarterly quota)
// =========================================================================

async function loadCollectionMonitor() {
    if (!state.token) return;
    const pct = parseFloat(document.getElementById('monitor-threshold')?.value) || 90;
    const win = document.getElementById('monitor-window')?.value || '';
    const qs = new URLSearchParams({ threshold: (pct / 100).toFixed(2) });
    if (win) qs.set('months', win);
    try {
        const d = await apiFetch(`/api/revenue/monitor?${qs}`);
        const tile = (icon, label, value, tone) => `
            <div class="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
                <div class="w-9 h-9 rounded-lg ${tone} flex items-center justify-center text-base">${icon}</div>
                <div><p class="text-sm font-bold text-slate-900">${value}</p><p class="text-[10px] font-semibold uppercase tracking-wider text-slate-500">${label}</p></div>
            </div>`;
        document.getElementById('monitor-kpis').innerHTML = [
            tile('📊', 'Average meter payment / month', formatKES(d.averageMeterPayment), 'bg-sky-100'),
            tile('🎯', `Flag floor (${Math.round(d.threshold * 100)}% of avg)`, formatKES(d.floor), 'bg-violet-100'),
            tile('🚩', 'Under-collected months', `${d.flaggedMonths} of ${d.monthsRecorded}`, d.flaggedMonths ? 'bg-rose-100' : 'bg-emerald-100'),
            tile('📉', 'Under-quota quarters', d.flaggedQuarters, d.flaggedQuarters ? 'bg-rose-100' : 'bg-emerald-100'),
        ].join('');

        const cal = d.calendar || { years: [], grid: [] };
        const flat = cal.grid.flatMap((row) => row.cells.map((c) => ({ ...c, label: row.label })));
        const shortMonth = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        if (state.charts.monitor) state.charts.monitor.destroy();
        const canvas = document.getElementById('chart-monitor');
        if (canvas && typeof Chart !== 'undefined') {
            state.charts.monitor = new Chart(canvas, {
                type: 'bar',
                data: {
                    labels: flat.map((c) => `${shortMonth[c.period_month - 1]} ${String(c.period_year).slice(2)}`),
                    datasets: [
                        { type: 'bar', label: 'Meter payment (KES)', data: flat.map((c) => c.meter_payment), borderRadius: 4,
                          backgroundColor: flat.map((c) => c.status === 'Under-collected' ? '#f43f5e' : c.status === 'No data' ? '#e2e8f0' : '#0ea5e9') },
                        { type: 'line', label: 'Average', data: flat.map(() => d.averageMeterPayment), borderColor: '#0f172a', borderDash: [6, 4], pointRadius: 0 },
                        { type: 'line', label: 'Flag floor', data: flat.map(() => d.floor), borderColor: '#f97316', pointRadius: 0, spanGaps: true },
                    ],
                },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } },
            });
        }

        const badge = (st) => {
            const cls = st === 'Under-collected' ? 'bg-rose-50 text-rose-700 border-rose-200'
                : st === 'OK' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : st === 'In progress' ? 'bg-sky-50 text-sky-700 border-sky-200' : 'bg-slate-100 text-slate-500 border-slate-200';
            return `<span class="inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold ${cls}">${st}</span>`;
        };
        // Three columns per year: meter payment (flagged), new connections (expenses), direct sales.
        const subCols = 'border-l border-slate-200 px-3 py-1.5 text-right text-[10px] font-semibold uppercase tracking-wider text-slate-500';
        document.getElementById('monitor-months-head').innerHTML =
            `<tr><th rowspan="2" class="text-left px-3 py-2 align-bottom">Month</th>${cal.years.map((y) => `<th colspan="3" class="border-l border-slate-200 px-3 py-2 text-center">${y}</th>`).join('')}</tr>` +
            `<tr>${cal.years.map(() => `<th class="${subCols}">Meter payment</th><th class="${subCols}">New connections (expense)</th><th class="${subCols}">Direct sales</th>`).join('')}</tr>`;
        const cell = (c) => {
            if (c.meter_payment === null) return '<span class="text-slate-300">—</span>';
            const tone = c.status === 'Under-collected' ? 'bg-rose-50 text-rose-700 font-bold' : 'text-slate-700';
            return `<span class="inline-block px-1.5 py-0.5 rounded ${tone}" title="${esc(c.status)} · ${(c.meter_payment - d.averageMeterPayment >= 0 ? '+' : '')}${Math.round(c.meter_payment - d.averageMeterPayment).toLocaleString()} vs average">${formatKES(c.meter_payment)}</span>`;
        };
        const plain = (v) => (v === null || v === undefined ? '<span class="text-slate-300">—</span>' : `<span class="text-slate-700">${formatKES(v)}</span>`);
        document.getElementById('monitor-months-body').innerHTML = cal.grid.map((row) => `
            <tr>
                <td class="px-3 py-2 font-semibold text-slate-800 whitespace-nowrap">${row.label}</td>
                ${row.cells.map((c) => `
                    <td class="border-l border-slate-100 px-3 py-2 text-right whitespace-nowrap">${cell(c)}</td>
                    <td class="px-3 py-2 text-right whitespace-nowrap">${plain(c.new_connections)}</td>
                    <td class="px-3 py-2 text-right whitespace-nowrap">${plain(c.direct_sales)}</td>`).join('')}
            </tr>`).join('');
    } catch (err) {
        document.getElementById('monitor-kpis').innerHTML = `<p class="text-xs text-rose-700">${esc(err.message)}</p>`;
    }
}

// =========================================================================
// METER GAUGE RECONCILIATION
// =========================================================================

const RECON_PILL = {
    'Confirmed': 'bg-emerald-50 text-emerald-700 border-emerald-200',
    'Mismatch': 'bg-rose-50 text-rose-700 border-rose-200',
    'Stale photo': 'bg-amber-50 text-amber-700 border-amber-200',
    'Missing photo': 'bg-slate-100 text-slate-500 border-slate-200',
};

async function loadReconciliation() {
    if (!state.token) return;
    try {
        const d = await apiFetch('/api/reconciliation');
        state.recon = d;
        const sm = d.summary;
        const tile = (icon, label, value, tone) => `
            <div class="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div class="w-10 h-10 rounded-xl ${tone} flex items-center justify-center text-lg">${icon}</div>
                <div><p class="text-xl font-extrabold text-slate-900">${value}</p><p class="text-[10px] font-bold uppercase tracking-wider text-slate-500">${label}</p></div>
            </div>`;
        document.getElementById('recon-kpis').innerHTML = [
            tile('👥', 'Meters', sm.total, 'bg-sky-100'),
            tile('✅', 'Confirmed', sm.confirmed, 'bg-emerald-100'),
            tile('⚠️', 'Mismatch', sm.mismatch, 'bg-rose-100'),
            tile('🕒', 'Stale photos', sm.stale, 'bg-amber-100'),
            tile('📷', 'Missing photo', sm.missing, 'bg-slate-200'),
        ].join('');
        renderReconciliation();
    } catch (err) {
        document.getElementById('recon-body').innerHTML = `<tr><td colspan="7" class="px-3 py-4 text-center text-rose-700">${esc(err.message)}</td></tr>`;
    }
}

function renderReconciliation() {
    const f = document.getElementById('recon-filter').value;
    const q = document.getElementById('recon-search').value.trim().toLowerCase();
    const rows = (state.recon.items || []).filter((r) =>
        (!f || r.status === f) && `${r.meterNumber} ${r.customerName || ''} ${r.accountNumber || ''}`.toLowerCase().includes(q));
    const { canAdd, canDelete } = state.permissions;
    document.getElementById('recon-body').innerHTML = rows.map((r) => {
        const photo = r.latestPhoto;
        const gauge = !photo ? '—'
            : photo.gaugeReading === null ? '<span class="text-slate-400">not noted</span>'
            : `<b>${Number(photo.gaugeReading).toLocaleString()}</b>${r.difference ? ` <span class="${r.difference > 0 ? 'text-rose-600' : 'text-slate-500'}">(${r.difference > 0 ? '+' : ''}${r.difference})</span>` : ''}`;
        const when = photo ? `${formatDateTime(photo.capturedAt)} <span class="text-slate-400">· ${r.ageDays}d</span>` : '—';
        return `
            <tr class="hover:bg-slate-50/60">
                <td class="px-3 py-2"><span class="font-mono font-bold bg-slate-100 px-2 py-0.5 rounded-md">${esc(r.meterNumber)}</span></td>
                <td class="px-3 py-2"><p class="font-semibold text-slate-800">${esc(r.customerName || 'Unassigned')}</p><p class="text-[10px] text-slate-400">${esc(r.accountNumber || '')}</p></td>
                <td class="px-3 py-2 text-right">${Number(r.recordedReading).toLocaleString()}</td>
                <td class="px-3 py-2 text-right">${gauge}</td>
                <td class="px-3 py-2"><span class="inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold ${RECON_PILL[r.status] || ''}">${esc(r.status)}</span></td>
                <td class="px-3 py-2 whitespace-nowrap">${when}</td>
                <td class="px-3 py-2 text-right whitespace-nowrap">
                    ${canAdd ? `<button onclick="openCaptureModal(${r.meterId})" class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold">Capture</button>` : ''}
                    <button onclick="openGallery(${r.meterId})" class="ml-1 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold">Photos (${r.photoCount})</button>
                </td>
            </tr>`;
    }).join('') || `<tr><td colspan="7" class="px-3 py-4 text-center text-slate-400">${canAdd ? 'No meters match. Register meters under Customers & Meters.' : 'No meters match.'}</td></tr>`;
    void canDelete;
}

function currentReconMeter(meterId) {
    return (state.recon.items || []).find((x) => x.meterId === meterId);
}

function stopLiveCamera() {
    const cap = state.capture;
    if (cap.stream) { cap.stream.getTracks().forEach((t) => t.stop()); cap.stream = null; }
    const v = document.getElementById('cap-video');
    v.srcObject = null; v.classList.add('hidden');
    document.getElementById('cap-snap').classList.add('hidden');
}

function resetCapture() {
    stopLiveCamera();
    state.capture.file = null;
    const img = document.getElementById('cap-preview');
    if (img.src && img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
    img.removeAttribute('src'); img.classList.add('hidden');
    document.getElementById('cap-placeholder').classList.remove('hidden');
    document.getElementById('cap-retake').classList.add('hidden');
    document.getElementById('cap-save').disabled = true;
    document.getElementById('cap-error').classList.add('hidden');
    document.getElementById('cap-file').value = '';
}

function openCaptureModal(meterId) {
    const r = currentReconMeter(meterId);
    if (!r) return;
    state.capture.meterId = meterId;
    resetCapture();
    document.getElementById('cap-sub').textContent = `${r.meterNumber} · ${r.customerName || 'Unassigned client'} · recorded ${Number(r.recordedReading).toLocaleString()} units`;
    document.getElementById('cap-gauge').value = '';
    document.getElementById('cap-note').value = '';
    const m = document.getElementById('capture-modal');
    m.classList.remove('hidden'); m.classList.add('flex');
}

function closeCaptureModal() {
    stopLiveCamera();
    const m = document.getElementById('capture-modal');
    m.classList.add('hidden'); m.classList.remove('flex');
}

async function openLiveCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
        showToast('Live camera is not available here. Use "Choose / take photo".', 'error');
        return;
    }
    try {
        state.capture.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        const v = document.getElementById('cap-video');
        v.srcObject = state.capture.stream; v.classList.remove('hidden');
        document.getElementById('cap-snap').classList.remove('hidden');
        document.getElementById('cap-placeholder').classList.add('hidden');
    } catch {
        showToast('Camera permission was denied or no camera was found. Use "Choose / take photo".', 'error');
    }
}

function snapLiveCamera() {
    const v = document.getElementById('cap-video');
    if (!v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    c.toBlob((blob) => { if (blob) setCapturedFile(new File([blob], `gauge-${Date.now()}.jpg`, { type: 'image/jpeg' })); }, 'image/jpeg', 0.92);
}

function pickCapturedFile(event) {
    const f = event.target.files?.[0];
    if (f) setCapturedFile(f);
}

function setCapturedFile(file) {
    state.capture.file = file;
    const img = document.getElementById('cap-preview');
    img.src = URL.createObjectURL(file); img.classList.remove('hidden');
    document.getElementById('cap-placeholder').classList.add('hidden');
    document.getElementById('cap-retake').classList.remove('hidden');
    document.getElementById('cap-save').disabled = false;
    stopLiveCamera();
}

// Downscale large phone photos (max 1600px JPEG) so uploads stay well under the body limit.
async function shrinkImage(file, maxDim = 1600, quality = 0.8) {
    if (file.size <= 600 * 1024 && /jpeg|png|webp/.test(file.type)) return file;
    const url = URL.createObjectURL(file);
    try {
        const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', quality));
        return new File([blob], 'gauge.jpg', { type: 'image/jpeg' });
    } finally { URL.revokeObjectURL(url); }
}

async function saveCapturedPhoto() {
    const meterId = state.capture.meterId;
    if (!state.capture.file || !meterId) return;
    const btn = document.getElementById('cap-save');
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
        const file = await shrinkImage(state.capture.file);
        const fd = new FormData();
        fd.append('photo', file, file.name);
        const gauge = document.getElementById('cap-gauge').value;
        const note = document.getElementById('cap-note').value.trim();
        if (gauge !== '') fd.append('gauge_reading', gauge);
        if (note) fd.append('note', note);
        await apiFetch(`/api/meters/${meterId}/photos`, { method: 'POST', body: fd });
        closeCaptureModal();
        showToast('Gauge photo saved.', 'success');
        loadReconciliation();
    } catch (err) {
        const el = document.getElementById('cap-error');
        el.textContent = err.message; el.classList.remove('hidden');
    } finally {
        btn.disabled = !state.capture.file; btn.textContent = 'Save photo';
    }
}

// ---- gallery (photos are fetched with the auth header, then shown as blob URLs)
function revokeGalleryUrls() {
    state.gallery.urls.forEach((u) => URL.revokeObjectURL(u));
    state.gallery.urls = [];
}

async function openGallery(meterId) {
    const r = currentReconMeter(meterId);
    if (!r) return;
    state.gallery.meterId = meterId;
    document.getElementById('gal-title').textContent = `Photos · ${r.meterNumber}`;
    document.getElementById('gal-sub').textContent = `${r.customerName || 'Unassigned client'} · recorded ${Number(r.recordedReading).toLocaleString()} units`;
    const grid = document.getElementById('gal-grid');
    grid.innerHTML = '<p class="text-xs text-slate-400 col-span-full">Loading…</p>';
    const m = document.getElementById('gallery-modal');
    m.classList.remove('hidden'); m.classList.add('flex');
    try {
        const photos = await apiFetch(`/api/meters/${meterId}/photos`);
        revokeGalleryUrls();
        if (!photos.length) {
            grid.innerHTML = '<p class="text-xs text-slate-400 col-span-full">No photos yet.</p>';
            return;
        }
        const cards = await Promise.all(photos.map(async (p) => {
            const res = await fetch(`/api/photos/${p.photo_id}`, { headers: { Authorization: `Bearer ${state.token}` } });
            if (!res.ok) throw new Error(`Could not load photo #${p.photo_id}`);
            const url = URL.createObjectURL(await res.blob());
            state.gallery.urls.push(url);
            const gauge = p.gauge_reading === null ? 'gauge not noted' : `gauge ${Number(p.gauge_reading).toLocaleString()}`;
            return `
                <div class="rounded-xl overflow-hidden border border-slate-200 bg-slate-50">
                    <img src="${url}" class="w-full h-32 object-cover" alt="Gauge photo">
                    <div class="p-2 text-[11px] space-y-0.5">
                        <p class="font-bold text-slate-700">${formatDateTime(p.captured_at)}</p>
                        <p class="text-slate-500">${esc(gauge)}</p>
                        <p class="text-slate-400 truncate">${esc(p.captured_by || '')}${p.note ? ' · ' + esc(p.note) : ''}</p>
                        ${state.permissions.canDelete ? `<button onclick="deleteGalleryPhoto(${p.photo_id})" class="text-rose-600 hover:text-rose-800 font-semibold">Delete</button>` : ''}
                    </div>
                </div>`;
        }));
        grid.innerHTML = cards.join('');
    } catch (err) {
        grid.innerHTML = `<p class="text-xs text-rose-700 col-span-full">${esc(err.message)}</p>`;
    }
}

function closeGallery() {
    const m = document.getElementById('gallery-modal');
    m.classList.add('hidden'); m.classList.remove('flex');
    revokeGalleryUrls();
}

async function deleteGalleryPhoto(photoId) {
    if (!confirm('Delete this gauge photo? This cannot be undone.')) return;
    try {
        await apiFetch(`/api/photos/${photoId}`, { method: 'DELETE' });
        showToast('Photo deleted.', 'success');
        await openGallery(state.gallery.meterId);
        loadReconciliation();
    } catch (err) { showToast(err.message, 'error'); }
}

async function signOutUser(id, username) {
    if (!confirm(`Sign ${username} out everywhere? They will need to sign in again.`)) return;
    try {
        const d = await apiFetch(`/api/users/${id}/sign-out`, { method: 'POST' });
        showToast(d.message, 'success');
        loadUsers();
    } catch (err) {
        showToast(err.message, 'error');
    }
}
