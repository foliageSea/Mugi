<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { castErrorDetails } from '@/services/castErrors'

const copyStatus = ref('')
const diagnostics = ref<HTMLElement>()
watch(castErrorDetails, () => {
  copyStatus.value = ''
})

async function copyDetails() {
  const report = castErrorDetails.value
  if (!report) return
  try {
    await navigator.clipboard.writeText(report.diagnostics)
    if (castErrorDetails.value === report) copyStatus.value = '已复制'
  } catch {
    if (castErrorDetails.value !== report) return
    const selection = window.getSelection()
    if (selection && diagnostics.value) {
      const range = document.createRange()
      range.selectNodeContents(diagnostics.value)
      selection.removeAllRanges()
      selection.addRange(range)
      copyStatus.value = '无法自动复制，请手动复制已选中的详情。'
    } else copyStatus.value = '无法自动复制，请手动选择详情并复制。'
  }
}

function retryWithoutAudio() {
  const retry = castErrorDetails.value?.retryWithoutAudio
  castErrorDetails.value = undefined
  retry?.()
}
</script>

<template>
  <Dialog
    :open="!!castErrorDetails"
    @update:open="
      (open) => {
        if (!open) castErrorDetails = undefined
      }
    "
  >
    <DialogContent
      v-if="castErrorDetails"
      class="max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto sm:max-w-xl"
    >
      <DialogHeader>
        <DialogTitle>{{ castErrorDetails.title }}</DialogTitle>
        <DialogDescription>{{ castErrorDetails.summary }}</DialogDescription>
      </DialogHeader>
      <pre
        ref="diagnostics"
        aria-label="技术详情"
        tabindex="0"
        class="bg-muted text-muted-foreground max-h-[40dvh] min-w-0 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
        >{{ castErrorDetails.diagnostics }}</pre>
      <DialogFooter>
        <Button variant="outline" @click="copyDetails">复制详情</Button>
        <Button v-if="castErrorDetails.retryWithoutAudio" @click="retryWithoutAudio">
          关闭音频重试
        </Button>
      </DialogFooter>
      <p v-if="copyStatus" role="status" class="text-sm text-muted-foreground">{{ copyStatus }}</p>
    </DialogContent>
  </Dialog>
</template>
