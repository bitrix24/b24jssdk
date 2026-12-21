/**
 * Unit tests for PullClient lifecycle hardening (#222). Runs in the `jsSdk:unit`
 * CI project (Node, no DOM). Covers:
 *   - Deliverable 1: SSR / Node safety — construct + start() must not throw when
 *     `window` / `navigator` / `document` are undefined; the guarded globals
 *     (navigator.onLine, window.WebSocket) degrade instead of throwing.
 *   - Deliverable 2: unified timer + window-listener registry — after destroy()
 *     every armed timer is cleared (clearTimeout/clearInterval spied) and every
 *     window listener registered by init() is removed.
 *   - Deliverable 3: an in-flight start() is neutralised by the start-generation
 *     token when destroy() runs before loadConfig() resolves.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { PullClient } from '../../../packages/jssdk/src/pullClient/client'
import { WebSocketConnector } from '../../../packages/jssdk/src/pullClient/web-socket-connector'
import { SubscriptionType } from '../../../packages/jssdk/src/types/pull'
import type { TypeB24 } from '../../../packages/jssdk/src/types/b24'
// Installing these by descriptor, and restoring the original, is what keeps this
// file independent of the order the suite runs its files in — see
// `test/0_setup/browser-globals.ts` for why assignment is not equivalent.
import { defineGlobal, restoreGlobal } from '../../0_setup/browser-globals'

type Listener = (...args: any[]) => void

function installWindowStub() {
  const added = new Map<string, Set<Listener>>()
  const removed: Array<{ type: string, handler: Listener }> = []
  const stub = {
    added,
    removed,
    WebSocket: function WebSocketStub() {},
    addEventListener(type: string, handler: Listener) {
      if (!added.has(type)) {
        added.set(type, new Set())
      }
      added.get(type)!.add(handler)
    },
    removeEventListener(type: string, handler: Listener) {
      removed.push({ type, handler })
      added.get(type)?.delete(handler)
    }
  }
  defineGlobal('window', stub)
  defineGlobal('document', { location: { href: 'https://test.local/' } })
  defineGlobal('navigator', { onLine: true })
  defineGlobal('XMLHttpRequest', class {
    responseType = ''
    onreadystatechange: Listener | null = null
    open() {}
    send() {}
    abort() {}
    setRequestHeader() {}
    addEventListener() {}
    removeEventListener() {}
  })
  return stub
}

function clearGlobals() {
  restoreGlobal('window')
  restoreGlobal('document')
  restoreGlobal('navigator')
  restoreGlobal('XMLHttpRequest')
}

function createClient(): PullClient {
  return new PullClient({
    b24: {} as unknown as TypeB24,
    userId: 42,
    siteId: 'test',
    serverEnabled: true,
    skipStorageInit: true,
    skipCheckRevision: true
  })
}

const VALID_CONFIG = {
  server: { config_timestamp: 1 },
  channels: {},
  publicChannels: {}
} as any

// region Deliverable 1 — SSR / Node safety ////
describe('PullClient SSR safety (#222 D1)', () => {
  afterEach(() => {
    clearGlobals()
  })

  it('constructs without throwing when window/navigator/document are undefined', () => {
    clearGlobals()
    expect(() => createClient()).not.toThrow()
  })

  it('isWebSocketSupported() returns false (no throw) without a window', () => {
    clearGlobals()
    const client = createClient()
    expect(() => client.isWebSocketSupported()).not.toThrow()
    expect(client.isWebSocketSupported()).toBe(false)
  })

  it('getDebugInfo() does not throw when navigator is undefined', () => {
    clearGlobals()
    const client = createClient()
    expect(() => client.getDebugInfo()).not.toThrow()
    expect(client.getDebugInfo()['Browser online']).toBe('N')
  })

  it('start() does not throw under SSR (loadConfig/connect stubbed)', async () => {
    clearGlobals()
    // window/navigator/document AND XMLHttpRequest all stay undefined — a real
    // Node/SSR runtime. init() (run inside start()) must construct the
    // LongPollingConnector without a global XHR: the connector defers
    // `new XMLHttpRequest()` to connect(), so construct/init/start stay
    // ReferenceError-free. Only the network round-trip (connect) is stubbed,
    // because there is genuinely no transport to exercise under SSR. (#222)
    const client = createClient()
    const internal = client as any
    internal.loadConfig = () => Promise.resolve({ ...VALID_CONFIG })
    internal.connect = () => Promise.resolve()

    // Pass a config so _config is seeded before setConfig() iterates it.
    await expect(client.start({ ...VALID_CONFIG })).resolves.toBe(true)
    // init() must have picked long-polling (no window.WebSocket), constructed
    // the long-polling connector without throwing (lazy XHR), and registered no
    // window listeners.
    expect(internal._connectionType).toBe('longPolling')
    expect(internal._connectors.longPolling).toBeTruthy()
    expect(internal._windowListeners.length).toBe(0)

    client.destroy()
  })

  it('long-polling connect() degrades to onError (no throw) when XMLHttpRequest is absent', async () => {
    // Directly exercise the connector's SSR path: with no global XHR, connect()
    // must surface a clean Error via the onError callback rather than throwing a
    // raw ReferenceError. (#222)
    clearGlobals()
    const { LongPollingConnector } = await import(
      '../../../packages/jssdk/src/pullClient/long-polling-connector'
    )
    const onError = vi.fn()
    const connector = new LongPollingConnector({
      parent: {
        isProtobufSupported: () => false,
        isJsonRpc: () => true,
        getConnectionPath: () => 'https://test.local/pull'
      },
      onOpen: () => {},
      onMessage: () => {},
      onDisconnect: () => {},
      onError
    } as any)

    expect(() => connector.connect()).not.toThrow()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0]).toBeInstanceOf(Error)
  })
})
// endregion ////

// region Deliverable 2 — timer + listener registry ////
describe('PullClient teardown registry (#222 D2)', () => {
  beforeEach(() => {
    installWindowStub()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    clearGlobals()
  })

  it('destroy() clears every armed timer and leaves none pending', () => {
    const client = createClient()
    const internal = client as any
    internal.init()

    internal.updateWatch(true)
    internal.scheduleReconnect(5)
    internal.scheduleRestart(1000, 'test', 5)
    internal.scheduleRestoreWebSocketConnection()
    internal.startCheckConfig()
    internal.updatePingWaitTimeout()

    const armed = vi.getTimerCount()
    expect(armed).toBeGreaterThanOrEqual(6)

    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    client.destroy()

    // Every setTimeout-backed timer went through clearTimeout, the interval
    // through clearInterval, and nothing is left scheduled.
    expect(clearTimeoutSpy).toHaveBeenCalled()
    expect(clearIntervalSpy).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    // Advancing time fires nothing new.
    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(vi.getTimerCount()).toBe(0)

    clearTimeoutSpy.mockRestore()
    clearIntervalSpy.mockRestore()
  })

  it('destroy() removes every window listener init() registered', () => {
    const client = createClient()
    const internal = client as any
    internal.init()

    const stub = (globalThis as any).window
    const removeSpy = vi.spyOn(stub, 'removeEventListener')

    expect(internal._windowListeners.length).toBe(3)

    client.destroy()

    expect(removeSpy).toHaveBeenCalledTimes(3)
    expect(internal._windowListeners.length).toBe(0)
    for (const type of ['beforeunload', 'offline', 'online']) {
      expect(stub.added.get(type)?.size ?? 0).toBe(0)
    }
  })
})
// endregion ////

// region Deliverable 3 — abort an in-flight start() ////
describe('PullClient in-flight start() abort (#222 D3)', () => {
  beforeEach(() => {
    installWindowStub()
  })

  afterEach(() => {
    clearGlobals()
  })

  it('destroy() during a pending loadConfig() rejects the start and runs no post-destroy work', async () => {
    const client = createClient()
    const internal = client as any

    let resolveLoad!: (config: any) => void
    internal.loadConfig = () => new Promise((resolve) => {
      resolveLoad = resolve
    })
    const connectSpy = vi.fn(() => Promise.resolve())
    const setConfigSpy = vi.spyOn(internal, 'setConfig')
    internal.connect = connectSpy

    const startPromise = client.start()
    const rejection = expect(startPromise).rejects.toMatchObject({
      ex: { error: 'PULL_DISPOSED' }
    })

    // Tear the client down while loadConfig() is still in flight, then let it
    // resolve: the continuation must bail on the generation-token mismatch.
    client.destroy()
    resolveLoad(VALID_CONFIG)

    await rejection
    expect(connectSpy).not.toHaveBeenCalled()
    expect(setConfigSpy).not.toHaveBeenCalled()
  })

  it('a superseded start() is neutralised by the generation token even when NOT disposed', async () => {
    // The previous case can't distinguish the generation-token guard from the
    // `_disposed` guard, because destroy() trips both at once. Here `_disposed`
    // stays false and ONLY the generation moves forward, so this pins the token
    // half specifically: reverting the `_startGeneration !== startGeneration`
    // clause makes this fail. (#222)
    const client = createClient()
    const internal = client as any

    let resolveFirst!: (config: any) => void
    let calls = 0
    internal.loadConfig = () => new Promise((resolve) => {
      calls += 1
      if (calls === 1) {
        resolveFirst = resolve
      }
      // The second loadConfig() stays pending forever.
    })
    const connectSpy = vi.fn(() => Promise.resolve())
    const setConfigSpy = vi.spyOn(internal, 'setConfig')
    internal.connect = connectSpy

    // First start(): captures generation N, loadConfig #1 pending.
    const firstStart = client.start()
    firstStart.catch(() => {})

    // Simulate the in-flight reset that lets a fresh start() supersede the first
    // WITHOUT destroy(), so _disposed stays false: the second start() bumps the
    // generation and begins its own loadConfig.
    internal._startingPromise = null
    const secondStart = client.start()
    secondStart.catch(() => {})

    // Resolve the FIRST loadConfig: its continuation captured the old generation,
    // which has since moved on (and _disposed is false), so it must bail with
    // PULL_DISPOSED and run no setConfig/connect.
    resolveFirst(VALID_CONFIG)

    await expect(firstStart).rejects.toMatchObject({
      ex: { error: 'PULL_DISPOSED' }
    })
    expect(internal._disposed).toBe(false)
    expect(setConfigSpy).not.toHaveBeenCalled()
    expect(connectSpy).not.toHaveBeenCalled()

    client.destroy()
  })
})
// endregion ////

describe('PullClient stop and reconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    installWindowStub()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    clearGlobals()
  })

  it.each(['resolve', 'reject'])('ignores a late config %s across stop and a new start', async (outcome) => {
    const client = createClient()
    const internal = client as any
    let finish!: () => void
    let resume!: (config: any) => void
    internal.loadConfig = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => outcome === 'resolve' ? resolve(VALID_CONFIG) : reject(new Error('late'))
      }))
      .mockImplementation(() => new Promise((resolve) => { resume = resolve }))
    internal.setConfig = vi.fn()
    internal.connect = vi.fn().mockResolvedValue(undefined)
    const cancelled = client.start().catch(e => e.ex?.error)
    client.stop()
    const next = client.start()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    const same = client.start()
    expect(internal.loadConfig).toHaveBeenCalledTimes(2)
    expect(internal.setConfig).not.toHaveBeenCalled()
    resume(VALID_CONFIG)
    expect(await Promise.all([cancelled, next, same])).toEqual(['PULL_STOPPED', true, true])
    expect(internal.connect).toHaveBeenCalledTimes(1)
    client.destroy()
  })

  it('settles a pending handshake and stays offline across online events and reconnect timers', async () => {
    const client = createClient()
    const internal = client as any
    internal.loadConfig = vi.fn().mockResolvedValue(VALID_CONFIG)
    internal.setConfig = vi.fn()
    const transport = { connect: vi.fn(), disconnect: vi.fn(), connected: false }
    vi.spyOn(client, 'connector', 'get').mockReturnValue(transport as any)
    const cancelled = vi.fn()
    client.start().catch(cancelled)
    await vi.advanceTimersByTimeAsync(0)
    internal.onOnline()
    expect(transport.connect).toHaveBeenCalledTimes(1)
    internal.scheduleReconnect(1)
    client.stop()
    internal.onOnline()
    await vi.advanceTimersByTimeAsync(2000)
    expect(cancelled).toHaveBeenCalledWith(expect.objectContaining({ ex: expect.objectContaining({ error: 'PULL_STOPPED' }) }))
    expect(client.status).toBe('offline')
    expect(transport.connect).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    client.destroy()
  })

  it('cannot resurrect a stopped client from a pending restart', async () => {
    const client = createClient()
    const internal = client as any
    internal.loadConfig = vi.fn().mockResolvedValue(VALID_CONFIG)
    internal.setConfig = vi.fn()
    internal.connect = vi.fn().mockResolvedValue(undefined)
    client.restart()
    client.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(internal.setConfig).not.toHaveBeenCalled()
    expect(internal.connect).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    client.destroy()
  })

  it('can retry after a synchronous transport failure', async () => {
    const client = createClient()
    const internal = client as any
    internal.loadConfig = vi.fn().mockResolvedValue(VALID_CONFIG)
    internal.setConfig = vi.fn()
    const connect = vi.fn().mockImplementationOnce(() => {
      throw new Error('bad path')
    })
      .mockImplementationOnce(() => internal.onWebSocketOpen())
    vi.spyOn(client, 'connector', 'get').mockReturnValue({ connect, disconnect: vi.fn() } as any)
    await expect(client.start()).rejects.toThrow('bad path')
    await expect(client.start()).resolves.toBe(true)
    expect(internal._windowListeners).toHaveLength(3)
    client.destroy()
  })

  it('rejects a status subscription before start instead of leaving it pending', async () => {
    const client = createClient()
    await expect(client.subscribeUserStatusChange(42, vi.fn())).rejects.toMatchObject({ name: 'ErrorNotConnected' })
    client.destroy()
  })

  it('restores one subscription per user, handles a refused restore and retries on the next open', async () => {
    const client = createClient()
    const internal = client as any
    internal.init()
    vi.spyOn(client, 'isConnected').mockReturnValue(true)
    const rpc = vi.spyOn(internal._jsonRpcAdapter, 'executeOutgoingRpcCommand').mockResolvedValue(undefined)
    const first = vi.fn()
    const second = vi.fn()
    await client.subscribeUserStatusChange(42, first)
    await client.subscribeUserStatusChange(42, second)
    const method = rpc.mock.calls[0]![0]
    rpc.mockClear().mockRejectedValueOnce(new Error('refused'))
    const log = vi.spyOn(client.getLogger(), 'error')
    internal.onWebSocketOpen()
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith(method, { userId: 42 })
    internal.onWebSocketOpen()
    expect(rpc).toHaveBeenCalledTimes(2)
    internal.emitUserStatusChange(42, true)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    await client.unsubscribeUserStatusChange(42, first)
    await client.unsubscribeUserStatusChange(42, second)
    rpc.mockClear()
    internal.onWebSocketOpen()
    expect(rpc).not.toHaveBeenCalled()
    client.destroy()
  })

  it('joins the retry handshake and keeps one handler through an explicit restart', async () => {
    const client = createClient()
    const internal = client as any
    internal.loadConfig = vi.fn().mockResolvedValue(VALID_CONFIG)
    internal.setConfig = vi.fn()
    vi.spyOn(client, 'isWebSocketAllowed').mockReturnValue(true)
    const open = vi.spyOn(WebSocketConnector.prototype, 'connect').mockImplementation(() => {})
    const callback = vi.fn()
    client.subscribe({ type: SubscriptionType.Server, moduleId: 'application', callback })
    const initial = client.start()
    await vi.advanceTimersByTimeAsync(0)
    const socket = client.connector as WebSocketConnector
    socket.connected = true
    await initial
    socket.connected = false
    await vi.advanceTimersByTimeAsync(700)
    const joined = client.start()
    internal.onOnline()
    expect(open).toHaveBeenCalledTimes(2)
    expect(client.connector).toBe(socket)
    socket.connected = true
    await expect(joined).resolves.toBe(true)
    client.restart()
    const restarted = client.start()
    await vi.advanceTimersByTimeAsync(0)
    const replacement = client.connector as WebSocketConnector
    expect(replacement).not.toBe(socket)
    replacement.connected = true
    await expect(restarted).resolves.toBe(true)
    expect(open).toHaveBeenCalledTimes(3)
    expect(internal.loadConfig).toHaveBeenCalledTimes(2)
    internal.emit({ type: SubscriptionType.Server, moduleId: 'application', data: { command: 'probe' } })
    expect(callback).toHaveBeenCalledTimes(1)
    client.destroy()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lets a status listener stop before the transport opens', async () => {
    const client = createClient()
    const internal = client as any
    internal.loadConfig = vi.fn().mockResolvedValue(VALID_CONFIG)
    internal.setConfig = vi.fn()
    vi.spyOn(client, 'isWebSocketAllowed').mockReturnValue(true)
    const connect = vi.spyOn(WebSocketConnector.prototype, 'connect').mockImplementation(() => {})
    client.subscribe({ type: SubscriptionType.Status, callback: () => client.stop() })
    await expect(client.start()).rejects.toMatchObject({ ex: { error: 'PULL_STOPPED' } })
    expect(connect).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    client.destroy()
  })
})
