/* Cloudflare D1 за тестовете: същият интерфейс (prepare/bind/all/first/run/batch) върху вградения SQLite на Node */
import { DatabaseSync } from 'node:sqlite';

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args); }
  exec() {
    const s = this.db.prepare(this.sql);
    if (s.columns().length) { const results = s.all(...this.args).map(r => Object.assign({}, r)); return { results, meta: { rows_read: results.length, rows_written: 0 }, success: true }; }
    const r = s.run(...this.args);
    return { results: [], meta: { rows_written: Number(r.changes) || 0, changes: Number(r.changes) || 0 }, success: true };
  }
  async all() { return this.exec(); }
  async run() { return this.exec(); }
  async first(col) { const r = this.exec().results[0] || null; return col && r ? r[col] : r; }
}

export function d1() {
  const db = new DatabaseSync(':memory:');
  return {
    prepare: sql => new Stmt(db, sql),
    async batch(list) {
      db.exec('BEGIN');
      try { const out = list.map(s => s.exec()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    async exec(sql) { db.exec(sql); return { count: 1 }; },
    _db: db
  };
}
