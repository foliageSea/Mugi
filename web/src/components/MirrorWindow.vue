<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, nextTick, watch } from 'vue'
import {
  ChevronLeft,
  Circle,
  Square,
  LockKeyhole,
  MonitorOff,
  Ellipsis,
  Sun,
  Copy,
  RotateCw,
  RotateCcw,
  Maximize2,
  Upload,
  LoaderCircle,
  Volume2,
  VolumeX,
  Camera,
} from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ControlEncoder, navBack, navHome, navRecents } from '@mugi/web-adb/scrcpy'
import {
  canResumeCastSession,
  createCastSession,
  startCastSession,
  stopCastSession,
  type CastSession,
  type CastSessionHooks,
} from '@/services/castSessions'
import { useScreenOff } from '@/composables/useScreenOff'
import { useCastSettings } from '@/composables/useCastSettings'
import { errorText } from '@/services/api'
import { notifyCastError } from '@/services/castErrors'
import { uploadFiles, type InstallFailure } from '@/services/files'
import { downloadBlob } from '@/services/workbench'
import WindowFrame from './WindowFrame.vue'
import ConfirmOperation from './ConfirmOperation.vue'
import InstallFailureDialog from './InstallFailureDialog.vue'
import type { DesktopWindow, SessionInfo } from '@/types'
const props = defineProps<{
  window: DesktopWindow
  audioOccupied: boolean
}>()
const emit = defineEmits<{
  close: [id: string]
  sessionChange: [id: string, info: SessionInfo]
}>()
const frame = ref<InstanceType<typeof WindowFrame>>(),
  canvas = ref<HTMLCanvasElement>()
const fullscreenTarget = ref<HTMLElement>()
function syncFullscreenTarget() {
  fullscreenTarget.value = (document.fullscreenElement as HTMLElement | null) || undefined
}
const info = props.window.info
const id = props.window.id
const { screenOff } = useScreenOff()
const { castSettings } = useCastSettings()
let currentInfo = info
const clipboardToastId = `clipboard-${info.id}`
const appPackage = info.opts.mode === 'display' ? info.opts.startApp : ''
const restartOpen = ref(false)
const installFailures = ref<InstallFailure[]>([])
const installFailureOpen = ref(false)
const ratio = ref(info.opts.width && info.opts.height ? info.opts.width / info.opts.height : 9 / 16)
function updateRatio(width: number, height: number) {
  if (width > 0 && height > 0 && Math.abs(width / height - ratio.value) >= 0.0001)
    ratio.value = width / height
}
const ready = ref(false),
  closing = ref(false),
  connecting = ref(true),
  reconnecting = ref(false),
  switchingAudio = ref(false),
  powerBusy = ref(false),
  audio = ref(!!info.audioCodec),
  title = ref(props.window.app?.name || info.deviceName || 'Android')
const draggingFile = ref(0),
  progress = ref('')
let session: CastSession | undefined,
  powerInitialized = false,
  disposed = false,
  stopRequested = false,
  generation = 0,
  stoppedId = ''
