const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');
const XLSX = require('xlsx');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, '../frontend/public/uploads')));

// Import modules
const database = require('./src/models/database');
const deviceController = require('./src/controllers/deviceController');
const userController = require('./src/controllers/userController');
const attendanceController = require('./src/controllers/attendanceController');
const sessionController = require('./src/controllers/sessionController');

// Initialize database
async function startServer() {
    try {
        await database.init();
        const PORT = process.env.PORT || 5002;
        app.listen(PORT, () => {
            console.log(`\n╔════════════════════════════════════════════════════════════════╗`);
            console.log(`║     PROFESSIONAL FK BIOMETRIC BACKEND API                     ║`);
            console.log(`║     Running on http://localhost:${PORT}                         ║`);
            console.log(`╚════════════════════════════════════════════════════════════════╝\n`);
        });
    } catch (error) {
        console.error('Failed to initialize the database:', error);
        process.exit(1);
    }
}

startServer();

const upload = multer({ storage: multer.memoryStorage() });

// ============================================
// HELPER FUNCTIONS
// ============================================

function parseTimestamp(timestamp) {
    if (!timestamp || timestamp.length !== 14) return new Date().toISOString();
    try {
        const year = parseInt(timestamp.substring(0, 4));
        const month = parseInt(timestamp.substring(4, 6)) - 1;
        const day = parseInt(timestamp.substring(6, 8));
        const hour = parseInt(timestamp.substring(8, 10));
        const minute = parseInt(timestamp.substring(10, 12));
        const second = parseInt(timestamp.substring(12, 14));
        return new Date(year, month, day, hour, minute, second).toISOString();
    } catch (e) {
        return new Date().toISOString();
    }
}

// ============================================
// DEVICE HTTP API ENDPOINTS (Device → Cloud)
// ============================================

