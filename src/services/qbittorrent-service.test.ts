import {beforeEach, describe, expect, it, vi} from 'vitest'

const {api} = vi.hoisted(() => ({api: {getText: vi.fn(), post: vi.fn(), get: vi.fn()}}))

vi.mock('./qbittorrent-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./qbittorrent-api')>()),
  qbittorrentApi: api,
}))

import {QBittorrentService} from './qbittorrent-service'

describe('QBittorrentService on either version', () => {
  beforeEach(() => vi.resetAllMocks())

  it('pauses and resumes the way 4.5.2 wants', async () => {
    api.getText.mockResolvedValue('2.8.19')
    const service = new QBittorrentService()

    await service.stop('h')
    await service.resume('h')

    expect(api.post.mock.calls.map((c) => c[0])).toEqual(['/torrents/pause', '/torrents/resume'])
  })

  // 5.0 dropped pause and resume; the old names would fail with 404.
  it('stops and starts the way 5.x wants, asking for the version only once', async () => {
    api.getText.mockResolvedValue('2.16.2')
    const service = new QBittorrentService()

    await service.stop('h')
    await service.resume('h')

    expect(api.post.mock.calls.map((c) => c[0])).toEqual(['/torrents/stop', '/torrents/start'])
    expect(api.getText).toHaveBeenCalledTimes(1)
  })

  it('reports a torrent 5.x calls stopped as stopped', async () => {
    api.get.mockResolvedValue([
      {hash: 'a', name: 'A', size: 1, progress: 0.5, state: 'stoppedDL', eta: 0, completed: 0, dlspeed: 0},
      {hash: 'b', name: 'B', size: 1, progress: 0, state: 'forcedMetaDL', eta: 0, completed: 0, dlspeed: 0},
    ])
    const service = new QBittorrentService()

    const list = await service.listAll()

    expect(list.map((t) => t.status)).toEqual(['Stopped', 'Downloading'])
  })
})
