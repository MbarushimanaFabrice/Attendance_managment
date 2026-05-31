'use strict';
const express = require('express');
const cors = require('cors');
const net = require('net');
require('dotenv').config();

const BRIDGE_NAME = 'tcp-bridge';
const BRIDGE_VERSION = '4.0.0';
const BRIDGE_PORT = parseInt(process.env.PORT || process.env.BRIDGE_PORT || '5001', 10);
const DEFAULT_DEVICE_PORT = parseInt(process.env.DEFAULT_DEVICE_PORT || '5005', 10);
const DEFAULT_DEVICE_LICENSE = parseInt(process.env.DEVICE_LICENSE || '1261', 10);
const DEFAULT_COMMAND_TIMEOUT = parseInt(process.env.COMMAND_TIMEOUT_MS || '10000', 10);
const DEFAULT_IDLE_TIMEOUT = parseInt(process.env.IDLE_TIMEOUT_MS || '250', 10);
const LOG_IDLE_TIMEOUT = parseInt(process.env.LOG_IDLE_TIMEOUT_MS || '1500', 10);
const LOG_COMMAND_TIMEOUT = parseInt(process.env.LOG_COMMAND_TIMEOUT_MS || '60000', 10);
const MAX_RESPONSE_BYTES = parseInt(process.env.MAX_RESPONSE_BYTES || String(4 * 1024 * 1024), 10);
const DEBUG_TCP = /^1|true|yes$/i.test(String(process.env.DEBUG_TCP || ''));

function toInt(value, fallback) {
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function bridgeError(err) {
    return err?.response?.data?.error || err?.message || 'TCP bridge unavailable';
}

function traceTcp(message, details = '') {
    if (!DEBUG_TCP) return;
    if (details) {
        console.log(`[tcp] ${message}: ${details}`);
        return;
    }
    console.log(`[tcp] ${message}`);
}

const app = express();
app.use(cors());
app.use(express.json());

// ============================================
// CONNECTION STATE
// ============================================
let deviceSocket = null;
let deviceConnected = false;
let currentDeviceIp = '';
let currentDevicePort = 0;
let commandInFlight = false;
let commandQueue = Promise.resolve();
let pendingCommands = new Map();
let nextCommandId = 1;

// ============================================
// TCP HELPERS
// ============================================

function destroySocket() {
    if (deviceSocket) {
        deviceSocket.removeAllListeners();
        deviceSocket.destroy();
        deviceSocket = null;
    }
    deviceConnected = false;
    currentDeviceIp = '';
    currentDevicePort = 0;
}

function sendTcpCommand(command, timeoutOrOptions = DEFAULT_COMMAND_TIMEOUT, options = {}) {
    let timeout = 10000;
    let opts = {};

    if (typeof timeoutOrOptions === 'number') {
        timeout = timeoutOrOptions;
        opts = options || {};
    } else {
        opts = timeoutOrOptions || {};
        timeout = opts.timeout ?? 10000;
    }

    const responseMode = opts.responseMode || 'fixed';
    const expectedBytes = opts.expectedBytes;
    const idleTimeout = opts.idleTimeout ?? DEFAULT_IDLE_TIMEOUT;
    const maxBuffer = opts.maxBuffer ?? MAX_RESPONSE_BYTES;

    const execute = () => new Promise((resolve, reject) => {
        if (!deviceSocket || !deviceConnected || deviceSocket.destroyed) {
            return reject(new Error('Device not connected'));
        }

        if (commandInFlight) {
            return reject(new Error('Another command is already in flight'));
        }

        commandInFlight = true;
        let settled = false;
        let response = Buffer.alloc(0);
        let idleTimer = null;

        const settle = (fn, value) => {
            if (settled) return;
            settled = true;
            commandInFlight = false;
            clearTimeout(timer);
            if (idleTimer) clearTimeout(idleTimer);
            if (deviceSocket) {
                deviceSocket.removeListener('data', onData);
                deviceSocket.removeListener('error', onError);
                deviceSocket.removeListener('close', onClose);
            }
            fn(value);
        };

        const resolveFixedResponse = (buffer, size) => {
            if (buffer.length >= size + 4) {
                const len = buffer.readUInt32LE(0);
                if (len === size) return buffer.slice(4, 4 + size);
            }
            if (buffer.length >= size) return buffer.slice(0, size);
            return null;
        };

        const resetIdleTimer = () => {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => settle(resolve, response), idleTimeout);
        };

        const timer = setTimeout(() => {
            settle(reject, new Error(`Command timeout after ${timeout}ms`));
        }, timeout);

        const onData = (chunk) => {
            try {
                response = Buffer.concat([response, chunk]);
                traceTcp('rx', `chunk=${chunk.length} total=${response.length}`);
                if (response.length > maxBuffer) {
                    return settle(reject, new Error(`Response too large (> ${maxBuffer} bytes)`));
                }

                if (responseMode === 'fixed') {
                    if (!expectedBytes || expectedBytes < 1) {
                        return settle(reject, new Error('expectedBytes is required for fixed responses'));
                    }
                    const fixed = resolveFixedResponse(response, expectedBytes);
                    if (fixed) return settle(resolve, fixed);
                } else if (responseMode === 'idle') {
                    resetIdleTimer();
                } else {
                    return settle(reject, new Error(`Unsupported response mode: ${responseMode}`));
                }
            } catch (err) {
                settle(reject, new Error(`Response parse error: ${err.message}`));
            }
        };

        const onError = (err) => {
            deviceConnected = false;
            settle(reject, new Error(`Socket error: ${err.message}`));
        };

        const onClose = () => {
            deviceConnected = false;
            settle(reject, new Error('Socket closed during command'));
        };

        deviceSocket.on('data', onData);
        deviceSocket.once('error', onError);
        deviceSocket.once('close', onClose);

        try {
            traceTcp('tx', `${command.toString('hex')} (${command.length} bytes)`);
            deviceSocket.write(command);
        } catch (writeErr) {
            settle(reject, new Error(`Socket write failed: ${writeErr.message}`));
        }
    });

    const queued = commandQueue.then(execute, execute);
    commandQueue = queued.catch(() => {});
    return queued;
}

