'use strict';
// =============================================================================
// Meter gauge reconciliation: does the latest gauge photo confirm the meter's
// recorded reading and its allocation to the client?
// Statuses: Confirmed | Mismatch | Stale photo | Missing photo
// =============================================================================

const DEFAULT_STALE_DAYS = 30;
const DEFAULT_TOLERANCE = 1; // units (m³)

function classifyMeter(meter, photo, opts = {}) {
  const now = opts.now || new Date();
  const staleDays = opts.staleDays ?? DEFAULT_STALE_DAYS;
  const tolerance = opts.tolerance ?? DEFAULT_TOLERANCE;

  if (!photo) return { status: 'Missing photo', ageDays: null, difference: null };

  const ageDays = Math.floor((now - new Date(photo.captured_at)) / 86400000);
  if (ageDays > staleDays) return { status: 'Stale photo', ageDays, difference: null };

  if (photo.gauge_reading !== null && photo.gauge_reading !== undefined) {
    const difference = Math.round((Number(photo.gauge_reading) - Number(meter.last_reading_value)) * 100) / 100;
    if (Math.abs(difference) > tolerance) return { status: 'Mismatch', ageDays, difference };
    return { status: 'Confirmed', ageDays, difference };
  }
  return { status: 'Confirmed', ageDays, difference: null };
}

function summarize(rows) {
  const out = { total: rows.length, confirmed: 0, mismatch: 0, stale: 0, missing: 0 };
  for (const r of rows) {
    if (r.status === 'Confirmed') out.confirmed++;
    else if (r.status === 'Mismatch') out.mismatch++;
    else if (r.status === 'Stale photo') out.stale++;
    else if (r.status === 'Missing photo') out.missing++;
  }
  return out;
}

const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

module.exports = { classifyMeter, summarize, ALLOWED_PHOTO_TYPES, DEFAULT_STALE_DAYS, DEFAULT_TOLERANCE };
