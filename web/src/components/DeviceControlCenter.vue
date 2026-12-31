<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type Component } from 'vue'
import {
  ArrowLeft,
  Bluetooth,
  ChevronDown,
  House,
  LoaderCircle,
  LockKeyhole,
  Minus,
  MonitorOff,
  Plane,
  Plus,
  Power,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  SquareStack,
  Sun,
  Wifi,
} from '@lucide/vue'
import {
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionRoot,
  AccordionTrigger,
} from 'reka-ui'
import { toast } from 'vue-sonner'
import { brightnessPercent, displayBrightnessScale, linearBrightness } from '@mugi/web-adb'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Slider } from '@/components/ui/slider'
import { errorText } from '@/services/api'
import {
  operate,
  parseControlState,
  type DeviceControlState,
  type Operation,
} from '@/services/workbench'
import {
  fetchAgentControlState,
  isValidAgentControlState,
  runAgentControlAction,
  setAgentNightMode,
  setAgentRingerMode,
  setAgentStreamVolume,
  toDeviceControlState,
  type AgentControlState,
} from '@/services/agent'
import ConfirmOperation from './ConfirmOperation.vue'

type ScreenAction = 'wake' | 'off' | 'lock'
const props = defineProps<{
  serial: string
  deviceName: string
  contextKey: string
  connected: boolean
  canTurnOff: boolean
  agentState?: AgentControlState | null
  screenAction: (action: ScreenAction, signal?: AbortSignal) => Promise<boolean>
}>()
const emit = defineEmits<{ reboot: [contextKey: string] }>()

type VolumeOperation = 'volume-down' | 'volume-up'
type NetworkOperation = 'wifi' | 'bluetooth' | 'airplane'
type DeviceCommand = {
  operation: Exclude<Operation, 'device-info' | 'control-state'>
  label: string
  value?: string
  brightnessTarget?: number
}
type Command = DeviceCommand | { screen: ScreenAction; label: string }
type Connection = {
  operation: 'wifi' | 'bluetooth' | 'airplane'
  label: string
  icon: Component
  settings?: DeviceCommand['operation']
  confirmEnable?: string
  confirmDisable?: string
}
const connections: Connection[] = [
  {
    operation: 'wifi',
    label: 'Wi-Fi',
    icon: Wifi,
    settings: 'wifi-settings',
    confirmDisable: '关闭 Wi-Fi 可能中断无线 ADB 连接。',
  },
  { operation: 'bluetooth', label: '蓝牙', icon: Bluetooth, settings: 'bluetooth-settings' },
  {
    operation: 'airplane',
    label: '飞行模式',
    icon: Plane,
    confirmEnable: '飞行模式可能中断无线 ADB 和手机网络连接。',
  },
]
const quickGroups: { label: string; actions: (Command & { icon: Component })[] }[] = [
  {
    label: '导航',
    actions: [
      { operation: 'back', label: '返回', icon: ArrowLeft },
      { operation: 'home', label: '主屏幕', icon: House },
      { operation: 'recents', label: '最近任务', icon: SquareStack },
    ],
  },
  {
    label: '屏幕',
    actions: [
      { screen: 'wake', label: '唤醒屏幕', icon: Sun },
      { screen: 'off', label: '熄灭屏幕', icon: MonitorOff },
      { screen: 'lock', label: '锁屏', icon: LockKeyhole },
    ],
  },
]
const extraCommands: DeviceCommand[] = [
  { operation: 'rotation', value: '0', label: '竖屏' },
  { operation: 'rotation', value: '1', label: '横屏' },
  { operation: 'auto-rotation', label: '自动旋转' },
  { operation: 'stay-awake', value: 'true', label: '充电常亮' },
  { operation: 'stay-awake', value: 'false', label: '关闭常亮' },
  { operation: 'settings', label: '系统设置' },
  { operation: 'power', label: '电源键' },
  { operation: 'reboot', label: '重启设备' },
]

const open = ref(false)
const confirmOpen = ref(false)
const busy = ref('')
const busyOperation = ref<Operation | ScreenAction>()
const announcement = ref('')
const reading = ref(false)
const state = ref<DeviceControlState | null>(null)
const localAgentState = ref<AgentControlState | null>(null)
const activeAgentState = computed(() => localAgentState.value ?? props.agentState ?? null)
const agentVolumeChannels = [
  { key: 'ring', label: '铃声' },
  { key: 'notification', label: '通知' },
  { key: 'alarm', label: '闹钟' },
] as const
const ringerModes = [
  { value: 'normal', label: '响铃' },
  { value: 'vibrate', label: '振动' },
  { value: 'silent', label: '静音' },
] as const
const nightModes = [
  { value: 'auto', label: '自动' },
  { value: 'no', label: '浅色' },
  { value: 'yes', label: '深色' },
] as const
const agentBusy = ref(false)

async function refreshAgentControl(signal?: AbortSignal) {
  if (!props.connected || !props.serial) return null
  try {
    const res = await fetchAgentControlState(props.serial, signal)
    if (isValidAgentControlState(res)) {
      localAgentState.value = res
      return res
    }
  } catch {
    /* Optional enhancement; shell controls remain functional. */
  }
  return null
}

async function updateStreamVolume(stream: string, value: number) {
  if (!props.connected || !props.serial || agentBusy.value) return
  agentBusy.value = true
  try {
    const updated = await setAgentStreamVolume(props.serial, stream, value)
    if (activeAgentState.value) {
      const nextAgent: AgentControlState = {
        ...activeAgentState.value,
        volumes: { ...activeAgentState.value.volumes, [stream]: updated },
      }
      localAgentState.value = nextAgent
      if (stream === 'music') {
        patchState({ volume: { level: updated.level, min: updated.min, max: updated.max } })
        volumeFeedback.value = ''
      }
    }
  } catch (cause) {
    toast.error(`调整音量失败：${errorText(cause)}`)
  } finally {
    agentBusy.value = false
  }
}

