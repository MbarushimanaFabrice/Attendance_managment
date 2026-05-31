"use client";

import { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import {
  FiActivity,
  FiBarChart2,
  FiCheckCircle,
  FiClock,
  FiCpu,
  FiCreditCard,
  FiDatabase,
  FiDownloadCloud,
  FiFileText,
  FiFilter,
  FiLogOut,
  FiPlus,
  FiRefreshCw,
  FiSearch,
  FiServer,
  FiShield,
  FiTrash2,
  FiUploadCloud,
  FiUsers,
  FiWifi,
  FiWifiOff,
} from "react-icons/fi";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  attendanceApi,
  classApi,
  countryApi,
  dashboardApi,
  deviceApi,
  reportApi,
  sessionApi,
  studentApi,
} from "@/lib/api";

type Stats = {
  totalStudents: number;
  todayAttendance: number;
  totalLogs: number;
  attendanceByClass: { class_name: string; count: number }[];
  last7Days: { date: string; count: number }[];
};

type Student = {
  student_id: string;
  name: string;
  country?: string;
  class_name?: string;
  section?: string;
  parent_phone?: string;
  email?: string;
  date_of_birth?: string;
  card_number?: string;
  has_fingerprint?: number;
  has_face?: number;
  has_card?: number;
  has_password?: number;
  enabled?: number;
};

type AttendanceLog = {
  id: number;
  student_id: string;
  student_name: string;
  class_name?: string;
  section?: string;
  device_id?: string;
  verify_mode?: string;
  io_mode?: number;
  timestamp: string;
};

type DeviceUser = {
  userId: string;
  name: string;
  privilege?: number;
  enabled?: boolean;
  hasFace?: boolean;
  hasFP?: boolean;
  hasCard?: boolean;
  hasPassword?: boolean;
  biometricMethods?: string[];
};

