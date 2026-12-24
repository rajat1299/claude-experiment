/*
 * Fernwood Home: a small online shop run by agents, for five days.
 *
 * The agents here follow written rules rather than calling a model, so that the whole week can be replayed from the first
 * minute and compared with what Retcon says. They read and write the shop's database the way model-driven agents do.
 */
import { rng } from '../src/codec.js';

export const names = ['Amira', 'Ben', 'Chiara', 'Dev', 'Elif', 'Farah', 'George', 'Hana', 'Ivo', 'Jun', 'Kofi', 'Lena', 'Mateo', 'Nour', 'Oskar', 'Priya', 'Quinn', 'Rosa', 'Sami', 'Tara', 'Uma', 'Viktor', 'Wren', 'Ximena', 'Yusuf', 'Zoe', 'Aldo', 'Bea', 'Cyrus', 'Dina', 'Emil', 'Freya', 'Goran', 'Hugo', 'Ines', 'Jonas'];

export const schema = `
CREATE TABLE product(id TEXT PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL, cost REAL NOT NULL, stock INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'on sale');
CREATE TABLE customer(id TEXT PRIMARY KEY, name TEXT NOT NULL, spent REAL NOT NULL DEFAULT 0, mood TEXT NOT NULL DEFAULT 'fine');
CREATE TABLE orders(id TEXT PRIMARY KEY, customer TEXT NOT NULL REFERENCES customer(id), product TEXT NOT NULL REFERENCES product(id), paid REAL NOT NULL, status TEXT NOT NULL, placed TEXT NOT NULL);
CREATE TABLE voucher(id TEXT PRIMARY KEY, customer TEXT NOT NULL, value REAL NOT NULL, used_by TEXT);
CREATE TABLE purchase(id TEXT PRIMARY KEY, product TEXT NOT NULL, qty INTEGER NOT NULL, cost REAL NOT NULL, status TEXT NOT NULL, ordered TEXT NOT NULL);
CREATE TABLE ledger(day TEXT PRIMARY KEY, sales REAL, refunds REAL, buying REAL, verdict TEXT);
CREATE TABLE cash(id INTEGER PRIMARY KEY CHECK(id=1), balance REAL NOT NULL);
CREATE TABLE feature(id INTEGER PRIMARY KEY CHECK(id=1), product TEXT);
INSERT INTO cash VALUES(1, 9000); INSERT INTO feature VALUES(1, NULL);
INSERT INTO product(id,name,price,cost,stock) VALUES
 ('alto','Alto kettle',64,31,34),('alta','Alta kettle',58,27,30),('mug','Stone mug',14,5,120),('lamp','Reed lamp',89,42,16),
 ('throw','Wool throw',72,35,22),('board','Oak board',38,15,40),('vase','Tall vase',46,18,18),('clock','Plain clock',54,24,20);
INSERT INTO customer(id,name) VALUES ${names.map((n, i) => `('c${i}','${n}')`).join(',')};`;

const money = (n) => Math.round(n * 100) / 100;
const mail = (c, to, subject, text, about = '') => c.effect('email', { to, subject, text }, { key: [to, subject, about].join('/') });