// ============================================
// DEVICE CONNECTION
// ============================================

async function connectToDevice(ip, port = DEFAULT_DEVICE_PORT, license = DEFAULT_DEVICE_LICENSE) {
    return new Promise((resolve, reject) => {
        destroySocket();
        const sock = new net.Socket();
        sock.setKeepAlive(true, 5000);
        sock.setTimeout(8000);

        let settled = false;
        const finish = (ok, val) => {
            if (settled) return;
            settled = true;
            sock.removeAllListeners();
            if (ok) {
                deviceSocket = sock;
                deviceConnected = true;
                currentDeviceIp = ip;
                currentDevicePort = port;
                sock.on('close', () => {
                    console.log('Device socket closed');
                    deviceConnected = false;
                });
                sock.on('error', (err) => {
                    console.error('Device socket error:', err.message);
                    deviceConnected = false;
                });
                resolve(val);
            } else {
                sock.destroy();
                reject(val);
            }
        };

        sock.once('connect', () => {
            console.log(`✅ Connected to ${ip}:${port}`);
            finish(true, { success: true, handle: 1, message: `Connected to ${ip}:${port}` });
        });

        sock.once('error', (err) => {
            finish(false, { success: false, error: err.message, code: -2 });
        });

        sock.once('timeout', () => {
            finish(false, { success: false, error: 'Connection timeout', code: -2 });
        });

        sock.connect(port, ip);
    });
}

function disconnectDevice() {
    destroySocket();
    return { success: true };
}

// ============================================
// DEVICE COMMANDS
// ============================================

function requiresConnection() {
    if (!deviceSocket || !deviceConnected || deviceSocket.destroyed) {
        const err = new Error('Device not connected');
        err.notConnected = true;
        throw err;
    }
}

