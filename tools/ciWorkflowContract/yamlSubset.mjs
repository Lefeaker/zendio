import { isMap, parseDocument } from 'yaml';

function checkedDocument(workflow) {
  const document = parseDocument(workflow, { merge: true });
  const issue = document.errors[0] ?? document.warnings[0];
  if (issue) throw issue;
  return document;
}

export function parseCompositeSteps(action) {
  const document = checkedDocument(action);
  const runs = document.toJS().runs;
  if (runs?.using !== 'composite' || !Array.isArray(runs.steps)) {
    throw new Error('Expected a composite action with steps.');
  }
  return runs.steps.map((step, index) =>
    parseStep(step, document.getIn(['runs', 'steps', index, 'uses'], true)?.comment)
  );
}

export function parseCiWorkflowJobs(workflow) {
  const document = checkedDocument(workflow);
  if (!isMap(document.get('jobs'))) {
    throw new Error('CI workflow has no top-level jobs mapping.');
  }

  const source = document.toJS();
  const jobs = new Map();
  for (const [id, job] of Object.entries(source.jobs)) {
    const node = document.getIn(['jobs', id]);
    if (!isMap(node) || !Array.isArray(job.steps)) {
      throw new Error(`CI workflow job "${id}" must be a mapping with steps.`);
    }
    const [start, end] = node.range;
    jobs.set(id, {
      id,
      fields: Object.keys(job),
      block: workflow.slice(start, end),
      name: job.name,
      runsOn: job['runs-on'],
      timeoutMinutes: String(job['timeout-minutes']),
      env: job.env,
      needs: job.needs,
      strategy: job.strategy,
      if: job.if,
      continueOnError: job['continue-on-error'],
      steps: job.steps.map((step, index) => {
        const uses = node.getIn(['steps', index, 'uses'], true);
        return parseStep(step, uses?.comment);
      })
    });
  }
  return { order: [...jobs.keys()], jobs, topLevelFields: Object.keys(source) };
}

function parseStep(step, usesComment) {
  // Retain the public step shape, including the required major-version pin comment.
  const parsed = Object.create(null);
  for (const [key, value] of Object.entries(step)) {
    if (key === 'env' && value) {
      if (
        Object.hasOwn(value, 'ZENDIO_JOB_CLASS') ||
        Object.hasOwn(value, 'ZENDIO_JOB_TIMEOUT_MINUTES') ||
        Object.hasOwn(value, 'ZENDIO_RECOVERY_SHARD')
      ) {
        throw new Error(`Step "${step.name}" shadows the job command context.`);
      }
      parsed.env = '';
    } else if (key === 'with' && typeof value?.path === 'string') {
      parsed.with = { ...value, path: value.path.replace(/\n$/u, '') };
    } else if (key === 'uses' && usesComment) {
      parsed.uses = `${value} #${usesComment}`;
    } else {
      const field = key.replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase());
      parsed[field] = value;
    }
  }
  return parsed;
}
