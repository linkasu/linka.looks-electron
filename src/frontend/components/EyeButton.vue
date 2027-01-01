<template>
  <component
    :is="preview ? 'div' : 'button'"
    class="eyebtn"
    :class="{
      eye: (buttonEnabled || (lock && !disabled)) && !editor && !preview,
      isInside,
      lock,
      preview
    }"
    :type="preview ? undefined : 'button'"
    :data-eye-disabled="props.eyeDisabled ? '1' : null"
    :style="{
      background: color ? `rgb(var(--v-theme-${color}))` : undefined,
      color: color ? `rgb(var(--v-theme-on-${color}))` : undefined,
      borderWidth
    }"
    :disabled="preview ? undefined : nativeDisabled"
    @click.capture="guardMouseClick"
    @click="click()"
    @eye-enter="onEyeEnter"
    @eye-exit="onExit"
  >
    <slot />
    <div
      v-if="!preview && (isInside || (!buttonEnabled && !lock))"
      class="overlay"
      :class="{ disabled: !buttonEnabled && !lock }"
      aria-hidden="true"
    >
      <div
        v-if="showProgress"
        class="progress-bar"
        :class="{ 'dwell-decoration': decorationEnabled }"
        :style="{ '--seconds': seconds }"
      >
        <div v-if="activeIndicator === 'circle'" class="dwell-circle" />
        <div v-else class="dwell-fill" />
        <span class="sr-only">Выбор взглядом</span>
      </div>
    </div>
    <div
      v-if="activeFeedback !== null"
      :key="activeFeedback"
      class="activation-feedback"
      aria-hidden="true"
    />
  </component>
</template>

<script lang="ts" setup>
import { ref, onMounted, onBeforeUnmount, computed, watch } from "vue";
import { useLooksStore } from "@/frontend/store";
import type { DwellIndicatorMode } from "@/frontend/store/LINKaStore";

interface IEyeButtonProps {
  disabled?: boolean;
  lock?: boolean;
  color?: string;
  path?: boolean;
  editor?: boolean;
  eyeDisabled?: boolean;
  preview?: boolean;
}

const props = withDefaults(defineProps<IEyeButtonProps>(), {
  disabled: false,
  lock: false,
  path: false,
  eyeDisabled: false
});

const store = useLooksStore();

const isInside = ref(false);
const showProgress = ref(false);
const activeIndicator = ref<DwellIndicatorMode>("inward");
const reducedMotion = ref(false);
const decorationEnabled = computed(() => store.button.animation && !reducedMotion.value);
const activeFeedback = ref<number | null>(null);
let activationRevision = 0;
let feedbackTimeout: ReturnType<typeof setTimeout> | undefined;
let motionPreference: MediaQueryList | undefined;
const borderWidth = computed(() => {
  return store.button.borders + "px";
});

const buttonTimeout = computed(() => {
  return store.button.timeout;
});

onMounted(() => {
  if (typeof window.matchMedia !== "function") return;
  motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotion.value = motionPreference.matches;
  motionPreference.addEventListener("change", onMotionChange);
});

onBeforeUnmount(() => {
  clearFeedback();
  motionPreference?.removeEventListener("change", onMotionChange);
});

const buttonEnabled = computed(() => {
  if (props.editor) {
    return !props.disabled;
  }
  return store.button.enabled && !props.disabled;
});

const nativeDisabled = computed(() => {
  if (props.lock) return props.disabled;
  return !buttonEnabled.value;
});

watch(
  [nativeDisabled, () => props.preview, () => props.editor],
  ([disabled, preview, editor]) => {
    if (disabled || preview || editor) {
      onExit();
      clearFeedback();
    }
  },
  { flush: "sync" }
);

watch(
  decorationEnabled,
  (enabled) => {
    if (!enabled) clearFeedback();
  },
  { flush: "sync" }
);

const seconds = computed(() => {
  return buttonTimeout.value / 1000 + "s";
});

function onExit() {
  isInside.value = false;
  showProgress.value = false;
}

