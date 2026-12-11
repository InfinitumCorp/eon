import type { DeviceHealth } from "./integrity.ts";

/** Exercise grid position in metres. x grows east, y grows north. */
export interface Point {
  x: number;
  y: number;
}

/** Exercise clearances, not accounts. */
export type Role = "operator" | "teamlead";

/** Emission-control profile worn by a unit. */
export type Profile = "normal" | "reduced" | "silent";

/** Receiver scan plan. Wide listens every tick; economy halves revisit and drain. */
export type ScanMode = "wide" | "economy";

export type EmitterClass =
  | "voice-radio"
  | "data-link"
  | "drone-control"
  | "drone-video"
  | "search-radar"
  | "wideband-noise"
  | "unknown";

/** Signal features the on-device classifier works from. */
export interface Features {
  bandwidthKHz: number;
  hopRateHz: number;
  dutyCycle: number;
  pulsed: boolean;
  /** 0 = structured signal, 1 = noise-like. */
  flatness: number;
}

/** Ground truth for a synthetic emitter. Never sent to the picture. */
export interface EmitterTruth {
  id: string;
  cls: EmitterClass;
  pos: Point;
  freqMHz: number;
  eirpDbm: number;
  features: Features;
  /** Emitters on the same airframe share a platform id. */
  platform?: string;
  /** Active from tick `from` (inclusive) to tick `to` (exclusive). */
  from: number;
  to: number;
}

export interface LinkPath {
  id: string;
  label: string;
  freqMHz: number;
  /** Half-width of the channel in MHz. */
  halfWidthMHz: number;
}

export type LinkStatus = "clear" | "degraded" | "jammed";

export interface LinkState {
  pathId: string;
  pathLabel: string;
  sinrDb: number;
  status: LinkStatus;
  noiseRiseDb: number;
}

export type NavStatus = "assured" | "spoofed";

export interface NavState {
  status: NavStatus;
  source: "gnss" | "inertial";
  /** Distance between GNSS and inertial positions, metres. */
  disagreementM: number;
}

/** Friend-or-foe call for a track. Only drone links are called hostile. */
export type Affiliation = "friendly" | "hostile" | "unknown";

export interface Detection {
  id: string;
  tick: number;
  unitId: string;
  callsign: string;
  track: string;
  freqMHz: number;
  rssiDbm: number;
  bearingDeg: number;
  cls: EmitterClass;
  confidence: number;
  affiliation: Affiliation;
  /** Position the unit reported when it took the bearing. */
  from: Point;
}

export interface Fix {
  track: string;
  cls: EmitterClass;
  affiliation: Affiliation;
  tick: number;
  pos: Point;
  /** Semi-major axis of the 95% error ellipse, metres. */
  errorM: number;
  bearings: number;
}

export type AlertKind = "drone" | "jamming" | "gnss" | "radar" | "engagement" | "power" | "integrity" | "clock";

export type EngagementMethod = "disrupt" | "handoff";

export type EngagementStatus = "requested" | "rejected" | "ordered" | "effective" | "intercepted";

/**
 * A counter-drone engagement. An operator may request one; only the team lead
 * orders it, and only against a located, hostile drone track. The outcome is
 * recorded as an exercise result, not modelled as a signal.
 */
export interface Engagement {
  id: string;
  track: string;
  method: EngagementMethod;
  status: EngagementStatus;
  requestedBy: Role;
  /** Signed-in person who requested it (Cloudflare Access), when known. */
  requestedByPerson: string | null;
  /** Signed-in person who ordered or rejected it, when known. */
  decidedBy: string | null;
  tick: number;
  outcomeTick: number | null;
  text: string;
}

export interface Alert {
  id: string;
  tick: number;
  kind: AlertKind;
  unitId: string | null;
  text: string;
  acked: boolean;
}

export interface UnitView {
  id: string;
  callsign: string;
  pos: Point;
  profile: Profile;
  /** Range at which this unit's own emissions could be picked up, km. 0 when silent. */
  detectableKm: number;
  link: LinkState;
  nav: NavState;
  held: number;
  scan: ScanMode;
  /** Set when power management chose the scan mode rather than a person. */
  scanAuto: boolean;
  batteryPct: number;
  /** Hours left at the current scan mode and profile. */
  enduranceH: number;
  /** On-device integrity outcome: one health score and each check's result. */
  health: DeviceHealth;
  /** Detections withheld from the picture while the device was quarantined. */
  withheld: number;
}

