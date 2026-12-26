import {
  AddTorrentTaskPayload,
  AddTorrentResult,
  CastResult,
  CastTaskPayload,
  DeleteFilesTaskPayload,
  SelectFileTaskPayload,
  SetPriorityTaskPayload,
  Task,
  TaskCompletePayload,
  TaskType,
  TorrentListItem,
} from '../models'
import {appConfig, isApp} from '../config'
import {TaskError} from '../models'
import {castService} from './cast'
import {torrentClient} from './torrent-client'
import {checkFolder, FAT32_MAX_FILE, filesystemType, freeBytes} from './disk'

/**
 * Hashes added by a task whose report has not been accepted yet. The
 * completion watcher leaves them alone: a download reported finished before
 * its start is known would be put down to the worker's owner rather than to
 * whoever asked for it.
 */
export const addingHashes = new Set<string>()

export class TaskProcessor {
  async process(task: Task): Promise<TaskCompletePayload> {
    console.log('Processing task', JSON.stringify(task))
    switch (task.type) {
      case TaskType.ADD_TORRENT:
        return this.addTorrent(task.payload)
      case TaskType.SELECT_FILE:
        return this.selectFiles(task.payload)
      case TaskType.GET_STATUS:
        return this.getStatus()
      case TaskType.DELETE_FILES:
        return this.deleteFiles(task.payload)
      case TaskType.LIST_TORRENTS:
        return this.listTorrents()
      case TaskType.SET_PRIORITY:
        return this.setPriority(task.payload)
      case TaskType.CAST:
        return this.cast(task.payload)
    }
  }

  async addTorrent({magnetLink}: AddTorrentTaskPayload): Promise<AddTorrentResult> {
    // On a Mac the folder may be on a disk that is not plugged in.
    if (isApp && appConfig.DOWNLOADS_DIR) await checkFolder(appConfig.DOWNLOADS_DIR)

    const hash = await torrentClient.start(magnetLink)
    addingHashes.add(hash)
    try {
      const filesList = await torrentClient.filesList(hash)
      if (isApp && appConfig.DOWNLOADS_DIR && filesList.length > 0) await this.checkRoom(hash, appConfig.DOWNLOADS_DIR)
      return {hash, filesList}
    } catch (error) {
      // A task that failed is reported without a hash, so nobody else would
      // take it off the list.
      addingHashes.delete(hash)
      throw error
    }
  }

  /**
   * Refuses a download that cannot fit, once its size is known, and takes it
   * back out of the client with whatever it already wrote. The Pi has a disk
   * of its own that someone looks after, so this runs in the app only.
   */
  private async checkRoom(hash: string, dir: string): Promise<void> {
    const files = await torrentClient.files(hash)
    const total = files.reduce((sum, file) => sum + file.size, 0)

    let refusal: TaskError | null = null
    if ((await filesystemType(dir)) === 'msdos' && files.some((file) => file.size > FAT32_MAX_FILE)) {
      refusal = new TaskError('fat32', `${dir} is FAT32 and a file is over 4 GB`)
    } else if (total > (await freeBytes(dir))) {
      refusal = new TaskError('no_space', `${total} bytes do not fit into ${dir}`)
    }

    if (refusal) {
      await torrentClient.removeAndDelete(hash)
      throw refusal
    }
  }

  async selectFiles({hash, fileId}: SelectFileTaskPayload) {
    await torrentClient.selectFile(hash, fileId)
    await torrentClient.resume(hash)
  }

  async getStatus() {
    return await torrentClient.getStatus()
  }

  async deleteFiles({hash}: DeleteFilesTaskPayload) {
    await torrentClient.removeAndDelete(hash)
  }

  async listTorrents(): Promise<TorrentListItem[]> {
    return await torrentClient.listAll()
  }

  async setPriority({hash, priority}: SetPriorityTaskPayload): Promise<void> {
    await torrentClient.setBandwidthPriority(hash, priority)
  }

  async cast(payload: CastTaskPayload): Promise<CastResult> {
    return await castService.cast(payload)
  }
}

export const taskProcessor = new TaskProcessor()
