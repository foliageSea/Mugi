import { shellQuote } from './helpers.js'
import { validAppIconPackage } from './app-icons.js'

export const MAX_AGENT_JSON_BYTES = 16 << 20
export const MAX_AGENT_THUMBNAIL_BYTES = 512 << 10
export const MAX_BATCH_ICON_PACKAGES = 64

export interface AgentApp {
  package: string
  name: string
  system: boolean
  disabled: boolean
  launchable: boolean
  versionName?: string
  versionCode?: number
  targetSdk?: number
  minSdk?: number
  firstInstallTime?: number
  lastUpdateTime?: number
  apkSize?: number
  splitCount?: number
  codePath?: string
  iconUrl?: string
}

export interface AgentApkEntry {
  path: string
  size: number
}

export interface AgentPermission {
  name: string
  granted: boolean
}

export interface AgentComponent {
  name: string
  exported: boolean
  enabled: boolean
  authority?: string
}

export interface AgentAppDetails {
  package: string
  name: string
  system: boolean
  disabled: boolean
  launchable: boolean
  versionName: string
  versionCode: number
  targetSdk: number
  minSdk?: number
  uid: number
  installer: string
  dataDir: string
  firstInstallTime: number
  lastUpdateTime: number
  apkSize: number
  apkPaths: AgentApkEntry[]
  permissions: AgentPermission[]
  activities: AgentComponent[]
  services: AgentComponent[]
  receivers: AgentComponent[]
  providers: AgentComponent[]
}

export interface AgentFileSearchEntry {
  path: string
  name: string
  size: number
  isDir: boolean
  mtime: number
  mime?: string
}

export interface AgentFileSearchResult {
  path: string
  query: string
  truncated: boolean
  results: AgentFileSearchEntry[]
}

export interface AgentMediaScanResult {
  ok: boolean
  path: string
  uri?: string
}

export interface AgentUiNode {
  index: number
  id: string
  className: string
  packageName: string
  text: string
  contentDesc: string
  bounds: [number, number, number, number]
  clickable: boolean
  enabled: boolean
  checked: boolean
  focused: boolean
  scrollable: boolean
  visible: boolean
  children: AgentUiNode[]
}

export interface AgentUiHierarchy {
  width: number
  height: number
  packageName: string
  nodeCount: number
  truncated: boolean
  root: AgentUiNode | null
}

export interface AgentProcessEntry {
  pid: number
  uid: number
  processName: string
  packageName: string
  appName: string
  importance: string
  pssKb: number
  rssKb: number
  threads: number
}

export interface AgentProcessSnapshot {
  totalMemoryKb: number
  availableMemoryKb: number
  lowMemory: boolean
  processes: AgentProcessEntry[]
}

export interface AgentDisplayInfo {
  id: number
  name: string
  width: number
  height: number
  densityDpi: number
  state: number
}

export interface AgentNotificationEvent {
  id: string
  packageName: string
  appName: string
  title: string
  text: string
  isToast: boolean
  ts: number
}

export function agentCommand(dexPath: string, subcommand: string, args: string[] = []) {
  return [
    'CLASSPATH=' + shellQuote(dexPath),
    'app_process',
    '/system/bin',
    'dev.mugi.agent.Main',
    shellQuote(subcommand),
    ...args.map((arg) => shellQuote(arg)),
  ].join(' ')
}

export function filterBatchIconPackages(pkgs: string[]) {
  const clean: string[] = []
  const seen = new Set<string>()
  for (const pkg of pkgs) {
    if (clean.length >= MAX_BATCH_ICON_PACKAGES) break
    if (!validAppIconPackage(pkg) || seen.has(pkg)) continue
    seen.add(pkg)
    clean.push(pkg)
  }
  return clean
}

export function detectThumbnailMime(bytes: Uint8Array): string | undefined {
  if (bytes.length < 16) return undefined
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return 'image/webp'
  return undefined
}

export function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
