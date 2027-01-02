<script setup lang="ts">
import ErrorMessage from './ErrorMessage.vue'
import {
  ChevronDown,
  CircleCheck,
  Eraser,
  Globe2,
  KeyRound,
  Monitor,
  Moon,
  Sun,
  X
} from '@lucide/vue'
import { computed, ref } from 'vue'
import appIcon from '../assets/icon.png'
import type { SavedProfileSummary } from '../../../shared/types'
import type { AppController } from '../composables/useAppController'
import { locale, localeLabel, localeOptions, t } from '../i18n'
import AppButton from './AppButton.vue'
import AppTooltip from './AppTooltip.vue'
import { Switch } from './ui/switch'

const props = defineProps<{ controller: AppController }>()
const {
  savedProfiles,
  selectedLoginProfileId,
  selectedLoginProfile,
  auth,
  authTask,
  errorMessage,
  themeMode,
  loginFromForm,
  selectProfileForLogin,
  clearSelectedLoginProfile,
  clearLoginForm,
  openCdnCredentials,
  changeLocale
} = props.controller

const platform = window.ossBrowser.system.platform
const showProfileSuggestions = ref(false)
const filteredProfiles = computed(() => {
  const query = auth.accessKeyId.trim().toLowerCase()
  if (!query || selectedLoginProfileId.value) return savedProfiles.value
  return savedProfiles.value.filter((profile) =>
    [profile.label, profile.alias, profile.accessKeyId, profile.endpoint].some((value) =>
      value?.toLowerCase().includes(query)
    )
  )
})

function showSavedProfiles(): void {
  showProfileSuggestions.value = savedProfiles.value.length > 0
}

function hideSavedProfiles(): void {
  showProfileSuggestions.value = false
}

function handleAccessKeyInput(): void {
  clearSelectedLoginProfile()
  showSavedProfiles()
}

function chooseProfile(profile: SavedProfileSummary): void {
  selectProfileForLogin(profile)
  hideSavedProfiles()
}
</script>

