#!/usr/bin/env node
// Newzware "All Subscriber Report" -> Subscriber Hub importer.
// DRY RUN by default (writes nothing). Add --commit to write to the database.
//
//   node scripts/importNewzware.js --paper "The Journal" \
//        --file import-data/journal_mail.txt --file import-data/journal_digital.txt
//
const fs = require('fs');
const path = require('path');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = 86400000;

function splitLine(line) {
  if (line.includes('\t')) return line.split('\t');
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

function parseReport(file) {
  const rows = [];
  let hdr = null;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const f = splitLine(line);
    if (f.length > 5 && f[0].trim() === 'SUB NUM') {
      hdr = f.map((h) => h.trim().replace(/\s+/g, ' '));
      continue;
    }
    if (!hdr || !/^\d+$/.test((f[0] || '').trim())) continue;
    const r = {};
    hdr.forEach((h, i) => (r[h] = (f[i] || '').trim()));
    rows.push(r);
  }
  return rows;
}

function parseDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((s || '').trim());
  return m ? new Date(Date.UTC(+m[3], +m[1] - 1, +m[2], 12)) : null;
}

function titleCase(s) {
  return s
    .toLowerCase()
    .replace(/[a-z']+/g, (w) => {
      if (w.length <= 2 && w !== 'de') return w.toUpperCase();
      let o = w.charAt(0).toUpperCase() + w.slice(1);
      if (/^Mc[a-z]/.test(o)) o = 'Mc' + o.charAt(2).toUpperCase() + o.slice(3);
      return o;
    });
}

function splitName(raw, flags) {
  const n = (raw || '').trim();
  if (n.includes('@')) {
    flags.push('name-is-email');
    return { firstName: '', lastName: n.toLowerCase() };
  }
  const i = n.indexOf(',');
  if (i < 0) return { firstName: '', lastName: titleCase(n) };
  return { lastName: titleCase(n.slice(0, i).trim()), firstName: titleCase(n.slice(i + 1).trim()) };
}

function parseCSZ(s) {
  const t = (s || '').trim();
  let m = /^(.*?),\s*([A-Z]{2})\s*(\d{5})?(?:-\d{1,4})?$/.exec(t);
  if (m) return { city: m[1].trim() || null, state: m[2], zip: m[3] || null };
  m = /^(\d{5})(?:-\d{1,4})?$/.exec(t);
  if (m) return { city: null, state: null, zip: m[1] };
  m = /^(.+?)\s+(\d{5}),?$/.exec(t);
  if (m) return { city: m[1].trim(), state: null, zip: m[2] };
  return { city: t || null, state: null, zip: null };
}

function cleanPhone(s, flags) {
  const d = (s || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 10 && !/^[01]/.test(d)) return d;
  flags.push('bad-phone');
  return null;
}

// Pick the Hub Rate row for a Newzware row (zone code + delivery type + term length).
function matchRate(rates, zone, dm, lenCount, lenUnit) {
  const z = zone.toLowerCase();
  let c = rates.filter(
    (x) =>
      ((x.code || '').toLowerCase() === z || (x.zone || '').toLowerCase() === z) &&
      x.deliveryMethod === dm &&
      x.lengthCount === lenCount &&
      String(x.lengthUnit || 'WEEKS').toUpperCase().startsWith(lenUnit)
  );
  if (c.length > 1) {
    const act = c.filter((x) => x.active !== false && !x.inactiveDate);
    if (act.length) c = act;
  }
  if (!c.length) return { rate: null, ambiguous: false };
  c.sort((a, b) => (a.step || 0) - (b.step || 0));
  return { rate: c[0], ambiguous: c.length > 1 };
}

