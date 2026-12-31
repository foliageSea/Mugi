<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RefreshCw, Download, Package } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { api, errorText } from '@/services/api'
import {
  operate,
  parsePackages,
  parsePackageInfo,
  parseAPKPaths,
  exportAPK,
  downloadBlob,
  type ManagedApp,
  type Operation,
} from '@/services/workbench'
import {
  fetchAgentApps,
  fetchAgentAppDetails,
  type AgentApp,
  type AgentAppDetails,
} from '@/services/agent'
import { formatBytes } from '@/services/files'
import type { AndroidApp } from '@/types'
import AppIcon from './AppIcon.vue'
import WindowFrame from './WindowFrame.vue'
import ConfirmOperation from './ConfirmOperation.vue'

const props = defineProps<{ serial: string; deviceName: string; apps: AndroidApp[] }>()
const emit = defineEmits<{ close: []; changed: []; install: [] }>()
const packages = ref<ManagedApp[]>([]),
  selected = ref(''),
  query = ref(''),
  filter = ref('all')
const loading = ref(false),
  detailLoading = ref(false),
  busy = ref(''),
  error = ref(''),
  raw = ref(''),
  paths = ref<string[]>([])
const controller = new AbortController()
let detailRequest: AbortController | undefined
const confirmOpen = ref(false),
  pending = ref<{ operation: Operation; pkg: string; title: string; description: string }>()
