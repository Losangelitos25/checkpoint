-- Solo si ya creaste la base con la versión anterior. Correr UNA vez, después de schema.sql.
ALTER TABLE products ADD COLUMN synced INTEGER NOT NULL DEFAULT -1;
DROP TABLE IF EXISTS regrets;
CREATE TABLE regrets (
  code TEXT PRIMARY KEY, date INTEGER NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL,
  order_id TEXT NOT NULL, reason TEXT);