async function selectRingerMode(mode: 'normal' | 'vibrate' | 'silent') {
  if (!props.connected || !props.serial || agentBusy.value) return
  agentBusy.value = true
  try {
    const res = await setAgentRingerMode(props.serial, mode)
    if (activeAgentState.value) {
      localAgentState.value = {
        ...activeAgentState.value,
        ringerMode: res.ringerMode as AgentControlState['ringerMode'],
      }
    }
  } catch (cause) {
    toast.error(`切换响铃模式失败：${errorText(cause)}`)
  } finally {
    agentBusy.value = false
  }
}

async function selectNightMode(mode: 'auto' | 'yes' | 'no') {
  if (!props.connected || !props.serial || agentBusy.value) return
  agentBusy.value = true
  try {
    const res = await setAgentNightMode(props.serial, mode)
    if (activeAgentState.value) {
      localAgentState.value = {
        ...activeAgentState.value,
        nightMode: res.nightMode as AgentControlState['nightMode'],
      }
    }
  } catch (cause) {
    toast.error(`切换深色模式失败：${errorText(cause)}`)
  } finally {
    agentBusy.value = false
  }
}

watch(
  () => props.agentState,
  (next) => {
    if (!next || !open.value || write || reading.value) return
    localAgentState.value = next
    const mapped = toDeviceControlState(next)
    state.value = mapped
    brightnessDraft.value = sliderBrightness(mapped) ?? brightnessDraft.value
  },
)
watch(
  () => props.contextKey,
  () => {
    localAgentState.value = null
  },
)
const brightnessDraft = ref(50)
const volumeDraft = ref<number | null>(null)
watch(
  () => state.value?.volume?.level,
  (level) => {
    if (typeof level === 'number') volumeDraft.value = level
    else volumeDraft.value = null
  },
  { immediate: true },
)
function updateMediaVolumeDraft(values: number[] | undefined) {
  const value = values?.[0]
  if (value !== undefined) volumeDraft.value = value
}
function commitMediaVolume(values: number[]) {
  const value = values[0]
  if (value === undefined) return
  volumeDraft.value = value
  void updateStreamVolume('music', value)
}
function sliderBrightness(data: DeviceControlState | null) {
  const display = data?.displayBrightness
  if (display) return brightnessPercent(display.level, display.min, display.max)
  const legacy = data?.brightness
  return legacy == null ? null : Math.round((legacy / 255) * 100)
}
const currentBrightness = computed(() => sliderBrightness(state.value))
const brightnessValueText = computed(() => {
  if (reading.value) return '读取中…'
  if (currentBrightness.value === null && !brightnessWrite(busyOperation.value)) return '亮度未知'
  const percent = brightnessDraft.value + '%'
  return state.value?.displayBrightness ? percent : '原始刻度 ' + percent
})
function brightnessWrite(operation: Operation | ScreenAction | undefined) {
  return operation === 'display-brightness' || operation === 'brightness'
}
const volumeFeedback = ref('')
const volumeText = computed(() => {
  if (reading.value) return '读取中…'
  const volume = state.value?.volume
  const displayLevel = volumeDraft.value ?? volume?.level
  return volume && displayLevel != null ? displayLevel + ' / ' + volume.max : '音量未知'
})
const volumeFill = computed(() => {
  const volume = state.value?.volume
  return !volume || volume.max === volume.min
    ? 0
    : (volume.level - volume.min) / (volume.max - volume.min)
})
const autoBrightnessTitle = computed(() => {
  if (state.value?.autoBrightness === true) return '自动亮度已开启；拖动滑块可改为手动亮度'
  if (state.value?.autoBrightness === false) return '自动亮度已关闭；点击开启'
  return '自动亮度状态未知；点击开启'
})
let brightnessRevision = 0
let queuedBrightness: number | undefined
const brightnessDisabled = computed(
  () =>
    reading.value || (!!busy.value && !brightnessWrite(busyOperation.value)) || confirmOpen.value,
)
const wifiText = computed(() => {
  if (reading.value) return '读取中…'
  if (state.value?.wifi === true) {
    if (state.value.wifiConnected === true) return '已连接'
    if (state.value.wifiConnected === false) return '未连接'
  }
  return switchText(state.value?.wifi)
})
function switchText(value: boolean | null | undefined) {
  return reading.value
    ? '读取中…'
    : value === true
      ? '已开启'
      : value === false
        ? '已关闭'
        : '状态未知'
}

const deviceContext = () => ({ key: props.contextKey, serial: props.serial })
type DeviceContext = ReturnType<typeof deviceContext>
function isCurrent(target: DeviceContext) {
  return props.connected && target.key === props.contextKey && target.serial === props.serial
}
let readController: AbortController | undefined
let write: { controller: AbortController; promise?: Promise<void> } | undefined
let pending: { target: DeviceContext; command: DeviceCommand } | undefined
const confirmation = ref<{ title: string; description: string }>()
watch(confirmOpen, (isOpen) => {
  if (!isOpen) pending = undefined
})

