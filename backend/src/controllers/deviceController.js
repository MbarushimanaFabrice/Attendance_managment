'use strict';
const axios = require('axios');
const db = require('../models/database').getDb;

const BRIDGE_URL = process.env.TCP_BRIDGE_URL || 'http://localhost:5001';

const bridge = axios.create({
    baseURL: BRIDGE_URL,
    timeout: 35000,
    retry: 3,
    retryDelay: 1000,
});

let cachedStatus = { connected: false, deviceIp: '', devicePort: 0, via: 'tcp-bridge' };

function bridgeError(err) {
    return err?.response?.data?.error || err?.message || 'TCP bridge unavailable';
}

function numericDeviceUserId(value) {
    return parseInt(String(value || '').replace(/\D/g, ''), 10) || 0;
}

// Add retry interceptor
bridge.interceptors.response.use(
    (response) => response,
    async (error) => {
        const { config, response } = error;
        if (!config || !config.retry) return Promise.reject(error);
        
        config.retryCount = config.retryCount || 0;
        
        if (config.retryCount >= config.retry) {
            return Promise.reject(error);
        }
        
        config.retryCount += 1;
        
        const delay = config.retryDelay || 1000;
        await new Promise(resolve => setTimeout(resolve, delay));
        
        return bridge(config);
    }
);

async function bridgeHealth() {
    try {
        const res = await bridge.get('/api/health');
        return { success: true, ...res.data };
    } catch (err) {
        return { success: false, connected: false, error: bridgeError(err) };
    }
}

async function refreshBridgeStatus() {
    try {
        const res = await bridge.get('/api/status');
        cachedStatus = {
            connected: Boolean(res.data.connected),
            deviceIp: res.data.deviceIp || '',
            devicePort: res.data.devicePort || 0,
            via: 'tcp-bridge',
        };
    } catch (err) {
        cachedStatus = { ...cachedStatus, connected: false, error: bridgeError(err) };
    }
    return cachedStatus;
}

function getConnectionStatus() { return cachedStatus; }
function isConnected() { return Boolean(cachedStatus.connected); }

async function connectDevice(ip, port, license = 1261) {
    if (!ip) return { success: false, error: 'Device IP address is required' };
    try {
        const res = await bridge.post('/api/connect', {
            ipAddress: ip,
            port: parseInt(port, 10) || 5005,
            license: parseInt(license, 10) || 1261,
        });
        cachedStatus = {
            connected: Boolean(res.data.success),
            deviceIp: ip,
            devicePort: parseInt(port, 10) || 5005,
            via: 'tcp-bridge',
        };
        return { ...res.data, ...cachedStatus };
    } catch (err) {
        cachedStatus = { connected: false, deviceIp: ip, devicePort: port, via: 'tcp-bridge', error: bridgeError(err) };
        return { success: false, error: cachedStatus.error, ...cachedStatus };
    }
}

async function disconnectDevice() {
    try {
        const res = await bridge.post('/api/disconnect');
        cachedStatus = { connected: false, deviceIp: '', devicePort: 0, via: 'tcp-bridge' };
        return res.data;
    } catch (err) {
        cachedStatus.connected = false;
        return { success: false, error: bridgeError(err) };
    }
}

async function syncDeviceTime() {
    const res = await bridge.post('/api/sync-time');
    return res.data;
}

async function getDeviceTime() {
    const res = await bridge.get('/api/device-time');
    return res.data;
}

async function getDeviceStats() {
    const res = await bridge.get('/api/device-status');
    return res.data;
}

async function rebootDevice() {
    return { success: false, error: 'Reboot not supported by TCP bridge. Use power off.' };
}

async function powerOffDevice() {
    const res = await bridge.post('/api/poweroff');
    return res.data;
}

async function clearAllData() {
    const res = await bridge.post('/api/clear-all');
    return res.data;
}

async function clearDeviceLogs() {
    const res = await bridge.delete('/api/logs');
    return res.data;
}

