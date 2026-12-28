import {beforeEach, describe, expect, it, vi} from 'vitest'

const {config, files, play, waitForRequest, findRenderers} = vi.hoisted(() => ({
  config: {DLNA_RENDERER_URL: 'http://192.168.0.23:16150/d.xml', DLNA_RENDERER_UDN: 'uuid:tv', STREAM_PORT: '8765', STREAM_HOST: 'auto'},
  files: vi.fn(),
  play: vi.fn(),
  waitForRequest: vi.fn(),
  findRenderers: vi.fn(),
}))

vi.mock('../config', () => ({appConfig: config}))
vi.mock('./torrent-client', () => ({torrentClient: {files}}))
vi.mock('./dlna-renderer', () => ({DlnaRenderer: vi.fn().mockImplementation(() => ({play}))}))
vi.mock('./ssdp', () => ({findRenderers}))
vi.mock('./stream-server', () => ({
  streamServer: {waitForRequest, pathFor: (hash: string, index: number, name: string) => `/t/${hash}/${index}/${name}`},
  contentTypeFor: () => 'video/x-matroska',
}))

import {CastService, localAddressFor} from './cast'

const interfaces = {
  en0: [{address: '192.168.0.16', netmask: '255.255.255.0', family: 'IPv4', internal: false}],
  utun3: [{address: '10.8.0.2', netmask: '255.255.255.0', family: 'IPv4', internal: false}],
  lo0: [{address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true}],
} as never

describe('localAddressFor', () => {
  it('takes the address on the television’s network, not the first one', () => {
    expect(localAddressFor('10.8.0.9', interfaces)).toBe('10.8.0.2')
    expect(localAddressFor('192.168.0.23', interfaces)).toBe('192.168.0.16')
  })

  it('falls back to some outside address when no network matches', () => {
    expect(localAddressFor('172.16.0.5', interfaces)).toBe('192.168.0.16')
  })
})

describe('CastService.cast', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    config.DLNA_RENDERER_URL = 'http://192.168.0.23:16150/d.xml'
    files.mockResolvedValue([{index: 0, name: 'Film/film.mkv', size: 10}])
    play.mockResolvedValue(undefined)
    waitForRequest.mockResolvedValue(true)
  })

  it('counts as played once the television asks for the file', async () => {
    const result = await new CastService().cast({hash: 'h'})

    expect(result.title).toBe('film.mkv')
    expect(result.url).toMatch(/^http:\/\/192\.168\.0\.\d+:8765\/t\/h\/0\/film\.mkv$|^http:\/\/[\d.]+:8765\//)
    // Waiting starts before Play: a quick television asks before Play answers.
    expect(waitForRequest.mock.invocationCallOrder[0]).toBeLessThan(play.mock.invocationCallOrder[0])
  })

  it('says so when no television has been chosen', async () => {
    config.DLNA_RENDERER_URL = ''

    await expect(new CastService().cast({hash: 'h'})).rejects.toMatchObject({code: 'no_tv'})
  })

  it('does not call it played when the television accepted and never asked', async () => {
    waitForRequest.mockResolvedValue(false)

    await expect(new CastService().cast({hash: 'h'})).rejects.toMatchObject({code: 'tv_no_request'})
  })

  it('finds a television that moved to another port and tries there', async () => {
    play.mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValueOnce(undefined)
    findRenderers.mockResolvedValue([{name: 'TV', location: 'http://192.168.0.23:16151/d.xml', udn: 'uuid:tv'}])

    await expect(new CastService().cast({hash: 'h'})).resolves.toMatchObject({title: 'film.mkv'})
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('reports a television that cannot be reached', async () => {
    play.mockRejectedValue(new Error('ECONNREFUSED'))
    findRenderers.mockResolvedValue([])

    await expect(new CastService().cast({hash: 'h'})).rejects.toMatchObject({code: 'tv_unreachable'})
  })
})
