/* =========================================================================
 * Kahungu Water Supplies — Modern SPA Console
 * ========================================================================= */

const state = {
    token: localStorage.getItem('kahungu_token') || null,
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
    charts: {}
};

// =========================================================================
// UTILITIES (XSS escaping, formatting, toast notifications)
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

    try {
        const demo = await fetch('/api/auth/demo-status').then((r) => r.json());
        if (demo.demoMode) {
            document.getElementById('demo-quickfill').classList.remove('hidden');
        }
    } catch {
        // Ignore
    }

    if (state.token) {
        try {
            const me = await apiFetch('/api/auth/me');
            enterApp(me.user, me.permissions);
            return;
        } catch {
            localStorage.removeItem('kahungu_token');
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

function quickFillDemo(username, password) {
    document.getElementById('tab-signin').click();
    document.getElementById('login-username').value = username;
    document.getElementById('login-password').value = password;
    document.getElementById('login-form').dispatchEvent(new Event('submit'));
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
        localStorage.setItem('kahungu_token', res.token);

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
    state.token = null;
    state.user = null;
    localStorage.removeItem('kahungu_token');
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
    const roleMap = {
        super_admin: { label: 'SUPER ADMIN', cls: 'bg-purple-500/20 text-purple-300 border border-purple-400/30' },
        admin: { label: 'ADMIN', cls: 'bg-sky-500/20 text-sky-300 border border-sky-400/30' },
        user: { label: 'USER (VIEW ONLY)', cls: 'bg-slate-600/40 text-slate-300 border border-slate-500/40' }
    };
    const roleStyle = roleMap[user.role] || roleMap.user;
    rolePill.textContent = roleStyle.label;
    rolePill.className = `inline-block mt-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${roleStyle.cls}`;

    applyRbacUiState();
    switchView('overview');
}

function applyRbacUiState() {
    const { canAdd, canViewLogs, canManageUsers } = state.permissions;

    // Super Admin exclusive navigation
    const superNav = document.getElementById('superadmin-nav-section');
    if (canViewLogs || canManageUsers) {
        superNav.classList.remove('hidden');
    } else {
        superNav.classList.add('hidden');
    }

    // View-only indicator
    const readonlyBanner = document.getElementById('readonly-banner');
    if (!canAdd) {
        readonlyBanner.classList.remove('hidden');
        readonlyBanner.classList.add('flex');
    } else {
        readonlyBanner.classList.add('hidden');
        readonlyBanner.classList.remove('flex');
    }

    // Toggle elements marked with data-perm="add"
    document.querySelectorAll('[data-perm="add"]').forEach((el) => {
        if (canAdd) el.classList.remove('hidden');
        else el.classList.add('hidden');
    });
}

// =========================================================================
// NAVIGATION & VIEW ROUTER
// =========================================================================

const VIEW_META = {
    overview: { title: 'Overview & Analytics', subtitle: 'Real-time financial graphs and water utility performance' },
    finance: { title: 'Financial Management', subtitle: 'Manage ledger transactions, import spreadsheets & export reports' },
    operations: { title: 'Water Operations', subtitle: 'Subscribers, meter hardware registry & leak detection telemetry' },
    invoices: { title: 'Invoices & Billing', subtitle: 'Billed utility statements and cash collection settlements' },
    logs: { title: 'System Audit Logs', subtitle: 'Tamper-evident security & data manipulation trail (Super Admin)' },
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

    const meta = VIEW_META[viewName] || VIEW_META.overview;
    document.getElementById('page-title').textContent = meta.title;
    document.getElementById('page-subtitle').textContent = meta.subtitle;

    refreshCurrentView();
}

function refreshCurrentView() {
    switch (state.currentView) {
        case 'overview':
            loadFinanceAnalytics();
            break;
        case 'finance':
            loadFinanceTransactions();
            loadImportBatches();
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
    const months = document.getElementById('chart-months-filter')?.value || 12;
    try {
        const data = await apiFetch(`/api/finance/analytics?months=${months}`);
        const { kpis } = data;

        document.getElementById('kpi-total-income').textContent = formatKES(kpis.totalIncome);
        document.getElementById('kpi-month-income').textContent = `This month: ${formatKES(kpis.currentMonthIncome)}`;
        document.getElementById('kpi-total-expense').textContent = formatKES(kpis.totalExpense);
        document.getElementById('kpi-month-expense').textContent = `This month: ${formatKES(kpis.currentMonthExpense)}`;
        document.getElementById('kpi-net-balance').textContent = formatKES(kpis.netBalance);
        document.getElementById('kpi-profit-margin').textContent = `Operating Margin: ${kpis.profitMargin}%`;
        document.getElementById('kpi-unpaid').textContent = formatKES(kpis.unpaidReceivables);
        document.getElementById('kpi-ops-summary').textContent = `${kpis.activeMeters} Active Meters • ${kpis.leakAlerts} Leak Alerts`;

        renderCashflowChart(data.monthlySeries);
        renderExpenseCategoryChart(data.expenseByCategory);
        renderWaterTrendChart(data.waterConsumptionSeries);
        renderIncomeCategoryChart(data.incomeByCategory);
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
                    label: 'Income (KES)',
                    data: series.map((s) => s.income),
                    backgroundColor: 'rgba(16, 185, 129, 0.85)',
                    borderRadius: 6
                },
                {
                    label: 'Expenses (KES)',
                    data: series.map((s) => s.expense),
                    backgroundColor: 'rgba(244, 63, 94, 0.8)',
                    borderRadius: 6
                },
                {
                    type: 'line',
                    label: 'Net Cash Flow',
                    data: series.map((s) => s.net),
                    borderColor: '#0284c7',
                    backgroundColor: 'rgba(2, 132, 199, 0.12)',
                    borderWidth: 2.5,
                    tension: 0.35,
                    pointRadius: 3
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: { callback: (v) => `KES ${Number(v).toLocaleString()}` }
                }
            }
        }
    });
}

