<script setup lang="ts">
import { ref, watch } from 'vue'
import { Bell, BellOff, ExternalLink, Trash2, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import type { AgentNotificationEvent } from '@/services/agent'

const props = defineProps<{
  connected: boolean
  notifications: AgentNotificationEvent[]
  unread: number
  muted: boolean
}>()

const emit = defineEmits<{
  'update:muted': [value: boolean]
  read: []
  clear: []
  dismiss: [id: string]
  openApp: [packageName: string]
}>()

const open = ref(false)
watch(open, (visible) => {
  if (visible) emit('read')
})

function formatTime(ts: number) {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return ''
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogTrigger as-child>
      <Button
        variant="ghost"
        size="icon-sm"
        class="relative"
        :aria-label="unread ? `设备通知（${unread} 条未读）` : '设备通知'"
        :title="muted ? '设备通知（已静音弹窗）' : '设备通知'"
        :disabled="!connected"
      >
        <BellOff v-if="muted" class="size-4 opacity-70" aria-hidden="true" />
        <Bell v-else class="size-4" aria-hidden="true" />
        <span
          v-if="unread > 0"
          class="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-white"
        >
          {{ unread > 99 ? '99+' : unread }}
        </span>
      </Button>
    </DialogTrigger>
    <DialogContent
      variant="control-center"
      class="w-96 max-w-[92vw] p-4"
      :show-overlay="false"
      :show-close-button="false"
    >
      <div class="flex items-center justify-between gap-2">
        <div>
          <DialogTitle class="text-sm font-semibold">设备通知镜像</DialogTitle>
          <DialogDescription class="text-xs text-muted-foreground">
            实时捕获手机新通知与 Toast 提示
          </DialogDescription>
        </div>
        <div class="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            :aria-label="muted ? '开启弹窗提醒' : '静音弹窗提醒'"
            :title="muted ? '开启弹窗提醒' : '静音弹窗提醒'"
            @click="emit('update:muted', !muted)"
          >
            <BellOff v-if="muted" class="size-3.5" />
            <Bell v-else class="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="清空通知"
            title="清空通知"
            :disabled="!notifications.length"
            @click="emit('clear')"
          >
            <Trash2 class="size-3.5" />
          </Button>
        </div>
      </div>

      <div v-if="!notifications.length" class="py-10 text-center text-xs text-muted-foreground">
        暂无收到的手机通知
      </div>

      <div v-else class="mt-3 flex max-h-96 flex-col gap-2 overflow-auto">
        <article
          v-for="item in notifications"
          :key="item.id"
          class="rounded-lg border border-border/60 bg-background/60 p-2.5 text-xs"
        >
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <span class="truncate font-semibold">{{ item.title }}</span>
                <span
                  v-if="item.isToast"
                  class="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground"
                >
                  Toast
                </span>
              </div>
              <p class="mt-0.5 text-[11px] text-muted-foreground">
                {{ item.appName }} · {{ formatTime(item.ts) }}
              </p>
            </div>
            <button
              type="button"
              class="rounded p-0.5 text-muted-foreground hover:bg-muted"
              aria-label="移除该通知"
              @click="emit('dismiss', item.id)"
            >
              <X class="size-3.5" />
            </button>
          </div>
          <p v-if="item.text" class="mt-1.5 whitespace-pre-wrap break-words text-foreground/90">
            {{ item.text }}
          </p>
          <div v-if="item.packageName" class="mt-2 flex justify-end">
            <Button
              size="xs"
              variant="outline"
              @click="
                () => {
                  open = false
                  emit('openApp', item.packageName)
                }
              "
            >
              <ExternalLink class="size-3" data-icon="inline-start" />
              打开应用
            </Button>
          </div>
        </article>
      </div>
    </DialogContent>
  </Dialog>
</template>