function onEyeEnter(event: Event) {
  if (props.editor || props.preview || nativeDisabled.value) return;
  onEnter(!!(event as CustomEvent).detail.eye);
}

function onMotionChange(event: MediaQueryListEvent) {
  reducedMotion.value = event.matches;
}

function clearFeedback() {
  clearTimeout(feedbackTimeout);
  feedbackTimeout = undefined;
  activeFeedback.value = null;
}

function onEnter(eye: boolean) {
  if (eye && props.eyeDisabled) return;
  if (eye && !store.button.eyeSelect && !props.lock) return;
  if (!eye && !store.button.keyboardActivation && !store.button.joystickActivation) return;
  if (!isInside.value) {
    activeIndicator.value = store.button.dwellIndicator === "circle" ? "circle" : "inward";
  }
  isInside.value = true;
  showProgress.value = (store.button.eyeActivation || props.lock) && eye;
}

function guardMouseClick(event: Event) {
  // PageWatcher emits CustomEvent; zero-detail clicks preserve keyboard/assistive activation.
  if (event instanceof MouseEvent && event.detail > 0 && store.button.mouseActivation === false) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

function click() {
  onExit();
  if (!props.preview && !props.editor && !nativeDisabled.value && decorationEnabled.value) {
    clearFeedback();
    const revision = ++activationRevision;
    activeFeedback.value = revision;
    feedbackTimeout = setTimeout(() => {
      if (activeFeedback.value === revision) clearFeedback();
    }, 240);
  }
  if (props.preview || !store.button.clickSound) return;
  const el = document.getElementById("button_audio") as HTMLAudioElement;
  el.currentTime = 0;
  el.play();
}
</script>

<style scoped>
.overlay {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  border-radius: inherit;
}

.disabled {
  background: rgba(83, 103, 97, 0.08);
}

.activation-feedback {
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-radius: inherit;
  background: rgba(var(--v-theme-primary), 0.12);
  box-shadow: inset 0 0 0 4px rgba(var(--v-theme-primary), 0.65);
  animation: activation-feedback 240ms ease-out forwards;
}

@keyframes activation-feedback {
  from {
    opacity: 1;
  }
  to {
    opacity: 0;
  }
}

.eyebtn {
  position: relative;
  border: 1px solid rgb(var(--v-theme-secondary));
  overflow: hidden;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
  border-radius: 3px;
  container-type: size;
}

.isInside {
  box-shadow: inset 0 0 0 3px rgb(var(--v-theme-primary));
}

.eyebtn:disabled {
  cursor: default;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

canvas {
  position: absolute;
  left: 0;
  top: 0;
}

@keyframes progress {
  from {
    inset: 0;
    border-radius: 0;
  }
  50% {
    inset: calc(50% - 25cqmin);
    border-radius: 50%;
  }
  to {
    inset: 50%;
    border-radius: 50%;
  }
}

.progress-bar {
  position: absolute;
  inset: 0;
  border-radius: inherit;
}

.dwell-decoration {
  animation: dwell-fade var(--seconds) linear forwards;
}

@keyframes dwell-fade {
  0%,
  75% {
    opacity: 1;
  }
  to {
    opacity: 0.35;
  }
}

.dwell-fill {
  position: absolute;
  box-shadow: 0 0 0 100vmax rgba(var(--v-theme-primary), 0.4);
  animation: progress 1s forwards;
  animation-duration: var(--seconds);
  animation-timing-function: linear;
}

@property --circle-progress {
  syntax: "<number>";
  initial-value: 0;
  inherits: false;
}

@keyframes circle-progress {
  to {
    --circle-progress: 100;
  }
}

.dwell-circle {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 80cqmin;
  height: 80cqmin;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background: conic-gradient(
    rgba(var(--v-theme-primary), 0.5) calc(var(--circle-progress) * 1%),
    transparent 0
  );
  mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2px));
  animation: circle-progress var(--seconds) linear forwards;
}
</style>