async function saveDevice(deviceData) {
    const dbInst = db();
    if (!dbInst) return;
    await dbInst.run(
        `INSERT OR REPLACE INTO devices (id, name, ip_address, port, location, status, last_seen, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [
            deviceData.deviceId || deviceData.ipAddress,
            deviceData.name || 'FK Device',
            deviceData.ipAddress,
            deviceData.port,
            deviceData.location || 'Main Gate',
            deviceData.status || 'online',
            new Date().toISOString(),
        ],
    );
}

async function getAllDevices() {
    const dbInst = db();
    if (!dbInst) return [];
    return dbInst.all('SELECT * FROM devices ORDER BY last_seen DESC');
}

async function updateDeviceStatus(deviceData) {
    const dbInst = db();
    if (!dbInst) return;
    await dbInst.run(
        `INSERT OR REPLACE INTO devices (id, name, ip_address, firmware, status, last_seen, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [
            deviceData.deviceId,
            deviceData.deviceId,
            deviceData.ip,
            deviceData.firmware,
            deviceData.online ? 'online' : 'offline',
            deviceData.timestamp || new Date().toISOString(),
        ],
    );
}

async function pushStudentsToDevice(studentIds, className) {
    await refreshBridgeStatus();
    if (!cachedStatus.connected) {
        return { success: false, error: cachedStatus.error || 'Device not connected' };
    }

    const dbInst = db();
    if (!dbInst) return { success: false, error: 'Database not available' };

    let students = [];
    if (studentIds && studentIds.length) {
        const placeholders = studentIds.map(() => '?').join(',');
        students = await dbInst.all(
            `SELECT * FROM students WHERE student_id IN (${placeholders}) AND enabled = 1`,
            studentIds,
        );
    } else if (className) {
        students = await dbInst.all(
            'SELECT * FROM students WHERE class_name = ? AND enabled = 1',
            [className],
        );
    } else {
        students = await dbInst.all('SELECT * FROM students WHERE enabled = 1');
    }

    let pushed = 0;
    const failures = [];
    const CONCURRENCY = 3;

    for (let i = 0; i < students.length; i += CONCURRENCY) {
        const batch = students.slice(i, i + CONCURRENCY);
        await Promise.all(batch.map(async (student) => {
            const userId = numericDeviceUserId(student.student_id);
            if (!userId) {
                failures.push({ studentId: student.student_id, error: 'No numeric device user ID' });
                return;
            }
            try {
                const res = await bridge.post('/api/users', { userId, name: student.name, privilege: 0 });
                if (res.data.success) {
                    pushed++;
                    await dbInst.run(
                        'UPDATE students SET device_user_id = ? WHERE student_id = ?',
                        [userId, student.student_id],
                    );
                } else {
                    failures.push({ studentId: student.student_id, error: res.data.error || 'Device rejected' });
                }
            } catch (err) {
                failures.push({ studentId: student.student_id, error: bridgeError(err) });
            }
        }));
    }

    return { success: failures.length === 0, pushed, total: students.length, failures };
}

async function pullUsersFromDevice() {
    await refreshBridgeStatus();
    if (!cachedStatus.connected) {
        const err = new Error(cachedStatus.error || 'Device not connected');
        err.notConnected = true;
        throw err;
    }

    const res = await bridge.get('/api/users');
    const users = (res.data.users || []).map((u) => ({
        userId: String(u.userId || u.id),
        name: u.name,
        privilege: u.privilege || 0,
        enabled: Boolean(u.enabled),
        hasFP: Boolean(u.hasFP),
        hasCard: Boolean(u.hasCard),
        hasPassword: Boolean(u.hasPassword),
        hasFace: Boolean(u.hasFace),
        biometricMethods: [
            u.hasFace ? 'Face Recognition' : null,
            u.hasFP ? 'Fingerprint' : null,
            u.hasCard ? 'RFID Card' : null,
            u.hasPassword ? 'Password/PIN' : null,
        ].filter(Boolean),
    }));

    const dbInst = db();
    if (dbInst) {
        for (const u of users) {
            await dbInst.run(
                `INSERT OR REPLACE INTO device_users
                   (device_user_id, name, privilege, enabled, biometric_methods, synced_at)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [u.userId, u.name, u.privilege, u.enabled ? 1 : 0,
                    JSON.stringify(u.biometricMethods), new Date().toISOString()],
            );
        }
    }
    return users;
}

async function pullLogsFromDevice(readMark = 1) {
    await refreshBridgeStatus();
    if (!cachedStatus.connected) throw new Error(cachedStatus.error || 'Device not connected');

    const res = await bridge.get('/api/logs', { params: { readMark } });
    const logs = res.data?.logs;

    if (!Array.isArray(logs)) {
        const keys = res.data && typeof res.data === 'object' ? Object.keys(res.data).join(', ') || 'none' : typeof res.data;
        throw new Error(`Bridge returned an invalid logs payload (${keys})`);
    }

    return logs.map((log) => ({
        userId: String(log.userId),
        timestamp: log.timestamp,
        verifyMode: log.method || log.verifyMode,
        ioMode: log.inOutMode,
        type: log.type,
    }));
}

async function deleteDeviceUser(userId) {
    await refreshBridgeStatus();
    if (!cachedStatus.connected) return { success: false, error: 'Device not connected' };
    const res = await bridge.delete(`/api/users/${encodeURIComponent(userId)}`);
    return res.data;
}

module.exports = {
    bridgeHealth,
    refreshBridgeStatus,
    connectDevice,
    disconnectDevice,
    getConnectionStatus,
    isConnected,
    syncDeviceTime,
    getDeviceTime,
    rebootDevice,
    powerOffDevice,
    getDeviceStats,
    clearAllData,
    clearDeviceLogs,
    saveDevice,
    getAllDevices,
    updateDeviceStatus,
    pushStudentsToDevice,
    pullUsersFromDevice,
    pullLogsFromDevice,
    deleteDeviceUser,
};