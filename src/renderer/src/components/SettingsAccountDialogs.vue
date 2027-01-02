<script setup lang="ts">
import {
  ArrowDownUp,
  Eye,
  GitFork,
  Info,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Sun,
  Trash2
} from '@lucide/vue'
import { ref } from 'vue'
import type { AppController } from '../composables/useAppController'
import { t } from '../i18n'
import AppButton from './AppButton.vue'
import AppTooltip from './AppTooltip.vue'
import ModalShell from './ModalShell.vue'
import { Switch } from './ui/switch'

const props = defineProps<{ controller: AppController }>()
const {
  modal,
  showProfilesModal,
  savedProfiles,
  permissionResults,
  permissionChecking,
  cdnCredentialForm,
  cdnCredentialTargetId,
  auth,
  loggedIn,
  settings,
  themeMode,
  favorites,
  appVersion,
  currentReleaseNotes,
  openFavorite,
  removeFavorite,
  updateState,
  updateDescription,
  updateButtonLabel,
  handleUpdateAction,
  openProjectPage,
  clearSavedProfile,
  profileId,
  useProfile,
  removeProfile,
  openCdnCredentials,
  clearCdnCredentialForm,
  saveCdnCredentials,
  checkPermissions
} = props.controller

type SettingsSection = 'general' | 'account' | 'browse' | 'transfer' | 'about'
const activeSettingsSection = ref<SettingsSection>('general')
const settingsScrollPane = ref<HTMLElement | null>(null)

const settingsSections: Array<{ id: SettingsSection; label: string; icon: typeof SlidersHorizontal }> =
  [
    { id: 'general', label: '常规与外观', icon: SlidersHorizontal },
    { id: 'account', label: '账号与权限', icon: ShieldCheck },
    { id: 'browse', label: '浏览与预览', icon: Eye },
    { id: 'transfer', label: '上传下载设置', icon: ArrowDownUp },
    { id: 'about', label: '关于', icon: Info }
  ]

function scrollToSettingsSection(id: SettingsSection): void {
  activeSettingsSection.value = id
  const pane = settingsScrollPane.value
  const section = pane?.querySelector<HTMLElement>(`[data-settings-section="${id}"]`)
  if (!pane || !section) return
  pane.scrollTo({
    top: Math.max(0, section.offsetTop - 16),
    behavior: 'smooth'
  })
}

function handleSettingsScroll(): void {
  const pane = settingsScrollPane.value
  if (!pane) return
  const offset = pane.scrollTop + 48
  let current: SettingsSection = 'general'
  for (const item of settingsSections) {
    const el = pane.querySelector<HTMLElement>(`[data-settings-section="${item.id}"]`)
    if (el && el.offsetTop <= offset) current = item.id
  }
  activeSettingsSection.value = current
}
</script>

