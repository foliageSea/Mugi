<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { Copy, Download, RefreshCw, Search } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorText } from '@/services/api'
import { fetchUiHierarchy, type AgentUiHierarchy, type AgentUiNode } from '@/services/agent'
import { screenshot, downloadBlob } from '@/services/workbench'

interface FlatNode {
  key: string
  depth: number
  node: AgentUiNode
}

const props = defineProps<{ serial: string }>()

const loading = ref(false)
const error = ref('')
const query = ref('')
const hierarchy = shallowRef<AgentUiHierarchy | null>(null)
const screenshotUrl = ref('')
const selectedKey = ref('')
const hoveredKey = ref('')

let controller: AbortController | undefined

function revokeShot() {
  if (screenshotUrl.value) {
    URL.revokeObjectURL(screenshotUrl.value)
    screenshotUrl.value = ''
  }
}

const flatNodes = computed<FlatNode[]>(() => {
  const root = hierarchy.value?.root
  if (!root) return []
  const list: FlatNode[] = []
  const walk = (node: AgentUiNode, depth: number, path: string) => {
    list.push({ key: path, depth, node })
    const children = node.children || []
    for (let i = 0; i < children.length; i++) {
      walk(children[i]!, depth + 1, `${path}.${i}`)
    }
  }
  walk(root, 0, '0')
  return list
})

const filteredNodes = computed(() => {
  const needle = query.value.trim().toLowerCase()
  if (!needle) return flatNodes.value
  return flatNodes.value.filter(({ node }) =>
    `${node.id} ${node.className} ${node.text} ${node.contentDesc}`.toLowerCase().includes(needle),
  )
})

const selectedEntry = computed(
  () =>
    flatNodes.value.find((item) => item.key === selectedKey.value) ?? flatNodes.value[0] ?? null,
)
const hoveredEntry = computed(
  () => flatNodes.value.find((item) => item.key === hoveredKey.value) ?? null,
)

function shortClass(name: string) {
  const idx = name.lastIndexOf('.')
  return idx >= 0 ? name.slice(idx + 1) : name || 'View'
}

function nodeArea(node: AgentUiNode) {
  const [l, t, r, b] = node.bounds
  return Math.max(0, r - l) * Math.max(0, b - t)
}

function hitTest(x: number, y: number): FlatNode | null {
  let best: FlatNode | null = null
  let bestArea = Infinity
  for (const item of flatNodes.value) {
    const [l, t, r, b] = item.node.bounds
    if (x >= l && x <= r && y >= t && y <= b) {
      const area = nodeArea(item.node)
      if (area > 0 && area <= bestArea) {
        best = item
        bestArea = area
      }
    }
  }
  return best
}

function pointOnDevice(event: MouseEvent) {
  const target = event.currentTarget as SVGSVGElement | null
  const h = hierarchy.value
  if (!target || !h || !h.width || !h.height) return null
  const rect = target.getBoundingClientRect()
  if (!rect.width || !rect.height) return null
  return {
    x: ((event.clientX - rect.left) / rect.width) * h.width,
    y: ((event.clientY - rect.top) / rect.height) * h.height,
  }
}

function onOverlayClick(event: MouseEvent) {
  const pt = pointOnDevice(event)
  if (!pt) return
  const hit = hitTest(pt.x, pt.y)
  if (hit) selectedKey.value = hit.key
}

function onOverlayMove(event: MouseEvent) {
  const pt = pointOnDevice(event)
  if (!pt) return
  hoveredKey.value = hitTest(pt.x, pt.y)?.key ?? ''
}

async function capture() {
  if (!props.serial) return
  controller?.abort()
  const current = new AbortController()
  controller = current
  loading.value = true
  error.value = ''
  try {
    const [tree, shot] = await Promise.all([
      fetchUiHierarchy(props.serial, current.signal),
      screenshot(props.serial, current.signal).catch(() => null),
    ])
    if (current.signal.aborted) return
    hierarchy.value = tree
    revokeShot()
    if (shot) screenshotUrl.value = URL.createObjectURL(shot)
    selectedKey.value = '0'
  } catch (cause) {
    if (!current.signal.aborted) error.value = errorText(cause)
  } finally {
    if (controller === current) loading.value = false
  }
}

