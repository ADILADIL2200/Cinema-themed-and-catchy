import 'dotenv/config';
import { seedDatabase } from './seedData.ts';
import { pool } from './index.ts';

async function main() {
  const shouldReset = process.argv.includes('--reset');
  const result = await seedDatabase({ reset: shouldReset });
  console.log('Seed result:', result);
  await pool.end();
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
