import { useState } from 'react';
import { useGroup } from '../hooks/useStore';
import { api } from '../data/api';
import { ratingTier } from './QueuePanel';
import type { GroupInvite, GroupMember } from '../types';

/** Group roster + invite-link management. Admin controls are gated server-side too. */
export default function GroupDetailView({
  groupId, onBack,
}: {
  groupId: string;
  onBack: () => void;
}) {
  const { group, loading } = useGroup(groupId);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expiry, setExpiry] = useState<string>('never');
  const [uses, setUses] = useState<string>('unlimited');

  if (loading) {
    return (
      <div className="page-shell">
        <div className="session-header">
          <button className="btn-back" onClick={onBack}>← Back</button>
        </div>
        <p className="empty-state">Loading group…</p>
      </div>
    );
  }

  if (!group) {
    return (
      <div className="page-shell">
        <div className="session-header">
          <button className="btn-back" onClick={onBack}>← Back</button>
        </div>
        <p className="empty-state">You're not a member of that group.</p>
      </div>
    );
  }

  async function run(fn: () => Promise<{ success: boolean; error?: string }>) {
    setError('');
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (!r.success) setError(r.error ?? 'Something went wrong.');
  }

  async function handleCreateInvite() {
    setError('');
    setBusy(true);
    const result = await api.createGroupInvite(
      groupId,
      expiry === 'never' ? null : parseInt(expiry),
      uses === 'unlimited' ? null : parseInt(uses),
    );
    setBusy(false);
    if (!result.success) setError(result.error);
  }

  const admins = group.members.filter((m) => m.role === 'admin').length;

  return (
    <div className="page-shell">
      <div className="session-header">
        <button className="btn-back" onClick={onBack}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">
            {group.name}
            {group.amAdmin && <span className="role-badge">admin</span>}
          </h1>
          {group.description && <p className="session-desc">{group.description}</p>}
        </div>
      </div>

      {error && <p className="form-error">{error}</p>}

      {group.amAdmin && (
        <section className="panel">
          <h2>Invite Links</h2>
          <p className="auth-hint">
            Anyone with an active link can join this group. Share carefully, and revoke
            a link if it gets out.
          </p>

          <div className="form-row">
            <label>
              Expires
              <select value={expiry} onChange={(e) => setExpiry(e.target.value)} className="rating-select">
                <option value="never">Never</option>
                <option value="24">In 24 hours</option>
                <option value="168">In 7 days</option>
                <option value="720">In 30 days</option>
              </select>
            </label>
            <label>
              Max uses
              <select value={uses} onChange={(e) => setUses(e.target.value)} className="rating-select">
                <option value="unlimited">Unlimited</option>
                <option value="1">1 person</option>
                <option value="5">5 people</option>
                <option value="25">25 people</option>
              </select>
            </label>
          </div>
          <button className="btn-primary btn-small" onClick={handleCreateInvite} disabled={busy}>
            + New invite link
          </button>

          {group.invites && group.invites.length > 0 && (
            <ul className="invite-list">
              {group.invites.map((inv) => (
                <InviteRow key={inv.inviteId} invite={inv}
                           onRevoke={() => run(() => api.revokeGroupInvite(inv.inviteId))} />
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="panel">
        <h2>Members <span className="count-badge">{group.members.length}</span></h2>
        <ul className="member-list">
          {group.members.map((m) => (
            <MemberRow
              key={m.profileId}
              member={m}
              amAdmin={group.amAdmin}
              isLastAdmin={m.role === 'admin' && admins <= 1}
              busy={busy}
              onSetRole={(role) => run(() => api.setGroupMemberRole(groupId, m.profileId, role))}
              onRemove={() => run(async () => {
                const r = await api.removeGroupMember(groupId, m.profileId);
                if (r.success && m.isMe) onBack(); // you just left
                return r;
              })}
            />
          ))}
        </ul>
      </section>
    </div>
  );
}

function InviteRow({ invite, onRevoke }: { invite: GroupInvite; onRevoke: () => void }) {
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}/?invite=${encodeURIComponent(invite.code)}`;

  function copy() {
    navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <li className={`invite-row${invite.isActive ? '' : ' invite-dead'}`}>
      <div className="invite-row-main">
        <code className="invite-code">{invite.code}</code>
        <span className="invite-meta">
          {invite.uses} used
          {invite.maxUses !== null && ` of ${invite.maxUses}`}
          {invite.expiresAt !== null &&
            ` · expires ${new Date(invite.expiresAt).toLocaleDateString()}`}
          {!invite.isActive && ' · inactive'}
        </span>
      </div>
      {invite.isActive && (
        <>
          <button className="btn-ghost btn-small" onClick={copy}>
            {copied ? '✓ Copied' : '⎘ Copy link'}
          </button>
          <button className="btn-icon" onClick={onRevoke} title="Revoke this link">✕</button>
        </>
      )}
    </li>
  );
}

function MemberRow({
  member, amAdmin, isLastAdmin, busy, onSetRole, onRemove,
}: {
  member: GroupMember;
  amAdmin: boolean;
  isLastAdmin: boolean;
  busy: boolean;
  onSetRole: (role: 'admin' | 'member') => void;
  onRemove: () => void;
}) {
  const { name, rating, role, isMe } = member;

  return (
    <li className="member-row">
      <span className="player-name">
        {name}
        {isMe && <span className="you-badge">you</span>}
        {role === 'admin' && <span className="role-badge">admin</span>}
      </span>
      <span className={`rating-badge rating-${ratingTier(rating)}`}>{rating.toFixed(1)}</span>

      {amAdmin && (
        <div className="member-actions">
          {role === 'member' ? (
            <button className="btn-ghost btn-small" disabled={busy}
                    onClick={() => onSetRole('admin')}>
              Make admin
            </button>
          ) : (
            <button
              className="btn-ghost btn-small"
              disabled={busy || isLastAdmin}
              title={isLastAdmin ? 'A group needs at least one admin' : undefined}
              onClick={() => onSetRole('member')}
            >
              Remove admin
            </button>
          )}
        </div>
      )}

      {(amAdmin || isMe) && (
        <button
          className="btn-icon"
          disabled={busy || isLastAdmin}
          title={isLastAdmin ? 'Promote someone else first' : isMe ? 'Leave group' : 'Remove from group'}
          onClick={onRemove}
        >
          {isMe ? '↩' : '✕'}
        </button>
      )}
    </li>
  );
}
