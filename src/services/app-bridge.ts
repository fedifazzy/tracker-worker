/**
 * Messages between the worker and the macOS app that runs it. The app starts
 * the worker with Electron's utilityProcess.fork, which gives the child a
 * parentPort; in Docker there is none, and every call here does nothing.
 */

/** What the worker tells the app. */
export type ToApp =
  | {type: 'identity'; mode: 'key' | 'legacy' | 'unpaired'; workerId: string | null; ownerName: string | null; link: string | null}
  | {type: 'activity'; downloading: number; playing: boolean}

/** What the app asks of the worker. */
export type FromApp = {type: 'poll-now'} | {type: 'disconnect'}

type ParentPort = {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: {data: unknown}) => void): void
}

const parentPort: ParentPort | undefined = (process as unknown as {parentPort?: ParentPort}).parentPort

export const appBridge = {
  send(message: ToApp): void {
    parentPort?.postMessage(message)
  },

  on<T extends FromApp['type']>(type: T, handler: (message: Extract<FromApp, {type: T}>) => void): void {
    parentPort?.on('message', ({data}) => {
      if ((data as FromApp)?.type === type) handler(data as Extract<FromApp, {type: T}>)
    })
  },
}
