<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Pause, Play, RefreshCw, Search, Square } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorText } from '@/services/api'
import {
  fetchAgentProcesses,
  type AgentProcessEntry,
  type AgentProcessSnapshot,
} from '@/services/agent'
import { formatBytes } from '@/services/files'
import { operate } from '@/services/workbench'

const props = defineProps<{ serial: string }>()

const snapshot = shallowRef<AgentProcessSnapshot | null>(null)
const loading = ref(false)
const autoRefresh = ref(false)
const stopping = ref('')
const query = ref('')
const error = ref('')

let controller: AbortController | undefined
let timer: ReturnType<typeof setInterval> | undefined

const filtered = computed(() => {
  const list = snapshot.value?.processes ?? []
  const needle = query.value.trim().toLowerCase()
  if (!needle) return list
  return list.filter((p) =>
    `${p.appName} ${p.packageName} ${p.processName} ${p.pid}`.toLowerCase().includes(needle),
  )
})

const memoryUsageText = computed(() => {
  const s = snapshot.value
  if (!s || !s.totalMemoryKb) return ''
  const usedKb = Math.max(0, s.totalMemoryKb - s.availableMemoryKb)
  const pct = Math.round((usedKb / s.totalMemoryKb) * 100)
  return `内存已用 ${formatBytes(usedKb * 1024)} / ${formatBytes(s.totalMemoryKb * 1024)}（${pct}%）`
})

function importanceBadge(importance: string) {
  const labels: Record<string, string> = {
    foreground: '前台',
    visible: '可见',
    service: '服务',
    cached: '缓存',
    background: '后台',
  }
  return labels[importance] || importance
}

async function refresh() {
  if (!props.serial || loading.value) return
  controller?.abort()
  const current = new AbortController()
  controller = current
  loading.value = true
  error.value = ''
  try {
    const data = await fetchAgentProcesses(props.serial, current.signal)
    if (!current.signal.aborted) snapshot.value = data
  } catch (cause) {
    if (!current.signal.aborted) error.value = errorText(cause)
  } finally {
    if (controller === current) loading.value = false
  }
}

async function forceStop(entry: AgentProcessEntry) {
  if (!entry.packageName || stopping.value) return
  stopping.value = entry.packageName
  try {
    await operate(props.serial, 'app-stop', entry.packageName)
    toast.success(`已强制停止 ${entry.appName || entry.packageName}`)
    await refresh()
  } catch (cause) {
    toast.error(`强制停止失败：${errorText(cause)}`)
  } finally {
    stopping.value = ''
  }
}

watch(autoRefresh, (enabled) => {
  if (timer) {
    clearInterval(timer)
    timer = undefined
  }
  if (enabled) {
    timer = setInterval(() => void refresh(), 3000)
  }
})

void refresh()
onBeforeUnmount(() => {
  controller?.abort()
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3 p-3" data-testid="process-profiler-panel">
    <div class="flex flex-wrap items-center gap-2">
      <Button size="sm" :disabled="loading" @click="refresh">
        <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" data-icon="inline-start" />
        刷新
      </Button>
      <Button size="sm" variant="outline" @click="autoRefresh = !autoRefresh">
        <Pause v-if="autoRefresh" class="size-3.5" data-icon="inline-start" />
        <Play v-else class="size-3.5" data-icon="inline-start" />
        {{ autoRefresh ? '暂停自动刷新' : '每 3 秒刷新' }}
      </Button>
      <div class="relative min-w-48 flex-1">
        <Search
          class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          v-model="query"
          placeholder="筛选应用名、包名、进程名或 PID"
          class="h-8 pl-8 text-xs"
        />
      </div>
      <span v-if="memoryUsageText" class="text-xs text-muted-foreground">
        {{ memoryUsageText }} · 共 {{ filtered.length }} 个进程
      </span>
    </div>

    <p
      v-if="error"
      role="alert"
      class="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
    >
      {{ error }}
    </p>

    <div class="min-h-0 flex-1 overflow-auto rounded-lg border bg-background/60">
      <table class="w-full border-collapse text-left text-xs">
        <thead class="sticky top-0 bg-muted/90 backdrop-blur">
          <tr>
            <th class="px-3 py-2 font-medium">应用 / 进程</th>
            <th class="px-3 py-2 font-medium">PID</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 text-right font-medium">PSS 内存</th>
            <th class="px-3 py-2 text-right font-medium">RSS 内存</th>
            <th class="px-3 py-2 text-right font-medium">线程</th>
            <th class="px-3 py-2 text-right font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="proc in filtered"
            :key="`${proc.pid}-${proc.processName}`"
            class="border-t border-border/50 hover:bg-muted/40"
          >
            <td class="max-w-72 px-3 py-2">
              <div class="truncate font-medium">{{ proc.appName || proc.processName }}</div>
              <div class="truncate font-mono text-[11px] text-muted-foreground">
                {{ proc.processName }}
              </div>
            </td>
            <td class="px-3 py-2 font-mono tabular-nums">{{ proc.pid }}</td>
            <td class="px-3 py-2">
              <span
                class="rounded px-1.5 py-0.5 text-[11px]"
                :class="
                  proc.importance === 'foreground'
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-muted text-muted-foreground'
                "
              >
                {{ importanceBadge(proc.importance) }}
              </span>
            </td>
            <td class="px-3 py-2 text-right font-mono tabular-nums">
              {{ proc.pssKb > 0 ? formatBytes(proc.pssKb * 1024) : '—' }}
            </td>
            <td class="px-3 py-2 text-right font-mono tabular-nums">
              {{ proc.rssKb > 0 ? formatBytes(proc.rssKb * 1024) : '—' }}
            </td>
            <td class="px-3 py-2 text-right font-mono tabular-nums">
              {{ proc.threads || '—' }}
            </td>
            <td class="px-3 py-2 text-right">
              <Button
                v-if="proc.packageName && proc.packageName.includes('.')"
                size="xs"
                variant="ghost"
                :disabled="stopping === proc.packageName"
                @click="forceStop(proc)"
              >
                <Square class="size-3" data-icon="inline-start" />
                强停
              </Button>
            </td>
          </tr>
          <tr v-if="!filtered.length && !loading">
            <td colspan="7" class="px-3 py-8 text-center text-muted-foreground">
              暂无匹配的运行中进程
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
