import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

// Connect version: the browser talked to Harvest directly with an implicit-grant token kept in a cookie.
// Forge version: Harvest OAuth runs through a Forge external auth provider, tokens are stored and
// refreshed by Atlassian, and every Harvest call is made from the backend.

const resolver = new Resolver();

const harvestId = () => api.asUser().withProvider('harvest', 'harvest-id');
const harvestApi = () => api.asUser().withProvider('harvest', 'harvest-api');

class HarvestError extends Error {}

async function readJson(response) {
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const message = body.error_description || body.message || body.error || `HTTP ${response.status}`;
    throw new HarvestError(`Harvest API error: ${message}`);
  }
  return body;
}

function query(params) {
  const q = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => v !== undefined && v !== null && q.set(k, String(v)));
  const s = q.toString();
  return s ? `?${s}` : '';
}

async function harvest(accountId, method, path, params, body) {
  const response = await harvestApi().fetch(`/v2/${path}${query(params)}`, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Harvest-Account-Id': String(accountId),
      'User-Agent': 'Harvest for Jira (Forge)',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return readJson(response);
}

async function allPages(accountId, path, params, pick) {
  let page = 1;
  let result = [];
  for (;;) {
    const res = await harvest(accountId, 'GET', path, { ...params, page, per_page: 100 });
    result = result.concat(pick(res));
    if (!res.next_page) return result;
    page = res.next_page;
  }
}

const accountKey = (accountId) => `harvest-account:${accountId}`;

async function harvestAccounts() {
  const res = await harvestId().fetch('/api/v2/accounts', { headers: { Accept: 'application/json' } });
  const body = await readJson(res);
  return (body.accounts || []).filter((a) => !a.product || a.product === 'harvest');
}

async function currentAccount(atlassianAccountId) {
  const saved = await kvs.get(accountKey(atlassianAccountId));
  const accounts = await harvestAccounts();
  if (saved && accounts.some((a) => String(a.id) === String(saved))) return { accountId: saved, accounts };
  if (accounts.length === 1) {
    await kvs.set(accountKey(atlassianAccountId), accounts[0].id);
    return { accountId: accounts[0].id, accounts };
  }
  return { accountId: null, accounts };
}

function projectsFromAssignments(assignments) {
  return assignments
    .filter((a) => a.is_active)
    .map((a) => ({
      id: a.project.id,
      name: a.project.code ? `[${a.project.code}] ${a.project.name}` : a.project.name,
      client: a.client ? a.client.name : '',
      tasks: (a.task_assignments || []).filter((t) => t.is_active).map((t) => ({ id: t.task.id, name: t.task.name })),
    }));
}

function entrySummary(e) {
  return {
    id: e.id,
    spentDate: e.spent_date,
    hours: e.hours,
    notes: e.notes || '',
    isRunning: e.is_running,
    project: e.project ? e.project.name : '',
    task: e.task ? e.task.name : '',
    projectId: e.project ? e.project.id : null,
    taskId: e.task ? e.task.id : null,
  };
}

function errorResult(e) {
  if (e instanceof HarvestError) return { error: e.message };
  throw e;
}

resolver.define('getState', async ({ payload, context }) => {
  if (!(await harvestApi().hasCredentials())) return { connected: false };
  try {
    const { accountId, accounts } = await currentAccount(context.accountId);
    if (!accountId) {
      return { connected: true, needsAccount: true, accounts: accounts.map((a) => ({ id: a.id, name: a.name })) };
    }
    const [me, company, assignments, entries] = await Promise.all([
      harvest(accountId, 'GET', 'users/me'),
      harvest(accountId, 'GET', 'company'),
      allPages(accountId, 'users/me/project_assignments', {}, (r) => r.project_assignments),
      harvest(accountId, 'GET', 'time_entries', { external_reference_id: payload.issueId, user_id: undefined }),
    ]);
    const mine = (entries.time_entries || []).filter((e) => e.user && e.user.id === me.id).map(entrySummary);
    return {
      connected: true,
      account: { id: accountId, name: (accounts.find((a) => String(a.id) === String(accountId)) || {}).name },
      multipleAccounts: accounts.length > 1,
      user: { name: `${me.first_name} ${me.last_name}`.trim(), email: me.email },
      company: { name: company.name, baseUri: company.base_uri },
      projects: projectsFromAssignments(assignments),
      entries: mine,
      running: mine.find((e) => e.isRunning) || null,
      totalHours: Math.round(mine.reduce((s, e) => s + (e.hours || 0), 0) * 100) / 100,
    };
  } catch (e) {
    return errorResult(e);
  }
});

resolver.define('connect', async () => {
  // Shows the Harvest consent screen; the bridge retries the call after the user approves.
  await harvestApi().requestCredentials();
  return { ok: true };
});

resolver.define('disconnect', async ({ context }) => {
  await kvs.delete(accountKey(context.accountId));
  // Forge keeps the token until the user removes it in "Connected apps"; forget the chosen account here.
  return { ok: true };
});

resolver.define('selectAccount', async ({ payload, context }) => {
  await kvs.set(accountKey(context.accountId), payload.accountId);
  return { ok: true };
});

function externalReference(context, payload) {
  return {
    id: String(payload.issueId),
    group_id: String(payload.projectId),
    account_id: String(context.cloudId || ''),
    permalink: `${context.siteUrl}/browse/${payload.issueKey}`,
  };
}

async function logJiraWork(issueId, hours, notes, harvestEntryId) {
  const seconds = Math.max(60, Math.round(hours * 3600));
  const body = {
    timeSpentSeconds: seconds,
    comment: {
      type: 'doc',
      version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: notes ? `Harvest: ${notes}` : 'Logged from Harvest' }] }],
    },
  };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/worklog`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new HarvestError(`Jira worklog error: HTTP ${res.status} ${await res.text()}`);
  const worklog = await res.json();
  await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/worklog/${worklog.id}/properties/harvester`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ harvestTimeEntryId: harvestEntryId }),
  });
  return worklog.id;
}

