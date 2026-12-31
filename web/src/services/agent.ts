import type {
  AgentApp,
  AgentAppDetails,
  AgentControlState,
  AgentDisplayInfo,
  AgentEventFrame,
  AgentEventListener,
  AgentFileSearchResult,
  AgentMediaScanResult,
  AgentNotificationEvent,
  AgentProcessSnapshot,
  AgentUiHierarchy,
  AgentVolumeStream,
  DeviceControlState,
} from '@mugi/web-adb'
import { requireWebUsbConnection } from './webusb'
import { isWebUsbSerial } from './webusb-helpers'
import { webSocketURL } from './desktop'

export type {
  AgentApp,
  AgentApkEntry,
  AgentPermission,
  AgentComponent,
  AgentAppDetails,
  AgentControlState,
  AgentBluetoothDevice,
  AgentDisplayInfo,
  AgentEventFrame,
  AgentEventListener,
  AgentFileSearchEntry,
  AgentFileSearchResult,
  AgentMediaScanResult,
  AgentNotificationEvent,
  AgentProcessEntry,
  AgentProcessSnapshot,
  AgentUiHierarchy,
  AgentUiNode,
  AgentVolumeStream,
} from '@mugi/web-adb'

const devicePath = (serial: string) => `/api/devices/${encodeURIComponent(serial)}`

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error || `请求失败（${response.status}）`)
  }
  return (await response.json()) as T
}

export async function fetchAgentApps(serial: string, signal?: AbortSignal): Promise<AgentApp[]> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.agentApps(signal)
  const data = await requestJson<{ apps?: AgentApp[] }>(`${devicePath(serial)}/agent/apps`, {
    signal,
  })
  return data.apps ?? []
}

export async function fetchAgentAppDetails(
  serial: string,
  pkg: string,
  signal?: AbortSignal,
): Promise<AgentAppDetails> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.agentAppDetails(pkg, signal)
  return requestJson<AgentAppDetails>(
    `${devicePath(serial)}/agent/apps/${encodeURIComponent(pkg)}/details`,
    { signal },
  )
}

export async function searchRemoteFiles(
  serial: string,
  path: string,
  query: string,
  limit = 100,
  signal?: AbortSignal,
): Promise<AgentFileSearchResult> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.searchFiles(path, query, limit, signal)
  const params = new URLSearchParams({ path, q: query, limit: String(limit) })
  return requestJson<AgentFileSearchResult>(`${devicePath(serial)}/files/search?${params}`, {
    signal,
  })
}

export function fileThumbnailApiUrl(serial: string, path: string, size = 160) {
  if (!serial || isWebUsbSerial(serial)) return ''
  const params = new URLSearchParams({ path, size: String(size) })
  return `${devicePath(serial)}/files/thumbnail?${params}`
}

export async function fetchWebUsbThumbnail(
  serial: string,
  path: string,
  size = 160,
  signal?: AbortSignal,
): Promise<Blob | undefined> {
  const usb = requireWebUsbConnection(serial)
  if (!usb) return undefined
  return usb.fileThumbnail(path, size, signal)
}

export async function scanRemoteMedia(
  serial: string,
  path: string,
  signal?: AbortSignal,
): Promise<AgentMediaScanResult | undefined> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.mediaScan(path, signal)
  return requestJson<AgentMediaScanResult>(`${devicePath(serial)}/files/media-scan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
    signal,
  })
}

export function isValidAgentControlState(value: unknown): value is AgentControlState {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<AgentControlState>
  return (
    typeof candidate.sdk === 'number' &&
    !!candidate.volumes &&
    typeof candidate.volumes === 'object' &&
    !!candidate.wifi &&
    typeof candidate.wifi === 'object'
  )
}

export function toDeviceControlState(agent: AgentControlState): DeviceControlState {
  const music = agent.volumes?.music
  const display = agent.brightness?.display
  const validDisplay =
    display &&
    typeof display.level === 'number' &&
    typeof display.min === 'number' &&
    typeof display.max === 'number' &&
    display.max > display.min
      ? { level: display.level, min: display.min, max: display.max }
      : null
  return {
    wifi: typeof agent.wifi?.enabled === 'boolean' ? agent.wifi.enabled : null,
    wifiConnected: typeof agent.wifi?.connected === 'boolean' ? agent.wifi.connected : null,
    bluetooth: typeof agent.bluetooth?.enabled === 'boolean' ? agent.bluetooth.enabled : null,
    airplane: typeof agent.airplane === 'boolean' ? agent.airplane : null,
    brightness: typeof agent.brightness?.level === 'number' ? agent.brightness.level : null,
    displayBrightness: validDisplay,
    autoBrightness: typeof agent.brightness?.auto === 'boolean' ? agent.brightness.auto : null,
    volume:
      music &&
      typeof music.level === 'number' &&
      typeof music.min === 'number' &&
      typeof music.max === 'number'
        ? { level: music.level, min: music.min, max: music.max }
        : null,
  }
}

export async function fetchAgentControlState(
  serial: string,
  signal?: AbortSignal,
): Promise<AgentControlState> {
  const usb = requireWebUsbConnection(serial)
  const res = usb
    ? await usb.agentControlState(signal)
    : await requestJson<AgentControlState>(`${devicePath(serial)}/agent/control-state`, { signal })
  if (!isValidAgentControlState(res)) throw new Error('设备未返回有效的 Agent 控制状态')
  return res
}

export async function runAgentControlAction(
  serial: string,
  action: string,
  value = '',
  signal?: AbortSignal,
): Promise<AgentControlState> {
  const usb = requireWebUsbConnection(serial)
  const res = usb
    ? await usb.agentControlAction(action, value, signal)
    : await requestJson<{ ok?: boolean; state?: AgentControlState }>(
        `${devicePath(serial)}/agent/control`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, value }),
          signal,
        },
      )
  if (!res?.ok || !isValidAgentControlState(res.state)) {
    throw new Error('设备未返回有效的 Agent 控制响应')
  }
  return res.state
}

export async function setAgentStreamVolume(
  serial: string,
  stream: string,
  value: number,
  signal?: AbortSignal,
): Promise<AgentVolumeStream> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.setStreamVolume(stream, value, signal)
  return requestJson<AgentVolumeStream>(`${devicePath(serial)}/agent/volume`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stream, value }),
    signal,
  })
}

export async function setAgentRingerMode(
  serial: string,
  mode: 'normal' | 'vibrate' | 'silent',
  signal?: AbortSignal,
): Promise<{ ringerMode: string }> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.setRingerMode(mode, signal)
  return requestJson<{ ringerMode: string }>(`${devicePath(serial)}/agent/volume`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ringerMode: mode }),
    signal,
  })
}

export async function setAgentNightMode(
  serial: string,
  mode: 'auto' | 'yes' | 'no',
  signal?: AbortSignal,
): Promise<{ nightMode: string }> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.setNightMode(mode, signal)
  return requestJson<{ nightMode: string }>(`${devicePath(serial)}/agent/night-mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
    signal,
  })
}