function emptyState(): DeviceControlState {
  return {
    wifi: null,
    wifiConnected: null,
    bluetooth: null,
    airplane: null,
    brightness: null,
    displayBrightness: null,
    autoBrightness: null,
    volume: null,
  }
}
async function sample(target: DeviceContext, signal: AbortSignal) {
  return parseControlState(await operate(target.serial, 'control-state', '', signal))
}
async function readControls(silent = false) {
  const target = deviceContext()
  if (!open.value || !isCurrent(target) || reading.value) return
  const controller = new AbortController()
  readController = controller
  const validRead = () => readController === controller && open.value && isCurrent(target)
  if (!silent) reading.value = true
  volumeFeedback.value = ''
  try {
    await write?.promise
    if (!validRead()) return
    const timeoutSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
    const agent = await refreshAgentControl(timeoutSignal)
    if (!validRead()) return
    if (agent) {
      const mapped = toDeviceControlState(agent)
      state.value = mapped
      brightnessDraft.value = sliderBrightness(mapped) ?? 50
      return
    }
    const data = await sample(target, timeoutSignal)
    if (!validRead()) return
    state.value = data
    brightnessDraft.value = sliderBrightness(data) ?? 50
  } catch (cause) {
    if (validRead() && !silent) {
      state.value = null
      toast.error('读取设备状态失败：' + errorText(cause), {
        description: '点击控制中心右上角的刷新按钮重试。',
      })
    }
  } finally {
    if (validRead()) {
      readController = undefined
      reading.value = false
    }
  }
}

watch(
  open,
  (isOpen) => {
    if (isOpen) {
      if (!props.connected || !props.serial) {
        open.value = false
        return
      }
      announcement.value = ''
      // Instant open when the warm DEX daemon already pushed the latest device state.
      const pushed = props.agentState
      if (isValidAgentControlState(pushed)) {
        localAgentState.value = pushed
        const mapped = toDeviceControlState(pushed)
        state.value = mapped
        brightnessDraft.value = sliderBrightness(mapped) ?? 50
        void readControls(true)
        return
      }
      void readControls(false)
      return
    }
    readController?.abort()
    readController = undefined
    reading.value = false
    state.value = null
    brightnessDraft.value = 50
    volumeFeedback.value = ''
    queuedBrightness = undefined
    pending = undefined
    confirmOpen.value = false
  },
  { flush: 'sync' },
)

function invalidate() {
  if (!props.connected && open.value && busyOperation.value && isNetwork(busyOperation.value)) {
    toast.warning(busy.value + '：连接已断开，无法确认状态。')
  }
  open.value = false
  write?.controller.abort()
  write = undefined
  busy.value = ''
  busyOperation.value = undefined
  announcement.value = ''
}
watch(() => [props.contextKey, props.serial, props.connected] as const, invalidate)
onBeforeUnmount(invalidate)

function canWrite() {
  return open.value && props.connected && !!props.serial && !write && !confirmOpen.value
}
function isNetwork(operation: string): operation is NetworkOperation {
  return operation === 'wifi' || operation === 'bluetooth' || operation === 'airplane'
}
function isVolume(operation: Operation): operation is VolumeOperation {
  return operation === 'volume-down' || operation === 'volume-up'
}
function patchState(patch: Partial<DeviceControlState>) {
  state.value = { ...(state.value ?? emptyState()), ...patch }
}
function clearNetwork(operation: NetworkOperation) {
  if (operation === 'airplane')
    patchState({ airplane: null, wifi: null, wifiConnected: null, bluetooth: null })
  else if (operation === 'wifi') patchState({ wifi: null, wifiConnected: null })
  else patchState({ bluetooth: null })
}

