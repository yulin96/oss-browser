<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Folder,
  FolderPlus,
  Home,
  LoaderCircle,
  Square,
  SquareCheck,
  SquareMinus,
  Star,
  Upload
} from '@lucide/vue'
import type { ObjectInfo } from '../../../shared/types'
import { objectGroupKey } from '../../../shared/object-groups'
import type { AppController } from '../composables/useAppController'
import { useMarqueeSelection } from '../composables/useMarqueeSelection'
import { locale, storageClassLabel, t } from '../i18n'
import AppButton from './AppButton.vue'

const props = defineProps<{ controller: AppController }>()
const {
  getObjectVisual,
  openModal,
  dragActive,
  settings,
  fileBrowser,
  currentBucket,
  objects,
  hasMoreObjects,
  selectedNames,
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
    <div v-if="showFileLoading && !objects.length" key="loading" class="file-loading" role="status">
      <LoaderCircle :size="30" />
      <span>{{ t('正在加载文件列表') }}</span>
    </div>
    <div
      v-else-if="viewMode === 'list'"
      key="list"
      ref="selectionSurface"
      class="file-table"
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
  <div v-if="dragActive && currentBucket" class="drop-overlay">
    {{ t('释放后上传到当前目录') }}
  </div>
</template>
