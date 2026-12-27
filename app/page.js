'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';

/* ---------------------------------- utils -------------------------------- */
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const money = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const dshow = (d) => {
  if (!d) return '—';
  const dt = new Date(d + 'T00:00:00');
  return isNaN(dt) ? String(d) : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
};
const MODES = ['cash', 'credit'];
const DENOMS = [500, 200, 100, 50, 20, 10, 5, 2, 1];
const CATS = ['Transport', 'Salary', 'Rent', 'Electricity', 'Loading', 'Packing', 'Maintenance', 'Petty cash', 'Other'];

const IN_TYPES = { sale: 1, customer_collection: 1, cash_in: 1, loan_in: 1, investment: 1, purchase_return: 1 };
const LABEL = {
  sale: 'Sale', purchase: 'Purchase', supplier_payment: 'Supplier payment',
  customer_collection: 'Customer collection', expense: 'Expense', cash_in: 'Cash in', cash_out: 'Cash out',
  bank_deposit: 'Reserved money', bank_withdraw: 'Reserve taken back', wastage: 'Wastage',
  purchase_return: 'Purchase return',
  opening_purchase: 'Opening purchase', investment: 'Investment', renovation: 'Renovation',
  loan_in: 'Loan received', loan_repay: 'Loan repaid',
};

// Cash moved between drawer and bank — internal, never a gain or a loss.
const bankMove = (t) => t.type === 'bank_deposit' ? Number(t.amount)
  : t.type === 'bank_withdraw' ? -Number(t.amount) : 0;

// Cash drawer effect. Deposits leave the drawer, withdrawals come back to it.
function cashEffect(t) {
  const a = Number(t.amount);
  if (t.is_setup || t.type === 'wastage') return 0;
  if (t.type === 'bank_deposit') return -a;
  if (t.type === 'bank_withdraw') return a;
  if (t.mode !== 'cash') return 0;
  return IN_TYPES[t.type] ? a : -a;
}

const post = async (action, payload) => {
  const r = await fetch('/api/action', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, payload }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
};

