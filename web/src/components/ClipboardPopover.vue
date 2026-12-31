<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Clipboard, Copy, RefreshCw, Send, Trash2 } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { errorText } from '@/services/api'
import type { ClipboardHistoryEntry } from '@/composables/useDeviceAgent'

const props = defineProps<{
  serial: string
  connected: boolean
  clipboardText: string
  history: ClipboardHistoryEntry[]
  refreshClipboard: () => Promise<string>
  pushClipboard: (text: string) => Promise<void>
}>()

const open = ref(false)
const draft = ref('')
const busy = ref(false)
const charCount = computed(() => draft.value.length)

watch(open, (visible) => {
  if (visible && props.connected && props.serial) {
    void pullFromDevice(false)
  }
})

async function pullFromDevice(notify = true) {
  if (!props.connected || busy.value) return
  busy.value = true
  try {
    const text = await props.refreshClipboard()
    draft.value = text
    if (notify) toast.success(text ? '已读取手机剪贴板' : '手机剪贴板为空')
  } catch (cause) {
    if (notify) toast.error(`读取手机剪贴板失败：${errorText(cause)}`)
  } finally {
    busy.value = false
  }
}

async function sendToDevice(text = draft.value) {
  if (!props.connected || busy.value) return
  busy.value = true
  try {
    await props.pushClipboard(text)
    draft.value = text
    toast.success('已同步到手机剪贴板')
  } catch (cause) {
    toast.error(`写入手机剪贴板失败：${errorText(cause)}`)
  } finally {
    busy.value = false
  }
}

async function copyToComputer(text = props.clipboardText || draft.value) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    toast.success('已复制到电脑剪贴板')
  } catch {
    toast.error('浏览器未授予剪贴板写入权限')
  }
}

async function pasteFromComputer() {
  try {
    const text = await navigator.clipboard.readText()
    if (!text) {
      toast.info('电脑剪贴板为空')
      return
    }
    await sendToDevice(text)
  } catch {
    toast.error('浏览器未授予剪贴板读取权限，可手动粘贴到输入框后发送')
  }
}

function handleKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void sendToDevice()
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogTrigger as-child>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="剪贴板同步"
        title="剪贴板同步"
        :disabled="!connected || !serial"
      >
        <Clipboard class="size-4" aria-hidden="true" />
      </Button>
    </DialogTrigger>
    <DialogContent
      variant="control-center"
      class="clipboard-popover"
      :show-overlay="false"
      :show-close-button="false"
    >
      <header class="popover-header">
        <div class="popover-identity">
          <DialogTitle class="popover-title">设备剪贴板</DialogTitle>
          <DialogDescription class="popover-subtitle">
            无需投屏即可双向同步文字剪贴板
          </DialogDescription>
        </div>
        <button
          type="button"
          class="popover-icon-btn"
          aria-label="刷新手机剪贴板"
          title="读取手机剪贴板"
          :disabled="busy"
          @click="pullFromDevice(true)"
        >
          <RefreshCw
            class="size-4"
            :class="{ 'motion-safe:animate-spin': busy }"
            aria-hidden="true"
          />
        </button>
      </header>

      <div class="popover-body">
        <div class="clipboard-editor">
          <textarea
            v-model="draft"
            rows="4"
            placeholder="输入要发送到手机的文本，或点击右上角刷新读取手机剪贴板…"
            class="clipboard-textarea"
            @keydown="handleKeydown"
          />
          <div class="clipboard-editor-footer">
            <span class="clipboard-meta">
              {{ charCount ? `${charCount} 字` : '⌘/Ctrl + ↵ 快速发送' }}
            </span>
            <button
              v-if="draft"
              type="button"
              class="clipboard-clear-btn"
              aria-label="清空输入"
              @click="draft = ''"
            >
              <Trash2 class="size-3" aria-hidden="true" />
              清空
            </button>
          </div>
        </div>

        <div class="clipboard-actions">
          <Button size="sm" class="clipboard-send-btn" :disabled="busy" @click="sendToDevice()">
            <Send class="size-3.5" data-icon="inline-start" />
            发送到手机
          </Button>
          <Button size="sm" variant="outline" :disabled="busy" @click="pasteFromComputer">
            粘贴电脑
          </Button>
          <Button
            size="sm"
            variant="outline"
            :disabled="!draft && !clipboardText"
            @click="copyToComputer()"
          >
            <Copy class="size-3.5" data-icon="inline-start" />
            复制
          </Button>
        </div>

        <section v-if="history.length" class="clipboard-history">
          <div class="clipboard-history-header">最近同步</div>
          <div class="clipboard-history-list">
            <button
              v-for="item in history"
              :key="`${item.ts}-${item.text.slice(0, 20)}`"
              type="button"
              class="clipboard-history-item"
              @click="draft = item.text"
            >
              <span class="clipboard-history-text">{{ item.text }}</span>
              <span class="clipboard-history-badge">
                {{ item.source === 'device' ? '手机' : '电脑' }}
              </span>
            </button>
          </div>
        </section>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
