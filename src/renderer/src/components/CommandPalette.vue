<script setup lang="ts">
import { bucket as bucketIcon } from '@lucide/lab'
import {
  CloudCog,
  CornerDownLeft,
  FolderPlus,
  Icon as LucideIcon,
  ListTodo,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings,
  Star,
  Sun,
  Upload,
  UserRound,
  Users
} from '@lucide/vue'
import { FocusScope } from 'reka-ui'
import { computed, nextTick, onMounted, ref, watch, type Component } from 'vue'
import type { AppController } from '../composables/useAppController'
import { t } from '../i18n'

const props = defineProps<{ controller: AppController }>()
const emit = defineEmits<{ close: [] }>()

const {
  buckets,
  currentBucket,
  favorites,
  savedProfiles,
  profileId,
  themeMode,
  showProfilesModal,
  showTransfers,
  openBucket,
  openFavorite,
  goBucketHome,
  openModal,
  openCacheRefresh,
  openSettings,
  upload,
  useProfile
} = props.controller

interface CommandEntry {
  id: string
  group: string
  title: string
  subtitle?: string
  icon?: Component
  bucketIcon?: boolean
  keywords: string
  run: () => void
}

const query = ref('')
const activeIndex = ref(0)
const inputEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)

function close(): void {
  emit('close')
}

const allEntries = computed<CommandEntry[]>(() => {
  const entries: CommandEntry[] = []

  for (const bucket of buckets.value) {
    entries.push({
      id: `bucket:${bucket.name}`,
      group: t('Bucket'),
      title: bucket.name,
      subtitle: bucket.region || t('自定义 Endpoint'),
      bucketIcon: true,
      keywords: `${bucket.name} ${bucket.region || ''} bucket`,
      run: () => {
        close()
        void openBucket(bucket)
      }
    })
  }

  for (const favorite of favorites.value) {
    const path = `oss://${favorite.bucket}/${favorite.prefix}`
    entries.push({
      id: `fav:${path}`,
      group: t('收藏夹'),
      title: path,
      icon: Star,
      keywords: `${favorite.bucket} ${favorite.prefix} favorite 收藏`,
      run: () => {
        close()
        void openFavorite(favorite)
      }
    })
  }

  if (currentBucket.value) {
    entries.push(
      {
        id: 'action:upload-files',
        group: t('快捷操作'),
        title: t('上传文件'),
        subtitle: currentBucket.value.name,
        icon: Upload,
        keywords: 'upload files 上传文件',
        run: () => {
          close()
          void upload('files')
        }
      },
      {
        id: 'action:new-folder',
        group: t('快捷操作'),
        title: t('新建文件夹'),
        subtitle: currentBucket.value.name,
        icon: FolderPlus,
        keywords: 'folder mkdir 新建文件夹',
        run: () => {
          close()
          openModal('create-folder')
        }
      },
      {
        id: 'action:bucket-home',
        group: t('快捷操作'),
        title: t('Bucket 首页'),
        icon: LucideIcon,
        bucketIcon: true,
        keywords: 'bucket home 首页 列表',
        run: () => {
          close()
          goBucketHome()
        }
      }
    )
  }

  entries.push(
    {
      id: 'action:create-bucket',
      group: t('快捷操作'),
      title: t('新建 Bucket'),
      icon: Plus,
      keywords: 'create bucket 新建',
      run: () => {
        close()
        openModal('create-bucket')
      }
    },
    {
      id: 'action:cache',
      group: t('快捷操作'),
      title: t('刷新 CDN 缓存'),
      icon: CloudCog,
      keywords: 'cdn cache refresh 刷新缓存',
      run: () => {
        close()
        void openCacheRefresh()
      }
    },
    {
      id: 'action:transfers',
      group: t('快捷操作'),
      title: t('传输任务'),
      icon: ListTodo,
      keywords: 'transfer upload download 传输任务',
      run: () => {
        close()
        showTransfers.value = true
      }
    },
    {
      id: 'action:settings',
      group: t('快捷操作'),
      title: t('设置'),
      icon: Settings,
      keywords: 'settings preferences 设置',
      run: () => {
        close()
        openSettings()
      }
    },
    {
      id: 'action:accounts',
      group: t('快捷操作'),
      title: t('管理账号'),
      icon: Users,
      keywords: 'accounts profiles 管理账号',
      run: () => {
        close()
        showProfilesModal.value = true
      }
    },
    {
      id: 'action:theme-light',
      group: t('外观主题'),
      title: `${t('外观主题')}：${t('浅色')}`,
      icon: Sun,
      keywords: 'theme light 浅色 亮色 主题',
      run: () => {
        themeMode.value = 'light'
        close()
      }
    },
    {
      id: 'action:theme-dark',
      group: t('外观主题'),
      title: `${t('外观主题')}：${t('深色')}`,
      icon: Moon,
      keywords: 'theme dark 深色 暗色 主题',
      run: () => {
        themeMode.value = 'dark'
        close()
      }
    },
    {
      id: 'action:theme-system',
      group: t('外观主题'),
      title: `${t('外观主题')}：${t('跟随系统')}`,
      icon: Monitor,
      keywords: 'theme system 跟随系统 主题',
      run: () => {
        themeMode.value = 'system'
        close()
      }
    }
  )

  const currentProfileId = profileId()
  for (const profile of savedProfiles.value) {
    if (profile.needsLogin || profile.id === currentProfileId) continue
    entries.push({
      id: `profile:${profile.id}`,
      group: t('切换账号'),
      title: profile.label,
      subtitle: profile.endpointMode === 'public' ? t('公共云') : profile.endpoint,
      icon: UserRound,
      keywords: `${profile.label} ${profile.alias || ''} ${profile.endpoint} account 切换账号`,
      run: () => {
        close()
        void useProfile(profile)
      }
    })
  }

  return entries
})

