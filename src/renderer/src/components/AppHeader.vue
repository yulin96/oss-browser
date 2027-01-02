<script setup lang="ts">
import {
  ChevronDown,
  CloudCog,
  Globe2,
  ListTodo,
  LogOut,
  Settings,
  StarCheck,
  UserRound
} from '@lucide/vue'

import type { UpdateStatus } from '../../../shared/types'
import appIcon from '../assets/icon.png'
import { localeLabel, localeOptions, t } from '../i18n'
import WindowControls from './WindowControls.vue'

const platform = window.ossBrowser.system.platform

defineProps<{
  appVersion: string
  locale: string
  accountLabel: string
  transferCount: number
  transfersOpen?: boolean
  updateStatus: UpdateStatus
}>()

const emit = defineEmits<{
  localeChange: [locale: string]
  favorites: []
  cacheRefresh: []
  transfers: []
  settings: []
  releaseNotes: []
  logout: []
}>()

function changeLocale(event: Event): void {
  emit('localeChange', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <header data-tauri-drag-region class="topbar" :class="`is-${platform}`">
    <div data-tauri-drag-region class="top-brand">
      <div data-tauri-drag-region class="small-mark">
        <img data-tauri-drag-region draggable="false" :src="appIcon" alt="" />
      </div>
      <strong data-tauri-drag-region>OSS Browser</strong>
      <div
        v-if="appVersion"
        class="app-version"
        :class="{
          'has-update': ['available', 'downloading', 'downloaded'].includes(updateStatus)
        }"
        :title="
          ['available', 'downloading', 'downloaded'].includes(updateStatus)
            ? `${t('发现新版本')} · ${t('更新日志')}`
            : t('更新日志')
        "
        role="button"
        tabindex="0"
        @click="emit('releaseNotes')"
        @keydown.enter="emit('releaseNotes')"
        @keydown.space.prevent="emit('releaseNotes')"
      >
        v{{ appVersion }}
        <i
          v-if="['available', 'downloading', 'downloaded'].includes(updateStatus)"
          :key="updateStatus"
          class="t-badge"
          data-open="true"
          aria-hidden="true"
        >
          <span class="t-badge-dot"></span>
        </i>
      </div>
    </div>
    <div class="top-actions">
      <div class="language-picker top-language">
        <Globe2 :size="15" />
        <span>{{ localeLabel(locale, true) }}</span>
        <ChevronDown :size="14" />
        <select :value="locale" aria-label="Language" @change="changeLocale">
          <option v-for="option in localeOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </div>
      <div
        v-keyboard-click
        class="transfer-trigger"
        role="button"
        tabindex="0"
        @click="emit('favorites')"
      >
        <StarCheck :size="16" /> {{ t('收藏夹') }}
      </div>
      <div
        v-keyboard-click
        class="transfer-trigger"
        role="button"
        tabindex="0"
        @click="emit('cacheRefresh')"
      >
        <CloudCog :size="16" /> {{ t('刷新缓存') }}
      </div>
      <div
        v-keyboard-click
        class="transfer-trigger transfer-panel-trigger"
        :class="{ 'is-active': transfersOpen }"
        role="button"
        tabindex="0"
        @click="emit('transfers')"
      >
        <ListTodo :size="15" /> {{ t('传输任务') }}
        <span v-if="transferCount" class="transfer-count-badge t-badge" data-open="true">
          <span class="badge t-badge-dot">{{ transferCount }}</span>
        </span>
      </div>
      <div
        v-keyboard-click
        class="transfer-trigger"
        role="button"
        tabindex="0"
        @click="emit('settings')"
      >
        <Settings :size="15" /> {{ t('设置') }}
      </div>
      <div class="top-chrome-divider" aria-hidden="true" />
      <div
        v-keyboard-click
        class="account-action"
        :aria-label="t('退出登录')"
        role="button"
        tabindex="0"
        @click="emit('logout')"
      >
        <UserRound :size="15" /><span>{{ accountLabel }}</span
        ><LogOut :size="14" />
      </div>
    </div>
    <WindowControls :platform="platform" />
  </header>
</template>
