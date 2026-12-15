<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { BatteryMedium, Check, ChevronDown, Copy, Cpu, HardDrive, RefreshCw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import DockIcon from './DockIcon.vue'
import WindowFrame from './WindowFrame.vue'
import { errorText } from '@/services/api'
import { formatBytes } from '@/services/files'
import { operate, parseDeviceInfo, type DeviceDetails } from '@/services/workbench'

const props = defineProps<{ serial: string; deviceName: string }>()
const emit = defineEmits<{ close: [] }>()

const details = shallowRef<DeviceDetails>()
const request = shallowRef<AbortController>()
const loading = computed(() => !!request.value)
const infoError = ref('')
const copiedSerial = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | undefined

const properties = computed(() => details.value?.properties ?? {})
const model = computed(() => properties.value['ro.product.model'] || props.deviceName)
const release = computed(() => properties.value['ro.build.version.release'])
const sdk = computed(() => properties.value['ro.build.version.sdk'])
const storage = computed(() => details.value?.storage ?? [])
const primaryStorage = computed(
  () => storage.value.find((disk) => disk.path === '/data') ?? storage.value[0],
)
const battery = computed(() => details.value?.battery)
const storageAvailability = computed(() => {
  const disk = primaryStorage.value
  return disk && disk.total > 0 ? (disk.available / disk.total) * 100 : null
})
const batteryTone = computed(() => {
  const percent = battery.value?.percent
  if (percent == null) return 'normal'
  if (percent <= 15) return 'critical'
  if (percent <= 30) return 'low'
  return 'normal'
})

function gaugeWidth(value: number) {
  return Math.min(100, Math.max(0, value)) + '%'
}

function diskUsedPercent(disk: { total: number; used: number }) {
  return disk.total > 0 ? Math.min(100, Math.max(0, Math.round((disk.used / disk.total) * 100))) : 0
}

async function copySerial() {
  if (!props.serial || !navigator.clipboard?.writeText) return
  try {
    await navigator.clipboard.writeText(props.serial)
    copiedSerial.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedSerial.value = false
    }, 1800)
  } catch {
    copiedSerial.value = false
  }
}

interface DetailRow {
  label: string
  value: string
  mono?: boolean
}

const versionRows = computed<DetailRow[]>(() => {
  const p = properties.value
  return [
    {
      label: '品牌 / 代号',
      value: [p['ro.product.brand'], p['ro.product.device']].filter(Boolean).join(' / '),
    },
    { label: '系统版本', value: p['ro.build.display.id'] ?? '', mono: true },
    { label: '安全补丁', value: p['ro.build.version.security_patch'] ?? '', mono: true },
    { label: 'CPU 架构', value: p['ro.product.cpu.abilist'] ?? '', mono: true },
    {
      label: 'Bootloader 锁定',
      value:
        p['ro.boot.flash.locked'] === '1' ? '是' : p['ro.boot.flash.locked'] === '0' ? '否' : '',
    },
  ]
})

const statusRows = computed<DetailRow[]>(() => {
  const uptime = details.value?.uptime
  const power = battery.value?.power
  return [
    { label: '屏幕', value: details.value?.display ?? '' },
    {
      label: '运行时间',
      value:
        uptime == null
          ? ''
          : `${Math.floor(uptime / 3600)} 小时 ${Math.floor((uptime % 3600) / 60)} 分钟`,
    },
    { label: '网络地址', value: details.value?.network ?? '', mono: true },
    { label: '前台应用', value: details.value?.foreground ?? '', mono: true },
    { label: 'ADB 身份 / SELinux', value: details.value?.security ?? '', mono: true },
    {
      label: '电池状态',
      value: [battery.value?.status, power === '—' ? '' : power].filter(Boolean).join(' · '),
    },
  ]
})

async function refresh() {
  const serial = props.serial
  if (loading.value || !serial) return
  const controller = new AbortController()
  request.value = controller
  try {
    const output = await operate(serial, 'device-info', '', controller.signal)
    if (controller.signal.aborted || serial !== props.serial) return
    // The parser tolerates individual unavailable fields, but don't replace a good snapshot with an incomplete response.
    if (!/^__PROPERTIES__\r?$/m.test(output) || !/^__END__\r?$/m.test(output)) {
      throw new Error('设备返回的信息不完整')
    }
    details.value = parseDeviceInfo(output)
    infoError.value = ''
  } catch (cause) {
    if (!controller.signal.aborted && serial === props.serial) infoError.value = errorText(cause)
  } finally {
    if (request.value === controller) request.value = undefined
  }
}

