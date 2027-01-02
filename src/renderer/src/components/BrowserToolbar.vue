<script setup lang="ts">
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  CalendarClock,
  CalendarDays,
  CaseSensitive,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Download,
  FileType2,
  FolderPlus,
  FolderUp,
  LayoutGrid,
  Link,
  List,
  ListTree,
  Search,
  Square,
  SquareCheck,
  Ungroup,
  Upload,
  Weight,
  X
} from '@lucide/vue'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { AppController } from '../composables/useAppController'
import { t } from '../i18n'
import AppButton from './AppButton.vue'
import AppTooltip from './AppTooltip.vue'

const props = defineProps<{ controller: AppController }>()
const {
  showUploadActions,
  copyBuffer,
  selectedNames,
  hasMoreObjects,
  searchText,
  searchKeyword,
  searchingObjects,
  searchScannedCount,
  searchError,
  totalCountsLoading,
  totalCountsError,
  viewMode,
  sortField,
  sortDirection,
  groupMode,
  selectedObjects,
  filteredObjects,
  pageCounts,
  setSortField,
  setSortDirection,
  setGroupMode,
  setViewMode,
  toggleAll,
  canPaste,
  toggleUploadActions,
  selectUpload,
  openModal,
  copySelected,
  pasteToCurrentDirectory,
  downloadSelected
} = props.controller

type ToolbarMenu = 'group' | 'sort' | 'direction' | null
const openMenu = ref<ToolbarMenu>(null)
const searchInput = ref<HTMLInputElement | null>(null)

function toggleMenu(menu: Exclude<ToolbarMenu, null>): void {
  if (openMenu.value === menu) {
    openMenu.value = null
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  } else {
    openMenu.value = menu
  }
}

function closeMenus(): void {
  openMenu.value = null
}

function chooseGroup(mode: 'none' | 'day'): void {
  setGroupMode(mode)
  closeMenus()
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

function chooseSort(field: 'name' | 'modified' | 'type' | 'size'): void {
  setSortField(field)
  closeMenus()
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

function chooseDirection(direction: 'asc' | 'desc'): void {
  setSortDirection(direction)
  closeMenus()
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

function clearSearch(): void {
  searchText.value = ''
  searchInput.value?.focus()
}

function handlePointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null
  if (!target?.closest('.sort-actions')) closeMenus()
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && openMenu.value) {
    closeMenus()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }
}

function handleFocusSearch(): void {
  searchInput.value?.focus()
  searchInput.value?.select()
}

onMounted(() => {
  document.addEventListener('pointerdown', handlePointerDown)
  document.addEventListener('keydown', handleKeydown)
  window.addEventListener('oss-browser:focus-search', handleFocusSearch)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handlePointerDown)
  document.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('oss-browser:focus-search', handleFocusSearch)
})
</script>