function run(command: Command) {
  if (!canWrite() || ('screen' in command && command.screen === 'off' && !props.canTurnOff)) return
  const target = deviceContext()
  const controller = new AbortController()
  const job: NonNullable<typeof write> = { controller }
  const operation = 'operation' in command ? command.operation : undefined
  const volume = operation && isVolume(operation) ? operation : undefined
  const previousVolume = state.value?.volume
  const revision = brightnessRevision
  if (volume) volumeFeedback.value = ''
  write = job
  busy.value = command.label
  busyOperation.value = 'screen' in command ? command.screen : command.operation
  announcement.value = ''
  const validWrite = () => write === job && !controller.signal.aborted && isCurrent(target)
  const visibleWrite = () => validWrite() && open.value

  job.promise = (async () => {
    let sent = false
    try {
      if ('screen' in command) {
        if (!(await props.screenAction(command.screen, controller.signal)))
          throw new Error('设备未执行此操作')
      } else {
        // Fast path: execute inside the warm DEX daemon and receive refreshed state in one RPC.
        let handledByAgent = false
        if (activeAgentState.value && command.operation !== 'reboot') {
          try {
            const nextAgent = await runAgentControlAction(
              target.serial,
              command.operation,
              command.value ?? '',
              controller.signal,
            )
            handledByAgent = true
            sent = true
            if (!validWrite()) return
            localAgentState.value = nextAgent
            if (!open.value) return
            const mapped = toDeviceControlState(nextAgent)
            state.value = mapped
            if (brightnessWrite(operation) || operation === 'auto-brightness') {
              const pct = sliderBrightness(mapped)
              if (
                pct !== null &&
                (!brightnessWrite(operation) || revision === brightnessRevision)
              ) {
                brightnessDraft.value = pct
              }
            }
            if (volume && mapped.volume && previousVolume) {
              const actual = mapped.volume
              if (actual.level === previousVolume.level) {
                if (
                  (volume === 'volume-up' && actual.level === actual.max) ||
                  (volume === 'volume-down' && actual.level === actual.min)
                )
                  volumeFeedback.value = '已到音量边界'
                else volumeFeedback.value = '媒体音量未变化'
              }
            }
          } catch {
            if (!validWrite()) return
            handledByAgent = false
          }
        }
        if (!handledByAgent) {
          await operate(target.serial, command.operation, command.value, controller.signal)
          sent = true
          if (!validWrite()) return
          if (command.operation === 'reboot') {
            open.value = false
            emit('reboot', target.key)
            return
          }
          if (!open.value) return
          if (isNetwork(command.operation)) {
            const network = command.operation
            const enabled = command.value === 'enable'
            let data: DeviceControlState | undefined
            // Android radio transitions may outlast the command. Never infer the resulting state.
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3500)])
            for (const delay of [0, 200, 500, 800]) {
              if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
              if (!visibleWrite() || signal.aborted) break
              data = await sample(target, signal)
              if (data[network] === enabled) break
            }
            if (!visibleWrite()) return
            if (!data || data[network] === null) throw new Error('设备没有返回可确认的状态')
            const { wifi, wifiConnected, bluetooth, airplane } = data
            patchState({ wifi, wifiConnected, bluetooth, airplane })
            if (data[network] !== enabled) {
              toast.error(command.label + '未生效，已显示设备回读的状态。')
              return
            }
          } else if (volume) {
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3500)])
            let actual: DeviceControlState['volume'] = null
            let changed = false
            for (const delay of [120, 240, 450]) {
              await new Promise((resolve) => setTimeout(resolve, delay))
              if (!visibleWrite() || signal.aborted) break
              const data = await sample(target, signal)
              actual = data.volume ?? actual
              if (!actual) continue
              changed = previousVolume != null && actual.level !== previousVolume.level
              if (changed || !previousVolume) break
            }
            if (!visibleWrite()) return
            if (!actual) throw new Error('设备没有返回媒体音量')
            patchState({ volume: actual })
            if (!changed && previousVolume) {
              if (
                (volume === 'volume-up' && actual.level === actual.max) ||
                (volume === 'volume-down' && actual.level === actual.min)
              )
                volumeFeedback.value = '已到音量边界'
              else volumeFeedback.value = '媒体音量未变化'
            }
          } else if (brightnessWrite(operation) || operation === 'auto-brightness') {
            const manual = brightnessWrite(operation)
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3500)])
            let data: DeviceControlState | undefined
            let percent: number | null = null
            // The display service and SettingsProvider can publish updates after the write returns.
            for (const delay of [120, 240, 450]) {
              await new Promise((resolve) => setTimeout(resolve, delay))
              if (!visibleWrite() || (manual && queuedBrightness !== undefined)) return
              data = await sample(target, signal)
              percent = sliderBrightness(data)
              if (
                manual
                  ? data.autoBrightness === false && percent === command.brightnessTarget
                  : data.autoBrightness === true
              )
                break
            }
            if (!visibleWrite() || (manual && queuedBrightness !== undefined)) return
            if (!data) throw new Error('设备没有返回亮度状态')
            if (manual && (percent === null || data.autoBrightness !== false))
              throw new Error('设备没有返回可确认的手动亮度')
            if (!manual && data.autoBrightness !== true)
              throw new Error('设备没有确认自动亮度已开启')
            patchState({
              brightness: data.brightness,
              displayBrightness: data.displayBrightness,
              autoBrightness: data.autoBrightness,
            })
            if (revision === brightnessRevision) brightnessDraft.value = percent ?? 50
            if (manual && percent !== command.brightnessTarget) {
              toast.error('设备未达到目标亮度，已显示设备回读的亮度。')
              return
            }
          }
        }
      }
      if (visibleWrite())
        announcement.value = volume
          ? volumeFeedback.value || '已发送：' + command.label
          : '已执行：' + command.label
    } catch (cause) {
      if (!visibleWrite()) return
      if (operation && isNetwork(operation)) clearNetwork(operation)
      if (volume) {
        if (sent) patchState({ volume: null })
        toast.error(sent ? '未能回读媒体音量' : command.label + '失败：' + errorText(cause))
        return
      }
      if (sent && (brightnessWrite(operation) || operation === 'auto-brightness'))
        patchState({ brightness: null, displayBrightness: null, autoBrightness: null })
      if (brightnessWrite(operation) && revision === brightnessRevision)
        brightnessDraft.value = currentBrightness.value ?? 50
      toast.error(
        command.label + (sent ? '请求已发送，未能确认状态：' : '失败：') + errorText(cause),
      )
    } finally {
      if (write === job) {
        write = undefined
        busy.value = ''
        busyOperation.value = undefined
        drainBrightness()
      }
    }
  })()
}

function updateBrightness(values: number[] | undefined) {
  const value = values?.[0]
  if (value !== undefined && value !== brightnessDraft.value) {
    brightnessDraft.value = value
    brightnessRevision++
  }
}
function commitBrightness(values: number[]) {
  const value = values[0]
  if (value === undefined || brightnessDisabled.value) return
  updateBrightness(values)
  queuedBrightness = value
  drainBrightness()
}
function drainBrightness() {
  if (!canWrite() || queuedBrightness === undefined) return
  const value = queuedBrightness
  queuedBrightness = undefined
  const display = state.value?.displayBrightness
  const level = display
    ? Math.round(linearBrightness(value, display.min, display.max) * displayBrightnessScale)
    : Math.round((value / 100) * 255)
  run({
    operation: display ? 'display-brightness' : 'brightness',
    value: String(level),
    label: '设置亮度',
    brightnessTarget: value,
  })
}

function confirmCommand(event: MouseEvent, command: DeviceCommand, description: string) {
  if (!canWrite()) return
  // Preserve the origin even on browsers that don't focus buttons on pointer click.
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
  pending = { command, target: deviceContext() }
  confirmation.value = { title: command.label, description }
  confirmOpen.value = true
}

