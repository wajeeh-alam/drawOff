// Loads studio/.env, then fills gaps from server/.env (for GEMINI_API_KEY and
// REELS_TOKEN). Imported first, so other modules see the variables.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

for (const file of ['../.env', '../../server/.env']) {
  const path = fileURLToPath(new URL(file, import.meta.url));
  if (existsSync(path)) process.loadEnvFile(path);
}
