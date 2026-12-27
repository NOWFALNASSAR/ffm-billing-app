import { NextResponse } from 'next/server';
import { sql, getUser } from '../../../lib/db';

export const dynamic = 'force-dynamic';

// The phone only gets the recent entries. Older history is summed up here, on the server.
const KEEP_DAYS = 62;

// A cheap fingerprint of everything the app shows. If it has not changed, the phone keeps what it has.
async function stamp() {
  const r = await sql`
    SELECT md5(concat_ws('|',
      (SELECT count(*) || ':' || coalesce(max(id), 0) || ':' || coalesce(sum(amount), 0) FROM entries),
      (SELECT coalesce(max(id), 0) FROM audit),
      (SELECT count(*) || ':' || coalesce(max(closed_at)::text, '') || ':' || coalesce(string_agg(status, '' ORDER BY biz_date), '') FROM closings),
      (SELECT count(*) || ':' || coalesce(max(id), 0) || ':' || coalesce(sum(budget_share), 0) || ':' || coalesce(sum(budget_daily + budget_weekly + budget_monthly), 0) || ':' || count(*) FILTER (WHERE is_active) FROM parties),
      (SELECT count(*) || ':' || coalesce(max(id), 0) || ':' || coalesce(sum(sale_rate + cost_rate), 0) || ':' || count(*) FILTER (WHERE is_active) FROM items),
      (SELECT count(*) || ':' || coalesce(sum(qty_received), 0) || ':' || count(*) FILTER (WHERE status IN ('OPEN','PARTIAL')) FROM orders),
      (SELECT count(*) || ':' || coalesce(max(id), 0) FROM bills),
      (SELECT count(*) || ':' || coalesce(sum(value), 0) FROM stock_counts),
      (SELECT coalesce(max(id), 0) FROM docs),
      (SELECT md5(row_to_json(s)::text) FROM settings s WHERE id = 1),
      (SELECT string_agg(id || name || role || is_active, ',' ORDER BY id) FROM users)
    )) AS s`;
  return r[0].s;
}

