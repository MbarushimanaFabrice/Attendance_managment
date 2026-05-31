const { v4: uuidv4 } = require('uuid');
const db = require('../models/database').getDb;

async function startSession(sessionData) {
    const dbInstance = db();
    if (!dbInstance) return null;
    
    const sessionId = uuidv4();
    await dbInstance.run(
        `INSERT INTO sessions (id, name, start_time, end_time, allowed_classes, status)
         VALUES (?, ?, ?, ?, ?, 'active')`,
        [sessionId, sessionData.name, sessionData.startTime || new Date().toISOString(),
         sessionData.endTime, JSON.stringify(sessionData.allowedClasses || [])]
    );
    
    return { id: sessionId, ...sessionData };
}

async function endSession(sessionId) {
    const dbInstance = db();
    if (!dbInstance) return { success: false };
    
    await dbInstance.run(
        'UPDATE sessions SET end_time = ?, status = "ended" WHERE id = ?',
        [new Date().toISOString(), sessionId]
    );
    
    return { success: true };
}

async function getAllSessions() {
    const dbInstance = db();
    if (!dbInstance) return [];
    
    return await dbInstance.all('SELECT * FROM sessions ORDER BY created_at DESC');
}

async function getActiveSession() {
    const dbInstance = db();
    if (!dbInstance) return null;
    
    return await dbInstance.get(
        "SELECT * FROM sessions WHERE status = 'active' AND (end_time IS NULL OR datetime(end_time) > datetime('now'))"
    );
}

async function getPendingCommand(deviceId) {
    const dbInstance = db();
    if (!dbInstance) return null;
    
    const command = await dbInstance.get(
        'SELECT * FROM command_queue WHERE device_id = ? AND status = "pending" ORDER BY created_at LIMIT 1',
        [deviceId]
    );
    
    if (command) {
        await dbInstance.run(
            'UPDATE command_queue SET status = "processing", processed_at = ? WHERE id = ?',
            [new Date().toISOString(), command.id]
        );
        command.payload = JSON.parse(command.payload);
    }
    
    return command;
}

async function updateCommandResult(cmdId, result, message) {
    const dbInstance = db();
    if (!dbInstance) return;
    
    await dbInstance.run(
        'UPDATE command_queue SET status = ?, result = ? WHERE id = ?',
        [result ? 'completed' : 'failed', message, cmdId]
    );
}

module.exports = {
    startSession, endSession, getAllSessions, getActiveSession,
    getPendingCommand, updateCommandResult
};
