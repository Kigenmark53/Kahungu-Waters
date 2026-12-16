'use strict';
// Customer spreadsheet import (.xlsx / .xls / .csv). Pure functions, no DB access.
// The header row may sit below a title, and columns can be in any order.

const MAX_CUSTOMER_ROWS = 5000;

const FIELD_ALIASES = {
  fullName: /^(full\s*name|name|customer(\s*name)?|subscriber(\s*name)?|client(\s*name)?)$/i,
  phone: /^(phone(\s*(number|no\.?))?|mobile(\s*(number|no\.?))?|tel(ephone)?|contact)$/i,
  accountNumber: /^(account(\s*(number|no\.?|#))?|acc(t|ount)?\s*(no\.?|number)?|account\s*id)$/i,
  location: /^(location|area|zone|village|address|service\s*zone)$/i,
  status: /^status$/i,
};

const cellText = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  return String(v).trim();
};

// Finds the header row (it must name at least a full name and a phone column).
function findHeader(rows) {
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const cols = {};
    (rows[r] || []).forEach((cell, c) => {
      const label = cellText(cell);
      if (!label) return;
      for (const [field, re] of Object.entries(FIELD_ALIASES)) {
        if (cols[field] === undefined && re.test(label)) cols[field] = c;
      }
    });
    if (cols.fullName !== undefined && cols.phone !== undefined) return { rowIndex: r, cols };
  }
  return null;
}

// buffer -> { rows: [...valid customers], errors: [{ row, error }], header, warnings }
function parseCustomerSheet(XLSX, buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const first = wb.SheetNames[0];
  if (!first) return { rows: [], errors: [], header: null, warnings: ['The file has no sheets.'] };
  // raw:false keeps phone numbers as typed (leading zeros survive); blankrows keeps row numbers aligned with the sheet.
  const sheet = XLSX.utils.sheet_to_json(wb.Sheets[first], { header: 1, defval: null, raw: false, blankrows: true });

  const header = findHeader(sheet);
  if (!header) {
    return {
      rows: [], errors: [], header: null,
      warnings: ['No header row found. The file needs columns named "Full name" and "Phone" (and optionally "Account number", "Location", "Status").'],
    };
  }

  const { rowIndex, cols } = header;
  const get = (row, field) => (cols[field] === undefined ? '' : cellText((row || [])[cols[field]]));
  const rows = [], errors = [], warnings = [];
  const seenAccounts = new Map();

  for (let r = rowIndex + 1; r < sheet.length; r++) {
    const row = sheet[r] || [];
    const fullName = get(row, 'fullName');
    const phone = get(row, 'phone');
    const accountNumber = get(row, 'accountNumber');
    const location = get(row, 'location');
    const status = get(row, 'status');
    if (!fullName && !phone && !accountNumber && !location) continue; // blank line
    const rowNumber = r + 1;

    if (!fullName || !phone) {
      errors.push({ row: rowNumber, error: !fullName ? 'Full name is missing.' : 'Phone is missing.' });
      continue;
    }
    if (rows.length >= MAX_CUSTOMER_ROWS) {
      errors.push({ row: rowNumber, error: `Only ${MAX_CUSTOMER_ROWS} customers can be imported at once.` });
      break;
    }
    if (accountNumber) {
      if (seenAccounts.has(accountNumber)) {
        errors.push({ row: rowNumber, error: `Account number ${accountNumber} also appears on row ${seenAccounts.get(accountNumber)}.` });
        continue;
      }
      seenAccounts.set(accountNumber, rowNumber);
    }
    rows.push({ rowNumber, fullName, phone, accountNumber: accountNumber || null, location, status: status || null });
  }

  if (!rows.length && !errors.length) warnings.push('No customer rows found below the header.');
  return {
    rows,
    errors,
    header: { row: rowIndex + 1, columns: Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v + 1])) },
    warnings,
  };
}

module.exports = { parseCustomerSheet, MAX_CUSTOMER_ROWS, FIELD_ALIASES };
