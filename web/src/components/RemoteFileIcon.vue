<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import archiveIcon from '@/assets/files/archive.svg'
import fileIcon from '@/assets/files/file.svg'
import audioIcon from '@/assets/files/audio.svg'
import imageIcon from '@/assets/files/image.svg'
import documentIcon from '@/assets/files/document.svg'
import videoIcon from '@/assets/files/video.svg'
import apkIcon from '@/assets/files/apk.svg'
import folderIcon from '@/assets/remote-folder.svg'
import { remoteFileKind, type RemoteFileKind } from '@/services/files'

const props = defineProps<{ name: string; isDir: boolean; thumbnailUrl?: string }>()
const kind = computed(() => remoteFileKind(props.name, props.isDir))
const icons: Record<RemoteFileKind, string> = {
  folder: folderIcon,
  image: imageIcon,
  video: videoIcon,
  audio: audioIcon,
  archive: archiveIcon,
  apk: apkIcon,
  document: documentIcon,
  file: fileIcon,
}
const thumbFailed = ref(false)
watch(
  () => props.thumbnailUrl,
  () => {
    thumbFailed.value = false
  },
)
const activeSrc = computed(() =>
  props.thumbnailUrl && !thumbFailed.value ? props.thumbnailUrl : icons[kind.value],
)
const isThumb = computed(() => !!props.thumbnailUrl && !thumbFailed.value)
</script>

<template>
  <span
    class="file-kind-icon"
    :data-kind="kind"
    :data-thumbnail="isThumb || undefined"
    aria-hidden="true"
  >
    <img
      :src="activeSrc"
      alt=""
      draggable="false"
      loading="lazy"
      :class="isThumb ? 'h-full w-full rounded-lg object-cover' : undefined"
      @error="isThumb && (thumbFailed = true)"
    />
  </span>
</template>