<template>
  <div class="toolbar">
    <div class="more-actions upload-actions" :class="{ open: showUploadActions }">
      <AppButton
        :label="t('上传')"
        :icon="Upload"
        :end-icon="ChevronDown"
        tone="primary"
        @click="toggleUploadActions"
      />
      <div class="more-menu upload-menu invisible pointer-events-none opacity-0">
        <div @click="selectUpload('files')"><Upload :size="15" />{{ t('上传文件') }}</div>
        <div @click="selectUpload('folder')"><FolderUp :size="15" />{{ t('上传文件夹') }}</div>
      </div>
    </div>
    <AppButton :label="t('新建文件夹')" :icon="FolderPlus" @click="openModal('create-folder')" />
    <div class="toolbar-divider" />
    <AppButton
      :label="
        t(
          selectedNames.size === filteredObjects.length && filteredObjects.length > 0
            ? '取消全选'
            : '全选'
        )
      "
      :title="
        hasMoreObjects && !searchKeyword
          ? t('选择范围为已加载的 {count} 项', { count: filteredObjects.length })
          : undefined
      "
      :icon="
        selectedNames.size === filteredObjects.length && filteredObjects.length > 0
          ? SquareCheck
          : Square
      "
      @click="toggleAll"
    />
    <div class="toolbar-divider" />
    <AppButton
      :label="t('下载')"
      :icon="Download"
      :disabled="!selectedObjects.length"
      @click="downloadSelected"
    />
    <AppButton
      :label="t('复制')"
      :icon="Copy"
      :disabled="!selectedObjects.length"
      @click="copySelected"
    />
    <AppTooltip
      v-if="selectedObjects.filter((item) => !item.isDirectory).length > 1"
      :label="t('批量复制链接')"
    >
      <AppButton
        label=""
        :aria-label="t('批量复制链接')"
        :icon="Link"
        @click="openModal('share')"
      />
    </AppTooltip>
    <div v-if="copyBuffer" class="paste-group">
      <AppButton
        :label="t('粘贴到此处')"
        :icon="ClipboardPaste"
        tone="primary"
        :disabled="!canPaste"
        @click="pasteToCurrentDirectory"
      />
      <AppTooltip :label="t('取消复制')">
        <div
          v-keyboard-click
          class="paste-cancel"
          role="button"
          tabindex="0"
          @click="copyBuffer = null"
        >
          <X :size="16" />
        </div>
      </AppTooltip>
    </div>
    <div class="toolbar-spacer" />
    <div class="page-counts" :title="searchError || totalCountsError">
      <span v-if="totalCountsLoading">{{ t('正在统计全部对象…') }}</span>
      <span v-else-if="totalCountsError">{{ t('对象总数统计失败') }}</span>
      <span v-else>{{ t('{directories} 个文件夹，{files} 个文件', pageCounts) }}</span>
      <span v-if="searchKeyword" class="search-count-status">
        ·
        <template v-if="searchingObjects">
          {{ t('正在搜索，已扫描 {count} 个对象', { count: searchScannedCount }) }}
        </template>
        <template v-else-if="searchError">{{ t('搜索中断，结果不完整') }}</template>
        <template v-else>
          {{ t('找到 {count} 个结果', { count: filteredObjects.length }) }}
        </template>
      </span>
    </div>
    <div class="search-wrap toolbar-search">
      <Search :size="14" />
      <input
        ref="searchInput"
        v-model="searchText"
        :placeholder="t('搜索当前目录')"
        @keydown.escape.stop="searchText && clearSearch()"
      />
      <div
        v-if="searchText"
        v-keyboard-click
        class="search-clear"
        role="button"
        tabindex="0"
        :aria-label="t('清空')"
        @click="clearSearch"
      >
        <X :size="13" />
      </div>
    </div>
    <div class="more-actions sort-actions" :class="{ open: openMenu === 'group' }">
      <AppTooltip :label="t('分组方式')">
        <div
          v-keyboard-click
          class="sort-trigger"
          :class="{ 'is-active': openMenu === 'group', 'has-indicator': groupMode !== 'none' }"
          role="button"
          tabindex="0"
          :aria-label="t('分组方式')"
          :aria-expanded="openMenu === 'group'"
          @click.stop="toggleMenu('group')"
        >
          <CalendarDays v-if="groupMode === 'day'" :size="16" />
          <ListTree v-else :size="16" />
        </div>
      </AppTooltip>
      <div class="more-menu sort-menu group-menu" @mousedown.prevent>
        <div :class="{ active: groupMode === 'none' }" @click="chooseGroup('none')">
          <Ungroup :size="15" />{{ t('不分组')
          }}<Check v-if="groupMode === 'none'" class="sort-check" :size="14" />
        </div>
        <div :class="{ active: groupMode === 'day' }" @click="chooseGroup('day')">
          <CalendarDays :size="15" />{{ t('按修改日期分组')
          }}<Check v-if="groupMode === 'day'" class="sort-check" :size="14" />
        </div>
      </div>
    </div>
    <div class="more-actions sort-actions" :class="{ open: openMenu === 'sort' }">
      <AppTooltip :label="t('排序字段')">
        <div
          v-keyboard-click
          class="sort-trigger"
          :class="{ 'is-active': openMenu === 'sort', 'has-indicator': sortField !== 'name' }"
          role="button"
          tabindex="0"
          :aria-label="t('排序字段')"
          :aria-expanded="openMenu === 'sort'"
          @click.stop="toggleMenu('sort')"
        >
          <CaseSensitive v-if="sortField === 'name'" :size="16" />
          <CalendarClock v-else-if="sortField === 'modified'" :size="16" />
          <FileType2 v-else-if="sortField === 'type'" :size="16" />
          <Weight v-else :size="16" />
        </div>
      </AppTooltip>
      <div class="more-menu sort-menu" @mousedown.prevent>
        <div :class="{ active: sortField === 'name' }" @click="chooseSort('name')">
          <CaseSensitive :size="15" />{{ t('名称')
          }}<Check v-if="sortField === 'name'" class="sort-check" :size="14" />
        </div>
        <div :class="{ active: sortField === 'modified' }" @click="chooseSort('modified')">
          <CalendarClock :size="15" />{{ t('修改时间')
          }}<Check v-if="sortField === 'modified'" class="sort-check" :size="14" />
        </div>
        <div :class="{ active: sortField === 'type' }" @click="chooseSort('type')">
          <FileType2 :size="15" />{{ t('类型')
          }}<Check v-if="sortField === 'type'" class="sort-check" :size="14" />
        </div>
        <div :class="{ active: sortField === 'size' }" @click="chooseSort('size')">
          <Weight :size="15" />{{ t('大小')
          }}<Check v-if="sortField === 'size'" class="sort-check" :size="14" />
        </div>
      </div>
    </div>
    <div class="more-actions sort-actions" :class="{ open: openMenu === 'direction' }">
      <AppTooltip :label="t('排序方向')">
        <div
          v-keyboard-click
          class="sort-trigger"
          :class="{ 'is-active': openMenu === 'direction' }"
          role="button"
          tabindex="0"
          :aria-label="t('排序方向')"
          :aria-expanded="openMenu === 'direction'"
          @click.stop="toggleMenu('direction')"
        >
          <ArrowDownWideNarrow v-if="sortDirection === 'desc'" :size="16" />
          <ArrowUpNarrowWide v-else :size="16" />
        </div>
      </AppTooltip>
      <div class="more-menu sort-menu direction-sort-menu" @mousedown.prevent>
        <div :class="{ active: sortDirection === 'asc' }" @click="chooseDirection('asc')">
          <ArrowUpNarrowWide :size="15" />{{ t('升序')
          }}<Check v-if="sortDirection === 'asc'" class="sort-check" :size="14" />
        </div>
        <div :class="{ active: sortDirection === 'desc' }" @click="chooseDirection('desc')">
          <ArrowDownWideNarrow :size="15" />{{ t('降序')
          }}<Check v-if="sortDirection === 'desc'" class="sort-check" :size="14" />
        </div>
      </div>
    </div>
    <div
      class="view-switch t-tabs"
      data-count="2"
      :data-active="viewMode === 'list' ? '0' : '1'"
      :aria-label="t('文件显示方式')"
    >
      <AppTooltip :label="t('列表模式')">
        <div
          v-keyboard-click
          :class="{ active: viewMode === 'list' }"
          role="button"
          tabindex="0"
          :aria-label="t('列表模式')"
          @click="setViewMode('list')"
        >
          <List :size="16" />
        </div>
      </AppTooltip>
      <AppTooltip :label="t('图标模式')">
        <div
          v-keyboard-click
          :class="{ active: viewMode === 'grid' }"
          role="button"
          tabindex="0"
          :aria-label="t('图标模式')"
          @click="setViewMode('grid')"
        >
          <LayoutGrid :size="16" />
        </div>
      </AppTooltip>
    </div>
  </div>
</template>
