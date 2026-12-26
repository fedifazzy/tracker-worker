import {beforeEach, describe, expect, it, vi} from 'vitest'
import type {InternalAxiosRequestConfig} from 'axios'
import {AxiosHeaders} from 'axios'

const {identity} = vi.hoisted(() => ({identity: {current: {mode: 'unpaired'} as Record<string, unknown>}}))

vi.mock('./worker-identity', () => ({workerIdentity: {get: () => identity.current}}))

import {createTrackerClient} from './tracker-client'

/** Runs the request through the client's interceptors without sending it. */
async function prepared(config: Partial<InternalAxiosRequestConfig>) {
  const client = createTrackerClient()
  const handlers = (client.interceptors.request as unknown as {handlers: {fulfilled: (c: unknown) => unknown}[]}).handlers
  let result = {headers: new AxiosHeaders(), ...config} as InternalAxiosRequestConfig
  for (const {fulfilled} of handlers) result = (await fulfilled(result)) as InternalAxiosRequestConfig
  return result
}

describe('createTrackerClient', () => {
  beforeEach(() => {
    identity.current = {mode: 'unpaired'}
  })

  it('sends the key of a paired worker and no name', async () => {
    identity.current = {mode: 'key', key: 'secret-key', workerId: 'MacBook'}

    const config = await prepared({method: 'get', url: '/get-tasks'})

    expect(config.headers.get('Authorization')).toBe('Bearer secret-key')
    expect(config.params).toBeUndefined()
  })

  it('names a worker from before keys in the query of a GET', async () => {
    identity.current = {mode: 'legacy', workerId: 'fedirasp'}

    const config = await prepared({method: 'get', url: '/get-tasks'})

    expect(config.params).toEqual({workerId: 'fedirasp'})
    expect(config.headers.get('Authorization')).toBeUndefined()
  })

  it('names it in the body of a POST', async () => {
    identity.current = {mode: 'legacy', workerId: 'fedirasp'}

    const config = await prepared({method: 'post', url: '/progress', data: {torrents: []}})

    expect(config.data).toEqual({torrents: [], workerId: 'fedirasp'})
  })

  // A retry comes through again with the body already serialised.
  it('leaves a body that is already a string alone', async () => {
    identity.current = {mode: 'legacy', workerId: 'fedirasp'}

    const config = await prepared({method: 'post', url: '/progress', data: '{"workerId":"fedirasp"}'})

    expect(config.data).toBe('{"workerId":"fedirasp"}')
  })
})
