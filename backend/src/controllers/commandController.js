const db = require('../models/database').getDb;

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

async function createCommand(deviceId, cmdCode, payload) {
    const dbInstance = db();
    if (!dbInstance) return { success: false, error: 'Database not available' };
    
    const result = await dbInstance.run(
        'INSERT INTO command_queue (device_id, cmd_code, payload, status) VALUES (?, ?, ?, "pending")',
        [deviceId, cmdCode, JSON.stringify(payload)]
    );
    
    return { success: true, cmdId: result.lastID };
}

module.exports = {
    getPendingCommand,
    updateCommandResult,
    createCommand
};
