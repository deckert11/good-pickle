// Concatenates supabase/migrations/*.sql into supabase/setup-all.sql, so the
// whole schema can go into the Supabase SQL editor in a single paste.
//
// migrations/ stays the source of truth. Re-run this after adding a migration:
//   npm run build:setup-sql

import fs from 'fs';
import path from 'path';

const MIG = 'supabase/migrations';
const OUT = 'supabase/setup-all.sql';

const HEADER = `-- ============================================================================
-- Good Pickle — one-paste setup
--
-- GENERATED FILE. Do not edit; your changes will be overwritten.
-- Regenerate with:  npm run build:setup-sql
--
-- This is every file in supabase/migrations/ concatenated in order, so the whole
-- schema goes in with a single paste into the Supabase SQL editor.
-- supabase/migrations/ remains the source of truth — if you use the CLI
-- (\`supabase db push\`), use those files and ignore this one.
--
-- Safe to run once on a brand-new project. It is NOT idempotent: re-running it
-- on a populated project will fail on the CREATE TYPE statements.
-- ============================================================================
`;

const files = fs.readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
if (files.length === 0) {
  console.error(`No migrations found in ${MIG}`);
  process.exit(1);
}

const body = files
  .map((f) => {
    const rule = '─'.repeat(Math.max(3, 60 - f.length));
    return `\n-- ─── ${f} ${rule}\n\n${fs.readFileSync(path.join(MIG, f), 'utf8')}\n`;
  })
  .join('');

fs.writeFileSync(OUT, HEADER + body);
console.log(`${OUT} ← ${files.length} migrations (${(HEADER + body).split('\n').length} lines)`);
