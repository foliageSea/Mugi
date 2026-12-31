import {
  Adb,
  AdbDaemonTransport,
  LinuxFileType,
  type AdbSocket,
  type AdbShellProtocolProcess,
} from '@yume-chan/adb'
import {
  AdbDaemonWebUsbDeviceManager,
  type AdbDaemonWebUsbDevice,
} from '@yume-chan/adb-daemon-webusb'
import { ReadableStream } from '@yume-chan/stream-extra'
import type { AndroidApp, RemoteFile, SessionOptions } from './types.js'
import {
  audioEncoderFailed,
  ScrcpyAudioEncoderError,
  type ScrcpyAudioCodec,
} from './scrcpy/audio-error.js'
import { createCredentialStore, type CredentialStore } from './credentials.js'
import {
  APP_ICON_DIRECTORY,
  MAX_APP_ICON_BYTES,
  appIconCommand,
  loadAppIconHelper,
  parseAppIconVersions,
  validateAppIcon,
  validAppIconPackage,
  type AppIconSource,
} from './app-icons.js'
import {
  MAX_AGENT_JSON_BYTES,
  MAX_AGENT_THUMBNAIL_BYTES,
  agentCommand,
  decodeBase64Bytes,
  detectThumbnailMime,
  filterBatchIconPackages,
  type AgentApp,
  type AgentAppDetails,
  type AgentDisplayInfo,
  type AgentFileSearchResult,
  type AgentMediaScanResult,
  type AgentProcessSnapshot,
  type AgentUiHierarchy,
} from './agent.js'
import {
  WebUsbAgentDaemon,
  type AgentControlState,
  type AgentEventListener,
  type AgentVolumeStream,
} from './agent-daemon.js'
import { fetchServerBinary, fetchServerDigest, type ServerSource } from './server.js'
import {
  abortable,
  fileName,
  isUnlocked,
  parseApps,
  SERVER_PATH,
  SERVER_VERSION,
  serverCommand,
  serverFileMissing,
  sha256Matches,
  shellQuote,
  storagePath,
} from './helpers.js'

export interface WebUsbScrcpyChannels {
  video: AdbSocket
  audio?: AdbSocket
  control: AdbSocket
  process: AdbShellProtocolProcess
  logs: () => string
  /** Give stderr time to catch up with a failure reported by another socket. */
  settledLogs: () => Promise<string>
  close: () => Promise<void>
}

export interface WebUsbConnectionOptions {
  credentialStore?: CredentialStore
  serverSource?: ServerSource
  appIconSource?: AppIconSource
}

const defaultCredentialStore = createCredentialStore()

async function readText(stream: ReadableStream<Uint8Array>, limit = 8 << 20) {
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  for await (const chunk of stream) {
    bytes += chunk.length
    if (bytes > limit) throw new Error('设备输出超过大小限制')
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

async function readBytes(stream: ReadableStream<Uint8Array>, limit: number) {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > limit) throw new Error('设备输出超过大小限制')
    parts.push(Uint8Array.from(chunk))
  }
  const merged = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}

async function readIconBytes(stream: ReadableStream<Uint8Array>, limit: number) {
  const parts: ArrayBuffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > limit) throw new Error('设备图标输出超过大小限制')
    parts.push(Uint8Array.from(chunk).buffer)
  }
  return new Blob(parts, { type: 'image/png' })
}

function runShell(adb: Adb, command: string, signal?: AbortSignal, timeout = 15000) {
  return runShellOutput(adb, command, signal, timeout, readText)
}

async function runShellOutput<T>(
  adb: Adb,
  command: string,
  signal: AbortSignal | undefined,
  timeout: number,
  stdoutReader: (stream: ReadableStream<Uint8Array>) => Promise<T>,
  stderrLimit = 8 << 20,
) {
  signal?.throwIfAborted()
  const controller = new AbortController()
  const cancel = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('ADB 命令超时')), timeout)
  let process: AdbShellProtocolProcess | undefined
  try {
    if (!adb.subprocess.shellProtocol) throw new Error('当前设备不支持 ADB Shell v2')
    process = await abortable(
      adb.subprocess.shellProtocol.spawn(command, controller.signal),
      controller.signal,
      (p) => p.kill(),
    )
    const [stdout, stderr, exitCode] = await abortable(
      Promise.all([
        stdoutReader(process.stdout),
        readText(process.stderr, stderrLimit),
        process.exited,
      ]),
      controller.signal,
    )
    if (exitCode !== 0) {
      const stdoutText = typeof stdout === 'string' ? stdout.trim() : ''
      throw new Error(stderr.trim() || stdoutText || `命令失败（${exitCode}）`)
    }
    return stdout
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    await Promise.resolve(process?.kill()).catch(() => {})
  }
}

