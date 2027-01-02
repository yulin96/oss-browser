<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Copy,
  Download,
  Folder,
  FolderPlus,
  Home,
  Link,
  LoaderCircle,
  MoreHorizontal,
  Move,
  Square,
  SquareCheck,
  SquareMinus,
  Star,
  Trash2,
  Upload,
  X
} from '@lucide/vue'
import type { ObjectInfo } from '../../../shared/types'
import { objectGroupKey } from '../../../shared/object-groups'
import type { AppController } from '../composables/useAppController'
import { useMarqueeSelection } from '../composables/useMarqueeSelection'
import { locale, storageClassLabel, t } from '../i18n'
import AppButton from './AppButton.vue'
import AppTooltip from './AppTooltip.vue'

const props = defineProps<{ controller: AppController }>()
const {
  getObjectVisual,
  openModal,
  dragActive,
  settings,
  fileBrowser,
  currentBucket,
  prefix,
  objects,
  hasMoreObjects,
  selectedNames,
  selectedObjects,
  searchKeyword,
  searchingObjects,
  viewMode,
  groupMode,
  thumbnailUrls,
  imageDimensions,
  failedThumbnailNames,
  filteredObjects,
  loadObjects,
  markThumbnailFailed,
  vThumbnail,
  toggleSelection,
  toggleAll,
  clearSelection,
  triggerRowAction,
  handleObjectAction,
  showFileLoading,
  openContextMenu,
  handleBlankClick,
  openItem,
  upload,
  formatSize,
  getFileExtension,
  isFavoriteDirectory,
  isHomeDirectory
} = props.controller

const selectedShareCount = computed(
  () => selectedObjects.value.filter((item) => !item.isDirectory).length
)
const skeletonRows = Array.from({ length: 8 }, (_, index) => index)

interface ObjectGroup {
  key: string
  label: string
  items: ObjectInfo[]
}

interface SelectableGroup extends ObjectGroup {
  selection: boolean | 'mixed'
  countLabel: string
  partial: boolean
}

const showEmpty = computed(
  () =>
    !fileBrowser.loading.value &&
    !fileBrowser.error.value &&
    !fileBrowser.searchError.value &&
    !filteredObjects.value.length
)
const selectionSurface = ref<HTMLElement | null>(null)
const { marqueeStyle, startMarquee, suppressMarqueeClick, cancelMarquee } = useMarqueeSelection(
  selectionSurface,
  selectedNames
)
watch([filteredObjects, viewMode, groupMode], cancelMarquee, { flush: 'sync' })

const objectGroups = computed(() => {
  if (groupMode.value === 'none') {
    return [{ key: 'all', label: '', items: filteredObjects.value }]
  }

  const directories: ObjectInfo[] = []
  const withoutDate: ObjectInfo[] = []
  const days = new Map<string, ObjectInfo[]>()

  for (const item of filteredObjects.value) {
    const key = objectGroupKey(item)
    if (key === 'directories') {
      directories.push(item)
      continue
    }
    if (key === 'without-date') {
      withoutDate.push(item)
      continue
    }
    const items = days.get(key)
    if (items) items.push(item)
    else days.set(key, [item])
  }

  const groups: ObjectGroup[] = []
  if (directories.length) {
    groups.push({ key: 'directories', label: t('文件夹'), items: directories })
  }
  const dateFormat = new Intl.DateTimeFormat(locale.value, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short'
  })
  for (const [key, items] of [...days].sort(([left], [right]) => Number(right) - Number(left))) {
    groups.push({
      key,
      label: dateFormat.format(Number(key)),
      items
    })
  }
  if (withoutDate.length) {
    groups.push({ key: 'without-date', label: t('无日期'), items: withoutDate })
  }
  return groups
})

