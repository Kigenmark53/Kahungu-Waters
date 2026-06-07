let currentSessionToken = null;
let currentActiveUserRole = null;
let targetModalOperationType = ''; // tracks 'customer_add', 'customer_edit', 'meter_add', 'meter_edit'
let selectedRecordContextId = null;

// DOM View Targets Elements Lookup Reference
const authGate = document.getElementById('auth-gate');
const dashboardView = document.getElementById('dashboard-view');
const userBadge = document.getElementById('user-badge');
const dataModal = document.getElementById('data-modal');
const modalTitle = document.getElementById('modal-title');
const modalFieldsContainer = document.getElementById('modal-fields-container');

// =========================================================================
// SECURE AUTH HANDSHAKES PIPELINE
// =========================================================================
document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('username').value;
    const password = document.getElementById('password').value;
    const errorDisplay = document.getElementById('auth-error');

    try {
        const response = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const payload = await response.json();

        if (!response.ok) throw new Error(payload.error || 'Authentication failure.');

        currentSessionToken = payload.token;
        
        // Base64 Decode token payload wrapper properties natively to extract user authorization profiles
        const parsedTokenData = JSON.parse(atob(payload.token.split('.')[1]));
        currentActiveUserRole = parsedTokenData.role;

        userBadge.innerText = `${parsedTokenData.username} (${parsedTokenData.role.toUpperCase()})`;
        authGate.classList.add('hidden');
        dashboardView.classList.remove('hidden');

        // Initial Data Fetch Execution Handshake run
        refreshCoreTablesData();
    } catch (err) {
        errorDisplay.innerText = err.message;
        errorDisplay.classList.remove('hidden');
    }
});

document.getElementById('logout-btn').addEventListener('click', () => {
    currentSessionToken = null;
    currentActiveUserRole = null;
    authGate.classList.remove('hidden');
    dashboardView.classList.add('hidden');
    document.getElementById('login-form').reset();
});

