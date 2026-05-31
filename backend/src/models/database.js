'use strict';
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const path = require('path');

let db = null;

async function init() {
    const dbPath = path.join(__dirname, '..', '..', 'attendance.db');
    db = await open({ filename: dbPath, driver: sqlite3.Database });

    await db.exec('PRAGMA journal_mode = WAL;');
    await db.exec('PRAGMA foreign_keys = ON;');

    await createSchema(db);
    await runMigrations(db);
    await createIndexes(db);

    console.log('✓ Database initialized');
    return db;
}

async function createSchema(db) {
    await db.exec(`
        CREATE TABLE IF NOT EXISTS schema_version (
            version INTEGER PRIMARY KEY,
            applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS devices (
            id TEXT PRIMARY KEY,
            name TEXT,
            ip_address TEXT,
            port INTEGER,
            location TEXT,
            firmware TEXT,
            status TEXT DEFAULT 'offline',
            last_seen DATETIME,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS students (
            id TEXT PRIMARY KEY,
            student_id TEXT UNIQUE,
            name TEXT NOT NULL,
            country TEXT DEFAULT 'RW',
            class_name TEXT,
            section TEXT DEFAULT 'A',
            parent_phone TEXT DEFAULT '',
            email TEXT DEFAULT '',
            date_of_birth TEXT DEFAULT '',
            card_number TEXT DEFAULT '',
            device_user_id INTEGER,
            has_fingerprint INTEGER DEFAULT 0,
            has_face INTEGER DEFAULT 0,
            has_card INTEGER DEFAULT 0,
            has_password INTEGER DEFAULT 0,
            enabled INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS attendance_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id TEXT,
            student_name TEXT,
            class_name TEXT,
            device_id TEXT,
            verify_mode TEXT,
            io_mode INTEGER,
            temperature REAL,
            mask INTEGER DEFAULT 0,
            timestamp DATETIME NOT NULL,
            session_id TEXT,
            synced INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (student_id) REFERENCES students(student_id)
        );

        CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            start_time DATETIME,
            end_time DATETIME,
            allowed_classes TEXT DEFAULT '[]',
            status TEXT DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS device_users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_user_id TEXT UNIQUE,
            student_id TEXT,
            name TEXT,
            privilege INTEGER DEFAULT 0,
            enabled INTEGER DEFAULT 1,
            biometric_methods TEXT DEFAULT '[]',
            synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (student_id) REFERENCES students(student_id)
        );

        CREATE TABLE IF NOT EXISTS command_queue (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id TEXT NOT NULL,
            cmd_code TEXT NOT NULL,
            payload TEXT DEFAULT '{}',
            status TEXT DEFAULT 'pending',
            result TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            processed_at DATETIME,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
    `);
}

async function runMigrations(db) {
    const migrations = [
        async (db) => {
            const cols = await db.all('PRAGMA table_info(students)');
            if (!cols.find(c => c.name === 'device_user_id')) {
                await db.exec('ALTER TABLE students ADD COLUMN device_user_id INTEGER');
            }
        },
        async (db) => {
            await db.exec('CREATE INDEX IF NOT EXISTS idx_students_device_user_id ON students(device_user_id)');
        },
        async (db) => {
            await db.exec('CREATE INDEX IF NOT EXISTS idx_attendance_timestamp ON attendance_logs(timestamp DESC)');
        },
        async (db) => {
            await db.exec('CREATE INDEX IF NOT EXISTS idx_command_queue_status ON command_queue(device_id, status)');
        },
    ];

    for (let i = 0; i < migrations.length; i++) {
        const version = i + 1;
        const applied = await db.get('SELECT 1 FROM schema_version WHERE version = ?', [version]);
        if (!applied) {
            console.log(`Running migration v${version}...`);
            await migrations[i](db);
            await db.run('INSERT INTO schema_version (version) VALUES (?)', [version]);
            console.log(`Migration v${version} done`);
        }
    }
}

async function createIndexes(db) {
    await db.exec(`
        CREATE INDEX IF NOT EXISTS idx_logs_student ON attendance_logs(student_id);
        CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON attendance_logs(timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_logs_class ON attendance_logs(class_name);
        CREATE INDEX IF NOT EXISTS idx_logs_session ON attendance_logs(session_id);
        CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_name);
        CREATE INDEX IF NOT EXISTS idx_students_country ON students(country);
        CREATE INDEX IF NOT EXISTS idx_students_dev_uid ON students(device_user_id);
        CREATE INDEX IF NOT EXISTS idx_cmd_queue_device ON command_queue(device_id, status);
        CREATE INDEX IF NOT EXISTS idx_attendance_device ON attendance_logs(device_id);
        CREATE INDEX IF NOT EXISTS idx_attendance_io_mode ON attendance_logs(io_mode);
    `);
}

function getDb() {
    return db;
}

module.exports = { init, getDb };