function renderExpenseCategoryChart(categories) {
    destroyChart('expensesCat');
    const ctx = document.getElementById('chart-expenses-cat');
    const palette = ['#0284c7', '#f43f5e', '#f59e0b', '#8b5cf6', '#14b8a6', '#64748b', '#ec4899'];
    state.charts.expensesCat = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: categories.length ? categories.map((c) => c.category) : ['No Expenses'],
            datasets: [{
                data: categories.length ? categories.map((c) => c.total) : [1],
                backgroundColor: categories.length ? categories.map((_, i) => palette[i % palette.length]) : ['#e2e8f0'],
                borderWidth: 2,
                borderColor: '#ffffff'
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '64%',
            plugins: {
                legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } }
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
                    label: 'Units Consumed (m³)',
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
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
            scales: {
                y: { position: 'left', beginAtZero: true, title: { display: true, text: 'KES' } },
                y1: { position: 'right', beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: 'Units' } }
            }
        }
    });
}

function renderIncomeCategoryChart(categories) {
    destroyChart('incomeCat');
    const ctx = document.getElementById('chart-income-cat');
    state.charts.incomeCat = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: categories.map((c) => c.category),
            datasets: [{
                label: 'Revenue (KES)',
                data: categories.map((c) => c.total),
                backgroundColor: ['#0ea5e9', '#10b981', '#14b8a6', '#6366f1', '#f59e0b'],
                borderRadius: 6
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { beginAtZero: true, ticks: { callback: (v) => `KES ${Number(v).toLocaleString()}` } }
            }
        }
    });
}

// =========================================================================
// VIEW 2: FINANCIAL LEDGER & SPREADSHEET IMPORT/EXPORT
// =========================================================================

