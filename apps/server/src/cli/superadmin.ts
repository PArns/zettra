/**
 * Grants (or with --revoke removes) super-admin rights for an existing login.
 *
 *   pnpm --filter @zettra/server superadmin alex@example.org
 */
import { createAppContext } from '../app-context.js';
import { loadConfig } from '../config.js';
import { setSuperadmin } from '../services/auth.js';

const email = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!email) {
  console.error('usage: superadmin <email> [--revoke]');
  process.exit(1);
}
const { ctx, close } = await createAppContext(loadConfig());
const ok = await setSuperadmin(ctx, email, !process.argv.includes('--revoke'));
console.log(ok ? `[superadmin] ${email}: ${process.argv.includes('--revoke') ? 'revoked' : 'granted'}` : `[superadmin] no login with e-mail ${email}`);
await close();
process.exit(ok ? 0 : 1);