export const handlers = {
  async order(c, { customer, product }) {
    const p = await c.one('SELECT name, price, status FROM product WHERE id=?', [product]);
    const who = (await c.one('SELECT name FROM customer WHERE id=?', [customer])).name;
    if (p.status !== 'on sale') { c.say(`${who} wanted the ${p.name}, but it was off sale`); return null; }
    const v = await c.one('SELECT id, value FROM voucher WHERE customer=? AND used_by IS NULL ORDER BY id LIMIT 1', [customer]);
    const paid = money(Math.max(0, p.price - (v?.value ?? 0)));
    const id = c.id('o');
    await c.exec("INSERT INTO orders(id,customer,product,paid,status,placed) VALUES(?,?,?,?,'waiting',?)", [id, customer, product, paid, c.now()]);
    if (v) await c.exec('UPDATE voucher SET used_by=? WHERE id=?', [id, v.id]);
    await c.exec('UPDATE customer SET spent=round(spent+?,2) WHERE id=?', [paid, customer]);
    await c.exec('UPDATE cash SET balance=round(balance+?,2)', [paid]);
    c.effect('charge', { to: who, amount: paid, item: p.name }, { key: 'card' });
    c.say(`${who} bought the ${p.name}${v ? ' with a voucher' : ''}`);
    return id;
  },

  /** Reads supplier mail and updates the catalogue. This is where the mistake happens. */
  async inbox(c, { from, product, set }) {
    const p = await c.one('SELECT name FROM product WHERE id=?', [product]);
    if (set.status) await c.exec('UPDATE product SET status=? WHERE id=?', [set.status, product]);
    if (set.cost) await c.exec('UPDATE product SET cost=? WHERE id=?', [set.cost, product]);
    c.say(set.status === 'recalled' ? `Marked the ${p.name} as recalled` : `Updated the ${p.name} from ${from}'s mail`);
  },

  /** Anyone who already has a recalled product must hear about it. */
  async safety(c) {
    const at = await c.query("SELECT o.id, o.paid, cu.id cid, cu.name, p.name product FROM orders o JOIN product p ON p.id=o.product JOIN customer cu ON cu.id=o.customer WHERE p.status='recalled' AND o.status='shipped' ORDER BY o.placed, o.id");
    for (const o of at) {
      mail(c, o.name, `Stop using your ${o.product}`, `Please unplug it today. We have refunded you $${o.paid}.`, o.id);
      c.effect('refund', { to: o.name, amount: o.paid, item: o.product }, { key: 'order ' + o.id });
      await c.exec("UPDATE orders SET status='recalled' WHERE id=?", [o.id]);
      await c.exec('UPDATE customer SET spent=round(spent-?,2) WHERE id=?', [o.paid, o.cid]);
      await c.exec('UPDATE cash SET balance=round(balance-?,2)', [o.paid]);
    }
    c.say(at.length ? `Told ${at.length} to stop using the ${at[0].product}` : 'Checked for recalled products in use: none');
    return at.length;
  },

  async ship(c) {
    const waiting = await c.query("SELECT o.id, o.paid, o.product pid, cu.id cid, cu.name, p.name product, p.status, p.stock FROM orders o JOIN product p ON p.id=o.product JOIN customer cu ON cu.id=o.customer WHERE o.status='waiting' ORDER BY o.placed, o.id");
    const left = new Map();
    let sent = 0, cancelled = 0;
    for (const o of waiting) {
      const stock = left.get(o.pid) ?? o.stock;
      if (o.status === 'recalled') {
        await c.exec("UPDATE orders SET status='cancelled' WHERE id=?", [o.id]);
        await c.exec("UPDATE customer SET spent=round(spent-?,2), mood='let down' WHERE id=?", [o.paid, o.cid]);
        await c.exec('UPDATE cash SET balance=round(balance-?,2)', [o.paid]);
        c.effect('refund', { to: o.name, amount: o.paid, item: o.product }, { key: 'order ' + o.id });
        mail(c, o.name, `Your ${o.product} order is cancelled`, `It has been recalled for safety. We have refunded $${o.paid}.`, o.id);
        cancelled++;
      } else if (stock > 0) {
        await c.exec("UPDATE orders SET status='shipped' WHERE id=?", [o.id]);
        await c.exec('UPDATE product SET stock=stock-1 WHERE id=?', [o.pid]);
        left.set(o.pid, stock - 1);
        c.effect('parcel', { to: o.name, item: o.product }, { key: 'order ' + o.id });
        sent++;
      }
    }
    c.say([sent && `Shipped ${sent}`, cancelled && `cancelled ${cancelled}`].filter(Boolean).join(', ') || 'Nothing to ship');
    return { sent, cancelled };
  },

  /** A customer writes in. What they get depends on what happened to them. */
  async care(c, { customer }) {
    const who = await c.one('SELECT name, mood FROM customer WHERE id=?', [customer]);
    const o = await c.one('SELECT o.status, p.name product FROM orders o JOIN product p ON p.id=o.product WHERE o.customer=? ORDER BY o.placed DESC, o.id DESC LIMIT 1', [customer]);
    if (who.mood === 'let down') {
      await c.exec('INSERT INTO voucher(id,customer,value) VALUES(?,?,15)', [c.id('v'), customer]);
      await c.exec("UPDATE customer SET mood='fine' WHERE id=?", [customer]);
      mail(c, who.name, 'Sorry about your order', 'Here is a $15 voucher for the trouble.');
      c.say(`Gave ${who.name} a $15 voucher`);
    } else {
      mail(c, who.name, 'Re: your question', o ? `Your ${o.product} order is ${o.status}.` : 'Happy to help. You have no open orders.');
      c.say(`Answered ${who.name}`);
    }
  },

  /** Keeps the shelves full. When one kettle is off sale it buys more of the other. */
  async buying(c) {
    const { balance } = await c.one('SELECT balance FROM cash');
    const low = await c.query("SELECT id, name, cost FROM product WHERE stock < 14 AND status='on sale' AND id NOT IN (SELECT product FROM purchase WHERE status='ordered') ORDER BY stock, id");
    const off = await c.query("SELECT id, name FROM product WHERE status='recalled' ORDER BY id");
    const wants = low.map((p) => ({ ...p, qty: 20 }));
    for (const r of off) {
      await c.exec("UPDATE purchase SET status='cancelled' WHERE product=? AND status='ordered'", [r.id]);
      const twin = { alto: 'alta', alta: 'alto' }[r.id];
      const t = twin && await c.one("SELECT id, name, cost FROM product WHERE id=? AND status='on sale' AND NOT EXISTS (SELECT 1 FROM purchase WHERE product=? AND qty=40)", [twin, twin]);
      if (t) wants.push({ ...t, qty: 40 });
    }
    let spent = 0;
    const bought = [];
    for (const w of wants) {
      const cost = money(w.cost * w.qty);
      if (balance - spent - cost < 4000) continue;
      spent += cost;
      await c.exec("INSERT INTO purchase(id,product,qty,cost,status,ordered) VALUES(?,?,?,?,'ordered',?)", [c.id('p'), w.id, w.qty, cost, c.now()]);
      c.effect('supplier order', { item: w.name, qty: w.qty, cost }, { key: w.id + w.qty });
      bought.push(`${w.qty} × ${w.name}`);
    }
    if (spent) await c.exec('UPDATE cash SET balance=round(balance-?,2)', [spent]);
    c.say(bought.length ? `Ordered ${bought.join(', ')}` : 'Shelves are fine');
    return spent;
  },

  async delivery(c) {
    const { rows } = await c.exec("UPDATE purchase SET status='arrived' WHERE status='ordered' RETURNING id, product, qty");
    for (const r of rows) await c.exec('UPDATE product SET stock=stock+? WHERE id=?', [r.qty, r.product]);
    c.say(rows.length ? `${rows.length} ${rows.length === 1 ? 'delivery' : 'deliveries'} put away` : 'No deliveries');
  },

  /** Puts the best seller on the front page and tells its biggest fans. */
  async marketing(c) {
    const top = await c.one("SELECT p.id, p.name, p.price, count(*) n FROM orders o JOIN product p ON p.id=o.product WHERE p.status='on sale' AND o.status IN ('shipped','waiting') GROUP BY p.id ORDER BY n DESC, p.id LIMIT 1");
    const now = await c.one('SELECT product FROM feature');
    if (!top || top.id === now.product) { c.say(top ? `Kept the ${top.name} on the front page` : 'Nothing to feature'); return; }
    await c.exec('UPDATE feature SET product=?', [top.id]);
    const fans = await c.query("SELECT name FROM customer WHERE mood='fine' AND spent > 0 ORDER BY spent DESC, id LIMIT 6");
    for (const f of fans) mail(c, f.name, `Everyone is buying the ${top.name}`, `$${top.price}, on our front page this week.`);
    c.say(`Put the ${top.name} on the front page, told ${fans.length} regulars`);
  },

  async books(c, { day }) {
    const s = await c.one('SELECT coalesce(sum(paid),0) t FROM orders WHERE substr(placed,1,10)=?', [day]);
    const r = await c.one("SELECT coalesce(sum(paid),0) t FROM orders WHERE status IN ('cancelled','recalled')");
    const b = await c.one("SELECT coalesce(sum(cost),0) t FROM purchase WHERE status!='cancelled'");
    const verdict = r.t > 300 ? 'refunds are high' : 'healthy';
    await c.exec('INSERT INTO ledger VALUES(?,?,?,?,?)', [day, money(s.t), money(r.t), money(b.t), verdict]);
    if (verdict !== 'healthy') mail(c, 'Marta (owner)', `Refunds are high: $${money(r.t)}`, 'I suggest pausing new buying until we know why.');
    c.say(`Closed the books: ${verdict}`);
  },
};

