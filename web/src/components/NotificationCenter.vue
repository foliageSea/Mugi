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

defineProps<{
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
      class="notification-popover"
      :show-overlay="false"
      :show-close-button="false"
    >
      <header class="popover-header">
        <div class="popover-identity">
          <DialogTitle class="popover-title">设备通知镜像</DialogTitle>
          <DialogDescription class="popover-subtitle">
            实时捕获手机新通知与 Toast 提示
          </DialogDescription>
        </div>
        <div class="popover-actions">
          <button
            type="button"
            class="popover-icon-btn"
            :aria-label="muted ? '开启弹窗提醒' : '静音弹窗提醒'"
            :title="muted ? '开启弹窗提醒' : '静音弹窗提醒'"
            @click="emit('update:muted', !muted)"
          >
            <BellOff v-if="muted" class="size-4" aria-hidden="true" />
            <Bell v-else class="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="popover-icon-btn"
            aria-label="清空通知"
            title="清空通知"
            :disabled="!notifications.length"
            @click="emit('clear')"
          >
            <Trash2 class="size-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div class="popover-body">
        <div v-if="!notifications.length" class="notification-empty">
          <Bell class="size-5 opacity-45" aria-hidden="true" />
          <span>暂无收到的手机通知</span>
        </div>

        <div v-else class="notification-list">
          <article v-for="item in notifications" :key="item.id" class="notification-card">
            <div class="notification-card-head">
              <div class="notification-card-meta">
                <div class="notification-card-title-row">
                  <span class="notification-card-title">{{ item.title }}</span>
                  <span v-if="item.isToast" class="notification-toast-badge">Toast</span>
                </div>
                <p class="notification-card-sub">{{ item.appName }} · {{ formatTime(item.ts) }}</p>
              </div>
              <button
                type="button"
                class="notification-dismiss-btn"
                aria-label="移除该通知"
                @click="emit('dismiss', item.id)"
              >
                <X class="size-3.5" aria-hidden="true" />
              </button>
            </div>
            <p v-if="item.text" class="notification-card-text">
              {{ item.text }}
            </p>
            <div v-if="item.packageName" class="notification-card-footer">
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
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
:global(.notification-popover) {
  --np-surface: light-dark(
    color-mix(in srgb, var(--foreground) 4%, transparent),
    rgb(18 24 36 / 58%)
  );
  --np-surface-hover: light-dark(
    color-mix(in srgb, var(--foreground) 8%, transparent),
    rgb(255 255 255 / 8%)
  );
  --np-line: light-dark(color-mix(in srgb, var(--foreground) 14%, transparent), #b9d3ff22);
  --np-muted: light-dark(color-mix(in srgb, var(--foreground) 68%, transparent), #a8b7ce);
  border-radius: 22px;
  color: light-dark(var(--foreground), #f3f6ff);
  box-shadow:
    0 22px 64px light-dark(var(--glass-shadow), #0008),
    0 4px 18px light-dark(color-mix(in srgb, var(--glass-shadow) 65%, transparent), #0006);
}

.popover-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px 10px;
}

.popover-identity {
  min-width: 0;
}

.popover-title {
  font-size: 16px;
  font-weight: 650;
  line-height: 1.3;
  letter-spacing: -0.01em;
}

.popover-subtitle {
  margin-top: 2px;
  color: var(--np-muted);
  font-size: 12px;
  line-height: 1.35;
}

.popover-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.popover-icon-btn {
  display: grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  color: var(--np-muted);
  transition:
    background-color 140ms ease,
    color 140ms ease;
}

.popover-icon-btn:hover:not(:disabled) {
  background: var(--np-surface-hover);
  color: inherit;
}

.popover-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.popover-body {
  padding: 2px 16px 16px;
}

.notification-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 16px;
  border: 1px dashed var(--np-line);
  border-radius: 14px;
  color: var(--np-muted);
  font-size: 12px;
}

.notification-list {
  display: flex;
  max-height: 380px;
  flex-direction: column;
  gap: 8px;
  overflow: auto;
}

.notification-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 12px;
  border: 1px solid var(--np-line);
  border-radius: 14px;
  background: var(--np-surface);
  font-size: 12px;
}

.notification-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.notification-card-meta {
  min-width: 0;
  flex: 1;
}

.notification-card-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.notification-card-title {
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.notification-toast-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--np-surface-hover);
  color: var(--np-muted);
  font-size: 10px;
}

.notification-card-sub {
  margin-top: 2px;
  color: var(--np-muted);
  font-size: 11px;
}

.notification-dismiss-btn {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  color: var(--np-muted);
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.notification-dismiss-btn:hover {
  background: var(--np-surface-hover);
  color: inherit;
}

.notification-card-text {
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  opacity: 0.92;
}

.notification-card-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: 2px;
}
</style>
