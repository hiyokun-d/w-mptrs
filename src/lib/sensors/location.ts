"use client";

import { create } from "zustand";

// Where you are and which way you face, from every sensor the browser has:
//   GPS          watchPosition, smoothed by a Kalman filter whose process
//                noise follows how you move (still · walking · in a vehicle)
//   compass      deviceorientationabsolute (Android) / webkitCompassHeading
//                (iOS), corrected for screen rotation, low-passed on the circle
//   motion       devicemotion: accelerometer spread tells still from walking,
//                so a phone lying on a table stops drifting around
//   GPS course   when moving faster than a brisk walk, the direction of travel
//                beats the compass (a phone in a pocket points anywhere)
//   battery      low and not charging: drop to network positioning

export interface Fix {
  lat: number;
  lng: number;
  /** 1-sigma radius in metres, after filtering */
  acc: number;
  /** m/s, from GPS or from successive fixes */
  speed: number | null;
  at: number;
}

export type Activity = "still" | "walk" | "vehicle";
export type CompassState = "off" | "on" | "needs-permission" | "unavailable";

interface Sensors {
  fix: Fix | null;
  /** degrees clockwise from north, fused */
  heading: number | null;
  headingSrc: "gps" | "compass" | null;
  activity: Activity | null;
  geo: "idle" | "waiting" | "on" | "denied" | "unavailable";
  compass: CompassState;
  lowPower: boolean;
}

export const useSensors = create<Sensors>()(() => ({
  fix: null,
  heading: null,
  headingSrc: null,
  activity: null,
  geo: "idle",
  compass: "off",
  lowPower: false,
}));

const set = (p: Partial<Sensors>) => useSensors.setState(p);

// ── Kalman filter on position (metres of variance, degrees of state) ─────
const kf = { lat: 0, lng: 0, v: -1, t: 0 };
/** process noise, m/s: how fast the true position may wander */
const Q: Record<Activity, number> = { still: 0.3, walk: 2.5, vehicle: 14 };

function filter(lat: number, lng: number, acc: number, t: number, q: number) {
  const a = Math.max(3, acc);
  if (kf.v < 0) {
    Object.assign(kf, { lat, lng, v: a * a, t });
    return;
  }
  const dt = Math.max(0, (t - kf.t) / 1000);
  kf.v += dt * q * q;
  kf.t = t;
  const k = kf.v / (kf.v + a * a);
  kf.lat += k * (lat - kf.lat);
  kf.lng += k * (lng - kf.lng);
  kf.v *= 1 - k;
}

const metres = (aLat: number, aLng: number, bLat: number, bLng: number) =>
  Math.hypot(
    (bLng - aLng) * Math.cos((aLat * Math.PI) / 180) * 111_320,
    (bLat - aLat) * 110_570,
  );

// ── heading fusion ────────────────────────────────────────────────────────
let compassDeg: number | null = null;
let compassAt = 0;
let gpsCourse: number | null = null;
let gpsSpeed = 0;
// smoothed unit vector
let hx = 0;
let hy = 0;
let lastPushed: number | null = null;
let lastPushAt = 0;

function fuse(now = performance.now()) {
  const moving = gpsSpeed > 2.2 && gpsCourse != null;
  const fresh = compassDeg != null && now - compassAt < 3000;
  const src = moving
    ? "gps"
    : fresh
      ? "compass"
      : gpsCourse != null
        ? "gps"
        : null;
  const target =
    src === "gps" ? gpsCourse : src === "compass" ? compassDeg : null;
  if (target == null) return;
  const r = (target * Math.PI) / 180;
  // compass jitters, so it is smoothed harder than the GPS course
  const a = src === "compass" ? 0.18 : 0.5;
  if (hx === 0 && hy === 0) {
    hx = Math.sin(r);
    hy = Math.cos(r);
  } else {
    hx += a * (Math.sin(r) - hx);
    hy += a * (Math.cos(r) - hy);
  }
  const h = ((Math.atan2(hx, hy) * 180) / Math.PI + 360) % 360;
  // React only hears about it ~10 times a second, and only for a real turn
  const diff =
    lastPushed == null ? 360 : Math.abs(((h - lastPushed + 540) % 360) - 180);
  if (diff < 2.5 || now - lastPushAt < 100) return;
  lastPushed = h;
  lastPushAt = now;
  set({ heading: h, headingSrc: src });
}

