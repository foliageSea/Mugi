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
defineProps<{ name: keyof typeof icons | 'device' }>()

const deviceGradient = `dock-device-${useId()}`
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