/* ------------------------------ purchase budget --------------------------- */
const num = (x) => Number(x) || 0;
const addDays = (d, n) => {
  const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
// Weeks run Monday to Sunday, the same as the server.
const weekStart = (d) => {
  const x = new Date(d + 'T00:00:00Z');
  return addDays(d, -((x.getUTCDay() + 6) % 7));
};

// Purchases entered for the selected day, its week and its month (optionally one supplier).
function purchaseUse(c, partyId) {
  const ws = weekStart(c.date), we = addDays(ws, 6), mk = c.date.slice(0, 7);
  let d = 0, w = 0, m = 0;
  for (const t of c.live) {
    if (t.type !== 'purchase') continue;
    if (partyId && t.party_id !== partyId) continue;
    const a = Number(t.amount);
    if (t.date === c.date) d += a;
    if (t.date >= ws && t.date <= we) w += a;
    if (t.date.slice(0, 7) === mk) m += a;
  }
  return { d, w, m };
}

const daysInMonth = (d) => {
  const [y, m] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
// Average daily sales over the 28 days before the selected day (days with sales only) — same as the server.
function salesAvg(c) {
  const from = addDays(c.date, -28), to = addDays(c.date, -1);
  let tot = 0; const days = new Set();
  for (const t of c.live) {
    if (t.type === 'sale' && t.date >= from && t.date <= to) { tot += Number(t.amount); days.add(t.date); }
  }
  return days.size ? tot / days.size : 0;
}
const hasLimit = (l) => l.d > 0 || l.w > 0 || l.m > 0;
const fixedOf = (x) => ({ d: num(x?.budget_daily), w: num(x?.budget_weekly), m: num(x?.budget_monthly) });
// Shop budget: fixed ₹ amounts if the admin typed them, otherwise % of sales (moves with sales by itself).
const shopIsFixed = (c) => hasLimit(fixedOf(c.settings));
function shopLimits(c) {
  if (shopIsFixed(c)) return fixedOf(c.settings);
  const d = salesAvg(c) * (num(c.settings.budget_pct) || 70) / 100;
  return { d, w: d * 7, m: d * daysInMonth(c.date) };
}
// Supplier budget: fixed ₹ amounts, or a % share of the shop budget.
const partyIsFixed = (p) => hasLimit(fixedOf(p));
function partyLimits(c, p) {
  if (partyIsFixed(p)) return fixedOf(p);
  const sh = num(p?.budget_share) / 100;
  if (!(sh > 0)) return { d: 0, w: 0, m: 0 };
  const s = shopLimits(c);
  return { d: s.d * sh, w: s.w * sh, m: s.m * sh };
}
const budgetTag = (p) => partyIsFixed(p) ? '₹ fixed' : num(p?.budget_share) > 0 ? num(p.budget_share) + '%' : '';

// Save a purchase. When it crosses the budget, staff are told why and nothing is saved;
// an admin is asked, and may save it anyway.
async function postPurchase(c, action, payload) {
  try { return await post(action, payload); }
  catch (e) {
    const m = String(e.message || '');
    if (!m.startsWith('BUDGET:')) throw e;
    const text = m.replace('BUDGET: ', '');
    if (c.me.role === 'ADMIN') {
      if (window.confirm(text + '\n\nAdmin: ബജറ്റ് കഴിഞ്ഞാലും ഇത് save ചെയ്യണോ?')) {
        return await post(action, { ...payload, overBudget: true });
      }
      throw new Error('Not saved — over budget.');
    }
    window.alert('Purchase block ചെയ്തു\n\n' + text + '\n\nAdmin-നോട് പറയുക.');
    throw new Error('Not saved — over budget.');
  }
}

// The budget on the purchase forms: limit, used, and what is left — shown whether it is ON or OFF.
function BudgetHint({ c, partyId, amt }) {
  const on = !!c.settings.budget_on;
  const rows = [];
  const add = (who, lim, use) => { if (hasLimit(lim)) rows.push({ who, lim, use }); };
  add('കട', shopLimits(c), purchaseUse(c, null));
  const p = partyId ? c.parties.find((x) => x.id === partyId) : null;
  if (p) add(p.name + (budgetTag(p) ? ` · ${budgetTag(p)}` : ''), partyLimits(c, p), purchaseUse(c, partyId));
  if (!rows.length) return null;
  const a = amt || 0;
  return (
    <div className="card" style={{ marginTop: 0, marginBottom: 14, padding: 12 }}>
      <span className="lbl">Purchase budget · {on ? 'ON — കടന്നാൽ block' : 'OFF — കാണിക്കാൻ മാത്രം'}</span>
      {p && !hasLimit(partyLimits(c, p)) &&
        <p className="k" style={{ margin: '4px 0' }}>{p.name}-ന് സ്വന്തം ബജറ്റ് ഇല്ല — കടയുടെ ബജറ്റ് മാത്രം.</p>}
      {rows.map((x) => (
        <div key={x.who} style={{ padding: '6px 0', borderTop: '1px dashed var(--line)' }}>
          <b style={{ fontSize: 13 }}>{x.who}</b>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginTop: 4 }}>
            {[['ഇന്ന്', 'd'], ['ആഴ്ച', 'w'], ['മാസം', 'm']].map(([l, k]) => {
              if (!(x.lim[k] > 0)) return <div key={k} className="k" style={{ fontSize: 12 }}>{l}<br />—</div>;
              const left = x.lim[k] - x.use[k];
              const after = left - a;
              return (
                <div key={k} style={{ fontSize: 12 }}>
                  <span className="k">{l} · {money(x.lim[k])}</span><br />
                  <b style={{ fontFamily: 'var(--mono)', color: after < 0 ? 'var(--beet)' : 'var(--leaf)' }}>
                    ബാക്കി {money(left)}</b>
                  {a > 0 && <><br /><small style={{ color: after < 0 ? 'var(--beet)' : 'var(--muted)' }}>
                    ഇതിനു ശേഷം {money(after)}</small></>}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/* One screen failing must never take the whole app down. */
class Guard extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (this.state.err) {
      return (
        <div className="card">
          <span className="lbl">This screen could not load</span>
          <p className="empty" style={{ padding: '10px 0' }}>
            The rest of the app is fine — tap another tab to carry on.
          </p>
          <p className="k" style={{ fontFamily: 'var(--mono)', fontSize: 12, wordBreak: 'break-word' }}>
            {String(this.state.err?.message || this.state.err)}
          </p>
          <button className="btn ghost" style={{ marginTop: 12 }}
            onClick={() => this.setState({ err: null })}>Try again</button>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ==================================== app ================================= */
export default function Page() {
  const [data, setData] = useState(null);
  const [signedOut, setSignedOut] = useState(false);
  const [tab, setTab] = useState('home');
  const [sheet, setSheet] = useState(null);
  const [date, setDate] = useState(today());
  const [toast, setToast] = useState('');

  const say = (m) => { setToast(m); setTimeout(() => setToast(''), 2200); };

  // Ask the server for data only when something changed (it answers "same" otherwise).
  // A slow, older reply never overwrites a newer one.
  const stampRef = useRef('');
  const seqRef = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const r = await fetch('/api/data' + (stampRef.current ? '?stamp=' + stampRef.current : ''), { cache: 'no-store' });
      if (r.status === 401) { setSignedOut(true); setData(null); return; }
      const j = await r.json();
      if (seq !== seqRef.current) return;
      if (j.error) { say(j.error); return; }
      setSignedOut(false);
      if (j.same) return;
      stampRef.current = j.stamp || '';
      setData(j);
    } catch { /* offline for a moment — the next tick tries again */ }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // Keep the balance live — the counter phone and the office see the same figure.
  useEffect(() => {
    const tick = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 20000);
    const onWake = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [refresh]);

  const run = async (action, payload, msg, keepOpen) => {
    try { await post(action, payload); refresh(); if (msg) say(msg); if (!keepOpen) setSheet(null); return true; }
    catch (e) { say(e.message); return false; }
  };

  if (signedOut) return <Login onIn={refresh} />;
  if (!data) return <div className="wrap" style={{ paddingTop: 60 }}><p className="empty">Loading…</p></div>;

  const me = data.me;
  const parties = data.parties || [];
  const entries = data.entries || [];
  const closings = data.closings || [];
  const settings = data.settings || { shop_name: 'Fresh Control', gp_rate: 12, cash_alert: 1000, start_date: '2026-08-17' };
  const items = data.items || [];
  const orders = data.orders || [];
  const bills = data.bills || [];
  const stock = data.stock || [];
  const users = data.users || [];
  const live = entries.filter((t) => !t.is_setup);
  const dayTx = live.filter((t) => t.date === date);
  const closing = closings.find((c) => c.date === date);
  const dayLocked = closing?.status === 'CLOSED';

  const s = (type) => dayTx.filter((t) => t.type === type).reduce((a, b) => a + Number(b.amount), 0);
  const sales = s('sale'), purch = s('purchase'), exp = s('expense'), waste = s('wastage');
  const purchRet = s('purchase_return');
  const purchCash = dayTx.filter((t) => t.type === 'purchase' && t.mode === 'cash')
    .reduce((a, b) => a + Number(b.amount), 0);
  const purchCredit = dayTx.filter((t) => t.type === 'purchase' && t.mode === 'credit')
    .reduce((a, b) => a + Number(b.amount), 0);
  const payments = s('supplier_payment');
  const gpRate = Number(settings.gp_rate);
  const gp = sales * (gpRate / 100);

  // Opening = exactly what the last closed day finished with, plus anything entered
  // on days since that were never closed. What you saw at close is what opens.
  const lastClose = closings.filter((x) => x.date < date && x.status === 'CLOSED')
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  const sinceClose = live.filter((t) => t.date < date && (!lastClose || t.date > lastClose.date));
  const openingCash = (lastClose ? Number(lastClose.actual) : 0)
    + sinceClose.reduce((a, t) => a + cashEffect(t), 0);
  const openingBank = (lastClose ? Number(lastClose.bank_balance || 0) : 0)
    + sinceClose.reduce((a, t) => a + bankMove(t), 0);
  // One pot: the drawer and the bank are the same money.
  const openingTotal = openingCash + openingBank;
  const bankUpTo = (d) => live.filter((t) => t.date <= d).reduce((a, t) => a + bankMove(t), 0);
  const isDiff = (t) => t.category === 'Day end difference';
  const diffToDate = live.filter((t) => isDiff(t) && t.date <= date)
    .reduce((a, t) => a + (t.type === 'cash_in' ? Number(t.amount) : -Number(t.amount)), 0);
  // Moving cash to the bank is not money leaving the business, so it does not count here.
  const potEffect = (t) => (t.type === 'bank_deposit' || t.type === 'bank_withdraw') ? 0 : cashEffect(t);
  const cashIn = dayTx.reduce((a, t) => a + Math.max(0, cashEffect(t)), 0);
  const cashOut = dayTx.reduce((a, t) => a + Math.max(0, -cashEffect(t)), 0);
  const expectedCash = openingCash + cashIn - cashOut;          // notes that should be in the drawer
  const moneyIn = dayTx.reduce((a, t) => a + Math.max(0, potEffect(t)), 0);
  const moneyOut = dayTx.reduce((a, t) => a + Math.max(0, -potEffect(t)), 0);
  const expectedTotal = openingTotal + moneyIn - moneyOut;      // cash + bank together
  const reservedToday = dayTx.reduce((a, t) => a + Math.max(0, bankMove(t)), 0);
  const takenBackToday = dayTx.reduce((a, t) => a + Math.max(0, -bankMove(t)), 0);
  const bankedToday = dayTx.reduce((a, t) => a + bankMove(t), 0);
  const bankTotal = openingBank + bankedToday;                 // total set aside
  const reserveByName = {};
  live.filter((t) => t.date <= date && bankMove(t) !== 0).forEach((t) => {
    const n = t.category || 'Unnamed';
    reserveByName[n] = (reserveByName[n] || 0) + bankMove(t);
  });

  const c = {
    data, me, parties, entries, live, closings, settings, items, orders, bills, stock, users,
    date, dayTx, closing, dayLocked, sales, purch, purchRet, purchCash, purchCredit, payments,
    exp, waste, gp, gpRate,
    openingCash, openingBank, openingTotal, cashIn, cashOut, expectedCash,
    moneyIn, moneyOut, expectedTotal, bankedToday, bankTotal, reserveByName, diffToDate,
    reservedToday, takenBackToday,
    run, say, setSheet, refresh, setDate,
  };

  return (
    <>
      <header className="bar">
        <div style={{ flex: 1 }}>
          <div className="brand">{settings.shop_name}</div>
          <div className="sub">{me.role.toLowerCase()} · {me.name} · v29</div>
        </div>
        {me.role === 'BILLING'
          ? <div className="pill" style={{ padding: '9px 12px' }}>{dshow(date)} · today only</div>
          : <input type="date" value={date} max={today()} min={data.since || undefined} onChange={(e) => setDate(e.target.value)}
              style={{ width: 152, padding: '9px 10px', fontSize: 13 }} />}
      </header>

      <div className="wrap">
        <Guard key={tab}>
          {tab === 'home' && <Home {...c} />}
          {tab === 'entry' && <Entry {...c} />}
          {tab === 'close' && <DayClose key={date + (closing?.status || '')} {...c} />}
          {tab === 'books' && <Books {...c} />}
          {tab === 'reports' && <Reports {...c} />}
        </Guard>
      </div>

      <nav className="nav">
        {[['home', '▤', 'Today'], ['entry', '＋', 'Entry'], ['close', '🔒', 'Day end'],
          ['books', '📚', 'Books'], ['reports', '📑', 'Reports']].map(([id, ic, lb]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            <i>{ic}</i>{lb}
          </button>
        ))}
      </nav>

      {sheet && <Guard key={'sheet-' + sheet}><Sheets c={c} sheet={sheet} close={() => setSheet(null)} /></Guard>}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

function Sheets({ c, sheet, close }) {
  if (sheet === 'party') return <PartyForm c={c} close={close} />;
  if (sheet === 'item') return <ItemForm c={c} close={close} />;
  if (sheet === 'bulk') return <BulkForm c={c} close={close} />;
  if (sheet === 'bill') return <BillForm c={c} close={close} />;
  if (sheet === 'setup') return <SetupForm c={c} close={close} />;
  if (sheet === 'order') return <OrderForm c={c} close={close} />;
  if (sheet === 'stock') return <StockForm c={c} close={close} />;
  if (sheet === 'adjust') return <AdjustForm c={c} close={close} />;
  if (sheet === 'bill_sale') return <ItemBill c={c} kind="sale" close={close} />;
  if (sheet === 'bill_purchase') return <ItemBill c={c} kind="purchase" close={close} />;
  if (String(sheet).startsWith('list:')) return <DayList c={c} type={String(sheet).slice(5)} close={close} />;
  return <TxnForm c={c} type={sheet} close={close} />;
}

/* --------------------------------- login --------------------------------- */
function Login({ onIn }) {
  const [users, setUsers] = useState([]);
  const [sel, setSel] = useState('');
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/login').then((r) => r.json()).then((j) => {
      if (j.error) setErr(j.error);
      else { setUsers(j.users); setSel(String(j.users[0]?.id || '')); }
    }).catch(() => setErr('Cannot reach the server.'));
  }, []);

  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await fetch('/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: Number(sel), pin }),
      });
      const j = await r.json();
      if (!r.ok) setErr(j.error);
      else onIn();
    } catch { setErr('Cannot reach the server.'); }
    setBusy(false);
  };

  return (
    <div className="wrap" style={{ paddingTop: 70, maxWidth: 400 }}>
      <div className="brand" style={{ fontSize: 26 }}>Fresh <span>Control</span></div>
      <div className="sub" style={{ marginTop: 8 }}>Cash · bank · day closing</div>
      <div className="card" style={{ marginTop: 26 }}>
        <div className="f">
          <label className="lbl">Who is working?</label>
          <select value={sel} onChange={(e) => setSel(e.target.value)}>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} — {u.role}</option>)}
          </select>
        </div>
        <div className="f">
          <label className="lbl">PIN</label>
          <input type="password" inputMode="numeric" value={pin} placeholder="4 digits"
            onChange={(e) => setPin(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
        </div>
        {err && <div className="warn">{err}</div>}
        <button className="btn" style={{ marginTop: 8 }} disabled={busy || !sel} onClick={go}>
          {busy ? 'Checking…' : 'Sign in'}
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------- today -------------------------------- */
function Home(c) {
  const Row = ({ label, value, type, colour }) => (
    <button className="rowb" style={{ width: '100%', textAlign: 'left' }} onClick={() => c.setSheet('list:' + type)}>
      <span className="k">{label} ›</span>
      <span className="v" style={colour ? { color: colour } : undefined}>{money(value)}</span>
    </button>
  );

  return (
    <>
      <div className="card">
        <span className="lbl">Cash in drawer · {dshow(c.date)}
          <span style={{ color: 'var(--leaf)', marginLeft: 8 }}>● live</span></span>
        <div className="big" style={{ color: c.expectedCash < 0 ? 'var(--beet)' : 'var(--mango)' }}>
          {money(c.expectedCash)}</div>
        <div className="rowb" style={{ marginTop: 10 }}><span className="k">Opening</span>
          <span className="v">{money(c.openingCash)}</span></div>
        <Row label="Cash in" value={c.cashIn} type="cash_in_all" colour="var(--leaf)" />
        <Row label="Cash out" value={c.cashOut} type="cash_out_all" colour="var(--beet)" />
        <div className="rowb"><span className="k">Reserve balance</span>
          <span className="v" style={{ color: 'var(--mango)' }}>{money(c.bankTotal)}</span></div>
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Cash + reserve</b>
          <b className="v" style={{ fontSize: 19 }}>{money(c.expectedCash + c.bankTotal)}</b></div>
      </div>

      <div className="card">
        <span className="lbl">Today</span>
        <Row label="Sales" value={c.sales} type="sale" />
        <Row label="Purchase — cash" value={c.purchCash} type="purchase_cash" />
        <Row label="Purchase — credit" value={c.purchCredit} type="purchase_credit" colour="var(--mango)" />
        <Row label="Purchase return" value={c.purchRet} type="purchase_return" />
        <Row label="Supplier payments" value={c.payments} type="supplier_payment" />
        <Row label="Expenses" value={c.exp} type="expense" />
        <Row label="Wastage" value={c.waste} type="wastage" />
        <div className="rowb"><span className="k">GP at {c.gpRate}%</span>
          <span className="v" style={{ color: 'var(--leaf)' }}>{money(c.gp)}</span></div>
      </div>

      <div className="card">
        <span className="lbl">Entries today · {c.dayTx.length}</span>
        {c.dayTx.length === 0
          ? <p className="empty">Nothing recorded yet. Tap Entry below to start.</p>
          : c.dayTx.slice(0, 10).map((t) => <TxRow key={t.id} t={t} c={c} />)}
      </div>
    </>
  );
}

function TxRow({ t, c }) {
  const party = c.parties.find((p) => p.id === t.party_id);
  const net = cashEffect(t);
  const where = net ? 'cash' : 'no cash';
  return (
    <div className="item">
      <div>
        <b style={{ fontSize: 14 }}>{LABEL[t.type]}</b>
        <small>{party ? party.name : t.category || '—'} · {t.mode === 'none' ? where : t.mode}
          {t.ref_no ? ' · ' + t.ref_no : ''} · by {t.created_by}</small>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span className="v" style={{ color: net > 0 ? 'var(--leaf)' : net < 0 ? 'var(--beet)' : 'var(--muted)' }}>
          {net > 0 ? '+' : net < 0 ? '−' : ''}{money(t.amount)}</span>
        {!c.dayLocked && c.me.role === 'ADMIN' && (
          <button className="pill" onClick={() => c.run('deleteEntry', { id: t.id }, 'Entry deleted')}>del</button>
        )}
      </div>
    </div>
  );
}

/* ------------------------------ drill-down list --------------------------- */
function DayList({ c, type, close }) {
  const filters = {
    cash_in_all: (t) => cashEffect(t) > 0,
    cash_out_all: (t) => cashEffect(t) < 0,
    purchase_cash: (t) => t.type === 'purchase' && t.mode === 'cash',
    purchase_credit: (t) => t.type === 'purchase' && t.mode === 'credit',
  };
  const titles = {
    cash_in_all: 'Cash in', cash_out_all: 'Cash out',
    purchase_cash: 'Purchases paid in cash', purchase_credit: 'Purchases on credit',
  };
  const f = filters[type] || ((t) => t.type === type);
  const rows = c.dayTx.filter(f);
  const total = rows.reduce((a, t) => a + Number(t.amount), 0);

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <div><div className="brand" style={{ fontSize: 18 }}>{titles[type] || LABEL[type] + 's'}</div>
            <div className="sub">{dshow(c.date)} · {rows.length} entries</div></div>
          <button className="pill" onClick={close}>Close</button>
        </div>
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Total</b>
          <b className="v" style={{ fontSize: 19 }}>{money(total)}</b></div>
        {rows.length === 0 ? <p className="empty">Nothing here for this day.</p>
          : rows.map((t) => <TxRow key={t.id} t={t} c={c} />)}
      </div>
    </div>
  );
}

/* ---------------------------------- entry -------------------------------- */
function Entry(c) {
  const daily = [
    ['sale', 'Sale', 'Money in'],
    ['purchase', 'Purchase', 'Goods bought'],
    ['expense', 'Expense', 'Always cash'],
    ['supplier_payment', 'Supplier payment', 'Pay a supplier'],
    ['bank_deposit', 'Reserve money', 'Set aside with a name'],
    ['bank_withdraw', 'Take back reserve', 'Return it to the drawer'],
    ['wastage', 'Wastage', 'Spoiled or thrown'],
    ['purchase_return', 'Purchase return', 'Goods sent back'],
    ['customer_collection', 'Collection', 'Credit customer paid'],
    ['cash_in', 'Cash in', 'Any other cash in'],
    ['cash_out', 'Cash out', 'Any other cash out'],
  ];
  const adminOnly = c.me.role === 'ADMIN'
    ? [['adjust', 'Adjust balance', 'Correct cash or reserve with a reason']] : [];
  const more = [
    ['bill_sale', 'Item billing', 'Sell item-wise · optional'],
    ['bill_purchase', 'Item purchase', 'Buy item-wise · optional'],
    ['order', 'Pass an order', 'Short items to a supplier'],
    ['item', 'Add item', 'For order lists'],
    ['bill', 'Upload a bill', 'Photo of a bill'],
    ['stock', 'Stock value', 'From a physical count'],
    ['setup', 'Opening & investment', 'Before the start date'],
    ['bulk', 'Bulk upload', 'Many entries from CSV'],
    ...adminOnly,
  ];
  return (
    <>
      {c.dayLocked && <div className="warn">{dshow(c.date)} is closed. Reopen it from Day end before adding entries.</div>}
      <div className="grid2" style={{ marginTop: 12 }}>
        {daily.map(([id, t, sub]) => (
          <button key={id} className="tile" onClick={() => c.setSheet(id)}><b>{t}</b><em>{sub}</em></button>
        ))}
      </div>
      <span className="lbl" style={{ marginTop: 22, display: 'block' }}>Set up and extras</span>
      <div className="grid2">
        {more.map(([id, t, sub]) => (
          <button key={id} className="tile" onClick={() => c.setSheet(id)}><b>{t}</b><em>{sub}</em></button>
        ))}
      </div>
    </>
  );
}

// Balance over the whole history, worked out by the server in one query.
function outstanding(c, partyId) {
  const p = c.parties.find((x) => x.id === partyId);
  return p ? Number(p.bal) || 0 : 0;
}

/* ------------------------- ledger sorting and filters --------------------- */
// Last purchase / last payment date and total spent for every ledger (from the server, whole history).
function partyStats(parties) {
  const st = {};
  for (const p of parties) st[p.id] = { buy: p.last_buy || '', pay: p.last_pay || '', spent: Number(p.spent) || 0 };
  return st;
}

// What a ledger shows: balance for suppliers and customers, total paid for expense ledgers.
const ledgerValue = (c, p, st) => p.kind === 'expense' ? (st[p.id]?.spent || 0) : outstanding(c, p.id);

const SORTS = {
  supplier: [['name', 'Name A → Z'], ['name_d', 'Name Z → A'], ['bal_d', 'Balance high → low'], ['bal', 'Balance low → high'],
    ['buy', 'Last purchase — latest'], ['buy_o', 'Last purchase — oldest'], ['pay', 'Last payment — latest'], ['pay_o', 'Last payment — oldest']],
  customer: [['name', 'Name A → Z'], ['name_d', 'Name Z → A'], ['bal_d', 'Balance high → low'], ['bal', 'Balance low → high'],
    ['buy', 'Last sale — latest'], ['buy_o', 'Last sale — oldest'], ['pay', 'Last collection — latest'], ['pay_o', 'Last collection — oldest']],
  expense: [['name', 'Name A → Z'], ['name_d', 'Name Z → A'], ['bal_d', 'Total paid high → low'], ['bal', 'Total paid low → high'],
    ['pay', 'Last paid — latest'], ['pay_o', 'Last paid — oldest']],
};

function sortParties(c, list, sort, st, q) {
  const qq = (q || '').trim().toLowerCase();
  const rows = list.filter((p) => !qq || p.name.toLowerCase().includes(qq) || (p.phone || '').includes(qq))
    .map((p) => ({ p, val: ledgerValue(c, p, st), buy: st[p.id]?.buy || '', pay: st[p.id]?.pay || '' }));
  const byName = (a, b) => a.p.name.localeCompare(b.p.name);
  // A ledger that never had the date goes last in "latest" and first in "oldest".
  const dateCmp = (k, asc) => (a, b) => (a[k] === b[k] ? byName(a, b) : (a[k] < b[k] ? -1 : 1) * (asc ? 1 : -1));
  const cmp = {
    name: byName, name_d: (a, b) => -byName(a, b),
    bal_d: (a, b) => b.val - a.val || byName(a, b), bal: (a, b) => a.val - b.val || byName(a, b),
    buy: dateCmp('buy', false), buy_o: dateCmp('buy', true), pay: dateCmp('pay', false), pay_o: dateCmp('pay', true),
  }[sort] || byName;
  return rows.sort(cmp);
}

function SortBar({ kind, sort, setSort, q, setQ }) {
  return (
    <div className="grid2" style={{ marginTop: 12 }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or phone" />
      <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
        {SORTS[kind].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
    </div>
  );
}

function PartyList({ c, kind, onOpen }) {
  const [sort, setSort] = useState(kind === 'expense' ? 'pay' : 'name');
  const [q, setQ] = useState('');
  const st = useMemo(() => partyStats(c.parties), [c.parties]);
  const all = c.parties.filter((p) => p.kind === kind);
  const rows = sortParties(c, all, sort, st, q);
  const total = all.reduce((a, p) => a + ledgerValue(c, p, st), 0);
  const words = { supplier: ['Total payable', 'purchase', 'payment'], customer: ['Total receivable', 'sale', 'collection'],
    expense: ['Total paid — all expense ledgers', '', 'paid'] }[kind];

  return (
    <>
      <div className="card">
        <span className="lbl">{words[0]}</span>
        <div className="big">{money(total)}</div>
        <SortBar kind={kind} sort={sort} setSort={setSort} q={q} setQ={setQ} />
      </div>
      <div className="card">
        {rows.length === 0
          ? <p className="empty">{kind === 'expense'
              ? 'No expense ledgers yet. Admin: Reports → Add ledger (e.g. Chitty).' : 'Nothing here.'}</p>
          : rows.map(({ p, val, buy, pay }) => (
            <button key={p.id} className="item" style={{ width: '100%', textAlign: 'left' }} onClick={() => onOpen(p.id)}>
              <div style={{ minWidth: 0 }}><b style={{ fontSize: 15 }}>{p.name}</b>
                <small>{kind !== 'expense' && <>last {words[1]} {buy ? dshow(buy) : '—'} · </>}
                  last {words[2]} {pay ? dshow(pay) : '—'}</small></div>
              <span className="v">{money(val)}</span>
            </button>
          ))}
      </div>
    </>
  );
}

/* Searchable party picker — the supplier list gets long. */
function PartyPicker({ c, kind, value, onChange, label }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('name');
  const st = useMemo(() => partyStats(c.parties), [c.parties]);
  const list = sortParties(c, c.parties.filter((p) => p.kind === kind), sort, st, '').map((x) => x.p);
  const shown = q.trim()
    ? list.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 6)
    : [];
  const chosen = list.find((p) => p.id === Number(value));
  const lastOf = (p) => {
    const x = st[p.id];
    if (!x) return '';
    if (sort.startsWith('pay')) return x.pay ? ' · paid ' + dshow(x.pay) : ' · never paid';
    if (sort.startsWith('buy')) return x.buy ? ' · last ' + dshow(x.buy) : '';
    if (sort.startsWith('bal')) return ' · ' + money(ledgerValue(c, p, st));
    return '';
  };

  return (
    <div className="f">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <label className="lbl">{label || kind}</label>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort list"
          style={{ width: 'auto', padding: '4px 8px', fontSize: 12, marginBottom: 6 }}>
          {SORTS[kind].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </div>
      <input value={q} onChange={(e) => setQ(e.target.value)}
        placeholder={chosen ? `${chosen.name} — type to change` : `Search ${kind} name`} />
      {shown.length > 0 && (
        <div style={{ marginTop: 6 }}>
          {shown.map((p) => (
            <button key={p.id} className="item" style={{ width: '100%', textAlign: 'left' }}
              onClick={() => { onChange(p.id); setQ(''); }}>
              <b style={{ fontSize: 14 }}>{p.name}</b>
              <span className="v" style={{ fontSize: 13 }}>{money(outstanding(c, p.id))}</span>
            </button>
          ))}
        </div>
      )}
      {!q && (
        <select value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ marginTop: 6 }}>
          <option value="">— choose —</option>
          {list.map((p) => <option key={p.id} value={p.id}>{p.name}{lastOf(p)}</option>)}
        </select>
      )}
    </div>
  );
}

function TxnForm({ c, type, close }) {
  const needsParty = ['sale', 'purchase', 'purchase_return', 'supplier_payment', 'customer_collection'].includes(type);
  const kind = ['purchase', 'purchase_return', 'supplier_payment'].includes(type) ? 'supplier' : 'customer';
  const fixedMode = { expense: 'cash', wastage: 'none', bank_deposit: 'cash', bank_withdraw: 'cash',
    cash_in: 'cash', cash_out: 'cash' }[type];
  const defaultParty = kind === 'customer'
    ? c.parties.find((p) => p.kind === 'customer' && p.name.toLowerCase().startsWith('walk'))?.id || ''
    : '';

  const [partyId, setPartyId] = useState(defaultParty);
  const [ledgerId, setLedgerId] = useState('');
  const ledger = type === 'expense' && ledgerId ? c.parties.find((p) => p.id === Number(ledgerId)) : null;
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState(fixedMode || (type === 'sale' ? 'cash' : type === 'supplier_payment' ? 'cash' : 'credit'));
  const [category, setCategory] = useState(CATS[0]);
  const [ref, setRef] = useState('');
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(0);
  const [lastAmt, setLastAmt] = useState(0);
  const amountRef = useRef(null);

  const amt = parseFloat(amount) || 0;
  const out = partyId ? outstanding(c, Number(partyId)) : 0;
  const ok = amt > 0 && (!needsParty || partyId);

  const save = async () => {
    setBusy(true);
    const payload = {
      type, date: c.date, partyId: needsParty ? Number(partyId) : ledger ? ledger.id : null, amount: amt, mode,
      category: ledger ? ledger.name
        : (type === 'expense' || type === 'bank_deposit' || type === 'bank_withdraw')
        ? (category === CATS[0] && type !== 'expense' ? 'Unnamed' : category)
        : type === 'wastage' ? (remarks || 'wastage') : null,
      ref, remarks,
    };
    let done;
    if (type === 'purchase') {
      try { await postPurchase(c, 'entry', payload); c.refresh(); done = true; }
      catch (e) { c.say(e.message); done = false; }
    } else {
      done = await c.run('entry', payload, null, true);
    }
    setBusy(false);
    if (!done) return;                   // keep what was typed, so it can be fixed
    setSaved((n) => n + 1); setLastAmt(amt);
    setAmount(''); setRef(''); setRemarks('');
    amountRef.current?.focus();          // straight back to the amount for the next one
  };

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div><div className="brand" style={{ fontSize: 18 }}>{LABEL[type]}</div>
            <div className="sub">{dshow(c.date)}</div></div>
          <button className="pill" onClick={close}>Close</button>
        </div>

        <div className="save-top">
          <button className="btn" disabled={!ok || busy} onClick={save}>
            {busy ? 'Saving…' : 'Save' + (saved > 0 ? ` · ${saved} done` : '')}
          </button>
        </div>

        {needsParty && <PartyPicker c={c} kind={kind} value={partyId} onChange={setPartyId} />}
        {needsParty && partyId !== '' && (
          <p className="k" style={{ marginTop: -6, marginBottom: 12 }}>
            Outstanding now <span className="v">{money(out)}</span>
            {['supplier_payment', 'customer_collection'].includes(type) && amt > 0 &&
              <> → after this <span className="v">{money(out - amt)}</span></>}
          </p>
        )}

        {type === 'purchase' && <BudgetHint c={c} partyId={partyId ? Number(partyId) : null} amt={amt} />}

        {(type === 'bank_deposit' || type === 'bank_withdraw') && (
          <div className="f"><label className="lbl">Kept with — bank or person</label>
            <input value={category === CATS[0] ? '' : category} placeholder="e.g. SBI current, or Abi"
              onChange={(e) => setCategory(e.target.value)} /></div>
        )}

        {type === 'expense' && (
          <>
            <PartyPicker c={c} kind="expense" value={ledgerId} onChange={setLedgerId}
              label="Ledger — chitty, rent… (optional)" />
            {ledger && (
              <p className="k" style={{ marginTop: -6, marginBottom: 12 }}>
                Saved in the {ledger.name} ledger · <button className="pill" onClick={() => setLedgerId('')}>clear</button></p>
            )}
            {c.parties.every((p) => p.kind !== 'expense') && (
              <p className="k" style={{ marginTop: -6, marginBottom: 12 }}>
                No expense ledgers yet. Admin can add one: Reports → Add ledger.</p>
            )}
          </>
        )}
        {type === 'expense' && !ledger && (
          <div className="f"><label className="lbl">Category</label>
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATS.map((x) => <option key={x}>{x}</option>)}
            </select></div>
        )}

        <div className="f">
          <label className="lbl">Amount{type === 'wastage' ? ' — value thrown' : ''}</label>
          <input ref={amountRef} inputMode="decimal" autoFocus value={amount} placeholder="0"
            onChange={(e) => setAmount(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && ok) save(); }}
            style={{ fontFamily: 'var(--mono)', fontSize: 26, padding: '16px 14px' }} />
        </div>

        {!fixedMode && (
          <div className="f"><label className="lbl">Payment mode</label>
            <div className="tabs" style={{ padding: 0 }}>
              {MODES.map((m) => (
                <button key={m} type="button" className={'tab' + (mode === m ? ' on' : '')}
                  onClick={() => setMode(m)}>{m}</button>
              ))}
            </div></div>
        )}
        {fixedMode === 'cash' && type !== 'bank_deposit' && type !== 'bank_withdraw' &&
          <p className="k" style={{ marginTop: -6, marginBottom: 12 }}>Cash only.</p>}

        <div className="grid2">
          <div className="f"><label className="lbl">Reference</label>
            <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Bill / voucher" /></div>
          <div className="f"><label className="lbl">{type === 'wastage' ? 'What was wasted' : 'Remarks'}</label>
            <input value={remarks} onChange={(e) => setRemarks(e.target.value)}
              placeholder={type === 'wastage' ? 'e.g. tomato 4 kg' : 'Optional'} /></div>
        </div>

        <button className="btn" disabled={!ok || busy} onClick={save}>
          {busy ? 'Saving…' : 'Save and enter next'}
        </button>
        {saved > 0 && <p className="k" style={{ textAlign: 'center', marginTop: 12 }}>
          {saved} saved · last {money(lastAmt)}</p>}
        <button className="btn ghost" style={{ marginTop: 10 }} onClick={close}>
          {saved > 0 ? 'Done' : 'Cancel'}</button>
      </div>
    </div>
  );
}

/* ------------------------------ setup entries ----------------------------- */
function SetupForm({ c, close }) {
  const start = c.settings.start_date || '2026-08-17';
  const [type, setType] = useState('opening_purchase');
  const [date, setD] = useState(() => {
    const d = new Date(start + 'T00:00:00');
    if (isNaN(d.getTime())) return '2026-08-16';
    d.setDate(d.getDate() - 1);
    return d.toISOString().slice(0, 10);
  });
  const [partyId, setPartyId] = useState('');
  const [amount, setAmount] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saved, setSaved] = useState(0);
  const amtRef = useRef(null);

  const kinds = [
    ['opening_purchase', 'Opening purchase'],
    ['investment', 'Initial investment'],
    ['renovation', 'Renovation expense'],
    ['loan_in', 'Loan received'],
    ['loan_repay', 'Loan repaid'],
  ];
  const needsParty = ['opening_purchase', 'loan_in', 'loan_repay'].includes(type);
  const kind = type === 'opening_purchase' ? 'supplier' : 'customer';

  const save = async () => {
    await c.run('setupEntry', {
      type, date, partyId: needsParty ? Number(partyId) || null : null,
      amount: parseFloat(amount) || 0, mode: type === 'opening_purchase' ? 'credit' : 'cash', remarks,
    }, null, true);
    setSaved((n) => n + 1); setAmount(''); setRemarks('');
    amtRef.current?.focus();
  };

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div><div className="brand" style={{ fontSize: 18 }}>Opening &amp; investment</div>
            <div className="sub">everything before {dshow(start)}</div></div>
          <button className="pill" onClick={close}>Close</button>
        </div>

        <div className="save-top">
          <button className="btn" disabled={!(parseFloat(amount) > 0)} onClick={save}>
            Save{saved > 0 ? ` · ${saved} done` : ''}</button>
        </div>

        <div className="warn" style={{ marginTop: 0 }}>
          These sit outside the daily cash book. They tell you what has gone into the shop —
          they do not touch today's drawer.
        </div>

        <div className="f" style={{ marginTop: 14 }}><label className="lbl">What is this?</label>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {kinds.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>

        <div className="f"><label className="lbl">Date — must be before {start}</label>
          <input type="date" value={date} max={start} onChange={(e) => setD(e.target.value)} /></div>

        {needsParty && <PartyPicker c={c} kind={kind} value={partyId} onChange={setPartyId} />}
        {needsParty && kind === 'customer' &&
          <p className="k" style={{ marginTop: -6, marginBottom: 12 }}>
            If the lender is not listed, ask the admin to add them (Reports → Add ledger).</p>}

        <div className="f"><label className="lbl">Amount</label>
          <input ref={amtRef} inputMode="decimal" autoFocus value={amount} placeholder="0"
            onChange={(e) => setAmount(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && parseFloat(amount) > 0) save(); }}
            style={{ fontFamily: 'var(--mono)', fontSize: 26, padding: '16px 14px' }} /></div>

        <div className="f"><label className="lbl">Remarks</label>
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)}
            placeholder="e.g. tiles and shelving" /></div>

        <button className="btn" disabled={!(parseFloat(amount) > 0)} onClick={save}>Save and add another</button>
        {saved > 0 && <p className="k" style={{ textAlign: 'center', marginTop: 12 }}>{saved} saved</p>}
        <button className="btn ghost" style={{ marginTop: 10 }} onClick={close}>Done</button>
      </div>
    </div>
  );
}