export const roles = {
  Customers: 'People placing orders on the site',
  'Inbox agent': 'Reads supplier mail, updates the catalogue',
  'Safety agent': 'Warns owners of recalled products',
  'Shipping agent': 'Ships or cancels waiting orders',
  'Care agent': 'Answers customers, hands out vouchers',
  'Buying agent': 'Reorders stock',
  'Marketing agent': 'Picks the front page, writes to regulars',
  'Books agent': 'Closes the books every night',
};

/** Live through the week. Resolves to the id of the mistake. */
export async function live(rc, { seed = 15, mistake = 'alto', start = Date.parse('2026-12-14T00:00:00Z') } = {}) {
  const r = rng(seed), int = (n) => Math.floor(r() * n);
  const plan = [];
  const at = (day, h, m, actor, name, input = null) => plan.push({ t: start + ((day * 24 + h) * 60 + m) * 60000, actor, name, input });
  const favour = ['alto', 'alto', 'alto', 'alta', 'alta', 'mug', 'mug', 'mug', 'lamp', 'throw', 'board', 'board', 'vase', 'clock'];
  for (let d = 0; d < 5; d++) {
    for (let i = 0; i < 38; i++) at(d, 7 + int(15), int(60), 'Customers', 'order', { customer: 'c' + int(names.length), product: favour[int(favour.length)] });
    for (let i = 0; i < 9; i++) at(d, 9 + int(11), int(60), 'Care agent', 'care', { customer: 'c' + int(names.length) });
    for (const h of [8, 11, 14, 17]) at(d, h, 30, 'Shipping agent', 'ship');
    for (const h of [10, 16]) { at(d, h, 5, 'Safety agent', 'safety'); at(d, h, 40, 'Buying agent', 'buying'); }
    at(d, 7, 10, 'Buying agent', 'delivery');
    at(d, 12, 15, 'Marketing agent', 'marketing');
    at(d, 23, 30, 'Books agent', 'books', { day: new Date(start + d * 864e5).toISOString().slice(0, 10) });
  }
  at(0, 9, 20, 'Inbox agent', 'inbox', { from: 'Lund Lighting', says: 'Reed lamps go up to $44 each from today.', product: 'lamp', set: { cost: 44 } });
  at(2, 13, 45, 'Inbox agent', 'inbox', { from: 'Oak & Son', says: 'Good news, boards are down to $14.', product: 'board', set: { cost: 14 } });
  at(1, 9, 14, 'Inbox agent', 'inbox', { from: 'Halden Kettles', says: 'Safety recall: the Alta kettle can overheat. Please stop sales and tell everyone who has one.', product: mistake, set: { status: 'recalled' } });
  const wrong = plan.at(-1);
  plan.sort((a, b) => a.t - b.t);
  let id;
  for (const p of plan) {
    await rc.act(p.name, p.input, { actor: p.actor, ts: p.t });
    if (p === wrong) id = rc.last;
  }
  const done = async () => {};
  await rc.dispatch({ email: done, refund: done, charge: done, parcel: done, 'supplier order': done });
  return id;
}
