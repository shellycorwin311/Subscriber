// One-time: fill in Last Login dates for subscriptions that are already imported.
// DRY RUN by default. Add --commit to write.
//   node scripts/backfillLastLogin.js --file import-data/journal_mail.txt --file import-data/journal_digital.txt [--commit]
const { parseReport } = require('./importNewzware.js');

function parseDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((s || '').trim());
  return m ? new Date(Date.UTC(+m[3], +m[1] - 1, +m[2], 12)) : null;
}

async function run(prisma, files, commit, log = console.log) {
  let rows = [];
  for (const f of files) rows = rows.concat(parseReport(f));
  const have = new Map(
    (await prisma.subscription.findMany({ where: { newzwareSubNum: { not: null } }, select: { newzwareSubNum: true, lastLoginAt: true } }))
      .map((x) => [x.newzwareSubNum, x.lastLoginAt])
  );
  let withDate = 0, notInHub = 0, toUpdate = 0, updated = 0;
  for (const r of rows) {
    const d = parseDate(r['Last Login']);
    if (!d) continue;
    withDate++;
    const n = +r['SUB NUM'];
    if (!have.has(n)) { notInHub++; continue; }
    if (have.get(n)) continue;
    toUpdate++;
    if (commit) {
      await prisma.subscription.update({ where: { newzwareSubNum: n }, data: { lastLoginAt: d } });
      updated++;
    }
  }
  log(`Rows with a Last Login date: ${withDate} | not in Hub: ${notInHub} | to update: ${toUpdate} | updated: ${updated}`);
  if (!commit) log('DRY RUN - nothing was written. Re-run with --commit to update.');
  return { withDate, notInHub, toUpdate, updated };
}

module.exports = { run };
if (require.main === module) {
  const args = process.argv.slice(2);
  const files = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '--file') files.push(args[++i]);
  if (!files.length) { console.error('Usage: node scripts/backfillLastLogin.js --file <report.txt> [--file ...] [--commit]'); process.exit(1); }
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  run(prisma, files, args.includes('--commit'))
    .catch((e) => { console.error(e); process.exit(1); })
    .finally(() => prisma.$disconnect());
}