const filteredEntries = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return allEntries.value
  return allEntries.value.filter(
    (item) =>
      item.title.toLowerCase().includes(keyword) ||
      item.subtitle?.toLowerCase().includes(keyword) ||
      item.keywords.toLowerCase().includes(keyword)
  )
})

const groupedEntries = computed(() => {
  const groups: Array<{ label: string; items: Array<CommandEntry & { flatIndex: number }> }> = []
  const byGroup = new Map<string, Array<CommandEntry & { flatIndex: number }>>()
  filteredEntries.value.forEach((item, flatIndex) => {
    let list = byGroup.get(item.group)
    if (!list) {
      list = []
      byGroup.set(item.group, list)
      groups.push({ label: item.group, items: list })
    }
    list.push({ ...item, flatIndex })
  })
  return groups
})

watch(filteredEntries, () => {
  activeIndex.value = 0
})

function moveSelection(delta: number): void {
  const total = filteredEntries.value.length
  if (!total) return
  activeIndex.value = (activeIndex.value + delta + total) % total
  void nextTick(() => {
    const activeEl = listEl.value?.querySelector<HTMLElement>('.command-item.is-active')
    activeEl?.scrollIntoView({ block: 'nearest' })
  })
}

function executeActive(): void {
  const entry = filteredEntries.value[activeIndex.value]
  entry?.run()
}

onMounted(() => {
  void nextTick(() => inputEl.value?.focus())
})
</script>

<template>
  <div class="command-mask" @mousedown.self="close">
    <FocusScope as-child loop trapped @mount-auto-focus.prevent="inputEl?.focus()">
      <div
        class="command-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="t('快速跳转')"
        @keydown.escape.prevent.stop="close"
        @keydown.down.prevent="moveSelection(1)"
        @keydown.up.prevent="moveSelection(-1)"
        @keydown.enter.prevent="executeActive"
      >
        <div class="command-search">
          <Search :size="16" />
          <input
            ref="inputEl"
            v-model="query"
            type="text"
            spellcheck="false"
            :placeholder="t('搜索 Bucket、收藏目录、账号或快捷操作…')"
          />
          <kbd class="command-kbd">Esc</kbd>
        </div>

        <div ref="listEl" class="command-list">
          <div v-if="!filteredEntries.length" class="command-empty">
            {{ t('未找到匹配项') }}
          </div>
          <template v-else>
            <div v-for="group in groupedEntries" :key="group.label" class="command-group">
              <div class="command-group-label">{{ group.label }}</div>
              <div
                v-for="item in group.items"
                :key="item.id"
                class="command-item"
                :class="{ 'is-active': item.flatIndex === activeIndex }"
                role="button"
                tabindex="-1"
                @mouseenter="activeIndex = item.flatIndex"
                @click="item.run()"
              >
                <span class="command-item-icon">
                  <LucideIcon v-if="item.bucketIcon" name="bucket" :icon-node="bucketIcon" :size="15" />
                  <component :is="item.icon" v-else-if="item.icon" :size="15" />
                </span>
                <span class="command-item-title">{{ item.title }}</span>
                <span v-if="item.subtitle" class="command-item-subtitle">{{ item.subtitle }}</span>
                <CornerDownLeft
                  v-if="item.flatIndex === activeIndex"
                  class="command-item-enter"
                  :size="13"
                />
              </div>
            </div>
          </template>
        </div>

        <div class="command-footer">
          <span><kbd class="command-kbd">↑↓</kbd> {{ t('选择') }}</span>
          <span><kbd class="command-kbd">↵</kbd> {{ t('打开') }}</span>
          <span><kbd class="command-kbd">Esc</kbd> {{ t('关闭') }}</span>
        </div>
      </div>
    </FocusScope>
  </div>
</template>
