import { sql } from './db';

const money = (n) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
const num = (x) => Number(x) || 0;

const daysInMonth = (d) => {
  const [y, m] = String(d).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

// Purchases already entered for the day, the week (Monday to Sunday) and the month of `date`.
// With a partyId, only that supplier's purchases.
async function used(date, partyId) {
  const rows = partyId
    ? await sql`
        SELECT
          COALESCE(SUM(amount) FILTER (WHERE biz_date = ${date}::date), 0) AS d,
          COALESCE(SUM(amount) FILTER (WHERE date_trunc('week', biz_date) = date_trunc('week', ${date}::date)), 0) AS w,
          COALESCE(SUM(amount) FILTER (WHERE date_trunc('month', biz_date) = date_trunc('month', ${date}::date)), 0) AS m
        FROM entries
        WHERE type = 'purchase' AND NOT is_setup AND party_id = ${partyId}
          AND biz_date BETWEEN ${date}::date - 40 AND ${date}::date + 40`
    : await sql`
        SELECT
          COALESCE(SUM(amount) FILTER (WHERE biz_date = ${date}::date), 0) AS d,
          COALESCE(SUM(amount) FILTER (WHERE date_trunc('week', biz_date) = date_trunc('week', ${date}::date)), 0) AS w,
          COALESCE(SUM(amount) FILTER (WHERE date_trunc('month', biz_date) = date_trunc('month', ${date}::date)), 0) AS m
        FROM entries
        WHERE type = 'purchase' AND NOT is_setup
          AND biz_date BETWEEN ${date}::date - 40 AND ${date}::date + 40`;
  return { d: num(rows[0].d), w: num(rows[0].w), m: num(rows[0].m) };
}

// Shop budget follows sales: pct % of the average daily sales of the 28 days before `date`
// (days with sales only). Week = 7 days of that, month = days-in-month of that.
export async function shopBudget(date, pct) {
  const r = (await sql`
    SELECT COALESCE(SUM(amount), 0) AS tot, COUNT(DISTINCT biz_date)::int AS days
      FROM entries
     WHERE type = 'sale' AND NOT is_setup
       AND biz_date BETWEEN ${date}::date - 28 AND ${date}::date - 1`)[0];
  const avg = r.days ? num(r.tot) / r.days : 0;
  const d = avg * (num(pct) || 70) / 100;
  return { d, w: d * 7, m: d * daysInMonth(date) };
}

function over(who, limits, u, amount) {
  const periods = [['ഇന്നത്തെ', 'd'], ['ഈ ആഴ്ചയിലെ', 'w'], ['ഈ മാസത്തെ', 'm']];
  for (const [label, k] of periods) {
    const limit = limits[k];
    if (limit > 0 && u[k] + amount > limit + 0.5) {
      return `BUDGET: ${who} ${label} purchase ബജറ്റ് ${money(limit)} കഴിയും. ` +
        `ഇതുവരെ ${money(u[k])}, ബാക്കി ${money(Math.max(0, limit - u[k]))}, ഈ entry ${money(amount)}.`;
    }
  }
  return null;
}

// Returns a message when this purchase would cross a budget, or null when it may be saved.
export async function budgetCheck(date, partyId, amount) {
  const s = (await sql`
    SELECT budget_on, budget_pct, budget_daily, budget_weekly, budget_monthly FROM settings WHERE id = 1`)[0];
  if (!s?.budget_on) return null;
  const amt = num(amount);

  // Fixed ₹ amounts when the admin typed any; otherwise % of sales.
  const fixed = { d: num(s.budget_daily), w: num(s.budget_weekly), m: num(s.budget_monthly) };
  const shop = (fixed.d || fixed.w || fixed.m) ? fixed : await shopBudget(date, s.budget_pct);
  const msg = over('കടയുടെ', shop, await used(date, null), amt);
  if (msg) return msg;

  if (partyId) {
    const p = (await sql`
      SELECT name, budget_share, budget_daily, budget_weekly, budget_monthly FROM parties WHERE id = ${partyId}`)[0];
    const pf = { d: num(p?.budget_daily), w: num(p?.budget_weekly), m: num(p?.budget_monthly) };
    const sh = num(p?.budget_share) / 100;
    const lim = (pf.d || pf.w || pf.m) ? pf
      : sh > 0 ? { d: shop.d * sh, w: shop.w * sh, m: shop.m * sh } : null;
    if (p && lim) {
      const pm = over(p.name + '-ന്റെ', lim, await used(date, partyId), amt);
      if (pm) return pm;
    }
  }
  return null;
}
