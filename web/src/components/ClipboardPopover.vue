<script setup lang="ts">
import { ref, watch } from 'vue'
import { Clipboard, Copy, RefreshCw, Send } from '@lucide/vue'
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
      class="w-88 max-w-[92vw] p-4"
      :show-overlay="false"
      :show-close-button="false"
    >
      <div class="flex items-center justify-between gap-2">
        <div>
          <DialogTitle class="text-sm font-semibold">设备剪贴板</DialogTitle>
          <DialogDescription class="text-xs text-muted-foreground">
            无需投屏即可双向同步文字剪贴板
          </DialogDescription>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="刷新手机剪贴板"
          :disabled="busy"
          @click="pullFromDevice(true)"
        >
          <RefreshCw class="size-3.5" :class="{ 'animate-spin': busy }" />
        </Button>
      </div>

      <textarea
        v-model="draft"
        rows="4"
        placeholder="输入要发送到手机的文本，或点击刷新读取手机剪贴板…"
        class="mt-3 w-full resize-none rounded-lg border bg-background/80 p-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
      />

      <div class="mt-2 flex flex-wrap gap-2">
        <Button size="sm" class="flex-1" :disabled="busy" @click="sendToDevice()">
          <Send class="size-3.5" data-icon="inline-start" />
          发送到手机
        </Button>
        <Button size="sm" variant="outline" :disabled="busy" @click="pasteFromComputer">
          粘贴电脑剪贴板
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

      <div v-if="history.length" class="mt-3 border-t pt-2.5">
        <p class="mb-1.5 text-xs font-medium text-muted-foreground">最近记录</p>
        <div class="flex max-h-36 flex-col gap-1 overflow-auto">
          <button
            v-for="item in history"
            :key="`${item.ts}-${item.text.slice(0, 20)}`"
            type="button"
            class="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted/70"
            @click="draft = item.text"
          >
            <span class="truncate">{{ item.text }}</span>
            <span class="shrink-0 text-[10px] text-muted-foreground">
              {{ item.source === 'device' ? '手机' : '电脑' }}
            </span>
          </button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
