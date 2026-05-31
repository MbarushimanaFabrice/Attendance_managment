'use strict';
const db = require('../models/database').getDb;
const deviceController = require('./deviceController');

// ─── Validation ───────────────────────────────────────────────────────────────

const VALID_COUNTRY = /^[A-Z]{2}$/;
const VALID_STUDENT_ID = /^[\w-]{1,30}$/;

function validateStudentPayload(data) {
  const errors = [];
  if (!data.studentId) errors.push('studentId is required');
  else if (!VALID_STUDENT_ID.test(data.studentId)) errors.push('studentId contains invalid characters');
  if (!data.name || !data.name.trim()) errors.push('name is required');
  if (data.name && data.name.length > 100) errors.push('name too long (max 100 chars)');
  if (data.country && !VALID_COUNTRY.test(data.country)) errors.push('country must be a 2-letter ISO code');
  return errors;
}

function normalizeStudentPayload(raw) {
  return {
    studentId: (raw.studentId || raw.student_id || '').trim(),
    name: (raw.name || '').trim(),
    country: (raw.country || 'RW').toUpperCase().trim(),
    className: (raw.className || raw.class_name || '').trim(),
    section: (raw.section || 'A').trim(),
    parentPhone: (raw.parentPhone || raw.parent_phone || '').trim(),
    email: (raw.email || '').trim(),
    dateOfBirth: (raw.dateOfBirth || raw.date_of_birth || '').trim(),
    cardNumber: (raw.cardNumber || raw.card_number || '').trim(),
  };
}

// ─── Queries ──────────────────────────────────────────────────────────────────

async function getAllStudents(className, country) {
  const dbInst = db();
  if (!dbInst) return [];
  const params = [];
  let q = 'SELECT * FROM students WHERE enabled = 1';
  if (className) { q += ' AND class_name = ?'; params.push(className); }
  if (country)   { q += ' AND country = ?';    params.push(country); }
  q += ' ORDER BY class_name, name';
  return dbInst.all(q, params);
}