function runConfirmed() {
  const request = pending
  pending = undefined
  if (request && isCurrent(request.target)) run(request.command)
}

function switchConnection(event: MouseEvent, connection: Connection) {
  const current = state.value?.[connection.operation]
  if (typeof current !== 'boolean' || reading.value) return
  const enabled = !current
  const command: DeviceCommand = {
    operation: connection.operation,
    label: (enabled ? '开启 ' : '关闭 ') + connection.label,
    value: enabled ? 'enable' : 'disable',
  }
  const description = enabled ? connection.confirmEnable : connection.confirmDisable
  if (description) confirmCommand(event, command, description)
  else run(command)
}

function setAutoBrightness() {
  if (!reading.value && !busy.value && state.value?.autoBrightness !== true)
    run({ operation: 'auto-brightness', label: '自动亮度' })
}

function runExtraCommand(event: MouseEvent, command: DeviceCommand) {
  if (command.operation !== 'reboot') {
    run(command)
    return
  }
  confirmCommand(
    event,
    command,
    '即将重启 ' + (props.deviceName || props.serial) + '，投屏和终端连接会断开。',
  )
}

function keepOpenOnToast(event: CustomEvent<{ originalEvent: PointerEvent }>) {
  const target = event.detail.originalEvent.target
  if (target instanceof Element && target.closest('[data-sonner-toast]')) event.preventDefault()
}

