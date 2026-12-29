<template>
  <eye-button
    :disabled="disabled"
    :eye-disabled="eyeDisabled"
    :editor="editor"
    :preview="preview"
    :aria-label="cardLabel"
    :title="cardLabel"
  >
    <span v-if="stepNumber" class="sequence-step" aria-hidden="true">{{ stepNumber }}</span>
    <div v-if="dot" class="dot" aria-label="Есть связь" />
    <v-icon v-if="card.cardType === CardTypes.NewCard"> mdi-plus </v-icon>
    <div v-else class="content">
      <div class="cardContainer" align-center>
        <canvas
          v-if="card.cardType === CardTypes.AudioCard && cardHasGIF(card)"
          ref="canvasRef"
          :class="animation ? 'canvas img_hidden' : 'canvas'"
        />
        <div ref="clearfixRef" class="canvasClearfix" />
        <div
          v-if="card.cardType === CardTypes.AudioCard"
          :class="animation || !cardHasGIF(card) ? 'img' : 'img img_hidden'"
          :style="{ '--image': image }"
        />
        <h1 v-if="card.cardType === CardTypes.SpaceCard" class="img">⎵</h1>
      </div>
      <div v-if="card.cardType === CardTypes.AudioCard" class="text">
        <span :style="{ fontSize: `${titleFontSize}px`, fontWeight: fontBold ? 700 : 400 }">
          {{ card.title }}
        </span>
      </div>
    </div>
  </eye-button>
</template>

<script lang="ts" setup>
import type { Ref } from "vue";
import { ref, computed, onUnmounted, watch } from "vue";
import { useLooksStore } from "@/frontend/store";

import EyeButton from "@/frontend/components/EyeButton.vue";
import type { Card } from "@/common/interfaces/ConfigFile";
import { CardType } from "@/common/interfaces/ConfigFile";
import { storageService } from "@/frontend/services/card-storage-service";

interface ISetGridButtonProps {
  card: Card;
  file: string;
  dot?: boolean;
  editor?: boolean;
  disabled?: boolean;
  eyeDisabled?: boolean;
  preview?: boolean;
  stepNumber?: number;
}

const props = withDefaults(defineProps<ISetGridButtonProps>(), {
  dot: false,
  editor: false,
  disabled: false,
  eyeDisabled: false
});

const CardTypes = CardType;
const cardLabel = computed(() => {
  if (props.card.cardType === CardType.NewCard) return "Добавить карточку";
  if (props.card.cardType === CardType.SpaceCard) return "Пробел";
  if (props.card.cardType === CardType.EmptyCard) return "Пустая карточка";
  const title = props.card.title || "Карточка без названия";
  return props.stepNumber ? `${title}. Шаг ${props.stepNumber}` : title;
});
const store = useLooksStore();
const image: Ref<string | null> = ref("");
let objectUrl: string | null = null;
let loadId = 0;

const canvasRef: Ref<Element | null> = ref(null);
const clearfixRef: Ref<Element | null> = ref(null);

// Reading a picture parses the whole set file, so typing a title must not trigger it.
// The size matters for GIFs: their still frame is drawn for the current cell.
watch(
  [
    () => props.file,
    () => props.card?.cardType,
    () => props.card?.imagePath,
    () => props.card?.width,
    () => props.card?.height
  ],
  () => loadImage(props.card),
  { immediate: true }
);

onUnmounted(() => {
  loadId++;
  clearImage();
});

const animation = computed(() => {
  return store.button.animation;
});

const fontSize = computed(() => {
  return store.layoutSettings.fontSize;
});
const fontBold = computed(() => {
  return store.layoutSettings.fontBold;
});
const titleFontSize = computed(() => {
  const width = Math.max(1, props.card.width ?? 1);
  const height = Math.max(1, props.card.height ?? 1);
  return Math.round(fontSize.value * Math.min(2, Math.sqrt(width * height)));
});

async function loadImage(card: Card) {
  const currentLoadId = ++loadId;
  if (!card || !card.imagePath || card.cardType !== CardType.AudioCard) {
    clearImage();
    return;
  }

  const buffer = await storageService.getImage(props.file, card.imagePath);
  if (!buffer || currentLoadId !== loadId) return;

  clearImage();
  objectUrl = URL.createObjectURL(new Blob([buffer], { type: "image/png" }));
  image.value = `url("${objectUrl}")`;
  if (cardHasGIF(card)) {
    createStaticImage(objectUrl);
  }
}

function clearImage() {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;
  image.value = "";
}

function cardHasGIF(card: Card): boolean {
  if (card && card.imagePath) {
    return card.imagePath.includes("gif");
  }
  return false;
}

function createStaticImage(url: string) {
  const canvas = canvasRef.value as HTMLCanvasElement;
  const clearfixContainer = clearfixRef.value as HTMLCanvasElement;
  const containerWidth = clearfixContainer.offsetWidth;
  const containerHeight = clearfixContainer.offsetHeight;
  canvas.height = containerHeight;
  canvas.width = containerWidth;
  const img = new Image();
  img.src = url;
  img.onload = function () {
    const ratio = img.naturalWidth / img.naturalHeight;
    const newWidth = containerHeight * ratio;

    const finalWidth = newWidth > containerWidth ? containerWidth : newWidth;
    const finalHeight = finalWidth / ratio;

    const xOffset = (canvas.width - finalWidth) / 2;
    const yOffset = (canvas.height - finalHeight) / 2;

    const ctx = canvas.getContext("2d");

    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    ctx?.drawImage(img, xOffset, yOffset, finalWidth, finalHeight);
  };
}
</script>

<style scoped>
.sequence-step {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 1;
  padding: 4px 10px;
  border-radius: 50%;
  background: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-primary));
  font-size: 24px;
  font-weight: 700;
}

.content {
  height: 100%;
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  gap: 6px;
  padding: clamp(4px, 4cqw, 12px);
  min-height: 0;
}
.icon {
  height: 100%;
  font-size: 5em;
}
.cardContainer {
  position: relative;
  min-height: 0;
}
.img {
  background-image: var(--image);
  background-position: center;
  background-repeat: no-repeat;
  height: 100%;
  width: 100%;
  background-size: contain;
}
.img_hidden {
  display: none;
}
.canvasClearfix {
  position: absolute;
  left: 50%;
  top: 50%;
  height: 100%;
  width: 100%;
  transform: translate(-50%, -50%);
}
.canvas {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
}
.text {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  line-height: 1.2;
  max-width: 100%;
  font-size: 1em;
  font-weight: normal;
}
.dot {
  --size: 24px;
  width: var(--size);
  height: var(--size);
  border-radius: calc(var(--size) / 2);
  background-color: rgb(var(--v-theme-secondary));
  position: absolute;
  top: 6px;
  right: 6px;
  border: 3px solid rgb(var(--v-theme-surface));
}
</style>