export class WebUsbConnection {
  readonly serial: string
  readonly disconnected: Promise<void>
  private closed = false
  private closing?: Promise<void>
  private serverReady?: Promise<void>
  private appIconReady?: Promise<string>
  private daemonReady?: Promise<WebUsbAgentDaemon>
  private daemon?: WebUsbAgentDaemon
  private readonly lifetime = new AbortController()
  private sessions = new Set<WebUsbScrcpyChannels>()
  private powerOwners = new Set<string>()
  private audioOwner?: string
  private sessionCleanups = new Set<() => Promise<void>>()

  private constructor(
    private readonly device: AdbDaemonWebUsbDevice,
    readonly adb: Adb,
    readonly model: string,
    readonly width: number,
    readonly height: number,
    private readonly options: WebUsbConnectionOptions = {},
  ) {
    // Separate physical ADB serials from browser-owned connections, even for the same phone.
    this.serial = `webusb:${adb.serial}`
    this.disconnected = adb.disconnected
      .catch(() => {})
      .then(() => {
        this.closed = true
        this.lifetime.abort()
      })
  }

  static available() {
    return !!AdbDaemonWebUsbDeviceManager.BROWSER && globalThis.isSecureContext === true
  }

  static async request(
    signal?: AbortSignal,
    progress: (message: string) => void = () => {},
    options: WebUsbConnectionOptions = {},
  ) {
    const manager = AdbDaemonWebUsbDeviceManager.BROWSER
    if (!manager || !globalThis.isSecureContext)
      throw new Error('请使用 HTTPS 或 localhost 上的新版 Chrome / Edge')
    // Keep requestDevice in the original click's user activation, before any await.
    const device = await manager.requestDevice()
    signal?.throwIfAborted()
    if (!device) return undefined
    progress('请在手机上允许 USB 调试授权…')
    let adb: Adb | undefined
    const controller = new AbortController()
    const cancel = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    const release = () => {
      void device.raw.close().catch(() => {})
    }
    controller.signal.addEventListener('abort', release, { once: true })
    const timer = setTimeout(
      () => controller.abort(new Error('等待 USB 调试授权超时，请重试')),
      60000,
    )
    try {
      const connection = await abortable(device.connect(), controller.signal, release)
      const transport = await abortable(
        AdbDaemonTransport.authenticate({
          serial: device.serial,
          connection,
          credentialStore: options.credentialStore ?? defaultCredentialStore,
        }),
        controller.signal,
        (t) => t.close(),
      )
      adb = new Adb(transport)
      progress('正在读取设备信息…')
      const model = (await runShell(adb, 'getprop ro.product.model', controller.signal)).trim()
      const size = await runShell(adb, 'wm size', controller.signal)
      const match = size.match(/Physical size:\s*(\d+)x(\d+)/)
      controller.signal.throwIfAborted()
      return new WebUsbConnection(
        device,
        adb,
        model || device.name || device.serial,
        match ? Number(match[1]) : 0,
        match ? Number(match[2]) : 0,
        options,
      )
    } catch (error) {
      await adb?.close().catch(() => {})
      release()
      if (signal?.aborted) throw signal.reason
      throw new Error(
        `USB 连接失败：${error instanceof Error ? error.message : String(error)}。请检查手机授权；若 USB 被占用，请先释放系统 ADB 或关闭其他投屏工具。`,
      )
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      controller.signal.removeEventListener('abort', release)
    }
  }

  claimAudio(id: string) {
    if (this.audioOwner && this.audioOwner !== id) return false
    this.audioOwner = id
    return true
  }
  releaseAudio(id: string) {
    if (this.audioOwner === id) this.audioOwner = undefined
  }
  registerSessionCleanup(cleanup: () => Promise<void>) {
    this.sessionCleanups.add(cleanup)
    return () => this.sessionCleanups.delete(cleanup)
  }
  setPowerOwner(id: string, off: boolean) {
    if (off) this.powerOwners.add(id)
    else this.powerOwners.clear()
  }
  releasePowerOwner(id: string) {
    return this.powerOwners.delete(id) && this.powerOwners.size === 0
  }

  async unlocked(signal?: AbortSignal) {
    const power = await runShell(this.adb, 'dumpsys power', signal)
    const window = await runShell(this.adb, 'dumpsys window', signal)
    return isUnlocked(power, window)
  }

