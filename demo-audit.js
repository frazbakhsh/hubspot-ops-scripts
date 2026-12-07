#!/usr/bin/env node
/**
 * demo-audit.js — READ-ONLY audit of the HubSpot portal for the demo-booked deal automation.
 * Makes no changes. Writes demo-audit.json and prints a summary.
 *
 * Requirements: Node 18+ (uses built-in fetch, no npm install needed)
 *
 * Run (macOS/Linux):      HUBSPOT_TOKEN=pat-xxx node demo-audit.js
 * Run (Windows PowerShell): $env:HUBSPOT_TOKEN="pat-xxx"; node demo-audit.js
 *
 * Private app scopes (read-only):
 *   crm.objects.contacts.read, crm.objects.deals.read, crm.schema.deals.read,
 *   crm.objects.owners.read, forms, content, automation,
 *   scheduler.meetings.meeting-link.read
 * If a section fails with 403, the error message in the summary names the missing scope.
 */

const fs = require('fs');

const TOKEN = process.env.HUBSPOT_TOKEN;
const PAGE_SLUG = 'request-a-demo';
const MEETING_LOOKBACK_DAYS = 90;
const BASE = 'https://api.hubapi.com';
const OUT_FILE = 'demo-audit.json';

if (!TOKEN) {
  console.error('Set HUBSPOT_TOKEN first (see the header of this file).');
  process.exit(1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { generatedAt: new Date().toISOString(), errors: {} };

async function hs(method, path, body) {
  await sleep(120); // stay well under private-app rate limits
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const scopes = data?.context?.requiredGranularScopes || data?.errors?.[0]?.context?.requiredGranularScopes;
    const msg = `${method} ${path.split('?')[0]} -> ${res.status}: ${data?.message || text}`.slice(0, 400);
    throw new Error(scopes ? `${msg} | needs scope(s): ${[].concat(scopes).join(', ')}` : msg);
  }
  return data;
}

async function section(name, fn) {
  try {
    report[name] = await fn();
    console.log(`✓ ${name}`);
  } catch (e) {
    report.errors[name] = e.message;
    console.log(`✗ ${name}: ${e.message}`);
  }
}

async function listAll(path, max = 2000) {
  const out = [];
  let after;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const page = await hs('GET', `${path}${sep}limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`);
    out.push(...(page?.results || []));
    after = page?.paging?.next?.after;
  } while (after && out.length < max);
  return out;
}

const countBy = (arr, fn) =>
  Object.entries(arr.reduce((m, x) => { const k = fn(x); m[k] = (m[k] || 0) + 1; return m; }, {}))
    .sort((a, b) => b[1] - a[1])
    .reduce((o, [k, v]) => { o[k] = v; return o; }, {});

// Keeps the meeting-type part of a title and drops the attendee name after the separator
const titlePattern = t => (t || '(no title)').split(/\s[-–|:]\s|\swith\s|\sbetween\s/i)[0].trim();