const selectableGroups = computed<SelectableGroup[]>(() =>
  objectGroups.value.map((group) => {
    const loaded = group.items.length
    const selected = group.items.filter((item) => selectedNames.value.has(item.name)).length
    const total = searchKeyword.value ? undefined : fileBrowser.objectGroupCounts.value?.[group.key]
    const partial =
      !searchKeyword.value &&
      (total === undefined ? hasMoreObjects.value || !!fileBrowser.error.value : total > loaded)
    const countLabel =
      total !== undefined && total > loaded
        ? t('已加载 {loaded}/{total} 个对象', { loaded, total })
        : partial
          ? t('已加载 {count} 个对象', { count: loaded })
          : t('{count} 个对象', { count: loaded })
    return {
      ...group,
      selection: selected === loaded ? true : selected ? 'mixed' : false,
      countLabel,
      partial
    }
  })
)

const orderedObjects = computed(() => objectGroups.value.flatMap((group) => group.items))
let selectionAnchor: string | undefined
let rangeBase = new Set<string>()
let rangeSelection: Set<string> | undefined

watch(
  [filteredObjects, groupMode],
  () => {
    selectionAnchor = undefined
    rangeSelection = undefined
  },
  { flush: 'sync' }
)

function selectItem(item: ObjectInfo, event: MouseEvent): void {
  const anchorName =
    selectionAnchor && selectedNames.value.has(selectionAnchor)
      ? selectionAnchor
      : [...selectedNames.value].at(-1)
  const anchorIndex = orderedObjects.value.findIndex((entry) => entry.name === anchorName)
  if (event.shiftKey && anchorIndex !== -1) {
    selectionAnchor = anchorName
    // Repeated Shift clicks resize the range while retaining selections made before it.
    if (selectedNames.value !== rangeSelection) rangeBase = new Set(selectedNames.value)
    const targetIndex = orderedObjects.value.findIndex((entry) => entry.name === item.name)
    const next = new Set(rangeBase)
    for (const entry of orderedObjects.value.slice(
      Math.min(anchorIndex, targetIndex),
      Math.max(anchorIndex, targetIndex) + 1
    )) {
      next.add(entry.name)
    }
    selectedNames.value = next
    rangeSelection = selectedNames.value
    return
  }
  toggleSelection(item)
  selectionAnchor = selectedNames.value.has(item.name) ? item.name : undefined
  rangeSelection = undefined
}

function openOrSelectItem(item: ObjectInfo, event: MouseEvent): Promise<void> | void {
  if (event.shiftKey || event.ctrlKey || event.metaKey) {
    selectItem(item, event)
    return
  }
  selectionAnchor = item.name
  rangeSelection = undefined
  return openItem(item)
}

function selectCheckbox(item: ObjectInfo, event: MouseEvent): void {
  selectItem(item, event)
  const control = event.currentTarget as HTMLElement
  const checkbox = control instanceof HTMLInputElement ? control : control.querySelector('input')!
  // A Shift range can keep this item selected despite the browser toggling the checkbox off.
  checkbox.checked = selectedNames.value.has(item.name)
}

function toggleGroup(group: SelectableGroup): void {
  const next = new Set(selectedNames.value)
  for (const item of group.items) {
    if (group.selection === true) next.delete(item.name)
    else next.add(item.name)
  }
  selectedNames.value = next
}

function fileNameParts(item: ObjectInfo): {
  start: string
  end: string
} {
  if (item.isDirectory) return { start: item.displayName, end: '' }
  const dotIndex = item.displayName.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === item.displayName.length - 1) {
    return { start: item.displayName, end: '' }
  }
  const baseName = item.displayName.slice(0, dotIndex)
  const preservedLength = Math.min(4, Math.max(1, Math.floor(baseName.length / 3)))
  return {
    start: baseName.slice(0, -preservedLength),
    end: item.displayName.slice(dotIndex - preservedLength)
  }
}
</script>

