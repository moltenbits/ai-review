import { execCommand } from './providers/utils.mjs';

export async function getCurrentBranch(cwd = process.cwd()) {
  const res = await execCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd });
  return res.code === 0 ? res.stdout.trim() : 'HEAD';
}

export async function detectMainBranch(cwd = process.cwd()) {
  const sym = await execCommand(
    'git',
    ['symbolic-ref', 'refs/remotes/origin/HEAD'],
    { cwd },
  );
  if (sym.code === 0 && sym.stdout.trim()) {
    return sym.stdout.trim().replace(/^refs\/remotes\/origin\//, '');
  }

  for (const candidate of ['main', 'master']) {
    const check = await execCommand('git', ['rev-parse', '--verify', candidate], { cwd });
    if (check.code === 0) return candidate;
  }

  return 'main';
}

export async function getLocalReviewTarget({
  cwd = process.cwd(),
  all = false,
  targetPath = '',
  baseBranch = '',
} = {}) {
  const branch = await getCurrentBranch(cwd);

  if (all) {
    const args = targetPath ? ['ls-files', '--', targetPath] : ['ls-files'];
    const res = await execCommand('git', args, { cwd });
    if (res.code !== 0) {
      throw new Error(`git ls-files failed: ${res.stderr.trim()}`);
    }
    const files = res.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      mode: 'full',
      branch,
      baseBranch: '',
      modeLabel: targetPath ? `Codebase Audit (--all ${targetPath})` : 'Codebase Audit (--all)',
      diffText: '',
      files,
      commits: [],
    };
  }

  const base = baseBranch || (await detectMainBranch(cwd));
  const range = `${base}...HEAD`;
  const diffArgs = targetPath ? ['diff', range, '--', targetPath] : ['diff', range];
  const nameArgs = targetPath
    ? ['diff', range, '--name-only', '--', targetPath]
    : ['diff', range, '--name-only'];

  let diffRes = await execCommand('git', diffArgs, { cwd });
  let nameRes = await execCommand('git', nameArgs, { cwd });
  let modeLabel = `Changes from ${base} (Change-Focused)`;
  let commits = [];

  if (diffRes.code === 0 && diffRes.stdout.trim() !== '') {
    const logRes = await execCommand('git', ['log', `${base}..HEAD`, '--oneline', '-n', '20'], {
      cwd,
    });
    if (logRes.code === 0) {
      commits = logRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  } else {
    const uncommittedArgs = targetPath ? ['diff', 'HEAD', '--', targetPath] : ['diff', 'HEAD'];
    const uncommittedNames = targetPath
      ? ['diff', 'HEAD', '--name-only', '--', targetPath]
      : ['diff', 'HEAD', '--name-only'];
    diffRes = await execCommand('git', uncommittedArgs, { cwd });
    nameRes = await execCommand('git', uncommittedNames, { cwd });
    modeLabel = 'Uncommitted changes (Change-Focused)';
  }

  if (diffRes.code !== 0) {
    throw new Error(`git diff failed: ${diffRes.stderr.trim()}`);
  }

  const files = nameRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    mode: 'diff',
    branch,
    baseBranch: base,
    modeLabel,
    diffText: diffRes.stdout,
    files,
    commits,
  };
}
