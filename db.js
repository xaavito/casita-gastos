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
