<script setup lang="ts">
import {
  ChevronDown,
  CloudCog,
  Globe2,
  ListTodo,
  LogOut,
  Monitor,
  Moon,
  Search,
  Settings,
  StarCheck,
  Sun,
  UserRound,
  Users
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import type { UpdateStatus } from '../../../shared/types'
import appIcon from '../assets/icon.png'
import type { ThemeMode } from '../composables/useAppSettings'
import { localeLabel, localeOptions, t } from '../i18n'
import AppTooltip from './AppTooltip.vue'
import WindowControls from './WindowControls.vue'

const platform = window.ossBrowser.system.platform
const commandShortcut = platform === 'darwin' ? '⌘K' : 'Ctrl K'

const props = defineProps<{
  appVersion: string
  locale: string
  accountLabel: string
  accessKeyId: string
  endpointSummary: string
  themeMode: ThemeMode
  transferCount: number
  transfersOpen?: boolean
  updateStatus: UpdateStatus
}>()

const emit = defineEmits<{
  localeChange: [locale: string]
  themeChange: [mode: ThemeMode]
  commandPalette: []
  favorites: []
  cacheRefresh: []
  transfers: []
  settings: []
  accounts: []
  releaseNotes: []
  logout: []
}>()

const accountMenuOpen = ref(false)
const accountMenuRoot = ref<HTMLElement | null>(null)

const maskedAccessKey = computed(() => {
  const key = props.accessKeyId.trim()
  if (key.length <= 8) return key
  return `${key.slice(0, 6)}••••${key.slice(-4)}`
})

function changeLocale(event: Event): void {
  emit('localeChange', (event.target as HTMLSelectElement).value)
}

function toggleAccountMenu(): void {
  accountMenuOpen.value = !accountMenuOpen.value
}

function closeAccountMenu(): void {
  accountMenuOpen.value = false
}

function selectAccounts(): void {
  closeAccountMenu()
  emit('accounts')
}

function selectLogout(): void {
  closeAccountMenu()
  emit('logout')
}

function handleDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as Node | null
  if (accountMenuOpen.value && target && !accountMenuRoot.value?.contains(target)) {
    closeAccountMenu()
  }
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && accountMenuOpen.value) {
    closeAccountMenu()
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown)
  document.addEventListener('keydown', handleDocumentKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
  document.removeEventListener('keydown', handleDocumentKeydown)
})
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
      <AppTooltip :label="`${t('快速跳转')} (${commandShortcut})`" side="bottom">
        <div
          v-keyboard-click
          class="command-trigger"
          role="button"
          tabindex="0"
          :aria-label="t('快速跳转')"
          @click="emit('commandPalette')"
        >
          <Search :size="13" />
          <kbd>{{ commandShortcut }}</kbd>
        </div>
      </AppTooltip>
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
        <StarCheck :size="15" /> {{ t('收藏夹') }}
      </div>
      <div
        v-keyboard-click
        class="transfer-trigger"
        role="button"
        tabindex="0"
        @click="emit('cacheRefresh')"
      >
        <CloudCog :size="15" /> {{ t('刷新缓存') }}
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
      <div ref="accountMenuRoot" class="account-menu-anchor">
        <div
          v-keyboard-click
          class="account-action"
          :class="{ 'is-open': accountMenuOpen }"
          :aria-label="t('账号菜单')"
          :aria-expanded="accountMenuOpen"
          role="button"
          tabindex="0"
          @click="toggleAccountMenu"
        >
          <UserRound :size="15" />
          <span>{{ accountLabel }}</span>
          <ChevronDown
            :size="13"
            class="account-chevron"
            :class="{ 'is-rotated': accountMenuOpen }"
          />
        </div>
        <Transition name="context-menu">
          <div v-if="accountMenuOpen" class="account-popover">
            <div class="account-popover-header">
              <strong>{{ accountLabel }}</strong>
              <span class="account-popover-key">{{ maskedAccessKey }}</span>
              <small>{{ endpointSummary }}</small>
            </div>
            <div class="account-popover-theme">
              <span>{{ t('外观主题') }}</span>
              <div
                class="account-theme-switch t-tabs"
                data-count="3"
                :data-active="themeMode === 'system' ? '0' : themeMode === 'light' ? '1' : '2'"
                :aria-label="t('外观主题')"
              >
                <AppTooltip :label="t('跟随系统')" side="bottom">
                  <div
                    v-keyboard-click
                    :class="{ active: themeMode === 'system' }"
                    role="button"
                    tabindex="0"
                    :aria-label="t('跟随系统')"
                    @click="emit('themeChange', 'system')"
                  >
                    <Monitor :size="14" />
                  </div>
                </AppTooltip>
                <AppTooltip :label="t('浅色')" side="bottom">
                  <div
                    v-keyboard-click
                    :class="{ active: themeMode === 'light' }"
                    role="button"
                    tabindex="0"
                    :aria-label="t('浅色')"
                    @click="emit('themeChange', 'light')"
                  >
                    <Sun :size="14" />
                  </div>
                </AppTooltip>
                <AppTooltip :label="t('深色')" side="bottom">
                  <div
                    v-keyboard-click
                    :class="{ active: themeMode === 'dark' }"
                    role="button"
                    tabindex="0"
                    :aria-label="t('深色')"
                    @click="emit('themeChange', 'dark')"
                  >
                    <Moon :size="14" />
                  </div>
                </AppTooltip>
              </div>
            </div>
            <div class="account-popover-actions">
              <div v-keyboard-click role="button" tabindex="0" @click="selectAccounts">
                <Users :size="15" />{{ t('管理账号') }}
              </div>
              <div v-keyboard-click class="danger" role="button" tabindex="0" @click="selectLogout">
                <LogOut :size="15" />{{ t('退出登录') }}
              </div>
            </div>
          </div>
        </Transition>
      </div>
    </div>
    <WindowControls :platform="platform" />
  </header>
</template>
