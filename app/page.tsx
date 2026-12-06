"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createUserWithEmailAndPassword, onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from "firebase/auth";
import { onValue, ref, set, update } from "firebase/database";
import { auth, db } from "@/lib/firebase";

type SlotState = "FREE" | "OCC" | "UNKNOWN";
type GateState = "OPEN" | "CLOSED" | "UNKNOWN";
type LogEntry = { id: number; time: string; direction: "system" | "in" | "out"; message: string; tone?: "good" | "bad" | "warning" };
type ParkingStatus = { event: string; free: number; s1: Exclude<SlotState, "UNKNOWN">; s2: Exclude<SlotState, "UNKNOWN">; flame: "OK" | "ALERT"; updatedAt: number };
type ActuatorCommand = "STATUS" | "ENTRY:OPEN" | "ENTRY:CLOSE" | "EXIT:OPEN" | "EXIT:CLOSE";
type FirebaseCommand = { id: string; action: string; createdAt: number };
type DeviceRecord = Record<string, unknown>;
type DeviceAlert = { id: string; deviceId: string; deviceName: string; message: string; createdAt: number; active: boolean };
type DeviceAck = { id: string; status: string; message?: string; updatedAt?: number };
type DeviceView = {
  id: string;
  name: string;
  student: string;
  event: string;
  lastSeen: number;
  online: boolean;
  readings: Record<string, string | number | boolean>;
  activeAlerts: string[];
  armed: boolean;
};
type SerialPortLike = {
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  getInfo: () => { usbVendorId?: number; usbProductId?: number };
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
};
type SerialNavigator = Navigator & { serial?: { requestPort: () => Promise<SerialPortLike>; addEventListener: (type: string, listener: EventListener) => void; removeEventListener: (type: string, listener: EventListener) => void } };

const initialStatus: ParkingStatus = { event: "WAITING FOR DATA", free: 0, s1: "FREE", s2: "FREE", flame: "OK", updatedAt: 0 };
const genericControls = [
  { name: "LED", actions: ["LED:ON", "LED:OFF"] },
  { name: "Fan", actions: ["FAN:ON", "FAN:OFF"] },
  { name: "Relay", actions: ["RELAY:ON", "RELAY:OFF"] },
  { name: "Servo lock", actions: ["SERVO_LOCK:UNLOCK", "SERVO_LOCK:LOCK"] },
  { name: "Buzzer", actions: ["BUZZER:ON", "BUZZER:OFF"] },
  { name: "Security", actions: ["SYSTEM:ARM", "SYSTEM:DISARM"] },
] as const;

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true as const };
  const paths: Record<string, ReactNode> = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/></>,
    car: <><path d="m5 11 1.4-4.2A2.7 2.7 0 0 1 9 5h6a2.7 2.7 0 0 1 2.6 1.8L19 11"/><path d="M3.5 11h17v7h-17zM6 18v2m12-2v2M6 14h.01M18 14h.01"/></>,
    gate: <><path d="M4 21V5m16 16V5M4 8h16M7 8v3m3-3v3m3-3v3m3-3v3"/><path d="M3 21h18"/></>,
    activity: <><path d="M3 12h4l3-8 4 16 3-8h4"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.1.8-1.1 1.9-1.3-.5a7.5 7.5 0 0 1-1.5.9l-.2 1.4h-2.2l-.3-1.4a7.5 7.5 0 0 1-1.7 0l-.3 1.4H9.8l-.2-1.4a7.5 7.5 0 0 1-1.5-.9l-1.3.5-1.1-1.9 1.1-.8a7.5 7.5 0 0 1-.1-1.7l-1.2-.8 1.1-1.9 1.3.5a7.5 7.5 0 0 1 1.5-.9l.2-1.4h2.2l.3 1.4a7.5 7.5 0 0 1 1.7 0l.3-1.4h2.2l.2 1.4a7.5 7.5 0 0 1 1.5.9l1.3-.5 1.1 1.9-1.1.8a7.5 7.5 0 0 1-.1 1.7Z" transform="translate(-1 -1) scale(1.08)"/></>,
    chevron: <path d="m9 18 6-6-6-6"/>,
    plug: <><path d="M9 7V3m6 4V3M7 7h10v4a5 5 0 0 1-10 0V7Zm5 9v5"/></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.6 9A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 12.4-3"/></>,
    shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></>,
    alert: <><path d="m10.3 3.9-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.1l-8-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 4h.01"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    arrow: <><path d="M7 17 17 7M7 7h10v10"/></>,
  };
  return <svg {...common}>{paths[name] ?? paths.grid}</svg>;
}

function parseStatus(line: string): ParkingStatus | null {
  const freeMatch = line.match(/Free\s*:\s*(\d+)(?:\s*\/\s*2)?/i);
  const s1 = line.match(/S1\s*:\s*(FREE|OCC)/i);
  const s2 = line.match(/S2\s*:\s*(FREE|OCC)/i);
  const flame = line.match(/Flame\s*:\s*(OK|ALERT)/i);
  if (!freeMatch || !s1 || !s2 || !flame) return null;
  return {
    event: line.split("|")[0]?.trim() || "STATUS UPDATE",
    free: Math.min(2, Math.max(0, Number(freeMatch[1]))),
    s1: s1[1].toUpperCase() as ParkingStatus["s1"],
    s2: s2[1].toUpperCase() as ParkingStatus["s2"],
    flame: flame[1].toUpperCase() as "OK" | "ALERT",
    updatedAt: Date.now(),
  };
}

function isParkingStatus(value: unknown): value is ParkingStatus {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<ParkingStatus>;
  return typeof state.event === "string" && typeof state.free === "number" && Number.isFinite(state.free) && state.free >= 0 && state.free <= 2 &&
    (state.s1 === "FREE" || state.s1 === "OCC") && (state.s2 === "FREE" || state.s2 === "OCC") &&
    (state.flame === "OK" || state.flame === "ALERT") && typeof state.updatedAt === "number" && Number.isFinite(state.updatedAt);
}

function isActuatorCommand(value: unknown): value is ActuatorCommand {
  return value === "STATUS" || value === "ENTRY:OPEN" || value === "ENTRY:CLOSE" || value === "EXIT:OPEN" || value === "EXIT:CLOSE";
}

const asRecord = (value: unknown): DeviceRecord => value && typeof value === "object" && !Array.isArray(value) ? value as DeviceRecord : {};

function parseTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1_000_000_000_000 ? value * 1000 : value;
  if (typeof value === "string") {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

function alertFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  return typeof value === "string" && ["ALERT", "DETECTED", "TRUE", "ON", "ACTIVE", "1"].includes(value.trim().toUpperCase());
}