export interface EmitterScore {
  emitter: string;
  cls: EmitterClass;
  track: string | null;
  activeFrom: number;
  detectedTick: number | null;
  /** Ticks from first emission to first shared detection. */
  latencyTicks: number | null;
  classifiedAs: EmitterClass | null;
  classifiedRight: boolean;
  affiliation: Affiliation | null;
  fixMissM: number | null;
  fixErrorM: number | null;
  insideEllipse: boolean | null;
}

/** Exercise control's scoring of the team against ground truth. */
export interface Report {
  exercise: string;
  ticks: number;
  summary: {
    emittersDetected: string;
    classifiedRight: string;
    fixesInsideEllipse: string;
    medianFixMissM: number | null;
    linkAvailabilityPct: number;
    hostileDronesWarned: string;
    engagements: { ordered: number; refused: number; effective: number; intercepted: number };
    friendlyEngaged: number;
    spoofDetectedAfterTicks: number | null;
  };
  emitters: EmitterScore[];
  links: { unitId: string; callsign: string; clear: number; degraded: number; jammed: number; switches: number }[];
  lessons: string[];
}

export interface LedgerEntry {
  seq: number;
  prevHash: string;
  timestamp: string;
  type: string;
  actor: string;
  subject: string;
  payload: Record<string, unknown>;
  hash: string;
  signature: string;
}

export interface Picture {
  exercise: string;
  role: Role;
  tick: number;
  time: string;
  units: UnitView[];
  detections: Detection[];
  fixes: Fix[];
  alerts: Alert[];
  engagements: Engagement[];
  ledgerOk: boolean;
  ledgerLength: number;
  ledgerHead: string;
  ledger: LedgerEntry[];
  /** Live exercise clock: when on, the exercise sweeps itself every tick. */
  clock: ClockView;
  /** Who is looking, from Cloudflare Access; null for local runs. */
  viewer?: string | null;
  /** Highest role the viewer may take; null when roles are not locked (local runs). */
  clearance?: Role | null;
}

/** Operational counts for `GET /api/eon/metrics`. Counts only. */
export interface Metrics {
  exercise: string;
  tick: number;
  clockOn: boolean;
  ledgerLength: number;
  alerts: { total: number; open: number };
  engagements: { total: number; requested: number; ordered: number; effective: number; intercepted: number; rejected: number };
  units: { total: number; quarantined: number };
  fixes: number;
}

/** The nearest live hostile drone as seen from one wearer. */
export interface WristThreat {
  track: string;
  cls: EmitterClass;
  /** True bearing from the wearer's reported position, degrees. */
  bearingDeg: number;
  /** Compass point for the bearing, e.g. "NE". */
  compass: string;
  distanceM: number;
  /** 95% error radius of the fix, metres. */
  errorM: number;
  fixTick: number;
}

/** Glanceable per-wearer view for the wrist display. */
export interface WristView {
  exercise: string;
  tick: number;
  time: string;
  unit: UnitView;
  threat: WristThreat | null;
  /** Other live hostile drone tracks beyond the nearest. */
  moreThreats: number;
  /** Newest unacknowledged alert for this wearer or the whole team. */
  alert: Alert | null;
  unacked: number;
}

/**
 * A track in the shape ODIN°™ uses for its own picture (TrackView), so
 * ODIN can show E(O)N fixes beside its tracks without a mapping layer.
 */
export interface OdinTrack {
  id: string;
  name: string;
  source: string;
  note: string;
  /** "x, y" in the QUIETFIELD grid, metres east and north. */
  grid: string;
  /** Mean classifier confidence of the track's latest detections, two places. */
  confidence: string;
  classification: "CUI" | "SECRET" | "TS";
}

/** The same track in the Lattice entity shape ODIN already projects to. */
export interface OdinEntity {
  entityId: string;
  description: string;
  isLive: true;
  aliases: Array<{ name: string }>;
  location: { grid: string };
  provenance: { source: string; dataType: "exercise-track" };
  ontology: { platformType: "EXERCISE"; specificType: string; template: "TRACK" };
}

/** Read-only feed of E(O)N emitter fixes for ODIN°™ to pull. */
export interface OdinFeed {
  product: string;
  exercise: string;
  tick: number;
  generatedAt: string;
  frame: string;
  tracks: OdinTrack[];
  entities: OdinEntity[];
  /** Ledger state this feed reflects. */
  ledgerHead: string;
  ledgerOk: boolean;
  withheld: string[];
  note: string;
}

export interface ClockView {
  on: boolean;
  /** Ticks the clock has run since it was last started. */
  ticks: number;
  limit: number;
  tickSeconds: number;
  /** Why it last stopped: "teamlead", "limit" or "reset"; null if never stopped. */
  stoppedBy: string | null;
}

export interface Result<T = unknown> {
  ok: boolean;
  error?: string;
  data?: T;
}