// Pure function: turns report rows into a plan of subscribers + subscriptions.
function buildPlan(rows, rates, today) {
  const subscribers = new Map(); // key -> subscriber
  const byEmail = new Map(); // email -> {key, nameKey}
  const subs = [];
  for (const r of rows) {
    const flags = [];
    const subNum = +r['SUB NUM'];
    const isDigital = r['DEL'] === 'INTE';
    const dm = isDigital ? 'DIGITAL' : 'MAIL';
    const name = splitName(r['Name'], flags);
    const nameKey = (name.lastName + '|' + name.firstName).toLowerCase();

    let email = (r['Email'] || '').trim().toLowerCase();
    if (!email) flags.push('no-email');
    else if (!EMAIL_RE.test(email)) {
      flags.push('email-not-valid:' + email);
      email = '';
    }
    let key;
    if (email) {
      const prev = byEmail.get(email);
      if (!prev) {
        key = 'e:' + email;
        byEmail.set(email, { key, nameKey });
      } else if (prev.nameKey === nameKey) {
        key = prev.key;
        flags.push('same-person-second-account');
      } else {
        flags.push('shared-email-with-other-person:' + email);
        email = '';
        key = 'n:' + subNum;
      }
    } else key = 'n:' + subNum;
    const finalEmail = email || `nz-${subNum}@no-email.invalid`;

    const csz = parseCSZ(r['CITY STATE POSTAL']);
    const street = r['Address'] || null;
    if (!street) flags.push('no-street-address');
    if (!csz.state) flags.push('no-state');

    const lm = /^(\d+)\s*([WD])$/i.exec(r['LEN'] || '');
    const lenCount = lm ? +lm[1] : 0;
    const lenUnit = lm ? lm[2].toUpperCase() : 'W';
    const zoneRaw = r['Zone'] || '';
    const multiStep = zoneRaw.includes('*');
    const zone = zoneRaw.replace('*', '').trim();
    if (multiStep) flags.push('multi-step-rate');
    const { rate, ambiguous } = matchRate(rates, zone, dm, lenCount, lenUnit === 'W' ? 'WEEKS' : 'DAYS');
    if (!rate) flags.push('rate-unmatched');
    else if (ambiguous) flags.push('rate-step-unknown');

    const start = parseDate(r['BEGIN']);
    const paidThru = parseDate(r['Paid Thru']);
    const payDate = parseDate(r['PAY DATE']);
    const autopay = rate ? !!rate.easyPay : /^(EZ|EP)/.test(zone);
    const termMs = lenCount * (lenUnit === 'W' ? 7 : 1) * DAY;
    let renewal = autopay && payDate ? new Date(payDate.getTime() + termMs) : paidThru;
    if (!renewal && start) renewal = new Date(start.getTime() + termMs);
    if (!autopay && paidThru && paidThru < today) flags.push('paid-thru-past');
    if (start && paidThru && start > paidThru) flags.push('begin-after-paid-thru');
    if (paidThru && paidThru.getUTCFullYear() >= 2029) flags.push('paid-thru-2029+');

    const addr = { line1: street, city: csz.city, state: csz.state, zip: csz.zip };
    if (!subscribers.has(key)) {
      subscribers.set(key, {
        key,
        email: finalEmail,
        firstName: name.firstName,
        lastName: name.lastName,
        phone: cleanPhone(r['Phone'], flags),
        addr,
        hasDelivery: !isDigital,
      });
    } else {
      const s = subscribers.get(key);
      if (!isDigital && !s.hasDelivery) { s.addr = addr; s.hasDelivery = true; }
    }
    subs.push({
      subNum,
      key,
      flags,
      type: rate ? rate.product : isDigital ? 'DIGITAL' : 'PRINT',
      tier: `${zone}-${lenCount}${lenUnit}`,
      deliveryMethod: dm,
      startDate: start || today,
      renewalDate: renewal || today,
      rateId: rate ? rate.id : null,
      multiStep,
      loginId: r['Login ID'] || null,
      lastLoginAt: parseDate(r['Last Login']),
      name: `${name.lastName}, ${name.firstName}`,
      zone,
    });
  }
  return { subscribers: [...subscribers.values()], subs };
}

function summarize(plan) {
  const cnt = {};
  for (const s of plan.subs) for (const f of s.flags) { const k = f.split(':')[0]; cnt[k] = (cnt[k] || 0) + 1; }
  const types = {};
  for (const s of plan.subs) types[s.type] = (types[s.type] || 0) + 1;
  return { cnt, types };
}

