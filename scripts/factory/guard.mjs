// Pre-tool hook for Claude Code (.claude/settings.json) and Antigravity (.agents/hooks.json): blocks what AGENTS.md
// forbids, so a rule can't be skipped by an agent that misread it. Reads the tool call as JSON on stdin.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const LIVE = '/home/ubuntu/explainer-studio';
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const antigravity = Boolean(input.toolCall);
const args = antigravity ? input.toolCall.args || {} : input.tool_input || {};
const command = String(args.CommandLine ?? args.command ?? '');
const paths = Object.values({ ...args, command: 0, CommandLine: 0 }).filter((v) => typeof v === 'string' && v.includes('/') && !v.includes('\n'));
const cwd = String(input.cwd || args.Cwd || '');

// .env.dev holds only test values and .env.example none; every other .env file holds real keys.
const SECRET = /(^|[\s'"/=<>])\.env(?!\.dev(?![\w.-])|\.example(?![\w.-]))(\.[\w-]+)?(?![\w.-])/;
const reasons = [
  [SECRET.test(command.replace(/--env-file[= ]\S+/g, '')), 'reads a .env file with real keys (pass it with --env-file instead)'],
  [paths.some((p) => SECRET.test(` ${basename(p)}`)), 'opens a .env file with real keys'],
  [/\bgit\s+push\b[^;&|]*\s(--force\b|--force-with-lease\b|-f\b)/.test(command), 'force-pushes'],
  [/\bgit\s+reset\s+[^;&|]*--hard\b/.test(command), 'runs git reset --hard'],
  [/\bgit\s+clean\s+[^;&|]*-\w*f/.test(command), 'runs git clean -f'],
  [/\b(pkill|killall)\b/.test(command), 'kills processes by name (stop only the process id you started)'],
  [(cwd === LIVE || command.includes(`cd ${LIVE}`)) && /\bgit\s+(checkout|switch)\b/.test(command),
    'switches branch or files in the live checkout (work in a worktree)'],
].filter(([hit]) => hit).map(([, why]) => why);

const reason = reasons.length ? `Blocked by scripts/factory/guard.mjs: this ${reasons.join('; ')}. See AGENTS.md.` : '';
if (antigravity) process.stdout.write(JSON.stringify(reason ? { decision: 'deny', reason } : {}));
else if (reason) { process.stderr.write(reason); process.exit(2); }
