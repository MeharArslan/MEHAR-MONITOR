import { createRemoteJWKSet, jwtVerify } from 'jose';

/** Verifies a Firebase ID token against Google's public keys. No service-account key needed for verification.
 *  projectId may be one id or several comma-separated (e.g. "mehar-finance-app,mehar-enterprise"); any match passes. */
export function makeFirebaseVerifier(projectId) {
  const JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
  const projects = String(projectId || '').split(',').map(s => s.trim()).filter(Boolean);
  return async (idToken) => {
    let payload = null, lastErr = null;
    for (const proj of projects) {
      try {
        ({ payload } = await jwtVerify(idToken, JWKS, { issuer: `https://securetoken.google.com/${proj}`, audience: proj }));
        break;
      } catch (e) { lastErr = e; payload = null; }
    }
    if (!payload) throw lastErr || new Error('bad token');
    const uid = payload.user_id || payload.sub;
    if (!uid) throw new Error('no uid');
    return { uid: String(uid), email: String(payload.email || '').toLowerCase(), name: String(payload.name || ''), emailVerified: !!payload.email_verified };
  };
}
