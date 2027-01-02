<script setup lang="ts">
import { cn } from '@/lib/utils'
import { reactiveOmit } from '@vueuse/core'
import type { TooltipContentEmits, TooltipContentProps } from 'reka-ui'
import { TooltipArrow, TooltipContent, TooltipPortal, useForwardPropsEmits } from 'reka-ui'
import type { HTMLAttributes } from 'vue'

defineOptions({
  inheritAttrs: false
})

const props = withDefaults(
  defineProps<TooltipContentProps & { class?: HTMLAttributes['class'] }>(),
  {
    sideOffset: 4
  }
)

const emits = defineEmits<TooltipContentEmits>()

const delegatedProps = reactiveOmit(props, 'class')
const forwarded = useForwardPropsEmits(delegatedProps, emits)
</script>

<template>
  <TooltipPortal>
    <TooltipContent
      data-slot="tooltip-content"
      v-bind="{ ...forwarded, ...$attrs }"
      :class="
        cn(
          'animate-in fade-in-0 zoom-in-95 duration-150 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:duration-75 motion-reduce:animate-none z-[1200] w-fit rounded-[7px] bg-[#161e2b] px-2.5 py-1 text-[11.5px] font-medium text-balance text-white shadow-md dark:border dark:border-white/10 dark:bg-[#232f42]',
          props.class
        )
      "
    >
      <slot />

      <TooltipArrow
        class="size-2 translate-y-[calc(-50%_-_1px)] rotate-45 rounded-[2px] bg-[#161e2b] fill-[#161e2b] dark:bg-[#232f42] dark:fill-[#232f42]"
      />
    </TooltipContent>
  </TooltipPortal>
</template>