const COLORS = ["#06b6d4", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899"];
const CLASS_OPTIONS = ["S1", "S2", "S3", "S4", "S5 MPC", "S5 MEG", "S5 PCB", "S6 MPC", "S6 MEG", "S6 PCB"];
const SECTION_OPTIONS = ["A", "B", "C", "D"];
const METHOD_OPTIONS = ["All", "Fingerprint", "Password", "Card/RFID", "Face Recognition", "Device Verified"];

const emptyStats: Stats = {
  totalStudents: 0,
  todayAttendance: 0,
  totalLogs: 0,
  attendanceByClass: [],
  last7Days: [],
};

export default function SmartAttendanceDashboard() {
  const [activeTab, setActiveTab] = useState("dashboard");
  const [stats, setStats] = useState<Stats>(emptyStats);
  const [students, setStudents] = useState<Student[]>([]);
  const [logs, setLogs] = useState<AttendanceLog[]>([]);
  const [sessions, setSessions] = useState<any[]>([]);
  const [devices, setDevices] = useState<any[]>([]);
  const [deviceUsers, setDeviceUsers] = useState<DeviceUser[]>([]);
  const [countries, setCountries] = useState<any[]>([]);
  const [classList, setClassList] = useState<any[]>([]);
  const [activeSession, setActiveSession] = useState<any>(null);
  const [deviceStatus, setDeviceStatus] = useState<any>({ connected: false, via: "tcp-bridge" });
  const [bridgeHealth, setBridgeHealth] = useState<any>(null);
  const [deviceStats, setDeviceStats] = useState<any>(null);
  const [deviceTime, setDeviceTime] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [biometricFilter, setBiometricFilter] = useState("All");
  const [selectedClass, setSelectedClass] = useState("");
  const [logFilters, setLogFilters] = useState({ className: "", method: "All", fromDate: "", toDate: "" });
  const [deviceForm, setDeviceForm] = useState({
    deviceId: "DV-KGL-01",
    ipAddress: "10.29.250.16",
    port: "5005",
    license: "1261",
    location: "Main Gate",
  });
  const [studentForm, setStudentForm] = useState({
    studentId: "",
    name: "",
    country: "RW",
    className: "S1",
    section: "A",
    parentPhone: "",
    email: "",
    dateOfBirth: "",
    cardNumber: "",
  });
  const [reportFilters, setReportFilters] = useState({ className: "", fromDate: "", toDate: "" });
  const [showAddStudent, setShowAddStudent] = useState(false);

  const connected = Boolean(deviceStatus?.connected);

  useEffect(() => {
    refreshAll();
    const interval = window.setInterval(() => {
      refreshRuntime();
      loadLogs();
      loadDashboard();
    }, 10000);
    return () => window.clearInterval(interval);
  }, []);

  async function refreshAll() {
    await Promise.all([loadDashboard(), loadStudents(), loadCountries(), loadClasses(), loadLogs(), loadSessions(), refreshRuntime()]);
  }

  async function refreshRuntime() {
    const [status, health, devicesRes, active] = await Promise.allSettled([
      deviceApi.getStatus(),
      deviceApi.getBridgeHealth(),
      deviceApi.getAll(),
      sessionApi.getActive(),
    ]);
    if (status.status === "fulfilled") {
      setDeviceStatus(status.value.data);
      if (status.value.data.deviceIp) {
        setDeviceForm((form) => ({
          ...form,
          ipAddress: status.value.data.deviceIp,
          port: String(status.value.data.devicePort || form.port),
        }));
      }
    }
    if (health.status === "fulfilled") setBridgeHealth(health.value.data);
    if (devicesRes.status === "fulfilled") setDevices(devicesRes.value.data.devices || []);
    if (active.status === "fulfilled") setActiveSession(active.value.data.session);
  }

  async function loadDashboard() {
    try {
      const res = await dashboardApi.getStats();
      setStats(res.data.stats || emptyStats);
    } catch {
      setStats(emptyStats);
    }
  }

  async function loadStudents() {
    try {
      const res = await studentApi.getAll();
      setStudents(res.data.students || []);
    } catch {
      setStudents([]);
    }
  }

  async function loadCountries() {
    try {
      const res = await countryApi.getAll();
      setCountries(res.data.countries || []);
    } catch {
      setCountries([]);
    }
  }

  async function loadClasses() {
    try {
      const res = await classApi.getAll();
      setClassList(res.data.classes || []);
    } catch {
      setClassList([]);
    }
  }

  async function loadLogs() {
    try {
      const res = await attendanceApi.getLogs({
        className: logFilters.className || undefined,
        method: logFilters.method !== "All" ? logFilters.method : undefined,
        fromDate: logFilters.fromDate || undefined,
        toDate: logFilters.toDate || undefined,
        limit: 250,
      });
      setLogs(res.data.logs || []);
    } catch {
      setLogs([]);
    }
  }

  async function loadSessions() {
    try {
      const res = await sessionApi.getAll();
      setSessions(res.data.sessions || []);
    } catch {
      setSessions([]);
    }
  }

  async function connectDevice() {
    setLoading(true);
    toast.loading("Connecting through TCP bridge...", { id: "connect" });
    try {
      const res = await deviceApi.connect({
        deviceId: deviceForm.deviceId,
        ipAddress: deviceForm.ipAddress,
        port: Number(deviceForm.port),
        license: Number(deviceForm.license),
        location: deviceForm.location,
      });
      if (!res.data.success) throw new Error(res.data.error || "Bridge connection failed");
      toast.success("Device connected through TCP bridge", { id: "connect" });
      await refreshRuntime();
      await pullDeviceUsers(false);
      await loadDeviceStats();
    } catch (error: any) {
      toast.error(error.response?.data?.error || error.message || "Connection failed", { id: "connect" });
    } finally {
      setLoading(false);
    }
  }

  async function disconnectDevice() {
    await deviceApi.disconnect();
    setDeviceUsers([]);
    setDeviceStats(null);
    await refreshRuntime();
    toast.success("Device disconnected");
  }

  async function loadDeviceStats() {
    if (!connected) return;
    const [statsRes, timeRes] = await Promise.allSettled([deviceApi.getDeviceStats(), deviceApi.getDeviceTime()]);
    if (statsRes.status === "fulfilled") setDeviceStats(statsRes.value.data);
    if (timeRes.status === "fulfilled") setDeviceTime(timeRes.value.data);
  }

  async function syncTime() {
    if (!connected) return toast.error("Device is not connected");
    setLoading(true);
    try {
      await deviceApi.syncTime();
      await loadDeviceStats();
      toast.success("Device time synced");
    } catch (error: any) {
      toast.error(error.response?.data?.error || "Sync failed");
    } finally {
      setLoading(false);
    }
  }

  async function pullLogsFromDevice() {
    if (!connected) return toast.error("Device is not connected");
    setLoading(true);
    toast.loading("Pulling attendance logs from TCP bridge...", { id: "pull-logs" });
    try {
      const res = await attendanceApi.pull(1);
      if (!res.data.success) throw new Error(res.data.error || "Pull logs failed");
      toast.success(res.data.message || "Logs pulled", { id: "pull-logs" });
      await Promise.all([loadLogs(), loadDashboard(), loadDeviceStats()]);
    } catch (error: any) {
      toast.error(error.response?.data?.error || error.message || "Pull logs failed", { id: "pull-logs" });
    } finally {
      setLoading(false);
    }
  }

  async function pullDeviceUsers(showToast = true) {
    if (!connected) return showToast ? toast.error("Device is not connected") : undefined;
    setLoading(true);
    try {
      const res = await deviceApi.pullUsers();
      if (!res.data.success) throw new Error(res.data.error || "Pull users failed");
      setDeviceUsers(res.data.users || []);
      if (showToast) toast.success(`Pulled ${res.data.count || 0} device users`);
    } catch (error: any) {
      if (showToast) toast.error(error.response?.data?.error || error.message || "Pull users failed");
    } finally {
      setLoading(false);
    }
  }

  async function pushStudents(className = selectedClass) {
    if (!connected) return toast.error("Device is not connected");
    setLoading(true);
    toast.loading(className ? `Pushing ${className} students...` : "Pushing all students...", { id: "push" });
    try {
      const res = await deviceApi.pushStudents(undefined, className || undefined);
      if (!res.data.success && res.data.failures?.length) {
        toast.error(`Pushed ${res.data.pushed || 0}/${res.data.total || 0}. Some students failed.`, { id: "push" });
      } else {
        toast.success(`Pushed ${res.data.pushed || 0}/${res.data.total || 0} students`, { id: "push" });
      }
      await pullDeviceUsers(false);
    } catch (error: any) {
      toast.error(error.response?.data?.error || "Push students failed", { id: "push" });
    } finally {
      setLoading(false);
    }
  }

  async function addStudent() {
    if (!studentForm.studentId || !studentForm.name) return toast.error("Student ID and name are required");
    setLoading(true);
    try {
      await studentApi.create(studentForm);
      toast.success("Student added");
      setShowAddStudent(false);
      setStudentForm({ studentId: "", name: "", country: "RW", className: "S1", section: "A", parentPhone: "", email: "", dateOfBirth: "", cardNumber: "" });
      await Promise.all([loadStudents(), loadClasses(), loadDashboard()]);
    } catch (error: any) {
      toast.error(error.response?.data?.error || "Failed to add student");
    } finally {
      setLoading(false);
    }
  }

  async function deleteStudent(studentId: string) {
    if (!confirm(`Delete student ${studentId}?`)) return;
    await studentApi.delete(studentId);
    await loadStudents();
    toast.success("Student deleted");
  }

  async function importExcel(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setLoading(true);
    try {
      const res = await studentApi.import(file);
      toast.success(`Imported ${res.data.imported || 0} students`);
      await Promise.all([loadStudents(), loadClasses(), loadDashboard()]);
    } catch (error: any) {
      toast.error(error.response?.data?.error || "Import failed");
    } finally {
      setLoading(false);
      event.target.value = "";
    }
  }

  async function exportStudents() {
    const res = await studentApi.export();
    downloadBlob(res.data, "students.xlsx");
    toast.success("Students export downloaded");
  }

  async function exportReport() {
    const res = await reportApi.getAttendance({
      className: reportFilters.className || undefined,
      fromDate: reportFilters.fromDate || undefined,
      toDate: reportFilters.toDate || undefined,
      format: "excel",
    });
    downloadBlob(res.data, `attendance-report-${new Date().toISOString().split("T")[0]}.xlsx`);
  }

  async function startSession() {
    const name = prompt("Session name:", `Attendance Session ${new Date().toLocaleDateString()}`);
    if (!name) return;
    await sessionApi.start({ name, allowedClasses: selectedClass ? [selectedClass] : [] });
    await Promise.all([loadSessions(), refreshRuntime()]);
    toast.success("Session started");
  }

  async function endSession() {
    if (!activeSession) return;
    await sessionApi.end(activeSession.id);
    await Promise.all([loadSessions(), refreshRuntime()]);
    toast.success("Session ended");
  }

  function downloadBlob(data: BlobPart, filename: string) {
    const url = window.URL.createObjectURL(new Blob([data]));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  }

  const filteredStudents = useMemo(() => {
    const query = searchQuery.toLowerCase();
    return students.filter((student) => {
      const target = [
        student.student_id,
        student.name,
        student.parent_phone,
        student.email,
        student.date_of_birth,
        student.card_number,
        student.class_name,
        student.section,
      ].join(" ").toLowerCase();
      return !query || target.includes(query);
    });
  }, [students, searchQuery]);

  const biometricStudents = useMemo(() => {
    return filteredStudents.filter((student) => {
      if (biometricFilter === "Face") return Boolean(student.has_face);
      if (biometricFilter === "Fingerprint") return Boolean(student.has_fingerprint);
      if (biometricFilter === "Card") return Boolean(student.has_card || student.card_number);
      if (biometricFilter === "Password") return Boolean(student.has_password);
      if (biometricFilter === "Missing") return !student.has_face && !student.has_fingerprint && !student.has_card && !student.card_number && !student.has_password;
      return true;
    });
  }, [filteredStudents, biometricFilter]);

  const visibleLogs = useMemo(() => {
    const query = searchQuery.toLowerCase();
    return logs.filter((log) => {
      const target = [log.student_id, log.student_name, log.class_name, log.device_id, log.verify_mode].join(" ").toLowerCase();
      return !query || target.includes(query);
    });
  }, [logs, searchQuery]);

  const navItems = [
    { id: "dashboard", label: "Dashboard", icon: FiActivity },
    { id: "attendance", label: "Live Attendance", icon: FiDatabase },
    { id: "students", label: "Students", icon: FiUsers },
    { id: "devices", label: "Devices", icon: FiServer },
    { id: "biometrics", label: "Biometrics", icon: FiCpu },
    { id: "sessions", label: "Sessions", icon: FiClock },
    { id: "reports", label: "Reports", icon: FiFileText },
  ];

  return (
    <div className="flex min-h-screen">
      <aside className="fixed left-0 top-0 h-full w-72 border-r border-white/10 bg-dark-400/95 p-5 backdrop-blur-xl">
        <div className="mb-8 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-cyan-500/20 text-cyan-300">
            <FiShield className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold">SmartAttend FK</h1>
            <p className="text-xs text-slate-400">TCP Bridge Mode</p>
          </div>
        </div>
        <nav className="space-y-2">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={`flex w-full items-center gap-3 rounded-xl p-3 transition ${activeTab === item.id ? "bg-cyan-500/20 text-cyan-300" : "text-slate-400 hover:bg-white/5 hover:text-white"}`}
            >
              <item.icon className="h-5 w-5" />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="absolute bottom-6 left-5 right-5 rounded-xl border border-white/10 bg-white/5 p-4">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${connected ? "bg-green-400" : "bg-red-400"}`} />
            <span className="text-sm">{connected ? "Device Online" : "Device Offline"}</span>
          </div>
          <p className="mt-2 text-xs text-slate-400">Bridge: {bridgeHealth?.success ? "available" : "not available"}</p>
          <p className="text-xs text-slate-400">{deviceStatus.deviceIp || deviceForm.ipAddress}:{deviceStatus.devicePort || deviceForm.port}</p>
        </div>
      </aside>

      <main className="ml-72 flex-1 space-y-6 p-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-3xl font-bold capitalize">{activeTab === "attendance" ? "Live Attendance" : activeTab}</h2>
            <p className="text-slate-400">Backend API, TCP bridge, and device data in one workspace.</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <select value={selectedClass} onChange={(e) => setSelectedClass(e.target.value)} className="form-field w-44">
              <option value="">All Classes</option>
              {CLASS_OPTIONS.map((item) => <option key={item}>{item}</option>)}
            </select>
            <button onClick={refreshAll} disabled={loading} className="secondary-action"><FiRefreshCw /> Refresh</button>
            <button onClick={pullLogsFromDevice} disabled={!connected || loading} className="primary-action"><FiDownloadCloud /> Pull Logs</button>
          </div>
        </header>

        {activeTab === "dashboard" && (
          <div className="space-y-6">
            <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-4">
              <Metric title="Total Students" value={stats.totalStudents} icon={<FiUsers />} />
              <Metric title="Attendance Today" value={stats.todayAttendance} icon={<FiCheckCircle />} />
              <Metric title="Total Logs" value={stats.totalLogs} icon={<FiDatabase />} />
              <Metric title="Device Status" value={connected ? "Online" : "Offline"} icon={connected ? <FiWifi /> : <FiWifiOff />} />
            </section>

            <section className="grid grid-cols-1 gap-6 xl:grid-cols-2">
              <Panel title="Attendance Trend">
                <ChartShell empty={!stats.last7Days?.some((row) => row.count > 0)}>
                  <ResponsiveContainer width="100%" height={300}>
                    <AreaChart data={stats.last7Days}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                      <XAxis dataKey="date" stroke="#94a3b8" />
                      <YAxis stroke="#94a3b8" allowDecimals={false} />
                      <Tooltip contentStyle={{ backgroundColor: "#0f172a", border: "1px solid #334155" }} />
                      <Area type="monotone" dataKey="count" stroke="#06b6d4" fill="#06b6d4" fillOpacity={0.25} />
                    </AreaChart>
                  </ResponsiveContainer>
                </ChartShell>
              </Panel>
              <Panel title="Attendance by Class">
                <ChartShell empty={!stats.attendanceByClass?.length}>
                  <ResponsiveContainer width="100%" height={300}>
                    <PieChart>
                      <Pie data={stats.attendanceByClass} dataKey="count" nameKey="class_name" cx="50%" cy="50%" label>
                        {stats.attendanceByClass.map((_, index) => <Cell key={index} fill={COLORS[index % COLORS.length]} />)}
                      </Pie>
                      <Tooltip contentStyle={{ backgroundColor: "#0f172a", border: "1px solid #334155" }} />
                    </PieChart>
                  </ResponsiveContainer>
                </ChartShell>
              </Panel>
            </section>

            <Panel title="Class Device Sync">
              <div className="flex flex-wrap gap-3">
                <button onClick={() => pushStudents(selectedClass)} disabled={!connected || loading} className="primary-action"><FiUploadCloud /> Push Selected Class</button>
                <button onClick={() => pushStudents("")} disabled={!connected || loading} className="secondary-action"><FiUploadCloud /> Push All Students</button>
                <button onClick={() => pullDeviceUsers()} disabled={!connected || loading} className="secondary-action"><FiDownloadCloud /> Pull Device Users</button>
                <button onClick={syncTime} disabled={!connected || loading} className="secondary-action"><FiClock /> Sync Time</button>
              </div>
            </Panel>
          </div>
        )}

        {activeTab === "attendance" && (
          <Panel title="Realtime and Pulled Attendance Logs">
            <FilterBar searchQuery={searchQuery} setSearchQuery={setSearchQuery}>
              <select value={logFilters.className} onChange={(e) => setLogFilters({ ...logFilters, className: e.target.value })} className="form-field w-44">
                <option value="">All Classes</option>
                {CLASS_OPTIONS.map((item) => <option key={item}>{item}</option>)}
              </select>
              <select value={logFilters.method} onChange={(e) => setLogFilters({ ...logFilters, method: e.target.value })} className="form-field w-44">
                {METHOD_OPTIONS.map((item) => <option key={item}>{item}</option>)}
              </select>
              <button onClick={loadLogs} className="secondary-action"><FiFilter /> Apply</button>
            </FilterBar>
            <LogsTable logs={visibleLogs} />
          </Panel>
        )}

        {activeTab === "students" && (
          <Panel title="Students">
            <div className="mb-4 flex flex-wrap justify-between gap-3">
              <FilterBar searchQuery={searchQuery} setSearchQuery={setSearchQuery} />
              <div className="flex flex-wrap gap-3">
                <button onClick={() => setShowAddStudent(true)} className="primary-action"><FiPlus /> Add Student</button>
                <label className="secondary-action cursor-pointer"><FiUploadCloud /> Import Excel<input type="file" accept=".xlsx,.xls" onChange={importExcel} className="hidden" /></label>
                <button onClick={exportStudents} className="secondary-action"><FiDownloadCloud /> Export</button>
              </div>
            </div>
            <StudentsTable students={filteredStudents} onDelete={deleteStudent} />
          </Panel>
        )}

        {activeTab === "devices" && (
          <div className="space-y-6">
            <Panel title="TCP Bridge Device Connection">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
                <input className="form-field" placeholder="Device ID" value={deviceForm.deviceId} onChange={(e) => setDeviceForm({ ...deviceForm, deviceId: e.target.value })} />
                <input className="form-field" placeholder="IP address" value={deviceForm.ipAddress} onChange={(e) => setDeviceForm({ ...deviceForm, ipAddress: e.target.value })} />
                <input className="form-field" placeholder="Port" value={deviceForm.port} onChange={(e) => setDeviceForm({ ...deviceForm, port: e.target.value })} />
                <input className="form-field" placeholder="Location" value={deviceForm.location} onChange={(e) => setDeviceForm({ ...deviceForm, location: e.target.value })} />
                {connected ? (
                  <button onClick={disconnectDevice} className="secondary-action text-red-300"><FiLogOut /> Disconnect</button>
                ) : (
                  <button onClick={connectDevice} disabled={loading} className="primary-action"><FiWifi /> Connect</button>
                )}
              </div>
              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-4">
                <Info label="Bridge" value={bridgeHealth?.success ? "Available" : bridgeHealth?.error || "Unavailable"} />
                <Info label="Users" value={String(deviceStats?.usersCount ?? "-")} />
                <Info label="Logs" value={String(deviceStats?.logsCount ?? "-")} />
                <Info label="Device Time" value={deviceTime?.isoString ? new Date(deviceTime.isoString).toLocaleString() : "-"} />
              </div>
              <div className="mt-4 flex flex-wrap gap-3">
                <button onClick={loadDeviceStats} disabled={!connected} className="secondary-action"><FiBarChart2 /> Device Stats</button>
                <button onClick={syncTime} disabled={!connected} className="secondary-action"><FiClock /> Sync Time</button>
                <button onClick={() => pullDeviceUsers()} disabled={!connected} className="secondary-action"><FiDownloadCloud /> Pull Users</button>
                <button onClick={() => pushStudents("")} disabled={!connected} className="primary-action"><FiUploadCloud /> Push Students</button>
              </div>
            </Panel>
            <Panel title="Registered Devices">
              <SimpleTable rows={devices} columns={["id", "ip_address", "port", "location", "status", "last_seen"]} />
            </Panel>
            <Panel title="Device Users">
              <DeviceUsersTable users={deviceUsers} />
            </Panel>
          </div>
        )}

        {activeTab === "biometrics" && (
          <Panel title="Biometric Coverage">
            <div className="mb-4 flex flex-wrap gap-3">
              {["All", "Face", "Fingerprint", "Card", "Password", "Missing"].map((item) => (
                <button key={item} onClick={() => setBiometricFilter(item)} className={biometricFilter === item ? "primary-action" : "secondary-action"}>{item}</button>
              ))}
            </div>
            <StudentsTable students={biometricStudents} onDelete={deleteStudent} biometricMode />
          </Panel>
        )}

        {activeTab === "sessions" && (
          <div className="space-y-6">
            <Panel title="Session Control">
              <div className="flex flex-wrap gap-3">
                <button onClick={startSession} className="primary-action"><FiPlus /> Start Session</button>
                <button onClick={endSession} disabled={!activeSession} className="secondary-action"><FiClock /> End Current Session</button>
                <button onClick={pullLogsFromDevice} disabled={!connected} className="secondary-action"><FiDownloadCloud /> Pull Logs Into Session</button>
              </div>
              <p className="mt-3 text-sm text-slate-400">{activeSession ? `Active: ${activeSession.name}` : "No active session."}</p>
            </Panel>
            <Panel title="Session History">
              <SimpleTable rows={sessions} columns={["name", "status", "start_time", "end_time", "created_at"]} />
            </Panel>
          </div>
        )}

        {activeTab === "reports" && (
          <div className="space-y-6">
            <Panel title="Generate Attendance Report">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                <select className="form-field" value={reportFilters.className} onChange={(e) => setReportFilters({ ...reportFilters, className: e.target.value })}>
                  <option value="">All Classes</option>
                  {CLASS_OPTIONS.map((item) => <option key={item}>{item}</option>)}
                </select>
                <input type="date" className="form-field" value={reportFilters.fromDate} onChange={(e) => setReportFilters({ ...reportFilters, fromDate: e.target.value })} />
                <input type="date" className="form-field" value={reportFilters.toDate} onChange={(e) => setReportFilters({ ...reportFilters, toDate: e.target.value })} />
                <button onClick={exportReport} className="primary-action"><FiFileText /> Export Excel</button>
              </div>
            </Panel>
            <Panel title="Report History and Recent Logs">
              <LogsTable logs={logs.slice(0, 25)} compact />
            </Panel>
            <Panel title="Session History">
              <SimpleTable rows={sessions} columns={["name", "status", "start_time", "end_time", "created_at"]} />
            </Panel>
          </div>
        )}
      </main>

      {showAddStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="dashboard-panel w-full max-w-2xl p-6">
            <h3 className="mb-4 text-xl font-bold">Add Student</h3>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <input className="form-field" placeholder="Student ID numbers only" value={studentForm.studentId} onChange={(e) => setStudentForm({ ...studentForm, studentId: e.target.value })} />
              <input className="form-field" placeholder="Full name" value={studentForm.name} onChange={(e) => setStudentForm({ ...studentForm, name: e.target.value })} />
              <select className="form-field" value={studentForm.country} onChange={(e) => setStudentForm({ ...studentForm, country: e.target.value })}>
                {(countries.length ? countries : [{ code: "RW", name: "Rwanda" }]).map((country) => <option key={country.code} value={country.code}>{country.name} ({country.code})</option>)}
              </select>
              <select className="form-field" value={studentForm.className} onChange={(e) => setStudentForm({ ...studentForm, className: e.target.value })}>
                {CLASS_OPTIONS.map((item) => <option key={item}>{item}</option>)}
              </select>
              <select className="form-field" value={studentForm.section} onChange={(e) => setStudentForm({ ...studentForm, section: e.target.value })}>
                {SECTION_OPTIONS.map((item) => <option key={item}>{item}</option>)}
              </select>
              <input className="form-field" placeholder="Parent phone" value={studentForm.parentPhone} onChange={(e) => setStudentForm({ ...studentForm, parentPhone: e.target.value })} />
              <input className="form-field" placeholder="Email" value={studentForm.email} onChange={(e) => setStudentForm({ ...studentForm, email: e.target.value })} />
              <input type="date" className="form-field" value={studentForm.dateOfBirth} onChange={(e) => setStudentForm({ ...studentForm, dateOfBirth: e.target.value })} />
              <input className="form-field md:col-span-2" placeholder="Card number" value={studentForm.cardNumber} onChange={(e) => setStudentForm({ ...studentForm, cardNumber: e.target.value })} />
            </div>
            <div className="mt-5 flex justify-end gap-3">
              <button onClick={() => setShowAddStudent(false)} className="secondary-action">Cancel</button>
              <button onClick={addStudent} disabled={loading} className="primary-action">Save Student</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Metric({ title, value, icon }: { title: string; value: string | number; icon: React.ReactNode }) {
  return (
    <div className="metric-card">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm text-slate-400">{title}</p>
          <h3 className="mt-2 text-2xl font-bold">{value}</h3>
        </div>
        <div className="rounded-xl bg-cyan-500/15 p-3 text-2xl text-cyan-300">{icon}</div>
      </div>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="dashboard-panel p-6">
      <h3 className="mb-4 text-lg font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function ChartShell({ empty, children }: { empty: boolean; children: React.ReactNode }) {
  if (empty) return <div className="flex h-[300px] items-center justify-center rounded-xl border border-dashed border-slate-700 text-slate-500">No attendance data yet. Pull logs from the device.</div>;
  return <>{children}</>;
}

function FilterBar({ searchQuery, setSearchQuery, children }: { searchQuery: string; setSearchQuery: (value: string) => void; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap gap-3">
      <div className="relative">
        <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input className="form-field w-80 pl-10" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Search name, ID, parent, phone, email, DOB..." />
      </div>
      {children}
    </div>
  );
}

function StudentsTable({ students, onDelete, biometricMode = false }: { students: Student[]; onDelete: (id: string) => void; biometricMode?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-[980px]">
        <thead>
          <tr><th>Student ID</th><th>Name</th><th>Class</th><th>Parent</th><th>Email</th><th>Date of Birth</th><th>Biometrics</th><th>Actions</th></tr>
        </thead>
        <tbody>
          {students.length ? students.map((student) => (
            <tr key={student.student_id}>
              <td className="font-mono">{student.student_id}</td>
              <td>{student.name}</td>
              <td>{[student.class_name, student.section].filter(Boolean).join(" ") || "-"}</td>
              <td>{student.parent_phone || "-"}</td>
              <td>{student.email || "-"}</td>
              <td>{student.date_of_birth || "-"}</td>
              <td><BioBadges student={student} /></td>
              <td>{!biometricMode && <button onClick={() => onDelete(student.student_id)} className="text-red-300 hover:text-red-200"><FiTrash2 /></button>}</td>
            </tr>
          )) : <tr><td colSpan={8} className="py-8 text-center text-slate-500">No students found</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function BioBadges({ student }: { student: Student }) {
  const items = [
    student.has_face ? "Face" : null,
    student.has_fingerprint ? "Fingerprint" : null,
    student.has_card || student.card_number ? "Card" : null,
    student.has_password ? "PIN" : null,
  ].filter(Boolean);
  if (!items.length) return <span className="text-slate-500">Missing</span>;
  return <div className="flex flex-wrap gap-2">{items.map((item) => <span key={item} className="rounded-full bg-cyan-500/15 px-2 py-1 text-xs text-cyan-200">{item}</span>)}</div>;
}

function LogsTable({ logs, compact = false }: { logs: AttendanceLog[]; compact?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-[900px]">
        <thead>
          <tr><th>Student</th><th>ID</th><th>Class</th><th>Device</th><th>Method</th><th>Type</th><th>Time</th></tr>
        </thead>
        <tbody>
          {logs.length ? logs.map((log) => (
            <tr key={log.id}>
              <td>{log.student_name || "Unknown"}</td>
              <td className="font-mono">{log.student_id}</td>
              <td>{log.class_name || "-"}</td>
              <td>{log.device_id || "-"}</td>
              <td>{log.verify_mode || "-"}</td>
              <td>{log.io_mode === 1 ? "Check In" : log.io_mode === 2 ? "Check Out" : "-"}</td>
              <td>{new Date(log.timestamp).toLocaleString()}</td>
            </tr>
          )) : <tr><td colSpan={7} className="py-8 text-center text-slate-500">{compact ? "No report history yet" : "No attendance logs yet. Pull logs from the device."}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function DeviceUsersTable({ users }: { users: DeviceUser[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-[720px]">
        <thead><tr><th>User ID</th><th>Name</th><th>Methods</th><th>Status</th></tr></thead>
        <tbody>
          {users.length ? users.map((user) => (
            <tr key={user.userId}>
              <td className="font-mono">{user.userId}</td>
              <td>{user.name}</td>
              <td>{(user.biometricMethods || []).join(", ") || [user.hasFace && "Face", user.hasFP && "Fingerprint", user.hasCard && "Card", user.hasPassword && "PIN"].filter(Boolean).join(", ") || "-"}</td>
              <td><span className={user.enabled ? "text-green-300" : "text-red-300"}>{user.enabled ? "Enabled" : "Disabled"}</span></td>
            </tr>
          )) : <tr><td colSpan={4} className="py-8 text-center text-slate-500">No device users pulled yet</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function SimpleTable({ rows, columns }: { rows: any[]; columns: string[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-[760px]">
        <thead><tr>{columns.map((column) => <th key={column}>{column.replaceAll("_", " ")}</th>)}</tr></thead>
        <tbody>
          {rows.length ? rows.map((row, index) => (
            <tr key={row.id || index}>{columns.map((column) => <td key={column}>{formatCell(row[column])}</td>)}</tr>
          )) : <tr><td colSpan={columns.length} className="py-8 text-center text-slate-500">No records yet</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl border border-white/10 bg-white/5 p-3"><p className="text-xs uppercase text-slate-500">{label}</p><p className="mt-1 truncate font-semibold">{value}</p></div>;
}

function formatCell(value: any) {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "string" && value.includes("T") && !Number.isNaN(Date.parse(value))) return new Date(value).toLocaleString();
  return String(value);
}
