// A small, nasty shop. Every handler here exists to exercise a way that one action can depend on another.
export const schema = (auto) => `
CREATE TABLE acct(id TEXT PRIMARY KEY, bal REAL NOT NULL CHECK(bal > -500), tier INTEGER NOT NULL DEFAULT 0);
CREATE TABLE item(id TEXT PRIMARY KEY, qty INTEGER NOT NULL, price REAL NOT NULL);
CREATE TABLE ord(id ${auto ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'TEXT PRIMARY KEY'}, acct TEXT REFERENCES acct(id) ON DELETE CASCADE, item TEXT, n INTEGER, total REAL);
CREATE TABLE stat(acct TEXT PRIMARY KEY, orders INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE slot(id INTEGER PRIMARY KEY, who TEXT UNIQUE);
CREATE TABLE memo(id ${auto ? 'INTEGER PRIMARY KEY' : 'TEXT PRIMARY KEY'}, body TEXT, ref);
CREATE VIEW rich AS SELECT id, bal FROM acct WHERE bal > 100;
CREATE TRIGGER ord_in AFTER INSERT ON ord BEGIN INSERT INTO stat VALUES(NEW.acct,1) ON CONFLICT(acct) DO UPDATE SET orders=orders+1; END;
CREATE TRIGGER ord_out AFTER DELETE ON ord BEGIN UPDATE stat SET orders=orders-1 WHERE acct=OLD.acct; END;
INSERT INTO acct VALUES('a0',200,0),('a1',150,0),('a2',90,1),('a3',10,0);
INSERT INTO item VALUES('i0',10,5),('i1',4,20),('i2',30,2),('i3',2,60);
INSERT INTO slot VALUES(1,'a0'),(2,'a1'),(3,'a2');`;