function readNullTerminatedString(buffer, offset, context = '') {
    if (offset >= buffer.length) {
        throw new Error(`readNullString: offset ${offset} past buffer end (${buffer.length}) ${context}`);
    }
    const end = buffer.indexOf(0, offset);
    if (end === -1) {
        throw new Error(`readNullString: missing null terminator at offset ${offset} ${context}`);
    }
    return { text: buffer.toString('utf8', offset, end), nextOffset: end + 1 };
}

async function getDeviceTime() {
    requiresConnection();
    const cmd = Buffer.from([0x51, 0x00, 0x00, 0x00]);
    const r = await sendTcpCommand(cmd, { timeout: 5000, responseMode: 'fixed', expectedBytes: 7 });
    if (r.length < 7) throw new Error('Invalid time response');
    return {
        year: r.readUInt16LE(0),
        month: r[2],
        day: r[3],
        hour: r[4],
        minute: r[5],
        second: r[6],
        isoString: new Date(r.readUInt16LE(0), r[2] - 1, r[3], r[4], r[5], r[6]).toISOString(),
    };
}

async function setDeviceTime(date = new Date()) {
    requiresConnection();
    const cmd = Buffer.alloc(8);
    cmd[0] = 0x52;
    cmd.writeUInt16LE(date.getFullYear(), 1);
    cmd[3] = date.getMonth() + 1;
    cmd[4] = date.getDate();
    cmd[5] = date.getHours();
    cmd[6] = date.getMinutes();
    cmd[7] = date.getSeconds();
    const r = await sendTcpCommand(cmd, { timeout: 5000, responseMode: 'fixed', expectedBytes: 1 });
    return r.length > 0 && r[0] === 0x01;
}

async function getAllUsers() {
    requiresConnection();
    const cmd = Buffer.from([0x1A, 0x00, 0x00, 0x00, 0x00]);
    const response = await sendTcpCommand(cmd, { timeout: 15000, responseMode: 'idle', idleTimeout: DEFAULT_IDLE_TIMEOUT });
    if (!response || response.length === 0) return [];

    const parseUsers = (buffer) => {
        const users = [];
        let offset = 0;
        while (offset < buffer.length) {
            try {
                if (offset + 4 > buffer.length) break;
                const userId = buffer.readUInt32LE(offset);
                offset += 4;

                const parsed = readNullTerminatedString(buffer, offset, `user=${userId}`);
                const name = parsed.text;
                offset = parsed.nextOffset;

                if (offset + 3 > buffer.length) break;
                const backupNumber = buffer[offset++];
                const privilege = buffer[offset++];
                const enabled = buffer[offset++];

                users.push({
                    id: String(userId),
                    name: name || `User ${userId}`,
                    privilege,
                    enabled: enabled === 1,
                    hasFP: backupNumber >= 0 && backupNumber <= 9,
                    hasCard: backupNumber === 11,
                    hasPassword: backupNumber === 10,
                    hasFace: backupNumber === 12,
                });
            } catch (err) {
                console.warn(`[bridge] Skipping malformed user record: ${err.message}`);
                break;
            }
        }
        return users;
    };

    try {
        return parseUsers(response);
    } catch (err) {
        if (response.length > 4) {
            return parseUsers(response.slice(4));
        }
        throw err;
    }
}

async function addUser(userId, name, privilege = 0) {
    requiresConnection();
    const cmd = Buffer.alloc(64);
    cmd[0] = 0x1B;
    cmd.writeUInt32LE(parseInt(userId, 10) || 0, 1);
    const nameBuf = Buffer.from(String(name).slice(0, 30), 'utf8');
    nameBuf.copy(cmd, 5);
    cmd[5 + nameBuf.length] = 0;
    cmd[37] = privilege;
    cmd[38] = 1;
    const r = await sendTcpCommand(cmd, { timeout: 10000, responseMode: 'fixed', expectedBytes: 1 });
    return r.length > 0 && r[0] === 0x01;
}

