import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Box, Stack, Inline, Text, Strong, Button, Select, Textfield, TextArea, Label, Checkbox,
  DatePicker, SectionMessage, Spinner, Lozenge, Link, useProductContext,
} from '@forge/react';
import { invoke, requestJira } from '@forge/bridge';

const today = () => new Date().toISOString().slice(0, 10);

function formatHours(h) {
  const total = Math.round((h || 0) * 60);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function App() {
  const context = useProductContext();
  const issue = context && context.extension && context.extension.issue;
  const project = context && context.extension && context.extension.project;

  const [state, setState] = useState(null);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const [projectOpt, setProjectOpt] = useState(null);
  const [taskOpt, setTaskOpt] = useState(null);
  const [notes, setNotes] = useState('');
  const [hours, setHours] = useState('');
  const [spentDate, setSpentDate] = useState(today());
  const [logToJira, setLogToJira] = useState(true);

  const payloadBase = issue && {
    issueId: issue.id,
    issueKey: issue.key,
    projectId: project ? project.id : '',
    summary,
  };

  const load = useCallback(async () => {
    if (!issue) return;
    const s = await invoke('getState', { issueId: issue.id });
    setState(s);
  }, [issue && issue.id]);

  useEffect(() => {
    load();
    if (issue) {
      requestJira(`/rest/api/3/issue/${issue.id}?fields=summary`)
        .then((r) => r.json())
        .then((j) => setSummary((j.fields && j.fields.summary) || ''))
        .catch(() => {});
    }
  }, [load]);

  const run = async (name, payload, done) => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await invoke(name, payload);
      if (res && res.error) setMessage({ type: 'error', text: res.error });
      else if (done) setMessage({ type: 'success', text: done(res) });
      await load();
    } catch (e) {
      setMessage({ type: 'error', text: e.message || String(e) });
    } finally {
      setBusy(false);
    }
  };

  if (!state) return <Spinner label="Loading Harvest" />;

  if (state.error) {
    return (
      <SectionMessage appearance="error" title="Harvest">
        <Text>{state.error}</Text>
        <Button onClick={load}>Try again</Button>
      </SectionMessage>
    );
  }

  if (!state.connected) {
    return (
      <Stack space="space.100">
        <Text>Track time in Harvest without leaving this issue.</Text>
        <Button appearance="primary" isDisabled={busy} onClick={() => run('connect', {})}>
          Connect your Harvest account
        </Button>
      </Stack>
    );
  }

  if (state.needsAccount) {
    return (
      <Stack space="space.100">
        <Label labelFor="account">Choose your Harvest account</Label>
        <Select
          id="account"
          options={state.accounts.map((a) => ({ label: a.name, value: a.id }))}
          onChange={(o) => run('selectAccount', { accountId: o.value })}
        />
      </Stack>
    );
  }

  const projectOptions = state.projects.map((p) => ({
    label: p.client ? `${p.name} (${p.client})` : p.name,
    value: p.id,
  }));
  const selectedProject = projectOpt && state.projects.find((p) => p.id === projectOpt.value);
  const taskOptions = selectedProject ? selectedProject.tasks.map((t) => ({ label: t.name, value: t.id })) : [];
  const canSubmit = projectOpt && taskOpt && !busy;

  const formPayload = () => ({
    ...payloadBase,
    harvestProjectId: projectOpt.value,
    harvestTaskId: taskOpt.value,
    notes,
  });

  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Text>
          <Strong>{state.user.name}</Strong> · {state.company.name}
        </Text>
        <Lozenge appearance="success">{formatHours(state.totalHours)} on this issue</Lozenge>
      </Inline>

      {message && (
        <SectionMessage appearance={message.type === 'error' ? 'error' : 'success'}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}

      {state.running ? (
        <Box>
          <Stack space="space.100">
            <Inline space="space.100" alignBlock="center">
              <Lozenge appearance="inprogress">Timer running</Lozenge>
              <Text>
                {state.running.project} / {state.running.task} · {formatHours(state.running.hours)}
              </Text>
            </Inline>
            <Checkbox label="Also log this time as a Jira worklog" isChecked={logToJira}
              onChange={(e) => setLogToJira(e.target.checked)} />
            <Button appearance="warning" isDisabled={busy}
              onClick={() => run('stopTimer', { ...payloadBase, timeEntryId: state.running.id, logToJira },
                (r) => `Timer stopped at ${formatHours(r.entry.hours)}${r.worklogId ? ', worklog added' : ''}.`)}>
              Stop timer
            </Button>
          </Stack>
        </Box>
      ) : (
        <Stack space="space.100">
          <Label labelFor="project">Project</Label>
          <Select id="project" options={projectOptions} value={projectOpt}
            onChange={(o) => { setProjectOpt(o); setTaskOpt(null); }} placeholder="Choose a Harvest project" />
          <Label labelFor="task">Task</Label>
          <Select id="task" options={taskOptions} value={taskOpt} onChange={setTaskOpt}
            isDisabled={!projectOpt} placeholder="Choose a task" />
          <Label labelFor="notes">Notes</Label>
          <TextArea id="notes" value={notes} onChange={(e) => setNotes(e.target.value)}
            placeholder={issue ? `${issue.key}: ${summary}` : ''} />
          <Button appearance="primary" isDisabled={!canSubmit}
            onClick={() => run('startTimer', formPayload(), () => 'Timer started in Harvest.')}>
            Start timer
          </Button>
          <Text>or log time you already spent</Text>
          <Inline space="space.100">
            <Box>
              <Label labelFor="hours">Hours</Label>
              <Textfield id="hours" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="1.5" />
            </Box>
            <Box>
              <Label labelFor="date">Date</Label>
              <DatePicker id="date" value={spentDate} onChange={setSpentDate} />
            </Box>
          </Inline>
          <Checkbox label="Also log this time as a Jira worklog" isChecked={logToJira}
            onChange={(e) => setLogToJira(e.target.checked)} />
          <Button isDisabled={!canSubmit || !hours}
            onClick={() => run('logTime', { ...formPayload(), hours, spentDate, logToJira },
              (r) => `Logged ${formatHours(r.entry.hours)} in Harvest${r.worklogId ? ' and in Jira' : ''}.`)}>
            Log time
          </Button>
        </Stack>
      )}

      {state.entries.length > 0 && (
        <Stack space="space.050">
          <Text><Strong>Your Harvest entries for this issue</Strong></Text>
          {state.entries.slice(0, 5).map((e) => (
            <Text key={e.id}>
              {e.spentDate} · {formatHours(e.hours)} · {e.project} / {e.task}
            </Text>
          ))}
        </Stack>
      )}

      <Inline space="space.100">
        <Link href={state.company.baseUri} openNewTab>Open Harvest</Link>
        {state.multipleAccounts && (
          <Button appearance="subtle" onClick={() => run('disconnect', {})}>Switch account</Button>
        )}
      </Inline>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
