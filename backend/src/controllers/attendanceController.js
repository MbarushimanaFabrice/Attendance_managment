'use strict';
const db = require('../models/database').getDb;
const deviceController = require('./deviceController');

// ─── Student lookup ───────────────────────────────────────────────────────────
// Tries: exact student_id match → numeric device_user_id match → LIKE fallback.
// Stores device_user_id on first match so subsequent lookups use the fast index.
async function findStudentByDeviceUserId(dbInst, userId) {
  const id = String(userId);
  const numId = parseInt(id.replace(/\D/g, ''), 10);

  // 1. Exact student_id match ("RW-12345" pushed by the dashboard)
  let student = await dbInst.get(
    'SELECT student_id, name, class_name FROM students WHERE student_id = ? AND enabled = 1',
    [id],
  );
  if (student) return student;

  // 2. Numeric device_user_id column (populated when we push students)
  if (numId) {
    student = await dbInst.get(
      'SELECT student_id, name, class_name FROM students WHERE device_user_id = ? AND enabled = 1',
      [numId],
    );
    if (student) return student;
  }

  // 3. LIKE fallback for "COUNTRY-NUMERIC" format
  if (numId) {
    student = await dbInst.get(
      'SELECT student_id, name, class_name FROM students WHERE student_id LIKE ? AND enabled = 1 LIMIT 1',
      [`%-${numId}`],
    );
    if (student) {
      // Cache for next time
      await dbInst.run(
        'UPDATE students SET device_user_id = ? WHERE student_id = ?',
        [numId, student.student_id],
      );
    }
  }
  return student || null;
}

function resolveAttendanceIdentity(student, userId) {
  const fallbackUserId = String(userId);

  if (student) {
    return {
      studentId: student.student_id,
      studentName: student.name,
      className: student.class_name || 'Unknown',
      mapped: true,
    };
  }

  return {
    studentId: null,
    studentName: `User ${fallbackUserId}`,
    className: 'Unknown',
    mapped: false,
  };
}

/** Parse YYYYMMDDHHmmss → ISO 8601 string. Falls back to now(). */
function parseTimestamp(ts) {
  if (ts && ts.length === 14) {
    try {
      const y = parseInt(ts.slice(0, 4), 10);
      const mo = parseInt(ts.slice(4, 6), 10) - 1;
      const d = parseInt(ts.slice(6, 8), 10);
      const h = parseInt(ts.slice(8, 10), 10);
      const mi = parseInt(ts.slice(10, 12), 10);
      const s = parseInt(ts.slice(12, 14), 10);
      const dt = new Date(y, mo, d, h, mi, s);
      if (!isNaN(dt.getTime())) return dt.toISOString();
    } catch (_) { /* fall through */ }
  }
  return new Date().toISOString();
}

// ─── Real-time push (device → backend) ───────────────────────────────────────

async function processRealtimeLog(logData) {
  const dbInst = db();
  if (!dbInst) return;

  const timestamp = parseTimestamp(logData.timestamp);
  const student = await findStudentByDeviceUserId(dbInst, logData.userId);
  const identity = resolveAttendanceIdentity(student, logData.userId);

  try {
    await dbInst.run(
      `INSERT INTO attendance_logs
         (student_id, student_name, class_name, device_id, verify_mode, io_mode, temperature, mask, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        identity.studentId,
        identity.studentName,
        identity.className,
        logData.deviceId,
        logData.verifyMode,
        logData.ioMode,
        logData.temperature ?? null,
        logData.mask ? 1 : 0,
        timestamp,
      ],
    );
    console.log(`✅ Log saved: ${logData.userId} → ${identity.studentId || 'unmapped'} @ ${timestamp}`);
  } catch (error) {
    console.error(`❌ Failed to save realtime log for ${logData.userId}:`, error.message);
    throw error;
  }
}

// ─── Filtered log query ───────────────────────────────────────────────────────

async function getLogs(filters) {
  const dbInst = db();
  if (!dbInst) return [];

  const params = [];
  let query = `
    SELECT al.*, s.country, s.section
    FROM attendance_logs al
    LEFT JOIN students s ON al.student_id = s.student_id
    WHERE 1=1
  `;

  if (filters.userId) { query += ' AND al.student_id = ?'; params.push(filters.userId); }
  if (filters.className) { query += ' AND al.class_name = ?'; params.push(filters.className); }
  if (filters.deviceId) { query += ' AND al.device_id = ?'; params.push(filters.deviceId); }
  if (filters.method) { query += ' AND al.verify_mode = ?'; params.push(filters.method); }
  if (filters.fromDate) { query += ' AND date(al.timestamp) >= date(?)'; params.push(filters.fromDate); }
  if (filters.toDate) { query += ' AND date(al.timestamp) <= date(?)'; params.push(filters.toDate); }

  query += ' ORDER BY al.timestamp DESC LIMIT ?';
  params.push(Math.min(parseInt(filters.limit, 10) || 100, 2000));

  return dbInst.all(query, params);
}

// ─── Pull logs from device via TCP bridge ─────────────────────────────────────

async function pullLogsFromDevice(readMark = 1) {
  try {
    const deviceLogs = await deviceController.pullLogsFromDevice(readMark);
    const dbInst = db();
    if (!dbInst) return { success: false, error: 'Database not available' };

    let newCount = 0;
    let skippedCount = 0;
    const failures = [];
    for (const log of deviceLogs) {
      const student = await findStudentByDeviceUserId(dbInst, log.userId);
      const identity = resolveAttendanceIdentity(student, log.userId);
      const timestamp = log.timestamp || new Date().toISOString();

      try {
        const deviceId = deviceController.getConnectionStatus().deviceIp || 'TCP Bridge';
        const existing = identity.studentId
          ? await dbInst.get(
            'SELECT id FROM attendance_logs WHERE student_id = ? AND timestamp = ?',
            [identity.studentId, timestamp],
          )
          : await dbInst.get(
            'SELECT id FROM attendance_logs WHERE device_id = ? AND student_name = ? AND timestamp = ?',
            [deviceId, identity.studentName, timestamp],
          );

        if (existing) {
          skippedCount++;
          continue;
        }

        await dbInst.run(
          `INSERT INTO attendance_logs
             (student_id, student_name, class_name, device_id, verify_mode, io_mode, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            identity.studentId,
            identity.studentName,
            identity.className,
            deviceId,
            log.verifyMode || 'Device Verified',
            log.ioMode,
            timestamp,
          ],
        );
        newCount++;
      } catch (error) {
        failures.push({ userId: log.userId, error: error.message });
        console.warn(`⚠️ Skipped attendance log ${log.userId}: ${error.message}`);
      }
    }

    return {
      success: failures.length === 0,
      message: `Pulled ${newCount} new log${newCount !== 1 ? 's' : ''}`,
      count: newCount,
      received: deviceLogs.length,
      skipped: skippedCount,
      failures,
    };
  } catch (error) {
    console.error('pullLogsFromDevice error:', error.message);
    return { success: false, error: error.message };
  }
}