<template>
  <Transition name="file-content" mode="out-in">
    <div
      v-if="showFileLoading && !objects.length"
      key="loading"
      class="file-skeleton-surface"
      role="status"
      :aria-label="t('正在加载文件列表')"
    >
      <template v-if="viewMode === 'list'">
        <div class="table-row table-head">
          <div />
          <div>{{ t('名称') }}</div>
          <div>{{ t('大小') }}</div>
          <div>{{ t('存储类型') }}</div>
          <div>{{ t('修改时间') }}</div>
        </div>
        <div v-for="row in skeletonRows" :key="row" class="table-row skeleton-row">
          <div><span class="skeleton-box is-check" /></div>
          <div class="skeleton-name-cell">
            <span class="skeleton-box is-icon" />
            <span
              class="skeleton-box is-text"
              :style="{ width: `${140 + ((row * 47) % 130)}px` }"
            />
          </div>
          <div><span class="skeleton-box is-short" /></div>
          <div><span class="skeleton-box is-tiny" /></div>
          <div><span class="skeleton-box is-date" /></div>
        </div>
      </template>
      <div v-else class="object-grid">
        <div v-for="row in skeletonRows" :key="row" class="object-card skeleton-card">
          <span class="skeleton-box is-thumb" />
          <div class="skeleton-card-lines">
            <span class="skeleton-box is-text" :style="{ width: `${55 + ((row * 17) % 35)}%` }" />
            <span class="skeleton-box is-short" />
          </div>
        </div>
      </div>
    </div>
    <div
      v-else-if="viewMode === 'list'"
      key="list"
      ref="selectionSurface"
      class="file-table"
      :class="{ 'has-selection-dock': selectedObjects.length > 0 }"
      @pointerdown="startMarquee"
      @click.capture="suppressMarqueeClick"
      @dragstart.prevent
      @click="handleBlankClick"
    >
      <div class="table-row table-head">
        <div>
          <input
            type="checkbox"
            :checked="selectedNames.size === filteredObjects.length && filteredObjects.length > 0"
            @change="toggleAll"
          />
        </div>
        <div>{{ t('名称') }}</div>
        <div>{{ t('大小') }}</div>
        <div>{{ t('存储类型') }}</div>
        <div>{{ t('修改时间') }}</div>
      </div>
      <template v-for="group in selectableGroups" :key="group.key">
        <div v-if="groupMode === 'day'" class="object-group-heading table-group-heading">
          <strong>{{ group.label }}</strong>
          <div
            class="object-group-select"
            role="checkbox"
            tabindex="0"
            :aria-checked="group.selection"
            :aria-label="
              t(
                group.selection === true
                  ? '取消选择「{group}」的 {count} 项'
                  : '选择「{group}」的 {count} 项',
                { group: group.label, count: group.items.length }
              )
            "
            :title="
              group.partial
                ? t('选择范围为此组已加载的 {count} 项', { count: group.items.length })
                : t(group.selection === true ? '取消选择此组全部对象' : '选择此组全部对象')
            "
            @click.stop="toggleGroup(group)"
            @keydown.enter.prevent="toggleGroup(group)"
            @keydown.space.prevent="toggleGroup(group)"
          >
            <component
              :is="
                group.selection === true
                  ? SquareCheck
                  : group.selection === 'mixed'
                    ? SquareMinus
                    : Square
              "
              :size="14"
            />
            {{ group.countLabel }}
          </div>
        </div>
        <div
          v-for="item in group.items"
          :key="item.name"
          class="table-row"
          :data-object-name="item.name"
          :class="{
            selected: selectedNames.has(item.name),
            'favorite-location': isFavoriteDirectory(item),
            'home-location': isHomeDirectory(item)
          }"
          @click="selectItem(item, $event)"
          @contextmenu="openContextMenu($event, item)"
        >
          <div @click.stop>
            <input
              type="checkbox"
              :checked="selectedNames.has(item.name)"
              @click="selectCheckbox(item, $event)"
            />
          </div>
          <div class="file-name">
            <span class="file-icon" :class="getObjectVisual(item).kind">
              <span v-thumbnail="item" class="thumbnail-observer-target" />
              <img
                v-if="
                  settings.showImagePreview &&
                  thumbnailUrls[item.name] &&
                  !failedThumbnailNames.has(item.name)
                "
                :src="thumbnailUrls[item.name]"
                loading="lazy"
                @error="markThumbnailFailed(item.name)"
              />
              <component :is="getObjectVisual(item).icon" v-else :size="18" /> </span
            ><span
              class="file-name-label"
              role="button"
              tabindex="0"
              @click.stop="openOrSelectItem(item, $event)"
              @keydown.enter.stop="openItem(item)"
              >{{ item.displayName }}</span
            >
            <span v-if="isFavoriteDirectory(item) || isHomeDirectory(item)" class="location-tags">
              <span v-if="isFavoriteDirectory(item)" class="location-tag favorite">
                <Star :size="11" fill="currentColor" />{{ t('收藏') }}
              </span>
              <span v-if="isHomeDirectory(item)" class="location-tag home">
                <Home :size="11" />{{ t('首页') }}
              </span>
            </span>
            <div class="row-quick-actions" @click.stop>
              <AppTooltip v-if="!item.isDirectory" :label="t('获取地址')" side="top">
                <div
                  v-keyboard-click
                  class="row-quick-btn"
                  role="button"
                  tabindex="0"
                  :aria-label="`${t('获取地址')}：${item.displayName}`"
                  @click="triggerRowAction(item, 'share')"
                >
                  <Link :size="14" />
                </div>
              </AppTooltip>
              <AppTooltip :label="t('下载')" side="top">
                <div
                  v-keyboard-click
                  class="row-quick-btn"
                  role="button"
                  tabindex="0"
                  :aria-label="`${t('下载')}：${item.displayName}`"
                  @click="triggerRowAction(item, 'download')"
                >
                  <Download :size="14" />
                </div>
              </AppTooltip>
              <AppTooltip :label="t('更多')" side="top">
                <div
                  v-keyboard-click
                  class="row-quick-btn"
                  role="button"
                  tabindex="0"
                  :aria-label="`${t('更多')}：${item.displayName}`"
                  @click="openContextMenu($event, item)"
                >
                  <MoreHorizontal :size="14" />
                </div>
              </AppTooltip>
            </div>
          </div>
          <div class="object-size-metadata">
            <span>{{ item.isDirectory ? '—' : formatSize(item.size) }}</span>
            <span
              v-if="settings.showImageResolution && imageDimensions[item.name]"
              class="image-resolution"
            >
              {{ imageDimensions[item.name].width }}×{{ imageDimensions[item.name].height }}
            </span>
          </div>
          <div>{{ storageClassLabel(item.storageClass) }}</div>
          <div>
            {{ item.lastModified ? new Date(item.lastModified).toLocaleString() : '—' }}
          </div>
        </div>
      </template>
      <div v-if="searchKeyword && searchingObjects && !filteredObjects.length" class="file-loading">
        <LoaderCircle :size="30" />
        <span>{{ t('正在搜索当前目录全部对象') }}</span>
      </div>
      <div v-else-if="showEmpty" class="empty-state">
        <div class="empty-icon"><Folder :size="42" /></div>
        <strong>{{ searchKeyword ? t('未找到匹配对象') : t('当前目录为空') }}</strong>
        <span>{{ searchKeyword ? t('请尝试其他关键词') : t('上传文件或新建文件夹开始使用') }}</span>
        <div v-if="!searchKeyword" class="mt-4 flex justify-center gap-3">
          <AppButton
            :label="t('新建文件夹')"
            :icon="FolderPlus"
            tone="default"
            @click="openModal('create-folder')"
          />
          <AppButton
            :label="t('上传文件')"
            :icon="Upload"
            tone="primary"
            @click="upload('files')"
          />
        </div>
      </div>
      <div
        v-if="hasMoreObjects && !searchKeyword"
        class="load-more"
        role="button"
        tabindex="0"
        @click.stop="loadObjects(true)"
        @keydown.enter.prevent="loadObjects(true)"
        @keydown.space.prevent="loadObjects(true)"
      >
        {{ t('加载更多') }}
      </div>
      <div v-if="marqueeStyle" class="object-selection-marquee" :style="marqueeStyle" />
    </div>
    <div
      v-else
      key="grid"
      ref="selectionSurface"
      class="object-grid-scroll"
      :class="{ 'has-selection-dock': selectedObjects.length > 0 }"
      @pointerdown="startMarquee"
      @click.capture="suppressMarqueeClick"
      @dragstart.prevent
      @click="handleBlankClick"
    >
      <div v-if="filteredObjects.length" class="object-groups">
        <section v-for="group in selectableGroups" :key="group.key" class="object-group">
          <div v-if="groupMode === 'day'" class="object-group-heading">
            <strong>{{ group.label }}</strong>
            <div
              class="object-group-select"
              role="checkbox"
              tabindex="0"
              :aria-checked="group.selection"
              :aria-label="
                t(
                  group.selection === true
                    ? '取消选择「{group}」的 {count} 项'
                    : '选择「{group}」的 {count} 项',
                  { group: group.label, count: group.items.length }
                )
              "
              :title="
                group.partial
                  ? t('选择范围为此组已加载的 {count} 项', { count: group.items.length })
                  : t(group.selection === true ? '取消选择此组全部对象' : '选择此组全部对象')
              "
              @click.stop="toggleGroup(group)"
              @keydown.enter.prevent="toggleGroup(group)"
              @keydown.space.prevent="toggleGroup(group)"
            >
              <component
                :is="
                  group.selection === true
                    ? SquareCheck
                    : group.selection === 'mixed'
                      ? SquareMinus
                      : Square
                "
                :size="14"
              />
              {{ group.countLabel }}
            </div>
          </div>
          <div class="object-grid">
            <div
              v-for="item in group.items"
              :key="item.name"
              class="object-card"
              :data-object-name="item.name"
              :class="{
                selected: selectedNames.has(item.name),
                'favorite-location': isFavoriteDirectory(item),
                'home-location': isHomeDirectory(item)
              }"
              role="button"
              tabindex="0"
              @click="openOrSelectItem(item, $event)"
              @keydown.enter="openItem(item)"
              @keydown.space.prevent="openItem(item)"
              @contextmenu="openContextMenu($event, item)"
            >
              <div
                class="object-card-check"
                @click.stop="selectCheckbox(item, $event)"
                @keydown.stop
              >
                <input type="checkbox" :checked="selectedNames.has(item.name)" />
              </div>
              <div class="object-preview" :class="getObjectVisual(item).kind">
                <span v-thumbnail="item" class="thumbnail-observer-target" />
                <img
                  v-if="
                    settings.showImagePreview &&
                    thumbnailUrls[item.name] &&
                    !failedThumbnailNames.has(item.name)
                  "
                  :src="thumbnailUrls[item.name]"
                  :alt="item.displayName"
                  loading="lazy"
                  @error="markThumbnailFailed(item.name)"
                />
                <component :is="getObjectVisual(item).icon" v-else :size="44" />
              </div>
              <div class="object-info">
                <strong class="object-grid-name" :title="item.displayName">
                  <span class="object-grid-name-start">{{ fileNameParts(item).start }}</span>
                  <span class="object-grid-name-end">{{ fileNameParts(item).end }}</span>
                </strong>
                <span
                  class="object-grid-metadata"
                  :class="{
                    'has-resolution': settings.showImageResolution && imageDimensions[item.name]
                  }"
                >
                  <template v-if="item.isDirectory">
                    <span>{{ t('文件夹') }}</span>
                    <span v-if="isFavoriteDirectory(item)" class="location-tag favorite">
                      <Star :size="11" fill="currentColor" />{{ t('收藏') }}
                    </span>
                    <span v-if="isHomeDirectory(item)" class="location-tag home">
                      <Home :size="11" />{{ t('首页') }}
                    </span>
                  </template>
                  <template v-else>
                    <span class="object-grid-size">{{ formatSize(item.size) }}</span>
                    <span class="object-grid-type">
                      <span>·</span>
                      <span class="uppercase">{{ getFileExtension(item.name) }}</span>
                    </span>
                    <template v-if="settings.showImageResolution && imageDimensions[item.name]">
                      <span class="object-grid-resolution">
                        <span>·</span>
                        <span class="image-resolution">
                          {{ imageDimensions[item.name].width }}×{{
                            imageDimensions[item.name].height
                          }}
                        </span>
                      </span>
                    </template>
                  </template>
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>
      <div v-else-if="searchKeyword && searchingObjects" class="file-loading">
        <LoaderCircle :size="30" />
        <span>{{ t('正在搜索当前目录全部对象') }}</span>
      </div>
      <div v-else-if="showEmpty" class="empty-state">
        <div class="empty-icon"><Folder :size="42" /></div>
        <strong>{{ searchKeyword ? t('未找到匹配对象') : t('当前目录为空') }}</strong>
        <span>{{ searchKeyword ? t('请尝试其他关键词') : t('上传文件或新建文件夹开始使用') }}</span>
        <div v-if="!searchKeyword" class="mt-4 flex justify-center gap-3">
          <AppButton
            :label="t('新建文件夹')"
            :icon="FolderPlus"
            tone="default"
            @click="openModal('create-folder')"
          />
          <AppButton
            :label="t('上传文件')"
            :icon="Upload"
            tone="primary"
            @click="upload('files')"
          />
        </div>
      </div>
      <div
        v-if="hasMoreObjects && !searchKeyword"
        class="load-more"
        role="button"
        tabindex="0"
        @click.stop="loadObjects(true)"
        @keydown.enter.prevent="loadObjects(true)"
        @keydown.space.prevent="loadObjects(true)"
      >
        {{ t('加载更多') }}
      </div>
      <div v-if="marqueeStyle" class="object-selection-marquee" :style="marqueeStyle" />
    </div>
  </Transition>
  <Transition name="selection-dock">
    <div
      v-if="selectedObjects.length > 0"
      class="floating-selection-dock"
      role="region"
      :aria-label="t('已选 {count} 项', { count: selectedObjects.length })"
    >
      <span class="selection-dock-count">
        {{ t('已选 {count} 项', { count: selectedObjects.length }) }}
      </span>
      <span class="selection-dock-divider" aria-hidden="true" />
      <div
        v-keyboard-click
        class="selection-dock-btn"
        role="button"
        tabindex="0"
        :aria-label="`${t('批量操作')}：${t('下载')}`"
        @click="handleObjectAction('download')"
      >
        <Download :size="14" />
        <span>{{ t('下载') }}</span>
      </div>
      <div
        v-keyboard-click
        class="selection-dock-btn"
        role="button"
        tabindex="0"
        :aria-label="`${t('批量操作')}：${t('复制')}`"
        @click="handleObjectAction('copy')"
      >
        <Copy :size="14" />
        <span>{{ t('复制') }}</span>
      </div>
      <div
        v-keyboard-click
        class="selection-dock-btn"
        role="button"
        tabindex="0"
        :aria-label="`${t('批量操作')}：${t('移动')}`"
        @click="handleObjectAction('move')"
      >
        <Move :size="14" />
        <span>{{ t('移动') }}</span>
      </div>
      <div
        v-if="selectedShareCount > 0"
        v-keyboard-click
        class="selection-dock-btn"
        role="button"
        tabindex="0"
        :aria-label="`${t('批量操作')}：${t(selectedShareCount > 1 ? '批量复制链接' : '获取地址')}`"
        @click="handleObjectAction('share')"
      >
        <Link :size="14" />
        <span>{{ t(selectedShareCount > 1 ? '链接' : '获取地址') }}</span>
      </div>
      <span class="selection-dock-divider" aria-hidden="true" />
      <div
        v-keyboard-click
        class="selection-dock-btn is-danger"
        role="button"
        tabindex="0"
        :aria-label="`${t('批量操作')}：${t('删除')}`"
        @click="handleObjectAction('delete')"
      >
        <Trash2 :size="14" />
        <span>{{ t('删除') }}</span>
      </div>
      <AppTooltip :label="t('取消选择')" side="top">
        <div
          v-keyboard-click
          class="selection-dock-close"
          role="button"
          tabindex="0"
          :aria-label="t('取消选择')"
          @click="clearSelection"
        >
          <X :size="14" />
        </div>
      </AppTooltip>
    </div>
  </Transition>
  <div v-if="dragActive && currentBucket" class="drop-overlay">
    <div class="drop-overlay-card">
      <div class="drop-overlay-icon"><Upload :size="24" /></div>
      <strong>{{ t('释放后上传到当前目录') }}</strong>
      <span class="drop-overlay-target">oss://{{ currentBucket.name }}/{{ prefix }}</span>
    </div>
  </div>
</template>