// Helper utility parsing authenticated security configurations blocks
function getSecureAuthHeaders() {
    return {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${currentSessionToken}`
    };
}

// =========================================================================
// READ DATA TABLES RENDERING PIPELINE
// =========================================================================
async function refreshCoreTablesData() {
    try {
        // 1. Fetch and render customer accounts mapping fields
        const customerResponse = await fetch('/api/customers', { headers: getSecureAuthHeaders() });
        const customers = await customerResponse.json();
        const customersBody = document.getElementById('customers-table-body');
        customersBody.innerHTML = '';
        
        customers.forEach(cust => {
            customersBody.innerHTML += `
                <tr class="border-b hover:bg-gray-50 transition font-medium text-gray-700">
                    <td class="p-3 text-gray-400 text-xs">${cust.customer_id}</td>
                    <td class="p-3 font-semibold text-gray-900">${cust.full_name}</td>
                    <td class="p-3 text-xs tracking-wide">${cust.phone}</td>
                    <td class="p-3 text-right space-x-2">
                        <button onclick="triggerEditCustomerModal(${cust.customer_id}, '${cust.full_name}', '${cust.phone}')" class="text-blue-600 hover:text-blue-800 font-bold text-xs">Edit</button>
                        <button onclick="executeDeleteCustomer(${cust.customer_id})" class="text-red-600 hover:text-red-800 font-bold text-xs">Delete</button>
                    </td>
                </tr>`;
        });

        // 2. Fetch and render water tracking meters hardware map
        const meterResponse = await fetch('/api/meters', { headers: getSecureAuthHeaders() });
        const meters = await meterResponse.json();
        const metersBody = document.getElementById('meters-table-body');
        metersBody.innerHTML = '';

        meters.forEach(mtr => {
            metersBody.innerHTML += `
                <tr class="border-b hover:bg-gray-50 transition text-sm text-gray-700">
                    <td class="p-3 text-gray-400 text-xs">${mtr.meter_id}</td>
                    <td class="p-3 font-mono text-xs font-bold text-gray-900 bg-gray-100 rounded-md inline-block mt-2 px-1.5">${mtr.meter_number}</td>
                    <td class="p-3 font-medium">${mtr.full_name || `Owner ID: ${mtr.customer_id}`}</td>
                    <td class="p-3 font-semibold text-blue-600 text-xs">${parseFloat(mtr.last_reading_value).toLocaleString()} Units</td>
                    <td class="p-3 text-right space-x-2">
                        <button onclick="triggerEditMeterModal(${mtr.meter_id}, '${mtr.meter_number}', ${mtr.last_reading_value})" class="text-blue-600 hover:text-blue-800 font-bold text-xs">Edit</button>
                        <button onclick="executeDeleteMeter(${mtr.meter_id})" class="text-red-600 hover:text-red-800 font-bold text-xs">Delete</button>
                    </td>
                </tr>`;
        });
    } catch (err) { console.error('❌ Data Tables Parsing error context:', err); }
}

// =========================================================================
// CRUD MODAL ACTIONS ROUTERS
// =========================================================================
function openModalContainer() { dataModal.classList.remove('hidden'); dataModal.classList.add('flex'); }
document.getElementById('close-modal-btn').addEventListener('click', () => { dataModal.classList.add('hidden'); });

document.getElementById('open-customer-modal').addEventListener('click', () => {
    targetModalOperationType = 'customer_add';
    modalTitle.innerText = "Register New Customer Profile";
    modalFieldsContainer.innerHTML = `
        <div><label class="text-xs font-semibold text-gray-500">Customer Full Name</label><input type="text" id="modal-cust-name" class="w-full mt-1 p-2 border rounded-lg text-sm" required placeholder="Sandra Mwangi"></div>
        <div><label class="text-xs font-semibold text-gray-500">Contact Phone String</label><input type="text" id="modal-cust-phone" class="w-full mt-1 p-2 border rounded-lg text-sm" default="+254700000000" required placeholder="+254712345678"></div>`;
    openModalContainer();
});

function triggerEditCustomerModal(id, name, phone) {
    targetModalOperationType = 'customer_edit';
    selectedRecordContextId = id;
    modalTitle.innerText = `Modify Customer Account Profile #${id}`;
    modalFieldsContainer.innerHTML = `
        <div><label class="text-xs font-semibold text-gray-500">Customer Full Name</label><input type="text" id="modal-cust-name" value="${name}" class="w-full mt-1 p-2 border rounded-lg text-sm" required></div>
        <div><label class="text-xs font-semibold text-gray-500">Contact Phone String</label><input type="text" id="modal-cust-phone" value="${phone}" class="w-full mt-1 p-2 border rounded-lg text-sm" required></div>`;
    openModalContainer();
}

document.getElementById('open-meter-modal').addEventListener('click', () => {
    targetModalOperationType = 'meter_add';
    modalTitle.innerText = "Provision Fresh Water Meter Interface";
    modalFieldsContainer.innerHTML = `
        <div><label class="text-xs font-semibold text-gray-500">Meter Serial Hardware Label</label><input type="text" id="modal-mtr-num" class="w-full mt-1 p-2 border rounded-lg text-sm" required placeholder="KAHUNGU-MTR-X"></div>
        <div><label class="text-xs font-semibold text-gray-500">Assigned Customer ID Target</label><input type="number" id="modal-mtr-cust" class="w-full mt-1 p-2 border rounded-lg text-sm" required placeholder="1"></div>
        <div><label class="text-xs font-semibold text-gray-500">Initial Connection Baseline Reading (Units)</label><input type="number" step="0.01" id="modal-mtr-base" class="w-full mt-1 p-2 border rounded-lg text-sm" placeholder="0.00"></div>`;
    openModalContainer();
});

function triggerEditMeterModal(id, number, lastVal) {
    targetModalOperationType = 'meter_edit';
    selectedRecordContextId = id;
    modalTitle.innerText = `Calibrate Structural Meter Settings #${id}`;
    modalFieldsContainer.innerHTML = `
        <div><label class="text-xs font-semibold text-gray-500">Meter Serial Hardware Label</label><input type="text" id="modal-mtr-num" value="${number}" class="w-full mt-1 p-2 border rounded-lg text-sm" required></div>
        <div><label class="text-xs font-semibold text-gray-500">Adjust Reading Baseline Matrix</label><input type="number" step="0.01" id="modal-mtr-base" value="${lastVal}" class="w-full mt-1 p-2 border rounded-lg text-sm" required></div>`;
    openModalContainer();
}

// Global form interception transaction orchestrator handler
document.getElementById('modal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    let requestUrl = ''; let requestMethod = 'POST'; let bodyPayload = {};

    if (targetModalOperationType === 'customer_add') {
        requestUrl = '/api/customers';
        bodyPayload = { fullName: document.getElementById('modal-cust-name').value, phone: document.getElementById('modal-cust-phone').value };
    } else if (targetModalOperationType === 'customer_edit') {
        requestUrl = `/api/customers/${selectedRecordContextId}`; requestMethod = 'PUT';
        bodyPayload = { fullName: document.getElementById('modal-cust-name').value, phone: document.getElementById('modal-cust-phone').value };
    } else if (targetModalOperationType === 'meter_add') {
        requestUrl = '/api/meters';
        bodyPayload = { meterNumber: document.getElementById('modal-mtr-num').value, customerId: parseInt(document.getElementById('modal-mtr-cust').value), lastReadingValue: parseFloat(document.getElementById('modal-mtr-base').value || 0) };
    } else if (targetModalOperationType === 'meter_edit') {
        requestUrl = `/api/meters/${selectedRecordContextId}`; requestMethod = 'PUT';
        bodyPayload = { meterNumber: document.getElementById('modal-mtr-num').value, lastReadingValue: parseFloat(document.getElementById('modal-mtr-base').value) };
    }

    try {
        const response = await fetch(requestUrl, {
            method: requestMethod, headers: getSecureAuthHeaders(), body: JSON.stringify(bodyPayload)
        });
        if (!response.ok) throw new Error('Action execution dropped by core server.');
        dataModal.classList.add('hidden');
        refreshCoreTablesData();
    } catch (err) { alert(err.message); }
});

