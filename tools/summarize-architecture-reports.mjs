const outcomes = process.argv.slice(2);
const checks = ['Dependency boundaries', 'Platform allowlist', 'Design tokens'];
const valid = new Set(['success', 'failure', 'skipped', 'cancelled']);
if (outcomes.length !== checks.length || outcomes.some((value) => !valid.has(value))) {
  throw new Error('Expected three GitHub step outcomes');
}

console.log('### Architecture reports (advisory)');
console.log('| Check | Command outcome |');
console.log('| --- | --- |');
checks.forEach((check, index) => console.log(`| ${check} | ${outcomes[index]} |`));
