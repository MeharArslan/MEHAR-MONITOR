// node src/cli.js migrate | reset-password <email>
import { makeDb, migrate } from './db.js';
import { hashSecret, code } from './crypto.js';
const db = makeDb(process.env.DATABASE_URL); const [cmd, arg] = process.argv.slice(2);
if (cmd === 'migrate') { await migrate(db); console.log('Database is up to date.'); }
else if (cmd === 'reset-password' && arg) {
  const pw = code(12); const u = await db.one('update users set password_hash=$2 where email=$1 returning id', [arg.toLowerCase(), await hashSecret(pw)]);
  if (!u) console.log('No account with this email.'); else { await db.q('update refresh_tokens set revoked_at=now() where user_id=$1 and revoked_at is null', [u.id]); console.log(`Temporary password: ${pw}\nChange it in the app after signing in.`); }
} else console.log('Use: migrate | reset-password <email>');
await db.close();
