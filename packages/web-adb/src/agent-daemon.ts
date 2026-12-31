import type { Adb, AdbShellProtocolProcess } from '@yume-chan/adb'
import { abortable } from './helpers.js'
import { agentCommand } from './agent.js'

export interface AgentVolumeStream {
  level: number
  min: number
  max: number
}

export interface AgentBluetoothDevice {
  name: string
  address: string
  battery?: number
}

export interface AgentControlState {
  sdk: number
  unlocked: boolean
  interactive: boolean
  airplane: boolean
  ringerMode: 'normal' | 'vibrate' | 'silent' | 'unknown'
  nightMode: 'auto' | 'yes' | 'no' | 'unknown'
  battery: {
    percent: number | null
    charging: boolean
    status: string
    power: string
    temperature?: number
    voltageMv?: number
    currentMa?: number
  }
  wifi: {
    enabled: boolean | null
    connected: boolean | null
    ssid?: string
    rssi?: number
  }
  bluetooth: {
    enabled: boolean | null
    connectedDevices: AgentBluetoothDevice[]
  }
  brightness: {
    level: number | null
    auto: boolean | null
    display?: {
      level: number
      min: number
      max: number
    }
  }
  volumes: Record<string, AgentVolumeStream>
}

export interface AgentEventFrame {
  event: string
  ts: number
  data: unknown
}

export type AgentEventListener = (frame: AgentEventFrame) => void

interface WireFrame {
  type?: string
  id?: string
  ok?: boolean
  error?: string
  data?: unknown
  event?: string
  ts?: number
}

const encoder = new TextEncoder()

export class WebUsbAgentDaemon {
  private readonly pending = new Map<
    string,
    { resolve: (data: unknown) => void; reject: (error: Error) => void }
  >()
  private readonly listeners = new Set<AgentEventListener>()
  private seq = 0
  private closed = false
  private writer?: ReturnType<AdbShellProtocolProcess['stdin']['getWriter']>
  private writeChain = Promise.resolve()

  private constructor(
    private readonly process: AdbShellProtocolProcess,
    private readonly onExit: () => void,
  ) {}

  static async start(
    adb: Adb,
    dexPath: string,
    signal: AbortSignal | undefined,
    onExit: () => void,
  ): Promise<WebUsbAgentDaemon> {
    if (!adb.subprocess.shellProtocol) throw new Error('当前设备不支持 ADB Shell v2')
    const startupSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
      : AbortSignal.timeout(10000)
    const proc = await abortable(
      adb.subprocess.shellProtocol.spawn(agentCommand(dexPath, 'daemon'), startupSignal),
      startupSignal,
      (p) => p.kill(),
    )
    const daemon = new WebUsbAgentDaemon(proc, onExit)
    daemon.writer = proc.stdin.getWriter()

    let resolveReady!: () => void
    let rejectReady!: (err: Error) => void
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    void daemon.readLoop(resolveReady, rejectReady)

    try {
      await abortable(readyPromise, startupSignal, () => daemon.close())
      return daemon
    } catch (error) {
      await daemon.close()
      throw error
    }
  }

  private async readLoop(resolveReady: () => void, rejectReady: (err: Error) => void) {
    const decoder = new TextDecoder()
    let buffer = ''
    let ready = false
    try {
      for await (const chunk of this.process.stdout) {
        buffer += decoder.decode(chunk, { stream: true })
        for (;;) {
          const newline = buffer.indexOf('\n')
          if (newline < 0) break
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (!line) continue
          let frame: WireFrame
          try {
            frame = JSON.parse(line) as WireFrame
          } catch {
            continue
          }
          if (frame.type === 'ready') {
            if (!ready) {
              ready = true
              resolveReady()
            }
          } else if (frame.type === 'response' && frame.id) {
            const req = this.pending.get(frame.id)
            if (req) {
              this.pending.delete(frame.id)
              if (frame.ok) req.resolve(frame.data)
              else req.reject(new Error(frame.error || 'Agent 请求失败'))
            }
          } else if (frame.type === 'event' && frame.event) {
            const evt: AgentEventFrame = {
              event: frame.event,
              ts: frame.ts ?? Date.now(),
              data: frame.data,
            }
            for (const listener of this.listeners) {
              try {
                listener(evt)
              } catch {
                /* isolate listener errors */
              }
            }
          }
        }
      }
    } catch {
      /* process closed or aborted */
    } finally {
      this.closed = true
      const err = new Error('设备 Agent 已断开')
      if (!ready) rejectReady(err)
      for (const [, req] of this.pending) req.reject(err)
      this.pending.clear()
      this.listeners.clear()
      this.onExit()
    }
  }

  get isClosed() {
    return this.closed
  }

  subscribe(listener: AgentEventListener) {
    if (this.closed) return () => {}
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  call<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
    timeout = 12000,
  ): Promise<T> {
    if (this.closed || !this.writer) return Promise.reject(new Error('设备 Agent 未连接'))
    signal?.throwIfAborted()
    const id = String(++this.seq)
    const line = JSON.stringify(params ? { id, method, params } : { id, method }) + '\n'
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        this.pending.delete(id)
        cleanup()
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new DOMException('已取消', 'AbortError'),
        )
      }
      const timer = setTimeout(() => {
        this.pending.delete(id)
        cleanup()
        reject(new Error(`Agent ${method} 超时`))
      }, timeout)
      signal?.addEventListener('abort', onAbort, { once: true })

      this.pending.set(id, {
        resolve: (data) => {
          cleanup()
          resolve(data as T)
        },
        reject: (err) => {
          cleanup()
          reject(err)
        },
      })

      const writer = this.writer!
      this.writeChain = this.writeChain
        .then(() => writer.write(encoder.encode(line)))
        .catch((error) => {
          const entry = this.pending.get(id)
          if (entry) {
            this.pending.delete(id)
            entry.reject(error instanceof Error ? error : new Error(String(error)))
          }
        })
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      await this.writer?.write(encoder.encode('{"id":"0","method":"shutdown"}\n')).catch(() => {})
      await this.writer?.close().catch(() => {})
    } finally {
      this.writer?.releaseLock()
      this.writer = undefined
      await Promise.resolve(this.process.kill()).catch(() => {})
    }
  }
}