async function deleteUser(userId) {
    requiresConnection();
    const cmd = Buffer.alloc(5);
    cmd[0] = 0x1C;
    cmd.writeUInt32LE(parseInt(userId, 10) || 0, 1);
    const r = await sendTcpCommand(cmd, { timeout: 10000, responseMode: 'fixed', expectedBytes: 1 });
    return r.length > 0 && r[0] === 0x01;
}

async function getAttendanceLogs(readMark = 1) {
    requiresConnection();
    const cmd = Buffer.from([0x30, readMark & 0xff, 0x00, 0x00]);
    const response = await sendTcpCommand(cmd, {
        timeout: LOG_COMMAND_TIMEOUT,
        responseMode: 'idle',
        idleTimeout: LOG_IDLE_TIMEOUT,
    });
    const logs = [];
    let offset = 0;
    const ENTRY_SIZE = 13;
    let payload = response;

    if (payload.length % ENTRY_SIZE !== 0 && payload.length >= 4 && (payload.length - 4) % ENTRY_SIZE === 0) {
        payload = payload.slice(4);
    }

    while (offset + ENTRY_SIZE <= payload.length) {
        const userId = payload.readUInt32LE(offset);
        const year = payload.readUInt16LE(offset + 4);
        const month = payload[offset + 6];
        const day = payload[offset + 7];
        const hour = payload[offset + 8];
        const minute = payload[offset + 9];
        const second = payload[offset + 10];
        const inOutMode = payload[offset + 11];
        const verifyMode = payload[offset + 12];
        offset += ENTRY_SIZE;

        if (year < 2000 || year > 2100) continue;

        const timestamp = new Date(year, month - 1, day, hour, minute, second);
        if (Number.isNaN(timestamp.getTime())) continue;

        logs.push({
            userId: String(userId),
            timestamp: timestamp.toISOString(),
            type: inOutMode === 1 ? 'Check In' : inOutMode === 2 ? 'Check Out' : 'Unknown',
            method: getMethodName(verifyMode),
            verifyMode,
            inOutMode,
        });
    }
    return logs;
}

async function clearLogs() {
    requiresConnection();
    const r = await sendTcpCommand(Buffer.from([0x31, 0x00, 0x00, 0x00]), { timeout: 10000, responseMode: 'fixed', expectedBytes: 1 });
    return r.length > 0 && r[0] === 0x01;
}

async function getDeviceStatus() {
    requiresConnection();
    const r = await sendTcpCommand(Buffer.from([0x40, 0x00, 0x00, 0x00]), { timeout: 10000, responseMode: 'fixed', expectedBytes: 20 });
    if (r.length < 20) throw new Error('Device status response too short');
    return {
        usersCount: r.readUInt32LE(0),
        fingerprintsCount: r.readUInt32LE(4),
        cardsCount: r.readUInt32LE(8),
        facesCount: r.readUInt32LE(12),
        logsCount: r.readUInt32LE(16),
    };
}

async function powerOff() {
    requiresConnection();
    const r = await sendTcpCommand(Buffer.from([0x50, 0x00, 0x00, 0x00]), { timeout: 10000, responseMode: 'fixed', expectedBytes: 1 });
    return r.length > 0 && r[0] === 0x01;
}

async function clearAllData() {
    requiresConnection();
    const r = await sendTcpCommand(Buffer.from([0x5A, 0x00, 0x00, 0x00]), { timeout: 15000, responseMode: 'fixed', expectedBytes: 1 });
    return r.length > 0 && r[0] === 0x01;
}

function getMethodName(mode) {
    const methods = {
        1: 'Fingerprint', 2: 'Password', 3: 'Card/RFID',
        20: 'Face Recognition', 30: 'Finger Vein', 40: 'Palm Vein',
    };
    return methods[mode] || `Mode ${mode}`;
}

// ============================================
// MIDDLEWARE
// ============================================

app.use((req, _res, next) => {
    console.log(`[bridge] ${req.method} ${req.path} connected=${deviceConnected}`);
    next();
});

