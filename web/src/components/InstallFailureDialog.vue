<script setup lang="ts">
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { InstallFailure } from '@/services/files'

const open = defineModel<boolean>('open', { required: true })
defineProps<{ failures: InstallFailure[]; portalTo?: HTMLElement }>()
const emit = defineEmits<{ closeAutoFocus: [event: Event] }>()
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="min-w-0"
      :portal-to="portalTo"
      :show-close-button="false"
      @pointer-down-outside.prevent
      @close-auto-focus="emit('closeAutoFocus', $event)"
    >
      <DialogHeader>
        <DialogTitle>安装失败</DialogTitle>
        <DialogDescription v-if="failures.length > 1">
          {{ failures.length }} 个 APK 未能安装。
        </DialogDescription>
        <template v-else-if="failures[0]">
          <p v-if="failures[0].name" class="text-sm font-medium [overflow-wrap:anywhere]">
            {{ failures[0].name }}
          </p>
          <DialogDescription>{{ failures[0].summary }}</DialogDescription>
        </template>
      </DialogHeader>
      <div class="min-w-0 space-y-3">
        <div v-for="(failure, index) in failures" :key="index" class="min-w-0 space-y-1 text-sm">
          <template v-if="failures.length > 1">
            <p class="font-medium [overflow-wrap:anywhere]">{{ failure.name }}</p>
            <p class="text-muted-foreground">{{ failure.summary }}</p>
          </template>
          <details v-if="failure.details" class="min-w-0">
            <summary class="cursor-pointer">技术详情</summary>
            <pre
              class="bg-muted text-muted-foreground mt-2 max-h-48 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
              >{{ failure.details }}</pre>
          </details>
        </div>
      </div>
      <DialogFooter>
        <DialogClose as-child><Button>确定</Button></DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
