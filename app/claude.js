// "Ask Claude" for a saved plan, two ways:
//  - copyRequest: builds a self-contained request (the plan's route, cargo and
//    risk notes) for the user to paste into any AI assistant. Nothing runs.
//    This is the only way in the installed app.
//  - openReview: from a source checkout only, opens a terminal running Claude
//    Code in this project with the eve-sell-planner skill.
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

function buildRequest(runId, option) {
  buildPrompt(runId, option); // same checks on the id and option
  const { loadRun } = require('../planner/plan');
  const { printPlan } = require('../planner/cli');
  const run = loadRun(String(runId));
  if (!run) throw new Error('That plan is no longer on disk.');
  const n = Math.round(Number(option));
  return [
    'I play EVE Online and plan to haul loot to sell along the route below. Please check it for current danger before I undock.',
    '',
    'For each system marked HIGH or MEDIUM risk, and any low-sec system on the route, look for reports from the last two weeks',
    '(r/Eve, forums.eveonline.com, zKillboard): gank fleets, gate camps, events. Use web search if you can.',
    '',
    'Reply with:',
    '1. A verdict line: Go, Go with care, or Don\'t.',
    '2. The reasons, each with its source and date.',
    '3. What to do differently, if anything (detour, split the cargo, another ship, time of day).',
    '',
    'Do not redo the ISK or jump arithmetic below; it comes from live market data.',
    '',
    '--- Plan ---',
    // Without the saved-file and ESI budget lines: they only mean something here.
    printPlan({ ...run, dir: null, http: null }, n),
  ].join('\n');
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

module.exports = { buildPrompt, buildRequest, buildCommand, openReview, findOnPath };