function normalizeDevice(id: string, value: unknown, now: number): DeviceView {
  const root = asRecord(value);
  const state = asRecord(root.state);
  const telemetry = asRecord(root.telemetry);
  const nestedReadings = asRecord(state.readings ?? telemetry.readings ?? root.readings);
  const sensors = asRecord(state.sensors ?? telemetry.sensors ?? root.sensors);
  const values = { ...root, ...telemetry, ...state, ...nestedReadings, ...sensors };
  const lastSeen = Math.max(
    0,
    ...[
      root.lastSeen, telemetry.lastSeen, state.lastSeen, nestedReadings.lastSeen, sensors.lastSeen,
      root.updatedAt, telemetry.updatedAt, state.updatedAt, nestedReadings.updatedAt, sensors.updatedAt,
      root.timestamp, telemetry.timestamp, state.timestamp, nestedReadings.timestamp, sensors.timestamp,
    ].map(parseTimestamp),
  );
  const temperatureValue = values.temperature ?? values.temperatureC ?? values.tempC ?? values.temp;
  const temperature = typeof temperatureValue === "number" ? temperatureValue : Number(temperatureValue);
  const armed = alertFlag(values.armed ?? values.isArmed) || String(values.securityState ?? values.mode ?? "").toUpperCase() === "ARMED";
  const motion = alertFlag(values.motionDetected ?? values.motionAlert ?? values.pirAlert ?? values.motion);
  const flame = alertFlag(values.flameAlert ?? values.flameDetected ?? values.flameStatus) || String(values.flame ?? "").toUpperCase() === "ALERT";
  const gas = alertFlag(values.gasAlert ?? values.gasDetected ?? values.gasStatus ?? values.gas);
  const activeAlerts: string[] = [];
  if (flame) activeAlerts.push("Flame detected");
  if (gas) activeAlerts.push("Gas detected");
  if (Number.isFinite(temperature) && temperature >= 50) activeAlerts.push(`High temperature (${temperature} °C)`);
  if (armed && motion) activeAlerts.push("Motion detected while armed");
  const readings: Record<string, string | number | boolean> = {};
  for (const [key, item] of Object.entries(values)) {
    if (["object", "function", "undefined"].includes(typeof item) || item === null || /commands|actuators|lastSeen|updatedAt|timestamp|event/i.test(key)) continue;
    readings[key] = item as string | number | boolean;
  }
  return {
    id,
    name: String(root.name ?? root.deviceName ?? root.moduleName ?? `Module ${id}`),
    student: String(root.studentName ?? root.student ?? root.ownerName ?? root.owner ?? "Student module"),
    event: String(values.event ?? root.event ?? "Live telemetry"),
    lastSeen,
    online: lastSeen > 0 && now > 0 && Math.max(0, now - lastSeen) <= 20_000,
    readings,
    activeAlerts,
    armed,
  };
}

function normalizeParkingDevice(value: unknown, status: ParkingStatus, now: number): DeviceView {
  const storedDevice = normalizeDevice("parking", value, now);
  const statusTimestamp = parseTimestamp(status.updatedAt);
  if (!statusTimestamp || statusTimestamp <= storedDevice.lastSeen) return storedDevice;
  const root = asRecord(value);
  return normalizeDevice("parking", {
    ...root,
    name: root.name ?? "Parking Controller",
    state: status,
    lastSeen: statusTimestamp,
    updatedAt: statusTimestamp,
  }, now);
}

function describeAuthError(error: unknown): string {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  if (code.includes("operation-not-allowed")) return "Email and password sign-in is not enabled. Enable it in Firebase Console → Authentication → Sign-in method.";
  if (code.includes("invalid-api-key") || code.includes("configuration-not-found")) return "Firebase Authentication is not configured. Check the Firebase project settings and enable the Email/Password provider.";
  if (["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"].some((item) => code.includes(item))) return "Email or password is incorrect. Check your details and try again.";
  if (code.includes("auth/email-already-in-use")) return "An account already exists for this email. Sign in instead.";
  if (code.includes("auth/weak-password")) return "Choose a password with at least 6 characters.";
  if (code.includes("auth/network-request-failed")) return "Could not reach Firebase Authentication. Check your internet connection.";
  return error instanceof Error ? error.message : "Authentication failed. Please try again.";
}

