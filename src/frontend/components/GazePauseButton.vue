<template>
  <eye-button
    lock
    color="accent"
    class="gaze-pause"
    :class="{ 'gaze-pause--paused': !enabled }"
    :disabled="disabled || store.ui.gazeSuspended"
    :aria-label="enabled ? 'Приостановить управление' : 'Возобновить управление'"
    :aria-pressed="!enabled"
    @click="store.updateButton({ enabled: !enabled })"
  >
    <template v-if="compact">
      <typing-icon :name="enabled ? 'pause' : 'resume'" />
      <small>{{ enabled ? "Пауза" : "Продолжить" }}</small>
    </template>
    <template v-else>
      <v-icon>{{ enabled ? "mdi-pause" : "mdi-play" }}</v-icon>
      <span>{{ enabled ? "Пауза" : "Продолжить" }}</span>
    </template>
    <strong v-if="!enabled" role="status">На паузе</strong>
  </eye-button>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useLooksStore } from "@/frontend/store";
import EyeButton from "./EyeButton.vue";
import TypingIcon from "./TypingIcon.vue";

defineProps<{ disabled?: boolean; compact?: boolean }>();
const store = useLooksStore();
const enabled = computed(() => store.button.enabled);
</script>

<style scoped>
.gaze-pause span,
.gaze-pause strong {
  display: block;
  font-size: clamp(12px, 1.2vw, 18px);
  margin-top: 8px;
  overflow-wrap: anywhere;
}
.gaze-pause--paused {
  box-shadow: inset 0 0 0 3px rgb(var(--v-theme-primary));
}
</style>