const screenAngle = () =>
  (typeof screen !== "undefined" && screen.orientation?.angle) ||
  (typeof window !== "undefined" &&
    (window as unknown as { orientation?: number }).orientation) ||
  0;

/** tilt-compensated heading of the screen's top edge */
function headingFrom(alpha: number, beta: number, gamma: number) {
  // held upright (looking through the camera), the flat formula breaks
  // down; use the rotation matrix's projection of the device's -z axis
  if (Math.abs(beta) > 65) {
    const d = Math.PI / 180;
    const [x, y, z] = [beta * d, gamma * d, alpha * d];
    const vx =
      -Math.cos(z) * Math.sin(y) - Math.sin(z) * Math.sin(x) * Math.cos(y);
    const vy =
      -Math.sin(z) * Math.sin(y) + Math.cos(z) * Math.sin(x) * Math.cos(y);
    return ((Math.atan2(vx, vy) * 180) / Math.PI + 360) % 360;
  }
  return (360 - alpha) % 360;
}

function onOrientation(e: DeviceOrientationEvent) {
  const ios = (e as DeviceOrientationEvent & { webkitCompassHeading?: number })
    .webkitCompassHeading;
  let h: number | null = null;
  if (typeof ios === "number" && !Number.isNaN(ios)) h = ios;
  else if (e.absolute && e.alpha != null)
    h = headingFrom(e.alpha, e.beta ?? 0, e.gamma ?? 0);
  if (h == null) return;
  compassDeg = (h + screenAngle() + 360) % 360;
  compassAt = performance.now();
  if (useSensors.getState().compass !== "on") set({ compass: "on" });
  fuse();
}

// ── accelerometer: still or walking ──────────────────────────────────────
const accBuf: number[] = [];
let lastAct = 0;
function onMotion(e: DeviceMotionEvent) {
  const g = e.accelerationIncludingGravity;
  if (!g || g.x == null || g.y == null || g.z == null) return;
  accBuf.push(Math.hypot(g.x, g.y, g.z));
  if (accBuf.length > 60) accBuf.shift();
  const now = performance.now();
  if (now - lastAct < 1000 || accBuf.length < 30) return;
  lastAct = now;
  const mean = accBuf.reduce((s, x) => s + x, 0) / accBuf.length;
  const sd = Math.sqrt(
    accBuf.reduce((s, x) => s + (x - mean) ** 2, 0) / accBuf.length,
  );
  let act: Activity;
  if (gpsSpeed > 6) act = "vehicle";
  else if (sd > 0.9) act = "walk";
  else if (sd < 0.12 && gpsSpeed < 1) act = "still";
  else
    act = gpsSpeed > 3 ? "vehicle" : (useSensors.getState().activity ?? "walk");
  if (act !== useSensors.getState().activity) set({ activity: act });
}

// ── GPS ───────────────────────────────────────────────────────────────────
let watchId: number | null = null;
let prev: { lat: number; lng: number; at: number } | null = null;

function onPosition(p: GeolocationPosition) {
  const { latitude: lat, longitude: lng, accuracy, speed, heading } = p.coords;
  const t = p.timestamp || Date.now();
  // a wild jump with poor accuracy is a cell-tower fix, not you moving
  if (prev && kf.v > 0) {
    const d = metres(kf.lat, kf.lng, lat, lng);
    const dt = Math.max(1, (t - prev.at) / 1000);
    if (d / dt > 70 && accuracy > 150) return;
  }
  const act =
    useSensors.getState().activity ??
    (speed != null && speed > 6 ? "vehicle" : "walk");
  filter(lat, lng, accuracy, t, Q[act]);

  let v = speed != null && speed >= 0 ? speed : null;
  if (v == null && prev) {
    const dt = (t - prev.at) / 1000;
    if (dt > 0.5) v = metres(prev.lat, prev.lng, lat, lng) / dt;
  }
  gpsSpeed = v ?? 0;
  if (heading != null && !Number.isNaN(heading) && gpsSpeed > 1)
    gpsCourse = heading;
  else if (prev && gpsSpeed > 1.5) {
    const dx = (lng - prev.lng) * Math.cos((lat * Math.PI) / 180);
    const dy = lat - prev.lat;
    gpsCourse = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  }
  prev = { lat, lng, at: t };

  // sitting still: hold the dot unless the fix really moved away
  const cur = useSensors.getState().fix;
  if (
    cur &&
    act === "still" &&
    metres(cur.lat, cur.lng, kf.lat, kf.lng) < Math.max(4, accuracy / 3)
  )
    return;
  set({
    fix: {
      lat: kf.lat,
      lng: kf.lng,
      acc: Math.sqrt(kf.v),
      speed: v,
      at: t,
    },
    geo: "on",
  });
  fuse();
}