const wrap = (fn) => (req, res) =>
    Promise.resolve(fn(req, res)).catch((err) => {
        console.error('[bridge] route error:', err.message);
        const message = String(err.message || '');
        const status = err.notConnected || /not connected|socket closed/i.test(message)
            ? 503
            : /timeout/i.test(message)
                ? 504
                : /parse|invalid|missing null terminator/i.test(message)
                    ? 502
                    : 500;
        res.status(status).json({ success: false, error: err.message });
    });

// ============================================
// ROUTES
// ============================================

function handleHealth(_req, res) {
    res.json({
        status: 'ok',
        connected: deviceConnected,
        deviceIp: currentDeviceIp,
        devicePort: currentDevicePort,
        platform: process.platform,
        nodeVersion: process.version,
        bridge: BRIDGE_NAME,
        version: BRIDGE_VERSION,
    });
}

function handleCapabilities(_req, res) {
    res.json({
        success: true,
        bridge: BRIDGE_NAME,
        version: BRIDGE_VERSION,
        platform: process.platform,
        supports: {
            connect: true,
            disconnect: true,
            pushUsers: true,
            pullUsers: true,
            pullLogs: true,
            clearLogs: true,
            getStatus: true,
            getDeviceTime: true,
            syncTime: true,
        },
        protocol: 'raw-tcp-device',
    });
}

function handleStatus(_req, res) {
    res.json({ connected: deviceConnected, deviceIp: currentDeviceIp, devicePort: currentDevicePort });
}

const handleConnect = wrap(async (req, res) => {
    const { ipAddress, ip, port = 5005, license = 1261 } = req.body;
    const deviceIp = ipAddress || ip;
    if (!deviceIp) return res.status(400).json({ success: false, error: 'IP address required' });
    const result = await connectToDevice(deviceIp, toInt(port, DEFAULT_DEVICE_PORT), toInt(license, DEFAULT_DEVICE_LICENSE));
    res.json(result);
});

const handleDisconnect = (_req, res) => {
    res.json(disconnectDevice());
};

const handleSyncTime = wrap(async (_req, res) => {
    const ok = await setDeviceTime();
    res.json({ success: ok, message: ok ? 'Time synced' : 'Sync failed' });
});

const handleDeviceTime = wrap(async (_req, res) => {
    const t = await getDeviceTime();
    res.json({ success: true, ...t });
});

const handleUsers = wrap(async (_req, res) => {
    const users = await getAllUsers();
    res.json({ success: true, users, count: users.length });
});

const handleAddUser = wrap(async (req, res) => {
    const { userId, name, privilege = 0 } = req.body;
    if (!userId || !name) return res.status(400).json({ success: false, error: 'userId and name required' });
    const ok = await addUser(userId, name, privilege);
    res.json({ success: ok, message: ok ? `User ${userId} added` : 'Failed to add user' });
});

const handleDeleteUser = wrap(async (req, res) => {
    const ok = await deleteUser(req.params.userId);
    res.json({ success: ok });
});

const handleLogs = wrap(async (req, res) => {
    const source = req.method === 'POST' ? (req.body || {}) : (req.query || {});
    const { limit, readMark = '1' } = source;
    const parsedReadMark = Number.parseInt(readMark, 10);
    const normalizedReadMark = Number.isInteger(parsedReadMark) ? parsedReadMark : 1;

    let logs = [];
    let primaryError = null;

    try {
        logs = await getAttendanceLogs(normalizedReadMark);
    } catch (err) {
        primaryError = err;
        if (normalizedReadMark !== 1) {
            throw err;
        }
        console.warn(`[bridge] GET_LOGS|1 failed (${err.message}), retrying with GET_LOGS|0`);
    }

    if (normalizedReadMark === 1 && (primaryError || logs.length === 0)) {
        const fallbackLogs = await getAttendanceLogs(0);
        if (fallbackLogs.length > 0 || !primaryError) {
            logs = fallbackLogs;
        } else {
            throw primaryError;
        }
    }

    if (limit) logs = logs.slice(0, parseInt(limit, 10));
    res.json({ success: true, logs, count: logs.length });
});

