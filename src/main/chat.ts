import fsp from 'node:fs/promises'
import path from 'node:path'
import type { AskTurn } from '../shared/types'

const fileOf = (dir: string) => path.join(dir, 'chat.json')

export async function readChat(dir: string): Promise<AskTurn[]> {
  try {
    const value: unknown = JSON.parse(await fsp.readFile(fileOf(dir), 'utf8'))
    if (!Array.isArray(value)) throw new Error('The saved conversation is not a list.')
    const valid = value.every((turn): turn is AskTurn =>
      typeof turn?.question === 'string' &&
      typeof turn?.answer?.provider === 'string' &&
      typeof turn?.answer?.model === 'string' &&
      (turn.answer.warning === undefined || typeof turn.answer.warning === 'string') &&
      Array.isArray(turn?.answer?.parts) &&
      turn.answer.parts.every((part: unknown) => {
        const p = part as { text?: unknown; cites?: unknown } | null
        return typeof p?.text === 'string' && Array.isArray(p.cites) &&
          p.cites.every((cite: unknown) => {
            const c = cite as { seg?: unknown; start?: unknown } | null
            return Number.isInteger(c?.seg) && typeof c?.start === 'number' && Number.isFinite(c.start)
          })
      })
    )
    if (!valid) throw new Error('The saved conversation has an unreadable turn.')
    return value as AskTurn[]
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export async function appendChat(dir: string, turn: AskTurn): Promise<void> {
  const turns = await readChat(dir)
  const file = fileOf(dir)
  const tmp = `${file}.tmp`
  await fsp.writeFile(tmp, JSON.stringify([...turns, turn], null, 2))
  await fsp.rename(tmp, file)
}
