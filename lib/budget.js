import { sql } from './db';

const money = (n) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
const num = (x) => Number(x) || 0;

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

function over(who, limits, u, amount) {
  const periods = [['ഇന്നത്തെ', 'd'], ['ഈ ആഴ്ചയിലെ', 'w'], ['ഈ മാസത്തെ', 'm']];
  for (const [label, k] of periods) {
    const limit = limits[k];
    if (limit > 0 && u[k] + amount > limit + 0.001) {
      return `BUDGET: ${who} ${label} purchase ബജറ്റ് ${money(limit)} കഴിയും. ` +
        `ഇതുവരെ ${money(u[k])}, ബാക്കി ${money(Math.max(0, limit - u[k]))}, ഈ entry ${money(amount)}.`;
    }
  }
  return null;
}

// Returns a message when this purchase would cross a budget, or null when it may be saved.
export async function budgetCheck(date, partyId, amount) {
  const s = (await sql`
    SELECT budget_on, budget_daily, budget_weekly, budget_monthly FROM settings WHERE id = 1`)[0];
  if (!s?.budget_on) return null;
  const amt = num(amount);

  const shop = { d: num(s.budget_daily), w: num(s.budget_weekly), m: num(s.budget_monthly) };
  if (shop.d || shop.w || shop.m) {
    const msg = over('കടയുടെ', shop, await used(date, null), amt);
    if (msg) return msg;
  }

  if (partyId) {
    const p = (await sql`
      SELECT name, budget_daily, budget_weekly, budget_monthly FROM parties WHERE id = ${partyId}`)[0];
    if (p) {
      const lim = { d: num(p.budget_daily), w: num(p.budget_weekly), m: num(p.budget_monthly) };
      if (lim.d || lim.w || lim.m) {
        const msg = over(p.name + '-ന്റെ', lim, await used(date, partyId), amt);
        if (msg) return msg;
      }
    }
  }
  return null;
}
