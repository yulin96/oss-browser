<script setup lang="ts">
import type { AppPlatform } from '../../../shared/types'
import appIcon from '../assets/icon.png'
import WindowControls from './WindowControls.vue'

defineProps<{ platform: AppPlatform }>()
</script>

<template>
  <header data-tauri-drag-region class="window-titlebar" :class="`is-${platform}`">
    <div data-tauri-drag-region class="window-titlebar-brand">
      <img data-tauri-drag-region draggable="false" :src="appIcon" alt="" />
      <span data-tauri-drag-region>OSS Browser</span>
    </div>
    <WindowControls :platform="platform" />
  </header>
</template>
