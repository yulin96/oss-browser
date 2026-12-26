<script setup lang="ts">
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { ref } from 'vue'
import { t } from '../i18n'

const confirmButton = ref<HTMLElement | null>(null)

function handleEscape(event: KeyboardEvent): void {
  if (event.repeat || event.isComposing || event.keyCode === 229) event.preventDefault()
}

defineProps<{
  open: boolean
  title: string
  description: string
  details?: string
  confirmLabel: string
  destructive?: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: []
  'after-leave': []
}>()
</script>

<template>
  <AlertDialog :open="open" @update:open="emit('update:open', $event)">
    <AlertDialogContent
      class="border-(--border) bg-(--surface) text-foreground"
      @open-auto-focus.prevent="confirmButton?.focus({ preventScroll: true })"
      @escape-key-down="handleEscape"
      @after-leave="emit('after-leave')"
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{{ title }}</AlertDialogTitle>
        <AlertDialogDescription>{{ description }}</AlertDialogDescription>
      </AlertDialogHeader>
      <div v-if="details" class="update-release-notes">{{ details }}</div>
      <AlertDialogFooter>
        <div
          v-keyboard-click
          class="inline-flex h-9 items-center justify-center rounded-md border border-(--border) px-4 text-sm font-medium hover:bg-background"
          role="button"
          tabindex="0"
          @click="emit('update:open', false)"
        >
          {{ t('取消') }}
        </div>
        <div
          ref="confirmButton"
          v-keyboard-click
          :class="`inline-flex h-9 items-center justify-center rounded-md px-4 text-sm font-medium ${
            destructive
              ? 'bg-destructive text-white hover:opacity-90'
              : 'bg-(--primary) text-white hover:opacity-90'
          }`"
          role="button"
          tabindex="0"
          @click="emit('confirm')"
        >
          {{ confirmLabel }}
        </div>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
