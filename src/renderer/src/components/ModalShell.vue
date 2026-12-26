<script setup lang="ts">
import { X } from '@lucide/vue'
import { FocusScope } from 'reka-ui'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'
import AppTooltip from './AppTooltip.vue'

const props = defineProps<{ title: string; width?: string; size?: 'default' | 'large' }>()
const emit = defineEmits<{ close: [] }>()

const modalMask = ref<HTMLElement | null>(null)

function focusOnOpen(event: Event): void {
  const card = event.currentTarget as HTMLElement
  // The first tabbable child is the close button, which opens its tooltip on focus.
  const field =
    props.size !== 'large' &&
    card.querySelector<HTMLElement>(
      'input:not([type="hidden"], [type="checkbox"], [type="radio"], :disabled, [readonly]), textarea:not(:disabled, [readonly])'
    )
  const target = field || card
  target.focus({ preventScroll: true })
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown, true)
})

function handleClose(): void {
  emit('close')
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' && event.key !== 'Enter') return
  if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (document.querySelector('[data-slot="alert-dialog-content"]')) return

  const openModals = document.querySelectorAll<HTMLElement>('.modal-mask')
  if (openModals.item(openModals.length - 1) !== modalMask.value) return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    handleClose()
    return
  }

  // Buttons, selectors, multiline editors and other controls own their Enter key.
  const target = event.target
  if (!(target instanceof HTMLElement) || !modalMask.value?.contains(target)) return
  const singleLine =
    target instanceof HTMLInputElement && ['text', 'number', 'password'].includes(target.type)
  if (!singleLine && !target.classList.contains('modal-card')) return
  const action = modalMask.value.querySelector<HTMLElement>('[aria-keyshortcuts="Enter"]')
  if (!action || action.getAttribute('aria-disabled') === 'true') return
  event.preventDefault()
  event.stopImmediatePropagation()
  action.click()
}
</script>

<template>
  <div ref="modalMask" class="modal-mask" @mousedown.self="handleClose">
    <FocusScope as-child loop trapped @mount-auto-focus.prevent="focusOnOpen">
      <div
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        class="modal-card"
        :class="{ 'is-large': size === 'large' }"
        :style="size === 'large' ? undefined : { width: width || '480px' }"
      >
        <div class="modal-head">
          <div class="modal-title">{{ title }}</div>
          <AppTooltip :label="t('关闭')">
            <div
              v-keyboard-click
              class="icon-button"
              role="button"
              tabindex="0"
              :aria-label="t('关闭')"
              aria-keyshortcuts="Escape"
              @click="handleClose"
            >
              <X :size="18" />
            </div>
          </AppTooltip>
        </div>
        <div class="modal-body"><slot /></div>
        <div v-if="$slots.footer" class="modal-footer"><slot name="footer" /></div>
      </div>
    </FocusScope>
  </div>
</template>