  shell(command: string, signal?: AbortSignal, timeout = 8000) {
    return runShell(this.adb, command, signal, timeout)
  }

  private async remoteServerCurrent(sync: Awaited<ReturnType<Adb['sync']>>, binary: Uint8Array) {
    try {
      if ((await sync.lstat(SERVER_PATH)).size !== BigInt(binary.length)) return false
    } catch {
      return false
    }
    const output = await runShell(this.adb, `sha256sum ${SERVER_PATH}`).catch(() => '')
    return sha256Matches(output, await fetchServerDigest(this.options.serverSource))
  }

  private ensureServer() {
    return (this.serverReady ||= (async () => {
      const binary = await fetchServerBinary(this.options.serverSource)
      await runShell(this.adb, 'mkdir -p /data/local/tmp/mugi')
      const sync = await this.adb.sync()
      try {
        if (await this.remoteServerCurrent(sync, binary)) return
        await sync.write({
          filename: SERVER_PATH,
          file: new ReadableStream({
            start(c) {
              c.enqueue(binary)
              c.close()
            },
          }),
          permission: 0o644,
        })
      } finally {
        await sync.dispose()
      }
    })().catch((error) => {
      this.serverReady = undefined
      throw error
    }))
  }

  /** Read the compact package list once, instead of running dumpsys for every icon. */
  async appIconVersions(signal?: AbortSignal) {
    if (!this.options.appIconSource) return undefined
    const raw = this.device.raw
    const scope = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    const output = await runShell(
      this.adb,
      'user=$(am get-current-user) && echo "$user" && getprop ro.build.fingerprint && pm list packages --user "$user" -f --show-versioncode',
      scope,
    )
    const [user, fingerprint, ...packages] = output.split(/\r?\n/)
    // The WebUSB library's fallback serial is only a vendor/product pair, not a device ID.
    if (!raw.serialNumber || !fingerprint?.trim() || !/^\d+$/.test(user?.trim() || ''))
      return undefined
    return {
      device: JSON.stringify([
        raw.vendorId,
        raw.productId,
        raw.serialNumber,
        fingerprint.trim(),
        user!.trim(),
      ]),
      versions: parseAppIconVersions(packages.join('\n')),
    }
  }