// 4.1 REALTIME ATTENDANCE PUSH
app.post('/biometric/realtime-glog', async (req, res) => {
    const { dev_id, token_id } = req.headers;
    const { user_id, verify_mode, io_mode, io_time, temperature, mask } = req.body;
    
    console.log(`📥 Attendance from device ${dev_id}: User ${user_id} at ${io_time}`);
    
    try {
        const db = database.getDb();
        const timestamp = parseTimestamp(io_time);
        
        const student = await db.get(
            `SELECT student_id, name, class_name FROM students WHERE student_id = ? OR device_user_id = ?`,
            [user_id, parseInt(user_id) || 0]
        );
        
        await db.run(
            `INSERT INTO attendance_logs 
             (student_id, student_name, class_name, device_id, verify_mode, io_mode, temperature, mask, timestamp, synced)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
            [
                user_id,
                student?.name || 'Unknown',
                student?.class_name || 'Unknown',
                dev_id || 'TCP-Bridge',
                verify_mode?.[0] || 'FP',
                io_mode || 0,
                temperature || null,
                mask ? 1 : 0,
                timestamp
            ]
        );
        
        res.json({ response_code: "OK", message: "Attendance received" });
    } catch (error) {
        console.error('Attendance error:', error);
        res.status(400).json({ response_code: "ERROR", message: error.message });
    }
});

// 4.2 REALTIME ENROLLMENT PUSH
app.post('/biometric/realtime-enroll', async (req, res) => {
    const { dev_id } = req.headers;
    const { user_id, name, enroll_type, card_number } = req.body;
    
    console.log(`📝 Enrollment from ${dev_id}: User ${user_id} - ${enroll_type}`);
    
    try {
        const db = database.getDb();
        
        await db.run(
            `INSERT INTO students 
             (student_id, name, card_number, has_fingerprint, has_face, enabled, device_user_id)
             VALUES (?, ?, ?, ?, ?, 1, ?)
             ON CONFLICT(student_id) DO UPDATE SET
               name = excluded.name,
               card_number = COALESCE(excluded.card_number, card_number),
               has_fingerprint = has_fingerprint OR ?,
               has_face = has_face OR ?,
               device_user_id = COALESCE(device_user_id, ?),
               updated_at = CURRENT_TIMESTAMP`,
            [
                user_id, name, card_number,
                enroll_type === 'fingerprint' ? 1 : 0,
                enroll_type === 'face' ? 1 : 0,
                parseInt(user_id) || 0,
                enroll_type === 'fingerprint' ? 1 : 0,
                enroll_type === 'face' ? 1 : 0,
                parseInt(user_id) || 0
            ]
        );
        
        res.json({ response_code: "OK" });
    } catch (error) {
        console.error('Enrollment error:', error);
        res.status(400).json({ response_code: "ERROR", message: error.message });
    }
});

// 4.3 DEVICE STATUS PUSH
app.post('/biometric/device-status', async (req, res) => {
    const { device_id, firmware, ip, online, storage, timestamp } = req.body;
    
    console.log(`📊 Device Status: ${device_id} - ${online ? 'ONLINE' : 'OFFLINE'}`);
    
    try {
        const db = database.getDb();
        
        await db.run(
            `INSERT INTO devices 
             (id, name, ip_address, firmware, status, last_seen, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(id) DO UPDATE SET
               ip_address = excluded.ip_address,
               firmware = excluded.firmware,
               status = excluded.status,
               last_seen = excluded.last_seen,
               updated_at = CURRENT_TIMESTAMP`,
            [device_id, device_id, ip, firmware, online ? 'online' : 'offline', timestamp || new Date().toISOString()]
        );
        
        res.json({ response_code: "OK" });
    } catch (error) {
        console.error('Device status error:', error);
        res.status(400).json({ response_code: "ERROR", message: error.message });
    }
});

// 5.1 RECEIVE COMMAND (Device polls for commands)
app.post('/biometric/receive-command', async (req, res) => {
    const { dev_id, token_id } = req.headers;
    
    try {
        const db = database.getDb();
        
        const command = await db.get(
            `SELECT id, cmd_code, payload FROM command_queue 
             WHERE device_id = ? AND status = 'pending' 
             ORDER BY created_at LIMIT 1`,
            [dev_id]
        );
        
        if (!command) {
            return res.json({ response_code: "NO_CMD" });
        }
        
        await db.run(
            `UPDATE command_queue SET status = 'processing', processed_at = ? WHERE id = ?`,
            [new Date().toISOString(), command.id]
        );
        
        const body = typeof command.payload === 'string' ? JSON.parse(command.payload) : command.payload;
        
        res.json({
            response_code: "OK",
            cmd_id: command.id,
            cmd_code: command.cmd_code,
            body: body
        });
    } catch (error) {
        console.error('Receive command error:', error);
        res.status(400).json({ response_code: "ERROR", message: error.message });
    }
});

// 4.4 COMMAND EXECUTION RESULT
app.post('/biometric/cmd-result', async (req, res) => {
    const { cmd_id, cmd_code, result, message } = req.body;
    
    console.log(`✓ Command ${cmd_id} completed: ${result ? 'SUCCESS' : 'FAILED'}`);
    
    try {
        const db = database.getDb();
        
        await db.run(
            `UPDATE command_queue 
             SET status = ?, result = ?, updated_at = CURRENT_TIMESTAMP 
             WHERE id = ?`,
            [result ? 'completed' : 'failed', message, cmd_id]
        );
        
        res.json({ response_code: "OK" });
    } catch (error) {
        console.error('Command result error:', error);
        res.status(400).json({ response_code: "ERROR", message: error.message });
    }
});

// ============================================
// CLOUD MANAGEMENT APIs (Dashboard → Cloud)
// ============================================

// Create command
app.post('/commands', async (req, res) => {
    const { device_id, cmd_code, payload } = req.body;
    
    if (!device_id || !cmd_code) {
        return res.status(400).json({ success: false, error: 'device_id and cmd_code are required' });
    }
    
    try {
        const db = database.getDb();
        
        const result = await db.run(
            `INSERT INTO command_queue (device_id, cmd_code, payload, status, created_at)
             VALUES (?, ?, ?, 'pending', CURRENT_TIMESTAMP)`,
            [device_id, cmd_code, JSON.stringify(payload || {})]
        );
        
        res.json({ success: true, cmd_id: result.lastID });
    } catch (error) {
        console.error('Create command error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Get devices list
app.get('/devices', async (req, res) => {
    try {
        const db = database.getDb();
        
        const devices = await db.all(`
            SELECT id as device_id, name, ip_address, firmware, status, last_seen, created_at
            FROM devices ORDER BY last_seen DESC
        `);
        
        res.json({ success: true, count: devices.length, devices });
    } catch (error) {
        console.error('Get devices error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Get users list
app.get('/users', async (req, res) => {
    try {
        const db = database.getDb();
        
        const users = await db.all(`
            SELECT student_id as user_id, name, card_number, has_fingerprint, has_face, has_card, has_password, enabled
            FROM students WHERE enabled = 1 ORDER BY name ASC
        `);
        
        res.json({ success: true, count: users.length, users });
    } catch (error) {
        console.error('Get users error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// WEB DASHBOARD API ENDPOINTS
// ============================================

app.post('/api/devices/connect', async (req, res) => {
    const { ipAddress, port, license, deviceId, location } = req.body;
    try {
        const result = await deviceController.connectDevice(ipAddress, port || 5005, license || 1261);
        if (result.success) {
            await deviceController.saveDevice({ deviceId, ipAddress, port, location, status: 'online' });
        }
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/devices/disconnect', async (req, res) => {
    const result = await deviceController.disconnectDevice();
    res.json(result);
});

app.get('/api/devices/status', async (req, res) => {
    const status = await deviceController.refreshBridgeStatus();
    res.json(status);
});

app.get('/api/devices/bridge-health', async (req, res) => {
    const health = await deviceController.bridgeHealth();
    res.json(health);
});

app.get('/api/devices', async (req, res) => {
    const devices = await deviceController.getAllDevices();
    res.json({ success: true, devices });
});

app.post('/api/devices/sync-time', async (req, res) => {
    try {
        const result = await deviceController.syncDeviceTime();
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/devices/time', async (req, res) => {
    try {
        const result = await deviceController.getDeviceTime();
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/devices/device-status', async (req, res) => {
    try {
        const result = await deviceController.getDeviceStats();
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/devices/reboot', async (req, res) => {
    try {
        const result = await deviceController.rebootDevice();
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/devices/poweroff', async (req, res) => {
    try {
        const result = await deviceController.powerOffDevice();
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/devices/clear-all', async (req, res) => {
    try {
        const result = await deviceController.clearAllData();
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Student Management
app.get('/api/students', async (req, res) => {
    const { class: className, country } = req.query;
    const students = await userController.getAllStudents(className, country);
    res.json({ success: true, students, count: students.length });
});

app.post('/api/students', async (req, res) => {
    const { studentId, name, country, className, section, parentPhone, cardNumber, email, dateOfBirth } = req.body;
    try {
        const result = await userController.addStudent({
            studentId, name, country, className, section, parentPhone, cardNumber, email, dateOfBirth
        });
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.put('/api/students/:studentId', async (req, res) => {
    try {
        const result = await userController.updateStudent(req.params.studentId, req.body);
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.delete('/api/students/:studentId', async (req, res) => {
    try {
        const result = await userController.deleteStudent(req.params.studentId);
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Bulk operations
app.post('/api/students/import', upload.single('file'), async (req, res) => {
    try {
        if (!req.file?.buffer) {
            return res.status(400).json({ success: false, error: 'Excel file is required' });
        }

        const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const data = XLSX.utils.sheet_to_json(sheet);
        
        const result = await userController.importStudents(data);
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/students/export', async (req, res) => {
    try {
        const students = await userController.getAllStudents();
        const worksheet = XLSX.utils.json_to_sheet(students);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Students');
        
        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=students.xlsx');
        res.send(buffer);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Device User Sync
app.post('/api/device/push-students', async (req, res) => {
    const { studentIds, class: className } = req.body;
    try {
        const result = await deviceController.pushStudentsToDevice(studentIds, className);
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/device/pull-users', async (req, res) => {
    try {
        const users = await deviceController.pullUsersFromDevice();
        res.json({ success: true, users, count: users.length });
    } catch (error) {
        const status = error.notConnected ? 503 : 500;
        res.status(status).json({ success: false, error: error.message });
    }
});

app.post('/api/device/delete-user/:userId', async (req, res) => {
    try {
        const result = await deviceController.deleteDeviceUser(req.params.userId);
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Attendance Management
app.get('/api/attendance/logs', async (req, res) => {
    const { device_id, user_id, class: className, from_date, to_date, method, limit } = req.query;
    try {
        const logs = await attendanceController.getLogs({
            deviceId: device_id,
            userId: user_id,
            className,
            fromDate: from_date,
            toDate: to_date,
            method,
            limit: limit ? parseInt(limit) : 100
        });
        res.json({ success: true, logs, count: logs.length });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/attendance/pull', async (req, res) => {
    try {
        const readMarkValue = req.body?.readMark ?? 1;
        const readMark = Number.parseInt(readMarkValue, 10);

        if (!Number.isInteger(readMark) || readMark < 1) {
            return res.status(400).json({ success: false, error: 'readMark must be a positive integer' });
        }

        const result = await attendanceController.pullLogsFromDevice(readMark);
        res.json(result);
    } catch (error) {
        const status = error.statusCode || error.response?.status || 500;
        res.status(status).json({ success: false, error: error.message });
    }
});

app.post('/api/attendance/clear', async (req, res) => {
    try {
        const result = await attendanceController.clearDeviceLogs();
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Session Management
app.post('/api/sessions/start', async (req, res) => {
    const { name, startTime, endTime, allowedClasses } = req.body;
    try {
        const session = await sessionController.startSession({ name, startTime, endTime, allowedClasses });
        res.json({ success: true, session });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/sessions/end/:sessionId', async (req, res) => {
    try {
        const result = await sessionController.endSession(req.params.sessionId);
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/sessions', async (req, res) => {
    const sessions = await sessionController.getAllSessions();
    res.json({ success: true, sessions });
});

app.get('/api/sessions/active', async (req, res) => {
    const session = await sessionController.getActiveSession();
    res.json({ success: true, session });
});

app.get('/api/reports/history', async (req, res) => {
    try {
        const [sessions, recentLogs] = await Promise.all([
            sessionController.getAllSessions(),
            attendanceController.getRecentLogs(50),
        ]);
        res.json({ success: true, sessions, recentLogs });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Reports
app.get('/api/reports/attendance', async (req, res) => {
    const { from_date, to_date, class: className, format = 'json' } = req.query;
    try {
        const report = await attendanceController.generateReport({ fromDate: from_date, toDate: to_date, className });
        
        if (format === 'excel') {
            const worksheet = XLSX.utils.json_to_sheet(report);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, 'Attendance Report');
            const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', 'attachment; filename=attendance-report.xlsx');
            return res.send(buffer);
        }
        
        res.json({ success: true, report });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Dashboard Stats
app.get('/api/dashboard/stats', async (req, res) => {
    try {
        const stats = await attendanceController.getDashboardStats();
        const recent = await attendanceController.getRecentLogs(10);
        res.json({ success: true, stats, recent });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Classes
app.get('/api/classes', async (req, res) => {
    const classes = await userController.getAllClasses();
    res.json({ success: true, classes });
});

// Countries
app.get('/api/countries', (req, res) => {
    const countries = [
        { code: 'RW', name: 'Rwanda', prefix: 'RW' },
        { code: 'UG', name: 'Uganda', prefix: 'UG' },
        { code: 'KE', name: 'Kenya', prefix: 'KE' },
        { code: 'TZ', name: 'Tanzania', prefix: 'TZ' },
        { code: 'BI', name: 'Burundi', prefix: 'BI' },
        { code: 'CD', name: 'DR Congo', prefix: 'CD' },
        { code: 'SS', name: 'South Sudan', prefix: 'SS' },
        { code: 'ET', name: 'Ethiopia', prefix: 'ET' },
        { code: 'NG', name: 'Nigeria', prefix: 'NG' },
        { code: 'GH', name: 'Ghana', prefix: 'GH' },
        { code: 'ZA', name: 'South Africa', prefix: 'ZA' },
        { code: 'EG', name: 'Egypt', prefix: 'EG' }
    ];
    res.json({ success: true, countries });
});

app.get('/api/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        timestamp: new Date().toISOString(),
        connected: deviceController.isConnected()
    });
});