<template>
  <section class="login-page" :class="{ 'has-window-controls': platform !== 'darwin' }">
    <div class="login-preferences">
      <div
        class="login-theme-switch t-tabs"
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
            @click="themeMode = 'system'"
          >
            <Monitor :size="15" />
          </div>
        </AppTooltip>
        <AppTooltip :label="t('浅色')" side="bottom">
          <div
            v-keyboard-click
            :class="{ active: themeMode === 'light' }"
            role="button"
            tabindex="0"
            :aria-label="t('浅色')"
            @click="themeMode = 'light'"
          >
            <Sun :size="15" />
          </div>
        </AppTooltip>
        <AppTooltip :label="t('深色')" side="bottom">
          <div
            v-keyboard-click
            :class="{ active: themeMode === 'dark' }"
            role="button"
            tabindex="0"
            :aria-label="t('深色')"
            @click="themeMode = 'dark'"
          >
            <Moon :size="15" />
          </div>
        </AppTooltip>
      </div>
      <div class="language-picker login-language">
        <Globe2 :size="16" />
        <span>{{ localeLabel(locale) }}</span>
        <ChevronDown :size="14" />
        <select :value="locale" aria-label="Language" @change="changeLocale">
          <option v-for="option in localeOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </div>
    </div>
    <div class="login-shell">
      <div class="brand-panel">
        <div>
          <div class="brand-mark">
            <img :src="appIcon" alt="OSS Browser" />
          </div>
          <h1>OSS Browser</h1>
          <p>{{ t('快速、安全地管理阿里云对象存储') }}</p>
        </div>
        <div class="feature-list">
          <div><CircleCheck :size="16" /> {{ t('原生支持 Apple Silicon') }}</div>
          <div><CircleCheck :size="16" /> {{ t('文件与文件夹批量传输') }}</div>
          <div><CircleCheck :size="16" /> {{ t('权限、分享与在线预览') }}</div>
        </div>
      </div>
      <div class="login-card">
      <div class="login-form-body">
        <div class="access-key-form">
          <label class="field-label">Endpoint</label>
          <div class="field-row" :class="{ 'single-field': auth.endpointMode === 'public' }">
            <div class="select-wrap compact">
              <select v-model="auth.endpointMode" @change="clearSelectedLoginProfile">
                <option value="public">{{ t('公共云') }}</option>
                <option value="custom">{{ t('自定义') }}</option>
                <option value="cname">CNAME</option>
                <option value="private">{{ t('私网连接') }}</option>
              </select>
            </div>
            <div v-if="auth.endpointMode !== 'public'" class="input-wrap">
              <input
                v-model.trim="auth.endpoint"
                placeholder="oss-cn-hangzhou.aliyuncs.com"
                @input="clearSelectedLoginProfile"
              />
            </div>
          </div>

          <template v-if="auth.endpointMode !== 'public'">
            <label class="field-label" for="oss-region">{{ t('地域') }} (OSS V4)</label>
            <div class="input-wrap">
              <input
                id="oss-region"
                v-model.trim="auth.region"
                placeholder="cn-hangzhou"
                @input="clearSelectedLoginProfile"
              />
            </div>
          </template>
          <label class="field-label">AccessKey ID</label>
          <div class="profile-autocomplete">
            <div class="input-wrap">
              <input
                v-model.trim="auth.accessKeyId"
                autocomplete="username"
                role="combobox"
                :aria-expanded="showProfileSuggestions"
                :aria-controls="savedProfiles.length ? 'saved-profile-suggestions' : undefined"
                @focus="showSavedProfiles"
                @blur="hideSavedProfiles"
                @input="handleAccessKeyInput"
                @keydown.escape="hideSavedProfiles"
              />
            </div>
            <div
              v-if="showProfileSuggestions && filteredProfiles.length"
              id="saved-profile-suggestions"
              class="saved-profile-dropdown"
              role="listbox"
            >
              <div
                v-for="profile in filteredProfiles"
                :key="profile.id"
                class="saved-profile-option"
                role="option"
                :aria-selected="profile.id === selectedLoginProfileId"
                @mousedown.prevent="chooseProfile(profile)"
              >
                <strong
                  >{{ profile.label
                  }}{{ profile.needsLogin ? ' · ' + t('需重新登录') : '' }}</strong
                >
                <span>{{ profile.accessKeyId }}</span>
                <small>{{
                  profile.endpointMode === 'public' ? t('公共云') : profile.endpoint
                }}</small>
              </div>
            </div>
          </div>

          <label class="field-label">AccessKey Secret</label>
          <div class="input-wrap">
            <input
              v-model="auth.accessKeySecret"
              type="password"
              autocomplete="current-password"
              :placeholder="selectedLoginProfileId ? t('已安全保存') : ''"
              @input="clearSelectedLoginProfile"
            />
          </div>

          <div class="grid grid-cols-2 gap-2.5">
            <div>
              <label class="field-label">{{ t('账号别名（可选）') }}</label>
              <div class="input-wrap">
                <input
                  v-model.trim="auth.alias"
                  :placeholder="t('例如：公司生产环境')"
                  @input="clearSelectedLoginProfile"
                />
              </div>
            </div>
            <div>
              <label class="field-label">{{ t('预设路径（可选）') }}</label>
              <div class="input-wrap">
                <input
                  v-model.trim="auth.presetPath"
                  placeholder="oss://bucket/path/"
                  @input="clearSelectedLoginProfile"
                />
              </div>
            </div>
          </div>

          <template v-if="auth.accessKeyId.startsWith('STS.')">
            <label class="field-label">STS Token</label>
            <div class="input-wrap">
              <input v-model="auth.stsToken" type="password" @input="clearSelectedLoginProfile" />
            </div>
          </template>

          <div class="login-options">
            <label
              ><Switch v-model="auth.secure" @update:model-value="clearSelectedLoginProfile" />
              {{ t('使用 HTTPS') }}</label
            >
            <label
              ><Switch v-model="auth.remember" @update:model-value="clearSelectedLoginProfile" />
              {{ t('记住登录信息') }}</label
            >
          </div>
          <div v-if="errorMessage" :key="errorMessage" class="error-box login-error-shake">
            <ErrorMessage :message="errorMessage" />
            <AppTooltip :label="t('关闭')">
              <div
                class="error-dismiss"
                role="button"
                tabindex="0"
                :aria-label="t('关闭')"
                @click="errorMessage = ''"
                @keydown.enter="errorMessage = ''"
                @keydown.space.prevent="errorMessage = ''"
              >
                <X :size="16" />
              </div>
            </AppTooltip>
          </div>
        </div>
        <div class="login-actions">
          <AppButton
            :label="
              selectedLoginProfile?.hasCdnCredentials || auth.cdnCredentials
                ? t('修改 CDN 凭证')
                : t('配置 CDN 凭证')
            "
            :icon="KeyRound"
            @click="openCdnCredentials()"
          />
          <AppButton :label="t('清空')" :icon="Eraser" @click="clearLoginForm" />
          <AppButton
            class="login-connect-button"
            :label="t('连接')"
            tone="primary"
            :disabled="
              (auth.endpointMode !== 'public' && !auth.endpoint) ||
              !auth.accessKeyId ||
              (!selectedLoginProfileId && !auth.accessKeySecret) ||
              authTask.pending.value
            "
            @click="loginFromForm"
          />
        </div>
      </div>
      </div>
    </div>
  </section>
</template>
