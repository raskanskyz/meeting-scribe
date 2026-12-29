import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { appendChat, readChat } from './chat.ts'

// The recording-chat plan keeps the thread with the recording after Stop.
test('a recording conversation survives a fresh read in the same folder', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scribe-chat-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await appendChat(dir, {
    question: 'What meeting is this?',
    answer: { provider: 'Claude Code', model: 'sonnet', parts: [
      { text: 'This is the second meeting.', cites: [{ seg: 0, start: 66.81 }] }
    ] }
  })
  await appendChat(dir, {
    question: 'What comes next?',
    answer: { provider: 'Claude Code', model: 'sonnet', parts: [
      { text: 'The agenda.', cites: [{ seg: 1, start: 74.2 }] }
    ] }
  })
  const turns = await readChat(dir)
  assert.deepEqual(turns.map((turn) => turn.question), ['What meeting is this?', 'What comes next?'])
  assert.equal(turns[0].answer.parts[0].cites[0].start, 66.81)
})

test('an unreadable conversation is not overwritten by a later answer', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scribe-chat-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'chat.json')
  await fs.writeFile(file, '[{"question":"What meeting is this?"')
  await assert.rejects(appendChat(dir, {
    question: 'What comes next?',
    answer: { provider: 'Claude Code', model: 'sonnet', parts: [{ text: 'The agenda.', cites: [] }] }
  }))
  assert.equal(await fs.readFile(file, 'utf8'), '[{"question":"What meeting is this?"')
})
