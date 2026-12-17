// Builds a one-page PDF invoice with no external dependencies.
// Uses the standard Helvetica fonts, so no font files need to be bundled.
const { tariffBreakdown } = require('./tariff');

const PAGE_W = 595;
const PAGE_H = 842;
const LEFT = 50;
const RIGHT = 545;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Keep text inside WinAnsi (Latin-1 style) so Helvetica can draw it.
function toPdfText(value) {
    return String(value ?? '')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[\u2013\u2014]/g, '-')
        .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

const escapePdf = (s) => s.replace(/[\\()]/g, '\\$&');

// Rough Helvetica widths, used only to right-align text.
function textWidth(str, size, bold) {
    let em = 0;
    for (const ch of str) {
        if (/[0-9]/.test(ch)) em += 0.556;
        else if (/[.,' ]/.test(ch)) em += 0.278;
        else if (ch === '-') em += 0.333;
        else em += bold ? 0.65 : 0.56;
    }
    return em * size;
}

const money = (n) => {
    const [int, dec] = (Math.round(Number(n) * 100) / 100).toFixed(2).split('.');
    return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${dec}`;
};

const num = (n) => (Math.round(Number(n) * 100) / 100).toFixed(2);

function formatDate(value) {
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function buildInvoicePdf(inv) {
    const ops = [];
    const Y = (top) => PAGE_H - top;

    const text = (x, top, str, size = 10, bold = false) => {
        ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${Y(top)} Td (${escapePdf(toPdfText(str))}) Tj ET`);
    };
    const textRight = (xRight, top, str, size = 10, bold = false) => {
        text(xRight - textWidth(toPdfText(str), size, bold), top, str, size, bold);
    };
    const line = (x1, top1, x2, top2, width = 0.6) => {
        ops.push(`${width} w ${x1} ${Y(top1)} m ${x2} ${Y(top2)} l S`);
    };
    const fillRect = (x, top, w, h, rgb) => {
        ops.push(`${rgb} rg ${x} ${Y(top + h)} ${w} ${h} re f 0 g`);
    };

    const tariff = tariffBreakdown(inv.consumption);
    const amountDue = Math.round(Number(inv.amount_due) * 100) / 100;
    const isPaid = inv.status === 'Paid';

    // Header
    text(LEFT, 70, 'KAHUNGU WATER SUPPLIES', 18, true);
    text(LEFT, 86, 'Water utility billing', 9);
    text(RIGHT - textWidth('INVOICE', 22, true), 70, 'INVOICE', 22, true);
    textRight(RIGHT, 92, `Invoice No: ${inv.invoice_id}`, 10);
    textRight(RIGHT, 106, `Issue date: ${formatDate(inv.created_at)}`, 10);
    textRight(RIGHT, 120, `Status: ${inv.status || 'Unpaid'}`, 10, true);
    line(LEFT, 132, RIGHT, 132, 1);

    // Bill to (left) and meter reading (right)
    text(LEFT, 152, 'BILL TO', 9, true);
    text(LEFT, 170, inv.full_name || 'Customer', 12, true);
    text(LEFT, 186, `Account: ${inv.account_number || '-'}`, 10);
    text(LEFT, 200, `Phone: ${inv.phone || '-'}`, 10);
    text(LEFT, 214, `Location: ${inv.location || '-'}`, 10);
    text(LEFT, 228, `Meter: ${inv.meter_number || '-'}`, 10);

    text(330, 152, 'METER READING', 9, true);
    text(330, 170, `Previous reading: ${num(inv.previous_reading)}`, 10);
    text(330, 186, `Current reading: ${num(inv.current_reading)}`, 10);
    text(330, 200, `Consumption: ${num(inv.consumption)} m3`, 10);
    if (inv.leak_detected) {
        ops.push('0.8 0 0 rg');
        text(330, 216, 'Possible leak detected. Please check your connection.', 9, true);
        ops.push('0 g');
    }

    // Charges table
    fillRect(LEFT, 250, RIGHT - LEFT, 22, '0.92 0.95 0.97');
    text(LEFT + 10, 265, 'DESCRIPTION', 9, true);
    textRight(400, 265, 'UNITS', 9, true);
    textRight(465, 265, 'RATE', 9, true);
    textRight(RIGHT - 10, 265, 'AMOUNT (KES)', 9, true);

    let row = 294;
    const rowLine = (description, units, rate, amount, bold = false) => {
        text(LEFT + 10, row, description, 10, bold);
        if (units !== '') textRight(400, row, units, 10, bold);
        if (rate !== '') textRight(465, row, rate, 10, bold);
        textRight(RIGHT - 10, row, money(amount), 10, bold);
        row += 22;
    };

    rowLine('Standing charge', '', '', tariff.standingCharge);
    for (const t of tariff.tiers) {
        const label = t.to === Infinity
            ? `Water usage above ${t.from} m3`
            : `Water usage ${t.from + 1}-${t.to} m3`;
        rowLine(label, num(t.units), num(t.rate), t.amount);
    }
    const adjustment = Math.round((amountDue - tariff.total) * 100) / 100;
    if (Math.abs(adjustment) >= 0.01) {
        rowLine('Adjustment', '', '', adjustment);
    }

    line(LEFT, row - 12, RIGHT, row - 12, 0.6);
    row += 6;
    text(LEFT + 10, row, 'TOTAL AMOUNT DUE', 11, true);
    textRight(RIGHT - 10, row, `KES ${money(amountDue)}`, 11, true);
    row += 18;
    line(LEFT, row, RIGHT, row, 1);

    if (isPaid) {
        ops.push('0 0.5 0.2 rg');
        text(LEFT, row + 30, 'PAID', 20, true);
        ops.push('0 g');
    }

    // Footer
    const footerTop = 770;
    text(LEFT, footerTop, 'Quote the invoice number when paying. Payments are recorded against this invoice.', 9);
    text(LEFT, footerTop + 14, 'Generated by the Kahungu Water Supplies billing system.', 8);

    const content = ops.join('\n');
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>`,
        `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    ];

    let body = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets = [];
    objects.forEach((obj, i) => {
        offsets.push(Buffer.byteLength(body, 'latin1'));
        body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    });
    const xrefAt = Buffer.byteLength(body, 'latin1');
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
    return Buffer.from(body, 'latin1');
}

module.exports = { buildInvoicePdf };