/* --------------------------------- pickers -------------------------------- */
function PartyForm({ c, close }) {
  const admin = c.me.role === 'ADMIN';   // a manager can add suppliers only
  const [kind, setKind] = useState('supplier');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [opening, setOpening] = useState('');
  const [saved, setSaved] = useState(0);
  const nameRef = useRef(null);

  const save = async () => {
    await c.run('party', { kind, name, phone, opening }, name.trim() + ' added', true);
    setSaved((n) => n + 1); setName(''); setPhone(''); setOpening('');
    nameRef.current?.focus();
  };

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div className="brand" style={{ fontSize: 18 }}>{admin ? 'New ledger · admin' : 'New supplier'}</div>
          <button className="pill" onClick={close}>Close</button>
        </div>
        <div className="save-top">
          <button className="btn" disabled={!name.trim()} onClick={save}>
            Add {kind}{saved > 0 ? ` · ${saved} done` : ''}</button>
        </div>
        {admin && <div className="f"><label className="lbl">Type</label>
          <div className="tabs" style={{ padding: 0 }}>
            {['supplier', 'customer', 'expense'].map((k) => (
              <button key={k} type="button" className={'tab' + (kind === k ? ' on' : '')}
                onClick={() => setKind(k)}>{k}</button>))}
          </div></div>}
        <div className="f"><label className="lbl">Name</label>
          <input ref={nameRef} autoFocus value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) save(); }}
            placeholder={kind === 'expense' ? 'e.g. Chitty, Rent, Electricity' : 'e.g. ABC Vegetables'} /></div>
        {kind !== 'expense' && <div className="grid2">
          <div className="f"><label className="lbl">Phone</label>
            <input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
          <div className="f"><label className="lbl">Opening balance</label>
            <input inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="0" /></div>
        </div>}
        {kind === 'expense' && <p className="k" style={{ marginBottom: 12 }}>
          Expense ledgers show in Entry → Expense. Every payment is kept under the ledger in Books → Expenses.</p>}
        <button className="btn ghost" onClick={close}>Done</button>
      </div>
    </div>
  );
}

