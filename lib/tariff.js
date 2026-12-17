// Water tariff: a standing charge plus tiered consumption rates (KES per m³).
const STANDING_CHARGE = 200;
const TIERS = [
  { upTo: 10, rate: 45 },
  { upTo: 30, rate: 65 },
  { upTo: Infinity, rate: 85 },
];

const round2 = (n) => Math.round(n * 100) / 100;

// Splits consumption into tier lines so the invoice can show how the total was reached.
function tariffBreakdown(consumption) {
  let remaining = Math.max(0, Number(consumption) || 0);
  const tiers = [];
  let from = 0;
  for (const tier of TIERS) {
    const units = Math.min(remaining, tier.upTo - from);
    if (units > 0) {
      tiers.push({ from, to: tier.upTo, units: round2(units), rate: tier.rate, amount: round2(units * tier.rate) });
    }
    remaining -= units;
    from = tier.upTo;
    if (remaining <= 0) break;
  }
  const usage = tiers.reduce((sum, t) => sum + t.amount, 0);
  return { standingCharge: STANDING_CHARGE, tiers, total: round2(STANDING_CHARGE + usage) };
}

module.exports = { tariffBreakdown, STANDING_CHARGE };