function cancelRefresh() {
  request.value?.abort()
  request.value = undefined
}

watch(
  () => props.serial,
  () => {
    cancelRefresh()
    details.value = undefined
    infoError.value = ''
    copiedSerial.value = false
    void refresh()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  cancelRefresh()
  clearTimeout(copyTimer)
})
</script>

<template>
  <WindowFrame
    id="device-tools"
    title="关于设备"
    :geometry="{
      size: { width: 700, height: 580 },
      minSize: { width: 420, height: 400 },
      titlebarHeight: 44,
      mobileFullscreen: true,
    }"
    @close="emit('close')"
  >
    <div class="device-about-scroll">
      <div class="device-about-content">
        <header class="device-about-hero">
          <DockIcon name="device" class="device-about-emblem" />
          <div class="device-about-identity">
            <h2>{{ model }}</h2>
            <div v-if="serial" class="device-about-serial">
              <span>序列号</span>
              <code>{{ serial }}</code>
              <button
                type="button"
                class="device-about-copy"
                :aria-label="copiedSerial ? '已复制序列号' : '复制序列号'"
                @click="copySerial"
              >
                <Check v-if="copiedSerial" aria-hidden="true" class="device-about-copy-done" />
                <Copy v-else aria-hidden="true" />
              </button>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="device-about-refresh"
            :disabled="loading || !serial"
            @click="refresh"
          >
            <RefreshCw aria-hidden="true" :class="{ 'motion-safe:animate-spin': loading }" />
            刷新信息
          </Button>
        </header>

        <div v-if="infoError" class="device-about-feedback">
          <p role="alert">{{ infoError }}</p>
          <Button type="button" variant="outline" size="sm" :disabled="loading" @click="refresh">
            重试
          </Button>
        </div>

        <p role="status" class="device-about-loading" :class="{ 'sr-only': !!details || !loading }">
          {{ loading ? '正在读取设备信息…' : '' }}
        </p>

        <div v-if="details" class="device-about-body" :aria-busy="loading">
          <dl class="device-about-specs">
            <div class="device-about-spec">
              <dt>
                <Cpu aria-hidden="true" />
                <span>系统</span>
              </dt>
              <dd>
                <strong>Android {{ release || '—' }}</strong>
                <span class="device-about-note">API {{ sdk || '—' }}</span>
              </dd>
            </div>

            <div class="device-about-spec">
              <dt>
                <HardDrive aria-hidden="true" />
                <span>存储</span>
                <code v-if="primaryStorage" :title="primaryStorage.path">
                  {{ primaryStorage.path }}
                </code>
              </dt>
              <dd v-if="primaryStorage">
                <span class="device-about-metric">
                  <strong>{{ formatBytes(primaryStorage.available) }}</strong>
                  <span class="device-about-note">可用</span>
                </span>
                <div class="device-about-spec-sub">
                  <span class="device-about-note device-about-metric">
                    <span>总容量</span>
                    <span>{{ formatBytes(primaryStorage.total) }}</span>
                  </span>
                  <span
                    v-if="storageAvailability != null"
                    class="device-about-gauge"
                    aria-hidden="true"
                  >
                    <span :style="{ width: gaugeWidth(storageAvailability) }"></span>
                  </span>
                </div>
              </dd>
              <dd v-else><strong>—</strong></dd>
            </div>

            <div class="device-about-spec device-about-spec-battery" :data-tone="batteryTone">
              <dt>
                <BatteryMedium aria-hidden="true" />
                <span>电池</span>
              </dt>
              <dd>
                <strong>{{ battery?.percent == null ? '—' : battery.percent + '%' }}</strong>
                <div class="device-about-spec-sub">
                  <span class="device-about-note device-about-metric">
                    <span>温度</span>
                    <span>
                      {{ battery?.temperature == null ? '—' : battery.temperature + ' °C' }}
                    </span>
                  </span>
                  <span
                    v-if="battery?.percent != null"
                    class="device-about-gauge"
                    aria-hidden="true"
                  >
                    <span :style="{ width: gaugeWidth(battery.percent) }"></span>
                  </span>
                </div>
              </dd>
            </div>
          </dl>

          <div class="device-about-sections">
            <details class="device-about-section">
              <summary>
                <span>版本信息</span>
                <ChevronDown aria-hidden="true" class="device-about-chevron" />
              </summary>
              <dl class="device-about-details">
                <div v-for="row in versionRows" :key="row.label">
                  <dt>{{ row.label }}</dt>
                  <dd :class="{ 'device-about-mono': row.mono }">{{ row.value || '—' }}</dd>
                </div>
              </dl>
            </details>

            <details class="device-about-section">
              <summary>
                <span>状态信息</span>
                <ChevronDown aria-hidden="true" class="device-about-chevron" />
              </summary>
              <dl class="device-about-details">
                <div v-for="row in statusRows" :key="row.label">
                  <dt>{{ row.label }}</dt>
                  <dd :class="{ 'device-about-mono': row.mono }">{{ row.value || '—' }}</dd>
                </div>
              </dl>
              <div class="device-about-mounts">
                <h3>存储分区</h3>
                <ul v-if="storage.length">
                  <li v-for="(disk, index) in storage" :key="index">
                    <div class="device-about-mount-head">
                      <code>{{ disk.path }}</code>
                      <span class="device-about-mount-pct">{{ diskUsedPercent(disk) }}%</span>
                    </div>
                    <span class="device-about-mount-bar" aria-hidden="true">
                      <span :style="{ width: gaugeWidth(diskUsedPercent(disk)) }"></span>
                    </span>
                    <div class="device-about-mount-values">
                      <span>总容量 {{ formatBytes(disk.total) }}</span>
                      <span>已用 {{ formatBytes(disk.used) }}</span>
                      <span>可用 {{ formatBytes(disk.available) }}</span>
                    </div>
                  </li>
                </ul>
                <p v-else>—</p>
              </div>
            </details>
          </div>
        </div>
      </div>
    </div>
  </WindowFrame>
