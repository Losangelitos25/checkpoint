CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, pos INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0, stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  active INTEGER NOT NULL DEFAULT 1, synced INTEGER NOT NULL DEFAULT -1, img TEXT NOT NULL DEFAULT '', video TEXT NOT NULL DEFAULT '',
  tiers TEXT NOT NULL DEFAULT '[]', colors TEXT NOT NULL DEFAULT '[]');

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, date INTEGER NOT NULL, status TEXT NOT NULL, total REAL NOT NULL,
  pay TEXT NOT NULL, delivery TEXT NOT NULL, shipping REAL NOT NULL DEFAULT 0,
  name TEXT NOT NULL, tel TEXT NOT NULL, phone_key TEXT NOT NULL, mail TEXT NOT NULL,
  addr TEXT NOT NULL DEFAULT '', items TEXT NOT NULL, exp INTEGER, mp_id TEXT);

-- historial de stock: cada alta, baja, reserva, venta y devolución
CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT, date INTEGER NOT NULL, product_id TEXT NOT NULL,
  delta INTEGER NOT NULL, type TEXT NOT NULL, order_id TEXT, note TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS stock_moves_product ON stock_moves (product_id, id);

CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS regrets (
  code TEXT PRIMARY KEY, date INTEGER NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL,
  order_id TEXT NOT NULL, reason TEXT);

-- intentos por IP (límite de login, pedidos y arrepentimientos)
CREATE TABLE IF NOT EXISTS hits (kind TEXT NOT NULL, ip TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS hits_lookup ON hits (kind, ip, ts);

-- versiones anteriores usaban un trigger para el límite de pendientes; ahora se controla en el Worker
DROP TRIGGER IF EXISTS limit_pending;

INSERT OR IGNORE INTO config (id, data) VALUES (1, '{}');

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20)
INSERT INTO products (id, pos, name)
SELECT 'p' || i, i, 'Pistolita Viral · Modelo ' || i FROM n
WHERE NOT EXISTS (SELECT 1 FROM products);
