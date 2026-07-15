import { useState } from 'react';
import { useMyGroups } from '../hooks/useStore';
import { api } from '../data/api';
import type { InvitePreview } from '../types';

/** List of the groups you belong to, plus the two ways in: create, or a link. */
export default function GroupsView({
  onBack, onOpenGroup,
}: {
  onBack: () => void;
  onOpenGroup: (groupId: string) => void;
}) {
  const { groups, loading } = useMyGroups();
  const [mode, setMode] = useState<'none' | 'create' | 'join'>('none');
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleCreate() {
    setError('');
    if (!name.trim()) return setError('Give the group a name.');
    setBusy(true);
    const result = await api.createGroup(name.trim(), desc.trim());
    setBusy(false);
    if (!result.success) return setError(result.error);
    setName(''); setDesc(''); setMode('none');
    onOpenGroup(result.data.groupId);
  }

  // Show what you're joining before you commit. The preview deliberately returns
  // only the group name and size — never the roster.
  async function handlePreview() {
    setError('');
    setPreview(null);
    const raw = code.trim();
    if (!raw) return setError('Paste an invite link or code.');
    setBusy(true);
    const p = await api.previewGroupInvite(extractCode(raw));
    setBusy(false);
    if (!p.valid) return setError(p.reason ?? 'That invite link is not valid.');
    setPreview(p);
  }

  async function handleJoin() {
    setError('');
    setBusy(true);
    const result = await api.joinGroupByCode(extractCode(code.trim()));
    setBusy(false);
    if (!result.success) return setError(result.error);
    setCode(''); setPreview(null); setMode('none');
    onOpenGroup(result.data.groupId);
  }

  return (
    <div className="page-shell">
      <div className="session-header">
        <button className="btn-back" onClick={onBack}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">Groups</h1>
          <p className="session-desc">Private rosters. Group sessions are only visible to members.</p>
        </div>
      </div>

      <div className="discover-actions">
        <button className="btn-primary" onClick={() => { setMode(mode === 'create' ? 'none' : 'create'); setError(''); }}>
          {mode === 'create' ? 'Cancel' : '+ New Group'}
        </button>
        <button className="btn-ghost" onClick={() => { setMode(mode === 'join' ? 'none' : 'join'); setError(''); setPreview(null); }}>
          {mode === 'join' ? 'Cancel' : 'Join with a link'}
        </button>
      </div>

      {mode === 'create' && (
        <section className="panel">
          <h2>New Group</h2>
          <label>
            Group name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tuesday Crew" autoFocus />
          </label>
          <label>
            Description <span className="label-hint">(optional)</span>
            <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Regulars at Sherillbrook" />
          </label>
          {error && <p className="form-error">{error}</p>}
          <button className="btn-primary" onClick={handleCreate} disabled={busy}>
            {busy ? 'Creating…' : 'Create Group'}
          </button>
          <p className="auth-hint">You'll be its admin, and can invite people with a link.</p>
        </section>
      )}

      {mode === 'join' && (
        <section className="panel">
          <h2>Join a Group</h2>
          <label>
            Invite link or code
            <input
              value={code}
              onChange={(e) => { setCode(e.target.value); setPreview(null); }}
              placeholder="Paste the link you were sent"
              onKeyDown={(e) => e.key === 'Enter' && handlePreview()}
              autoFocus
            />
          </label>
          {error && <p className="form-error">{error}</p>}

          {preview ? (
            <div className="invite-preview">
              <p className="invite-preview-name">{preview.name}</p>
              {preview.description && <p className="invite-preview-desc">{preview.description}</p>}
              <p className="auth-hint">
                {preview.memberCount} member{preview.memberCount === 1 ? '' : 's'}
                {preview.alreadyMember && ' · you\'re already in this group'}
              </p>
              <button className="btn-primary" onClick={handleJoin} disabled={busy}>
                {preview.alreadyMember ? 'Open group →' : 'Join group'}
              </button>
            </div>
          ) : (
            <button className="btn-ghost" onClick={handlePreview} disabled={busy}>
              {busy ? 'Checking…' : 'Check link'}
            </button>
          )}
        </section>
      )}

      <section className="panel">
        <h2>Your Groups <span className="count-badge">{groups.length}</span></h2>
        {loading ? (
          <p className="empty-state">Loading…</p>
        ) : groups.length === 0 ? (
          <p className="empty-state">
            You're not in any groups yet. Create one, or join with an invite link.
          </p>
        ) : (
          <ul className="group-list">
            {groups.map((g) => (
              <li key={g.groupId} className="group-row" onClick={() => onOpenGroup(g.groupId)}>
                <div className="group-row-main">
                  <span className="group-row-name">
                    {g.name}
                    {g.role === 'admin' && <span className="role-badge">admin</span>}
                  </span>
                  {g.description && <span className="group-row-desc">{g.description}</span>}
                </div>
                <div className="group-row-stats">
                  <span className="avail-stat">{g.memberCount} member{g.memberCount === 1 ? '' : 's'}</span>
                  {g.sessionCount > 0 && (
                    <span className="avail-stat">{g.sessionCount} live session{g.sessionCount === 1 ? '' : 's'}</span>
                  )}
                </div>
                <span className="active-session-arrow">→</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * Accept either a raw code or a full invite URL. People paste whatever they were
 * sent, and making them surgically extract a code is a pointless failure mode.
 */
export function extractCode(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/[?&]invite=([^&#\s]+)/);
  if (match) return decodeURIComponent(match[1]);
  // Bare last path segment, e.g. .../join/AbC123
  if (trimmed.includes('/')) {
    const tail = trimmed.split(/[/?#]/).filter(Boolean).pop();
    if (tail) return tail;
  }
  return trimmed;
}