(async () => {
  // 1. Account
  await section('account', async () => {
    const a = await hs('GET', '/account-info/v3/details');
    return { portalId: a.portalId, dataHostingLocation: a.dataHostingLocation, timeZone: a.timeZone, accountType: a.accountType };
  });

  // 2. Sales pipeline (confirms stage IDs and which stages count as closed)
  await section('salesPipeline', async () => {
    const p = await hs('GET', '/crm/v3/pipelines/deals/default');
    return {
      id: p.id,
      label: p.label,
      stages: p.stages
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .map(s => ({ id: s.id, label: s.label, probability: s.metadata?.probability, isClosed: s.metadata?.isClosed })),
    };
  });

  // 3. Owners (to turn user IDs into names)
  const ownerById = {}, ownerByUserId = {};
  await section('owners', async () => {
    const owners = await listAll('/crm/v3/owners');
    owners.forEach(o => {
      const n = `${o.firstName || ''} ${o.lastName || ''}`.trim() || o.email;
      ownerById[o.id] = n;
      if (o.userId) ownerByUserId[o.userId] = n;
    });
    return owners.map(o => ({ id: o.id, userId: o.userId, name: ownerById[o.id], email: o.email }));
  });

  // 4. The demo page: find which form and which scheduling page are embedded on it
  const found = { formIds: new Set(), meetingUrls: new Set() };
  await section('demoPage', async () => {
    const hits = [];
    for (const kind of ['landing-pages', 'site-pages']) {
      const pages = await listAll(`/cms/v3/pages/${kind}?archived=false`, 3000);
      pages.filter(p => (p.slug || '').replace(/^\//, '') === PAGE_SLUG).forEach(p => hits.push({ kind, p }));
    }
    hits.forEach(({ p }) => {
      const s = JSON.stringify(p);
      for (const m of s.matchAll(/"(?:form_id|formId|guid|form_guid)"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gi)) found.formIds.add(m[1]);
      for (const m of s.matchAll(/meetings(?:-[a-z0-9]+)?\.hubspot\.com\/[A-Za-z0-9_\-\/]+/g)) found.meetingUrls.add(m[0]);
    });
    return {
      pagesFound: hits.map(({ kind, p }) => ({ kind, id: p.id, name: p.name, url: p.url, state: p.state, publishDate: p.publishDate })),
      embeddedFormIds: [...found.formIds],
      embeddedMeetingUrls: [...found.meetingUrls],
      // raw module data, so embeds the regex missed can still be spotted
      modules: hits.map(({ p }) => ({ widgets: p.widgets, widgetContainers: p.widgetContainers, layoutSections: p.layoutSections })),
    };
  });

  // 5. Forms: the one on the page, plus anything named like a demo/booking form
  await section('forms', async () => {
    const forms = await listAll('/marketing/v3/forms?archived=false&formTypes=all');
    const matched = forms.filter(f => found.formIds.has(f.id) || /demo|meeting|book/i.test(f.name || ''));
    return {
      totalForms: forms.length,
      matched: matched.map(f => ({
        id: f.id,
        name: f.name,
        formType: f.formType,
        onDemoPage: found.formIds.has(f.id),
        updatedAt: f.updatedAt,
        fields: (f.fieldGroups || []).flatMap(g => g.fields || []).map(x => ({
          name: x.name, label: x.label, objectTypeId: x.objectTypeId, fieldType: x.fieldType, required: x.required, hidden: x.hidden,
        })),
        postSubmitAction: f.displayOptions?.postSubmitAction ?? null,
        configuration: f.configuration ?? null,
      })),
    };
  });

  // 6. Scheduling pages (meeting links)
  await section('meetingLinks', async () => {
    const links = await listAll('/scheduler/v3/meetings/meeting-links');
    const onPage = l => [...found.meetingUrls].some(u => l.slug && u.replace(/\/$/, '').endsWith('/' + l.slug));
    return links.map(l => ({
      id: l.id,
      name: l.name,
      slug: l.slug,
      link: l.link,
      type: l.type,
      organizer: ownerByUserId[l.organizerUserId] || l.organizerUserId,
      members: (l.userIdsOfLinkMembers || []).map(u => ownerByUserId[u] || u),
      onDemoPage: onPage(l),
    }));
  });

  // 7. Recent meetings: which sources/titles exist, and whether booked meetings already land on deals
  await section('recentMeetings', async () => {
    const since = Date.now() - MEETING_LOOKBACK_DAYS * 864e5;
    const properties = ['hs_meeting_title', 'hs_meeting_source', 'hs_createdate', 'hubspot_owner_id', 'hs_meeting_outcome'];
    const rows = [];
    let after;
    do {
      const res = await hs('POST', '/crm/v3/objects/meetings/search', {
        filterGroups: [{ filters: [{ propertyName: 'hs_createdate', operator: 'GTE', value: String(since) }] }],
        sorts: [{ propertyName: 'hs_createdate', direction: 'DESCENDING' }],
        properties, limit: 100, after,
      });
      rows.push(...(res.results || []));
      after = res.paging?.next?.after;
    } while (after && rows.length < 2000);

    const sources = [...new Set(rows.map(r => r.properties.hs_meeting_source || '(empty)'))];
    const titlesBySource = {};
    sources.forEach(src => {
      titlesBySource[src] = countBy(rows.filter(r => (r.properties.hs_meeting_source || '(empty)') === src), r => titlePattern(r.properties.hs_meeting_title));
    });

    const booked = rows.filter(r => r.properties.hs_meeting_source === 'MEETINGS_PUBLIC');
    const sample = booked.slice(0, 50);
    let withDeal = 0, withContact = 0;
    if (sample.length) {
      const inputs = sample.map(r => ({ id: r.id }));
      const d = await hs('POST', '/crm/v4/associations/meetings/deals/batch/read', { inputs });
      const c = await hs('POST', '/crm/v4/associations/meetings/contacts/batch/read', { inputs });
      withDeal = (d.results || []).filter(x => (x.to || []).length).length;
      withContact = (c.results || []).filter(x => (x.to || []).length).length;
    }

    return {
      lookbackDays: MEETING_LOOKBACK_DAYS,
      totalMeetings: rows.length,
      countBySource: countBy(rows, r => r.properties.hs_meeting_source || '(empty)'),
      titlePatternsBySource: titlesBySource,
      bookedViaSchedulingPage: {
        total: booked.length,
        byOwner: countBy(booked, r => ownerById[r.properties.hubspot_owner_id] || r.properties.hubspot_owner_id || '(no owner)'),
        sampleSize: sample.length,
        sampleWithAssociatedDeal: withDeal,
        sampleWithAssociatedContact: withContact,
      },
    };
  });

  // 8. Recent submissions of the matched forms (field names and fill counts only, no values)
  await section('recentSubmissions', async () => {
    const out = {};
    for (const f of report.forms?.matched || []) {
      const res = await hs('GET', `/form-integrations/v1/submissions/forms/${f.id}?limit=50`);
      const subs = res.results || [];
      const filled = {};
      subs.forEach(s => (s.values || []).forEach(v => { if (v.value !== '' && v.value != null) filled[v.name] = (filled[v.name] || 0) + 1; }));
      out[f.name] = {
        sampled: subs.length,
        latest: subs.slice(0, 5).map(s => ({ submittedAt: new Date(s.submittedAt).toISOString(), pageUrl: s.pageUrl })),
        fieldFillCounts: filled,
      };
    }
    return out;
  });

  // 9. Workflows that might overlap: use the demo form, meetings, Slack, deal stages, or custom code
  await section('workflows', async () => {
    const flows = await listAll('/automation/v4/flows', 1000);
    const formIds = (report.forms?.matched || []).map(f => f.id);
    const flagged = [];
    for (const f of flows) {
      let detail;
      try { detail = await hs('GET', `/automation/v4/flows/${f.id}`); } catch { continue; }
      const s = JSON.stringify(detail);
      const hits = [];
      if (formIds.some(id => s.includes(id))) hits.push('uses demo form');
      if (/meeting/i.test(s)) hits.push('mentions meetings');
      if (/slack/i.test(s)) hits.push('Slack action');
      if (/qualifiedtobuy|"dealstage"/.test(s)) hits.push('touches deal stage');
      if (/CUSTOM_CODE/.test(s)) hits.push('custom code');
      if (hits.length) flagged.push({ id: f.id, name: detail.name || f.name, isEnabled: detail.isEnabled ?? f.isEnabled, objectTypeId: detail.objectTypeId || f.objectTypeId, hits, detail });
    }
    return { totalWorkflows: flows.length, flagged };
  });

  // 10. Deal properties: do the new ones exist yet, and what source/type fields are available
  await section('dealProperties', async () => {
    const all = (await hs('GET', '/crm/v3/properties/deals')).results || [];
    return {
      automationPropsExist: ['last_demo_booked', 'demo_attendee', 'demo_deal_outcome'].map(n => ({ name: n, exists: all.some(p => p.name === n) })),
      dealtypeOptions: all.find(p => p.name === 'dealtype')?.options?.map(o => ({ label: o.label, value: o.value })) || [],
      sourceRelated: all
        .filter(p => /source|demo|lead|utm|channel|inbound/i.test(`${p.name} ${p.label}`))
        .map(p => ({ name: p.name, label: p.label, type: p.type, fieldType: p.fieldType, custom: !p.hubspotDefined })),
    };
  });

  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));

  // Summary
  const m = report.recentMeetings;
  console.log('\n──────── SUMMARY ────────');
  console.log('Portal:', report.account?.portalId, '| hosting:', report.account?.dataHostingLocation);
  console.log('Discovery stage ID:', report.salesPipeline?.stages?.find(s => /discovery/i.test(s.label))?.id);
  console.log('Demo page found:', report.demoPage?.pagesFound?.length || 0, '| forms on it:', report.demoPage?.embeddedFormIds?.length || 0, '| scheduler URLs on it:', report.demoPage?.embeddedMeetingUrls?.length || 0);
  console.log('Matched forms:', (report.forms?.matched || []).map(f => `${f.name}${f.onDemoPage ? ' (on page)' : ''}`).join('; ') || 'none');
  console.log('Scheduling pages:', report.meetingLinks?.length ?? '?', '| on demo page:', (report.meetingLinks || []).filter(l => l.onDemoPage).map(l => l.name).join(', ') || 'none detected');
  if (m) {
    console.log(`Meetings (last ${m.lookbackDays}d) by source:`, JSON.stringify(m.countBySource));
    const b = m.bookedViaSchedulingPage;
    console.log(`Booked via scheduling page: ${b.total} | sample of ${b.sampleSize}: ${b.sampleWithAssociatedDeal} already on a deal, ${b.sampleWithAssociatedContact} on a contact`);
  }
  console.log('Workflows flagged for overlap:', report.workflows?.flagged?.length ?? '?', 'of', report.workflows?.totalWorkflows ?? '?');
  if (Object.keys(report.errors).length) console.log('Errors:', JSON.stringify(report.errors, null, 2));
  console.log(`\nFull report written to ${OUT_FILE}`);
})();