async function executeDeleteCustomer(id) {
    if (!confirm("Are you absolutely sure you want to delete this customer account profile?")) return;
    try {
        await fetch(`/api/customers/${id}`, { method: 'DELETE', headers: getSecureAuthHeaders() }); refreshCoreTablesData();
    } catch (err) { console.error(err); }
}

async function executeDeleteMeter(id) {
    if (!confirm("Are you sure you want to remove this hardware meter asset registration link?")) return;
    try {
        await fetch(`/api/meters/${id}`, { method: 'DELETE', headers: getSecureAuthHeaders() }); refreshCoreTablesData();
    } catch (err) { console.error(err); }
}

// =========================================================================
// TELEMETRY FLOW SUBMISSION DESK HANDLERS (TELEMETRY & LEDGER RECONCILE)
// =========================================================================
document.getElementById('reading-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const radarOutput = document.getElementById('radar-output');
    radarOutput.classList.add('hidden');

    const bodyData = {
        customerId: parseInt(document.getElementById('read-cust-id').value),
        meterId: parseInt(document.getElementById('read-meter-id').value),
        currentReading: parseFloat(document.getElementById('read-current').value)
    };

    try {
        const response = await fetch('/api/meter-reading', {
            method: 'POST', headers: getSecureAuthHeaders(), body: JSON.stringify(bodyData)
        });
        const result = await response.json();

        if (!response.ok) throw new Error(result.error || 'Invoice computation failure.');

        radarOutput.classList.remove('hidden', 'bg-red-50', 'text-red-700', 'bg-blue-50', 'text-blue-700');
        
        if (result.data.leakDetected) {
            radarOutput.classList.add('bg-red-50', 'text-red-700');
            radarOutput.innerHTML = `<strong>⚠️ ANOMALY LEAK ALERT GENERATED:</strong><br>${result.warning}<br>Invoice ID: #${result.data.invoiceId} | Total Due: KES ${result.data.totalDueKES.toLocaleString()}`;
        } else {
            radarOutput.classList.add('bg-blue-50', 'text-blue-700');
            radarOutput.innerHTML = `<strong>✅ Standard Invoice Posted:</strong><br>Invoice ID: #${result.data.invoiceId} Generated Cleanly.<br>Consumption: ${result.data.consumptionUnits} Units | Balance Due: KES ${result.data.totalDueKES.toLocaleString()}`;
        }
        document.getElementById('reading-form').reset();
        refreshCoreTablesData();
    } catch (err) {
        radarOutput.classList.remove('hidden', 'bg-blue-50', 'text-blue-700');
        radarOutput.classList.add('bg-red-50', 'text-red-700');
        radarOutput.innerText = `❌ Error: ${err.message}`;
    }
});

document.getElementById('pay-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payOutput = document.getElementById('pay-output');
    payOutput.classList.add('hidden');

    const bodyData = {
        invoiceId: parseInt(document.getElementById('pay-invoice-id').value),
        transactionRef: document.getElementById('pay-ref').value,
        amountPaid: parseFloat(document.getElementById('pay-amount').value)
    };

    try {
        const response = await fetch('/api/pay-invoice', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }, // Public ledger entry point wrapper configuration
            body: JSON.stringify(bodyData)
        });
        const result = await response.json();

        if (!response.ok) throw new Error(result.error || 'Ledger posting execution dropped.');

        payOutput.classList.remove('hidden', 'bg-red-50', 'text-red-700');
        payOutput.classList.add('bg-green-50', 'text-green-700');
        payOutput.innerText = `💰 Ledger Match Success! Invoice #${result.data.invoiceId} status updated to PAID via Reference: ${result.data.transactionReference}`;
        document.getElementById('pay-form').reset();
    } catch (err) {
        payOutput.classList.remove('hidden', 'bg-green-50', 'text-green-700');
        payOutput.classList.add('bg-red-50', 'text-red-700');
        payOutput.innerText = `❌ Error: ${err.message}`;
    }
});