</template>

<style scoped>
.device-about-scroll {
  container: device-about / inline-size;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable both-edges;
  color: var(--foreground);
}

.device-about-content {
  --about-gutter: clamp(16px, 4cqi, 28px);
  max-width: 740px;
  margin-inline: auto;
  padding: var(--about-gutter) var(--about-gutter) clamp(24px, 5cqi, 36px);
  overflow-wrap: anywhere;
}

/* Flat header on window canvas */
.device-about-hero {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px 16px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border);
}

.device-about-emblem {
  display: block;
  width: clamp(44px, 8cqi, 52px);
  height: auto;
}

.device-about-identity {
  min-width: 0;
  display: grid;
  gap: 4px;
}

.device-about-identity h2 {
  font-size: clamp(20px, 3.6cqi, 24px);
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.2;
}

.device-about-serial {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--muted-foreground);
  font-size: 12px;
}

.device-about-serial code {
  color: var(--foreground);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}

.device-about-copy {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-sm);
  color: var(--muted-foreground);
  transition:
    color 120ms ease,
    background-color 120ms ease;
}

.device-about-copy:hover {
  background: var(--muted);
  color: var(--foreground);
}

.device-about-copy svg {
  width: 13px;
  height: 13px;
}

.device-about-copy-done {
  color: var(--success);
}

.device-about-refresh {
  min-height: 32px;
  justify-self: end;
  color: var(--muted-foreground);
}

.device-about-refresh:hover {
  color: var(--foreground);
}

/* Feedback & loading */
.device-about-feedback {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-top: 16px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--destructive) 35%, transparent);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--destructive) 7%, transparent);
  color: var(--destructive);
}

.device-about-feedback p {
  flex: 1 0 min(100%, 9rem);
  min-width: 0;
  max-height: 5lh;
  overflow: auto;
  font-size: 13px;
  white-space: pre-wrap;
}

.device-about-loading {
  margin-top: 16px;
  color: var(--muted-foreground);
  font-size: 13px;
}

/* Main stack */
.device-about-body {
  display: grid;
  gap: 20px;
  margin-top: 18px;
}

/* Flat 3-column spec tiles */
.device-about-specs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.device-about-spec {
  --gauge-fill: var(--primary);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid light-dark(var(--border), rgb(255 255 255 / 10%));
  border-radius: var(--radius-md);
  background-color: light-dark(var(--card), rgb(255 255 255 / 4%));
  color: var(--card-foreground);
}

