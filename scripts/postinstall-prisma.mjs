import fs from 'node:fs';
import { execSync } from 'node:child_process';

if (fs.existsSync('node_modules/.bin/prisma')) {
  execSync('npx prisma generate', { stdio: 'inherit' });
}
