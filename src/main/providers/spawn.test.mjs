import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { runCli } from './spawn.ts'

// The recording-chat plan requires Cancel to end the AI process.
test('cancelling a running question terminates its provider process', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scribe-provider-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ready = path.join(dir, 'ready')
  let started
  const observed = new Promise((resolve) => { started = resolve })
  const watcher = fs.watch(dir, () => { if (fs.statSync(ready, { throwIfNoEntry: false })?.size) started() })
  t.after(() => watcher.close())
  const controller = new AbortController()
  const result = runCli('AI tool', process.execPath, ['-e',
    "require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)", ready],
    'What was decided?', 10000, process.env, controller.signal)
  await observed
  const pid = Number(fs.readFileSync(ready, 'utf8'))
  controller.abort()
  await assert.rejects(result, /cancelled/i)
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})
