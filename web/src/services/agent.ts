import type {
  AgentApp,
  AgentAppDetails,
  AgentFileSearchResult,
  AgentMediaScanResult,
} from '@mugi/web-adb'
import { requireWebUsbConnection } from './webusb'
import { isWebUsbSerial } from './webusb-helpers'

export type {
  AgentApp,
  AgentApkEntry,
  AgentPermission,
  AgentComponent,
  AgentAppDetails,
  AgentFileSearchEntry,
  AgentFileSearchResult,
  AgentMediaScanResult,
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