async function copyText(label: string, value: string) {
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
    toast.success(`已复制 ${label}`)
  } catch {
    toast.error('剪贴板写入失败')
  }
}

function exportJson() {
  if (!hierarchy.value) return
  const blob = new Blob([JSON.stringify(hierarchy.value, null, 2)], { type: 'application/json' })
  downloadBlob(blob, `ui-hierarchy-${hierarchy.value.packageName || 'screen'}.json`)
}

void capture()
onBeforeUnmount(() => {
  controller?.abort()
  revokeShot()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3 p-3" data-testid="layout-inspector-panel">
    <div class="flex flex-wrap items-center gap-2">
      <Button size="sm" :disabled="loading" @click="capture">
        <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" data-icon="inline-start" />
        {{ loading ? '抓取中…' : '重新抓取视图树' }}
      </Button>
      <div class="relative min-w-52 flex-1">
        <Search
          class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          v-model="query"
          placeholder="搜索 resource-id、文本、类名或描述"
          class="h-8 pl-8 text-xs"
        />
      </div>
      <span v-if="hierarchy" class="text-xs text-muted-foreground">
        {{ hierarchy.packageName || '当前画面' }} · {{ hierarchy.nodeCount }} 节点{{
          hierarchy.truncated ? '（已截断）' : ''
        }}
      </span>
      <Button size="sm" variant="outline" :disabled="!hierarchy" @click="exportJson">
        <Download class="size-3.5" data-icon="inline-start" />
        导出 JSON
      </Button>
    </div>

    <p
      v-if="error"
      role="alert"
      class="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
    >
      {{ error }}
    </p>

    <div class="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-[260px_1fr_280px]">
      <!-- Screenshot + Interactive Overlay -->
      <div
        class="flex min-h-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/30 p-2"
      >
        <div
          v-if="hierarchy && hierarchy.width && hierarchy.height"
          class="relative max-h-full max-w-full"
          :style="{ aspectRatio: `${hierarchy.width} / ${hierarchy.height}` }"
        >
          <img
            v-if="screenshotUrl"
            :src="screenshotUrl"
            alt="设备当前截图"
            class="block h-full w-full rounded object-contain select-none"
            draggable="false"
          />
          <svg
            class="absolute inset-0 h-full w-full cursor-crosshair"
            :viewBox="`0 0 ${hierarchy.width} ${hierarchy.height}`"
            @mousemove="onOverlayMove"
            @mouseleave="hoveredKey = ''"
            @click="onOverlayClick"
          >
            <rect
              v-if="hoveredEntry && hoveredEntry.key !== selectedEntry?.key"
              :x="hoveredEntry.node.bounds[0]"
              :y="hoveredEntry.node.bounds[1]"
              :width="Math.max(1, hoveredEntry.node.bounds[2] - hoveredEntry.node.bounds[0])"
              :height="Math.max(1, hoveredEntry.node.bounds[3] - hoveredEntry.node.bounds[1])"
              fill="rgba(59, 130, 246, 0.14)"
              stroke="#3b82f6"
              stroke-width="4"
            />
            <rect
              v-if="selectedEntry"
              :x="selectedEntry.node.bounds[0]"
              :y="selectedEntry.node.bounds[1]"
              :width="Math.max(1, selectedEntry.node.bounds[2] - selectedEntry.node.bounds[0])"
              :height="Math.max(1, selectedEntry.node.bounds[3] - selectedEntry.node.bounds[1])"
              fill="rgba(239, 68, 68, 0.16)"
              stroke="#ef4444"
              stroke-width="6"
            />
          </svg>
        </div>
        <span v-else class="text-xs text-muted-foreground">
          {{ loading ? '正在读取设备画面与视图树…' : '点击上方按钮抓取视图树' }}
        </span>
      </div>

      <!-- Node Tree -->
      <div class="min-h-0 overflow-auto rounded-lg border bg-background/60 p-1.5 font-mono text-xs">
        <button
          v-for="item in filteredNodes"
          :key="item.key"
          type="button"
          class="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors"
          :class="
            selectedEntry?.key === item.key
              ? 'bg-primary text-primary-foreground'
              : 'hover:bg-muted/80'
          "
          :style="{ paddingLeft: `${query ? 6 : Math.min(item.depth, 16) * 12 + 6}px` }"
          @click="selectedKey = item.key"
          @mouseenter="hoveredKey = item.key"
          @mouseleave="hoveredKey = ''"
        >
          <span class="shrink-0 font-semibold">{{ shortClass(item.node.className) }}</span>
          <span v-if="item.node.id" class="truncate opacity-80">
            #{{ item.node.id.split('/').at(-1) }}
          </span>
          <span v-if="item.node.text" class="truncate opacity-90">"{{ item.node.text }}"</span>
          <span v-else-if="item.node.contentDesc" class="truncate opacity-75">
            [{{ item.node.contentDesc }}]
          </span>
        </button>
        <p v-if="!filteredNodes.length && !loading" class="p-4 text-center text-muted-foreground">
          没有匹配的视图节点
        </p>
      </div>

      <!-- Selected Node Properties -->
      <div class="min-h-0 overflow-auto rounded-lg border bg-background/60 p-3 text-xs">
        <template v-if="selectedEntry">
          <div class="mb-2 flex items-center justify-between gap-2">
            <h3 class="font-semibold">{{ shortClass(selectedEntry.node.className) }}</h3>
            <Button
              v-if="selectedEntry.node.id"
              size="xs"
              variant="outline"
              @click="copyText('resource-id', selectedEntry.node.id)"
            >
              <Copy class="size-3" data-icon="inline-start" />
              复制 ID
            </Button>
          </div>
          <dl class="flex flex-col gap-2">
            <div>
              <dt class="text-muted-foreground">Resource ID</dt>
              <dd class="break-all font-mono">{{ selectedEntry.node.id || '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted-foreground">类名</dt>
              <dd class="break-all font-mono">{{ selectedEntry.node.className || '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted-foreground">包名</dt>
              <dd class="break-all font-mono">{{ selectedEntry.node.packageName || '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted-foreground">文本</dt>
              <dd class="break-words">{{ selectedEntry.node.text || '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted-foreground">无障碍描述</dt>
              <dd class="break-words">{{ selectedEntry.node.contentDesc || '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted-foreground">坐标与尺寸</dt>
              <dd class="font-mono">
                [{{ selectedEntry.node.bounds.join(', ') }}] ({{
                  Math.max(0, selectedEntry.node.bounds[2] - selectedEntry.node.bounds[0])
                }}
                ×
                {{ Math.max(0, selectedEntry.node.bounds[3] - selectedEntry.node.bounds[1]) }})
              </dd>
            </div>
            <div>
              <dt class="text-muted-foreground">状态标记</dt>
              <dd class="mt-1 flex flex-wrap gap-1">
                <span
                  v-for="flag in [
                    ['可点击', selectedEntry.node.clickable],
                    ['已启用', selectedEntry.node.enabled],
                    ['可见', selectedEntry.node.visible],
                    ['可滚动', selectedEntry.node.scrollable],
                    ['已选中', selectedEntry.node.checked],
                    ['已聚焦', selectedEntry.node.focused],
                  ] as const"
                  :key="flag[0]"
                  class="rounded px-1.5 py-0.5 text-[11px]"
                  :class="
                    flag[1]
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      : 'bg-muted text-muted-foreground'
                  "
                >
                  {{ flag[0] }}: {{ flag[1] ? '是' : '否' }}
                </span>
              </dd>
            </div>
          </dl>
        </template>
        <p v-else class="text-muted-foreground">选择任意节点查看属性</p>
      </div>
    </div>
  </div>
</template>