export async function getDeviceClipboard(serial: string, signal?: AbortSignal): Promise<string> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.getClipboard(signal)
  const data = await requestJson<{ text?: string }>(`${devicePath(serial)}/agent/clipboard`, {
    signal,
  })
  return typeof data.text === 'string' ? data.text : ''
}

export async function setDeviceClipboard(
  serial: string,
  text: string,
  signal?: AbortSignal,
): Promise<void> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.setClipboard(text, signal)
  await requestJson(`${devicePath(serial)}/agent/clipboard`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    signal,
  })
}

export async function fetchUiHierarchy(
  serial: string,
  signal?: AbortSignal,
): Promise<AgentUiHierarchy> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.uiHierarchy(signal)
  return requestJson<AgentUiHierarchy>(`${devicePath(serial)}/agent/ui-hierarchy`, { signal })
}

export async function fetchAgentProcesses(
  serial: string,
  signal?: AbortSignal,
): Promise<AgentProcessSnapshot> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.agentProcesses(signal)
  return requestJson<AgentProcessSnapshot>(`${devicePath(serial)}/agent/processes`, { signal })
}

export async function fetchAgentDisplays(
  serial: string,
  signal?: AbortSignal,
): Promise<AgentDisplayInfo[]> {
  const usb = requireWebUsbConnection(serial)
  if (usb) return usb.agentDisplays(signal)
  const data = await requestJson<{ displays?: AgentDisplayInfo[] }>(
    `${devicePath(serial)}/agent/displays`,
    { signal },
  )
  return Array.isArray(data.displays) ? data.displays : []
}

export function connectAgentEvents(
  serial: string,
  onEvent: AgentEventListener,
  onStatus?: (ready: boolean) => void,
): () => void {
  if (!serial) return () => {}
  if (isWebUsbSerial(serial)) {
    const controller = new AbortController()
    let unsubscribe: (() => void) | undefined
    const usb = (() => {
      try {
        return requireWebUsbConnection(serial)
      } catch {
        return undefined
      }
    })()
    if (!usb) return () => {}
    void usb
      .subscribeAgentEvents(onEvent, controller.signal)
      .then((unsub) => {
        if (controller.signal.aborted) {
          unsub()
          return
        }
        unsubscribe = unsub
        onStatus?.(true)
      })
      .catch(() => {
        onStatus?.(false)
      })
    return () => {
      controller.abort()
      unsubscribe?.()
      onStatus?.(false)
    }
  }

  let closed = false
  let ws: WebSocket | undefined
  try {
    ws = new WebSocket(webSocketURL(`/ws/devices/${encodeURIComponent(serial)}/agent/events`))
    ws.onmessage = (event) => {
      if (closed || typeof event.data !== 'string') return
      try {
        const msg = JSON.parse(event.data) as {
          type?: string
          event?: string
          ts?: number
          data?: unknown
        }
        if (msg.type === 'ready') {
          onStatus?.(true)
        } else if (msg.type === 'event' && msg.event) {
          onEvent({ event: msg.event, ts: msg.ts ?? Date.now(), data: msg.data })
        }
      } catch {
        /* ignore malformed frame */
      }
    }
    ws.onerror = () => {
      onStatus?.(false)
    }
    ws.onclose = () => {
      onStatus?.(false)
    }
  } catch {
    onStatus?.(false)
  }
  return () => {
    closed = true
    ws?.close()
    onStatus?.(false)
  }
}
