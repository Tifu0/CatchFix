// Runs before `next build` on Vercel. Only production has a database.
import { migrate } from '@catchfix/adapters/postgres/migrate';

const url = process.env['DATABASE_URL_UNPOOLED'];
if (process.env['VERCEL_ENV'] !== 'production') {
  process.stdout.write('Not a production build: no migrations.\n');
} else if (!url) {
  process.stdout.write('DATABASE_URL_UNPOOLED is not set: no migrations. Ingestion answers 503.\n');
} else {
  const applied = await migrate(url);
  process.stdout.write(`Migrations applied: ${applied.join(', ') || 'none'}\n`);
}