.device-about-spec-battery {
  --gauge-fill: var(--success);
}

.device-about-spec-battery[data-tone='low'] {
  --gauge-fill: var(--warning);
}

.device-about-spec-battery[data-tone='critical'] {
  --gauge-fill: var(--destructive);
}

.device-about-spec dt {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 20px;
  color: var(--muted-foreground);
  font-size: 12.5px;
  font-weight: 500;
}

.device-about-spec dt > span {
  flex: none;
  white-space: nowrap;
}

.device-about-spec dt svg {
  width: 15px;
  height: 15px;
  flex: none;
  color: var(--muted-foreground);
}

.device-about-spec dt code {
  margin-inline-start: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted-foreground);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
}

.device-about-spec dd {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}

.device-about-spec strong {
  font-size: clamp(19px, 3cqi, 22px);
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.25;
  white-space: nowrap;
}

.device-about-spec-sub {
  display: grid;
  gap: 10px;
}

.device-about-metric {
  display: flex;
  flex-wrap: nowrap;
  align-items: baseline;
  gap: 0 6px;
  min-width: 0;
  white-space: nowrap;
}

.device-about-note {
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.4;
  white-space: nowrap;
}

.device-about-gauge {
  display: block;
  height: 3px;
  overflow: hidden;
  border-radius: 2px;
  background: light-dark(var(--muted), rgb(255 255 255 / 10%));
}

.device-about-gauge > span {
  display: block;
  height: 100%;
  background: var(--gauge-fill);
}

/* Flat hairline accordion sections */
.device-about-sections {
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}

.device-about-section + .device-about-section {
  border-top: 1px solid var(--border);
}

.device-about-section summary {
  display: flex;
  min-height: 46px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-inline: 2px;
  list-style: none;
  cursor: pointer;
  font-size: 13.5px;
  font-weight: 600;
}

.device-about-section summary::-webkit-details-marker {
  display: none;
}

.device-about-section summary:hover {
  color: var(--primary);
}

.device-about-section summary:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
  border-radius: var(--radius-sm);
}

.device-about-chevron {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--muted-foreground);
  transition: transform 160ms ease;
}

.device-about-section[open] .device-about-chevron {
  transform: rotate(180deg);
}

.device-about-details,
.device-about-mounts {
  padding-inline: 2px;
  font-size: 13px;
}

.device-about-details {
  padding-bottom: 6px;
}

.device-about-details > div {
  display: grid;
  grid-template-columns: minmax(110px, auto) minmax(0, 1fr);
  align-items: baseline;
  gap: 6px 16px;
  padding-block: 9px;
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}

.device-about-details dt {
  color: var(--muted-foreground);
  font-size: 12.5px;
}

.device-about-details dd {
  text-align: right;
  white-space: pre-wrap;
  user-select: text;
  font-variant-numeric: tabular-nums;
}

.device-about-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}

/* Flat storage partition rows */
.device-about-mounts {
  padding: 12px 0 14px;
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}

.device-about-mounts h3 {
  margin-bottom: 8px;
  color: var(--muted-foreground);
  font-size: 12px;
  font-weight: 550;
}

.device-about-mounts ul {
  display: grid;
}

.device-about-mounts li {
  display: grid;
  gap: 5px;
  padding-block: 8px;
}

.device-about-mounts li + li {
  border-top: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
}

.device-about-mount-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.device-about-mount-head code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}

.device-about-mount-pct {
  color: var(--muted-foreground);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.device-about-mount-bar {
  display: block;
  height: 3px;
  overflow: hidden;
  border-radius: 2px;
  background: light-dark(var(--muted), rgb(255 255 255 / 10%));
}

.device-about-mount-bar > span {
  display: block;
  height: 100%;
  background: var(--primary);
}

.device-about-mount-values,
.device-about-mounts p {
  color: var(--muted-foreground);
}

.device-about-mount-values {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

/* Narrow / mobile layout */
@container device-about (width < 530px) {
  .device-about-hero {
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
  }

  .device-about-refresh {
    grid-column: 1 / -1;
    justify-self: start;
    padding-inline: 8px;
    margin-inline-start: -8px;
  }

  .device-about-specs {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .device-about-spec {
    gap: 8px;
    padding: 12px 14px;
  }

  .device-about-details > div {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }

  .device-about-details dd {
    text-align: left;
  }
}
</style>
