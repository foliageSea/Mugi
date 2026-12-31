<script setup lang="ts">
import { useId } from 'vue'
import launcher from '@/assets/dock/launcher.svg'
import mirror from '@/assets/dock/mirror.svg'
import files from '@/assets/dock/files.svg'
import installer from '@/assets/dock/installer.svg'
import performance from '@/assets/dock/performance.svg'
import terminal from '@/assets/dock/terminal.svg'
import apps from '@/assets/dock/apps.svg'
import logcat from '@/assets/dock/logcat.svg'

const icons = { launcher, mirror, files, installer, performance, terminal, apps, logcat }
defineProps<{ name: keyof typeof icons | 'device' | 'inspector' | 'profiler' }>()

const deviceGradient = `dock-device-${useId()}`
const inspectorGradient = `dock-inspector-${useId()}`
const profilerGradient = `dock-profiler-${useId()}`
</script>

<template>
  <svg
    v-if="name === 'device'"
    class="dock-art dock-device-art"
    viewBox="4 4 56 56"
    fill="none"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient :id="deviceGradient" x2="0" y2="1">
        <stop stop-color="var(--device-tile-top)" />
        <stop offset="1" stop-color="var(--device-tile-bottom)" />
      </linearGradient>
    </defs>
    <rect x="4" y="4" width="56" height="56" rx="14" :fill="`url(#${deviceGradient})`" />
    <rect x="14" y="11" width="26" height="42" rx="7" fill="var(--device-body)" />
    <rect x="18" y="15" width="18" height="30" rx="4" fill="var(--device-screen)" />
    <rect x="24" y="47.5" width="6" height="2" rx="1" fill="var(--device-detail)" />
    <circle cx="43" cy="41" r="10.5" fill="var(--device-body)" />
    <circle cx="43" cy="41" r="8.5" fill="var(--device-badge)" />
    <circle cx="43" cy="36.8" r="1.45" fill="var(--device-badge-ink)" />
    <path
      d="M43 40.3v5"
      stroke="var(--device-badge-ink)"
      stroke-width="2.6"
      stroke-linecap="round"
    />
  </svg>
  <svg
    v-else-if="name === 'inspector'"
    class="dock-art"
    viewBox="4 4 56 56"
    fill="none"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient :id="inspectorGradient" x2="0" y2="1">
        <stop stop-color="#38bdf8" />
        <stop offset="1" stop-color="#4f46e5" />
      </linearGradient>
    </defs>
    <rect x="4" y="4" width="56" height="56" rx="14" :fill="`url(#${inspectorGradient})`" />
    <rect
      x="14"
      y="14"
      width="36"
      height="36"
      rx="7"
      stroke="#ffffff"
      stroke-width="2.6"
      stroke-dasharray="5 3.5"
      opacity="0.9"
    />
    <rect x="21" y="21" width="14" height="10" rx="2.5" fill="#ffffff" opacity="0.95" />
    <rect x="21" y="34" width="22" height="9" rx="2.5" fill="#e0f2fe" opacity="0.88" />
    <circle cx="41" cy="26" r="4" fill="#fde047" />
  </svg>
  <svg
    v-else-if="name === 'profiler'"
    class="dock-art"
    viewBox="4 4 56 56"
    fill="none"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient :id="profilerGradient" x2="0" y2="1">
        <stop stop-color="#34d399" />
        <stop offset="1" stop-color="#0f766e" />
      </linearGradient>
    </defs>
    <rect x="4" y="4" width="56" height="56" rx="14" :fill="`url(#${profilerGradient})`" />
    <rect x="14" y="33" width="7" height="15" rx="2.5" fill="#ecfdf5" opacity="0.85" />
    <rect x="24" y="24" width="7" height="24" rx="2.5" fill="#ffffff" opacity="0.95" />
    <rect x="34" y="17" width="7" height="31" rx="2.5" fill="#a7f3d0" />
    <rect x="44" y="28" width="7" height="20" rx="2.5" fill="#ffffff" opacity="0.9" />
  </svg>
  <img v-else class="dock-art" :src="icons[name]" alt="" aria-hidden="true" draggable="false" />
</template>

<style scoped>
.dock-device-art {
  --device-tile-top: #7198df;
  --device-tile-bottom: #34539c;
  --device-body: #1c3264;
  --device-screen: #dcecff;
  --device-detail: #7ca7ea;
  --device-badge: #f2f8ff;
  --device-badge-ink: #294b8f;
}

:global(:root.light .dock-device-art) {
  --device-tile-top: #7fa8ee;
  --device-tile-bottom: #3f63b8;
  --device-body: #223e7d;
  --device-screen: #e8f3ff;
  --device-detail: #8cb6f5;
  --device-badge: #ffffff;
  --device-badge-ink: #2d54a3;
}
</style>