  private ensureAppIconHelper(source: AppIconSource) {
    return (this.appIconReady ||= (async () => {
      // The shared upload outlives a launcher refresh but not the USB connection.
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15000)])
      const { bytes, path } = await abortable(loadAppIconHelper(source), signal)
      if (
        (
          await runShell(
            this.adb,
            'if [ -r ' + shellQuote(path) + ' ]; then echo ready; fi',
            signal,
          )
        ).trim() === 'ready'
      )
        return path
      await runShell(this.adb, 'mkdir -p ' + shellQuote(APP_ICON_DIRECTORY), signal)
      const tmp = path + '.' + crypto.randomUUID()
      try {
        const sync = await abortable(this.adb.sync(), signal, (s) => s.dispose())
        try {
          await abortable(
            sync.write({
              filename: tmp,
              file: new ReadableStream({
                start(controller) {
                  controller.enqueue(bytes)
                  controller.close()
                },
              }),
              permission: 0o644,
            }),
            signal,
          )
        } finally {
          await sync.dispose().catch(() => {})
        }
        // Modern Android rejects a writable DEX. Rename only after its write and chmod succeed.
        await runShell(
          this.adb,
          'chmod 444 ' + shellQuote(tmp) + ' && mv -f ' + shellQuote(tmp) + ' ' + shellQuote(path),
          signal,
        )
        return path
      } catch (error) {
        if (!this.closed)
          void runShell(this.adb, 'rm -f ' + shellQuote(tmp), this.lifetime.signal).catch(() => {})
        throw error
      }
    })().catch((error) => {
      this.appIconReady = undefined
      throw error
    }))
  }

  /** Retrieve an Android package icon as binary PNG through a non-PTY Shell v2 stream. */
  async appIcon(pkg: string, signal?: AbortSignal): Promise<Blob | undefined> {
    if (!validAppIconPackage(pkg)) throw new Error('应用包名无效')
    const source = this.options.appIconSource
    if (!source) return undefined
    const scope = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    scope.throwIfAborted()
    const path = await abortable(this.ensureAppIconHelper(source), scope)
    const icon = await runShellOutput(
      this.adb,
      appIconCommand(path, pkg),
      scope,
      8000,
      (stream) => readIconBytes(stream, MAX_APP_ICON_BYTES),
      64 << 10,
    )
    return validateAppIcon(icon)
  }

  protected async runAgentText(
    subcommand: string,
    args: string[] = [],
    signal?: AbortSignal,
    timeout = 20000,
    limit = MAX_AGENT_JSON_BYTES,
  ) {
    const source = this.options.appIconSource
    if (!source) throw new Error('未配置设备 Agent DEX')
    const scope = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    scope.throwIfAborted()
    const path = await abortable(this.ensureAppIconHelper(source), scope)
    return runShellOutput(
      this.adb,
      agentCommand(path, subcommand, args),
      scope,
      timeout,
      (stream) => readText(stream, limit),
      64 << 10,
    )
  }

  protected async runAgentBytes(
    subcommand: string,
    args: string[] = [],
    signal?: AbortSignal,
    timeout = 15000,
    limit = MAX_AGENT_THUMBNAIL_BYTES,
  ) {
    const source = this.options.appIconSource
    if (!source) throw new Error('未配置设备 Agent DEX')
    const scope = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    scope.throwIfAborted()
    const path = await abortable(this.ensureAppIconHelper(source), scope)
    return runShellOutput(
      this.adb,
      agentCommand(path, subcommand, args),
      scope,
      timeout,
      (stream) => readBytes(stream, limit),
      64 << 10,
    )
  }

  async agentApps(signal?: AbortSignal): Promise<AgentApp[]> {
    const raw = await this.runAgentText('apps-list', [], signal, 30000)
    const parsed = JSON.parse(raw) as { apps?: AgentApp[] }
    return Array.isArray(parsed.apps) ? parsed.apps : []
  }

  async appIconsBatch(pkgs: string[], signal?: AbortSignal): Promise<Map<string, Blob>> {
    const clean = filterBatchIconPackages(pkgs)
    const result = new Map<string, Blob>()
    if (!clean.length || !this.options.appIconSource) return result
    const raw = await this.runAgentText('app-icons-batch', clean, signal, 30000)
    const parsed = JSON.parse(raw) as { icons?: Record<string, string> }
    const allowed = new Set(clean)
    for (const [pkg, encoded] of Object.entries(parsed.icons ?? {})) {
      if (!allowed.has(pkg) || typeof encoded !== 'string') continue
      try {
        const bytes = decodeBase64Bytes(encoded)
        if (!bytes.length || bytes.length > MAX_APP_ICON_BYTES) continue
        const blob = await validateAppIcon(new Blob([bytes.slice()], { type: 'image/png' }))
        result.set(pkg, blob)
      } catch {
        // Ignore individual broken icons.
      }
    }
    return result
  }

  async agentAppDetails(pkg: string, signal?: AbortSignal): Promise<AgentAppDetails> {
    if (!validAppIconPackage(pkg)) throw new Error('应用包名无效')
    const raw = await this.runAgentText('app-details', [pkg], signal, 20000)
    return JSON.parse(raw) as AgentAppDetails
  }

  async searchFiles(
    path: string,
    query: string,
    limit = 100,
    signal?: AbortSignal,
  ): Promise<AgentFileSearchResult> {
    const normalized = storagePath(path, true)
    const needle = query.trim()
    if (!needle) throw new Error('请输入搜索关键词')
    const raw = await this.runAgentText(
      'files-search',
      [normalized, needle, String(Math.max(1, Math.min(limit, 200)))],
      signal,
      30000,
    )
    const parsed = JSON.parse(raw) as AgentFileSearchResult
    return {
      path: parsed.path || normalized,
      query: parsed.query || needle,
      truncated: !!parsed.truncated,
      results: Array.isArray(parsed.results) ? parsed.results : [],
    }
  }

  async fileThumbnail(path: string, size = 160, signal?: AbortSignal): Promise<Blob | undefined> {
    if (!this.options.appIconSource) return undefined
    const normalized = storagePath(path)
    const clamped = Math.max(32, Math.min(Math.round(size) || 160, 320))
    const bytes = await this.runAgentBytes(
      'thumbnail',
      [normalized, String(clamped)],
      signal,
      15000,
      MAX_AGENT_THUMBNAIL_BYTES,
    )
    const mime = detectThumbnailMime(bytes)
    if (!mime) throw new Error('设备未返回有效的缩略图')
    return new Blob([bytes.slice()], { type: mime })
  }

  async mediaScan(path: string, signal?: AbortSignal): Promise<AgentMediaScanResult> {
    const normalized = storagePath(path)
    const raw = await this.runAgentText('media-scan', [normalized], signal, 10000, 64 << 10)
    return JSON.parse(raw) as AgentMediaScanResult
  }

  async ensureAgentDaemon(signal?: AbortSignal): Promise<WebUsbAgentDaemon> {
    if (this.daemon && !this.daemon.isClosed) return this.daemon
    const source = this.options.appIconSource
    if (!source) throw new Error('未配置设备 Agent DEX')
    const scope = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    scope.throwIfAborted()
    if (!this.daemonReady) {
      this.daemonReady = (async () => {
        const dexPath = await this.ensureAppIconHelper(source)
        const daemon = await WebUsbAgentDaemon.start(
          this.adb,
          dexPath,
          this.lifetime.signal,
          () => {
            if (this.daemon === daemon) this.daemon = undefined
            this.daemonReady = undefined
          },
        )
        this.daemon = daemon
        return daemon
      })().catch((error) => {
        this.daemonReady = undefined
        throw error
      })
    }
    return abortable(this.daemonReady, scope)
  }

  async agentCall<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
    timeout = 12000,
  ): Promise<T> {
    const daemon = await this.ensureAgentDaemon(signal)
    return daemon.call<T>(method, params, signal, timeout)
  }

  async subscribeAgentEvents(listener: AgentEventListener, signal?: AbortSignal) {
    const daemon = await this.ensureAgentDaemon(signal)
    return daemon.subscribe(listener)
  }

  async agentControlState(signal?: AbortSignal): Promise<AgentControlState> {
    try {
      return await this.agentCall<AgentControlState>('control-state', undefined, signal)
    } catch {
      const raw = await this.runAgentText('control-state', [], signal, 10000, 256 << 10)
      return JSON.parse(raw) as AgentControlState
    }
  }

  async agentControlAction(
    action: string,
    value = '',
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; state: AgentControlState }> {
    try {
      return await this.agentCall<{ ok: boolean; state: AgentControlState }>(
        'control-action',
        { action, value },
        signal,
      )
    } catch {
      const args = value ? [action, value] : [action]
      const raw = await this.runAgentText('control-action', args, signal, 10000, 256 << 10)
      return JSON.parse(raw) as { ok: boolean; state: AgentControlState }
    }
  }

  async setStreamVolume(
    stream: string,
    value: number,
    signal?: AbortSignal,
  ): Promise<AgentVolumeStream> {
    try {
      return await this.agentCall<AgentVolumeStream>('set-stream-volume', { stream, value }, signal)
    } catch {
      const raw = await this.runAgentText(
        'set-stream-volume',
        [stream, String(value)],
        signal,
        10000,
        64 << 10,
      )
      return JSON.parse(raw) as AgentVolumeStream
    }
  }

  async setRingerMode(mode: 'normal' | 'vibrate' | 'silent', signal?: AbortSignal) {
    try {
      return await this.agentCall<{ ringerMode: string }>('set-ringer-mode', { mode }, signal)
    } catch {
      const raw = await this.runAgentText('set-ringer-mode', [mode], signal, 10000, 64 << 10)
      return JSON.parse(raw) as { ringerMode: string }
    }
  }

  async setNightMode(mode: 'auto' | 'yes' | 'no', signal?: AbortSignal) {
    try {
      return await this.agentCall<{ nightMode: string }>('set-night-mode', { mode }, signal)
    } catch {
      const raw = await this.runAgentText('set-night-mode', [mode], signal, 10000, 64 << 10)
      return JSON.parse(raw) as { nightMode: string }
    }
  }

  async getClipboard(signal?: AbortSignal): Promise<string> {
    try {
      const res = await this.agentCall<{ text?: string }>('clipboard-get', undefined, signal)
      return res.text ?? ''
    } catch {
      const raw = await this.runAgentText('clipboard-get', [], signal, 10000, 1 << 20)
      const parsed = JSON.parse(raw) as { text?: string }
      return parsed.text ?? ''
    }
  }

  async setClipboard(text: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.agentCall('clipboard-set', { text }, signal)
    } catch {
      await this.runAgentText('clipboard-set', [text], signal, 10000, 64 << 10)
    }
  }

  async uiHierarchy(signal?: AbortSignal): Promise<AgentUiHierarchy> {
    try {
      return await this.agentCall<AgentUiHierarchy>('ui-hierarchy', undefined, signal, 20000)
    } catch {
      const raw = await this.runAgentText('ui-hierarchy', [], signal, 20000)
      return JSON.parse(raw) as AgentUiHierarchy
    }
  }

  async agentProcesses(signal?: AbortSignal): Promise<AgentProcessSnapshot> {
    try {
      return await this.agentCall<AgentProcessSnapshot>('processes', undefined, signal, 15000)
    } catch {
      const raw = await this.runAgentText('processes', [], signal, 15000)
      return JSON.parse(raw) as AgentProcessSnapshot
    }
  }

  async agentDisplays(signal?: AbortSignal): Promise<AgentDisplayInfo[]> {
    try {
      const res = await this.agentCall<{ displays?: AgentDisplayInfo[] }>(
        'displays',
        undefined,
        signal,
      )
      return Array.isArray(res.displays) ? res.displays : []
    } catch {
      const raw = await this.runAgentText('displays', [], signal, 10000, 256 << 10)
      const parsed = JSON.parse(raw) as { displays?: AgentDisplayInfo[] }
      return Array.isArray(parsed.displays) ? parsed.displays : []
    }
  }

  async apps(signal?: AbortSignal): Promise<AndroidApp[]> {
    if (this.options.appIconSource) {
      try {
        const rich = await this.agentApps(signal)
        if (rich.length) {
          return rich.map((item) => ({
            name: item.name,
            package: item.package,
            system: item.system,
            launchable: item.launchable,
          }))
        }
      } catch {
        signal?.throwIfAborted()
        /* Fall back to scrcpy/pm listing when agent is unavailable. */
      }
    }
    const output = await runShell(
      this.adb,
      'cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER',
      signal,
    )
    const packages = new Set<string>()
    for (const line of output.split(/\r?\n/)) {
      const match = line.trim().match(/^([A-Za-z0-9_$-]+(?:\.[A-Za-z0-9_$-]+)+)\//)
      if (match) packages.add(match[1])
    }
    try {
      signal?.throwIfAborted()
      await abortable(this.ensureServer(), signal)
      const names = await runShell(
        this.adb,
        `CLASSPATH=${SERVER_PATH} app_process / com.genymobile.scrcpy.Server ${SERVER_VERSION} list_apps=true cleanup=false log_level=info 2>&1`,
        signal,
        60000,
      )
      const apps = parseApps(names, packages)
      if (apps.length) return apps
    } catch {
      signal?.throwIfAborted()
      /* Shell package names remain usable if label extraction fails. */
    }
    return [...packages].map((pkg) => ({
      name: pkg.slice(pkg.lastIndexOf('.') + 1),
      package: pkg,
      system: false,
      launchable: true,
    }))
  }

  async files(path: string, signal?: AbortSignal): Promise<{ files: RemoteFile[]; path: string }> {
    path = storagePath(path, true)
    signal?.throwIfAborted()
    const sync = await abortable(this.adb.sync(), signal, (s) => s.dispose())
    const cancel = () => {
      void sync.dispose().catch(() => {})
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const entries = await abortable(sync.readdir(path), signal)
      return {
        path,
        files: entries
          .filter((e) => e.name !== '.' && e.name !== '..')
          .map((e) => ({
            name: e.name,
            size: Number(e.size),
            mtime: Number(e.mtime),
            isDir: e.type === LinuxFileType.Directory,
          })),
      }
    } finally {
      signal?.removeEventListener('abort', cancel)
      await sync.dispose().catch(() => {})
    }
  }

  async upload(
    file: File,
    directory: string,
    onProgress: (loaded: number, total: number) => void = () => {},
  ) {
    if (file.name.toLowerCase().endsWith('.apk'))
      return this.install(file, undefined, (value) => onProgress(value.loaded, value.total))
    const path = `${storagePath(directory, true)}/${fileName(file.name)}`
    const sync = await this.adb.sync()
    const reader = file.stream().getReader()
    let sent = 0
    try {
      await sync.write({
        filename: path,
        file: new ReadableStream<Uint8Array>({
          async pull(controller) {
            const { value, done } = await reader.read()
            if (done) controller.close()
            else {
              sent += value.byteLength
              onProgress(sent, file.size)
              controller.enqueue(value)
            }
          },
          cancel: () => reader.cancel(),
        }),
      })
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
      await sync.dispose()
    }
    if (this.options.appIconSource) {
      void this.mediaScan(path).catch(() => {})
    }
    return { path }
  }

  async install(
    file: File,
    progress: (message: string) => void = () => {},
    onProgress: (value: { loaded: number; total: number }) => void = () => {},
  ) {
    if (!file.name.toLowerCase().endsWith('.apk')) throw new Error('请选择 APK 安装包')
    const path = `/data/local/tmp/mugi/install-${crypto.randomUUID()}.apk`
    progress('正在准备手机存储…')
    await runShell(this.adb, 'mkdir -p /data/local/tmp/mugi')
    try {
      const sync = await this.adb.sync()
      const reader = file.stream().getReader()
      let sent = 0
      try {
        progress('正在通过 USB 发送 APK…')
        await sync.write({
          filename: path,
          file: new ReadableStream<Uint8Array>({
            async pull(controller) {
              const { value, done } = await reader.read()
              if (done) controller.close()
              else {
                sent += value.length
                onProgress({ loaded: sent, total: file.size })
                progress(`正在通过 USB 发送 APK… ${Math.round((sent / file.size) * 100)}%`)
                controller.enqueue(value)
              }
            },
            cancel: () => reader.cancel(),
          }),
        })
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
        await sync.dispose()
      }
      progress('正在手机上安装应用…')
      const output = await runShell(
        this.adb,
        `pm install -r ${shellQuote(path)}`,
        undefined,
        120000,
      )
      if (!/^Success\s*$/m.test(output)) throw new Error(output.trim() || '安装未成功')
      return { output: output.trim() }
    } finally {
      await runShell(this.adb, `rm -f -- ${shellQuote(path)}`).catch(() => {})
    }
  }

  async pull(
    path: string,
    signal?: AbortSignal,
    onProgress: (loaded: number, total: number) => void = () => {},
    expectedSize = 0,
  ) {
    path = storagePath(path)
    signal?.throwIfAborted()
    const sync = await abortable(this.adb.sync(), signal, (s) => s.dispose())
    const cancel = () => {
      void sync.dispose().catch(() => {})
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      // Blob URLs provide previews/downloads without a localhost HTTP file endpoint.
      const parts: ArrayBuffer[] = []
      const reader = sync.read(path).getReader()
      let received = 0
      try {
        for (;;) {
          const { value, done } = await abortable(reader.read(), signal)
          if (done) break
          parts.push(Uint8Array.from(value).buffer)
          received += value.byteLength
          onProgress(received, expectedSize)
        }
      } finally {
        reader.releaseLock()
      }
      const types: Record<string, string> = {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        gif: 'image/gif',
        webp: 'image/webp',
        avif: 'image/avif',
        mp4: 'video/mp4',
        webm: 'video/webm',
        mov: 'video/quicktime',
        mp3: 'audio/mpeg',
        pdf: 'application/pdf',
      }
      return new Blob(parts, {
        type: types[path.split('.').at(-1)?.toLowerCase() || ''] || 'application/octet-stream',
      })
    } finally {
      signal?.removeEventListener('abort', cancel)
      await sync.dispose().catch(() => {})
    }
  }

  async createDirectory(path: string) {
    path = storagePath(path)
    await runShell(this.adb, `mkdir -- ${shellQuote(path)}`)
    return { path }
  }
  async transferFiles(paths: string[], destination: string, mode: 'copy' | 'move') {
    destination = storagePath(destination, true)
    const commands = paths.map((item) => {
      const source = storagePath(item)
      const target = `${destination}/${fileName(source.split('/').at(-1) || '')}`
      if (target === source || destination === source || destination.startsWith(`${source}/`))
        throw new Error('不能将项目复制或移动到自身')
      const quoted = shellQuote(target)
      const operation = mode === 'copy' ? 'cp -R' : 'mv'
      return `if [ -e ${quoted} ] || [ -L ${quoted} ]; then echo '目标位置已存在同名项目' >&2; exit 1; fi; ${operation} -- ${shellQuote(source)} ${quoted}`
    })
    await runShell(this.adb, commands.join(' && '), undefined, 120000)
    return { ok: true, count: paths.length }
  }
  async renameFile(path: string, name: string) {
    path = storagePath(path)
    const target = `${path.slice(0, path.lastIndexOf('/'))}/${fileName(name)}`
    const quoted = shellQuote(target)
    await runShell(
      this.adb,
      `if [ -e ${quoted} ] || [ -L ${quoted} ]; then echo '目标名称已存在' >&2; exit 1; fi; mv -- ${shellQuote(path)} ${quoted}`,
    )
    return { path: target }
  }
  async deleteFile(path: string) {
    await runShell(this.adb, `rm -rf -- ${shellQuote(storagePath(path))}`)
    return { ok: true }
  }
  async deleteFiles(paths: string[]) {
    const targets = paths.map((item) => shellQuote(storagePath(item))).join(' ')
    await runShell(this.adb, `rm -rf -- ${targets}`, undefined, 120000)
    return { ok: true, count: paths.length }
  }

  async startSession(
    opts: SessionOptions,
    signal?: AbortSignal,
    audioCodec: ScrcpyAudioCodec = 'opus',
  ): Promise<WebUsbScrcpyChannels> {
    signal?.throwIfAborted()
    const controller = new AbortController()
    const cancel = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(
      () => controller.abort(new Error('启动 USB 投屏超时，请检查设备授权和连接')),
      30000,
    )
    try {
      try {
        return await this.openSession(opts, controller.signal, audioCodec)
      } catch (error) {
        if (
          controller.signal.aborted ||
          error instanceof ScrcpyAudioEncoderError ||
          !serverFileMissing(error instanceof Error ? error.message : '')
        )
          throw error
        this.serverReady = undefined
        return await this.openSession(opts, controller.signal, audioCodec)
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }

  private async openSession(
    opts: SessionOptions,
    signal: AbortSignal,
    audioCodec: ScrcpyAudioCodec,
  ): Promise<WebUsbScrcpyChannels> {
    if (this.closed) throw new Error('WebUSB 设备已断开')
    const scid = (crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff)
      .toString(16)
      .padStart(8, '0')
    const command = serverCommand(opts, scid, audioCodec)
    await abortable(this.ensureServer(), signal)
    signal?.throwIfAborted()
    if (!this.adb.subprocess.shellProtocol) throw new Error('当前设备不支持 ADB Shell v2')
    const process = await abortable(this.adb.subprocess.shellProtocol.spawn(command), signal, (p) =>
      p.kill(),
    )
    let stdout = '',
      stderr = '',
      exited = false
    const logs = () => [stdout.trim(), stderr.trim()].filter(Boolean).join('\n')
    const drain = async (stream: ReadableStream<Uint8Array>, append: (text: string) => void) => {
      const decoder = new TextDecoder()
      try {
        for await (const chunk of stream) append(decoder.decode(chunk, { stream: true }))
      } catch {
        /* disconnected */
      } finally {
        append(decoder.decode())
      }
    }
    // Preserve stderr line and stack ordering even when stdout arrives between its chunks.
    const drained = Promise.all([
      drain(process.stdout, (text) => {
        stdout = (stdout + text).slice(-4096)
      }),
      drain(process.stderr, (text) => {
        stderr = (stderr + text).slice(-8192)
      }),
    ])
    const settledLogs = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          drained,
          new Promise((resolve) => {
            timer = setTimeout(resolve, 400)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
      return logs()
    }
    void process.exited.then(
      () => {
        exited = true
      },
      () => {
        exited = true
      },
    )
    const sockets: AdbSocket[] = []
    const cleanup = async () => {
      await Promise.allSettled([
        ...sockets.map((s) => Promise.resolve().then(() => s.close())),
        Promise.resolve().then(() => process.kill()),
      ])
    }
    const connect = async () => {
      for (let attempt = 0; attempt < 50; attempt++) {
        signal?.throwIfAborted()
        if (exited) break
        try {
          const socket = await abortable(
            this.adb.createSocket(`localabstract:scrcpy_${scid}`),
            signal,
            (s) => s.close(),
          )
          sockets.push(socket)
          return socket
        } catch {
          signal?.throwIfAborted()
          await abortable(new Promise<void>((resolve) => setTimeout(resolve, 100)), signal)
        }
      }
      throw new Error('无法连接 scrcpy-server。')
    }
    try {
      const video = await connect()
      const audio = opts.audio ? await connect() : undefined
      const control = await connect()
      let closing: Promise<void> | undefined
      const channels: WebUsbScrcpyChannels = {
        video,
        audio,
        control,
        process,
        logs,
        settledLogs,
        close: () => (closing ??= cleanup().finally(() => this.sessions.delete(channels))),
      }
      this.sessions.add(channels)
      return channels
    } catch (error) {
      const log = signal.aborted ? logs() : await settledLogs()
      await cleanup()
      signal.throwIfAborted()
      if (opts.audio && audioEncoderFailed(log, audioCodec))
        throw new ScrcpyAudioEncoderError(audioCodec, log, error)
      if (log)
        throw new Error(`${error instanceof Error ? error.message : String(error)}\n${log}`, {
          cause: error,
        })
      throw error
    }
  }

  close(): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    this.lifetime.abort()
    this.closing = (async () => {
      await this.daemon?.close().catch(() => {})
      await Promise.allSettled([...this.sessionCleanups].map((cleanup) => cleanup()))
      await Promise.allSettled([...this.sessions].map((s) => s.close()))
      await this.adb.close().catch(() => {})
      await this.device.raw.close().catch(() => {})
    })()
    return this.closing
  }
}

export const connectWebUsb = (
  signal?: AbortSignal,
  progress?: (message: string) => void,
  options?: WebUsbConnectionOptions,
) => WebUsbConnection.request(signal, progress, options)