function formatLastSeen(timestamp: number, now: number): string {
  if (!timestamp) return "Never reported";
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < 5_000) return "Just now";
  if (elapsed < 60_000) return `${Math.floor(elapsed / 1000)} sec ago`;
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} min ago`;
  return new Date(timestamp).toLocaleString();
}

function formatReading(value: string | number | boolean): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(1);
  return value;
}

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [createAccount, setCreateAccount] = useState(false);
  const [connected, setConnected] = useState(false);
  const [serialPortLabel, setSerialPortLabel] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [firebaseError, setFirebaseError] = useState("");
  const [firebaseLive, setFirebaseLive] = useState(false);
  const [status, setStatus] = useState<ParkingStatus>(initialStatus);
  const [today, setToday] = useState("");
  const [fireTriggeredAt, setFireTriggeredAt] = useState("");
  const [alarmMuted, setAlarmMuted] = useState(false);
  const [fireOverlayDismissed, setFireOverlayDismissed] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState(false);
  const [gates, setGates] = useState<[GateState, GateState]>(["UNKNOWN", "UNKNOWN"]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [devicesData, setDevicesData] = useState<Record<string, unknown>>({});
  const [deviceAcks, setDeviceAcks] = useState<Record<string, DeviceAck>>({});
  const [commandFeedback, setCommandFeedback] = useState<Record<string, { id: string; message: string; at: number }>>({});
  const [alertHistory, setAlertHistory] = useState<DeviceAlert[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [clockNow, setClockNow] = useState(0);
  const devicesInitializedRef = useRef(false);
  const previousDeviceOnlineRef = useRef<Record<string, boolean>>({});
  const activeAlertKeysRef = useRef<Set<string>>(new Set());
  const portRef = useRef<SerialPortLike | null>(null);
  const serialConnectedAtRef = useRef(0);
  const lastProcessedCommandIdRef = useRef("");
  const commandSequenceRef = useRef(0);
  const lastBridgeCommandRef = useRef<{ action: string; id: string } | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const writerRef = useRef<WritableStreamDefaultWriter<Uint8Array> | null>(null);
  const keepReadingRef = useRef(false);
  const logId = useRef(0);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const encoderRef = useRef(new TextEncoder());
  const lastFlameRef = useRef<ParkingStatus["flame"]>("OK");
  const latestParkingStatusRef = useRef<ParkingStatus>(initialStatus);
  const latestStatusTimestampRef = useRef(0);
  const fireNotificationBodyRef = useRef("");
  const notificationPermissionRef = useRef<NotificationPermission>("default");
  const notificationRef = useRef<Notification | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const alarmIntervalRef = useRef<number | null>(null);
  const alarmOscillatorsRef = useRef<OscillatorNode[]>([]);
  const alarmGainRef = useRef<GainNode | null>(null);
  const alarmMutedRef = useRef(false);
  const recoveryTimerRef = useRef<number | null>(null);

  const addLog = useCallback((direction: LogEntry["direction"], message: string, tone?: LogEntry["tone"]) => {
    const now = new Date();
    const time = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    setLogs((items) => [...items.slice(-59), { id: ++logId.current, time, direction, message, tone }]);
  }, []);

  const handleAuthSubmit = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission().then((permission) => {
        notificationPermissionRef.current = permission;
        if (permission === "granted" && lastFlameRef.current === "ALERT" && !notificationRef.current) {
          notificationRef.current = new Notification("FIRE ALERT - Smart Parking", { body: fireNotificationBodyRef.current, tag: "smart-parking-fire-alert", requireInteraction: true });
        }
      }).catch(() => undefined);
    } else if (typeof Notification !== "undefined") {
      notificationPermissionRef.current = Notification.permission;
    }
    try {
      if (createAccount) await createUserWithEmailAndPassword(auth, email.trim(), password);
      else await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      setAuthError(describeAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  }, [createAccount, email, password]);

  useEffect(() => onAuthStateChanged(auth, (nextUser) => {
    setUser(nextUser);
    setAuthLoading(false);
    setAuthError("");
  }, (err) => {
    setAuthError(describeAuthError(err));
    setAuthLoading(false);
  }), []);

  const stopAlarm = useCallback(() => {
    if (alarmIntervalRef.current !== null) {
      window.clearInterval(alarmIntervalRef.current);
      alarmIntervalRef.current = null;
    }
    for (const oscillator of alarmOscillatorsRef.current) {
      try { oscillator.stop(); } catch { /* The oscillator may already be stopped. */ }
      oscillator.disconnect();
    }
    alarmOscillatorsRef.current = [];
    alarmGainRef.current?.disconnect();
    alarmGainRef.current = null;
  }, []);

  useEffect(() => {
    const unlockAudio = () => {
      if (!("AudioContext" in window)) return;
      try {
        const context = audioContextRef.current ?? new AudioContext();
        audioContextRef.current = context;
        if (context.state === "suspended") void context.resume().catch(() => undefined);
      } catch { /* Audio may be unavailable; the visual alert remains active. */ }
    };
    document.addEventListener("pointerdown", unlockAudio, { once: true, capture: true });
    return () => document.removeEventListener("pointerdown", unlockAudio, true);
  }, []);

  useEffect(() => {
    if (status.flame !== "ALERT" || fireOverlayDismissed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFireOverlayDismissed(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [status.flame, fireOverlayDismissed]);

  const startAlarm = useCallback(() => {
    stopAlarm();
    const context = audioContextRef.current;
    if (!context || alarmMutedRef.current) return;
    if (context.state === "suspended") void context.resume().catch(() => undefined);
    const master = context.createGain();
    const filter = context.createBiquadFilter();
    const primary = context.createOscillator();
    const harmonic = context.createOscillator();
    filter.type = "lowpass";
    filter.frequency.value = 1800;
    master.gain.value = 0.0001;
    primary.type = "sawtooth";
    harmonic.type = "square";
    primary.connect(filter);
    harmonic.connect(filter);
    filter.connect(master);
    master.connect(context.destination);
    primary.start();
    harmonic.start();
    alarmOscillatorsRef.current = [primary, harmonic];
    alarmGainRef.current = master;
    const pulse = () => {
      if (context.state === "suspended") void context.resume().catch(() => undefined);
      const now = context.currentTime;
      for (const offset of [0, 0.42, 0.84]) {
        const start = now + offset;
        primary.frequency.cancelScheduledValues(start);
        harmonic.frequency.cancelScheduledValues(start);
        primary.frequency.setValueAtTime(780, start);
        primary.frequency.linearRampToValueAtTime(1150, start + 0.26);
        primary.frequency.linearRampToValueAtTime(780, start + 0.4);
        harmonic.frequency.setValueAtTime(820, start);
        harmonic.frequency.linearRampToValueAtTime(1200, start + 0.26);
        harmonic.frequency.linearRampToValueAtTime(820, start + 0.4);
        master.gain.setValueAtTime(0.0001, start);
        master.gain.linearRampToValueAtTime(0.12, start + 0.025);
        master.gain.setValueAtTime(0.12, start + 0.32);
        master.gain.linearRampToValueAtTime(0.0001, start + 0.4);
      }
    };
    pulse();
    alarmIntervalRef.current = window.setInterval(pulse, 2000);
  }, [stopAlarm]);

  const toggleAlarm = useCallback(() => {
    const muted = !alarmMutedRef.current;
    alarmMutedRef.current = muted;
    setAlarmMuted(muted);
    if (muted) stopAlarm();
    else if (lastFlameRef.current === "ALERT") startAlarm();
  }, [startAlarm, stopAlarm]);

  const showNativeFireNotification = useCallback(() => {
    if (notificationPermissionRef.current !== "granted" || !("Notification" in window) || lastFlameRef.current !== "ALERT" || notificationRef.current) return;
    notificationRef.current = new Notification("FIRE ALERT - Smart Parking", {
      body: fireNotificationBodyRef.current,
      tag: "smart-parking-fire-alert",
      requireInteraction: true,
    });
  }, []);

  const handleFireState = useCallback((next: ParkingStatus) => {
    if (next.updatedAt < latestStatusTimestampRef.current) {
      addLog("system", `Ignored stale parking status (${next.updatedAt}); latest received status is ${latestStatusTimestampRef.current}.`, "warning");
      return;
    }
    latestStatusTimestampRef.current = next.updatedAt;
    latestParkingStatusRef.current = next;
    const previousFlame = lastFlameRef.current;
    lastFlameRef.current = next.flame;
    setStatus(next);

    if (next.flame === "ALERT") {
      setGates(["OPEN", "OPEN"]);
      setRecoveryNotice(false);
      if (recoveryTimerRef.current !== null) window.clearTimeout(recoveryTimerRef.current);
      if (previousFlame !== "ALERT") {
        setFireOverlayDismissed(false);
        const triggeredAt = new Date();
        const timestamp = triggeredAt.toLocaleString();
        const message = "FIRE DETECTED IN PARKING LOT! Entry and exit gates have been automatically opened for emergency evacuation.";
        fireNotificationBodyRef.current = `${message} Both gates are in emergency open mode. Triggered: ${timestamp}`;
        setFireTriggeredAt(timestamp);
        setAlarmMuted(false);
        alarmMutedRef.current = false;
        addLog("system", "Fire alert received. Arduino is opening both gates.", "bad");
        startAlarm();
        showNativeFireNotification();
      }
      if (/ENTRY\s+OPEN/i.test(next.event)) setGates((v) => ["OPEN", v[1]]);
      if (/EXIT\s+OPEN/i.test(next.event)) setGates((v) => [v[0], "OPEN"]);
      return;
    }

    if (previousFlame === "ALERT") {
      setFireOverlayDismissed(false);
      stopAlarm();
      notificationRef.current?.close();
      notificationRef.current = null;
      addLog("system", "Fire alert cleared — system returned to normal", "good");
      setRecoveryNotice(true);
      recoveryTimerRef.current = window.setTimeout(() => setRecoveryNotice(false), 6500);
    }
    if (/ENTRY\s+OPEN/i.test(next.event)) setGates((v) => ["OPEN", v[1]]);
    if (/ENTRY\s+CLOSE/i.test(next.event)) setGates((v) => ["CLOSED", v[1]]);
    if (/EXIT\s+OPEN/i.test(next.event)) setGates((v) => [v[0], "OPEN"]);
    if (/EXIT\s+CLOSE/i.test(next.event)) setGates((v) => [v[0], "CLOSED"]);
  }, [addLog, showNativeFireNotification, startAlarm, stopAlarm]);

  const disconnect = useCallback(async (reason?: string) => {
    keepReadingRef.current = false;
    const reader = readerRef.current;
    readerRef.current = null;
    if (reader) {
      try { await reader.cancel(); } catch { /* The device may already be gone. */ }
      try { reader.releaseLock(); } catch { /* The read loop may have released it. */ }
    }
    const writer = writerRef.current;
    writerRef.current = null;
    if (writer) {
      try { writer.releaseLock(); } catch { /* The port may already be closed. */ }
    }
    const port = portRef.current;
    portRef.current = null;
    if (port) {
      try { await port.close(); } catch { /* A removed or busy port may reject close. */ }
    }
    setConnected(false);
    setSerialPortLabel("");
    if (reason) addLog("system", reason, "warning");
  }, [addLog]);

  const handleLogout = useCallback(async () => {
    setAuthError("");
    try {
      await disconnect("Signed out.");
      await signOut(auth);
    } catch (err) {
      setAuthError(describeAuthError(err));
    }
  }, [disconnect]);

  const writeSerialCommand = useCallback(async (command: string, commandId = "", deviceId = "parking") => {
    const writer = writerRef.current;
    if (!writer || !connected) {
      addLog("system", "Connect to the controller before sending commands.", "warning");
      return;
    }
    if (lastFlameRef.current === "ALERT" && command !== "STATUS" && /(?:ENTRY|EXIT):(?:OPEN|CLOSE)/.test(command)) {
      addLog("system", "Actuator command ignored while fire emergency mode is active.", "warning");
      return;
    }
    try {
      await writer.write(encoderRef.current.encode(`${command}\n`));
      addLog("out", command, "good");
      lastBridgeCommandRef.current = { action: command, id: commandId };
      setCommandFeedback((current) => ({ ...current, [deviceId]: { id: commandId, message: "Forwarded to local serial bridge · awaiting device response", at: Date.now() } }));
      if (command === "ENTRY:OPEN") setGates((v) => ["OPEN", v[1]]);
      if (command === "ENTRY:CLOSE") setGates((v) => ["CLOSED", v[1]]);
      if (command === "EXIT:OPEN") setGates((v) => [v[0], "OPEN"]);
      if (command === "EXIT:CLOSE") setGates((v) => [v[0], "CLOSED"]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Serial write failed.";
      setError(`Command could not be sent: ${message}`);
      addLog("system", `Send failed: ${message}`, "bad");
      await disconnect("Connection lost while sending a command.");
    }
  }, [addLog, connected, disconnect]);

  const sendActuatorCommand = useCallback(async (action: ActuatorCommand) => {
    const createdAt = Date.now();
    const command: FirebaseCommand = { id: `cmd_${createdAt}_${++commandSequenceRef.current}`, action, createdAt };
    try {
      await Promise.all([
        set(ref(db, "parking/commands/lastCommand"), command),
        set(ref(db, "devices/parking/commands/lastCommand"), command),
      ]);
      setCommandFeedback((current) => ({ ...current, parking: { id: command.id, message: "Queued in Firebase · waiting for local bridge", at: createdAt } }));
      addLog("out", `${action} · queued to Firebase`, "good");
      setFirebaseError("");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not publish actuator command to Firebase.";
      setFirebaseError(`Firebase command failed: ${message}`);
      addLog("system", `Firebase command failed: ${message}`, "bad");
    }
  }, [addLog]);

  const sendDeviceCommand = useCallback(async (deviceId: string, action: string) => {
    if (!/^[A-Z][A-Z0-9_]*:(?:ON|OFF|OPEN|CLOSE|LOCK|UNLOCK|ARM|DISARM|TOGGLE)$/.test(action)) {
      setFirebaseError("Unsupported device command format.");
      return;
    }
    const createdAt = Date.now();
    const command = { id: `cmd_${createdAt}_${++commandSequenceRef.current}`, action, createdAt };
    try {
      await set(ref(db, `devices/${deviceId}/commands/lastCommand`), command);
      setCommandFeedback((current) => ({ ...current, [deviceId]: { id: command.id, message: connected ? "Queued · waiting for bridge delivery" : "Sent to Firebase · waiting for device acknowledgment", at: createdAt } }));
      addLog("out", `${deviceId}: ${action} · queued to Firebase`, "good");
      setFirebaseError("");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not publish device command.";
      setFirebaseError(`Firebase command failed: ${message}`);
      addLog("system", `Command for ${deviceId} failed: ${message}`, "bad");
    }
  }, [addLog, connected]);

  const readPort = useCallback(async (port: SerialPortLike) => {
    let buffer = "";
    const decoder = new TextDecoder();
    while (keepReadingRef.current && port.readable) {
      const reader = port.readable.getReader();
      readerRef.current = reader;
      try {
        while (keepReadingRef.current) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            addLog("in", line);
            const flameMatch = line.match(/Flame\s*:\s*(OK|ALERT)/i);
            const next = parseStatus(line) ?? (flameMatch ? {
              ...latestParkingStatusRef.current,
              event: line,
              flame: flameMatch[1].toUpperCase() as ParkingStatus["flame"],
              updatedAt: Date.now(),
            } : null);
            if (!next) {
              addLog("system", "Received an unrecognized status line.", "warning");
              continue;
            }
            if (flameMatch && !/Free\s*:/i.test(line)) {
              addLog("system", `Accepted standalone flame sensor update: ${next.flame}.`, next.flame === "ALERT" ? "bad" : "good");
            }
            handleFireState(next);
            const writes = Promise.all([
              set(ref(db, "parking/state"), next),
              update(ref(db, "devices/parking"), { name: "Parking Controller", state: next, lastSeen: next.updatedAt, updatedAt: next.updatedAt }),
            ]);
            void writes.then(() => setFirebaseError("")).catch((err: unknown) => {
              const message = err instanceof Error ? err.message : "Could not sync Arduino state to Firebase.";
              setFirebaseError(`Firebase state sync failed: ${message}`);
              addLog("system", `Firebase state sync failed: ${message}`, "bad");
            });
            const pending = lastBridgeCommandRef.current;
            if (pending) {
              const expectedEvent: Record<string, RegExp> = {
                "ENTRY:OPEN": /ENTRY\s+OPEN/i,
                "ENTRY:CLOSE": /ENTRY\s+CLOSE/i,
                "EXIT:OPEN": /EXIT\s+OPEN/i,
                "EXIT:CLOSE": /EXIT\s+CLOSE/i,
                STATUS: /.*/,
              };
              if (expectedEvent[pending.action]?.test(next.event)) {
                setCommandFeedback((current) => ({ ...current, parking: { id: pending.id, message: `Arduino acknowledged: ${next.event}`, at: Date.now() } }));
                lastBridgeCommandRef.current = null;
              }
            }
          }
        }
      } catch (err) {
        if (keepReadingRef.current) {
          const message = err instanceof Error ? err.message : "Serial connection was interrupted.";
          setError(`Connection interrupted: ${message}`);
          addLog("system", `Connection interrupted: ${message}`, "bad");
        }
      } finally {
        if (readerRef.current === reader) readerRef.current = null;
        try { reader.releaseLock(); } catch { /* Reader lock already released. */ }
      }
      if (keepReadingRef.current) break;
    }
    if (keepReadingRef.current) await disconnect("Controller disconnected.");
  }, [addLog, disconnect, handleFireState]);

  const connect = useCallback(async () => {
    const serial = (navigator as SerialNavigator).serial;
    setError("");
    if (!serial) {
      setError("Web Serial is unavailable. Use the latest Chrome or Edge on desktop, served over HTTPS or localhost.");
      addLog("system", "Web Serial API is not supported by this browser.", "bad");
      return;
    }
    setConnecting(true);
    if ("Notification" in window) {
      notificationPermissionRef.current = Notification.permission;
      if (Notification.permission === "default") {
        void Notification.requestPermission().then((permission) => {
          notificationPermissionRef.current = permission;
          if (permission === "granted") showNativeFireNotification();
        }).catch(() => { notificationPermissionRef.current = "denied"; });
      }
    }
    if (!audioContextRef.current && "AudioContext" in window) {
      try {
        audioContextRef.current = new AudioContext();
        void audioContextRef.current.resume().catch(() => undefined);
      } catch { /* Audio may be unavailable; the visual and native alerts remain active. */ }
    }
    try {
      const port = await serial.requestPort();
      await port.open({ baudRate: 9600 });
      portRef.current = port;
      const portInfo = port.getInfo();
      const usbIds = portInfo.usbVendorId !== undefined && portInfo.usbProductId !== undefined
        ? `USB ${portInfo.usbVendorId.toString(16).padStart(4, "0")}:${portInfo.usbProductId.toString(16).padStart(4, "0")}`
        : "Selected serial port";
      setSerialPortLabel(usbIds);
      if (!port.writable || !port.readable) throw new Error("The selected port did not expose a readable and writable stream.");
      const writer = port.writable.getWriter();
      writerRef.current = writer;
      serialConnectedAtRef.current = Date.now();
      setConnected(true);
      keepReadingRef.current = true;
      addLog("system", "Bluetooth serial link opened at 9600 baud.", "good");
      void writer.write(encoderRef.current.encode("STATUS\n")).then(() => addLog("out", "STATUS", "good")).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : "Could not request controller status.";
        setError(message);
        addLog("system", message, "bad");
      });
      void readPort(port);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not connect to the serial port.";
      const canceled = (err instanceof DOMException && err.name === "NotFoundError") || /cancel|no port selected by the user/i.test(message);
      if (canceled) addLog("system", "Port selection cancelled.");
      else {
        setError(`Connection failed: ${message}`);
        addLog("system", `Connection failed: ${message}`, "bad");
      }
      if (portRef.current) await disconnect("Port setup did not complete.");
    } finally {
      setConnecting(false);
    }
  }, [addLog, readPort, showNativeFireNotification]);

  useEffect(() => {
    const onDisconnect = (event: Event) => {
      const disconnectedPort = event.target as unknown;
      if (portRef.current && disconnectedPort === portRef.current) {
        void disconnect("Bluetooth device disconnected.");
      }
    };
    (navigator as SerialNavigator).serial?.addEventListener("disconnect", onDisconnect);
    return () => {
      (navigator as SerialNavigator).serial?.removeEventListener("disconnect", onDisconnect);
      stopAlarm();
      if (recoveryTimerRef.current !== null) window.clearTimeout(recoveryTimerRef.current);
      notificationRef.current?.close();
      void audioContextRef.current?.close().catch(() => undefined);
      void disconnect();
    };
  }, [disconnect, stopAlarm]);

  useEffect(() => {
    if (!user) {
      setFirebaseLive(false);
      setDevicesData({});
      return;
    }
    const unsubscribeConnection = onValue(
      ref(db, ".info/connected"),
      (snapshot) => {
        const online = snapshot.val() === true;
        setFirebaseLive(online);
        if (online) setFirebaseError("");
      },
      (err) => {
        setFirebaseLive(false);
        setFirebaseError(`Firebase connection error: ${err.message}`);
      },
    );
    const unsubscribeState = onValue(
      ref(db, "parking/state"),
      (snapshot) => {
        const value: unknown = snapshot.val();
        if (value === null) return;
        if (!isParkingStatus(value)) {
          setFirebaseError("Firebase state has an unexpected format.");
          return;
        }
        setFirebaseError("");
        handleFireState(value);
      },
      (err) => setFirebaseError(`Firebase state read failed: ${err.message}`),
    );
    const unsubscribeDevices = onValue(
      ref(db, "devices"),
      (snapshot) => {
        const value = asRecord(snapshot.val());
        setDevicesData(value);
        setFirebaseError("");
      },
      (err) => setFirebaseError(`Device monitor read failed: ${err.message}`),
    );
    return () => {
      unsubscribeConnection();
      unsubscribeState();
      unsubscribeDevices();
    };
  }, [handleFireState, user]);

  useEffect(() => {
    if (!connected || !user) return;
    const relayCommand = (value: unknown, deviceId: string) => {
      const command = asRecord(value);
      if (typeof command.id !== "string" || typeof command.createdAt !== "number" || typeof command.action !== "string") return;
      const isKnownParkingCommand = deviceId === "parking" && isActuatorCommand(command.action);
      const isGenericCommand = command.action === "STATUS" || /^[A-Z][A-Z0-9_]*:(?:ON|OFF|OPEN|CLOSE|LOCK|UNLOCK|ARM|DISARM|TOGGLE)$/.test(command.action);
      if (!isKnownParkingCommand && !isGenericCommand) return;
      if (command.createdAt < serialConnectedAtRef.current || command.id === lastProcessedCommandIdRef.current) return;
      lastProcessedCommandIdRef.current = command.id;
      void writeSerialCommand(command.action, command.id, deviceId);
    };
    const unsubscribeParkingCommand = onValue(
      ref(db, "parking/commands/lastCommand"),
      (snapshot) => relayCommand(snapshot.val(), "parking"),
      (err) => {
        setFirebaseError(`Firebase command listener failed: ${err.message}`);
        addLog("system", `Firebase command listener failed: ${err.message}`, "bad");
      },
    );
    const deviceCommandUnsubscribers = Object.keys(devicesData).map((deviceId) => onValue(
      ref(db, `devices/${deviceId}/commands/lastCommand`),
      (snapshot) => relayCommand(snapshot.val(), deviceId),
      (err) => setFirebaseError(`Command listener for ${deviceId} failed: ${err.message}`),
    ));
    return () => {
      unsubscribeParkingCommand();
      deviceCommandUnsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [addLog, connected, devicesData, user, writeSerialCommand]);

  useEffect(() => {
    if (!user) return;
    const unsubscribers = Object.keys(devicesData).map((deviceId) => onValue(
      ref(db, `devices/${deviceId}/commands/lastAck`),
      (snapshot) => {
        const value = asRecord(snapshot.val());
        if (typeof value.id !== "string" || typeof value.status !== "string") return;
        const ack: DeviceAck = {
          id: value.id,
          status: value.status,
          message: typeof value.message === "string" ? value.message : undefined,
          updatedAt: parseTimestamp(value.updatedAt) || Date.now(),
        };
        setDeviceAcks((current) => ({ ...current, [deviceId]: ack }));
        setCommandFeedback((current) => current[deviceId]?.id === ack.id
          ? { ...current, [deviceId]: { id: ack.id, message: ack.message || `Device acknowledged command: ${ack.status}`, at: ack.updatedAt ?? Date.now() } }
          : current);
      },
      (err) => setFirebaseError(`Acknowledgment listener for ${deviceId} failed: ${err.message}`),
    ));
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, [devicesData, user]);

  useEffect(() => {
    if (!user) return;
    setClockNow(Date.now());
    const interval = window.setInterval(() => setClockNow(Date.now()), 4000);
    return () => window.clearInterval(interval);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const normalized = Object.entries(devicesData).map(([id, value]) => id === "parking" && status.updatedAt > 0
      ? normalizeParkingDevice(value, status, clockNow)
      : normalizeDevice(id, value, clockNow));
    if (!normalized.some((device) => device.id === "parking") && status.updatedAt > 0) {
      normalized.unshift(normalizeDevice("parking", {
        name: "Parking Controller",
        studentName: "Arduino Uno · HC-06",
        state: status,
        lastSeen: status.updatedAt,
      }, clockNow));
    }

    const previousOnline = previousDeviceOnlineRef.current;
    const nextOnline: Record<string, boolean> = {};
    const currentConditions = new Set<string>();
    for (const device of normalized) {
      nextOnline[device.id] = device.online;
      for (const message of device.activeAlerts) currentConditions.add(`${device.id}:${message}`);
      const offlineKey = `${device.id}:Module went offline`;
      if (!device.online && (previousOnline[device.id] === true || activeAlertKeysRef.current.has(offlineKey))) currentConditions.add(offlineKey);
    }

    for (const key of currentConditions) {
      if (activeAlertKeysRef.current.has(key)) continue;
      activeAlertKeysRef.current.add(key);
      const separator = key.indexOf(":");
      const deviceId = key.slice(0, separator);
      const message = key.slice(separator + 1);
      const device = normalized.find((item) => item.id === deviceId);
      const item: DeviceAlert = {
        id: `${deviceId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        deviceId,
        deviceName: device?.name ?? `Module ${deviceId}`,
        message,
        createdAt: Date.now(),
        active: true,
      };
      setAlertHistory((current) => [item, ...current].slice(0, 60));
      addLog("system", `${item.deviceName}: ${message}`, "bad");
      if (!(deviceId === "parking" && message === "Flame detected") && typeof Notification !== "undefined" && Notification.permission === "granted") {
        new Notification(`${item.deviceName} alert`, { body: message, tag: `device-alert-${key}` });
      }
    }
    for (const key of [...activeAlertKeysRef.current]) {
      if (currentConditions.has(key)) continue;
      activeAlertKeysRef.current.delete(key);
      setAlertHistory((current) => current.map((item) => item.deviceId === key.slice(0, key.indexOf(":")) && `${item.deviceId}:${item.message}` === key && item.active ? { ...item, active: false } : item));
      const deviceId = key.slice(0, key.indexOf(":"));
      const device = normalized.find((item) => item.id === deviceId);
      addLog("system", `${device?.name ?? `Module ${deviceId}`}: alert cleared`, "good");
    }
    previousDeviceOnlineRef.current = nextOnline;
  }, [addLog, clockNow, devicesData, status, user]);

  useEffect(() => {
    if (!user && portRef.current) void disconnect();
  }, [disconnect, user]);

  useEffect(() => {
    setToday(new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }));
  }, []);

  useEffect(() => { logEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [logs]);

  const isAlert = status.flame === "ALERT";
  const hasTelemetry = status.updatedAt > 0;
  const occupancy = hasTelemetry ? 2 - status.free : null;
  const monitoredDevices = Object.entries(devicesData).map(([id, value]) => id === "parking" && status.updatedAt > 0
    ? normalizeParkingDevice(value, status, clockNow)
    : normalizeDevice(id, value, clockNow));
  if (!monitoredDevices.some((device) => device.id === "parking") && hasTelemetry) {
    monitoredDevices.unshift(normalizeDevice("parking", { name: "Parking Controller", studentName: "Arduino Uno · HC-06", state: status, lastSeen: status.updatedAt }, clockNow));
  }
  const selectedDevice = monitoredDevices.find((device) => device.id === selectedDeviceId) ?? monitoredDevices[0] ?? null;
  const activeDeviceAlerts = alertHistory.filter((item) => item.active);
  const visibleAlertHistory = alertHistory.slice(0, 8);

  if (authLoading) {
    return <main className="auth-shell"><div className="auth-loading"><span className="spinner" /><span>Checking your secure session…</span></div></main>;
  }

  if (!user) {
    return (
      <main className="auth-shell">
        <div className="auth-decoration auth-decoration-one" /><div className="auth-decoration auth-decoration-two" />
        <section className="auth-card" aria-labelledby="auth-heading">
          <div className="auth-brand"><div className="brand-mark"><Icon name="gate" size={22} /></div><div><div className="brand-name">PARK<span>FLOW</span></div><div className="brand-caption">SMART FACILITY SYSTEM</div></div></div>
          <div className="auth-kicker">SECURE IOT OPERATIONS</div>
          <h1 id="auth-heading">{createAccount ? "Create your account" : "Welcome back"}<span>.</span></h1>
          <p className="auth-copy">Sign in to monitor student modules, live parking sensors, and connected actuators.</p>
          {authError && <div className="auth-error" role="alert"><Icon name="alert" size={16} />{authError}</div>}
          <form className="auth-form" onSubmit={handleAuthSubmit}>
            <label htmlFor="email">Email address</label><input id="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
            <label htmlFor="password">Password</label><input id="password" type="password" autoComplete={createAccount ? "new-password" : "current-password"} minLength={6} required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" />
            <button className="auth-submit" type="submit" disabled={authBusy}>{authBusy ? <><span className="spinner" /> Please wait…</> : createAccount ? "Create account" : "Sign in securely"}</button>
          </form>
          <button className="auth-switch" type="button" onClick={() => { setCreateAccount((value) => !value); setAuthError(""); }}>{createAccount ? "Already registered? Sign in" : "New to ParkFlow? Create an account"}</button>
          <div className="auth-security"><Icon name="shield" size={14} />Firebase Authentication · Encrypted session</div>
        </section>
        <p className="auth-footnote">PARKFLOW CONTROL CENTER <span>·</span> LIVE DEVICE MONITORING</p>
      </main>
    );
  }

  return (
    <main className="dashboard-shell">
      <aside className="sidebar">
        <div className="brand"><div className="brand-mark"><Icon name="gate" size={21} /></div><div><div className="brand-name">PARK<span>FLOW</span></div><div className="brand-caption">SMART FACILITY SYSTEM</div></div></div>
        <div className="nav-label">WORKSPACE</div>
        <nav className="side-nav" aria-label="Main navigation">
          <a className="nav-item active" href="#overview"><Icon name="grid" /><span>Overview</span><span className="nav-active-mark" /></a>
          <a className="nav-item" href="#parking"><Icon name="car" /><span>Parking lot</span></a>
          <a className="nav-item" href="#gates"><Icon name="gate" /><span>Gate control</span></a>
          <a className="nav-item" href="#activity"><Icon name="activity" /><span>Activity log</span></a>
        </nav>
        <div className="sidebar-bottom"><div className={`system-card ${connected ? "online" : ""}`}><div className="system-card-top"><span className="system-pulse" /><span>CONTROLLER</span><span className="system-online">{connected ? "ONLINE" : "OFFLINE"}</span></div><div className="system-device">Arduino Uno <span>·</span> HC-06</div><div className="system-meta">SERIAL · 9600 BAUD</div></div><div className="sidebar-foot"><span>ParkFlow Console</span><span>v1.0.0</span></div></div>
      </aside>

      <section className="main-panel" id="overview">
        <header className="topbar"><div className="breadcrumb"><span>Workspace</span><Icon name="chevron" size={14} /><strong>Overview</strong></div><div className="topbar-right"><div className={`firebase-status ${firebaseLive ? "is-live" : ""}`}><span />Firebase {firebaseLive ? "live" : "offline"}</div><div className={`link-status ${connected ? "is-connected" : ""}`} title={connected ? `Connected serial device: ${serialPortLabel}` : "Local bridge offline"}><span className="status-dot" />{connected ? `Serial · ${serialPortLabel}` : "Local bridge offline"}</div><span className="user-badge" title={user.email ?? "Signed in"}><span>{(user.email?.[0] ?? "U").toUpperCase()}</span><b>{user.email}</b></span><button className="logout-button" onClick={() => void handleLogout()} disabled={authBusy}>Log out</button><button className={`connect-button ${connected ? "disconnect-button" : ""}`} onClick={() => connected ? void disconnect("Disconnected by operator.") : void connect()} disabled={connecting}>{connecting ? <span className="spinner" /> : <Icon name="plug" size={16} />}{connecting ? "Connecting…" : connected ? "Disconnect" : "Connect HC-06"}</button></div></header>
        {isAlert && <div className="fire-banner" role="alert"><div className="fire-icon"><Icon name="alert" size={19} /></div><div><strong>FIRE DETECTED IN PARKING LOT!</strong><span>Entry and exit gates are in emergency open mode · Triggered {fireTriggeredAt}</span></div><span className="fire-live"><i /> LIVE EMERGENCY</span>{fireOverlayDismissed && <button className="show-fire-details" onClick={() => setFireOverlayDismissed(false)}>Show Details</button>}</div>}
        {recoveryNotice && <div className="recovery-toast" role="status"><span>✓</span><div><strong>Fire alert cleared</strong><small>System returned to normal.</small></div></div>}
        <div className="content-wrap">
          {error && <div className="error-banner" role="alert"><Icon name="alert" size={17} /><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
          {firebaseError && <div className="error-banner firebase-error" role="alert"><Icon name="alert" size={17} /><span>{firebaseError}</span><button onClick={() => setFirebaseError("")} aria-label="Dismiss Firebase error">×</button></div>}
          <div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" />LIVE OPERATIONS</div><h1>Good evening<span className="heading-period">.</span></h1><p>Here&apos;s what&apos;s happening at your parking facility right now.</p></div><div className="heading-date"><Icon name="clock" size={15} /><span>{today}</span></div></div>

          {activeDeviceAlerts.length > 0 && <div className="critical-strip" role="alert"><Icon name="alert" size={18} /><div><strong>{activeDeviceAlerts.length} active critical {activeDeviceAlerts.length === 1 ? "alert" : "alerts"}</strong><span>{activeDeviceAlerts.slice(0, 2).map((item) => `${item.deviceName}: ${item.message}`).join(" · ")}</span></div><a href="#alerts">Review alerts</a></div>}

          <section className="device-monitor-section" id="devices"><div className="section-toolbar"><div><div className="section-kicker">REAL-TIME TELEMETRY</div><h2>Student modules &amp; devices</h2><p>Live Firebase updates · online when seen within the last 20 seconds</p></div><span className={`live-count ${firebaseLive ? "connected" : ""}`}><i />{firebaseLive ? "LISTENING LIVE" : "RECONNECTING"}</span></div>
            {monitoredDevices.length === 0 ? <div className="devices-empty"><Icon name="activity" size={22} /><strong>No modules are reporting yet</strong><span>Devices appear here as telemetry is written to <code>/devices</code> or <code>/parking/state</code>.</span></div> : <div className="device-grid">{monitoredDevices.map((device) => {
              const primaryReadings = Object.entries(device.readings).filter(([key]) => /temp|gas|flame|motion|humidity|distance|light|free|^s[12]$/i.test(key)).slice(0, 5);
              return <article className={`device-card ${selectedDevice?.id === device.id ? "selected" : ""}`} key={device.id}>
                <div className="device-card-top"><div className="device-avatar"><Icon name={device.id === "parking" ? "gate" : "activity"} size={17} /></div><span className={`device-online ${device.online ? "online" : "offline"}`}><i />{device.online ? "ONLINE" : "OFFLINE"}</span></div>
                <div className="device-name">{device.name}</div><div className="device-student">{device.student}</div>
                <div className="device-identity"><span>ID</span><code>{device.id}</code><span className="device-last-seen">Last seen {formatLastSeen(device.lastSeen, clockNow)}</span></div>
                <div className="device-readings">{primaryReadings.length ? primaryReadings.map(([key, value]) => <span key={key}><small>{key.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toUpperCase()}</small><b>{formatReading(value)}{/temperature|temp/i.test(key) && typeof value === "number" ? " °C" : ""}</b></span>) : <span className="no-readings">Waiting for sensor readings</span>}</div>
                {device.activeAlerts.length > 0 && <div className="device-alert-tags">{device.activeAlerts.map((alert) => <span key={alert}><Icon name="alert" size={12} />{alert}</span>)}</div>}
                <div className="device-card-bottom"><span className="device-event" title={device.event}>{device.event}</span><button onClick={() => setSelectedDeviceId(device.id)}>{selectedDevice?.id === device.id ? "Selected" : "Open controls"}</button></div>
              </article>;
            })}</div>}
          </section>

          {selectedDevice && <section className="panel device-control-panel" id="device-controls"><div className="panel-heading"><div><div className="section-kicker">DEVICE COMMAND CENTER</div><h2>Controls · {selectedDevice.name}</h2><p>Actions publish to <code>/devices/{selectedDevice.id}/commands/lastCommand</code></p></div><span className={`device-online ${selectedDevice.online ? "online" : "offline"}`}><i />{selectedDevice.online ? "ONLINE" : "OFFLINE"}</span></div>
            <div className="generic-control-grid">{genericControls.map((control) => <div className="generic-control" key={control.name}><span>{control.name}</span><div>{control.actions.map((action) => <button key={action} onClick={() => void sendDeviceCommand(selectedDevice.id, action)} disabled={!firebaseLive}>{action.split(":")[1]}</button>)}</div></div>)}</div>
            <div className="command-feedback"><span className="feedback-light" /><span>{commandFeedback[selectedDevice.id]?.message ?? "Ready to send a device command."}</span>{deviceAcks[selectedDevice.id] && <small>ACK · {deviceAcks[selectedDevice.id].status} · {formatLastSeen(deviceAcks[selectedDevice.id].updatedAt ?? 0, clockNow)}</small>}</div>
          </section>}

          <section className="panel alert-history-panel" id="alerts"><div className="activity-heading"><div><div className="section-kicker">SAFETY MONITOR</div><h2>Critical alerts &amp; history</h2></div><span className={`alert-count ${activeDeviceAlerts.length ? "has-alerts" : ""}`}>{activeDeviceAlerts.length} ACTIVE · {alertHistory.length} RECORDED</span></div>{visibleAlertHistory.length === 0 ? <div className="alert-empty"><Icon name="shield" size={17} /><span>No critical events detected. Device alerts update live.</span></div> : <div className="alert-history-list">{visibleAlertHistory.map((item) => <article className={`alert-history-item ${item.active ? "active" : "cleared"}`} key={item.id}><span className="alert-history-icon"><Icon name={item.active ? "alert" : "shield"} size={14} /></span><div><strong>{item.deviceName} · {item.message}</strong><small>{new Date(item.createdAt).toLocaleString()} · {item.deviceId}</small></div><span className="alert-history-status">{item.active ? "ACTIVE" : "CLEARED"}</span></article>)}</div>}</section>

          <section className="stats-grid" aria-label="Parking summary">
            <article className="stat-card primary-stat"><div className="stat-top"><span className="stat-label">AVAILABLE SPACES</span><span className="stat-icon mint"><Icon name="car" size={18} /></span></div><div className="stat-value">{hasTelemetry ? <>{status.free}<span className="stat-total"> / 2</span></> : <span className="stat-unknown">—<span className="stat-total"> / 2</span></span>}</div><div className="stat-foot"><span className={`mini-indicator ${hasTelemetry && status.free === 0 ? "red" : ""}`} />{hasTelemetry ? status.free === 0 ? "Facility at capacity" : "Ready for arrivals" : "Waiting for controller data"}</div><div className="stat-accent" /></article>
            <article className="stat-card"><div className="stat-top"><span className="stat-label">OCCUPIED SPACES</span><span className="stat-icon blue"><Icon name="activity" size={18} /></span></div><div className="stat-value">{occupancy ?? <span className="stat-unknown">—</span>}<span className="stat-total"> / 2</span></div><div className="stat-foot"><span className="mini-indicator blue-dot" />{hasTelemetry ? "Live sensor count" : "No occupancy data yet"}</div></article>
            <article className="stat-card"><div className="stat-top"><span className="stat-label">GATE STATUS</span><span className="stat-icon lavender"><Icon name="gate" size={18} /></span></div><div className="gate-stat-value">{gates[0] === "UNKNOWN" || gates[1] === "UNKNOWN" ? "Awaiting status" : gates[0] === gates[1] ? `Both ${gates[0].toLowerCase()}` : `Entry ${gates[0].toLowerCase()}`}</div><div className="stat-foot"><span className="mini-indicator blue-dot" />Entry &amp; exit access points</div></article>
          </section>

          <div className="workspace-grid">
          <section className="panel lot-panel" id="parking"><div className="panel-heading"><div><div className="section-kicker">FACILITY OVERVIEW</div><h2>Parking lot</h2><p>Real-time occupancy from your ultrasonic sensors</p></div><div className={`occupancy-pill ${hasTelemetry && status.free === 0 ? "full" : ""}`}><span />{hasTelemetry ? `${status.free} of 2 available` : "Awaiting telemetry"}</div></div>
              <div className="lot-visual"><div className="lot-top-label"><span><i /> ENTRY LANE</span><span className="lane-line" /><span>EXIT LANE <Icon name="arrow" size={13} /></span></div><div className="parking-row">{([status.s1, status.s2] as const).map((slot, index) => <div className={`parking-space ${!hasTelemetry ? "unknown" : slot === "OCC" ? "occupied" : "available"}`} key={index}><div className="space-number">SLOT 0{index + 1}<span className="sensor-live"><i /></span></div><div className="space-art">{!hasTelemetry ? <div className="free-space-mark waiting-mark"><span>···</span><small>NO SIGNAL</small></div> : slot === "OCC" ? <div className="car-illustration"><div className="car-top" /><div className="car-body"><span className="windshield" /><span className="car-grill" /></div><i className="wheel left-wheel" /><i className="wheel right-wheel" /></div> : <div className="free-space-mark"><span>+</span><small>OPEN SPACE</small></div>}</div><div className="space-state"><span className="state-dot" />{!hasTelemetry ? "WAITING" : slot === "OCC" ? "OCCUPIED" : "AVAILABLE"}</div></div>)}</div><div className="lot-bottom-label"><span>← VEHICLE FLOW</span><span className="road-center">· · · · · · · · · · · · · · · ·</span><span>VEHICLE FLOW →</span></div></div>
              <div className="lot-legend"><span><i className="legend-free" />Available</span><span><i className="legend-occupied" />Occupied</span><span><i className="legend-sensor" />Sensor active</span><span className="lot-event">EVENT <b>{status.event}</b></span><span className="last-updated">LAST UPDATED <b>{status.updatedAt ? new Date(status.updatedAt).toLocaleTimeString() : "—"}</b></span></div>
            </section>

            <section className="panel gates-panel" id="gates"><div className="panel-heading"><div><div className="section-kicker">ACCESS MANAGEMENT</div><h2>Gate control</h2><p>Operate entry and exit barriers</p></div><span className="control-lock"><Icon name="shield" size={14} /> FIRE-SAFE</span></div><div className="gate-list">{(["ENTRY", "EXIT"] as const).map((gate, index) => <article className="gate-row" key={gate}><div className="gate-avatar"><Icon name="gate" size={19} /></div><div className="gate-info"><strong>{gate === "ENTRY" ? "Entry gate" : "Exit gate"}</strong><span>{gate === "ENTRY" ? "North entrance · Servo A0" : "South exit · Servo A1"}</span></div><div className={`gate-state ${gates[index] === "OPEN" ? "open" : gates[index] === "CLOSED" ? "closed" : "unknown"}`}><i />{gates[index]}</div><div className="gate-actions"><button className="gate-open" onClick={() => void sendActuatorCommand(`${gate}:OPEN`)} disabled={!firebaseLive || isAlert} aria-label={`Open ${gate.toLowerCase()} gate`}>Open</button><button className="gate-close" onClick={() => void sendActuatorCommand(`${gate}:CLOSE`)} disabled={!firebaseLive || isAlert} aria-label={`Close ${gate.toLowerCase()} gate`}>Close</button></div></article>)}</div><div className="gate-note"><Icon name="shield" size={15} /><span>{isAlert ? "Gate controls are locked during the fire emergency." : firebaseLive ? "Commands route through Firebase to the local serial bridge." : "Waiting for a live Firebase connection."}</span></div></section>
          </div>

          <section className="panel activity-panel" id="activity"><div className="activity-heading"><div><div className="section-kicker">DEVICE COMMUNICATION</div><h2>Live activity</h2></div><div className="activity-actions"><span className="log-count">{logs.length.toString().padStart(2, "0")} EVENTS</span><button className="refresh-button" onClick={() => void sendActuatorCommand("STATUS")} disabled={!firebaseLive}><Icon name="refresh" size={15} /> Refresh status</button></div></div><div className="log-table"><div className="log-header"><span>TIME</span><span>TYPE</span><span>EVENT / MESSAGE</span><span>STATUS</span></div>{logs.length === 0 ? <div className="empty-log"><div className="empty-log-icon"><Icon name="activity" size={19} /></div><strong>No activity yet</strong><span>Connect to Firebase or your Arduino to see real-time events here.</span></div> : <div className="log-rows">{logs.slice().reverse().map((entry) => <div className="log-row" key={entry.id}><span className="log-time">{entry.time}</span><span className={`log-type ${entry.direction}`}>{entry.direction === "in" ? "RECEIVED" : entry.direction === "out" ? "COMMAND" : "SYSTEM"}</span><span className="log-message">{entry.message}</span><span className={`log-result ${entry.tone ?? "neutral"}`}><i />{entry.tone === "bad" ? "ALERT" : entry.tone === "warning" ? "NOTICE" : entry.direction === "system" ? "INFO" : "OK"}</span></div>)}<div ref={logEndRef} /></div>}</div><div className="activity-footer"><span><i className={connected ? "footer-live" : "footer-offline"} />{connected ? "Local serial command bridge active" : "Serial listener inactive"}</span><span>9600 BAUD <b>·</b> UTF-8 <b>·</b> NEWLINE DELIMITED</span></div></section>
          <footer className="page-footer"><span>© 2026 ParkFlow Systems</span><span>Built for safer, smarter parking <span className="footer-heart">♥</span></span></footer>
        </div>
        {isAlert && !fireOverlayDismissed && <div className="emergency-overlay" role="presentation"><section className="emergency-dialog" role="alertdialog" aria-modal="true" aria-labelledby="emergency-title" aria-describedby="emergency-description"><button className="emergency-close" onClick={() => setFireOverlayDismissed(true)} aria-label="Close fire alert details">×</button><div className="emergency-topline"><span className="emergency-icon"><Icon name="alert" size={24} /></span><span className="emergency-live"><i /> ACTIVE EMERGENCY</span></div><div className="emergency-kicker">PARKING FACILITY SAFETY SYSTEM</div><h2 id="emergency-title">FIRE DETECTED IN<br />PARKING LOT!</h2><p id="emergency-description">Entry and exit gates have been automatically opened for emergency evacuation.</p><div className="emergency-details"><div><span>ALERT TRIGGERED</span><strong><Icon name="clock" size={15} />{fireTriggeredAt || "Just now"}</strong></div><div><span>GATE OVERRIDE</span><strong className="emergency-gates"><Icon name="gate" size={15} />ENTRY OPEN <b>·</b> EXIT OPEN</strong></div></div><div className="emergency-actions"><button className={`mute-alarm-button ${alarmMuted ? "muted" : ""}`} onClick={toggleAlarm}><span>{alarmMuted ? "♪" : "♫"}</span>{alarmMuted ? "Unmute Alarm" : "Mute Alarm"}</button><button className="dismiss-overlay-button" onClick={() => setFireOverlayDismissed(true)}>Dismiss Overlay</button></div><div className="emergency-footer"><Icon name="shield" size={15} /><span>Emergency mode remains active until the fire sensor clears.</span></div></section></div>}
      </section>
    </main>
  );
}