function onGeoError(e: GeolocationPositionError) {
  if (e.code === e.PERMISSION_DENIED) set({ geo: "denied" });
  else if (!useSensors.getState().fix) set({ geo: "waiting" });
}

function watch(high: boolean) {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = navigator.geolocation.watchPosition(onPosition, onGeoError, {
    enableHighAccuracy: high,
    maximumAge: high ? 1000 : 15_000,
    timeout: 20_000,
  });
}

// ── lifecycle ─────────────────────────────────────────────────────────────
let users = 0;
let stopBattery: (() => void) | null = null;
const orientEvent = () =>
  "ondeviceorientationabsolute" in window
    ? "deviceorientationabsolute"
    : "deviceorientation";

function listenCompass() {
  window.addEventListener(orientEvent(), onOrientation as EventListener);
  window.addEventListener("devicemotion", onMotion);
}

type PermissionCtor = { requestPermission?: () => Promise<string> };

/** start everything that needs no tap; returns a stop function */
export function startSensors(): () => void {
  users++;
  if (users === 1) {
    if (!("geolocation" in navigator)) set({ geo: "unavailable" });
    else {
      set({ geo: useSensors.getState().fix ? "on" : "waiting" });
      watch(true);
    }
    if (typeof DeviceOrientationEvent === "undefined")
      set({ compass: "unavailable" });
    else if (
      typeof (DeviceOrientationEvent as unknown as PermissionCtor)
        .requestPermission === "function"
    )
      // iOS: the compass needs a tap first (enableCompass)
      set({ compass: "needs-permission" });
    else listenCompass();

    const nav = navigator as Navigator & {
      getBattery?: () => Promise<
        EventTarget & { level: number; charging: boolean }
      >;
    };
    void nav.getBattery?.().then((b) => {
      const check = () => {
        const low = b.level < 0.15 && !b.charging;
        if (low !== useSensors.getState().lowPower) {
          set({ lowPower: low });
          if (watchId != null) watch(!low);
        }
      };
      check();
      b.addEventListener("levelchange", check);
      b.addEventListener("chargingchange", check);
      stopBattery = () => {
        b.removeEventListener("levelchange", check);
        b.removeEventListener("chargingchange", check);
      };
    });
  }
  return () => {
    users = Math.max(0, users - 1);
    if (users) return;
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    window.removeEventListener(orientEvent(), onOrientation as EventListener);
    window.removeEventListener("devicemotion", onMotion);
    stopBattery?.();
    stopBattery = null;
    kf.v = -1;
    prev = null;
    set({
      geo: "idle",
      compass:
        useSensors.getState().compass === "on"
          ? "off"
          : useSensors.getState().compass,
    });
  };
}

/** iOS: ask for compass + motion; must run inside a tap */
export async function enableCompass(): Promise<boolean> {
  const O = DeviceOrientationEvent as unknown as PermissionCtor;
  const M =
    typeof DeviceMotionEvent !== "undefined"
      ? (DeviceMotionEvent as unknown as PermissionCtor)
      : null;
  try {
    const [o] = await Promise.all([
      O.requestPermission?.() ?? "granted",
      M?.requestPermission?.().catch(() => "denied") ?? "granted",
    ]);
    if (o !== "granted") {
      set({ compass: "unavailable" });
      return false;
    }
    listenCompass();
    set({ compass: "off" });
    return true;
  } catch {
    set({ compass: "unavailable" });
    return false;
  }
}

export { metres };
