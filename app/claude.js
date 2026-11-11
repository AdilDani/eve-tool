// Opens a terminal running Claude Code in this project, with a prompt that
// invokes the eve-sell-planner skill for one saved plan.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { dirs } = require('../planner/paths');

// The prompt goes through a terminal's command line, so it is built only
// from characters that need no escaping there (no quotes, no semicolons).
function buildPrompt(runId, option) {
  if (!/^[0-9-]{10,30}$/.test(String(runId))) throw new Error('Bad plan id.');
  const n = Math.round(Number(option));
  if (!Number.isFinite(n) || n < 1 || n > 20) throw new Error('Bad option number.');
  return `Use the eve-sell-planner skill to review plan ${runId} option ${n}. Check the route for current gank and gate camp reports and write your verdict to data/runs/${runId}/review.md`;
}

function findOnPath(name) {
  return new Promise((resolve) => {
    const tool = process.platform === 'win32' ? 'where' : 'which';
    execFile(tool, [name], { windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const lines = String(stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      // Prefer a real executable over a shell shim on Windows.
      resolve(lines.find((l) => /\.exe$/i.test(l)) || lines[0] || null);
    });
  });
}

// Returns { program, args } for the terminal to start. `exe` and `preArgs`
// exist so a test can put a stand-in program where Claude would run.
async function buildCommand(prompt, { exe = null, preArgs = [] } = {}) {
  const root = dirs.root;
  const claude = exe || (await findOnPath('claude')) || 'claude';
  const tail = [...preArgs, prompt];
  if (process.platform === 'win32') {
    const wt = await findOnPath('wt');
    if (wt) return { program: wt, args: ['-d', root, claude, ...tail], terminal: 'Windows Terminal' };
    // No Windows Terminal: a plain console window that stays open.
    return { program: 'cmd.exe', args: ['/c', 'start', 'EVE Sell Planner', '/D', root, 'cmd', '/k', claude, ...tail], terminal: 'Command Prompt' };
  }
  if (process.platform === 'darwin') {
    const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
    const line = `cd ${quote(root)} && ${quote(claude)} ${tail.map(quote).join(' ')}`;
    const script = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(line)}\nend tell`;
    return { program: 'osascript', args: ['-e', script], terminal: 'Terminal' };
  }
  return { program: 'x-terminal-emulator', args: ['-e', claude, ...tail], terminal: 'terminal' };
}

async function openReview(runId, option, { dryRun = false } = {}) {
  const prompt = buildPrompt(runId, option);
  const planFile = path.join(dirs.runs, String(runId), 'plan.json');
  if (!fs.existsSync(planFile)) throw new Error('That plan is no longer on disk.');
  const cmd = await buildCommand(prompt);
  if (!dryRun) {
    const child = spawn(cmd.program, cmd.args, { cwd: dirs.root, detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
  }
  return { ok: true, terminal: cmd.terminal, command: [cmd.program, ...cmd.args], reviewFile: path.join(dirs.runs, String(runId), 'review.md') };
}

module.exports = { buildPrompt, buildCommand, openReview, findOnPath };
