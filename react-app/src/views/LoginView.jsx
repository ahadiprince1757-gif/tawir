import React, { useState } from 'react';
import { useAuth } from '../core/auth/authContext.jsx';

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export default function LoginView() {
  const {
    signInWithGoogle,
    sendEmailOtp,
    verifyEmailOtp,
    supabaseConfigured,
    loading: authLoading,
    error: authError,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [step, setStep] = useState('email'); // 'email' | 'otp'
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const displayError = error || authError;

  const busy = submitting || authLoading;

  const handleGoogleSignIn = async () => {
    setError('');
    setInfo('');
    setSubmitting(true);
    try {
      const res = await signInWithGoogle();
      if (!res.success) {
        setError(res.error || 'Could not start Google sign-in.');
      }
    } catch (err) {
      setError(err.message || 'Google sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendOtp = async (e) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setError('Please enter a valid email or Gmail address.');
      return;
    }
    setError('');
    setInfo('');
    setSubmitting(true);
    try {
      const res = await sendEmailOtp(trimmed);
      if (!res.success) {
        setError(res.error || 'Failed to send sign-in code.');
      } else {
        setStep('otp');
        setInfo(`We sent a 6-digit code and sign-in link to ${trimmed}.`);
      }
    } catch (err) {
      setError(err.message || 'Could not send sign-in code.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    const code = otpCode.replace(/\s+/g, '');
    if (code.length < 6) {
      setError('Enter the 6-digit code sent to your email.');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const res = await verifyEmailOtp(email.trim(), code);
      if (!res.success) {
        setError(res.error || 'Invalid or expired code.');
      }
    } catch (err) {
      setError(err.message || 'Verification failed.');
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
      {/* Brand */}
      <div style={{ textAlign: 'center', marginBottom: 32 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, marginBottom: 6 }}>
          <img src="/logo.png" alt="Tawi" style={{ width: 36, height: 36, objectFit: 'contain' }} />
          <span style={{ fontSize: 28, fontWeight: 800, letterSpacing: '-0.03em', color: 'var(--ink)' }}>Tawi</span>
        </div>
        <div style={{ fontSize: 13, color: 'var(--muted)', letterSpacing: '0.02em' }}>
          School Operating Memory
        </div>
      </div>

      {/* Login card */}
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
          gap: 20,
        }}
      >
        <div style={{ textAlign: 'center' }}>
          <h1 style={{ fontSize: 18, fontWeight: 700, color: 'var(--ink)', margin: '0 0 4px' }}>
            Sign in to Tawi
          </h1>
          <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>
            Use your Google account or school email
          </p>
        </div>

        {!supabaseConfigured && (
          <div
            style={{
              background: '#fff3cd',
              border: '1px solid #ffc107',
              borderRadius: 8,
              padding: '10px 14px',
              fontSize: 12.5,
              color: '#7d5a00',
              textAlign: 'center',
            }}
          >
            Supabase Auth is not configured in this environment (`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`).
          </div>
        )}

        {/* Google / Gmail OAuth button */}
        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={busy || !supabaseConfigured}
          style={{
            width: '100%',
            padding: '11px 16px',
            borderRadius: 10,
            border: '1.5px solid var(--border)',
            background: '#ffffff',
            color: '#1f2937',
            fontSize: 14,
            fontWeight: 600,
            fontFamily: 'inherit',
            cursor: busy || !supabaseConfigured ? 'not-allowed' : 'pointer',
            opacity: busy || !supabaseConfigured ? 0.65 : 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            transition: 'background 0.15s, border-color 0.15s',
          }}
        >
          <GoogleIcon />
          <span>Continue with Google</span>
        </button>

        {/* Divider */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            or Gmail / Email code
          </span>
          <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
        </div>

        {/* Email OTP Form */}
        {step === 'email' ? (
          <form onSubmit={handleSendOtp} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <label
                htmlFor="tawi-login-email"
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
                Email address
              </label>
              <input
                id="tawi-login-email"
                type="email"
                autoComplete="email"
                required
                placeholder="name@gmail.com"
                value={email}
                onChange={(e) => { setEmail(e.target.value); setError(''); }}
                disabled={busy}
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
              disabled={busy || !supabaseConfigured}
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
                cursor: busy || !supabaseConfigured ? 'not-allowed' : 'pointer',
                opacity: busy || !supabaseConfigured ? 0.65 : 1,
              }}
            >
              {busy ? 'Sending code…' : 'Send Sign-In Code'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <label
                htmlFor="tawi-login-otp"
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
                6-digit verification code
              </label>
              <input
                id="tawi-login-otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                maxLength={8}
                placeholder="123456"
                value={otpCode}
                onChange={(e) => { setOtpCode(e.target.value); setError(''); }}
                disabled={busy}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1.5px solid var(--border)',
                  background: 'var(--bg)',
                  color: 'var(--ink)',
                  fontSize: 18,
                  fontWeight: 700,
                  letterSpacing: '0.2em',
                  textAlign: 'center',
                  fontFamily: 'inherit',
                }}
              />
            </div>

            <button
              type="submit"
              disabled={busy}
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
                cursor: busy ? 'not-allowed' : 'pointer',
                opacity: busy ? 0.65 : 1,
              }}
            >
              {busy ? 'Verifying…' : 'Verify & Sign In'}
            </button>

            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
              <button
                type="button"
                onClick={() => { setStep('email'); setOtpCode(''); setError(''); setInfo(''); }}
                disabled={busy}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--muted)',
                  cursor: 'pointer',
                  padding: 0,
                  fontFamily: 'inherit',
                  textDecoration: 'underline',
                }}
              >
                Change email
              </button>
              <button
                type="button"
                onClick={handleSendOtp}
                disabled={busy}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--ink)',
                  cursor: 'pointer',
                  padding: 0,
                  fontWeight: 600,
                  fontFamily: 'inherit',
                  textDecoration: 'underline',
                }}
              >
                Resend code
              </button>
            </div>
          </form>
        )}

        {/* Info banner */}
        {info && (
          <div
            style={{
              background: '#ecfdf5',
              border: '1px solid #10b981',
              borderRadius: 8,
              padding: '10px 14px',
              fontSize: 12.5,
              color: '#065f46',
              textAlign: 'center',
            }}
          >
            {info}
          </div>
        )}

        {/* Error banner */}
        {displayError && (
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
            {displayError}
          </div>
        )}
      </div>
    </div>
  );
}
