import {copyFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
copyFileSync(fileURLToPath(import.meta.resolve('@vercel/analytics')),new URL('../public/vercel-analytics.js',import.meta.url));
