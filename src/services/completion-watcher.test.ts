import {beforeEach, describe, expect, it, vi} from 'vitest'

const {client, qbt, identity, adding} = vi.hoisted(() => ({
  client: {post: vi.fn()},
  qbt: {finished: vi.fn(), addTag: vi.fn()},
  identity: {paired: true},
  adding: new Set<string>(),
}))

vi.mock('./tracker-client', () => ({createTrackerClient: () => client}))
vi.mock('./qbittorrent-service', () => ({qbittorrent: qbt}))
vi.mock('./task-processor', () => ({addingHashes: adding}))
vi.mock('./worker-identity', () => ({workerIdentity: {canCall: () => identity.paired}}))

import {CompletionWatcher, REPORTED_TAG} from './completion-watcher'

describe('CompletionWatcher', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    adding.clear()
    identity.paired = true
    client.post.mockResolvedValue({})
  })

  it('reports what finished once, and marks it in qBittorrent', async () => {
    qbt.finished.mockResolvedValue([
      {hash: 'new', name: 'Film', tags: []},
      {hash: 'old', name: 'Old film', tags: [REPORTED_TAG]},
    ])

    await new CompletionWatcher().check()

    expect(client.post).toHaveBeenCalledTimes(1)
    expect(client.post).toHaveBeenCalledWith('/downloaded', {hash: 'new', torrentName: 'Film'})
    expect(qbt.addTag).toHaveBeenCalledWith('new', REPORTED_TAG)
  })

  // Reported before its start, it would be put down to the owner rather than
  // to whoever asked for it.
  it('waits for the start of a download to be reported first', async () => {
    adding.add('quick')
    qbt.finished.mockResolvedValue([{hash: 'quick', name: 'Small', tags: []}])

    await new CompletionWatcher().check()

    expect(client.post).not.toHaveBeenCalled()
  })

  it('does not mark what the server did not take', async () => {
    qbt.finished.mockResolvedValue([{hash: 'new', name: 'Film', tags: []}])
    client.post.mockRejectedValue(new Error('offline'))
    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    await new CompletionWatcher().check()

    expect(qbt.addTag).not.toHaveBeenCalled()
  })

  it('says nothing while the computer is not paired', async () => {
    identity.paired = false

    await new CompletionWatcher().check()

    expect(qbt.finished).not.toHaveBeenCalled()
  })
})
