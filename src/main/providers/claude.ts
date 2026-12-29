import os from 'node:os'
import path from 'node:path'
import { runCli } from './spawn.ts'
import type { Provider } from './types'

/**
 * `claude -p --output-format json` wraps the reply in an envelope:
 * { is_error, result }. Unwrap it to the plain model text.
 */
export function unwrapClaude(stdout: string): string {
  const wrapper = JSON.parse(stdout) as { is_error?: boolean; result?: string }
  if (wrapper.is_error) throw new Error(wrapper.result || 'Claude returned an error')
  return String(wrapper.result ?? '')
}

export const claude: Provider = {
  id: 'claude',
  name: 'Claude Code',
  installUrl: 'https://claude.com/claude-code',
  binaryName: 'claude',
  // packaged Electron apps launch with a minimal PATH, so `claude` usually
  // isn't reachable the way it is from a terminal - probe the common installs
  candidatePaths: [
    path.join(os.homedir(), '.claude/local/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(os.homedir(), '.local/bin/claude'),
    path.join(os.homedir(), 'bin/claude')
  ],
  defaultModel: 'sonnet',
  supportsImages: true,
  imageHint: 'View each image with the Read tool.',

  async run(bin, prompt, { model, timeoutMs, images, signal }) {
    // a stale ANTHROPIC_API_KEY overrides subscription login and fails with
    // "Invalid API key" - strip it so the CLI always uses its own auth
    const env = { ...process.env }
    delete env.ANTHROPIC_API_KEY
    // --strict-mcp-config keeps the MCP servers and claude.ai connectors the user
    // set up for their own work out of the call: once --tools drops ToolSearch,
    // every connected tool's full definition rides in the request (hundreds of
    // tools, ~700k tokens of plan allowance per summary).
    // Screenshots are handed over as file paths in the prompt; Claude may only
    // Read inside the one temp dir holding them (dontAsk denies everything else).
    // A text-only prompt needs no tools; --tools takes several values, so
    // '--tools', '' stays last or it would swallow the flags after it.
    const toolArgs = images
      ? ['--tools=Read', '--permission-mode=dontAsk', `--add-dir=${images.dir}`]
      : ['--tools', '']
    const out = await runCli(
      'Claude',
      bin,
      ['-p', '--output-format', 'json', '--model', model, '--strict-mcp-config', ...toolArgs],
      prompt,
      timeoutMs,
      env,
      signal
    )
    return unwrapClaude(out)
  }
}