async function loadFinanceTransactions() {
    const search = document.getElementById('fin-search').value.trim();
    const type = document.getElementById('fin-filter-type').value;
    const status = document.getElementById('fin-filter-status').value;

    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (type !== 'all') params.set('type', type);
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
            tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">No financial transactions match your filters.</td></tr>`;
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
                    <td class="px-4 py-3 font-mono-code text-xs text-slate-600 whitespace-nowrap">${esc(formatDate(tx.transaction_date))}</td>
                    <td class="px-4 py-3">${typeBadge}</td>
                    <td class="px-4 py-3 font-medium text-slate-800">${esc(tx.category)}</td>
                    <td class="px-4 py-3 text-slate-600 max-w-xs truncate" title="${esc(tx.description)}">
                        ${esc(tx.description)}
                        ${tx.source === 'spreadsheet_import' ? '<span class="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">Excel</span>' : ''}
                    </td>
                    <td class="px-4 py-3 text-xs text-slate-500">
                        <div>${esc(tx.payment_method)}</div>
                        ${tx.reference_code ? `<div class="font-mono-code text-[11px] text-slate-400">${esc(tx.reference_code)}</div>` : ''}
                    </td>
                    <td class="px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusCls}">${esc(tx.status)}</span></td>
                    <td class="px-4 py-3 text-right font-mono-code font-bold ${isIncome ? 'text-emerald-700' : 'text-rose-700'} whitespace-nowrap">
                        ${isIncome ? '+' : '-'}${esc(formatKES(tx.amount))}
                    </td>
                    <td class="px-4 py-3 text-right whitespace-nowrap space-x-2">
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
            tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-6 text-center text-slate-400">No spreadsheets imported yet.</td></tr>`;
            return;
        }
        const { canManipulate } = state.permissions;
        tbody.innerHTML = batches.map((b) => `
            <tr class="hover:bg-slate-50">
                <td class="px-4 py-3 font-mono-code text-slate-500">#${b.batch_id}</td>
                <td class="px-4 py-3 font-semibold text-slate-800">${esc(b.filename)}</td>
                <td class="px-4 py-3">${b.row_count} rows</td>
                <td class="px-4 py-3 text-emerald-700 font-medium">${esc(formatKES(b.total_income))}</td>
                <td class="px-4 py-3 text-rose-700 font-medium">${esc(formatKES(b.total_expense))}</td>
                <td class="px-4 py-3">${esc(b.imported_by)}</td>
                <td class="px-4 py-3 text-slate-500">${esc(formatDateTime(b.created_at))}</td>
                <td class="px-4 py-3 text-right">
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
        <div class="grid grid-cols-2 gap-3">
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
        <div class="grid grid-cols-2 gap-3">
            <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Category</label>
                <input type="text" id="m-fin-category" list="fin-cat-suggestions" value="${esc(existing?.category || '')}" placeholder="e.g. Water Billing" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
                <datalist id="fin-cat-suggestions">
                    <option value="Water Billing"><option value="Connection Fees"><option value="Grants & Subsidies">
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
        <div class="grid grid-cols-3 gap-3">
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

function downloadTemplate(format) {
    downloadWithAuth(`/api/finance/template?format=${format}`, `kahungu_finance_template.${format}`);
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
    document.getElementById('import-file-input').value = '';
    document.getElementById('import-file-label').textContent = 'Click to choose or drag & drop an Excel / CSV spreadsheet';
    document.getElementById('import-preview-section').classList.add('hidden');
    document.getElementById('commit-import-btn').disabled = true;

    const modal = document.getElementById('import-modal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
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
            <div class="text-[11px] text-emerald-700 font-semibold">Valid Rows</div>
            <div class="text-lg font-extrabold text-emerald-800">${preview.validCount} / ${preview.totalRows}</div>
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
    const mapping = {};
    ['date', 'type', 'category', 'description', 'amount', 'reference_code', 'payment_method', 'status'].forEach((field) => {
        const sel = document.getElementById(`map-${field}`);
        if (sel && sel.value) mapping[field] = sel.value;
    });

    const formData = new FormData();
    formData.append('file', state.importFile);
    formData.append('mapping', JSON.stringify(mapping));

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
            tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400">No customers found.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((c) => `
            <tr class="hover:bg-slate-50">
                <td class="px-4 py-3 font-mono-code text-xs text-slate-500">${esc(c.account_number || `#${c.customer_id}`)}</td>
                <td class="px-4 py-3 font-semibold text-slate-900">${esc(c.full_name)}</td>
                <td class="px-4 py-3 text-xs">${esc(c.phone)}</td>
                <td class="px-4 py-3 text-xs text-slate-500">${esc(c.location || '-')}</td>
                <td class="px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700">${esc(c.status || 'Active')}</span></td>
                <td class="px-4 py-3 text-right space-x-2">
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

        const { canEdit, canDelete } = state.permissions;
        const tbody = document.getElementById('meters-table-body');
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">No meters registered.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((m) => `
            <tr class="hover:bg-slate-50">
                <td class="px-4 py-3"><span class="font-mono-code text-xs font-bold bg-slate-100 px-2 py-1 rounded-md">${esc(m.meter_number)}</span></td>
                <td class="px-4 py-3 font-medium">${esc(m.full_name || `Customer #${m.customer_id}`)}</td>
                <td class="px-4 py-3 font-mono-code text-xs font-semibold text-sky-700">${parseFloat(m.last_reading_value).toLocaleString()} units</td>
                <td class="px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-700">${esc(m.status || 'Active')}</span></td>
                <td class="px-4 py-3 text-right space-x-2">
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

function openCustomerModal(customerId = null) {
    const existing = customerId ? state.customers.find((c) => c.customer_id === customerId) : null;
    openGenericModal(existing ? `Edit Customer #${customerId}` : 'Register New Customer', `
        <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Full Name</label>
            <input type="text" id="m-cust-name" value="${esc(existing?.full_name || '')}" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs" required>
        </div>
        <div class="grid grid-cols-2 gap-3">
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
            tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-6 text-center text-slate-400">No invoices found.</td></tr>`;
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
                    <td class="px-4 py-3 font-mono-code font-bold">#${inv.invoice_id}</td>
                    <td class="px-4 py-3 font-semibold text-slate-900">${esc(inv.full_name || `Cust #${inv.customer_id}`)}</td>
                    <td class="px-4 py-3 font-mono-code text-xs">${esc(inv.meter_number || `#${inv.meter_id}`)}</td>
                    <td class="px-4 py-3 text-xs text-slate-500">${inv.previous_reading} &rarr; ${inv.current_reading}</td>
                    <td class="px-4 py-3 text-xs">
                        ${inv.consumption} m&sup3;
                        ${inv.leak_detected ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-bold text-[10px]">LEAK</span>' : ''}
                    </td>
                    <td class="px-4 py-3 font-mono-code font-bold">${esc(formatKES(inv.amount_due))}</td>
                    <td class="px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusPill}">${esc(inv.status)}</span></td>
                    <td class="px-4 py-3 text-right space-x-2 whitespace-nowrap">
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
        <div class="grid grid-cols-2 gap-3">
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
                    <td class="px-4 py-2.5 text-slate-500 whitespace-nowrap">${esc(formatDateTime(l.created_at))}</td>
                    <td class="px-4 py-2.5"><span class="px-2 py-0.5 rounded font-bold text-[10px] ${sevCls}">${esc(l.severity)}</span></td>
                    <td class="px-4 py-2.5"><span class="font-semibold text-slate-800">${esc(l.actor_username)}</span> <span class="text-slate-400">(${esc(l.actor_role)})</span></td>
                    <td class="px-4 py-2.5 font-semibold text-sky-700">${esc(l.action)}</td>
                    <td class="px-4 py-2.5 text-slate-600">${esc(l.entity_type || '-')}${l.entity_id ? ` #${esc(l.entity_id)}` : ''}</td>
                    <td class="px-4 py-2.5 text-slate-500 max-w-xs truncate" title="${esc(detailsStr)}">${esc(detailsStr)}</td>
                    <td class="px-4 py-2.5 text-slate-400">${esc(l.ip_address || '-')}</td>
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
                    <td class="px-4 py-3 font-mono-code font-semibold text-slate-900">${esc(u.username)}</td>
                    <td class="px-4 py-3">${esc(u.full_name || '-')}</td>
                    <td class="px-4 py-3"><span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase ${roleBadge}">${esc(u.role)}</span></td>
                    <td class="px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${u.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}">${u.is_active ? 'Active' : 'Disabled'}</span></td>
                    <td class="px-4 py-3 text-xs text-slate-500">${esc(formatDateTime(u.last_login_at))}</td>
                    <td class="px-4 py-3 text-right space-x-2">
                        <button onclick="openUserModal(${u.user_id})" class="text-sky-600 hover:text-sky-800 font-semibold text-xs">Edit</button>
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
        <div class="grid grid-cols-2 gap-3">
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

function openGenericModal(title, fieldsHtml, onSubmit) {
    document.getElementById('generic-modal-title').textContent = title;
    document.getElementById('generic-modal-fields').innerHTML = fieldsHtml;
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
