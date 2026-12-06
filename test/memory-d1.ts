// Just enough of D1Database for this project, on Node's built-in SQLite, with the real migrations.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

class Statement {
    constructor(
        private db: DatabaseSync,
        readonly sql: string,
        private params: SQLInputValue[] = []
    ) {}
    bind(...params: unknown[]) {
        return new Statement(this.db, this.sql, params as SQLInputValue[]);
    }
    async first<T>(column?: string): Promise<T | null> {
        const row = this.db.prepare(this.sql).get(...this.params) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (column ? row[column] : { ...row }) as T;
    }
    async all<T>() {
        return { results: this.db.prepare(this.sql).all(...this.params).map(r => ({ ...r })) as T[], success: true };
    }
    async run() {
        const info = this.db.prepare(this.sql).run(...this.params);
        return { success: true, meta: { changes: Number(info.changes) } };
    }
}

export function memoryD1(): D1Database {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    for (const file of readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort()) {
        db.exec(readFileSync(path.join(migrationsDir, file), 'utf8'));
    }
    const d1 = {
        prepare: (sql: string) => new Statement(db, sql),
        async batch(statements: Statement[]) {
            db.exec('BEGIN');
            try {
                const results = [];
                for (const statement of statements) {
                    results.push(/^\s*select/i.test(statement.sql) ? await statement.all() : await statement.run());
                }
                db.exec('COMMIT');
                return results;
            } catch (error) {
                db.exec('ROLLBACK');
                throw error;
            }
        }
    };
    return d1 as unknown as D1Database;
}
