import { createRemoteJWKSet, jwtVerify } from 'jose';

/** Verifies a Firebase ID token against Google's public keys. No service-account key needed for verification. */
export function makeFirebaseVerifier(projectId) {
  const JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
  return async (idToken) => {
    const { payload } = await jwtVerify(idToken, JWKS, { issuer: `https://securetoken.google.com/${projectId}`, audience: projectId });
    const uid = payload.user_id || payload.sub;
    if (!uid) throw new Error('no uid');
    return { uid: String(uid), email: String(payload.email || '').toLowerCase(), name: String(payload.name || ''), emailVerified: !!payload.email_verified };
  };
}