function csvCell(v) { return '"' + String(v).replace(/"/g, '""') + '"'; }

async function main() {
  const args = process.argv.slice(2);
  const files = [];
  let paperName = 'The Journal';
  const commit = args.includes('--commit');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--file') files.push(args[++i]);
    else if (args[i] === '--paper') paperName = args[++i];
  }
  if (!files.length) { console.error('Usage: node scripts/importNewzware.js --paper "The Journal" --file <report.txt> [--file ...] [--commit]'); process.exit(1); }

  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  try {
    const paper = await prisma.paper.findFirst({ where: { name: { contains: paperName, mode: 'insensitive' } } });
    if (!paper) throw new Error(`No paper matching "${paperName}" found.`);
    const rates = await prisma.rate.findMany({ where: { paperId: paper.id } });
    console.log(`Paper: ${paper.name} | Rates in Hub for this paper: ${rates.length}`);
    if (rates.length) console.log('Sample rate:', JSON.stringify({ code: rates[0].code, zone: rates[0].zone, deliveryMethod: rates[0].deliveryMethod, lengthCount: rates[0].lengthCount, lengthUnit: rates[0].lengthUnit }));

    let rows = [];
    for (const f of files) { const r = parseReport(f); console.log(`Read ${r.length} rows from ${f}`); rows = rows.concat(r); }
    const seen = new Set(); const dups = [];
    rows = rows.filter((r) => { if (seen.has(r['SUB NUM'])) { dups.push(r['SUB NUM']); return false; } seen.add(r['SUB NUM']); return true; });
    if (dups.length) console.log(`Skipped ${dups.length} repeated SUB NUMs across files.`);

    const today = new Date();
    const plan = buildPlan(rows, rates, today);

    let existingSubs = new Set();
    try {
      existingSubs = new Set((await prisma.subscription.findMany({ where: { newzwareSubNum: { not: null } }, select: { newzwareSubNum: true } })).map((x) => x.newzwareSubNum));
    } catch (e) {
      console.log('NOTE: Subscription.newzwareSubNum not found - run the migration first (see instructions). Treating as empty.');
    }
    const existingEmails = new Map((await prisma.subscriber.findMany({ select: { id: true, email: true } })).map((x) => [x.email.toLowerCase(), x.id]));

    const { cnt, types } = summarize(plan);
    const newSubs = plan.subs.filter((s) => !existingSubs.has(s.subNum));
    console.log('\n=== PLAN ===');
    console.log(`Rows: ${rows.length} | Subscribers: ${plan.subscribers.length} | Subscriptions: ${plan.subs.length} | already imported: ${plan.subs.length - newSubs.length}`);
    console.log('Types:', JSON.stringify(types));
    console.log('Flags:', JSON.stringify(cnt, null, 1));
    console.log(`Subscribers matching an email already in the Hub: ${plan.subscribers.filter((s) => existingEmails.has(s.email)).length}`);

    fs.mkdirSync('import-data', { recursive: true });
    const out = ['SUB NUM,Name,Zone,Flags'].concat(plan.subs.filter((s) => s.flags.length).map((s) => [s.subNum, s.name, s.zone, s.flags.join('; ')].map(csvCell).join(',')));
    fs.writeFileSync(path.join('import-data', 'import-problems.csv'), out.join('\n'));
    console.log(`Rows with flags written to import-data/import-problems.csv (${out.length - 1}).`);

    if (!commit) { console.log('\nDRY RUN - nothing was written. Re-run with --commit to import.'); return; }

    console.log('\nCommitting...');
    const idByKey = new Map();
    let created = 0, reused = 0, made = 0, n = 0;
    const subscriberByKey = new Map(plan.subscribers.map((s) => [s.key, s]));
    for (const s of newSubs) {
      let id = idByKey.get(s.key);
      if (!id) {
        const sub = subscriberByKey.get(s.key);
        id = existingEmails.get(sub.email);
        if (id) reused++;
        else {
          const a = sub.addr;
          const data = { firstName: sub.firstName, lastName: sub.lastName, email: sub.email, phone: sub.phone,
            billingAddressLine1: a.line1, billingCity: a.city, billingState: a.state, billingZip: a.zip };
          if (sub.hasDelivery) Object.assign(data, { deliveryAddressLine1: a.line1, deliveryCity: a.city, deliveryState: a.state, deliveryZip: a.zip });
          id = (await prisma.subscriber.create({ data })).id;
          existingEmails.set(sub.email, id); created++;
        }
        idByKey.set(s.key, id);
      }
      await prisma.subscription.create({ data: {
        subscriberId: id, paperId: paper.id, type: s.type, tier: s.tier, status: 'ACTIVE',
        startDate: s.startDate, renewalDate: s.renewalDate, deliveryMethod: s.deliveryMethod,
        newzwareSubNum: s.subNum, rateId: s.rateId, multiStep: s.multiStep, loginId: s.loginId, lastLoginAt: s.lastLoginAt,
        importNotes: s.flags.join('; ') || null } });
      made++;
      if (++n % 100 === 0) console.log(`  ${n}/${newSubs.length}`);
    }
    console.log(`Done. Subscribers created: ${created}, reused: ${reused}. Subscriptions created: ${made}.`);
  } finally {
    await prisma.$disconnect();
  }
}

module.exports = { parseReport, buildPlan, summarize, parseCSZ, splitName };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
