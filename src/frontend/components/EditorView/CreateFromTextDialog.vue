<template>
  <input-dialog
    button-text="Создать из текста"
    title="Введите текст"
    label="Текст для картинки"
    confirm-text="Создать"
    cancel-text="Отмена"
    :disabled="ui_disabled"
    @confirm="create"
  >
    <v-switch
      v-model="wrapText"
      label="Переносить текст"
      :disabled="ui_disabled"
      hint="Выключено — одна строка с уменьшением шрифта. Включено — крупнее, с переносами."
      persistent-hint
      color="primary"
    />
  </input-dialog>
  <v-snackbar v-model="showError" :timeout="6000">
    {{ errorMessage }}
    <template #actions>
      <v-btn class="retry" :disabled="ui_disabled" @click="create(lastText, lastMode)">
        Повторить
      </v-btn>
    </template>
  </v-snackbar>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from "vue";
import type { TextImageMode, TextImageSize } from "@/common/textImageLayout";
import InputDialog from "@/frontend/components/InputDialog.vue";
import { storageService } from "@/frontend/services/card-storage-service";
import { useLooksStore } from "@/frontend/store";

const store = useLooksStore();

const props = defineProps<{ file: string; getImageSize?: () => TextImageSize | undefined }>();
const emit = defineEmits<{
  (e: "image", value: string): void;
}>();

const ui_disabled = computed(() => store.ui.disabled);
const showError = ref(false);
const errorMessage = ref("");
const lastText = ref("");
const preferenceKey = "linka.textImage.wrap";
const wrapText = ref(false);
try {
  wrapText.value = localStorage.getItem(preferenceKey) === "true";
} catch {
  // Storage may be unavailable in a restricted session.
}
watch(wrapText, (enabled) => {
  try {
    localStorage.setItem(preferenceKey, String(enabled));
  } catch {
    // The selection still applies to this dialog.
  }
});
const lastMode = ref<TextImageMode>("single-line");

async function create(text: string, mode: TextImageMode = wrapText.value ? "wrap" : "single-line") {
  const trimmed = text.trim();
  if (!trimmed || ui_disabled.value) return;
  lastText.value = trimmed;
  lastMode.value = mode;
  showError.value = false;
  store.setUIDisabled(true);
  try {
    const value = await storageService.createImageFromText(
      props.file,
      trimmed,
      props.getImageSize?.(),
      mode
    );
    if (value) emit("image", value);
  } catch (error) {
    console.error(error);
    errorMessage.value = error instanceof Error ? error.message : "Не удалось создать картинку";
    showError.value = true;
  } finally {
    store.setUIDisabled(false);
  }
}
</script>
