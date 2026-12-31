import { WebUsbConnection, createCredentialStore, isWebUsbSerial } from '@mugi/web-adb'
import agentDexUrl from '../../../internal/adb/assets/mugi-agent.dex?url'

export { WebUsbConnection } from '@mugi/web-adb'

const credentialStore = createCredentialStore({
  storageKey: 'mugi.webusb.adb-key.v1',
  name: 'mugi-webusb',
})

async function loadAgentDex() {
  const response = await fetch(agentDexUrl)
  if (!response.ok) throw new Error('无法读取设备 Agent DEX')
  return new Uint8Array(await response.arrayBuffer())
}

export const connectWebUsb = (signal?: AbortSignal, progress?: (message: string) => void) =>
  WebUsbConnection.request(signal, progress, { credentialStore, appIconSource: loadAgentDex })

let activeConnection: WebUsbConnection | undefined
export function setActiveWebUsbConnection(connection: WebUsbConnection | undefined) {
  activeConnection = connection
}
export function getActiveWebUsbConnection(serial?: string) {
  if (serial !== undefined && activeConnection?.serial !== serial) return undefined
  return activeConnection
}
export function requireWebUsbConnection(serial: string) {
  if (!isWebUsbSerial(serial)) return undefined
  const connection = getActiveWebUsbConnection(serial)
  if (!connection) throw new Error('WebUSB 设备已断开，请重新连接')
  return connection
}