const handleClearLogs = wrap(async (_req, res) => {
    const ok = await clearLogs();
    res.json({ success: ok });
});

const handleDeviceStatus = wrap(async (_req, res) => {
    const status = await getDeviceStatus();
    res.json({ success: true, ...status });
});

const handlePowerOff = wrap(async (_req, res) => {
    const ok = await powerOff();
    res.json({ success: ok });
});

const handleClearAll = wrap(async (_req, res) => {
    const ok = await clearAllData();
    res.json({ success: ok });
});

app.get('/api/health', handleHealth);
app.get('/api/capabilities', handleCapabilities);
app.get('/api/status', handleStatus);
app.post('/api/connect', handleConnect);
app.post('/api/disconnect', handleDisconnect);
app.post('/api/sync-time', handleSyncTime);
app.get('/api/device-time', handleDeviceTime);
app.get('/api/users', handleUsers);
app.post('/api/users', handleAddUser);
app.delete('/api/users/:userId', handleDeleteUser);
app.get('/api/logs', handleLogs);
app.delete('/api/logs', handleClearLogs);
app.get('/api/device-status', handleDeviceStatus);
app.post('/api/poweroff', handlePowerOff);
app.post('/api/clear-all', handleClearAll);

app.post('/api/devices/connect', handleConnect);
app.post('/api/devices/disconnect', handleDisconnect);
app.get('/api/devices/status', handleStatus);
app.get('/api/devices/bridge-health', handleHealth);
app.get('/api/devices/device-status', handleDeviceStatus);
app.get('/api/devices/time', handleDeviceTime);
app.post('/api/devices/sync-time', handleSyncTime);
app.post('/api/devices/reboot', (_req, res) => res.json({ success: false, error: 'Reboot is not implemented in the Linux bridge' }));
app.post('/api/devices/poweroff', handlePowerOff);
app.post('/api/devices/clear-all', handleClearAll);
app.post('/api/device/push-students', (_req, res) => {
    res.status(501).json({
        success: false,
        error: 'Batch student push is handled by the backend. The bridge only accepts per-user device writes.',
    });
});
app.post('/api/device/pull-users', handleUsers);
app.post('/api/device/delete-user/:userId', handleDeleteUser);
app.post('/api/attendance/pull', handleLogs);
app.post('/api/attendance/clear', handleClearLogs);
app.get('/api/attendance/logs', handleLogs);

// ============================================
// START SERVER
// ============================================

app.listen(BRIDGE_PORT, () => {
    console.log(`
╔════════════════════════════════════════════════════════════════════╗
║                    FK TCP BRIDGE v4.0                              ║
║                    Running on http://localhost:${BRIDGE_PORT}      ║
╠════════════════════════════════════════════════════════════════════╣
║                                                                    ║
║  Endpoints:                                                        ║
║    POST /api/connect     - Connect to device                       ║
║    GET  /api/status      - Connection status                       ║
║    GET  /api/users       - Get all users                           ║
║    POST /api/users       - Add user                                ║
║    DELETE /api/users/:id - Delete user                             ║
║    GET  /api/logs        - Get attendance logs                     ║
║    DELETE /api/logs      - Clear logs                              ║
║    POST /api/sync-time   - Sync device time                        ║
║    GET  /api/device-time - Get device time                         ║
║    GET  /api/device-status - Device statistics                     ║
║    POST /api/poweroff    - Power off device                        ║
║    POST /api/clear-all   - Clear all data                          ║
║                                                                    ║
╚════════════════════════════════════════════════════════════════════╝
    `);
    console.log(`[bridge] log timeouts: idle=${LOG_IDLE_TIMEOUT}ms command=${LOG_COMMAND_TIMEOUT}ms debug=${DEBUG_TCP ? 'on' : 'off'}`);
});