async function addStudent(raw) {
  const dbInst = db();
  if (!dbInst) return { success: false, error: 'Database not available' };

  const student = normalizeStudentPayload(raw);
  const errors = validateStudentPayload(student);
  if (errors.length) return { success: false, error: errors.join('; ') };

  const fullStudentId = `${student.country}-${student.studentId}`;

  // Check for duplicate
  const existing = await dbInst.get(
    'SELECT student_id FROM students WHERE student_id = ?',
    [fullStudentId],
  );
  if (existing) {
    // Re-enable if soft-deleted
    await dbInst.run(
      `UPDATE students SET enabled = 1, name = ?, class_name = ?, section = ?,
        parent_phone = ?, email = ?, date_of_birth = ?, card_number = ?,
        updated_at = CURRENT_TIMESTAMP
       WHERE student_id = ?`,
      [student.name, student.className, student.section, student.parentPhone,
        student.email, student.dateOfBirth, student.cardNumber, fullStudentId],
    );
  } else {
    await dbInst.run(
      `INSERT INTO students
         (id, student_id, name, country, class_name, section, parent_phone,
          email, date_of_birth, card_number, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [fullStudentId, fullStudentId, student.name, student.country,
        student.className, student.section, student.parentPhone,
        student.email, student.dateOfBirth, student.cardNumber],
    );
  }

  let devicePush = null;
  if (deviceController.isConnected()) {
    try {
      devicePush = await deviceController.pushStudentsToDevice([fullStudentId]);
    } catch (err) {
      devicePush = { success: false, error: err.message };
    }
  }

  return { success: true, message: `Student ${fullStudentId} saved`, studentId: fullStudentId, devicePush };
}

async function updateStudent(studentId, updateData) {
  const dbInst = db();
  if (!dbInst) return { success: false, error: 'Database not available' };

  const allowed = ['name', 'class_name', 'section', 'parent_phone', 'email', 'date_of_birth', 'card_number'];
  const fields = [];
  const values = [];

  for (const [key, value] of Object.entries(updateData)) {
    if (allowed.includes(key) && value !== undefined) {
      fields.push(`${key} = ?`);
      values.push(value);
    }
  }
  if (!fields.length) return { success: false, error: 'No valid fields to update' };

  values.push(studentId);
  await dbInst.run(
    `UPDATE students SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE student_id = ?`,
    values,
  );
  return { success: true, message: 'Student updated' };
}

async function deleteStudent(studentId) {
  const dbInst = db();
  if (!dbInst) return { success: false, error: 'Database not available' };

  if (deviceController.isConnected()) {
    try {
      // Look up the stored numeric device_user_id to avoid stripping-zeros bugs
      const s = await dbInst.get(
        'SELECT device_user_id FROM students WHERE student_id = ?',
        [studentId],
      );
      const numId = s?.device_user_id || parseInt(studentId.replace(/\D/g, ''), 10);
      if (numId) {
        await deviceController.deleteDeviceUser(String(numId));
      }
    } catch (err) {
      console.error('Failed to delete from device (continuing):', err.message);
    }
  }

  await dbInst.run(
    'UPDATE students SET enabled = 0, updated_at = CURRENT_TIMESTAMP WHERE student_id = ?',
    [studentId],
  );
  return { success: true, message: 'Student deleted' };
}

async function importStudents(data) {
  const dbInst = db();
  if (!dbInst) return { success: false, error: 'Database not available' };

  let imported = 0;
  let failed = 0;
  const failedRows = [];

  for (const row of data) {
    try {
      const rawId = String(row['Student ID'] || row['student_id'] || row['ID'] || '').trim();
      const name = String(row['Name'] || row['name'] || row['Full Name'] || '').trim();
      const country = String(row['Country'] || row['country'] || 'RW').toUpperCase().trim();
      const className = String(row['Class'] || row['class'] || row['Class Name'] || '').trim();
      const section = String(row['Section'] || row['section'] || 'A').trim();
      const parentPhone = String(row['Parent Phone'] || row['parent_phone'] || '').trim();
      const email = String(row['Email'] || row['email'] || '').trim();
      const dateOfBirth = String(row['Date of Birth'] || row['date_of_birth'] || row['DOB'] || '').trim();
      const cardNumber = String(row['Card Number'] || row['card_number'] || '').trim();

      if (!rawId || !name) { failed++; failedRows.push({ rawId, reason: 'Missing ID or name' }); continue; }
      if (!VALID_STUDENT_ID.test(rawId)) { failed++; failedRows.push({ rawId, reason: 'Invalid ID format' }); continue; }

      const fullId = `${country}-${rawId}`;
      await dbInst.run(
        `INSERT OR REPLACE INTO students
           (id, student_id, name, country, class_name, section, parent_phone,
            email, date_of_birth, card_number, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
        [fullId, fullId, name, country, className, section, parentPhone, email, dateOfBirth, cardNumber],
      );
      imported++;
    } catch (err) {
      failed++;
      failedRows.push({ reason: err.message });
    }
  }

  return { success: true, imported, failed, failedRows: failedRows.slice(0, 20) };
}

async function getAllClasses() {
  const dbInst = db();
  if (!dbInst) return [];
  return dbInst.all(
    'SELECT DISTINCT class_name, COUNT(*) as student_count FROM students WHERE enabled = 1 GROUP BY class_name ORDER BY class_name',
  );
}

async function processRealtimeEnroll(enrollData) {
  const dbInst = db();
  if (!dbInst) return;
  await dbInst.run(
    `INSERT OR REPLACE INTO students
       (id, student_id, name, card_number, has_fingerprint, has_face, enabled, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
    [
      enrollData.userId,
      enrollData.userId,
      enrollData.name,
      enrollData.cardNumber,
      enrollData.enrollType === 'fingerprint' ? 1 : 0,
      enrollData.enrollType === 'face' ? 1 : 0,
    ],
  );
}

module.exports = {
  getAllStudents, addStudent, updateStudent, deleteStudent,
  importStudents, getAllClasses, processRealtimeEnroll,
};