:global(.clipboard-popover) {
  --cp-surface: light-dark(
    color-mix(in srgb, var(--foreground) 4%, transparent),
    rgb(18 24 36 / 58%)
  );
  --cp-surface-hover: light-dark(
    color-mix(in srgb, var(--foreground) 8%, transparent),
    rgb(255 255 255 / 8%)
  );
  --cp-line: light-dark(color-mix(in srgb, var(--foreground) 14%, transparent), #b9d3ff24);
  --cp-line-focus: light-dark(var(--primary), #8dbdff99);
  --cp-muted: light-dark(color-mix(in srgb, var(--foreground) 68%, transparent), #a8b7ce);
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
  color: var(--cp-muted);
  font-size: 12px;
  line-height: 1.35;
}

.popover-icon-btn {
  display: grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  color: var(--cp-muted);
  transition:
    background-color 140ms ease,
    color 140ms ease;
}

.popover-icon-btn:hover:not(:disabled) {
  background: var(--cp-surface-hover);
  color: inherit;
}

.popover-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.popover-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 2px 16px 16px;
}

.clipboard-editor {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--cp-line);
  border-radius: 14px;
  background: var(--cp-surface);
  transition:
    border-color 140ms ease,
    box-shadow 140ms ease;
}

.clipboard-editor:focus-within {
  border-color: var(--cp-line-focus);
  box-shadow: 0 0 0 3px light-dark(color-mix(in srgb, var(--primary) 16%, transparent), #7db2ff24);
}

.clipboard-textarea {
  width: 100%;
  min-height: 96px;
  max-height: 200px;
  padding: 11px 12px 6px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 13px;
  line-height: 1.55;
  resize: none;
  outline: none;
}

.clipboard-textarea::placeholder {
  color: var(--cp-muted);
  opacity: 0.85;
}

.clipboard-editor-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 12px 8px;
  font-size: 11px;
  color: var(--cp-muted);
}

.clipboard-meta {
  font-variant-numeric: tabular-nums;
}

.clipboard-clear-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: 6px;
  color: var(--cp-muted);
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.clipboard-clear-btn:hover {
  background: var(--cp-surface-hover);
  color: inherit;
}

.clipboard-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.clipboard-send-btn {
  flex: 1;
}

.clipboard-history {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--cp-line);
}

.clipboard-history-header {
  font-size: 11px;
  font-weight: 600;
  color: var(--cp-muted);
  letter-spacing: 0.02em;
}

.clipboard-history-list {
  display: flex;
  max-height: 148px;
  flex-direction: column;
  gap: 4px;
  overflow: auto;
}

.clipboard-history-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 10px;
  background: var(--cp-surface);
  font-size: 12px;
  text-align: left;
  transition: background-color 120ms ease;
}

.clipboard-history-item:hover {
  background: var(--cp-surface-hover);
}

.clipboard-history-text {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clipboard-history-badge {
  flex: none;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--cp-surface-hover);
  color: var(--cp-muted);
  font-size: 10px;
}
</style>