const fallbackApps = ref<AndroidApp[]>([])
const agentAppsMap = ref<Map<string, AgentApp>>(new Map())
const agentDetail = ref<AgentAppDetails | null>(null)
const apps = computed(() => {
  const metadata = new Map(
    (props.apps.length ? props.apps : fallbackApps.value).map((app) => [app.package, app]),
  )
  return packages.value
    .map((app) => {
      const rich = agentAppsMap.value.get(app.package)
      return {
        ...app,
        name: rich?.name || metadata.get(app.package)?.name || app.package,
        iconUrl: metadata.get(app.package)?.iconUrl || rich?.iconUrl,
        apkSize: rich?.apkSize,
        versionName: rich?.versionName,
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans'))
})
const current = computed(() => apps.value.find((a) => a.package === selected.value))
const visible = computed(() =>
  apps.value.filter(
    (a) =>
      (filter.value === 'all' ||
        (filter.value === 'system'
          ? a.system
          : filter.value === 'disabled'
            ? a.disabled
            : !a.system)) &&
      `${a.name} ${a.package}`.toLowerCase().includes(query.value.toLowerCase()),
  ),
)
const details = computed(() => parsePackageInfo(raw.value))
async function refresh() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const [all, rich] = await Promise.all([
      operate(props.serial, 'packages', '', controller.signal).then(parsePackages),
      fetchAgentApps(props.serial, controller.signal).catch(() => []),
    ])
    if (controller.signal.aborted) return
    packages.value = all
    const richMap = new Map<string, AgentApp>()
    for (const item of rich) {
      if (item && typeof item.package === 'string' && typeof item.versionCode === 'number') {
        richMap.set(item.package, item)
      }
    }
    agentAppsMap.value = richMap
    if (!all.some((a) => a.package === selected.value)) selected.value = ''
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorText(cause)
  } finally {
    loading.value = false
  }
}
watch(selected, async (pkg) => {
  detailRequest?.abort()
  raw.value = ''
  paths.value = []
  agentDetail.value = null
  detailLoading.value = false
  if (!pkg) return
  const task = new AbortController()
  detailRequest = task
  detailLoading.value = true
  error.value = ''
  try {
    const [info, apkPaths, richDetail] = await Promise.all([
      operate(props.serial, 'package-info', pkg, task.signal),
      operate(props.serial, 'package-paths', pkg, task.signal),
      fetchAgentAppDetails(props.serial, pkg, task.signal).catch(() => null),
    ])
    if (task.signal.aborted) return
    raw.value = info
    paths.value = parseAPKPaths(apkPaths)
    if (richDetail && richDetail.package === pkg && Array.isArray(richDetail.permissions)) {
      agentDetail.value = richDetail
    }
  } catch (cause) {
    if (!task.signal.aborted) error.value = errorText(cause)
  } finally {
    if (detailRequest === task) detailLoading.value = false
  }
})
async function run(operation: Operation, pkg = selected.value) {
  if (!pkg || busy.value) return
  busy.value = '正在执行'
  error.value = ''
  try {
    await operate(props.serial, operation, pkg, controller.signal)
    if (controller.signal.aborted) return
    toast.success('应用操作已完成')
    if (['app-uninstall', 'app-disable', 'app-enable', 'app-clear'].includes(operation)) {
      emit('changed')
      await refresh()
    }
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorText(cause)
  } finally {
    busy.value = ''
  }
}
function confirm(operation: Operation, title: string, description: string) {
  if (!current.value) return
  pending.value = {
    operation,
    pkg: selected.value,
    title,
    description: `${current.value.name}（${selected.value}）：${description}`,
  }
  confirmOpen.value = true
}
async function exportFile(index: number) {
  const pkg = selected.value,
    name = paths.value[index]?.split('/').at(-1) || `${index}.apk`
  busy.value = '正在导出 APK'
  error.value = ''
  try {
    const blob = await exportAPK(props.serial, pkg, index, controller.signal)
    if (!controller.signal.aborted) downloadBlob(blob, `${pkg}-${name}`)
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorText(cause)
  } finally {
    busy.value = ''
  }
}
// Refresh labels independently; packages without launcher activities remain visible.
async function load() {
  await refresh()
  if (props.apps.length || controller.signal.aborted) return
  const labels = await api.apps(props.serial, controller.signal).catch(() => [])
  if (controller.signal.aborted) return
  fallbackApps.value = labels
}
void load()
onBeforeUnmount(() => {
  controller.abort()
  detailRequest?.abort()
})
</script>
<template>
  <WindowFrame
    id="app-manager"
    title="应用管理"
    titlebar-class="developer-window-toolbar"
    resize-class="file-resize-handle"
    :geometry="{
      size: { width: 900, height: 640 },
      minSize: { width: 440, height: 400 },
      titlebarHeight: 44,
      mobileFullscreen: true,
    }"
    @close="emit('close')"
  >
    <template #titlebar>
      <strong class="developer-window-title">应用管理</strong>
    </template>
    <div class="workbench-content">
      <div class="flex flex-wrap gap-2">
        <Input
          v-model="query"
          aria-label="搜索已安装应用"
          placeholder="搜索应用名称或包名"
          class="min-w-48 flex-1"
        />
        <Button variant="outline" :disabled="loading || !!busy" @click="refresh">
          <RefreshCw data-icon="inline-start" />
          刷新
        </Button>
        <Button @click="emit('install')">安装 APK</Button>
      </div>
      <ToggleGroup
        :model-value="filter"
        type="single"
        variant="outline"
        aria-label="应用筛选"
        class="justify-start"
        @update:model-value="
          (value) => {
            if (value) filter = String(value)
          }
        "
      >
        <ToggleGroupItem value="all">全部</ToggleGroupItem>
        <ToggleGroupItem value="user">用户应用</ToggleGroupItem>
        <ToggleGroupItem value="system">系统应用</ToggleGroupItem>
        <ToggleGroupItem value="disabled">已停用</ToggleGroupItem>
      </ToggleGroup>
      <div v-if="error" class="workbench-feedback">
        <p role="alert" class="text-sm text-destructive whitespace-pre-wrap">{{ error }}</p>
      </div>
      <div class="app-manager-columns">
        <div class="app-manager-list" aria-label="已安装应用">
          <Button
            v-for="app in visible"
            :key="app.package"
            :variant="selected === app.package ? 'secondary' : 'ghost'"
            class="app-manager-row"
            :disabled="!!busy"
            @click="selected = app.package"
          >
            <AppIcon :icon-url="app.iconUrl" />
            <span class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="truncate">{{ app.name }}</span>
              <small class="truncate">
                {{ app.package }} · {{ app.system ? '系统' : '用户'
                }}{{ app.disabled ? ' · 已停用' : '' }}
              </small>
            </span>
          </Button>
          <Empty v-if="!loading && !visible.length">
            <EmptyHeader>
              <EmptyTitle>没有匹配的应用</EmptyTitle>
              <EmptyDescription>调整搜索条件或刷新应用列表。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
        <section v-if="current" class="app-manager-detail" :aria-busy="detailLoading">
          <div class="flex items-center gap-3">
            <AppIcon :icon-url="current.iconUrl" />
            <div class="min-w-0">
              <h3 class="break-all">{{ current.name }}</h3>
              <p class="text-sm text-muted-foreground break-all">{{ current.package }}</p>
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            <Button size="sm" :disabled="!!busy || current.disabled" @click="run('app-launch')">
              启动
            </Button>
            <Button size="sm" variant="outline" :disabled="!!busy" @click="run('app-stop')">
              强制停止
            </Button>
            <Button size="sm" variant="outline" :disabled="!!busy" @click="run('app-settings')">
              应用设置
            </Button>
            <Button
              v-if="current.disabled"
              size="sm"
              variant="outline"
              :disabled="!!busy"
              @click="run('app-enable')"
            >
              启用应用
            </Button>
            <Button
              v-else
              size="sm"
              variant="outline"
              :disabled="!!busy"
              @click="
                confirm(
                  'app-disable',
                  '停用应用',
                  '将为当前 Android 用户停用该应用，可在已停用列表恢复。',
                )
              "
            >
              停用应用
            </Button>
            <Button
              size="sm"
              variant="destructive"
              :disabled="!!busy"
              @click="
                confirm('app-clear', '清除应用数据', '登录状态、设置和应用数据将被清除，无法撤销。')
              "
            >
              清除数据
            </Button>
            <Button
              size="sm"
              variant="destructive"
              :disabled="!!busy"
              @click="
                confirm(
                  'app-uninstall',
                  '卸载应用',
                  current.system
                    ? '将为当前 Android 用户移除此系统应用及其数据。'
                    : '将为当前 Android 用户卸载应用并删除其数据。',
                )
              "
            >
              卸载
            </Button>
          </div>
          <dl class="workbench-details">
            <dt>版本</dt>
            <dd>
              {{ agentDetail?.versionName || details.version }} ({{
                agentDetail?.versionCode ?? details.code
              }})
            </dd>
            <dt>首次安装</dt>
            <dd>
              {{
                agentDetail?.firstInstallTime
                  ? new Date(agentDetail.firstInstallTime).toLocaleString()
                  : details.installed
              }}
            </dd>
            <dt>最近更新</dt>
            <dd>
              {{
                agentDetail?.lastUpdateTime
                  ? new Date(agentDetail.lastUpdateTime).toLocaleString()
                  : details.updated
              }}
            </dd>
            <dt>最低 / 目标 SDK</dt>
            <dd>
              {{ agentDetail?.minSdk ?? details.minSdk }} /
              {{ agentDetail?.targetSdk ?? details.targetSdk }}
            </dd>
            <template v-if="agentDetail?.apkSize">
              <dt>安装包大小</dt>
              <dd>{{ formatBytes(agentDetail.apkSize) }}</dd>
            </template>
            <template v-if="agentDetail?.installer">
              <dt>安装来源</dt>
              <dd>{{ agentDetail.installer }}</dd>
            </template>
            <dt>安装路径</dt>
            <dd>{{ details.path }}</dd>
          </dl>
          <section v-if="agentDetail?.permissions.length" class="flex flex-col gap-1.5">
            <details>
              <summary class="text-sm font-medium cursor-pointer">
                权限（已授予 {{ agentDetail.permissions.filter((p) => p.granted).length }} /
                {{ agentDetail.permissions.length }}）
              </summary>
              <ul class="mt-2 flex max-h-40 flex-col gap-1 overflow-auto text-xs">
                <li
                  v-for="perm in agentDetail.permissions"
                  :key="perm.name"
                  class="flex items-center justify-between gap-2 rounded px-1.5 py-0.5 hover:bg-muted/50"
                >
                  <span class="truncate font-mono">{{ perm.name }}</span>
                  <span
                    class="shrink-0 rounded px-1.5 py-0.5"
                    :class="
                      perm.granted
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                        : 'bg-muted text-muted-foreground'
                    "
                  >
                    {{ perm.granted ? '已授予' : '未授予' }}
                  </span>
                </li>
              </ul>
            </details>
          </section>
          <section
            v-if="
              agentDetail &&
              (agentDetail.activities.length ||
                agentDetail.services.length ||
                agentDetail.receivers.length ||
                agentDetail.providers.length)
            "
            class="flex flex-col gap-1.5"
          >
            <details>
              <summary class="text-sm font-medium cursor-pointer">
                应用组件（Activity {{ agentDetail.activities.length }} · Service
                {{ agentDetail.services.length }} · Receiver {{ agentDetail.receivers.length }} ·
                Provider {{ agentDetail.providers.length }}）
              </summary>
              <div class="mt-2 flex max-h-44 flex-col gap-2 overflow-auto text-xs font-mono">
                <div
                  v-for="act in agentDetail.activities.filter((c) => c.exported)"
                  :key="act.name"
                  class="truncate"
                >
                  [Activity·导出] {{ act.name }}
                </div>
                <div
                  v-for="srv in agentDetail.services.filter((c) => c.exported)"
                  :key="srv.name"
                  class="truncate"
                >
                  [Service·导出] {{ srv.name }}
                </div>
                <div
                  v-for="rcv in agentDetail.receivers.filter((c) => c.exported)"
                  :key="rcv.name"
                  class="truncate"
                >
                  [Receiver·导出] {{ rcv.name }}
                </div>
                <div
                  v-for="prv in agentDetail.providers.filter((c) => c.exported)"
                  :key="prv.name"
                  class="truncate"
                >
                  [Provider·导出] {{ prv.name }}
                </div>
              </div>
            </details>
          </section>
          <section v-if="paths.length" class="flex flex-col gap-2">
            <h4>导出安装包</h4>
            <p v-if="paths.length > 1" class="text-sm text-muted-foreground">
              此应用有 {{ paths.length }} 个分包，重新安装时需一起选择。
            </p>
            <Button
              v-for="(path, index) in paths"
              :key="path"
              variant="outline"
              size="sm"
              :disabled="!!busy"
              @click="exportFile(index)"
            >
              <Download data-icon="inline-start" />
              <span class="truncate">{{ path.split('/').at(-1) }}</span>
            </Button>
          </section>
          <details v-if="raw">
            <summary>完整应用信息与权限</summary>
            <pre class="workbench-raw">{{ raw }}</pre>
          </details>
        </section>
        <Empty v-else>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Package aria-hidden="true" />
            </EmptyMedia>
          </EmptyHeader>
        </Empty>
      </div>
    </div>
    <ConfirmOperation
      v-model:open="confirmOpen"
      :title="pending?.title || ''"
      :description="pending?.description || ''"
      @confirm="pending && run(pending.operation, pending.pkg)"
    />
  </WindowFrame>
</template>