resolver.define('startTimer', async ({ payload, context }) => {
  try {
    const { accountId } = await currentAccount(context.accountId);
    const today = new Date().toISOString().slice(0, 10);
    const entry = await harvest(accountId, 'POST', 'time_entries', {}, {
      project_id: Number(payload.harvestProjectId),
      task_id: Number(payload.harvestTaskId),
      spent_date: today,
      notes: payload.notes || `${payload.issueKey}: ${payload.summary || ''}`.trim(),
      external_reference: externalReference(context, payload),
    });
    return { ok: true, entry: entrySummary(entry) };
  } catch (e) {
    return errorResult(e);
  }
});

resolver.define('stopTimer', async ({ payload, context }) => {
  try {
    const { accountId } = await currentAccount(context.accountId);
    const entry = await harvest(accountId, 'PATCH', `time_entries/${payload.timeEntryId}/stop`);
    let worklogId = null;
    if (payload.logToJira) worklogId = await logJiraWork(payload.issueId, entry.hours, entry.notes, entry.id);
    return { ok: true, entry: entrySummary(entry), worklogId };
  } catch (e) {
    return errorResult(e);
  }
});

resolver.define('logTime', async ({ payload, context }) => {
  try {
    const hours = Number(String(payload.hours).replace(',', '.'));
    if (!(hours > 0)) return { error: 'Enter the time as hours, for example 1.5' };
    const { accountId } = await currentAccount(context.accountId);
    const entry = await harvest(accountId, 'POST', 'time_entries', {}, {
      project_id: Number(payload.harvestProjectId),
      task_id: Number(payload.harvestTaskId),
      spent_date: payload.spentDate,
      hours,
      notes: payload.notes || `${payload.issueKey}: ${payload.summary || ''}`.trim(),
      external_reference: externalReference(context, payload),
    });
    let worklogId = null;
    if (payload.logToJira) worklogId = await logJiraWork(payload.issueId, hours, entry.notes, entry.id);
    return { ok: true, entry: entrySummary(entry), worklogId };
  } catch (e) {
    return errorResult(e);
  }
});

export const handler = resolver.getDefinitions();