let stopping: Promise<void> | undefined
const resolution = ref('')
const videoRates = ref<{ fps: number; mbps: number }>()
const showVideoStats = computed(
  () => castSettings.value.showStats && ready.value && !reconnecting.value && !closing.value,
)
watch(showVideoStats, (show, _, onCleanup) => {
  videoRates.value = undefined
  const current = session
  if (!show || !current) return
  let previous = current.getVideoCounters()
  let sampledAt = performance.now()
  const timer = window.setInterval(() => {
    const next = current.getVideoCounters()
    const now = performance.now()
    const elapsed = (now - sampledAt) / 1000
    videoRates.value = {
      fps: (next.frames - previous.frames) / elapsed,
      mbps: ((next.bytes - previous.bytes) * 8) / elapsed / 1_000_000,
    }
    previous = next
    sampledAt = now
  }, 1000)
  onCleanup(() => window.clearInterval(timer))
})
function send(message: Uint8Array) {
  return session?.send(message) || false
}
function restartApp() {
  if (
    !appPackage ||
    !ready.value ||
    connecting.value ||
    reconnecting.value ||
    switchingAudio.value ||
    closing.value
  )
    return
  try {
    if (!send(ControlEncoder.restartApp(appPackage))) {
      toast.error('无法重新启动应用，请等待投屏连接完成后重试')
      return
    }
    toast.info('已请求在当前投屏中重新启动应用')
  } catch (error) {
    toast.error(errorText(error))
  }
}
function autoScreenOff() {
  if (ready.value && screenOff.value && !powerInitialized)
    powerInitialized = session?.setDisplayPower(false) || false
}
function wakeScreen(notify = true) {
  const success = session?.wakeScreen() ?? false
  if (!success && notify) toast.error('无法唤醒屏幕，请等待投屏连接完成后重试')
  return success
}
function turnScreenOff(notify = true) {
  const success = session?.setDisplayPower(false) ?? false
  if (!success && notify) toast.error('无法熄灭屏幕，请等待投屏连接完成后重试')
  return success
}
async function lockScreen(notify = true) {
  if (!session || powerBusy.value) return false
  powerBusy.value = true
  try {
    const success = await session.lockScreen()
    if (!success && notify && !disposed && !closing.value)
      toast.error('无法锁屏，请等待投屏连接完成后重试')
    return success
  } finally {
    if (!disposed) powerBusy.value = false
  }
}
defineExpose({
  id,
  focus: focusCanvas,
  wakeScreen,
  turnScreenOff,
  lockScreen,
  scanFile(target: string, path: string) {
    return info.serial === target && send(ControlEncoder.scanFile(path))
  },
})
function stopSession(): Promise<void> {
  if (stoppedId === currentInfo.id) return stopping!
  const previous = session
  const target = currentInfo
  session = undefined
  stoppedId = target.id
  ++generation
  stopping = stopCastSession(target, previous)
  return stopping
}
async function close() {
  if (stopRequested) return
  stopRequested = true
  closing.value = true
  try {
    await stopSession()
  } catch (error) {
    toast.error(`结束投屏：${errorText(error)}`)
  } finally {
    emit('close', id)
  }
}
async function toggleAudio() {
  if (connecting.value || switchingAudio.value || closing.value || disposed) return
  const enabled = !audio.value
  if (enabled && props.audioOccupied) {
    toast.info('另一窗口已占用音频转发，请先关闭该窗口的音频')
    return
  }
  switchingAudio.value = true
  ready.value = false
  connecting.value = true
  try {
    // scrcpy's audio capture is a startup option. Fully release the old
    // capture before reconnecting, while retaining the WindowFrame identity.
    await stopSession()
    if (disposed || stopRequested) return
    // Keep Android's size and density independent of the desktop window.
    // Shrinking only the pixel dimensions makes the app's dp viewport too narrow.
    const opts = { ...currentInfo.opts, audio: enabled }
    const next = await startCastSession(info.serial, opts)
    // A window may be closed or its device disconnected while creation is pending.
    if (disposed || stopRequested) {
      await stopCastSession(next)
      return
    }
    currentInfo = next
    emit('sessionChange', id, next)
    audio.value = !!next.audioCodec
    powerInitialized = false
    if (next.warning) toast.warning(next.warning)
    connectSession('audio')
  } catch (error) {
    if (!disposed && !stopRequested) {
      notifyCastError('audio', error)
      void close()
    }
  } finally {
    switchingAudio.value = false
  }
}
async function fullscreen() {
  try {
    await frame.value?.fullscreen()
  } catch (error) {
    toast.error(errorText(error))
  }
}
async function drop(event: DragEvent) {
  draggingFile.value = 0
  if (progress.value || installFailureOpen.value || closing.value) return
  const result = await uploadFiles(
    info.serial,
    '/sdcard/Download',
    Array.from(event.dataTransfer?.files || []),
    (label) => {
      progress.value = label
    },
    (path) => send(ControlEncoder.scanFile(path)),
  )
  if (!disposed && !closing.value && result.installFailures.length) {
    installFailures.value = result.installFailures
    installFailureOpen.value = true
  }
}
function restoreDropFocus(event: Event) {
  if (disposed || closing.value) return
  event.preventDefault()
  canvas.value?.focus({ preventScroll: true })
}
function focusCanvas() {
  canvas.value?.focus({ preventScroll: true })
}
function captureWindow() {
  if (!ready.value || !canvas.value) return
  canvas.value.toBlob((blob) => {
    if (blob) downloadBlob(blob, `mugi-window-${Date.now()}.png`)
    else toast.error('无法保存当前画面，请重试')
  }, 'image/png')
}
const onPageHide = () => {
  // WebUSB sessions die with the page; Go-backed sessions stay alive on the
  // server, so only release local resources and let a reload re-attach.
  if (canResumeCastSession(currentInfo)) session?.detach()
  else void close()
}
onMounted(async () => {
  await nextTick()
  if (disposed || !canvas.value) return
  if (!('VideoDecoder' in window)) {
    toast.error('当前浏览器不支持视频解码，请使用新版 Chrome 或 Edge')
    void close()
    return
  }
  connectSession()
  window.addEventListener('pagehide', onPageHide)
  document.addEventListener('fullscreenchange', syncFullscreenTarget)
})
function connectSession(operation: 'audio' | 'playback' = 'playback') {
  if (!canvas.value || disposed || stopRequested) return
  const version = ++generation
  const active =
    <Args extends unknown[]>(callback: (...args: Args) => void) =>
    (...args: Args) => {
      if (version === generation && !disposed && !stopRequested) callback(...args)
    }
  const hooks: CastSessionHooks = {
    onDeviceName: active((name) => {
      if (!props.window.app) title.value = name
    }),
    onFirstFrame: active(() => {
      ready.value = true
      autoScreenOff()
    }),
    onControlReady: active(() => {
      connecting.value = false
      autoScreenOff()
    }),
    onResize: active((width, height) => {
      if (!ready.value) updateRatio(width, height)
    }),
    onFrameSize: active((width, height) => {
      updateRatio(width, height)
      resolution.value = `${width}×${height}`
    }),
    onClipboard: active(async (text) => {
      try {
        await navigator.clipboard.writeText(text)
        toast.success('已复制手机剪贴板', { id: clipboardToastId })
      } catch {
        toast.error('请允许浏览器写入剪贴板后重试', { id: clipboardToastId })
      }
    }),
    onError: active((error) => notifyCastError(ready.value ? 'playback' : operation, error)),
    onAudioFallback: active((codec) => {
      audio.value = !!codec
      currentInfo = {
        ...currentInfo,
        opts: { ...currentInfo.opts, audio: !!codec },
        audioCodec: codec,
      }
      emit('sessionChange', id, currentInfo)
      if (codec === 'aac') toast.info('音频转发已切换为 AAC')
      else toast.warning('投屏已连接，当前设备无法转发音频')
    }),
    onReconnecting: active((value) => {
      reconnecting.value = value
    }),
    onAudioEnd: active(() => {
      audio.value = false
    }),
    onAudioUnavailable: active(() => {
      currentInfo = {
        ...currentInfo,
        opts: { ...currentInfo.opts, audio: false },
        audioCodec: undefined,
      }
      emit('sessionChange', id, currentInfo)
      toast.info('另一窗口已占用音频转发，请先关闭该窗口的音频')
    }),
    onClose: active(() => {
      if (!disposed && !stopRequested) void close()
    }),
  }
  try {
    session = createCastSession(currentInfo, canvas.value, hooks)
  } catch (error) {
    notifyCastError(operation, error)
    void close()
    return
  }
  session.start()
}
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('pagehide', onPageHide)
  document.removeEventListener('fullscreenchange', syncFullscreenTarget)
  stopRequested = true
  void stopSession().catch(() => {})
})
</script>
<template>
  <WindowFrame
    :id="id"
    ref="frame"
    class="mirror-window"
    :title="title"
    :control-label="` ${title} 窗口`"
    titlebar-class="mirror-titlebar"
    resize-class="mirror-resize-handle"
    resize-label="等比调整窗口"
    focus-selector="canvas"
    :closing="closing"
    :active-layer="2"
    :geometry="{ aspectRatio: ratio, titlebarHeight: 36, chrome: { width: 0, height: 72 } }"
    :style="{ '--video-ratio': String(ratio) }"
    :data-session-id="window.info.id"
    :aria-label="`${title} 投屏窗口`"
    @close="close"
  >
    <div
      class="mirror-screen"
      @dragenter.prevent="draggingFile++"
      @dragover.prevent
      @dragleave.prevent="draggingFile = Math.max(0, draggingFile - 1)"
      @drop.prevent="drop"
    >
      <canvas
        ref="canvas"
        tabindex="0"
        :aria-label="`${title} 的触控画面`"
        @pointerdown="focusCanvas"
      />
      <div v-if="showVideoStats" class="mirror-stats" data-testid="cast-stats">
        <span>{{ videoRates?.fps.toFixed(0) ?? '—' }} FPS</span>
        <span>· {{ resolution }}</span>
        <span>· {{ videoRates?.mbps.toFixed(2) ?? '—' }} Mbps</span>
      </div>
      <div v-if="!ready || reconnecting" class="screen-message">
        <LoaderCircle class="size-6 animate-spin" />
        <span>
          {{
            reconnecting
              ? '连接中断，正在重连…'
              : closing
                ? '正在结束投屏…'
                : switchingAudio
                  ? '正在切换音频…'
                  : '正在连接设备…'
          }}
        </span>
      </div>
      <div v-if="draggingFile || progress" class="screen-message drop-message">
        <Upload class="size-7" />
        <span>{{ progress || '松开以发送到手机' }}</span>
      </div>
    </div>
    <footer class="mirror-toolbar">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="返回"
        title="返回"
        :disabled="!ready"
        @click="navBack(send)"
      >
        <ChevronLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="主屏幕"
        title="主屏幕"
        :disabled="!ready"
        @click="navHome(send)"
      >
        <Circle />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="最近任务"
        title="最近任务"
        :disabled="!ready"
        @click="navRecents(send)"
      >
        <Square />
      </Button>
      <span class="flex-1" />
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button variant="ghost" size="icon-xs" aria-label="更多操作" title="更多操作">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" class="w-48" :portal-to="fullscreenTarget">
          <DropdownMenuGroup>
            <DropdownMenuItem
              :class="{ 'text-primary': audio }"
              :aria-label="audio ? '关闭音频转发' : '开启音频转发'"
              :title="`${audio ? '关闭' : '开启'}音频转发（会短暂重连投屏）`"
              :disabled="connecting || switchingAudio || closing"
              @select="toggleAudio"
            >
              <LoaderCircle v-if="switchingAudio" class="animate-spin" />
              <Volume2 v-else-if="audio" aria-label="音频已开启" />
              <VolumeX v-else />
              {{ audio ? '关闭音频转发' : '开启音频转发' }}
            </DropdownMenuItem>
            <DropdownMenuItem :disabled="!ready" @select="captureWindow">
              <Camera />
              保存窗口截图
            </DropdownMenuItem>
            <DropdownMenuItem
              v-if="appPackage"
              :disabled="!ready || connecting || reconnecting || switchingAudio || closing"
              @select="restartOpen = true"
            >
              <RotateCcw />
              重新启动应用
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>屏幕操作</DropdownMenuLabel>
          <DropdownMenuGroup>
            <DropdownMenuItem :disabled="connecting || powerBusy" @select="wakeScreen()">
              <Sun />
              唤醒屏幕
            </DropdownMenuItem>
            <DropdownMenuItem :disabled="connecting || powerBusy" @select="turnScreenOff()">
              <MonitorOff />
              熄灭屏幕
            </DropdownMenuItem>
            <DropdownMenuItem :disabled="connecting || powerBusy" @select="lockScreen()">
              <LockKeyhole />
              锁屏
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem :disabled="!ready" @select="send(ControlEncoder.getClipboard())">
              <Copy />
              从手机复制
            </DropdownMenuItem>
            <DropdownMenuItem :disabled="!ready" @select="send(ControlEncoder.rotateDevice())">
              <RotateCw />
              旋转设备
            </DropdownMenuItem>
            <DropdownMenuItem @select="fullscreen">
              <Maximize2 />
              全屏
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </footer>
    <ConfirmOperation
      v-model:open="restartOpen"
      title="重新启动应用"
      description="将停止并在当前投屏中重新打开此应用，以尝试恢复异常布局。未保存的内容可能丢失。"
      :portal-to="fullscreenTarget"
      @confirm="restartApp"
    />
    <InstallFailureDialog
      v-model:open="installFailureOpen"
      :failures="installFailures"
      :portal-to="fullscreenTarget"
      @close-auto-focus="restoreDropFocus"
    />
  </WindowFrame>
</template>
