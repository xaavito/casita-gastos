import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const DEFAULT_CATEGORIES = [
  ['Súper', '🛒', '#2f6fdb'],
  ['Comida afuera / delivery', '🍕', '#d9534f'],
  ['Chicos', '🧸', '#8e44ad'],
  ['Casa', '🏠', '#13a39a'],
  ['Transporte', '🚗', '#d99a00'],
  ['Salud', '💊', '#1e8e4e'],
  ['Salidas', '🎟️', '#e67e22'],
  ['Otros', '📦', '#7f8c8d'],
];

const MIGRATIONS = [
  `CREATE TABLE users (
     email TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     picture TEXT,
     last_login TEXT
   );
   CREATE TABLE sessions (
     token TEXT PRIMARY KEY,
     email TEXT NOT NULL REFERENCES users(email),
     expires_at TEXT NOT NULL
   );
   CREATE TABLE categories (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE,
     emoji TEXT NOT NULL DEFAULT '',
     color TEXT NOT NULL DEFAULT '#7f8c8d',
     archived INTEGER NOT NULL DEFAULT 0,
     sort INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE expenses (
     id INTEGER PRIMARY KEY,
     date TEXT NOT NULL,
     amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
     category_id INTEGER NOT NULL REFERENCES categories(id),
     note TEXT NOT NULL DEFAULT '',
     paid_by TEXT NOT NULL REFERENCES users(email),
     created_by TEXT NOT NULL REFERENCES users(email),
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX expenses_date ON expenses(date);
   CREATE TABLE bills (
     id INTEGER PRIMARY KEY,
     service TEXT NOT NULL CHECK (service IN ('luz', 'gas', 'agua')),
     number TEXT NOT NULL,
     issued TEXT NOT NULL,
     total_cents INTEGER NOT NULL,
     data TEXT NOT NULL,
     UNIQUE (service, number)
   );`,
  `ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'google' CHECK (kind IN ('google', 'local'));`,
  /* Expenses in a service category also carry the bill's details and mirror into bills as 'manual-<expenseId>' */
  `ALTER TABLE categories ADD COLUMN service TEXT CHECK (service IN ('luz', 'gas', 'agua'));
   ALTER TABLE expenses ADD COLUMN details TEXT;
   INSERT OR IGNORE INTO categories (name, emoji, color, sort) VALUES ('Luz', '💡', '#d99a00', 100), ('Gas', '🔥', '#2f6fdb', 101), ('Agua', '💧', '#13a39a', 102);
   UPDATE categories SET service = lower(name) WHERE name IN ('Luz', 'Gas', 'Agua');`,
  `INSERT OR IGNORE INTO categories (name, emoji, color, sort) VALUES ('Impuestos', '🧾', '#5d6d7e', 103), ('Servicios', '📶', '#16a085', 104),
     ('Auto', '🚙', '#c0392b', 105), ('Salud', '💊', '#1e8e4e', 106);
   UPDATE categories SET name = 'Misc', emoji = '📦', sort = 999 WHERE name = 'Otros' AND NOT EXISTS (SELECT 1 FROM categories WHERE name = 'Misc');
   INSERT OR IGNORE INTO categories (name, emoji, color, sort) VALUES ('Misc', '📦', '#7f8c8d', 999);`,
  `ALTER TABLE bills ADD COLUMN paid_by TEXT;`,
  `CREATE TABLE fx_blue (date TEXT PRIMARY KEY, buy REAL, sell REAL NOT NULL);
   ALTER TABLE expenses ADD COLUMN blue REAL;`,
  `ALTER TABLE expenses ADD COLUMN method TEXT CHECK (method IN ('efectivo', 'debito', 'credito', 'transferencia', 'mercadopago'));
   ALTER TABLE expenses ADD COLUMN installments INTEGER CHECK (installments BETWEEN 1 AND 48);`,
  /* Default categories move to the Tableau 10 palette; colors someone picked by hand are kept */
  `UPDATE categories SET color = '#59a14f' WHERE name = 'Súper' AND color = '#2f6fdb';
   UPDATE categories SET color = '#e15759' WHERE name = 'Comida afuera / delivery' AND color = '#d9534f';
   UPDATE categories SET color = '#b07aa1' WHERE name = 'Chicos' AND color = '#8e44ad';
   UPDATE categories SET color = '#9c755f' WHERE name = 'Casa' AND color = '#13a39a';
   UPDATE categories SET color = '#79706e' WHERE name = 'Transporte' AND color = '#d99a00';
   UPDATE categories SET color = '#86bcb6' WHERE name = 'Salud' AND color = '#1e8e4e';
   UPDATE categories SET color = '#ff9da7' WHERE name = 'Salidas' AND color = '#e67e22';
   UPDATE categories SET color = '#bab0ac' WHERE name = 'Misc' AND color = '#7f8c8d';
   UPDATE categories SET color = '#f28e2b' WHERE name = 'Luz' AND color = '#d99a00';
   UPDATE categories SET color = '#4e79a7' WHERE name = 'Gas' AND color = '#2f6fdb';
   UPDATE categories SET color = '#499894' WHERE name = 'Agua' AND color = '#13a39a';
   UPDATE categories SET color = '#d37295' WHERE name = 'Impuestos' AND color = '#5d6d7e';
   UPDATE categories SET color = '#a0cbe8' WHERE name = 'Servicios' AND color = '#16a085';
   UPDATE categories SET color = '#edc948' WHERE name = 'Auto' AND color = '#c0392b';`,
  /* Shared shopping and to-do lists; bought items end up in one expense (billed) or are let go without one */
  `CREATE TABLE list_items (
     id INTEGER PRIMARY KEY,
     list TEXT NOT NULL CHECK (list IN ('compras', 'tareas')),
     text TEXT NOT NULL,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     done_by TEXT,
     done_at TEXT,
     expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
     billed INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX list_items_open ON list_items (list, done_at);
   CREATE INDEX list_items_expense ON list_items (expense_id);`,
  /* Monthly repeating expenses (a template per series) and Web Push: subscriptions plus the server's VAPID keys */
  `CREATE TABLE recurring (
     id INTEGER PRIMARY KEY,
     amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
     category_id INTEGER NOT NULL REFERENCES categories(id),
     note TEXT NOT NULL DEFAULT '',
     paid_by TEXT NOT NULL,
     method TEXT,
     day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
     last_month TEXT NOT NULL,
     active INTEGER NOT NULL DEFAULT 1,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   ALTER TABLE expenses ADD COLUMN recurring_id INTEGER REFERENCES recurring(id) ON DELETE SET NULL;
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE push_subs (
     endpoint TEXT PRIMARY KEY,
     email TEXT NOT NULL,
     p256dh TEXT NOT NULL,
     auth TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );`,
  /* Card statements: each imported line keeps a key so it is never loaded twice; merchants remember their category */
  `ALTER TABLE expenses ADD COLUMN import_key TEXT;
   CREATE UNIQUE INDEX expenses_import_key ON expenses (import_key) WHERE import_key IS NOT NULL;
   CREATE TABLE merchant_rules (
     merchant TEXT PRIMARY KEY,
     category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
     note TEXT NOT NULL DEFAULT '',
     skip INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   );`,
  /* A third list, ideas for the app: SQLite cannot change a CHECK, so the table is rebuilt with the same rows */
  `CREATE TABLE list_items_new (
     id INTEGER PRIMARY KEY,
     list TEXT NOT NULL CHECK (list IN ('compras', 'tareas', 'ideas')),
     text TEXT NOT NULL,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     done_by TEXT,
     done_at TEXT,
     expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
     billed INTEGER NOT NULL DEFAULT 0
   );
   INSERT INTO list_items_new SELECT id, list, text, created_by, created_at, done_by, done_at, expense_id, billed FROM list_items;
   DROP TABLE list_items;
   ALTER TABLE list_items_new RENAME TO list_items;
   CREATE INDEX list_items_open ON list_items (list, done_at);
   CREATE INDEX list_items_expense ON list_items (expense_id);`,
];

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    db.exec(MIGRATIONS[i]);
    if (i === 0) {
      const ins = db.prepare('INSERT INTO categories (name, emoji, color, sort) VALUES (?, ?, ?, ?)');
      DEFAULT_CATEGORIES.forEach(([n, e, c], k) => ins.run(n, e, c, k));
    }
    db.exec(`PRAGMA user_version = ${i + 1}`);
    db.exec('COMMIT');
  }
  return db;
}
