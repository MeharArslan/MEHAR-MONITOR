const need = (k) => { const v = process.env[k]; if (!v) throw new Error(`Missing setting ${k}. See .env.example`); return v; };
export function loadConfig() {
  const jwt = need('JWT_SECRET');
  if (jwt.length < 32) throw new Error('JWT_SECRET must have at least 32 characters');
  return {
    databaseUrl: need('DATABASE_URL'), jwt,
    host: process.env.HOST || '0.0.0.0', port: Number(process.env.PORT || 8095),
    turnHost: process.env.TURN_HOST || '', turnPort: Number(process.env.TURN_PORT || 3479), turnSecret: process.env.TURN_SECRET || '',
    registration: process.env.REGISTRATION || 'open',       // open | closed
    adminEmail: (process.env.ADMIN_EMAIL || 'mehararslan094@gmail.com').toLowerCase(),
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID || 'mehar-finance-app,mehar-enterprise',
    trustProxy: process.env.TRUST_PROXY === 'true',
    logger: true,
    offlineGraceMs: 20_000, answerMs: 30_000, dropMs: 45_000, pingMs: 25_000, authPerMinute: 10,
  };
}