export async function GET(req) {
  const me = await getUser();
  if (!me) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  try {
    const url = new URL(req.url);

    // Full history of one ledger, loaded when it is opened.
    // bal_after = balance after that entry. Same rule as the party balance (bal) further down: change both together.
    const party = Number(url.searchParams.get('party'));
    if (party) {
      const rows = await sql`
        SELECT e.id, e.type, e.biz_date::text AS date, e.party_id, e.amount, e.mode, e.category, e.ref_no,
               e.remarks, e.created_by, e.is_setup,
               p.opening + SUM(CASE
                 WHEN e.type IN ('purchase','opening_purchase') AND e.mode = 'credit' THEN e.amount
                 WHEN e.type = 'purchase_return' AND e.mode = 'credit' THEN -e.amount
                 WHEN e.type = 'supplier_payment' THEN -e.amount
                 WHEN e.type = 'sale' AND e.mode = 'credit' THEN e.amount
                 WHEN e.type = 'customer_collection' THEN -e.amount
                 ELSE 0 END) OVER (ORDER BY e.biz_date, e.id) AS bal_after
          FROM entries e JOIN parties p ON p.id = e.party_id
         WHERE e.party_id = ${party} ORDER BY e.biz_date DESC, e.id DESC`;
      return NextResponse.json({ entries: rows });
    }

    const st = await stamp();
    if (url.searchParams.get('stamp') === st) return NextResponse.json({ same: true, stamp: st });

    // Keep from 62 days back, or from the last closed day if that is earlier, so today's opening is exact.
    const cut = (await sql`
      SELECT LEAST(CURRENT_DATE - ${KEEP_DAYS}::int,
                   COALESCE((SELECT MAX(biz_date) FROM closings WHERE status = 'CLOSED' AND biz_date < CURRENT_DATE),
                            CURRENT_DATE - ${KEEP_DAYS}::int))::text AS d`)[0].d;

    const [parties, entries, base, closings, audit, settings, users, items, orders, bills, stock, pricing, docs, customers] = await Promise.all([
      // Balances and last dates come from the whole history, worked out in one query.
      sql`SELECT p.id, p.kind, p.name, p.phone, p.opening, p.budget_share,
                 p.budget_daily, p.budget_weekly, p.budget_monthly,
                 p.opening + COALESCE(SUM(CASE
                   WHEN e.type IN ('purchase','opening_purchase') AND e.mode = 'credit' THEN e.amount
                   WHEN e.type = 'purchase_return' AND e.mode = 'credit' THEN -e.amount
                   WHEN e.type = 'supplier_payment' THEN -e.amount
                   WHEN e.type = 'sale' AND e.mode = 'credit' THEN e.amount
                   WHEN e.type = 'customer_collection' THEN -e.amount
                   ELSE 0 END), 0) AS bal,
                 (MAX(e.biz_date) FILTER (WHERE e.type IN ('purchase','opening_purchase','sale')))::text AS last_buy,
                 (MAX(e.biz_date) FILTER (WHERE e.type IN ('supplier_payment','customer_collection','expense')))::text AS last_pay,
                 COALESCE(SUM(e.amount) FILTER (WHERE e.type = 'expense'), 0) AS spent
            FROM parties p LEFT JOIN entries e ON e.party_id = p.id
           WHERE p.is_active
           GROUP BY p.id ORDER BY p.name`,
      // Recent entries, plus every reserve move, setup entry and day-end difference (those add up over all time).
      sql`SELECT id, type, biz_date::text AS date, party_id, amount, mode, category, ref_no, remarks,
                 created_by, is_setup
            FROM entries
           WHERE biz_date >= ${cut}::date OR is_setup
              OR type IN ('bank_deposit','bank_withdraw') OR category = 'Day end difference'
           ORDER BY biz_date DESC, id DESC`,
      // Cash effect of everything not sent, so running cash balances stay exact.
      sql`SELECT COALESCE(SUM(CASE
                   WHEN type = 'wastage' OR mode <> 'cash' THEN 0
                   WHEN type IN ('sale','customer_collection','cash_in','loan_in','investment','purchase_return') THEN amount
                   ELSE -amount END), 0) AS cash
            FROM entries
           WHERE biz_date < ${cut}::date AND NOT is_setup
             AND type NOT IN ('bank_deposit','bank_withdraw') AND category IS DISTINCT FROM 'Day end difference'`,
      sql`SELECT biz_date::text AS date, opening, expected, actual, bank_balance, denoms, status, closed_by FROM closings`,
      sql`SELECT id, who, what, created_at FROM audit ORDER BY id DESC LIMIT 30`,
      sql`SELECT * FROM settings WHERE id = 1`,
      sql`SELECT id, name, role FROM users WHERE is_active ORDER BY id`,
      sql`SELECT id, name, unit, supplier_id, category, sale_rate, cost_rate FROM items WHERE is_active ORDER BY name`,
      sql`SELECT o.id, o.biz_date::text AS date, o.supplier_id, o.item_id, o.qty_ordered, o.qty_received,
                 o.status, o.remarks
            FROM orders o WHERE o.status IN ('OPEN','PARTIAL') ORDER BY o.biz_date DESC, o.id DESC LIMIT 200`,
      sql`SELECT id, biz_date::text AS date, supplier_id, amount, ref_no, uploaded_by
            FROM bills ORDER BY biz_date DESC, id DESC LIMIT 60`,
      sql`SELECT biz_date::text AS date, value, remarks FROM stock_counts ORDER BY biz_date DESC LIMIT 12`,
      // per-item pricing history for the margin report
      sql`SELECT l.item_id, d.kind,
                 AVG(l.rate)::numeric(12,2) AS avg_rate,
                 MIN(l.rate)::numeric(12,2) AS min_rate,
                 MAX(l.rate)::numeric(12,2) AS max_rate,
                 SUM(l.qty)::numeric(14,3)  AS qty,
                 SUM(l.amount)::numeric(14,2) AS amount,
                 MAX(d.biz_date)::text AS last_date
            FROM doc_lines l JOIN docs d ON d.id = l.doc_id
           WHERE d.biz_date > CURRENT_DATE - 90
           GROUP BY l.item_id, d.kind`,
      sql`SELECT d.id, d.kind, d.biz_date::text AS date, d.cust_name, d.phone, d.total, d.created_by
            FROM docs d ORDER BY d.id DESC LIMIT 60`,
      // one row per shopper, built from their bills
      sql`SELECT phone,
                 MAX(cust_name) AS name,
                 COUNT(*)::int AS visits,
                 SUM(total)::numeric(14,2) AS spent,
                 AVG(total)::numeric(14,2) AS avg_bill,
                 MAX(biz_date)::text AS last_visit,
                 MIN(biz_date)::text AS first_visit
            FROM docs
           WHERE kind = 'sale' AND phone IS NOT NULL AND phone <> ''
           GROUP BY phone ORDER BY MAX(biz_date) DESC LIMIT 300`,
    ]);
    return NextResponse.json({
      me, parties, entries, closings, audit, settings: settings[0], users, items, orders, bills, stock,
      pricing, docs, customers, stamp: st, since: cut, base: { cash: Number(base[0].cash) || 0 },
    });
  } catch (e) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
