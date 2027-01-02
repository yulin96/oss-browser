<script setup lang="ts">
import { bucket as bucketIcon } from '@lucide/lab'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Home,
  HousePlus,
  Icon as LucideIcon,
  RefreshCw,
  Star
} from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { AppController } from '../composables/useAppController'
import { t } from '../i18n'
import AppTooltip from './AppTooltip.vue'
import BucketStorageStat from './BucketStorageStat.vue'

const props = defineProps<{ controller: AppController }>()
const {
  currentBucket,
  prefix,
  addressInput,
  navigationHistory,
  navigationIndex,
  visit,
  goToAddress,
  goBack,
  goForward,
  goUp,
  goBucketHome,
  goHome,
  toggleFavorite,
  isCurrentFavorite,
  setCurrentAsHome,
  isCurrentHome,
  loadObjects
} = props.controller

const editingAddress = ref(false)
const addressField = ref<HTMLInputElement | null>(null)

interface BreadcrumbSegment {
  label: string
  prefix: string
  collapsed?: boolean
}

const breadcrumbSegments = computed<BreadcrumbSegment[]>(() => {
  const bucket = currentBucket.value
  if (!bucket) return []
  const parts = prefix.value.split('/').filter(Boolean)
  const segments: BreadcrumbSegment[] = [{ label: bucket.name, prefix: '' }]
  let acc = ''
  for (const part of parts) {
    acc += `${part}/`
    segments.push({ label: part, prefix: acc })
  }
  if (segments.length <= 4) return segments
  return [
    segments[0],
    { label: '…', prefix: segments[segments.length - 3].prefix, collapsed: true },
    ...segments.slice(-2)
  ]
})

function startAddressEdit(selectText = false): void {
  editingAddress.value = true
  void nextTick(() => {
    const input = addressField.value
    if (!input) return
    if (document.activeElement !== input) input.focus()
    if (selectText) input.select()
  })
}

function submitAddress(): void {
  void goToAddress()
  editingAddress.value = false
  addressField.value?.blur()
}

function cancelAddressEdit(): void {
  if (currentBucket.value) {
    addressInput.value = `oss://${currentBucket.value.name}/${prefix.value}`
  }
  editingAddress.value = false
  addressField.value?.blur()
}

function jumpToBreadcrumb(segment: BreadcrumbSegment): void {
  if (!currentBucket.value) return
  void visit(currentBucket.value, segment.prefix)
}

function handleFocusAddressShortcut(): void {
  startAddressEdit(true)
}

onMounted(() => {
  window.addEventListener('oss-browser:focus-address', handleFocusAddressShortcut)
})

onBeforeUnmount(() => {
  window.removeEventListener('oss-browser:focus-address', handleFocusAddressShortcut)
})
</script>

<template>
  <div class="quick-nav">
    <AppTooltip :label="t('后退')" side="top">
      <div
        v-keyboard-click
        class="nav-icon"
        role="button"
        tabindex="0"
        :aria-label="t('后退')"
        :class="{ disabled: navigationIndex <= 0 }"
        :aria-disabled="navigationIndex <= 0"
        @click="goBack"
      >
        <ArrowLeft :size="18" />
      </div>
    </AppTooltip>
    <AppTooltip :label="t('前进')" side="top">
      <div
        v-keyboard-click
        class="nav-icon"
        role="button"
        tabindex="0"
        :aria-label="t('前进')"
        :class="{ disabled: navigationIndex >= navigationHistory.length - 1 }"
        :aria-disabled="navigationIndex >= navigationHistory.length - 1"
        @click="goForward"
      >
        <ArrowRight :size="18" />
      </div>
    </AppTooltip>
    <AppTooltip :label="t('上一级')" side="top">
      <div
        v-keyboard-click
        class="nav-icon"
        role="button"
        tabindex="0"
        :aria-label="t('上一级')"
        @click="goUp"
      >
        <ArrowUp :size="18" />
      </div>
    </AppTooltip>
    <AppTooltip :label="t('刷新')" side="top">
      <div
        v-keyboard-click
        class="nav-icon"
        role="button"
        tabindex="0"
        :aria-label="t('刷新')"
        @click="loadObjects()"
      >
        <RefreshCw :size="18" />
      </div>
    </AppTooltip>
    <AppTooltip :label="t('Bucket 首页')" side="top">
      <div
        v-keyboard-click
        class="nav-icon"
        role="button"
        tabindex="0"
        :aria-label="t('Bucket 首页')"
        @click="goBucketHome"
      >
        <LucideIcon name="bucket" :icon-node="bucketIcon" :size="18" />
      </div>
    </AppTooltip>
    <AppTooltip :label="t('首页')" side="top">
      <div
        v-keyboard-click
        class="nav-icon"
        role="button"
        tabindex="0"
        :aria-label="t('首页')"
        @click="goHome"
      >
        <Home :size="18" />
      </div>
    </AppTooltip>
    <div class="address-wrap" :class="{ 'is-editing': editingAddress }">
      <div class="address-input-zone">
        <div
          v-if="!editingAddress && currentBucket"
          class="address-breadcrumbs"
          @click.self="startAddressEdit(true)"
          @dblclick="startAddressEdit(true)"
        >
          <span class="address-scheme" @click="startAddressEdit(true)">oss://</span>
          <template v-for="(seg, idx) in breadcrumbSegments" :key="`${idx}-${seg.prefix}`">
            <ChevronRight v-if="idx > 0" :size="13" class="address-crumb-sep" />
            <div
              v-keyboard-click
              class="address-crumb"
              :class="{
                'is-current': idx === breadcrumbSegments.length - 1,
                'is-collapsed': seg.collapsed
              }"
              role="button"
              tabindex="0"
              :title="seg.collapsed ? seg.prefix : seg.label"
              @click.stop="jumpToBreadcrumb(seg)"
            >
              {{ seg.label }}
            </div>
          </template>
        </div>
        <input
          ref="addressField"
          v-model="addressInput"
          class="address-raw-input"
          :class="{ 'is-hidden': !editingAddress }"
          spellcheck="false"
          @focus="editingAddress = true"
          @blur="editingAddress = false"
          @keydown.enter="submitAddress"
          @keydown.escape.stop="cancelAddressEdit"
        />
      </div>
      <div v-if="currentBucket?.region" class="address-region">
        {{ currentBucket.region }}
      </div>
      <BucketStorageStat :controller="controller" />
    </div>
    <AppTooltip :label="t('收藏当前目录')" side="top">
      <div
        v-keyboard-click
        class="nav-icon favorite-nav"
        role="button"
        tabindex="0"
        :aria-label="t('收藏当前目录')"
        :class="{ active: isCurrentFavorite() }"
        @click="toggleFavorite"
      >
        <Star :size="18" />
      </div>
    </AppTooltip>
    <AppTooltip :label="t(isCurrentHome() ? '取消首页' : '设为首页')" side="top">
      <div
        v-keyboard-click
        class="nav-icon home-nav"
        role="button"
        tabindex="0"
        :aria-label="t(isCurrentHome() ? '取消首页' : '设为首页')"
        :class="{ active: isCurrentHome() }"
        @click="setCurrentAsHome"
      >
        <HousePlus :size="18" />
      </div>
    </AppTooltip>
  </div>
</template>
