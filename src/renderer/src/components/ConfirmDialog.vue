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
      class="border-(--floating-border) bg-(--surface) text-foreground shadow-[var(--floating-highlight),var(--shadow)]"
      @open-auto-focus.prevent="confirmButton?.focus({ preventScroll: true })"
      @escape-key-down="handleEscape"
      @after-leave="emit('after-leave')"
    >
      <AlertDialogHeader>
        <AlertDialogTitle class="text-[15px] font-semibold tracking-[-0.01em]">{{
          title
        }}</AlertDialogTitle>
        <AlertDialogDescription class="text-[13px] leading-relaxed text-(--muted)">{{
          description
        }}</AlertDialogDescription>
      </AlertDialogHeader>
      <div v-if="details" class="update-release-notes">{{ details }}</div>
      <AlertDialogFooter>
        <div
          v-keyboard-click
          class="app-button is-default"
          role="button"
          tabindex="0"
          @click="emit('update:open', false)"
        >
          {{ t('取消') }}
        </div>
        <div
          ref="confirmButton"
          v-keyboard-click
          class="app-button"
          :class="destructive ? 'is-destructive-solid' : 'is-primary'"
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
