import axios from 'axios';

const rawBaseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5002';
const trimmedBaseUrl = rawBaseUrl.replace(/\/+$/, '');
const API_BASE_URL = trimmedBaseUrl.replace(/\/api$/i, '');

const DEFAULT_TIMEOUT = 30000;
const LONG_TIMEOUT = 120000;

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: { 'Content-Type': 'application/json' },
  timeout: DEFAULT_TIMEOUT,
});

export const deviceApi = {
  connect: (data: { ipAddress: string; port?: number; license?: number; deviceId?: string; location?: string }) =>
    api.post('/api/devices/connect', data, { timeout: LONG_TIMEOUT }),
  disconnect: () => api.post('/api/devices/disconnect', undefined, { timeout: LONG_TIMEOUT }),
  getStatus: () => api.get('/api/devices/status'),
  getBridgeHealth: () => api.get('/api/devices/bridge-health'),
  getDeviceStats: () => api.get('/api/devices/device-status'),
  getDeviceTime: () => api.get('/api/devices/time'),
  getAll: () => api.get('/api/devices'),
  syncTime: () => api.post('/api/devices/sync-time', undefined, { timeout: LONG_TIMEOUT }),
  reboot: () => api.post('/api/devices/reboot', undefined, { timeout: LONG_TIMEOUT }),
  poweroff: () => api.post('/api/devices/poweroff', undefined, { timeout: LONG_TIMEOUT }),
  clearAll: () => api.post('/api/devices/clear-all', undefined, { timeout: LONG_TIMEOUT }),
  pushStudents: (studentIds?: string[], className?: string) => 
    api.post('/api/device/push-students', { studentIds, class: className }, { timeout: LONG_TIMEOUT }),
  pullUsers: () => api.post('/api/device/pull-users', undefined, { timeout: LONG_TIMEOUT }),
  deleteUser: (userId: string) => api.post(`/api/device/delete-user/${userId}`, undefined, { timeout: LONG_TIMEOUT }),
};

export const studentApi = {
  getAll: (className?: string, country?: string) => 
    api.get('/api/students', { params: { class: className, country } }),
  create: (data: any) => api.post('/api/students', data),
  update: (studentId: string, data: any) => api.put(`/api/students/${studentId}`, data),
  delete: (studentId: string) => api.delete(`/api/students/${studentId}`),
  import: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post('/api/students/import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: LONG_TIMEOUT,
    });
  },
  export: () => api.get('/api/students/export', { responseType: 'blob', timeout: LONG_TIMEOUT }),
};

export const attendanceApi = {
  getLogs: (params?: { deviceId?: string; userId?: string; className?: string; fromDate?: string; toDate?: string; method?: string; limit?: number }) =>
    api.get('/api/attendance/logs', {
      params: {
        device_id: params?.deviceId,
        user_id: params?.userId,
        class: params?.className,
        from_date: params?.fromDate,
        to_date: params?.toDate,
        method: params?.method,
        limit: params?.limit,
      },
    }),
  pull: (readMark?: number) => api.post('/api/attendance/pull', { readMark }, { timeout: LONG_TIMEOUT }),
  clear: () => api.post('/api/attendance/clear', undefined, { timeout: LONG_TIMEOUT }),
};

export const sessionApi = {
  start: (data: { name: string; startTime?: string; endTime?: string; allowedClasses?: string[] }) =>
    api.post('/api/sessions/start', data),
  end: (sessionId: string) => api.post(`/api/sessions/end/${sessionId}`),
  getAll: () => api.get('/api/sessions'),
  getActive: () => api.get('/api/sessions/active'),
};

export const reportApi = {
  getAttendance: (params?: { fromDate?: string; toDate?: string; className?: string; format?: string }) =>
    api.get('/api/reports/attendance', {
      params: {
        from_date: params?.fromDate,
        to_date: params?.toDate,
        class: params?.className,
        format: params?.format,
      },
      responseType: params?.format === 'excel' ? 'blob' : 'json',
      timeout: LONG_TIMEOUT,
    }),
  getHistory: () => api.get('/api/reports/history'),
};

export const dashboardApi = {
  getStats: () => api.get('/api/dashboard/stats'),
};

export const classApi = {
  getAll: () => api.get('/api/classes'),
};

export const countryApi = {
  getAll: () => api.get('/api/countries'),
};

export default api;