<template>
  <div class="contents">
    <Transition name="modal" appear>
      <ModalShell
        v-if="modal === 'release-notes'"
        :title="t('更新日志')"
        width="560px"
        @close="modal = null"
      >
        <div class="release-notes-version">OSS Browser v{{ appVersion }}</div>
        <div class="release-notes-content" :class="{ 'is-empty': !currentReleaseNotes }">
          {{ currentReleaseNotes || t('暂无更新日志') }}
        </div>
      </ModalShell>
    </Transition>

    <Transition name="modal" appear>
      <ModalShell
        v-if="modal === 'favorites'"
        :title="t('收藏管理')"
        size="large"
        @close="modal = null"
      >
        <div v-if="!favorites.length" class="modal-empty">{{ t('暂无收藏目录') }}</div>
        <div
          v-for="favorite in favorites"
          :key="`${favorite.bucket}/${favorite.prefix}`"
          class="favorite-row"
        >
          <div v-keyboard-click role="button" tabindex="0" @click="openFavorite(favorite)">
            <Star :size="17" /><span>oss://{{ favorite.bucket }}/{{ favorite.prefix }}</span>
          </div>
          <AppTooltip :label="t('删除收藏')">
            <div class="icon-button danger" @click="removeFavorite(favorite)">
              <Trash2 :size="16" />
            </div>
          </AppTooltip>
        </div>
      </ModalShell>
    </Transition>

    <Transition name="modal" appear>
      <ModalShell v-if="modal === 'settings'" :title="t('设置')" size="large" @close="modal = null">
        <div class="settings-layout">
          <nav class="settings-sidebar" :aria-label="t('设置')">
            <div
              v-for="item in settingsSections"
              :key="item.id"
              v-keyboard-click
              class="settings-nav-item"
              :class="{ active: activeSettingsSection === item.id }"
              role="button"
              tabindex="0"
              @click="scrollToSettingsSection(item.id)"
            >
              <component :is="item.icon" :size="15" />
              <span>{{ t(item.label) }}</span>
            </div>
          </nav>

          <div
            ref="settingsScrollPane"
            class="settings-pane"
            @scroll.passive="handleSettingsScroll"
          >
            <section data-settings-section="general" class="settings-group">
              <h3 class="settings-group-title">{{ t('常规与外观') }}</h3>
              <div class="settings-group-card">
                <div class="setting-row">
                  <div>
                    <strong>{{ t('外观主题') }}</strong>
                  </div>
                  <div
                    class="theme-select-buttons t-tabs"
                    data-count="3"
                    :data-active="themeMode === 'system' ? '0' : themeMode === 'light' ? '1' : '2'"
                  >
                    <div
                      v-keyboard-click
                      :class="{ active: themeMode === 'system' }"
                      role="button"
                      tabindex="0"
                      @click="themeMode = 'system'"
                    >
                      <Monitor :size="14" />
                      <span>{{ t('跟随系统') }}</span>
                    </div>
                    <div
                      v-keyboard-click
                      :class="{ active: themeMode === 'light' }"
                      role="button"
                      tabindex="0"
                      @click="themeMode = 'light'"
                    >
                      <Sun :size="14" />
                      <span>{{ t('浅色') }}</span>
                    </div>
                    <div
                      v-keyboard-click
                      :class="{ active: themeMode === 'dark' }"
                      role="button"
                      tabindex="0"
                      @click="themeMode = 'dark'"
                    >
                      <Moon :size="14" />
                      <span>{{ t('深色') }}</span>
                    </div>
                  </div>
                </div>
                <div class="setting-row">
                  <div>
                    <strong>{{ t('连接安全') }}</strong
                    ><span>{{ t('OSS 请求默认使用 HTTPS') }}</span>
                  </div>
                  <label class="setting-switch">
                    <span>HTTPS</span>
                    <Switch v-model="auth.secure" :aria-label="t('连接安全')" />
                  </label>
                </div>
                <div class="setting-row">
                  <div>
                    <strong>{{ t('软件更新') }}</strong
                    ><span>{{ updateDescription }}</span>
                    <div v-if="updateState.status === 'downloading'" class="update-progress-track">
                      <div
                        class="update-progress-value"
                        :style="{
                          width: `${Math.min(100, Math.max(0, updateState.percent || 0))}%`
                        }"
                      />
                    </div>
                  </div>
                  <AppButton
                    :label="updateButtonLabel"
                    :icon="RefreshCw"
                    :disabled="
                      updateState.status === 'checking' || updateState.status === 'downloading'
                    "
                    @click="handleUpdateAction"
                  />
                </div>
              </div>
            </section>

            <section data-settings-section="account" class="settings-group">
              <h3 class="settings-group-title">{{ t('账号与权限') }}</h3>
              <div class="settings-group-card">
                <div class="setting-row">
                  <div>
                    <strong>{{ t('本地登录信息') }}</strong
                    ><span>{{ t('仅保存在当前电脑') }}</span>
                  </div>
                  <AppButton :label="t('管理账号')" @click="showProfilesModal = true" />
                </div>
                <div class="setting-row">
                  <div>
                    <strong>{{ t('账号权限检测') }}</strong
                    ><span>{{ t('使用只读请求检测当前凭证可访问的云服务') }}</span>
                  </div>
                  <AppButton
                    :label="permissionChecking ? t('检测中') : t('开始检测')"
                    :icon="ShieldCheck"
                    :disabled="permissionChecking"
                    @click="checkPermissions"
                  />
                </div>
                <div v-if="permissionResults.length" class="permission-results">
                  <div v-for="item in permissionResults" :key="item.service">
                    <div>
                      <strong>{{ item.service }}</strong
                      ><span>{{ item.permission }}</span>
                    </div>
                    <span class="permission-status" :class="item.status">
                      {{
                        item.status === 'accessible'
                          ? t('可访问')
                          : item.status === 'denied'
                            ? t('无权限')
                            : t('检测失败')
                      }}
                    </span>
                  </div>
                  <p>{{ t('检测结果仅代表所列只读接口，不等同于完整的 RAM 权限清单。') }}</p>
                </div>
              </div>
            </section>

            <section data-settings-section="browse" class="settings-group">
              <h3 class="settings-group-title">{{ t('浏览与预览') }}</h3>
              <div class="settings-group-card">
                <div class="setting-row">
                  <div>
                    <strong>{{ t('媒体缩略图') }}</strong
                    ><span>{{ t('在文件列表中显示图片和视频预览') }}</span>
                  </div>
                  <label class="setting-switch">
                    <Switch v-model="settings.showImagePreview" :aria-label="t('媒体缩略图')" />
                  </label>
                </div>
                <div class="setting-row">
                  <div>
                    <strong>{{ t('图片分辨率') }}</strong
                    ><span>{{ t('在文件列表中显示图片原始宽高') }}</span>
                  </div>
                  <label class="setting-switch">
                    <Switch v-model="settings.showImageResolution" :aria-label="t('图片分辨率')" />
                  </label>
                </div>
                <div class="setting-row">
                  <div>
                    <strong>{{ t('每页对象数量') }}</strong>
                  </div>
                  <div class="input-wrap setting-number">
                    <input
                      v-model.number="settings.listPageSize"
                      type="number"
                      min="10"
                      max="1000"
                    />
                  </div>
                </div>
              </div>
            </section>

            <section data-settings-section="transfer" class="settings-group">
              <h3 class="settings-group-title">{{ t('上传下载设置') }}</h3>
              <div class="settings-group-card">
                <div class="setting-row">
                  <div>
                    <strong>{{ t('同名文件处理') }}</strong>
                  </div>
                  <div class="select-wrap setting-select">
                    <select
                      v-model="settings.uploadConflictPolicy"
                      :aria-label="t('同名文件处理')"
                    >
                      <option value="ask">{{ t('每次询问') }}</option>
                      <option value="replace">{{ t('直接替换') }}</option>
                      <option value="skip">{{ t('直接跳过') }}</option>
                    </select>
                  </div>
                </div>
                <div class="settings-grid">
                  <label
                    >{{ t('同时上传任务数') }}
                    <div class="input-wrap">
                      <input
                        v-model.number="settings.maxUploadJobs"
                        type="number"
                        min="1"
                        max="10"
                      /></div
                  ></label>
                  <label
                    >{{ t('同时下载任务数') }}
                    <div class="input-wrap">
                      <input
                        v-model.number="settings.maxDownloadJobs"
                        type="number"
                        min="1"
                        max="10"
                      /></div
                  ></label>
                  <label
                    >{{ t('单任务并发分片数') }}
                    <div class="input-wrap">
                      <input
                        v-model.number="settings.multipartParallel"
                        type="number"
                        min="1"
                        max="10"
                      /></div
                  ></label>
                  <label
                    >{{ t('传输分片大小（MB）') }}
                    <div class="input-wrap">
                      <input
                        v-model.number="settings.partSizeMb"
                        type="number"
                        min="1"
                        max="1024"
                      /></div
                  ></label>
                  <label
                    >{{ t('连接超时（秒）') }}
                    <div class="input-wrap">
                      <input v-model.number="settings.timeoutSeconds" type="number" min="10" /></div
                  ></label>
                  <label
                    >{{ t('失败重试次数') }}
                    <div class="input-wrap">
                      <input
                        v-model.number="settings.retryTimes"
                        type="number"
                        min="0"
                        max="10"
                      /></div
                  ></label>
                </div>
              </div>
            </section>

            <section data-settings-section="about" class="settings-group">
              <h3 class="settings-group-title">{{ t('关于') }}</h3>
              <div class="settings-group-card">
                <div class="setting-row">
                  <div>
                    <strong>{{ t('项目主页') }}</strong
                    ><span>github.com/yulin96/oss-browser</span>
                  </div>
                  <AppButton label="GitHub" :icon="GitFork" @click="openProjectPage" />
                </div>
              </div>
            </section>
          </div>
        </div>
      </ModalShell>
    </Transition>

    <Transition name="modal" appear>
      <ModalShell
        v-if="showProfilesModal"
        :title="t('已保存账号')"
        size="large"
        @close="showProfilesModal = false"
      >
        <div v-if="!savedProfiles.length" class="modal-empty">{{ t('暂无已保存账号') }}</div>
        <div
          v-for="profile in savedProfiles"
          :key="profile.id"
          class="profile-row"
          :class="{ current: loggedIn && profile.id === profileId() }"
        >
          <div>
            <strong>{{ profile.label }}</strong>
            <span class="profile-access-key">{{ profile.accessKeyId }}</span>
            <div class="profile-meta">
              <span>{{ profile.endpointMode === 'public' ? t('公共云') : profile.endpoint }}</span>
              <span v-if="profile.needsLogin">{{ t('需重新登录') }}</span>
              <span v-if="profile.hasCdnCredentials" class="profile-cdn-status">
                {{ t('CDN 已配置') }}
              </span>
              <span v-if="loggedIn && profile.id === profileId()" class="profile-current-label">
                {{ t('当前使用') }}
              </span>
            </div>
          </div>
          <div class="row-actions">
            <AppButton
              v-if="!profile.needsLogin"
              :label="profile.hasCdnCredentials ? t('修改 CDN 凭证') : t('配置 CDN 凭证')"
              @click="openCdnCredentials(profile)"
            />
            <AppButton
              v-if="!profile.needsLogin"
              :label="t('连接')"
              tone="primary"
              @click="useProfile(profile)"
            />
            <AppButton :label="t('删除')" tone="danger" @click="removeProfile(profile)" />
          </div>
        </div>
        <template #footer>
          <AppButton :label="t('清空全部')" tone="danger" @click="clearSavedProfile" />
        </template>
      </ModalShell>
    </Transition>

    <Transition name="modal" appear>
      <ModalShell
        v-if="modal === 'cdn-credentials'"
        :title="t('配置 CDN 凭证')"
        width="540px"
        @close="modal = null"
      >
        <p class="modal-description">
          {{
            cdnCredentialTargetId
              ? t('该凭证仅用于此已保存账号的 CDN 域名查询和缓存刷新。')
              : t('该凭证仅用于 CDN 域名查询和缓存刷新，不影响 OSS 登录。')
          }}
        </p>
        <p class="modal-description">
          {{ t('未配置或域名不属于该凭证时，将使用 OSS 登录凭证。') }}
        </p>
        <label class="field-label">CDN AccessKey ID</label>
        <div class="input-wrap">
          <input v-model.trim="cdnCredentialForm.accessKeyId" autocomplete="username" />
        </div>
        <label class="field-label">CDN AccessKey Secret</label>
        <div class="input-wrap">
          <input
            v-model="cdnCredentialForm.accessKeySecret"
            type="password"
            autocomplete="current-password"
          />
        </div>
        <template #footer>
          <AppButton
            v-if="cdnCredentialForm.accessKeyId || cdnCredentialForm.accessKeySecret"
            :label="t('清空输入')"
            tone="danger"
            @click="clearCdnCredentialForm"
          />
          <AppButton :label="t('取消')" @click="modal = null" />
          <AppButton
            :label="t('保存')"
            tone="primary"
            :disabled="
              Boolean(cdnCredentialForm.accessKeyId) !== Boolean(cdnCredentialForm.accessKeySecret)
            "
            aria-keyshortcuts="Enter"
            @click="saveCdnCredentials"
          />
        </template>
      </ModalShell>
    </Transition>
  </div>
</template>
