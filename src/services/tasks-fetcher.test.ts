import {beforeEach, describe, expect, it, vi} from 'vitest'

const {client, processor} = vi.hoisted(() => ({
  client: {get: vi.fn(), post: vi.fn()},
  processor: {process: vi.fn()},
}))

vi.mock('./tracker-client', () => ({createTrackerClient: () => client}))
vi.mock('./task-processor', () => ({taskProcessor: processor, addingHashes: new Set<string>()}))
vi.mock('./progress-reporter', () => ({progressReporter: {start: vi.fn()}}))
vi.mock('./worker-identity', () => ({workerIdentity: {canCall: () => true, refresh: vi.fn(), refused: vi.fn()}}))

import {TasksFetcher} from './tasks-fetcher'
import {TaskError, TaskType} from '../models'

const task = {id: 7, type: TaskType.ADD_TORRENT, payload: {magnetLink: 'magnet:?'}} as const
const reported = () => client.post.mock.calls.filter((call) => call[0] === '/task-done').map((call) => call[1])

describe('TasksFetcher.handle', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it('reports a failure by its code', async () => {
    processor.process.mockRejectedValue(new TaskError('no_space', '90 GB do not fit'))
    client.post.mockResolvedValue({})

    await new TasksFetcher().handle(task)

    expect(reported()).toEqual([{id: 7, type: TaskType.ADD_TORRENT, payload: undefined, error: 'no_space'}])
  })

  it('reports anything else as failed, without its message', async () => {
    processor.process.mockRejectedValue(new Error('ENOENT /Users/fedi/secret'))
    client.post.mockResolvedValue({})

    await new TasksFetcher().handle(task)

    expect(reported()[0]).toMatchObject({error: 'failed'})
    expect(JSON.stringify(reported())).not.toContain('secret')
  })

  // A laptop that lost its network halfway gets the report through later.
  it('tries a report again until the server takes it', async () => {
    processor.process.mockResolvedValue({hash: 'h', filesList: []})
    const unavailable = Object.assign(new Error('503'), {response: {status: 503}})
    client.post.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable).mockResolvedValue({})

    const done = new TasksFetcher().handle(task)
    await vi.advanceTimersByTimeAsync(60_000)
    await done

    expect(reported()).toHaveLength(3)
  })

  it('does not try again a report the server refused', async () => {
    processor.process.mockResolvedValue(undefined)
    client.post.mockRejectedValue(Object.assign(new Error('400'), {response: {status: 400}}))

    await new TasksFetcher().handle(task)

    expect(reported()).toHaveLength(1)
  })
})