function ItemForm({ c, close }) {
  const blank = { id: null, name: '', unit: 'kg', category: 'vegetables', saleRate: '', costRate: '', supplierId: '' };
  const [f, setF] = useState(blank);
  const [q, setQ] = useState('');
  const [sec, setSec] = useState('all');
  const [saved, setSaved] = useState(0);
  const nameRef = useRef(null);

  const set = (patch) => setF({ ...f, ...patch });
  const editing = f.id !== null;

  const list = c.items
    .filter((i) => sec === 'all' || (i.category || 'vegetables') === sec)
    .filter((i) => !q.trim() || i.name.toLowerCase().includes(q.trim().toLowerCase()));

  const load = (it) => setF({
    id: it.id, name: it.name, unit: it.unit, category: it.category || 'vegetables',
    saleRate: String(Number(it.sale_rate) || ''), costRate: String(Number(it.cost_rate) || ''),
    supplierId: it.supplier_id || '',
  });

  const save = async () => {
    const payload = {
      name: f.name, unit: f.unit, category: f.category,
      saleRate: f.saleRate, costRate: f.costRate, supplierId: Number(f.supplierId) || null,
    };
    if (editing) await c.run('itemUpdate', { ...payload, id: f.id }, f.name + ' updated', true);
    else await c.run('item', payload, f.name + ' added', true);
    setSaved((n) => n + 1);
    setF(blank);
    nameRef.current?.focus();
  };

  const margin = (() => {
    const sr = parseFloat(f.saleRate), cr = parseFloat(f.costRate);
    return sr > 0 && cr > 0 ? ((sr - cr) / sr) * 100 : null;
  })();

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div><div className="brand" style={{ fontSize: 18 }}>{editing ? 'Edit item' : 'Items'}</div>
            <div className="sub">{c.items.length} items · tap one to change its rate</div></div>
          <button className="pill" onClick={close}>Close</button>
        </div>

        <div className="save-top">
          <button className="btn" disabled={!f.name.trim()} onClick={save}>
            {editing ? 'Save changes' : 'Add item'}{saved > 0 && !editing ? ` · ${saved} done` : ''}
          </button>
        </div>

        {/* the form */}
        <div className="card" style={{ marginTop: 0, borderColor: editing ? 'var(--mango)' : 'var(--line)' }}>
          <div className="f"><label className="lbl">{editing ? 'Name' : 'New item name'}</label>
            <input ref={nameRef} autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter' && f.name.trim()) save(); }}
              placeholder="e.g. Tomato" /></div>

          <div className="f"><label className="lbl">Section</label>
            <div className="tabs" style={{ padding: 0 }}>
              {SECTIONS.map(([k, l]) => (
                <button key={k} type="button" className={'tab' + (f.category === k ? ' on' : '')}
                  onClick={() => set({ category: k })}>{l}</button>))}
            </div></div>

          <div className="f"><label className="lbl">Unit</label>
            <div className="tabs" style={{ padding: 0 }}>
              {['kg', 'box', 'bag', 'piece', 'bunch'].map((u) => (
                <button key={u} type="button" className={'tab' + (f.unit === u ? ' on' : '')}
                  onClick={() => set({ unit: u })}>{u}</button>))}
            </div></div>

          <div className="grid2">
            <div className="f"><label className="lbl">Selling rate</label>
              <input inputMode="decimal" value={f.saleRate} onChange={(e) => set({ saleRate: e.target.value })}
                placeholder="0" style={{ fontFamily: 'var(--mono)', fontSize: 18 }} /></div>
            <div className="f"><label className="lbl">Cost rate</label>
              <input inputMode="decimal" value={f.costRate} onChange={(e) => set({ costRate: e.target.value })}
                placeholder="0" style={{ fontFamily: 'var(--mono)', fontSize: 18 }} /></div>
          </div>
          {margin !== null && (
            <p className="k" style={{ marginTop: -6, marginBottom: 12 }}>
              Margin {margin.toFixed(1)}% · ₹{(parseFloat(f.saleRate) - parseFloat(f.costRate)).toFixed(2)} per {f.unit}
            </p>
          )}

          <PartyPicker c={c} kind="supplier" value={f.supplierId} onChange={(v) => set({ supplierId: v })} />

          <button className="btn" disabled={!f.name.trim()} onClick={save}>
            {editing ? 'Save changes' : 'Add item'}</button>
          {editing && (
            <button className="btn ghost" style={{ marginTop: 10 }} onClick={() => setF(blank)}>
              Cancel — add a new one instead</button>
          )}
          {saved > 0 && !editing && <p className="k" style={{ textAlign: 'center', marginTop: 10 }}>{saved} saved</p>}
        </div>

        {/* the list */}
        <div className="card">
          <span className="lbl">All items</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item name" />
          <div className="tabs">
            {[['all', 'All'], ...SECTIONS].map(([k, l]) => (
              <button key={k} className={'tab' + (sec === k ? ' on' : '')} onClick={() => setSec(k)}>{l}</button>))}
          </div>
          {list.length === 0
            ? <p className="empty">No items here yet.</p>
            : list.map((it) => {
              const sr = Number(it.sale_rate), cr = Number(it.cost_rate);
              const m = sr > 0 && cr > 0 ? ((sr - cr) / sr) * 100 : null;
              return (
                <div className="item" key={it.id}>
                  <button style={{ textAlign: 'left', flex: 1 }} onClick={() => load(it)}>
                    <b style={{ fontSize: 15, color: f.id === it.id ? 'var(--mango)' : 'inherit' }}>{it.name}</b>
                    <small>{it.category || 'vegetables'} · per {it.unit} · cost {money(cr)} → sell {money(sr)}
                      {m !== null ? ` · ${m.toFixed(0)}%` : ''}</small>
                  </button>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="pill" onClick={() => load(it)}>edit</button>
                    {c.me.role === 'ADMIN' && (
                      <button className="pill" onClick={() => {
                        if (window.confirm(`Remove ${it.name}? Past bills keep it.`))
                          c.run('removeItem', { id: it.id }, 'Item removed', true);
                      }}>×</button>
                    )}
                  </div>
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------- ordering -------------------------------- */
function OrderForm({ c, close }) {
  const [supplierId, setSupplierId] = useState('');
  const [qty, setQty] = useState({});
  const [remarks, setRemarks] = useState('');

  const supplier = c.parties.find((p) => p.id === Number(supplierId));
  const mine = c.items.filter((i) => !supplierId || !i.supplier_id || i.supplier_id === Number(supplierId));
  const rows = Object.entries(qty).filter(([, v]) => parseFloat(v) > 0)
    .map(([itemId, v]) => ({ itemId: Number(itemId), qty: parseFloat(v) }));

  const textList = rows.map((r) => {
    const it = c.items.find((i) => i.id === r.itemId);
    return `${it.name} — ${r.qty} ${it.unit}`;
  }).join('\n');

  const share = async () => {
    const msg = `${c.settings.shop_name} order ${dshow(c.date)}\n\n${textList}${remarks ? '\n\n' + remarks : ''}`;
    try {
      if (navigator.share) await navigator.share({ text: msg });
      else { await navigator.clipboard.writeText(msg); c.say('Order copied — paste into WhatsApp'); }
    } catch { /* user cancelled */ }
  };

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div><div className="brand" style={{ fontSize: 18 }}>Pass an order</div>
            <div className="sub">short items → supplier</div></div>
          <button className="pill" onClick={close}>Close</button>
        </div>

        <PartyPicker c={c} kind="supplier" value={supplierId} onChange={setSupplierId} />

        {c.items.length === 0
          ? <p className="empty">No items yet. Add them from Entry → Add item.</p>
          : (
            <div className="card" style={{ marginTop: 0 }}>
              <span className="lbl">Quantity short</span>
              {mine.map((i) => (
                <div className="den" key={i.id} style={{ gridTemplateColumns: '1fr 90px 44px' }}>
                  <b style={{ fontFamily: 'var(--body)', fontSize: 14 }}>{i.name}</b>
                  <input inputMode="decimal" value={qty[i.id] || ''} placeholder="0"
                    onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} style={{ padding: '10px 12px' }} />
                  <span className="amt">{i.unit}</span>
                </div>
              ))}
            </div>
          )}

        <div className="f" style={{ marginTop: 14 }}><label className="lbl">Note to supplier</label>
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" /></div>

        <button className="btn" disabled={!supplierId || rows.length === 0}
          onClick={() => c.run('order', { date: c.date, supplierId: Number(supplierId), rows, remarks },
            `Order passed to ${supplier?.name || 'supplier'}`)}>
          Save order — {rows.length} items
        </button>
        <button className="btn ghost" style={{ marginTop: 10 }} disabled={rows.length === 0} onClick={share}>
          Send on WhatsApp
        </button>
      </div>
    </div>
  );
}

/* --------------------------------- bills ---------------------------------- */
function BillForm({ c, close }) {
  const [img, setImg] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [amount, setAmount] = useState('');
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);

  // Shrink the photo in the browser — a raw phone photo is far too big to store.
  const pick = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const im = new Image();
      im.onload = () => {
        const max = 1100;
        const scale = Math.min(1, max / Math.max(im.width, im.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(im.width * scale);
        cv.height = Math.round(im.height * scale);
        cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
        setImg(cv.toDataURL('image/jpeg', 0.55));
      };
      im.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const save = async () => {
    setBusy(true);
    await c.run('bill', { date: c.date, supplierId: Number(supplierId) || null, amount: parseFloat(amount) || null, ref, image: img }, 'Bill saved');
    setBusy(false);
  };

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div className="brand" style={{ fontSize: 18, marginBottom: 14 }}>Upload a bill</div>
        <div className="f"><label className="lbl">Photo of the bill</label>
          <input type="file" accept="image/*" capture="environment" onChange={pick} style={{ padding: 10 }} /></div>
        {img && <img src={img} alt="bill" style={{ width: '100%', borderRadius: 12, marginBottom: 14 }} />}
        <PartyPicker c={c} kind="supplier" value={supplierId} onChange={setSupplierId} />
        <div className="grid2">
          <div className="f"><label className="lbl">Amount</label>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div>
          <div className="f"><label className="lbl">Bill number</label>
            <input value={ref} onChange={(e) => setRef(e.target.value)} /></div>
        </div>
        <button className="btn" disabled={!img || busy} onClick={save}>{busy ? 'Saving…' : 'Save bill'}</button>
        <p className="empty" style={{ fontSize: 12 }}>
          Photos are shrunk before saving. Keep the paper bills as well — this is for quick reference, not a legal record.
        </p>
      </div>
    </div>
  );
}

/* ----------------------------- item billing ------------------------------- */
const SECTIONS = [['vegetables', 'Vegetables'], ['fruits', 'Fruits'], ['grocery', 'Grocery']];

function ItemBill({ c, kind, close }) {
  const [section, setSection] = useState('vegetables');
  const [item, setItem] = useState(null);
  const [qty, setQty] = useState('');
  const [rate, setRate] = useState('');
  const [sellRate, setSellRate] = useState('');
  const [cart, setCart] = useState([]);
  const [docId, setDocId] = useState(null);
  const [stage, setStage] = useState('items');      // items → pay → done
  const [custName, setCustName] = useState('');
  const [phone, setPhone] = useState('');
  const [partyId, setPartyId] = useState('');
  const [mode, setMode] = useState(kind === 'sale' ? 'cash' : 'credit');
  const [busy, setBusy] = useState(false);
  const qtyRef = useRef(null);

  const total = cart.reduce((a, l) => a + l.qty * l.rate, 0);
  const rateOf = (it) => Number(kind === 'sale' ? it.sale_rate : it.cost_rate) || 0;
  const list = c.items.filter((i) => (i.category || 'vegetables') === section);
  const supplier = c.parties.find((p) => p.id === Number(partyId));

  const pickItem = (it) => {
    setItem(it); setRate(String(rateOf(it) || '')); setSellRate(String(Number(it.sale_rate) || '')); setQty('');
  };

  const addLine = () => {
    const q = parseFloat(qty), r = parseFloat(rate);
    if (!(q > 0) || !(r >= 0)) return;
    setCart([...cart, {
      itemId: item.id, name: item.name, unit: item.unit, qty: q, rate: r,
      saleRate: kind === 'purchase' ? parseFloat(sellRate) || 0 : 0,
    }]);
    setItem(null); setQty(''); setRate(''); setSellRate('');
  };

  const save = async () => {
    if (kind === 'purchase' && !partyId) { c.say('Choose the supplier first.'); return; }
    setBusy(true);
    try {
      const body = {
        kind, date: c.date,
        lines: cart.map((l) => ({ itemId: l.itemId, qty: l.qty, rate: l.rate, saleRate: l.saleRate })),
        custName, phone, partyId: kind === 'purchase' ? Number(partyId) : null, mode,
      };
      const r = kind === 'purchase' ? await postPurchase(c, 'bill_doc', body) : await post('bill_doc', body);
      setDocId(r.docId);
      await c.refresh();
      setStage('done');
    } catch (e) { c.say(e.message); }
    setBusy(false);
  };

  const billText = () => {
    const line = '--------------------------------';
    return `*${c.settings.shop_name}*\n` +
      `${c.settings.shop_tagline || 'Fresher choices, happier tomorrows'}\n` +
      (c.settings.shop_address ? `${c.settings.shop_address}\n` : '') +
      (c.settings.shop_phone ? `Ph: ${c.settings.shop_phone}\n` : '') +
      `${line}\n*CASH BILL*  No ${String(docId || '').padStart(6, '0')}\n` +
      `Date: ${c.date.split('-').reverse().join('/')}\n${line}\n` +
      cart.map((l, i) =>
        `${i + 1}. ${l.name}\n    ${l.qty} ${l.unit} x ₹${Number(l.rate).toFixed(2)} = ₹${(l.qty * l.rate).toFixed(2)}`
      ).join('\n') +
      `\n${line}\nItems: ${cart.length}\n*GRAND TOTAL  ₹${total.toFixed(2)}*\n${line}\n` +
      `Payment: ${mode === 'cash' ? 'Cash / UPI' : 'Credit'}\n\nThank you! Visit again`;
  };

  const sendWhatsApp = () => {
    const num = phone.replace(/\D/g, '');
    const to = num.length === 10 ? '91' + num : num;
    window.open(`https://wa.me/${to}?text=${encodeURIComponent(billText())}`, '_blank');
  };

  const upi = c.settings.upi_id;
  const qrUrl = upi
    ? 'https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=' +
      encodeURIComponent(`upi://pay?pa=${upi}&pn=${encodeURIComponent(c.settings.upi_name || c.settings.shop_name)}&am=${total.toFixed(2)}&cu=INR`)
    : '';

  return (
    <div className="fullscreen">
      {/* header */}
      <div className="fs-bar">
        <div style={{ flex: 1 }}>
          <div className="brand" style={{ fontSize: 16 }}>{kind === 'sale' ? 'Item billing' : 'Item purchase'}</div>
          <div className="sub">{dshow(c.date)} · {cart.length} items · {money(total)}</div>
        </div>
        <button className="pill" onClick={close}>Close</button>
      </div>

      {/* sections always on top */}
      {stage === 'items' && (
        <div className="fs-tabs">
          {SECTIONS.map(([k, l]) => (
            <button key={k} className={'tab' + (section === k ? ' on' : '')}
              onClick={() => { setSection(k); setItem(null); }}>{l}</button>
          ))}
        </div>
      )}

      <div className="fs-body">
        {/* --- item list --- */}
        {stage === 'items' && !item && (
          list.length === 0
            ? <p className="empty">No items in this section. Entry → Add item.</p>
            : (
              <div className="card" style={{ marginTop: 0 }}>
                {list.map((it) => (
                  <button key={it.id} className="item" style={{ width: '100%', textAlign: 'left' }}
                    onClick={() => pickItem(it)}>
                    <div><b style={{ fontSize: 16 }}>{it.name}</b>
                      <small>per {it.unit}
                        {kind === 'purchase' ? ` · sells at ${money(it.sale_rate)}` : ''}</small></div>
                    <span className="v" style={{ color: 'var(--mango)', fontSize: 16 }}>{money(rateOf(it))}</span>
                  </button>
                ))}
              </div>
            )
        )}

        {/* --- quantity --- */}
        {stage === 'items' && item && (
          <div className="card" style={{ marginTop: 0 }}>
            <span className="lbl">{item.name} · per {item.unit}</span>
            {kind === 'purchase' && (
              <p className="k" style={{ marginBottom: 10 }}>Selling at {money(item.sale_rate)} now.</p>
            )}
            <div className="f">
              <label className="lbl">Quantity in {item.unit}</label>
              <input ref={qtyRef} inputMode="decimal" autoFocus value={qty} placeholder="0"
                onChange={(e) => setQty(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addLine()}
                style={{ fontFamily: 'var(--mono)', fontSize: 32, padding: '18px 14px' }} />
            </div>
            <div className="f">
              <label className="lbl">{kind === 'sale' ? 'Selling rate' : 'Cost rate'}</label>
              <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)}
                style={{ fontFamily: 'var(--mono)', fontSize: 20 }} />
            </div>
            {kind === 'purchase' && (
              <div className="f">
                <label className="lbl">Selling rate from now</label>
                <input inputMode="decimal" value={sellRate} onChange={(e) => setSellRate(e.target.value)}
                  style={{ fontFamily: 'var(--mono)', fontSize: 20 }} />
                <p className="k" style={{ marginTop: 6 }}>
                  {parseFloat(sellRate) > 0 && parseFloat(rate) > 0
                    ? `Margin ${(((parseFloat(sellRate) - parseFloat(rate)) / parseFloat(sellRate)) * 100).toFixed(1)}% · ` +
                      `₹${(parseFloat(sellRate) - parseFloat(rate)).toFixed(2)} per ${item.unit}`
                    : 'Set what you will sell this at — it updates the item rate.'}
                </p>
              </div>
            )}
            <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Amount</b>
              <b className="v" style={{ fontSize: 24, color: 'var(--mango)' }}>
                {money((parseFloat(qty) || 0) * (parseFloat(rate) || 0))}</b></div>
            <button className="btn" style={{ marginTop: 12 }} disabled={!(parseFloat(qty) > 0)} onClick={addLine}>
              Add to bill</button>
            <button className="btn ghost" style={{ marginTop: 10 }} onClick={() => setItem(null)}>Back to list</button>
          </div>
        )}

        {/* --- bill --- */}
        {stage === 'pay' && (
          <>
            <div className="card" style={{ marginTop: 0 }}>
              <span className="lbl">The bill</span>
              {cart.map((l, i) => (
                <div className="item" key={i}>
                  <div><b style={{ fontSize: 14 }}>{l.name}</b>
                    <small>{l.qty} {l.unit} × {money(l.rate)}</small></div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span className="v">{money(l.qty * l.rate)}</span>
                    <button className="pill" onClick={() => setCart(cart.filter((_, j) => j !== i))}>×</button>
                  </div>
                </div>
              ))}
              <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Total</b>
                <b className="big" style={{ fontSize: 28, color: 'var(--mango)' }}>{money(total)}</b></div>
            </div>

            {kind === 'purchase'
              ? (
                <>
                  <PartyPicker c={c} kind="supplier" value={partyId} onChange={setPartyId} />
                  <p className="k" style={{ marginTop: -6, marginBottom: 12 }}>
                    {supplier ? `Goes to ${supplier.name}'s account — payable now ${money(outstanding(c, supplier.id))}`
                      : 'Choose the supplier so it lands in his account.'}
                  </p>
                  <BudgetHint c={c} partyId={partyId ? Number(partyId) : null} amt={total} />
                </>
              )
              : (
                <div className="grid2">
                  <div className="f"><label className="lbl">Customer — optional</label>
                    <input value={custName} onChange={(e) => setCustName(e.target.value)} placeholder="Skip if not needed" /></div>
                  <div className="f"><label className="lbl">Phone — for WhatsApp</label>
                    <input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10 digits" /></div>
                </div>
              )}

            <div className="f"><label className="lbl">{kind === 'sale' ? 'Paid by' : 'Payment'}</label>
              <div className="tabs" style={{ padding: 0 }}>
                {['cash', 'credit'].map((m) => (
                  <button key={m} className={'tab' + (mode === m ? ' on' : '')} onClick={() => setMode(m)}>{m}</button>))}
              </div></div>

            {kind === 'sale' && mode === 'cash' && (
              <div className="card" style={{ textAlign: 'center' }}>
                <span className="lbl">Scan to pay {money(total)}</span>
                {qrUrl
                  ? <img src={qrUrl} alt="UPI QR" style={{ width: 220, height: 220, borderRadius: 12, background: '#fff', padding: 8 }} />
                  : <p className="empty">Add your UPI ID in Reports → Settings to show a QR here.</p>}
                {upi && <p className="k" style={{ marginTop: 8 }}>{upi}</p>}
              </div>
            )}

            <button className="btn" disabled={busy || cart.length === 0} onClick={save}>
              {busy ? 'Saving…' : `Save bill ${money(total)}`}</button>
            <button className="btn ghost" style={{ marginTop: 10 }} onClick={() => setStage('items')}>
              + Add more items</button>
          </>
        )}

        {/* --- saved --- */}
        {stage === 'done' && (
          <>
            <div className="card" style={{ marginTop: 0, textAlign: 'center' }}>
              <div className="big" style={{ color: 'var(--leaf)' }}>{money(total)}</div>
              <p className="k" style={{ marginTop: 8 }}>
                Saved to the {kind === 'sale' ? 'sales' : 'purchase'} register
                {kind === 'purchase' && supplier ? ` under ${supplier.name}` : ''}.
              </p>
            </div>

            <div id="print-bill" className="bill-sheet">
              <div className="rcpt">
                <div className="rcpt-head">
                  <div className="rcpt-name">{c.settings.shop_name}</div>
                  <div className="rcpt-tag">{c.settings.shop_tagline || 'Fresher choices, happier tomorrows'}</div>
                  <div className="rcpt-addr">{c.settings.shop_address}</div>
                  {c.settings.shop_phone && <div className="rcpt-addr">Ph: {c.settings.shop_phone}</div>}
                </div>

                <div className="rcpt-title">CASH BILL</div>

                <div className="rcpt-meta">
                  <div>Bill No : {String(docId || '—').padStart(6, '0')}</div>
                  <div>Cashier : {c.me.name}</div>
                  <div>Date : {c.date.split('-').reverse().join('/')}</div>
                  <div>Time : {new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
                </div>

                {custName && <div className="rcpt-cust">{custName}{phone ? ' · ' + phone : ''}</div>}

                <table className="rcpt-table">
                  <thead>
                    <tr><th>#</th><th style={{ textAlign: 'left' }}>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr>
                  </thead>
                  <tbody>
                    {cart.map((l, i) => (
                      <tr key={i}>
                        <td>{i + 1}</td>
                        <td style={{ textAlign: 'left' }}>{l.name}</td>
                        <td>{l.qty} {l.unit}</td>
                        <td>{Number(l.rate).toFixed(2)}</td>
                        <td>{(l.qty * l.rate).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="rcpt-tot">
                  <div><span>Total items</span><span>{cart.length}</span></div>
                  <div><span>Sub total</span><span>₹ {total.toFixed(2)}</span></div>
                  <div className="grand"><span>GRAND TOTAL</span><span>₹ {total.toFixed(2)}</span></div>
                </div>

                <div className="rcpt-pay">Payment : {mode === 'cash' ? 'Cash / UPI' : 'Credit'}</div>
                <div className="rcpt-thanks">Thank you! Visit again</div>
              </div>
            </div>

            <button className="btn" onClick={() => window.print()}>Print this bill</button>
            {kind === 'sale' && (
              <button className="btn ghost" style={{ marginTop: 10 }} disabled={phone.replace(/\D/g, '').length < 10}
                onClick={sendWhatsApp}>
                Send on WhatsApp</button>
            )}
            <button className="btn ghost" style={{ marginTop: 10 }}
              onClick={() => { setCart([]); setCustName(''); setPhone(''); setStage('items'); }}>
              New bill</button>
            <button className="btn ghost" style={{ marginTop: 10 }} onClick={close}>Done</button>
          </>
        )}
      </div>

      {/* running total bar */}
      {stage === 'items' && cart.length > 0 && !item && (
        <div className="fs-foot">
          <div><div className="k">{cart.length} items</div>
            <div className="big" style={{ fontSize: 22 }}>{money(total)}</div></div>
          <button className="btn" style={{ width: 'auto', padding: '14px 22px' }}
            onClick={() => setStage('pay')}>Bill →</button>
        </div>
      )}
    </div>
  );
}

/* --------------------------- balance adjustment --------------------------- */
function AdjustForm({ c, close }) {
  const [target, setTarget] = useState('cash');
  const [name, setName] = useState('');
  const [correct, setCorrect] = useState('');
  const [reason, setReason] = useState('');

  const current = target === 'cash' ? c.expectedCash : c.bankTotal;
  const wanted = correct === '' ? null : parseFloat(correct);
  const gap = wanted === null || isNaN(wanted) ? 0 : wanted - current;
  const ok = gap !== 0 && reason.trim().length >= 3;

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div><div className="brand" style={{ fontSize: 18 }}>Adjust balance</div>
            <div className="sub">admin only · {dshow(c.date)}</div></div>
          <button className="pill" onClick={close}>Close</button>
        </div>

        <div className="f"><label className="lbl">What are you correcting?</label>
          <div className="tabs" style={{ padding: 0 }}>
            {[['cash', 'Cash in drawer'], ['reserve', 'Reserve']].map(([k, l]) => (
              <button key={k} type="button" className={'tab' + (target === k ? ' on' : '')}
                onClick={() => setTarget(k)}>{l}</button>))}
          </div></div>

        {target === 'reserve' && (
          <div className="f"><label className="lbl">Held with</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. SBI current, or Abi" /></div>
        )}

        <div className="card" style={{ marginTop: 0 }}>
          <div className="rowb"><span className="k">App shows now</span><span className="v">{money(current)}</span></div>
          <div className="rowb"><span className="k">You are setting it to</span>
            <span className="v">{wanted === null ? '—' : money(wanted)}</span></div>
          <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Correction</b>
            <b className="v" style={{ fontSize: 18, color: gap > 0 ? 'var(--leaf)' : gap < 0 ? 'var(--beet)' : 'var(--muted)' }}>
              {gap > 0 ? '+' : ''}{money(gap)}</b></div>
        </div>

        <div className="f" style={{ marginTop: 14 }}><label className="lbl">Correct amount right now</label>
          <input inputMode="decimal" autoFocus value={correct} placeholder="0"
            onChange={(e) => setCorrect(e.target.value)}
            style={{ fontFamily: 'var(--mono)', fontSize: 26, padding: '16px 14px' }} /></div>

        <div className="f"><label className="lbl">Reason — required</label>
          <input value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. sale of 14th entered twice" /></div>

        <button className="btn" disabled={!ok}
          onClick={() => c.run('adjust', { target, name, gap, reason, date: c.date },
            'Balance adjusted')}>
          Adjust by {gap > 0 ? '+' : ''}{money(gap)}
        </button>
        <p className="empty" style={{ fontSize: 12 }}>
          Nothing is erased. The correction is written as its own entry with your reason,
          visible in the ledger and the activity log.
        </p>
      </div>
    </div>
  );
}

/* ------------------------------ stock value ------------------------------- */
function StockForm({ c, close }) {
  const [value, setValue] = useState('');
  const [remarks, setRemarks] = useState('');
  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div className="brand" style={{ fontSize: 18, marginBottom: 14 }}>Stock value</div>
        <p className="k" style={{ marginBottom: 14 }}>
          Walk the shop, value what is on the racks at your cost, and enter one figure. Weekly is enough.
        </p>
        <div className="f"><label className="lbl">Value on {dshow(c.date)}</label>
          <input inputMode="decimal" autoFocus value={value} placeholder="0"
            onChange={(e) => setValue(e.target.value)}
            style={{ fontFamily: 'var(--mono)', fontSize: 26, padding: '16px 14px' }} /></div>
        <div className="f"><label className="lbl">Remarks</label>
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" /></div>
        <button className="btn" disabled={!(parseFloat(value) >= 0)}
          onClick={() => c.run('stock', { date: c.date, value: parseFloat(value), remarks }, 'Stock value saved')}>
          Save</button>
      </div>
    </div>
  );
}

/* ------------------------------ bulk upload ------------------------------- */
function BulkForm({ c, close }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const parsed = useMemo(() => {
    const lines = text.trim().split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return { rows: [], problems: [] };
    const head = lines[0].toLowerCase();
    const body = head.includes('date') && head.includes('amount') ? lines.slice(1) : lines;
    const rows = [], problems = [];
    body.forEach((line, i) => {
      const cell = line.split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
      const [date, type, partyName, amount, mode, category, ref] = cell;
      const n = i + 2;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return problems.push(`Line ${n}: date must look like 2026-08-18`);
      if (!LABEL[type]) return problems.push(`Line ${n}: type "${type}" is not valid`);
      if (!(parseFloat(amount) > 0)) return problems.push(`Line ${n}: amount is missing`);
      if (!MODES.includes((mode || '').toLowerCase())) return problems.push(`Line ${n}: mode must be one of ${MODES.join(', ')}`);
      let partyId = null;
      if (partyName) {
        const p = c.parties.find((x) => x.name.toLowerCase() === partyName.toLowerCase());
        if (!p) return problems.push(`Line ${n}: "${partyName}" is not in your lists`);
        partyId = p.id;
      }
      rows.push({ date, type, partyId, amount: parseFloat(amount), mode: mode.toLowerCase(), category: category || null, ref: ref || null });
    });
    return { rows, problems };
  }, [text, c.parties]);

  const total = parsed.rows.reduce((a, r) => a + r.amount, 0);

  const readFile = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => setText(String(r.result));
    r.readAsText(f);
  };

  return (
    <div className="sheet" onClick={close}>
      <div className="sheetin" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div><div className="brand" style={{ fontSize: 18 }}>Bulk upload</div>
            <div className="sub">past days from a CSV</div></div>
          <button className="pill" onClick={close}>Close</button>
        </div>
        <div className="warn" style={{ marginTop: 0 }}>
          Columns in this order:<br />
          <span style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>date, type, party, amount, mode, category, reference</span><br />
          Example: <span style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>2026-08-14, sale, Walk-in customer, 42000, cash, ,</span>
        </div>
        <div className="f" style={{ marginTop: 14 }}><label className="lbl">Choose a CSV file</label>
          <input type="file" accept=".csv,text/csv" onChange={readFile} style={{ padding: 10 }} /></div>
        <div className="f"><label className="lbl">Or paste the rows</label>
          <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)}
            style={{ fontFamily: 'var(--mono)', fontSize: 13 }} /></div>
        {parsed.problems.length > 0 && (
          <div className="warn"><b>Fix these first</b>
            {parsed.problems.slice(0, 8).map((p, i) => <div key={i}>{p}</div>)}
            {parsed.problems.length > 8 && <div>…and {parsed.problems.length - 8} more</div>}</div>
        )}
        {parsed.rows.length > 0 && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="rowb"><span className="k">Rows ready</span><span className="v">{parsed.rows.length}</span></div>
            <div className="rowb"><span className="k">Total value</span><span className="v">{money(total)}</span></div>
          </div>
        )}
        <button className="btn" style={{ marginTop: 14 }}
          disabled={busy || !parsed.rows.length || parsed.problems.length > 0}
          onClick={async () => { setBusy(true); await c.run('bulk', { rows: parsed.rows }, `${parsed.rows.length} entries uploaded`); setBusy(false); }}>
          {busy ? 'Uploading…' : `Upload ${parsed.rows.length || ''} entries`}
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------- books --------------------------------- */
function Books(c) {
  const [view, setView] = useState('supplier');
  const [open, setOpen] = useState(null);
  const [hist, setHist] = useState(null);

  // A ledger's full history is fetched when it is opened (the phone keeps only recent entries).
  useEffect(() => {
    if (!open) { setHist(null); return; }
    let live = true;
    setHist(null);
    fetch('/api/data?party=' + open, { cache: 'no-store' }).then((r) => r.json())
      .then((j) => { if (live) setHist(j.entries || []); }).catch(() => { if (live) setHist([]); });
    return () => { live = false; };
  }, [open, c.data.stamp]);

  if (open) {
    const p = c.parties.find((x) => x.id === open);
    if (!p) return <button className="pill" style={{ marginTop: 14 }} onClick={() => setOpen(null)}>← Back</button>;
    const rows = hist || c.entries.filter((t) => t.party_id === open);
    return (
      <>
        <button className="pill" style={{ marginTop: 14 }} onClick={() => setOpen(null)}>← Back</button>
        <div className="card">
          <span className="lbl">{p.kind} ledger</span>
          <div className="brand" style={{ fontSize: 20 }}>{p.name}</div>
          {p.kind === 'expense'
            ? <div className="rowb" style={{ marginTop: 12 }}><b className="k" style={{ color: 'var(--chalk)' }}>Total paid</b>
                <b className="v" style={{ fontSize: 19 }}>{money(rows.filter((t) => t.type === 'expense').reduce((a, t) => a + Number(t.amount), 0))}</b></div>
            : <>
              <div className="rowb" style={{ marginTop: 12 }}><span className="k">Opening</span><span className="v">{money(p.opening)}</span></div>
              <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Balance</b>
                <b className="v" style={{ fontSize: 19 }}>{money(outstanding(c, open))}</b></div>
            </>}
        </div>
        <div className="card">
          <span className="lbl">Transactions{hist ? ` · ${rows.length}` : ' · loading full history…'}</span>
          {rows.length === 0 ? <p className="empty">No entries yet.</p> : rows.map((t) => (
            <div className="item" key={t.id}>
              <div><b style={{ fontSize: 14 }}>{LABEL[t.type]}</b>
                <small>{dshow(t.date)} · {t.mode}{t.ref_no ? ' · ' + t.ref_no : ''}{t.remarks ? ' · ' + t.remarks : ''}</small></div>
              {p.kind === 'supplier' && t.bal_after != null
                ? <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <span className="v">{money(t.amount)}</span>
                    <small>Balance <b style={{ fontFamily: 'var(--mono)', color: 'var(--chalk)' }}>{money(t.bal_after)}</b></small></div>
                : <span className="v">{money(t.amount)}</span>}
            </div>
          ))}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="tabs" style={{ flexWrap: 'wrap' }}>
        {[['ledger', 'Ledger'], ['budget', 'Budget'], ['shoppers', 'Shoppers'], ['reserve', 'Reserve'], ['supplier', 'Payable'], ['customer', 'Receivable'], ['expense', 'Expenses'], ['orders', 'Orders'], ['items', 'Items'], ['bills', 'Bills']].map(([k, l]) => (
          <button key={k} className={'tab' + (view === k ? ' on' : '')} onClick={() => setView(k)}>{l}</button>))}
      </div>

      {(view === 'supplier' || view === 'customer' || view === 'expense') &&
        <PartyList key={view} c={c} kind={view} onOpen={setOpen} />}

      {view === 'ledger' && <Ledger c={c} />}

      {view === 'shoppers' && <Shoppers c={c} />}

      {view === 'reserve' && <Reserve c={c} />}

      {view === 'orders' && <Orders c={c} />}

      {view === 'budget' && <Budget c={c} />}

      {view === 'items' && (
        <div className="card">
          <span className="lbl">Items · {c.items.length}</span>
          {c.items.length === 0 ? <p className="empty">No items yet. Entry → Add item.</p> : c.items.map((i) => {
            const sup = c.parties.find((p) => p.id === i.supplier_id);
            return (
              <div className="item" key={i.id}>
                <div><b style={{ fontSize: 14 }}>{i.name}</b>
                  <small>{i.category || 'vegetables'} · {i.unit} · sell {money(i.sale_rate)} · cost {money(i.cost_rate)}
                    {sup ? ' · ' + sup.name : ''}</small></div>
                {c.me.role !== 'BILLING' &&
                  <button className="pill" onClick={() => c.setSheet('item')}>edit rates</button>}
              </div>
            );
          })}
        </div>
      )}

      {view === 'bills' && (
        <div className="card">
          <span className="lbl">Bills · {c.bills.length}</span>
          {c.bills.length === 0 ? <p className="empty">No bills uploaded. Entry → Upload a bill.</p> : c.bills.map((b) => {
            const sup = c.parties.find((p) => p.id === b.supplier_id);
            return (
              <div className="item" key={b.id}>
                <div><b style={{ fontSize: 14 }}>{sup?.name || 'Bill'}</b>
                  <small>{dshow(b.date)}{b.ref_no ? ' · ' + b.ref_no : ''} · by {b.uploaded_by}</small></div>
                <span className="v">{b.amount ? money(b.amount) : '—'}</span>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

/* ----------------------------- purchase budget ----------------------------- */

function Bar({ used, limit }) {
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  const col = used > limit ? 'var(--beet)' : pct > 85 ? 'var(--mango)' : 'var(--leaf)';
  return (
    <div style={{ height: 6, background: 'var(--line)', borderRadius: 99, marginTop: 6, overflow: 'hidden' }}>
      <div style={{ width: pct + '%', height: '100%', background: col }} />
    </div>
  );
}

function Budget({ c }) {
  const s = c.settings;
  const admin = c.me.role === 'ADMIN';
  const [on, setOn] = useState(!!s.budget_on);
  const [mode, setMode] = useState(shopIsFixed(c) ? 'amount' : 'pct');
  const [pct, setPct] = useState(String(num(s.budget_pct) || 70));
  const [fx, setFx] = useState({ d: String(Math.round(num(s.budget_daily)) || ''),
    w: String(Math.round(num(s.budget_weekly)) || ''), m: String(Math.round(num(s.budget_monthly)) || '') });
  const [edits, setEdits] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);

  const avg = salesAvg(c);
  const lim = shopLimits(c);
  const use = purchaseUse(c, null);
  const pctDay = avg * num(pct) / 100;

  const saveShop = async () => {
    setBusy(true);
    await c.run('budget', { on, pct: num(pct), mode, daily: num(fx.d), weekly: num(fx.w), monthly: num(fx.m) },
      'Budget saved', true);
    setBusy(false);
  };
  // Start the ₹ boxes from today's % figures, so there is something sensible to edit.
  const fillFromPct = () => setFx({ d: String(Math.round(pctDay)), w: String(Math.round(pctDay * 7)),
    m: String(Math.round(pctDay * daysInMonth(c.date))) });

  // Each supplier's share of purchases over the last 60 days.
  const from60 = addDays(c.date, -59);
  const hist = {}; let histTotal = 0;
  c.live.forEach((t) => {
    if (t.type === 'purchase' && t.party_id && t.date >= from60 && t.date <= c.date) {
      hist[t.party_id] = (hist[t.party_id] || 0) + Number(t.amount);
      histTotal += Number(t.amount);
    }
  });
  const histPct = (id) => (histTotal ? ((hist[id] || 0) / histTotal) * 100 : 0);

  const supp = c.parties.filter((p) => p.kind === 'supplier');
  const savedRow = (p) => ({
    mode: partyIsFixed(p) ? 'amount' : 'pct',
    share: num(p.budget_share) ? String(num(p.budget_share)) : '',
    d: num(p.budget_daily) ? String(Math.round(num(p.budget_daily))) : '',
    w: num(p.budget_weekly) ? String(Math.round(num(p.budget_weekly))) : '',
    m: num(p.budget_monthly) ? String(Math.round(num(p.budget_monthly))) : '',
  });
  const saved = Object.fromEntries(supp.map((p) => [p.id, savedRow(p)]));
  const rows = edits || saved;
  const isSet = (r) => (r.mode === 'amount' ? num(r.d) + num(r.w) + num(r.m) > 0 : num(r.share) > 0);
  const list = supp
    .filter((p) => showAll || hist[p.id] > 0 || isSet(rows[p.id]))
    .sort((a, b) => (isSet(rows[b.id]) - isSet(rows[a.id])) || ((hist[b.id] || 0) - (hist[a.id] || 0)));
  const pctTotal = Object.values(rows).reduce((a, r) => a + (r.mode === 'pct' ? num(r.share) : 0), 0);

  const setRow = (id, patch) => setEdits({ ...rows, [id]: { ...rows[id], ...patch } });
  // Fill the % of every supplier on % from its share of the last 60 days of purchases.
  const fromHistory = () => {
    const next = { ...rows };
    supp.forEach((p) => {
      if (next[p.id].mode !== 'pct') return;
      const h = histPct(p.id);
      next[p.id] = { ...next[p.id], share: h >= 0.1 ? String(Math.round(h * 10) / 10) : '' };
    });
    setEdits(next);
  };
  const same = (a, b) => a.mode === b.mode && num(a.share) === num(b.share) &&
    num(a.d) === num(b.d) && num(a.w) === num(b.w) && num(a.m) === num(b.m);
  const changed = edits ? Object.keys(edits).filter((id) => !same(edits[id], saved[id])) : [];
  const saveParties = async () => {
    setBusy(true);
    const ok = await c.run('partyBudgets', {
      rows: changed.map((id) => {
        const r = edits[id];
        return { id: Number(id), mode: r.mode, share: num(r.share), daily: num(r.d), weekly: num(r.w), monthly: num(r.m) };
      }),
    }, `${changed.length} supplier budgets saved`, true);
    if (ok) setEdits(null);
    setBusy(false);
  };

  const periods = [['ഇന്ന്', 'd', dshow(c.date)], ['ഈ ആഴ്ച', 'w', 'Mon–Sun'], ['ഈ മാസം', 'm', c.date.slice(0, 7)]];
  const box = { padding: '8px', fontSize: 13, fontFamily: 'var(--mono)' };
  const Toggle = ({ value, onPick }) => (
    <div className="tabs" style={{ padding: 0 }}>
      <button type="button" className={'tab' + (value === 'pct' ? ' on' : '')} onClick={() => onPick('pct')}>% സെയിൽസ്</button>
      <button type="button" className={'tab' + (value === 'amount' ? ' on' : '')} onClick={() => onPick('amount')}>₹ തുക</button>
    </div>
  );

  return (
    <>
      <div className="card">
        <span className="lbl">Purchase budget · {s.budget_on ? 'ON — over budget is blocked' : 'OFF'}</span>
        {shopIsFixed(c)
          ? <p className="k" style={{ marginBottom: 6 }}>ബജറ്റ് = admin ഇട്ട ₹ തുക (fixed).</p>
          : <>
              <div className="rowb"><span className="k">സെയിൽസ് ശരാശരി / ദിവസം · കഴിഞ്ഞ 28 ദിവസം</span>
                <span className="v">{money(avg)}</span></div>
              <p className="k" style={{ marginBottom: 6 }}>
                ബജറ്റ് = സെയിൽസിന്റെ {num(s.budget_pct) || 70}%. സെയിൽസ് മാറുന്നതനുസരിച്ച് ദിവസവും തനിയെ മാറും.</p>
            </>}
        {periods.map(([l, k, sub]) => (
          <div key={k} style={{ padding: '9px 0', borderTop: '1px dashed var(--line)' }}>
            <div className="rowb" style={{ padding: 0 }}>
              <span className="k">{l} <small style={{ opacity: .7 }}>· {sub}</small></span>
              <span className="v">{money(use[k])} / {lim[k] > 0 ? money(lim[k]) : 'no limit'}</span>
            </div>
            {lim[k] > 0 && <>
              <Bar used={use[k]} limit={lim[k]} />
              <p className="k" style={{ marginTop: 4, color: use[k] > lim[k] ? 'var(--beet)' : 'var(--leaf)' }}>
                {use[k] > lim[k] ? `${money(use[k] - lim[k])} കൂടുതൽ` : `ബാക്കി ${money(lim[k] - use[k])}`}</p>
            </>}
          </div>
        ))}
      </div>

      {admin && (
        <div className="card">
          <span className="lbl">Budget rule · admin</span>
          <div className="f">
            <div className="tabs" style={{ padding: 0 }}>
              <button type="button" className={'tab' + (on ? ' on' : '')} onClick={() => setOn(true)}>ON — block</button>
              <button type="button" className={'tab' + (!on ? ' on' : '')} onClick={() => setOn(false)}>OFF</button>
            </div>
          </div>
          <div className="f"><label className="lbl">കടയുടെ മൊത്തം ബജറ്റ് എങ്ങനെ</label>
            <Toggle value={mode} onPick={setMode} /></div>
          {mode === 'pct'
            ? <>
                <div className="f"><label className="lbl">Purchase = സെയിൽസിന്റെ എത്ര %</label>
                  <input inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></div>
                <p className="k" style={{ marginBottom: 12 }}>
                  ഇപ്പോഴത്തെ സെയിൽസ് വെച്ച്: ദിവസം {money(pctDay)} · ആഴ്ച {money(pctDay * 7)}
                  {' '}· മാസം {money(pctDay * daysInMonth(c.date))}</p>
              </>
            : <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                  {[['d', 'ദിവസം ₹'], ['w', 'ആഴ്ച ₹'], ['m', 'മാസം ₹']].map(([k, l]) => (
                    <div className="f" key={k}><label className="lbl">{l}</label>
                      <input inputMode="decimal" value={fx[k]} placeholder="0"
                        onChange={(e) => setFx({ ...fx, [k]: e.target.value })} /></div>
                  ))}
                </div>
                <p className="k" style={{ marginBottom: 12 }}>
                  ഒഴിച്ചിട്ടാൽ ആ കാലയളവിന് limit ഇല്ല. · <button className="pill" type="button" onClick={fillFromPct}>
                  {num(pct) || 70}% കണക്ക് വെച്ച് നിറയ്ക്കുക</button></p>
              </>}
          <button className="btn" disabled={busy} onClick={saveShop}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      )}

      <div className="card">
        <span className="lbl">Party-wise budget</span>
        <p className="k" style={{ marginBottom: 8 }}>
          ഓരോ supplier-നും <b>%</b> (മൊത്തം ബജറ്റിന്റെ ഭാഗം — ₹1,00,000-ന്റെ 26% = ₹26,000) അല്ലെങ്കിൽ <b>₹ തുക</b> നേരിട്ട്.
          ഒന്നും ഇടാത്ത supplier-ന് സ്വന്തം limit ഇല്ല, കടയുടെ മൊത്തം ബജറ്റ് മാത്രം.</p>
        {admin && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
            <button className="pill" onClick={fromHistory}>ചരിത്രം വെച്ച് % നിറയ്ക്കുക</button>
            {edits && <button className="pill" onClick={() => setEdits(null)}>Undo changes</button>}
            <span className="k" style={{ color: pctTotal > 100.5 ? 'var(--beet)' : 'var(--muted)' }}>
              % ആകെ {Math.round(pctTotal * 10) / 10}%{pctTotal > 100.5 ? ' — 100% കൂടുതൽ' : ''}</span>
          </div>
        )}
        {list.length === 0 ? <p className="empty">കഴിഞ്ഞ 60 ദിവസത്തിൽ purchase ഇല്ല.</p> : list.map((p) => {
          const r = rows[p.id];
          const pl = r.mode === 'amount'
            ? { d: num(r.d), w: num(r.w), m: num(r.m) }
            : { d: lim.d * num(r.share) / 100, w: lim.w * num(r.share) / 100, m: lim.m * num(r.share) / 100 };
          const u = purchaseUse(c, p.id);
          const part = (l, k) => `${l} ${money(u[k])}${pl[k] > 0 ? ' / ' + money(pl[k]) : ''}`;
          return (
            <div key={p.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
              <div className="rowb" style={{ padding: 0, alignItems: 'center' }}>
                <div style={{ minWidth: 0 }}>
                  <b style={{ fontSize: 14 }}>{p.name}</b>
                  <small className="k" style={{ display: 'block' }}>ചരിത്രം {histPct(p.id).toFixed(1)}% · {money(hist[p.id] || 0)}</small>
                </div>
                {admin
                  ? <div style={{ display: 'flex', gap: 4 }}>
                      {['pct', 'amount'].map((m) => (
                        <button key={m} type="button" className={'pill' + (r.mode === m ? ' on' : '')}
                          style={r.mode === m ? { background: 'var(--mango)', color: '#000' } : undefined}
                          onClick={() => setRow(p.id, { mode: m })}>{m === 'pct' ? '%' : '₹'}</button>
                      ))}
                    </div>
                  : <span className="v">{budgetTag(p) || '—'}</span>}
              </div>
              {admin && (r.mode === 'pct'
                ? <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                    <input inputMode="decimal" aria-label={p.name + ' %'} placeholder="%" style={{ ...box, width: 90 }}
                      value={r.share} onChange={(e) => setRow(p.id, { share: e.target.value })} />
                    <span className="k">% മൊത്തം ബജറ്റിന്റെ</span>
                  </div>
                : <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginTop: 6 }}>
                    {[['d', 'ദിവസം ₹'], ['w', 'ആഴ്ച ₹'], ['m', 'മാസം ₹']].map(([k, l]) => (
                      <input key={k} inputMode="decimal" style={box} placeholder={l} aria-label={p.name + ' ' + l}
                        value={r[k]} onChange={(e) => setRow(p.id, { [k]: e.target.value })} />
                    ))}
                  </div>)}
              <small className="k">
                {part('ഇന്ന്', 'd')} · {part('ആഴ്ച', 'w')} · {part('മാസം', 'm')}{hasLimit(pl) ? '' : ' · limit ഇല്ല'}
              </small>
            </div>
          );
        })}
        <button className="pill" style={{ marginTop: 10 }} onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Purchase ഉള്ളവ മാത്രം' : 'എല്ലാ supplier-ഉം കാണിക്കുക'}</button>
        {admin && changed.length > 0 && (
          <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={saveParties}>
            {busy ? 'Saving…' : `Save ${changed.length} supplier budgets`}</button>
        )}
      </div>
    </>
  );
}

function Shoppers({ c }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [offer, setOffer] = useState('');
  const [showOffer, setShowOffer] = useState(false);

  const all = c.data.customers || [];
  const list = q.trim()
    ? all.filter((x) => (x.phone || '').includes(q.trim()) ||
        (x.name || '').toLowerCase().includes(q.trim().toLowerCase()))
    : all;

  const waLink = (phone, text) => {
    const n = String(phone).replace(/\D/g, '');
    return `https://wa.me/${n.length === 10 ? '91' + n : n}?text=${encodeURIComponent(text)}`;
  };

  const days = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);

  if (open) {
    const x = all.find((y) => y.phone === open);
    const bills = (c.data.docs || []).filter((d) => d.kind === 'sale' && d.phone === open);
    const span = days(x.first_visit, x.last_visit);
    const every = x.visits > 1 ? Math.round(span / (x.visits - 1)) : 0;
    return (
      <>
        <button className="pill" style={{ marginTop: 14 }} onClick={() => setOpen(null)}>← Back</button>
        <div className="card">
          <span className="lbl">Shopper</span>
          <div className="brand" style={{ fontSize: 20 }}>{x.name || x.phone}</div>
          <div className="sub" style={{ marginTop: 4 }}>{x.phone}</div>
          <div className="rowb" style={{ marginTop: 12 }}><span className="k">Last visit</span>
            <span className="v">{dshow(x.last_visit)} · {days(x.last_visit, c.date)} days ago</span></div>
          <div className="rowb"><span className="k">Visits</span><span className="v">{x.visits}</span></div>
          <div className="rowb"><span className="k">Average bill</span><span className="v">{money(x.avg_bill)}</span></div>
          <div className="rowb"><span className="k">Total spent</span><span className="v">{money(x.spent)}</span></div>
          <div className="rowb"><span className="k">Shopping since</span><span className="v">{dshow(x.first_visit)}</span></div>
          {every > 0 && <div className="rowb"><span className="k">Comes about every</span>
            <span className="v">{every} days</span></div>}
        </div>

        <div className="card">
          <span className="lbl">Recent bills</span>
          {bills.length === 0 ? <p className="empty">Older bills are not loaded.</p> : bills.map((b) => (
            <div className="item" key={b.id}>
              <div><b style={{ fontSize: 14 }}>Bill {String(b.id).padStart(6, '0')}</b>
                <small>{dshow(b.date)} · by {b.created_by}</small></div>
              <span className="v">{money(b.total)}</span>
            </div>
          ))}
        </div>

        <a className="btn" style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }}
          href={waLink(x.phone, `Hello ${x.name || ''}, from ${c.settings.shop_name}.`)}
          target="_blank" rel="noreferrer">Message on WhatsApp</a>
      </>
    );
  }

  return (
    <>
      <div className="card">
        <span className="lbl">Shoppers · {all.length}</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or phone number" />
        <p className="k" style={{ marginTop: 8 }}>
          Built from billed phone numbers. Enter a phone at billing time and the history grows by itself.
        </p>
      </div>

      <button className="btn ghost" onClick={() => setShowOffer(!showOffer)}>
        {showOffer ? 'Hide offer message' : 'Send an offer to shoppers'}
      </button>

      {showOffer && (
        <div className="card">
          <span className="lbl">Offer message</span>
          <textarea rows={4} value={offer} onChange={(e) => setOffer(e.target.value)}
            placeholder={`Onam offer at ${c.settings.shop_name} — 10% off all fruits this week.`} />
          <p className="empty" style={{ fontSize: 12, padding: '8px 0 0' }}>
            WhatsApp does not allow one message to many numbers from a normal account. Each shopper
            below gets a Send button that opens their chat with this message ready — one tap each.
            For true bulk sending you need a WhatsApp Business API account through a provider.
          </p>
        </div>
      )}

      <div className="card">
        {list.length === 0
          ? <p className="empty">No shoppers yet. Add a phone number while billing.</p>
          : list.map((x) => (
            <div className="item" key={x.phone}>
              <button style={{ textAlign: 'left', flex: 1 }} onClick={() => setOpen(x.phone)}>
                <b style={{ fontSize: 15 }}>{x.name || x.phone}</b>
                <small>{x.visits} visits · avg {money(x.avg_bill)} · last {dshow(x.last_visit)}</small>
              </button>
              {showOffer && offer.trim()
                ? <a className="pill" href={waLink(x.phone, offer)} target="_blank" rel="noreferrer">send</a>
                : <span className="v">{money(x.spent)}</span>}
            </div>
          ))}
      </div>
    </>
  );
}

function Reserve({ c }) {
  const names = Object.entries(c.reserveByName).filter(([, v]) => v !== 0).sort((a, b) => b[1] - a[1]);
  const moves = c.live.filter((t) => bankMove(t) !== 0)
    .slice().sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));

  return (
    <>
      <div className="card">
        <span className="lbl">Reserve fund — total</span>
        <div className="big" style={{ color: 'var(--mango)' }}>{money(c.bankTotal)}</div>
        <div className="rowb" style={{ marginTop: 10 }}><span className="k">Opening reserve</span>
          <span className="v">{money(c.openingBank)}</span></div>
        <div className="rowb"><span className="k">Added today</span>
          <span className="v">+{money(c.reservedToday)}</span></div>
        <div className="rowb"><span className="k">Taken back today</span>
          <span className="v">−{money(c.takenBackToday)}</span></div>
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Reserve balance</b>
          <b className="v" style={{ fontSize: 19, color: 'var(--mango)' }}>{money(c.bankTotal)}</b></div>
        <p className="k" style={{ marginTop: 6 }}>
          Held aside, in a bank or with a person. Not part of the drawer and not counted in the
          daily figures — take it back any time and it returns to the cash.
        </p>
      </div>

      <div className="card">
        <span className="lbl">Held with</span>
        {names.length === 0
          ? <p className="empty">Nothing reserved yet. Entry → Reserve money.</p>
          : names.map(([n, v]) => (
            <div className="rowb" key={n}><span className="k">{n}</span>
              <span className="v" style={{ fontSize: 16 }}>{money(v)}</span></div>
          ))}
      </div>

      <div className="card">
        <span className="lbl">Every reserve movement</span>
        {moves.length === 0 ? <p className="empty">No movements yet.</p> : moves.map((t) => {
          const m = bankMove(t);
          return (
            <div className="item" key={t.id}>
              <div><b style={{ fontSize: 14 }}>{t.category || 'Unnamed'}</b>
                <small>{dshow(t.date)} · {m > 0 ? 'reserved' : 'taken back'} · by {t.created_by}</small></div>
              <span className="v" style={{ color: m > 0 ? 'var(--mango)' : 'var(--leaf)' }}>
                {m > 0 ? '+' : '−'}{money(Math.abs(m))}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

function Ledger({ c }) {
  const [range, setRange] = useState('day');
  const from = useMemo(() => {
    const d = new Date(c.date + 'T00:00:00');
    if (isNaN(d.getTime()) || range === 'day') return c.date;
    if (range === 'week') { d.setDate(d.getDate() - 6); return d.toISOString().slice(0, 10); }
    d.setDate(1); return d.toISOString().slice(0, 10);
  }, [range, c.date]);

  // Every entry, nothing hidden — deposits, withdrawals, cash in and out included.
  const rows = c.live.filter((t) => t.date >= from && t.date <= c.date)
    .slice().sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1));

  const openBefore = (Number(c.data.base?.cash) || 0) + c.live.filter((t) => t.date < from)
    .reduce((a, t) => a + (['bank_deposit', 'bank_withdraw'].includes(t.type) ? 0 : cashEffect(t)), 0);

  let running = openBefore;
  const lines = rows.map((t) => {
    const move = ['bank_deposit', 'bank_withdraw'].includes(t.type) ? 0 : cashEffect(t);
    running += move;
    return { t, move, bal: running, transfer: bankMove(t) };
  });

  const share = async () => {
    const text = lines.map((l) =>
      `${dshow(l.t.date)} ${LABEL[l.t.type]} ${l.move >= 0 ? '+' : '-'}${Math.abs(l.move)} bal ${l.bal}`).join('\n');
    try {
      if (navigator.share) await navigator.share({ text });
      else { await navigator.clipboard.writeText(text); c.say('Ledger copied'); }
    } catch { /* cancelled */ }
  };

  return (
    <>
      <div className="tabs">
        {[['day', 'This day'], ['week', 'Last 7 days'], ['month', 'This month']].map(([k, l]) => (
          <button key={k} className={'tab' + (range === k ? ' on' : '')} onClick={() => setRange(k)}>{l}</button>))}
      </div>

      <div className="card">
        <span className="lbl">{dshow(from)} → {dshow(c.date)} · {lines.length} entries</span>
        <div className="rowb"><span className="k">Balance before</span><span className="v">{money(openBefore)}</span></div>
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Balance after</b>
          <b className="v" style={{ fontSize: 19 }}>{money(running)}</b></div>
      </div>

      <div className="card">
        {lines.length === 0 ? <p className="empty">No entries in this period.</p> : lines.map((l) => {
          const party = c.parties.find((p) => p.id === l.t.party_id);
          return (
            <div className="item" key={l.t.id}>
              <div style={{ minWidth: 0 }}>
                <b style={{ fontSize: 14 }}>{LABEL[l.t.type]}</b>
                <small>{dshow(l.t.date)} · {party ? party.name : l.t.category || l.t.remarks || '—'}
                  {' · '}{l.t.mode}{l.t.ref_no ? ' · ' + l.t.ref_no : ''} · {l.t.created_by}</small>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="v" style={{ color: l.transfer ? 'var(--mango)' : l.move > 0 ? 'var(--leaf)' : l.move < 0 ? 'var(--beet)' : 'var(--muted)' }}>
                  {l.transfer ? (l.transfer > 0 ? '→ reserve ' : '← reserve ') + money(Math.abs(l.transfer))
                    : (l.move > 0 ? '+' : l.move < 0 ? '−' : '') + money(Math.abs(l.move) || l.t.amount)}
                </div>
                <small style={{ color: 'var(--muted)', fontFamily: 'var(--mono)', fontSize: 11 }}>{money(l.bal)}</small>
              </div>
            </div>
          );
        })}
      </div>

      <button className="btn ghost" onClick={share}>Share this ledger</button>
      <p className="empty" style={{ fontSize: 12 }}>
        Every entry appears here. Reserve moves are marked in orange — they shift money between
        the drawer and a reserve without changing the total in hand.
      </p>
    </>
  );
}

function Orders({ c }) {
  const open = c.orders;
  const bySupplier = {};
  open.forEach((o) => { (bySupplier[o.supplier_id] = bySupplier[o.supplier_id] || []).push(o); });

  const receive = (o) => {
    const it = c.items.find((i) => i.id === o.item_id);
    const q = window.prompt(`How much received? (ordered ${o.qty_ordered} ${it?.unit || ''}, already ${o.qty_received})`);
    if (q && parseFloat(q) > 0) c.run('receiveOrder', { id: o.id, qty: parseFloat(q) }, 'Receipt recorded');
  };

  if (open.length === 0) return <div className="card"><p className="empty">No pending orders. Entry → Pass an order.</p></div>;

  return (
    <>
      {Object.entries(bySupplier).map(([sid, rows]) => {
        const sup = c.parties.find((p) => p.id === Number(sid));
        return (
          <div className="card" key={sid}>
            <span className="lbl">{sup?.name || 'Supplier'} · {rows.length} pending</span>
            {rows.map((o) => {
              const it = c.items.find((i) => i.id === o.item_id);
              const pending = Number(o.qty_ordered) - Number(o.qty_received);
              return (
                <div className="item" key={o.id}>
                  <div><b style={{ fontSize: 14 }}>{it?.name || 'Item'}</b>
                    <small>{dshow(o.date)} · ordered {Number(o.qty_ordered)} {it?.unit} · received {Number(o.qty_received)}</small></div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span className="v" style={{ color: 'var(--mango)' }}>{pending} {it?.unit}</span>
                    <button className="pill" onClick={() => receive(o)}>receive</button>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}

/* -------------------------------- day close ------------------------------- */
function DayClose(c) {
  const [qty, setQty] = useState(() => {
    const q = {}; DENOMS.forEach((d) => (q[d] = Number(c.closing?.denoms?.[d]) || 0)); return q;
  });

  const notes = DENOMS.reduce((a, d) => a + d * (qty[d] || 0), 0);
  const counted = DENOMS.some((d) => qty[d] > 0);
  const diff = counted ? notes - c.expectedCash : 0;      // excess (+) or short (−)
  const closingDrawer = counted ? notes : c.expectedCash;
  const reserveBalance = c.bankTotal;
  const alert = Number(c.settings.cash_alert);

  const t = (type) => c.dayTx.filter((x) => x.type === type).reduce((a, b) => a + Number(b.amount), 0);
  const payments = t('supplier_payment');
  const cashPurch = c.dayTx.filter((x) => x.type === 'purchase' && x.mode === 'cash')
    .reduce((a, b) => a + Number(b.amount), 0);
  const otherIn = c.moneyIn - c.sales;
  const oldDue = c.parties.filter((p) => p.kind === 'supplier').reduce((a, p) => a + outstanding(c, p.id), 0);
  const gpPct = c.sales ? (c.gp / c.sales) * 100 : 0;

  const Line = ({ label, value, sign }) => (
    <div className="rowb"><span className="k">{label}</span>
      <span className="v">{sign}{money(Math.abs(value))}</span></div>
  );

  const reopen = () => {
    const reason = window.prompt('Reason for reopening this day?');
    if (reason) c.run('reopen', { date: c.date, reason }, 'Day reopened');
  };

  return (
    <>
      <div className="card">
        <span className="lbl">Day closing · {dshow(c.date)}</span>
        <Line label="Opening cash" value={c.openingCash} sign="" />
        <Line label="Sales" value={c.sales} sign="+" />
        {otherIn > 0 && <Line label="Other money in" value={otherIn} sign="+" />}
        {c.takenBackToday > 0 && <Line label="Reserve taken back" value={c.takenBackToday} sign="+" />}
        <Line label="Expenses" value={c.exp} sign="−" />
        <Line label="Supplier payments" value={payments} sign="−" />
        {cashPurch > 0 && <Line label="Cash purchases" value={cashPurch} sign="−" />}
        <Line label="Reserved today" value={c.reservedToday} sign="−" />
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Closing cash expected</b>
          <b className="v" style={{ fontSize: 19, color: c.expectedCash < 0 ? 'var(--beet)' : 'var(--chalk)' }}>
            {money(c.expectedCash)}</b></div>
      </div>

      <div className="card">
        <span className="lbl">Count the drawer</span>
        {DENOMS.map((d) => (
          <div className="den" key={d}>
            <b>₹{d}</b>
            <input inputMode="numeric" value={qty[d] || ''} placeholder="0" disabled={c.dayLocked}
              onChange={(e) => setQty({ ...qty, [d]: parseInt(e.target.value) || 0 })} style={{ padding: '10px 12px' }} />
            <span className="amt">{money(d * (qty[d] || 0))}</span>
          </div>
        ))}
        <div className="rowb" style={{ marginTop: 10 }}><span className="k">Counted</span>
          <span className="v">{money(notes)}</span></div>
        <div className="rowb"><span className="k">Expected</span><span className="v">{money(c.expectedCash)}</span></div>
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>
          {diff >= 0 ? 'Excess' : 'Short'}</b>
          <b className="diff" style={{ color: diff === 0 ? 'var(--leaf)' : 'var(--beet)' }}>
            {diff > 0 ? '+' : ''}{money(diff)}</b></div>
        {!counted && <p className="k">Not counted — the expected figure carries as it is.</p>}
        {counted && diff !== 0 && <p className="k">This is added to the closing balance and kept in the ledger.</p>}
        {counted && Math.abs(diff) >= alert && !c.dayLocked && (
          <div className="warn">
            {Math.abs(diff) > 10 * alert
              ? 'A gap this large is nearly always a missing or duplicated entry. Check the ledger before closing.'
              : `Difference is over ${money(alert)}. Recount before closing.`}
          </div>
        )}
      </div>

      <div className="card">
        <span className="lbl">The day's trade</span>
        <Line label="Purchase — cash" value={cashPurch} sign="" />
        <Line label="Purchase — credit" value={c.purchCredit} sign="" />
        <Line label="Purchase return" value={c.purchRet} sign="" />
        <Line label="Payment" value={payments} sign="" />
        <Line label="Old due — payable" value={oldDue} sign="" />
        <Line label="Expense" value={c.exp} sign="" />
        <Line label="Wastage" value={c.waste} sign="" />
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>GP {gpPct.toFixed(0)}%</b>
          <b className="v" style={{ color: 'var(--leaf)' }}>{money(c.gp)}</b></div>
      </div>

      <div className="card">
        <span className="lbl">Carried to tomorrow</span>
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Opening cash</b>
          <b className="big" style={{ fontSize: 26, color: closingDrawer < 0 ? 'var(--beet)' : 'var(--mango)' }}>
            {money(closingDrawer)}</b></div>

      </div>

      {c.dayLocked ? (
        <>
          <div className="warn">Closed by {c.closing.closed_by}. This date is locked.</div>
          {c.me.role !== 'BILLING' && <button className="btn ghost" style={{ marginTop: 12 }} onClick={reopen}>Reopen day</button>}
        </>
      ) : (
        <button className="btn" style={{ marginTop: 14 }}
          onClick={() => {
            if (Math.abs(diff) > 10 * alert &&
              !window.confirm(`The count differs by ${money(Math.abs(diff))}. Close anyway?`)) return;
            c.run('close', {
              date: c.date, opening: c.openingCash, expected: c.expectedCash,
              actual: closingDrawer, bank: reserveBalance, denoms: qty, deposit: 0,
              adjust: counted ? diff : 0,
            }, 'Day closed');
          }}>
          Close {dshow(c.date)}
        </button>
      )}
    </>
  );
}

/* --------------------------------- reports -------------------------------- */
function Reports(c) {
  const [range, setRange] = useState('month');
  const from = useMemo(() => {
    const d = new Date(c.date + 'T00:00:00');
    if (range === 'day') return c.date;
    if (isNaN(d.getTime())) return today();
    if (range === 'week') { d.setDate(d.getDate() - 6); return d.toISOString().slice(0, 10); }
    d.setDate(1); return d.toISOString().slice(0, 10);
  }, [range, c.date]);

  const rows = c.live.filter((t) => t.date >= from && t.date <= c.date);
  const s = (type) => rows.filter((t) => t.type === type).reduce((a, b) => a + Number(b.amount), 0);
  const sales = s('sale'), purch = s('purchase'), exp = s('expense'), waste = s('wastage');
  const purchRet = s('purchase_return');
  const purchCashP = rows.filter((t) => t.type === 'purchase' && t.mode === 'cash')
    .reduce((a, b) => a + Number(b.amount), 0);
  const purchCreditP = rows.filter((t) => t.type === 'purchase' && t.mode === 'credit')
    .reduce((a, b) => a + Number(b.amount), 0);
  const paymentsP = s('supplier_payment');
  const banked = s('bank_deposit');
  const returns = purchRet;
  const gp = sales * (c.gpRate / 100);
  const payable = c.parties.filter((p) => p.kind === 'supplier').reduce((a, p) => a + outstanding(c, p.id), 0);
  const receivable = c.parties.filter((p) => p.kind === 'customer').reduce((a, p) => a + outstanding(c, p.id), 0);

  const byDay = {};
  rows.forEach((t) => {
    byDay[t.date] = byDay[t.date] || { sale: 0, cash: 0 };
    if (t.type === 'sale') byDay[t.date].sale += Number(t.amount);
    byDay[t.date].cash += cashEffect(t);
  });
  const days = Object.keys(byDay).sort().reverse();
  const peak = Math.max(1, ...Object.values(byDay).map((x) => x.sale));

  const expByCat = {};
  rows.filter((t) => t.type === 'expense').forEach((t) => {
    expByCat[t.category || 'Other'] = (expByCat[t.category || 'Other'] || 0) + Number(t.amount);
  });

  return (
    <>
      <div className="tabs">
        {[['day', 'This day'], ['week', 'Last 7 days'], ['month', 'This month']].map(([k, l]) => (
          <button key={k} className={'tab' + (range === k ? ' on' : '')} onClick={() => setRange(k)}>{l}</button>))}
      </div>

      {c.me.role === 'ADMIN' && (
        <div className="card">
          <span className="lbl">Ledgers · admin only</span>
          <p className="k" style={{ marginBottom: 10 }}>
            Suppliers {c.parties.filter((p) => p.kind === 'supplier').length} · customers {c.parties.filter((p) => p.kind === 'customer').length}
            {' '}· expense ledgers {c.parties.filter((p) => p.kind === 'expense').length}</p>
          <button className="btn" onClick={() => c.setSheet('party')}>Add ledger — supplier, customer or expense</button>
        </div>
      )}

      {c.me.role === 'MANAGER' && (
        <div className="card">
          <span className="lbl">Suppliers · {c.parties.filter((p) => p.kind === 'supplier').length}</span>
          <button className="btn" style={{ marginTop: 10 }} onClick={() => c.setSheet('party')}>Add supplier</button>
        </div>
      )}

      <div className="card">
        <span className="lbl">{dshow(from)} → {dshow(c.date)}</span>
        <div className="big" style={{ color: 'var(--mango)' }}>{money(sales)}</div>
        <div className="k" style={{ marginTop: 4 }}>total sales</div>
        <div className="rowb" style={{ marginTop: 12 }}><span className="k">GP at {c.gpRate}%</span><span className="v">{money(gp)}</span></div>
        <div className="rowb"><span className="k">Expenses</span><span className="v">{money(exp)}</span></div>
        <div className="rowb"><span className="k">Wastage</span><span className="v">{money(waste)}</span></div>
        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Left after expenses and wastage</b>
          <b className="v" style={{ color: gp - exp - waste >= 0 ? 'var(--leaf)' : 'var(--beet)' }}>{money(gp - exp - waste)}</b></div>
        <div className="rowb"><span className="k">Purchase — cash</span><span className="v">{money(purchCashP)}</span></div>
        <div className="rowb"><span className="k">Purchase — credit</span><span className="v">{money(purchCreditP)}</span></div>
        <div className="rowb"><span className="k">Purchase returns</span><span className="v">{money(returns)}</span></div>
        <div className="rowb"><span className="k">Supplier payments</span><span className="v">{money(paymentsP)}</span></div>
        <div className="rowb"><span className="k">Cash in drawer</span><span className="v">{money(c.expectedCash)}</span></div>

        <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Money in hand — cash + bank</b>
          <b className="v" style={{ color: 'var(--leaf)' }}>{money(c.expectedCash + c.bankTotal)}</b></div>

        <div className="rowb"><span className="k">Supplier payable</span><span className="v">{money(payable)}</span></div>
        <div className="rowb"><span className="k">Customer receivable</span><span className="v">{money(receivable)}</span></div>
      </div>

      {Object.keys(expByCat).length > 0 && (
        <div className="card">
          <span className="lbl">Where the expenses went</span>
          {Object.entries(expByCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
            <div className="rowb" key={k}><span className="k">{k}</span>
              <span className="v">{money(v)} · {exp ? ((v / exp) * 100).toFixed(0) : 0}%</span></div>
          ))}
        </div>
      )}

      <div className="card">
        <span className="lbl">Day by day — sales / cash movement</span>
        {days.length === 0 ? <p className="empty">No entries in this period.</p> : days.map((d) => (
          <div key={d} style={{ padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="k">{dshow(d)}</span>
              <span className="v">{money(byDay[d].sale)}
                <span style={{ color: byDay[d].cash >= 0 ? 'var(--leaf)' : 'var(--beet)' }}> / {money(byDay[d].cash)}</span></span>
            </div>
            <div style={{ height: 6, background: 'var(--raise)', borderRadius: 4, marginTop: 7 }}>
              <div style={{ height: 6, width: (byDay[d].sale / peak) * 100 + '%', background: 'var(--mango)', borderRadius: 4 }} />
            </div>
          </div>
        ))}
      </div>

      <div className="card">
        <span className="lbl">Adjustments</span>
        {(() => {
          const adj = c.live.filter((t) => (t.remarks || '').startsWith('Adjustment:') || t.category === 'Adjustment')
            .slice().sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 15);
          return adj.length === 0
            ? <p className="empty">No adjustments made.</p>
            : adj.map((t) => (
              <div className="item" key={t.id}>
                <div><b style={{ fontSize: 13 }}>{(t.remarks || '').replace('Adjustment: ', '')}</b>
                  <small>{dshow(t.date)} · by {t.created_by}</small></div>
                <span className="v" style={{ color: cashEffect(t) > 0 ? 'var(--leaf)' : 'var(--beet)' }}>
                  {cashEffect(t) > 0 ? '+' : '−'}{money(t.amount)}</span>
              </div>
            ));
        })()}
      </div>

      <Pricing c={c} />

      <Investment c={c} />

      <div className="card">
        <span className="lbl">Activity log</span>
        {(c.data.audit || []).map((a) => (
          <div className="item" key={a.id}>
            <div><b style={{ fontSize: 13 }}>{a.what}</b>
              <small>{a.who} · {new Date(a.created_at).toLocaleString('en-IN')}</small></div>
          </div>
        ))}
      </div>

      <SettingsCard c={c} />
    </>
  );
}

/* ------------------------------ pricing report ---------------------------- */
function Pricing({ c }) {
  const [sec, setSec] = useState('all');
  const [sort, setSort] = useState('margin');
  const pricing = c.data.pricing || [];

  const rows = c.items.map((it) => {
    const sale = pricing.find((p) => p.item_id === it.id && p.kind === 'sale');
    const buy = pricing.find((p) => p.item_id === it.id && p.kind === 'purchase');
    const avgSale = Number(sale?.avg_rate || it.sale_rate || 0);
    const avgCost = Number(buy?.avg_rate || it.cost_rate || 0);
    return {
      it, section: it.category || 'vegetables', avgSale, avgCost,
      margin: avgSale && avgCost ? ((avgSale - avgCost) / avgSale) * 100 : 0,
      soldQty: Number(sale?.qty || 0), soldValue: Number(sale?.amount || 0),
      minSale: Number(sale?.min_rate || 0), maxSale: Number(sale?.max_rate || 0),
      boughtValue: Number(buy?.amount || 0),
    };
  }).filter((r) => r.avgSale || r.avgCost);

  const bySection = SECTIONS.map(([k, label]) => {
    const list = rows.filter((r) => r.section === k);
    const withM = list.filter((r) => r.margin);
    const sold = list.reduce((a, r) => a + r.soldValue, 0);
    const bought = list.reduce((a, r) => a + r.boughtValue, 0);
    return {
      k, label, items: list.length,
      avgMargin: withM.length ? withM.reduce((a, r) => a + r.margin, 0) / withM.length : 0,
      // weighted by what you actually sold, which is the margin that pays the bills
      realMargin: sold && bought ? ((sold - bought) / sold) * 100 : 0,
      avgSale: list.length ? list.reduce((a, r) => a + r.avgSale, 0) / list.length : 0,
      avgCost: list.length ? list.reduce((a, r) => a + r.avgCost, 0) / list.length : 0,
      sold, bought,
    };
  }).filter((x) => x.items > 0);

  const shown = (sec === 'all' ? rows : rows.filter((r) => r.section === sec))
    .sort((a, b) => sort === 'margin' ? b.margin - a.margin : b.soldValue - a.soldValue);

  const allWithM = rows.filter((r) => r.margin);
  const overall = allWithM.length ? allWithM.reduce((a, r) => a + r.margin, 0) / allWithM.length : 0;

  if (rows.length === 0) {
    return (
      <div className="card">
        <span className="lbl">Margins and rates</span>
        <p className="empty">Nothing yet. Use Entry → Item billing and Item purchase, and the rates build up here.</p>
      </div>
    );
  }

  return (
    <>
      <div className="card">
        <span className="lbl">Margins by section · last 90 days</span>
        <div className="big" style={{ color: overall >= 0 ? 'var(--leaf)' : 'var(--beet)' }}>
          {overall.toFixed(1)}%</div>
        <div className="k" style={{ marginTop: 4 }}>average margin across every item</div>

        {bySection.map((x) => (
          <div key={x.k} style={{ padding: '12px 0', borderTop: '1px solid var(--line)', marginTop: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <b style={{ fontFamily: 'var(--disp)', fontSize: 17 }}>{x.label}</b>
              <span className="v" style={{ fontSize: 17, color: x.avgMargin >= 0 ? 'var(--leaf)' : 'var(--beet)' }}>
                {x.avgMargin.toFixed(1)}%</span>
            </div>
            <div style={{ height: 6, background: 'var(--raise)', borderRadius: 4, margin: '8px 0' }}>
              <div style={{ height: 6, borderRadius: 4, background: 'var(--mango)',
                width: Math.max(0, Math.min(100, x.avgMargin * 2)) + '%' }} />
            </div>
            <small style={{ color: 'var(--muted)', fontSize: 12 }}>
              {x.items} items · average cost {money(x.avgCost)} → average rate {money(x.avgSale)}
              {x.sold ? ` · sold ${money(x.sold)}` : ''}
              {x.realMargin ? ` · earned margin ${x.realMargin.toFixed(1)}%` : ''}
            </small>
          </div>
        ))}
        <p className="empty" style={{ fontSize: 12, padding: '10px 0 0' }}>
          The percentage is the average of each item's margin. Earned margin weighs it by what
          actually sold — that is the one that pays the bills.
        </p>
      </div>

      <div className="card">
        <span className="lbl">Item by item</span>
        <div className="tabs">
          {[['all', 'All'], ...SECTIONS].map(([k, l]) => (
            <button key={k} className={'tab' + (sec === k ? ' on' : '')} onClick={() => setSec(k)}>{l}</button>))}
        </div>
        <div className="tabs" style={{ paddingTop: 0 }}>
          {[['margin', 'Best margin first'], ['value', 'Biggest sellers first']].map(([k, l]) => (
            <button key={k} className={'tab' + (sort === k ? ' on' : '')} onClick={() => setSort(k)}>{l}</button>))}
        </div>

        {shown.map((r) => (
          <div key={r.it.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <b style={{ fontSize: 14 }}>{r.it.name}</b>
              <span className="v" style={{ color: r.margin >= 0 ? 'var(--leaf)' : 'var(--beet)' }}>
                {r.margin ? r.margin.toFixed(1) + '%' : '—'}</span>
            </div>
            <small style={{ color: 'var(--muted)', fontSize: 12 }}>
              cost {money(r.avgCost)} → sell {money(r.avgSale)} per {r.it.unit}
              {r.minSale && r.maxSale && r.minSale !== r.maxSale
                ? ` · sold between ${money(r.minSale)} and ${money(r.maxSale)}` : ''}
              {r.soldQty ? ` · ${r.soldQty} ${r.it.unit}, ${money(r.soldValue)}` : ''}
            </small>
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------- what has gone into the shop -------------------- */
function Investment({ c }) {
  const setup = (c.entries || []).filter((t) => t.is_setup);
  const t = (type) => setup.filter((x) => x.type === type).reduce((a, b) => a + Number(b.amount), 0);
  const openingPurchase = t('opening_purchase');
  const invested = t('investment');
  const renovation = t('renovation');
  const loans = t('loan_in') - t('loan_repay');
  const totalIntoShop = openingPurchase + renovation;
  const stockList = c.stock || [];
  const stockValue = stockList[0] ? Number(stockList[0].value) : 0;
  const savings = c.expectedTotal || 0;

  if (setup.length === 0 && !stockValue) {
    return (
      <div className="card">
        <span className="lbl">Investment &amp; stock</span>
        <p className="empty">Nothing entered yet. Entry → Opening &amp; investment for what you spent before
          {' ' + dshow(c.settings.start_date)}, and Entry → Stock value after a physical count.</p>
      </div>
    );
  }

  return (
    <div className="card">
      <span className="lbl">Investment &amp; stock</span>
      <div className="rowb"><span className="k">Own investment</span><span className="v">{money(invested)}</span></div>
      <div className="rowb"><span className="k">Loans outstanding</span><span className="v">{money(loans)}</span></div>
      <div className="rowb"><span className="k">Opening purchases</span><span className="v">{money(openingPurchase)}</span></div>
      <div className="rowb"><span className="k">Renovation</span><span className="v">{money(renovation)}</span></div>
      <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Spent on the shop</b>
        <b className="v">{money(totalIntoShop)}</b></div>
      <div className="rowb"><span className="k">Stock value{stockList[0] ? ' · ' + dshow(stockList[0].date) : ''}</span>
        <span className="v">{money(stockValue)}</span></div>
      <div className="rowb"><b className="k" style={{ color: 'var(--chalk)' }}>Cash + bank in hand</b>
        <b className="v" style={{ color: 'var(--leaf)' }}>{money(savings)}</b></div>
      <p className="empty" style={{ fontSize: 12, padding: '10px 0 0' }}>
        Money put in {money(invested + loans)} · what you hold today: stock {money(stockValue)} plus
        cash and bank {money(savings)}.
      </p>
    </div>
  );
}

/* -------------------------------- settings -------------------------------- */
function Staff({ c }) {
  const [name, setName] = useState('');
  const [role, setRole] = useState('BILLING');
  const [pin, setPin] = useState('');
  const users = c.users || [];

  const rename = (u) => {
    const n = window.prompt(`New name for ${u.name}`, u.name);
    if (n && n.trim() !== u.name) c.run('renameUser', { userId: u.id, name: n }, 'Name changed');
  };
  const reset = (u) => {
    const p = window.prompt(`New PIN for ${u.name} (4 to 6 digits)`);
    if (p) c.run('resetPin', { userId: u.id, pin: p }, 'PIN reset');
  };
  const remove = (u) => {
    if (window.confirm(`Remove access for ${u.name}? Their past entries stay in the records.`))
      c.run('removeUser', { userId: u.id }, 'Access removed');
  };

  return (
    <div style={{ marginTop: 26, borderTop: '1px solid var(--line)', paddingTop: 18 }}>
      <span className="lbl">Staff who can sign in</span>
      {users.map((u) => (
        <div className="item" key={u.id}>
          <div><b style={{ fontSize: 14 }}>{u.name}</b><small>{u.role.toLowerCase()}</small></div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button className="pill" onClick={() => rename(u)}>rename</button>
            <button className="pill" onClick={() => reset(u)}>reset PIN</button>
            {u.id !== c.me.id && <button className="pill" onClick={() => remove(u)}>remove</button>}
          </div>
        </div>
      ))}
      <div style={{ marginTop: 18 }}>
        <span className="lbl">Add someone</span>
        <div className="f"><input value={name} placeholder="Name" onChange={(e) => setName(e.target.value)} /></div>
        <div className="f"><div className="tabs" style={{ padding: 0 }}>
          {['BILLING', 'MANAGER', 'ADMIN'].map((r) => (
            <button key={r} className={'tab' + (role === r ? ' on' : '')} onClick={() => setRole(r)}>{r.toLowerCase()}</button>))}
        </div></div>
        <div className="f"><input inputMode="numeric" value={pin} placeholder="PIN — 4 to 6 digits"
          onChange={(e) => setPin(e.target.value)} /></div>
        <button className="btn ghost" disabled={!name.trim() || !pin}
          onClick={() => { c.run('addUser', { name: name.trim(), role, pin }, name.trim() + ' can now sign in'); setName(''); setPin(''); }}>
          Add staff</button>
        <p className="empty" style={{ fontSize: 12, padding: '10px 0 0' }}>
          <b>Billing</b> enters today's sales, purchases, expenses and closes the day. Cannot back-date, delete,
          reopen, bulk upload, or see settings.<br />
          <b>Manager</b> can back-date, reopen days, bulk upload, add suppliers, enter opening figures and stock value.<br />
          <b>Admin</b> everything, plus staff. Only the admin can delete entries, bills or items.
        </p>
      </div>
    </div>
  );
}

function SettingsCard({ c }) {
  const [form, setForm] = useState({
    shop_name: c.settings.shop_name, gp_rate: c.settings.gp_rate, cash_alert: c.settings.cash_alert,
    upi_id: c.settings.upi_id || '', upi_name: c.settings.upi_name || '',
    shop_phone: c.settings.shop_phone || '', shop_address: c.settings.shop_address || '',
    shop_tagline: c.settings.shop_tagline || '',
  });
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');

  const logout = async () => {
    await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ logout: true }) });
    window.location.reload();
  };

  return (
    <div className="card">
      <span className="lbl">Settings</span>
      {c.me.role !== 'BILLING' && (
        <>
          <div className="f"><label className="lbl">Shop name</label>
            <input value={form.shop_name} onChange={(e) => setForm({ ...form, shop_name: e.target.value })} /></div>
          <div className="f"><label className="lbl">Tagline on the bill</label>
            <input value={form.shop_tagline || ''} onChange={(e) => setForm({ ...form, shop_tagline: e.target.value })}
              placeholder="Fresher choices, happier tomorrows" /></div>
          <div className="grid2">
            <div className="f"><label className="lbl">Address on the bill</label>
              <input value={form.shop_address || ''} onChange={(e) => setForm({ ...form, shop_address: e.target.value })}
                placeholder="Mavinchuvadu, Muthalakodam" /></div>
            <div className="f"><label className="lbl">Shop phone</label>
              <input inputMode="tel" value={form.shop_phone || ''} onChange={(e) => setForm({ ...form, shop_phone: e.target.value })} /></div>
          </div>
          <div className="grid2">
            <div className="f"><label className="lbl">UPI ID for the bill QR</label>
              <input value={form.upi_id || ''} onChange={(e) => setForm({ ...form, upi_id: e.target.value })}
                placeholder="name@bank" /></div>
            <div className="f"><label className="lbl">Name on the QR</label>
              <input value={form.upi_name || ''} onChange={(e) => setForm({ ...form, upi_name: e.target.value })} /></div>
          </div>
          <div className="grid2">
            <div className="f"><label className="lbl">GP % of sales</label>
              <input inputMode="decimal" value={form.gp_rate} onChange={(e) => setForm({ ...form, gp_rate: e.target.value })} /></div>
            <div className="f"><label className="lbl">Cash difference alert ₹</label>
              <input inputMode="numeric" value={form.cash_alert} onChange={(e) => setForm({ ...form, cash_alert: e.target.value })} /></div>
          </div>
          <button className="btn ghost" onClick={() => c.run('settings', form, 'Settings saved')}>Save settings</button>
          <p className="empty" style={{ fontSize: 12, padding: '8px 0 0' }}>
            GP is {c.gpRate}% of sales — a working figure for judging expenses, not accounting gross profit.
            Business start date: {c.settings.start_date}.
          </p>
        </>
      )}

      <div style={{ marginTop: 22 }}>
        <span className="lbl">Change my PIN</span>
        <div className="grid2">
          <div className="f"><input type="password" inputMode="numeric" placeholder="Current PIN"
            value={oldPin} onChange={(e) => setOldPin(e.target.value)} /></div>
          <div className="f"><input type="password" inputMode="numeric" placeholder="New PIN"
            value={newPin} onChange={(e) => setNewPin(e.target.value)} /></div>
        </div>
        <button className="btn ghost" disabled={!oldPin || !newPin}
          onClick={() => { c.run('changePin', { oldPin, newPin }, 'PIN changed'); setOldPin(''); setNewPin(''); }}>
          Change PIN</button>
      </div>

      {c.me.role === 'ADMIN' && <Staff c={c} />}

      <button className="btn ghost" style={{ marginTop: 22 }} onClick={logout}>Sign out</button>
    </div>
  );
}
