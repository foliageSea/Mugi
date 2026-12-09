<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{ iconUrl?: string }>()
const failedUrl = ref<string>()
const loadedUrl = ref<string>()
const hasImage = computed(
  () => !!props.iconUrl && loadedUrl.value === props.iconUrl && failedUrl.value !== props.iconUrl,
)
function imageSource(event: Event) {
  return (event.currentTarget as HTMLImageElement).getAttribute('src') || undefined
}
</script>
<template>
  <span class="app-art" aria-hidden="true">
    <img
      v-if="iconUrl && failedUrl !== iconUrl"
      :key="iconUrl"
      :src="iconUrl"
      class="android-app-icon"
      :class="{ 'is-loaded': hasImage }"
      alt=""
      loading="lazy"
      decoding="async"
      @load="loadedUrl = imageSource($event)"
      @error="failedUrl = imageSource($event)"
    />
    <span v-if="!hasImage" class="generic-art">
      <svg class="android-app-placeholder" viewBox="0 0 24 24" fill="currentColor">
        <path
          fill-rule="evenodd"
          d="M2 18a10 10 0 0 1 20 0ZM8.8 14.2a1 1 0 1 0-2 0 1 1 0 1 0 2 0Zm8.4 0a1 1 0 1 0-2 0 1 1 0 1 0 2 0Z"
        />
        <path
          d="m6.8 9.6-2-3.4m12.4 3.4 2-3.4"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
        />
      </svg>
    </span>
  </span>
</template>