async function clearDeviceLogs() {
  return deviceController.clearDeviceLogs();
}

// ─── Dashboard stats ──────────────────────────────────────────────────────────

async function getDashboardStats() {
  const dbInst = db();
  if (!dbInst) return { totalStudents: 0, todayAttendance: 0, totalLogs: 0, attendanceByClass: [], last7Days: [] };

  const today = new Date().toISOString().split('T')[0];

  const [studentCount, todayLogs, totalLogs, attendanceByClass] = await Promise.all([
    dbInst.get('SELECT COUNT(*) as count FROM students WHERE enabled = 1'),
    dbInst.get('SELECT COUNT(*) as count FROM attendance_logs WHERE date(timestamp) = ?', [today]),
    dbInst.get('SELECT COUNT(*) as count FROM attendance_logs'),
    dbInst.all(
      `SELECT class_name, COUNT(*) as count FROM attendance_logs
       WHERE date(timestamp) = ? GROUP BY class_name ORDER BY count DESC`,
      [today],
    ),
  ]);

  const rows = await dbInst.all(`
    SELECT date(timestamp) as date, COUNT(*) as count
    FROM attendance_logs
    WHERE date(timestamp) >= date('now', '-6 days')
    GROUP BY date(timestamp)
  `);
  const rowMap = new Map(rows.map((r) => [r.date, r.count]));
  const last7Days = Array.from({ length: 7 }, (_, i) => {
    const dt = new Date();
    dt.setDate(dt.getDate() - (6 - i));
    const key = dt.toISOString().split('T')[0];
    return { date: key, count: rowMap.get(key) || 0 };
  });

  return {
    totalStudents: studentCount?.count || 0,
    todayAttendance: todayLogs?.count || 0,
    totalLogs: totalLogs?.count || 0,
    attendanceByClass,
    last7Days,
  };
}

async function getRecentLogs(limit = 10) {
  const dbInst = db();
  if (!dbInst) return [];
  return dbInst.all(
    `SELECT al.*, s.country, s.section
     FROM attendance_logs al
     LEFT JOIN students s ON al.student_id = s.student_id
     ORDER BY al.timestamp DESC LIMIT ?`,
    [limit],
  );
}

// ─── Report generation ────────────────────────────────────────────────────────
// Date filters are applied inside the JOIN (not in WHERE) so all students appear
// in the report even if they have no logs in the date range.

async function generateReport(options) {
  const dbInst = db();
  if (!dbInst) return [];

  const joinConditions = ['s.student_id = al.student_id'];
  const params = [];

  if (options.fromDate) { joinConditions.push('date(al.timestamp) >= date(?)'); params.push(options.fromDate); }
  if (options.toDate) { joinConditions.push('date(al.timestamp) <= date(?)'); params.push(options.toDate); }

  const classCondition = options.className ? 'AND s.class_name = ?' : '';
  if (options.className) params.push(options.className);

  const query = `
    SELECT
      s.student_id, s.name, s.class_name, s.section, s.country,
      COUNT(al.id) AS attendance_count,
      GROUP_CONCAT(DISTINCT date(al.timestamp)) AS attendance_dates
    FROM students s
    LEFT JOIN attendance_logs al ON ${joinConditions.join(' AND ')}
    WHERE s.enabled = 1 ${classCondition}
    GROUP BY s.student_id
    ORDER BY s.class_name, s.name
  `;

  return dbInst.all(query, params);
}

module.exports = {
  processRealtimeLog,
  getLogs,
  pullLogsFromDevice,
  clearDeviceLogs,
  getDashboardStats,
  getRecentLogs,
  generateReport,
};