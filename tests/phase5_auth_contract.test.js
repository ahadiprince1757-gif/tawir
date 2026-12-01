import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Phase 5: supabaseClient.js uses PKCE with session persistence and URL detection', () => {
  const src = read('react-app/src/core/database/supabaseClient.js');
  assert.match(src, /flowType:\s*'pkce'/);
  assert.match(src, /persistSession:\s*true/);
  assert.match(src, /autoRefreshToken:\s*true/);
  assert.match(src, /detectSessionInUrl:\s*true/);
});

test('Phase 5: authContext.jsx removes OTP/PIN login and uses single bootstrap + signInWithPassword', () => {
  const src = read('react-app/src/core/auth/authContext.jsx');

  // No OTP or legacy PIN login
  assert.equal(/signInWithOtp|verifyOtp|sendEmailOtp|verifyEmailOtp/i.test(src), false);
  assert.equal(/const\s+login\s*=\s*useCallback/.test(src), false);
  assert.equal(/exchangeCodeForSession/.test(src), false);

  // Single bootstrap + signInWithPassword + updatePassword
  assert.match(src, /supabase\.auth\.getSession\(\)/);
  assert.match(src, /supabase\.auth\.onAuthStateChange/);
  assert.match(src, /signInWithPassword/);
  assert.match(src, /signInWithGoogle/);
  assert.match(src, /updatePassword/);
  assert.match(src, /PASSWORD_RECOVERY/);

  // refreshContext must not wipe authUser/currentUser when called without session
  const refreshBlock = src.slice(
    src.indexOf('const refreshContext = useCallback'),
    src.indexOf('useEffect(() => {', src.indexOf('const refreshContext = useCallback'))
  );
  assert.match(refreshBlock, /refreshContext called without session/);
  assert.equal(/setAuthUser\(null\)/.test(refreshBlock), false);
});

test('Phase 5: LoginView.jsx exposes only Email+Password and Continue with Google', () => {
  const src = read('react-app/src/views/LoginView.jsx');
  assert.equal(/otp|6-digit|verification code|pin/i.test(src), false);
  assert.match(src, /signInWithPassword/);
  assert.match(src, /signInWithGoogle/);
  assert.match(src, /type="email"/);
  assert.match(src, /type="password"/);
});

test('Phase 5: App.jsx enforces explicit auth and authorization gate order', () => {
  const src = read('react-app/src/App.jsx');
  const idxInit = src.indexOf('if (initializing)');
  const idxAuth = src.indexOf('if (!authUser)', idxInit);
  const idxPwd = src.indexOf('if (needsPasswordSetup)', idxAuth);
  const idxCurr = src.indexOf('if (!currentUser)', idxPwd);
  const idxErr = src.indexOf("currentUser.authStatus === 'error'", idxCurr);
  const idxSusp = src.indexOf("currentUser.authStatus === 'suspended'", idxErr);
  const idxUnassigned = src.indexOf("currentUser.authStatus === 'unassigned'", idxSusp);
  const idxNoClass = src.indexOf('if (isTeacher && classAssignments.length === 0)', idxUnassigned);

  assert.ok(idxInit > 0 && idxAuth > idxInit);
  assert.ok(idxPwd > idxAuth && idxCurr > idxPwd);
  assert.ok(idxErr > idxCurr && idxSusp > idxErr);
  assert.ok(idxUnassigned > idxSusp && idxNoClass > idxUnassigned);
});

test('Phase 5: server.js protects /api/admin/staff/provision with requireAuth and role checks', () => {
  const src = read('server/server.js');
  assert.match(src, /app\.use\('\/api'/);
  assert.match(src, /requireAuth/);
  assert.match(src, /app\.post\('\/api\/admin\/staff\/provision'/);
  assert.match(src, /platform_admins/);
  assert.match(src, /school_members/);
});
