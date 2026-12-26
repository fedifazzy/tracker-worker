import {beforeEach, describe, expect, it, vi} from 'vitest'

const {client, disk} = vi.hoisted(() => ({
  client: {start: vi.fn(), filesList: vi.fn(), files: vi.fn(), removeAndDelete: vi.fn()},
  disk: {checkFolder: vi.fn(), freeBytes: vi.fn(), filesystemType: vi.fn()},
}))

vi.mock('../config', () => ({isApp: true, appConfig: {DOWNLOADS_DIR: '/Users/fedi/feditracker'}}))
vi.mock('./torrent-client', () => ({torrentClient: client}))
vi.mock('./cast', () => ({castService: {}}))
vi.mock('./disk', async (importOriginal) => ({...(await importOriginal<typeof import('./disk')>()), ...disk}))

import {addingHashes, TaskProcessor} from './task-processor'
import {TaskError} from '../models'

const GB = 1024 ** 3

describe('TaskProcessor.addTorrent in the app', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    addingHashes.clear()
    client.start.mockResolvedValue('hash')
    client.filesList.mockResolvedValue([{id: 0, filename: 'film.mkv'}])
    disk.filesystemType.mockResolvedValue('apfs')
    disk.freeBytes.mockResolvedValue(100 * GB)
  })

  it('adds a download that fits and keeps it on the list until its start is reported', async () => {
    client.files.mockResolvedValue([{index: 0, name: 'film.mkv', size: 15 * GB}])

    expect(await new TaskProcessor().addTorrent({magnetLink: 'magnet:?'})).toEqual({
      hash: 'hash',
      filesList: [{id: 0, filename: 'film.mkv'}],
    })
    expect(addingHashes.has('hash')).toBe(true)
  })

  it('refuses a download larger than the room left, and takes it back out', async () => {
    client.files.mockResolvedValue([{index: 0, name: 'remux.mkv', size: 120 * GB}])

    await expect(new TaskProcessor().addTorrent({magnetLink: 'magnet:?'})).rejects.toMatchObject({code: 'no_space'})
    expect(client.removeAndDelete).toHaveBeenCalledWith('hash')
    expect(addingHashes.has('hash')).toBe(false)
  })

  it('refuses a file over 4 GB on FAT32', async () => {
    disk.filesystemType.mockResolvedValue('msdos')
    client.files.mockResolvedValue([{index: 0, name: 'film.mkv', size: 5 * GB}])

    await expect(new TaskProcessor().addTorrent({magnetLink: 'magnet:?'})).rejects.toMatchObject({code: 'fat32'})
  })

  it('does not even add a download when the folder is gone', async () => {
    disk.checkFolder.mockRejectedValue(new TaskError('no_folder'))

    await expect(new TaskProcessor().addTorrent({magnetLink: 'magnet:?'})).rejects.toMatchObject({code: 'no_folder'})
    expect(client.start).not.toHaveBeenCalled()
  })
})
