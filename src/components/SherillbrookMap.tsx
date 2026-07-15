import type { LocationSessionStatus } from '../types';
import { AUTO_RELEASE_MS } from '../types';
import { useTick } from '../hooks/useStore';

interface SherillbrookMapProps {
  sessions: LocationSessionStatus[];
  onClose: () => void;
}

type CourtStatus = 'active' | 'idle' | 'idle-urgent' | 'available';

function courtStatuses(sessions: LocationSessionStatus[], now: number): CourtStatus[] {
  const totalActive = sessions.reduce((s, sess) => s + sess.activeCourts, 0);
  const totalInSession = sessions.reduce((s, sess) => s + sess.courtCount, 0);
  const idleMs = sessions.length > 0
    ? now - Math.max(...sessions.map((s) => s.lastActivityAt))
    : 0;
  return Array.from({ length: 6 }, (_, i) => {
    const n = i + 1;
    if (n <= totalActive) return 'active';
    if (n <= totalInSession) return idleMs > AUTO_RELEASE_MS * 0.75 ? 'idle-urgent' : 'idle';
    return 'available';
  });
}

function formatElapsed(ms: number): string {
  const mins = Math.floor(ms / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  if (mins === 0) return `${secs}s`;
  return `${mins}m${secs < 10 ? '0' : ''}${secs}s`;
}

// Court grid layout (viewed from entrance, door at bottom):
//   Left col  Right col
//   [4]       [3]    ← far
//   [5]       [2]    ← mid
//   [6]       [1]    ← near (door)
const COURT_CELLS = [
  { n: 3, col: 1, row: 0 },
  { n: 2, col: 1, row: 1 },
  { n: 1, col: 1, row: 2 },
  { n: 4, col: 0, row: 0 },
  { n: 5, col: 0, row: 1 },
  { n: 6, col: 0, row: 2 },
];

const CW = 130;   // court width
const CH = 65;    // court height
const RG = 10;    // row gap
const CG = 22;    // column gap
const PAD = 16;
const DOOR_H = 38;
const SVG_W = PAD + CW + CG + CW + PAD;
const SVG_H = PAD + 3 * CH + 2 * RG + DOOR_H + PAD;

const STATUS_COLORS: Record<CourtStatus, { bg: string; border: string; text: string; line: string }> = {
  active:      { bg: '#0d3320', border: '#4ade80', text: '#4ade80', line: '#22c55e' },
  idle:        { bg: '#2d1f04', border: '#facc15', text: '#facc15', line: '#eab308' },
  'idle-urgent': { bg: '#3a1010', border: '#f87171', text: '#f87171', line: '#ef4444' },
  available:   { bg: '#141f2e', border: '#334155', text: '#475569', line: '#2a3a4e' },
};

function CourtCell({ n, col, row, status, idleMs }: { n: number; col: number; row: number; status: CourtStatus; idleMs: number }) {
  const c = STATUS_COLORS[status];
  const x = PAD + col * (CW + CG);
  const y = PAD + row * (CH + RG);
  const netX = x + CW / 2;
  const nvzL = x + CW * (7 / 44);
  const nvzR = x + CW * (37 / 44);
  const midY = y + CH / 2;
  const isIdle = status === 'idle' || status === 'idle-urgent';

  return (
    <g>
      <rect x={x} y={y} width={CW} height={CH} rx={4} fill={c.bg} stroke={c.border} strokeWidth={1.5} />
      {/* net */}
      <line x1={netX} y1={y + 5} x2={netX} y2={y + CH - 5} stroke={c.line} strokeWidth={1.5} opacity={0.6} />
      {/* NVZ lines */}
      <line x1={nvzL} y1={y + 5} x2={nvzL} y2={y + CH - 5} stroke={c.line} strokeWidth={0.8} opacity={0.4} />
      <line x1={nvzR} y1={y + 5} x2={nvzR} y2={y + CH - 5} stroke={c.line} strokeWidth={0.8} opacity={0.4} />
      {/* center service line */}
      <line x1={nvzL} y1={midY} x2={nvzR} y2={midY} stroke={c.line} strokeWidth={0.8} opacity={0.4} />
      {/* court number — shift up slightly when showing idle time */}
      <text
        x={x + CW / 2} y={isIdle ? y + CH / 2 - 7 : y + CH / 2 + 1}
        textAnchor="middle" dominantBaseline="middle"
        fill={c.text} fontSize={22} fontWeight="bold" fontFamily="system-ui, sans-serif"
      >
        {n}
      </text>
      {/* idle timer */}
      {isIdle && idleMs > 0 && (
        <text
          x={x + CW / 2} y={y + CH / 2 + 14}
          textAnchor="middle" dominantBaseline="middle"
          fill={c.text} fontSize={10} fontFamily="system-ui, sans-serif" opacity={0.85}
        >
          {formatElapsed(idleMs)} idle
        </text>
      )}
      {/* pulsing dot for active courts */}
      {status === 'active' && (
        <circle cx={x + CW - 11} cy={y + 11} r={4.5} fill="#4ade80">
          <animate attributeName="opacity" values="1;0.35;1" dur="1.4s" repeatCount="indefinite" />
        </circle>
      )}
    </g>
  );
}

export default function SherillbrookMap({ sessions, onClose }: SherillbrookMapProps) {
  useTick(1000);
  const now = Date.now();
  const statuses = courtStatuses(sessions, now);
  const idleMs = sessions.length > 0
    ? now - Math.max(...sessions.map((s) => s.lastActivityAt))
    : 0;
  const doorX = PAD + CW + CG / 2;
  const courtAreaBottom = PAD + 3 * CH + 2 * RG;

  return (
    <div className="map-overlay" onClick={onClose}>
      <div className="map-modal" onClick={(e) => e.stopPropagation()}>
        <div className="map-modal-header">
          <h3>Sherillbrook — Court Layout</h3>
          <button className="btn-icon" onClick={onClose}>✕</button>
        </div>

        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          width="100%"
          style={{ maxWidth: SVG_W, display: 'block', margin: '0 auto' }}
          aria-label="Sherillbrook court map"
        >
          {/* Compass / orientation label */}
          <text x={SVG_W / 2} y={10} textAnchor="middle" fill="#475569" fontSize={9} fontFamily="system-ui">
            ← far end
          </text>

          {/* Courts */}
          {COURT_CELLS.map(({ n, col, row }) => (
            <CourtCell key={n} n={n} col={col} row={row} status={statuses[n - 1]} idleMs={idleMs} />
          ))}

          {/* Dividing line above entrance */}
          <line
            x1={PAD} y1={courtAreaBottom + 6}
            x2={SVG_W - PAD} y2={courtAreaBottom + 6}
            stroke="#1e293b" strokeWidth={1}
          />

          {/* Door gap */}
          <rect x={doorX - 18} y={courtAreaBottom + 2} width={36} height={10} fill="#0f172a" />
          <line
            x1={PAD} y1={courtAreaBottom + 7}
            x2={doorX - 20} y2={courtAreaBottom + 7}
            stroke="#334155" strokeWidth={1.5}
          />
          <line
            x1={doorX + 20} y1={courtAreaBottom + 7}
            x2={SVG_W - PAD} y2={courtAreaBottom + 7}
            stroke="#334155" strokeWidth={1.5}
          />

          {/* Entrance label */}
          <text x={doorX} y={courtAreaBottom + 24} textAnchor="middle" fill="#64748b" fontSize={11} fontFamily="system-ui">
            ENTRANCE
          </text>
          <text x={doorX} y={courtAreaBottom + 36} textAnchor="middle" fill="#475569" fontSize={10} fontFamily="system-ui">
            (right of door = Court 1)
          </text>
        </svg>

        {/* Legend */}
        <div className="map-legend">
          <span className="map-legend-item"><span className="map-dot dot-map-active" />Active game</span>
          <span className="map-legend-item"><span className="map-dot dot-map-idle" />Session, no game</span>
          <span className="map-legend-item"><span className="map-dot dot-map-avail" />Available</span>
        </div>
      </div>
    </div>
  );
}