async function focusTitle(event: Event) {
  const panel = event.target
  if (!(panel instanceof HTMLElement)) return
  event.preventDefault()
  await nextTick()
  if (open.value && panel.isConnected) {
    panel.querySelector<HTMLElement>('.control-center-title')?.focus({ preventScroll: true })
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogTrigger as-child>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="控制中心"
        title="控制中心"
        :disabled="!connected || !serial"
      >
        <SlidersHorizontal class="size-4" aria-hidden="true" />
      </Button>
    </DialogTrigger>

    <DialogContent
      variant="control-center"
      class="device-control-center"
      :show-overlay="false"
      :show-close-button="false"
      @open-auto-focus="focusTitle"
      @pointer-down-outside="keepOpenOnToast"
    >
      <header class="control-center-header">
        <div class="control-center-identity">
          <DialogTitle class="control-center-title" tabindex="-1">控制中心</DialogTitle>
          <DialogDescription class="control-center-device" :title="deviceName || serial">
            {{ deviceName || serial }}
          </DialogDescription>
        </div>
        <button
          type="button"
          class="control-center-header-button"
          aria-label="刷新状态"
          title="刷新状态"
          :disabled="reading || !!busy"
          @click="readControls(false)"
        >
          <RefreshCw aria-hidden="true" :class="{ 'motion-safe:animate-spin': reading }" />
        </button>
      </header>
      <p role="status" class="sr-only">
        {{ busy ? '正在执行：' + busy : volumeFeedback ? '' : announcement }}
      </p>

      <div class="control-center-scroll">
        <div class="control-center-primary">
          <div class="control-center-connectivity" role="group" aria-label="连接">
            <div
              v-for="connection in connections"
              :key="connection.operation"
              class="control-center-network"
              :data-active="state?.[connection.operation] === true"
            >
              <button
                type="button"
                class="control-center-tile"
                :role="typeof state?.[connection.operation] === 'boolean' ? 'switch' : undefined"
                :aria-label="connection.label"
                :aria-checked="state?.[connection.operation] ?? undefined"
                :aria-busy="busyOperation === connection.operation || undefined"
                :aria-disabled="
                  reading || !!busy || typeof state?.[connection.operation] !== 'boolean'
                "
                @click="switchConnection($event, connection)"
              >
                <span class="control-center-tile-icon">
                  <component :is="connection.icon" aria-hidden="true" />
                </span>
                <span class="control-center-tile-copy">
                  <span>{{ connection.label }}</span>
                  <small>
                    <LoaderCircle
                      v-if="busyOperation === connection.operation"
                      class="control-center-tile-spinner motion-safe:animate-spin"
                      aria-hidden="true"
                    />
                    <template v-else>
                      {{
                        connection.operation === 'wifi'
                          ? wifiText
                          : switchText(state?.[connection.operation])
                      }}
                    </template>
                  </small>
                </span>
              </button>
              <button
                v-if="connection.settings"
                type="button"
                class="control-center-tile-settings"
                :aria-label="connection.label + ' 设置'"
                :title="connection.label + ' 设置'"
                :aria-disabled="!!busy"
                @click="run({ operation: connection.settings, label: connection.label + ' 设置' })"
              >
                <Settings aria-hidden="true" />
              </button>
            </div>
          </div>

          <div class="control-center-levels">
            <div class="control-center-level" role="group" aria-label="屏幕亮度">
              <div class="control-center-level-heading">
                <span class="control-center-level-label">亮度</span>
                <span class="control-center-level-value">{{ brightnessValueText }}</span>
              </div>
              <div class="control-center-level-track">
                <Sun class="control-center-level-icon" aria-hidden="true" />
                <Slider
                  :model-value="[brightnessDraft]"
                  orientation="horizontal"
                  :min="0"
                  :max="100"
                  :step="1"
                  :disabled="brightnessDisabled"
                  class="control-center-slider"
                  aria-label="屏幕亮度"
                  :aria-valuetext="brightnessValueText"
                  @update:model-value="updateBrightness"
                  @value-commit="commitBrightness"
                />
                <button
                  type="button"
                  class="control-center-level-button"
                  aria-label="自动亮度"
                  :aria-pressed="state?.autoBrightness ?? undefined"
                  :aria-disabled="reading || !!busy || state?.autoBrightness === true"
                  :title="autoBrightnessTitle"
                  @click="setAutoBrightness"
                >
                  <Sun aria-hidden="true" />
                  <span aria-hidden="true">A</span>
                </button>
              </div>
            </div>
            <div class="control-center-level" role="group" aria-label="媒体音量">
              <div class="control-center-level-heading">
                <span class="control-center-level-label">媒体音量</span>
                <span class="control-center-level-value">{{ volumeText }}</span>
              </div>
              <div class="control-center-level-track">
                <button
                  type="button"
                  class="control-center-level-button"
                  aria-label="调低音量"
                  title="调低音量"
                  :aria-disabled="!!busy"
                  @click="run({ operation: 'volume-down', label: '调低音量' })"
                >
                  <Minus aria-hidden="true" />
                </button>
                <Slider
                  v-if="activeAgentState && state?.volume"
                  :model-value="[volumeDraft ?? state.volume.level]"
                  :min="state.volume.min"
                  :max="state.volume.max"
                  :step="1"
                  :disabled="agentBusy || !!busy"
                  class="control-center-slider"
                  aria-label="媒体音量"
                  :aria-valuetext="volumeText"
                  @update:model-value="updateMediaVolumeDraft"
                  @value-commit="commitMediaVolume"
                />
                <span v-else class="control-center-volume-meter" aria-hidden="true">
                  <span :style="{ width: volumeFill * 100 + '%' }" />
                </span>
                <button
                  type="button"
                  class="control-center-level-button"
                  aria-label="调高音量"
                  title="调高音量"
                  :aria-disabled="!!busy"
                  @click="run({ operation: 'volume-up', label: '调高音量' })"
                >
                  <Plus aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
        <p v-if="volumeFeedback" class="control-center-volume-feedback" role="status">
          {{ volumeFeedback }}
        </p>

        <div class="control-center-groups">
          <div
            v-for="group in quickGroups"
            :key="group.label"
            role="group"
            :aria-label="group.label"
            class="control-center-group"
          >
            <button
              v-for="action in group.actions"
              :key="action.label"
              type="button"
              class="control-center-action"
              :disabled="'screen' in action && action.screen === 'off' && !canTurnOff"
              :aria-disabled="!!busy"
              @click="run(action)"
            >
              <component :is="action.icon" aria-hidden="true" />
              {{ action.label }}
            </button>
          </div>
        </div>

        <AccordionRoot type="single" collapsible class="control-center-more">
          <AccordionItem value="more">
            <AccordionHeader as="h3">
              <AccordionTrigger class="control-center-more-trigger">
                <Settings aria-hidden="true" />
                更多控制
                <ChevronDown class="control-center-chevron" aria-hidden="true" />
              </AccordionTrigger>
            </AccordionHeader>
            <AccordionContent class="control-center-more-content">
              <div
                v-if="activeAgentState"
                class="col-span-full mb-2 flex flex-col gap-2.5 rounded-lg border border-border/60 bg-background/40 p-2.5 text-xs"
              >
                <div
                  v-if="
                    activeAgentState.wifi?.ssid ||
                    activeAgentState.bluetooth?.connectedDevices?.length
                  "
                  class="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground"
                >
                  <span v-if="activeAgentState.wifi?.ssid" class="rounded bg-muted px-1.5 py-0.5">
                    Wi-Fi: {{ activeAgentState.wifi.ssid }}
                  </span>
                  <span
                    v-for="bt in activeAgentState.bluetooth?.connectedDevices || []"
                    :key="bt.address"
                    class="rounded bg-muted px-1.5 py-0.5"
                  >
                    蓝牙: {{ bt.name }}{{ bt.battery != null ? ` (${bt.battery}%)` : '' }}
                  </span>
                </div>
                <div class="flex flex-col gap-2">
                  <div
                    v-for="ch in agentVolumeChannels"
                    :key="ch.key"
                    class="flex items-center gap-2.5"
                  >
                    <span class="w-9 shrink-0 text-muted-foreground">{{ ch.label }}</span>
                    <Slider
                      v-if="activeAgentState.volumes?.[ch.key]"
                      :model-value="[activeAgentState.volumes[ch.key]!.level]"
                      :min="activeAgentState.volumes[ch.key]!.min"
                      :max="activeAgentState.volumes[ch.key]!.max"
                      :step="1"
                      :disabled="agentBusy"
                      class="control-center-slider flex-1"
                      :aria-label="`${ch.label}音量`"
                      @value-commit="
                        (vals: number[]) =>
                          vals[0] !== undefined && updateStreamVolume(ch.key, vals[0])
                      "
                    />
                    <span
                      v-if="activeAgentState.volumes?.[ch.key]"
                      class="w-11 text-right tabular-nums"
                    >
                      {{ activeAgentState.volumes[ch.key]!.level }}/{{
                        activeAgentState.volumes[ch.key]!.max
                      }}
                    </span>
                  </div>
                </div>
                <div class="flex items-center justify-between gap-2">
                  <span class="text-muted-foreground">响铃模式</span>
                  <div class="flex gap-1">
                    <button
                      v-for="m in ringerModes"
                      :key="m.value"
                      type="button"
                      class="rounded px-2 py-0.5 text-[11px] transition-colors"
                      :class="
                        activeAgentState.ringerMode === m.value
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted hover:bg-muted/80'
                      "
                      :disabled="agentBusy"
                      @click="selectRingerMode(m.value)"
                    >
                      {{ m.label }}
                    </button>
                  </div>
                </div>
                <div class="flex items-center justify-between gap-2">
                  <span class="text-muted-foreground">手机外观</span>
                  <div class="flex gap-1">
                    <button
                      v-for="m in nightModes"
                      :key="m.value"
                      type="button"
                      class="rounded px-2 py-0.5 text-[11px] transition-colors"
                      :class="
                        activeAgentState.nightMode === m.value
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted hover:bg-muted/80'
                      "
                      :disabled="agentBusy"
                      @click="selectNightMode(m.value)"
                    >
                      {{ m.label }}
                    </button>
                  </div>
                </div>
              </div>
              <button
                v-for="action in extraCommands"
                :key="action.label"
                type="button"
                class="control-center-command"
                :class="{ 'control-center-reboot': action.operation === 'reboot' }"
                :aria-disabled="!!busy"
                @click="runExtraCommand($event, action)"
              >
                {{ action.label }}
              </button>
            </AccordionContent>
          </AccordionItem>
        </AccordionRoot>
      </div>

      <ConfirmOperation
        v-model:open="confirmOpen"
        :title="confirmation?.title || ''"
        :description="confirmation?.description || ''"
        @confirm="runConfirmed"
      />
    </DialogContent>
  </Dialog>
</template>

<style scoped>
/* DialogContent is portalled and its root does not inherit this component's scope attribute. */
:global(.device-control-center) {
  --cc-tile: #2b3547;
  --cc-deep: #222b3a;
  --cc-line: light-dark(color-mix(in srgb, var(--foreground) 18%, transparent), #b9d3ff22);
  --cc-muted: light-dark(color-mix(in srgb, var(--foreground) 76%, transparent), #b8c4d8);
  --cc-accent: light-dark(var(--primary), #b4d3ff);
  --cc-network-active-bg: light-dark(
    color-mix(in srgb, var(--primary) 11%, transparent),
    rgb(37 54 78 / 76%)
  );
  --cc-network-active-border: light-dark(#245eaf40, #b4d3ff55);
  --cc-network-active-detail: light-dark(#294f80, #d6e7ff);
  --cc-network-active-icon: light-dark(var(--primary), #b3d5ff);
  --cc-danger: light-dark(var(--destructive), #ffb8bd);
  --cc-track: #55555d;
  --cc-track-shadow: inset 0 1px 2px #0004, 0 0 0 1px #ffffff26;
  --cc-fill: #e8e8ed;
  --cc-thumb-border: #54545c;
  --cc-thumb: #fff;
}
.device-control-center {
  display: flex;
  flex-direction: column;
  gap: 0;
  overflow: hidden;
  padding: 0;
  border-radius: 24px;
  color: light-dark(var(--foreground), #f3f6ff);
  box-shadow:
    0 22px 64px light-dark(var(--glass-shadow), #0008),
    0 4px 18px light-dark(color-mix(in srgb, var(--glass-shadow) 65%, transparent), #0006);
}
:global(.light .device-control-center) {
  --cc-track: #c2c8d0;
  --cc-track-shadow: inset 0 1px 2px #26334826;
  --cc-fill: #1760ba;
  --cc-thumb-border: #586577;
}
.control-center-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px 8px;
}
.control-center-identity {
  min-width: 0;
}
.control-center-title {
  font-size: 17px;
  font-weight: 650;
  outline: none;
}
.control-center-device {
  overflow: hidden;
  color: var(--cc-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.control-center-header-button,
.control-center-tile-icon {
  display: grid;
  flex: none;
  place-items: center;
  border-radius: 50%;
}
.control-center-header-button {
  width: 34px;
  height: 34px;
  color: var(--cc-muted);
}
.control-center-reboot {
  color: var(--cc-danger);
}
.control-center-scroll {
  display: grid;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  align-content: start;
  gap: 8px;
  overflow: hidden auto;
  overscroll-behavior: contain;
  padding: 2px 14px 14px;
}
.control-center-primary {
  display: grid;
  min-width: 0;
  gap: 10px;
}
.control-center-connectivity,
.control-center-groups {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.control-center-connectivity {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.control-center-network {
  display: flex;
  min-width: 0;
  min-height: 46px;
  align-items: stretch;
  border: 1px solid transparent;
  border-radius: 12px;
}
.control-center-network[data-active='true'] {
  border-color: var(--cc-network-active-border);
  background-color: var(--cc-network-active-bg);
}
.control-center-network[data-active='true'] :is(small, .control-center-tile-settings) {
  color: var(--cc-network-active-detail);
}
.control-center-tile {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 6px;
  padding: 5px 6px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 600;
  text-align: start;
}
.control-center-tile-copy {
  display: grid;
  min-width: 0;
  gap: 1px;
  line-height: 1.2;
}
.control-center-tile-copy small {
  display: flex;
  min-height: 1.2em;
  align-items: center;
  color: var(--cc-muted);
  font-size: 11px;
  font-weight: 450;
  white-space: nowrap;
}
.control-center-tile-icon {
  width: 24px;
  height: 24px;
  background: light-dark(color-mix(in srgb, var(--primary) 10%, transparent), #151e2e70);
  color: var(--cc-accent);
}
.control-center-network[data-active='true'] .control-center-tile-icon {
  background: var(--cc-network-active-icon);
  color: var(--primary-foreground);
}
.control-center-tile-settings {
  position: relative;
  display: grid;
  width: 28px;
  flex: none;
  place-items: center;
  border-radius: 10px;
  color: var(--cc-muted);
}
.control-center-network[data-active='true'] .control-center-tile-settings::before {
  position: absolute;
  inset-block: 12px;
  inset-inline-start: 0;
  width: 1px;
  background: var(--cc-network-active-border);
  pointer-events: none;
  content: '';
}
.device-control-center button svg,
.control-center-level-icon {
  width: 16px;
  height: 16px;
  flex: none;
}
.device-control-center button .control-center-tile-spinner {
  width: 12px;
  height: 12px;
}
.device-control-center button .control-center-chevron {
  width: 14px;
  height: 14px;
  color: var(--cc-muted);
}
.control-center-more-trigger[data-state='open'] .control-center-chevron {
  transform: rotate(180deg);
}
.control-center-levels {
  display: grid;
  min-width: 0;
  row-gap: 16px;
  padding: 8px 3px 0;
  border-top: 1px solid var(--cc-line);
}
.control-center-level {
  display: grid;
  min-width: 0;
  row-gap: 8px;
}
.control-center-level-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.control-center-level-label {
  font-size: 12px;
  font-weight: 650;
}
.control-center-level-value {
  color: var(--cc-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.control-center-level-track {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) 32px;
  align-items: center;
  gap: 6px;
}
.control-center-level-icon {
  justify-self: center;
  color: var(--cc-accent);
}
.control-center-level-button {
  position: relative;
  display: grid;
  min-height: 32px;
  place-items: center;
  border-radius: 8px;
  color: var(--cc-accent);
}
.control-center-level-button span {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  color: currentColor;
  font-size: 8px;
  font-weight: 800;
  pointer-events: none;
}
.device-control-center .control-center-level-button:has(span) svg {
  width: 20px;
  height: 20px;
}
.control-center-level-button svg :deep(circle) {
  stroke: none;
}
.device-control-center .control-center-level-button[aria-pressed='true'] {
  color: light-dark(color-mix(in srgb, var(--primary) 78%, black), #b6d8ff);
  opacity: 1;
}
.control-center-volume-meter,
.control-center-slider :deep([data-slot='slider-track']) {
  height: 8px;
  border-radius: 999px;
  background: var(--cc-track);
  box-shadow: var(--cc-track-shadow);
}
.control-center-volume-meter {
  display: flex;
  width: 100%;
  overflow: hidden;
}
.control-center-volume-meter span {
  border-radius: inherit;
  background: var(--cc-fill);
  transition: width 140ms ease-out;
}
@media (prefers-reduced-motion: reduce) {
  .control-center-volume-meter span {
    transition: none;
  }
}
.control-center-volume-feedback {
  padding: 0 4px;
  color: var(--cc-muted);
  font-size: 12px;
  text-align: end;
  overflow-wrap: anywhere;
}
.control-center-slider[data-orientation='horizontal'] {
  min-width: 0;
  min-height: 26px;
}
.control-center-slider :deep([data-slot='slider-range']) {
  border-radius: inherit;
  background: var(--cc-fill);
}
.control-center-slider :deep([data-slot='slider-thumb']) {
  width: 16px;
  height: 16px;
  border-color: var(--cc-thumb-border);
  background: var(--cc-thumb);
  box-shadow: 0 1px 3px #0005;
}
.control-center-slider :deep([data-slot='slider-thumb']:focus-visible) {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}
.control-center-command {
  min-height: 32px;
  max-width: 100%;
  padding: 4px 7px;
  border-radius: 9px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.control-center-group {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
}
.control-center-groups {
  gap: 2px;
  padding-top: 5px;
  border-top: 1px solid var(--cc-line);
}
.control-center-action,
.control-center-more-trigger {
  display: flex;
  min-height: 38px;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 4px;
  border-radius: 11px;
  font-size: 12px;
  line-height: 1.2;
}
.control-center-group .control-center-action {
  min-width: 0;
}
.control-center-more {
  border-top: 1px solid var(--cc-line);
  padding-top: 8px;
}
.control-center-action svg,
.control-center-more-trigger svg {
  color: var(--cc-accent);
}
.control-center-more-trigger {
  width: 100%;
  justify-content: flex-start;
  padding: 0 10px;
}
.control-center-more-trigger .control-center-chevron {
  margin-inline-start: auto;
}
.control-center-more-content:not([hidden]) {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  padding: 8px 7px 7px;
}
.control-center-more-content .control-center-command {
  min-height: 29px;
  padding-inline: 3px;
  font-size: 11px;
}
.device-control-center button:focus-visible {
  outline: 2px solid var(--cc-accent);
  outline-offset: -2px;
}
.device-control-center button:disabled,
.device-control-center button[aria-disabled='true'] {
  cursor: not-allowed;
  opacity: 0.58;
}
.device-control-center button[aria-busy='true'] {
  opacity: 1;
}
@media (hover: hover) {
  .control-center-tile:not([aria-disabled='true']):hover,
  .control-center-tile-settings:not([aria-disabled='true']):hover,
  .control-center-level-button:not([aria-disabled='true']):hover,
  .control-center-header-button:not(:disabled, [aria-disabled='true']):hover,
  .control-center-command:not([aria-disabled='true']):hover,
  .control-center-group .control-center-action:not(:disabled, [aria-disabled='true']):hover,
  .control-center-more-trigger:hover {
    background: light-dark(color-mix(in srgb, var(--primary) 12%, transparent), #b8d5ff24);
  }
  .control-center-reboot:not([aria-disabled='true']):hover {
    background: color-mix(in srgb, var(--cc-danger) 12%, transparent);
  }
}
@media (max-width: 360px) {
  .control-center-header,
  .control-center-scroll {
    padding-inline: 10px;
  }
  .control-center-tile {
    gap: 4px;
    padding-inline: 4px;
    font-size: 12px;
  }
  .control-center-tile-icon {
    width: 20px;
    height: 20px;
  }
  .control-center-tile-settings {
    width: 24px;
  }
  .control-center-action {
    gap: 3px;
  }
}
</style>