export const handlers = (auto) => ({
  async open(c, { id, bal }) { await c.exec('INSERT INTO acct(id,bal) VALUES(?,?)', [id, bal]); },
  async close(c, { id }) { return (await c.exec('DELETE FROM acct WHERE id=?', [id])).changes; },
  async order(c, { acct, item, n }) {
    const i = await c.one('SELECT qty, price FROM item WHERE id=?', [item]);
    if (i.qty < n) { c.effect('sorry', { acct, item }); return 'short'; }
    const a = await c.one('SELECT tier FROM acct WHERE id=?', [acct]);
    if (!a) throw new Error('no such account');
    const total = i.price * n * (a.tier ? 0.5 : 1);
    await c.exec('UPDATE acct SET bal=bal-? WHERE id=?', [total, acct]);
    await c.exec('UPDATE item SET qty=qty-:n WHERE id=:item', { n, item });
    const id = auto ? (await c.exec('INSERT INTO ord(acct,item,n,total) VALUES(?,?,?,?)', [acct, item, n, total])).id
      : (await c.exec('INSERT INTO ord VALUES(?,?,?,?,?) RETURNING id', [c.id('o'), acct, item, n, total])).rows[0].id;
    c.effect('receipt', { acct, total, id });
    return id;
  },
  async restock(c, { item, n }) { await c.exec('UPDATE item SET qty=qty+? WHERE id=?', [n, item]); },
  async reprice(c, { item, by }) { await c.exec('UPDATE item SET price=round(price*?,2) WHERE id=?', [by, item]); },
  async deposit(c, { acct, n }) { await c.exec('UPDATE acct SET bal=bal+? WHERE id=?', [n, acct]); },
  async tiers(c) {
    for (const r of await c.query('SELECT id FROM rich ORDER BY id')) await c.exec('UPDATE acct SET tier=1 WHERE id=? AND tier=0', [r.id]);
    return (await c.one('SELECT count(*) n FROM acct WHERE tier=1')).n;
  },
  async cancel(c, { k }) {
    const o = await c.one('SELECT * FROM ord ORDER BY id LIMIT 1 OFFSET ?', [k]);
    if (!o) return null;
    await c.exec('DELETE FROM ord WHERE id=?', [o.id]);
    await c.exec('UPDATE acct SET bal=bal+? WHERE id=?', [o.total, o.acct]);
    c.effect('refund', { id: o.id, total: o.total });
    return o.id;
  },
  async swap(c, { a, b }) {
    const x = await c.one('SELECT who FROM slot WHERE id=?', [a]), y = await c.one('SELECT who FROM slot WHERE id=?', [b]);
    if (!x || !y || a === b) return;
    await c.exec('UPDATE slot SET who=NULL WHERE id=?', [a]);
    await c.exec('UPDATE slot SET who=? WHERE id=?', [x.who, b]);
    await c.exec('UPDATE slot SET who=? WHERE id=?', [y.who, a]);
  },
  async replace(c, { item, qty }) { await c.exec('INSERT OR REPLACE INTO item VALUES(?,?,?)', [item, qty, 9]); },
  async report(c) {
    const s = await c.one('SELECT round(sum(total),2) t, count(*) n FROM ord');
    const say = await c.observe('model', { prompt: `sales ${s.t} over ${s.n}` }, ({ prompt }) => 'said:' + prompt);
    if (auto) await c.exec('INSERT INTO memo(body,ref) VALUES(?,?)', [say, s.n]);
    else await c.exec('INSERT INTO memo VALUES(?,?,?)', [c.id(), say, s.n]);
    if (s.t > 100) c.effect('brag', { say }, { key: 'x' });
    return say;
  },
  async lucky(c) {
    if (c.random() < 0.5) return 'no';
    const a = await c.query('SELECT id FROM acct ORDER BY id');
    if (a.length) await c.exec('UPDATE acct SET bal=bal+1 WHERE id=?', [a[Math.floor(c.random() * a.length)].id]);
    return c.now();
  },
  async bulk(c, { cut }) { return (await c.exec('UPDATE item SET price=price-1 WHERE price > ?', [cut])).changes; },
  async guarded(c, { acct }) {
    try { await c.exec('UPDATE acct SET bal=bal-300 WHERE id=?', [acct]); return 'took it'; } catch (e) { c.effect('declined', { acct, why: e.message }); return e.message; }
  },
  async copy(c) {
    if (auto) return (await c.exec('INSERT INTO memo(body,ref) SELECT id, bal FROM rich ORDER BY id')).changes;
    return (await c.exec("INSERT INTO memo SELECT ? || '-' || id, id, bal FROM rich", [c.id()])).changes;
  },
});

export const patches = (auto) => ({
  // The same code with a bug fixed: the discount was meant to be 10%, not 50%.
  order: eval('(' + handlers(auto).order.toString().replace(/^async order/, 'async function').replace('0.5 : 1', '0.9 : 1') + ')'),
});

export function randomAction(r) {
  const pick = (xs) => xs[Math.floor(r() * xs.length)], int = (n) => Math.floor(r() * n);
  const acct = () => 'a' + int(7), item = () => 'i' + int(5);
  return pick([
    () => ['order', { acct: acct(), item: item(), n: 1 + int(4) }], () => ['order', { acct: acct(), item: item(), n: 1 + int(3) }], () => ['order', { acct: acct(), item: item(), n: 1 }],
    () => ['open', { id: acct(), bal: int(300) }], () => ['close', { id: acct() }], () => ['restock', { item: item(), n: int(8) }],
    () => ['reprice', { item: item(), by: pick([0.1, 0.5, 1, 1.1, 2]) }], () => ['deposit', { acct: acct(), n: int(100) }], () => ['tiers', null],
    () => ['cancel', { k: int(4) }], () => ['swap', { a: 1 + int(3), b: 1 + int(3) }], () => ['replace', { item: item(), qty: int(9) }],
    () => ['report', null], () => ['lucky', null], () => ['bulk', { cut: int(40) }], () => ['guarded', { acct: acct() }], () => ['copy', null],
  ])();
}
