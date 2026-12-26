import fs from 'fs'
import os from 'os'
import path from 'path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {appConfig} from '../config'
import {encodeName, keyHash, MeAnswer, pairingLink, WorkerIdentity} from './worker-identity'

describe('keyHash', () => {
  // The server computes the same string and compares; they must agree to the byte.
  it('matches what the server keeps', () => {
    expect(keyHash('example-key-for-tests-0123456789')).toBe('qOo62d0fYe-tljt7PRrLcw')
  })
})

describe('pairingLink', () => {
  it('stays within the 64 characters Telegram allows after start=', () => {
    const link = pairingLink('feditracker_bot', 'k'.repeat(43), 'Очень длинное имя компьютера Феди')
    const start = new URL(link).searchParams.get('start')!
    expect(start.length).toBeLessThanOrEqual(64)
    expect(start).toMatch(/^d_[A-Za-z0-9_-]+$/)
  })

  it('cuts the name between letters, never through one', () => {
    const name = Buffer.from(encodeName('Ж'.repeat(20)), 'base64url').toString('utf8')
    expect(name).toBe('Ж'.repeat(15))
  })

  it('keeps a short name whole', () => {
    expect(Buffer.from(encodeName('Fedi’s MacBook Pro'), 'base64url').toString('utf8')).toBe('Fedi’s MacBook Pro')
  })
})

describe('WorkerIdentity', () => {
  let dir: string
  const savedWorkerId = appConfig.WORKER_ID

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-'))
    appConfig.WORKER_ID = ''
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    fs.rmSync(dir, {recursive: true, force: true})
    appConfig.WORKER_ID = savedWorkerId
    vi.restoreAllMocks()
  })

  const identity = (answer: () => Promise<MeAnswer>) => new WorkerIdentity(answer, () => dir)

  it('makes a key once, readable only by its owner, and keeps it', () => {
    const first = identity(async () => ({paired: false, bot: null})).key()
    const again = identity(async () => ({paired: false, bot: null})).key()

    expect(first).toHaveLength(43)
    expect(again).toBe(first)
    expect(fs.statSync(path.join(dir, 'worker-key')).mode & 0o777).toBe(0o600)
  })

  it('uses the key once someone has pressed Start', async () => {
    const id = identity(async () => ({paired: true, workerId: 'MacBook', owner: {firstName: 'Fedi', username: null}}))

    expect(await id.refresh()).toMatchObject({mode: 'key', workerId: 'MacBook', ownerName: 'Fedi'})
    expect(id.canCall()).toBe(true)
  })

  // fedirasp must go on working between the update and the press of Start.
  it('goes on the old way while a worker from before keys is not paired', async () => {
    appConfig.WORKER_ID = 'fedirasp'
    const id = identity(async () => ({paired: false, bot: 'feditracker_bot'}))

    expect(await id.refresh()).toEqual({mode: 'legacy', workerId: 'fedirasp'})
    expect(id.canCall()).toBe(true)
  })

  it('does nothing but show its link while nobody has paired it', async () => {
    const id = identity(async () => ({paired: false, bot: 'feditracker_bot'}))

    expect(await id.refresh()).toEqual({mode: 'unpaired'})
    expect(id.canCall()).toBe(false)
    expect(vi.mocked(console.log).mock.calls.flat().join(' ')).toContain('https://t.me/feditracker_bot?start=d_')
  })

  it('stays as it was when the server cannot be reached', async () => {
    let reachable = true
    const id = identity(async () => {
      if (!reachable) throw new Error('ECONNREFUSED')
      return {paired: true, workerId: 'MacBook', owner: {firstName: null, username: 'fedi'}}
    })
    await id.refresh()
    reachable = false

    expect(await id.refresh()).toMatchObject({mode: 'key', workerId: 'MacBook'})
  })
})
