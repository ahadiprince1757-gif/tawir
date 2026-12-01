import React, { useState } from 'react';
import { useAuth } from '../core/auth/authContext.jsx';

export default function SetPasswordView() {
  const { authUser, updatePassword, logout } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const res = await updatePassword(password);
      if (!res.success) {
        setError(res.error || 'Failed to save password.');
      }
    } catch (err) {
      setError(err.message || 'Failed to save password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg)',
        padding: '24px 16px',
      }}
    >
      <div
        style={{
          background: 'var(--surface)',
          border: '1.5px solid var(--border)',
          borderRadius: 16,
          padding: '32px 28px',
          width: '100%',
          maxWidth: 380,
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
        }}
      >
        <div style={{ textAlign: 'center' }}>
          <h1 style={{ fontSize: 18, fontWeight: 700, color: 'var(--ink)', margin: '0 0 6px' }}>
            Set Your Password
          </h1>
          <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0, lineHeight: 1.45 }}>
            Create a password for <strong>{authUser?.email}</strong> to sign in to Tawi.
          </p>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label
              htmlFor="tawi-new-password"
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.08em',
                color: 'var(--muted)',
                textTransform: 'uppercase',
                display: 'block',
                marginBottom: 6,
              }}
            >
              New Password
            </label>
            <input
              id="tawi-new-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              placeholder="At least 8 characters"
              value={password}
              onChange={(e) => { setPassword(e.target.value); setError(''); }}
              disabled={submitting}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1.5px solid var(--border)',
                background: 'var(--bg)',
                color: 'var(--ink)',
                fontSize: 14,
                fontFamily: 'inherit',
              }}
            />
          </div>

          <div>
            <label
              htmlFor="tawi-confirm-password"
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.08em',
                color: 'var(--muted)',
                textTransform: 'uppercase',
                display: 'block',
                marginBottom: 6,
              }}
            >
              Confirm Password
            </label>
            <input
              id="tawi-confirm-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              placeholder="Re-enter your password"
              value={confirm}
              onChange={(e) => { setConfirm(e.target.value); setError(''); }}
              disabled={submitting}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1.5px solid var(--border)',
                background: 'var(--bg)',
                color: 'var(--ink)',
                fontSize: 14,
                fontFamily: 'inherit',
              }}
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            style={{
              width: '100%',
              padding: '11px 16px',
              borderRadius: 10,
              border: 'none',
              background: 'var(--ink)',
              color: 'var(--surface)',
              fontSize: 14,
              fontWeight: 600,
              fontFamily: 'inherit',
              cursor: submitting ? 'not-allowed' : 'pointer',
              opacity: submitting ? 0.65 : 1,
              marginTop: 4,
            }}
          >
            {submitting ? 'Saving…' : 'Save Password & Continue'}
          </button>
        </form>

        {error && (
          <div
            style={{
              background: '#fff3cd',
              border: '1px solid #ffc107',
              borderRadius: 8,
              padding: '10px 14px',
              fontSize: 13,
              color: '#7d5a00',
              textAlign: 'center',
            }}
          >
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={logout}
          disabled={submitting}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--muted)',
            fontSize: 12.5,
            cursor: 'pointer',
            textDecoration: 'underline',
            fontFamily: 'inherit',
          }}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}
