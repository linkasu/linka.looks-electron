<template>
  <v-dialog
    :model-value="dialog"
    max-width="480"
    @keydown.enter.stop
    @update:model-value="answer(false)"
  >
    <v-card>
      <v-card-title primary-title
        >Не поместились карточки: {{ store.hiddenCardCount }}</v-card-title
      >
      <v-card-text>{{
        forCopy ? "В копию они не попадут." : "После сохранения они будут удалены."
      }}</v-card-text>
      <v-card-actions>
        <v-btn color="error" @click="answer(true)">Сохранить</v-btn>
        <v-btn @click="answer(false)">Вернуться к набору</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts" setup>
import { onUnmounted, ref } from "vue";
import { useLooksStore } from "@/frontend/store";

const store = useLooksStore();
const dialog = ref(false);
const forCopy = ref(false);
let previousEnabled = true;
let resolve: ((agreed: boolean) => void) | undefined;

/** Resolves to true when the set may be saved without its hidden cards. */
function confirm(copy = false): Promise<boolean> {
  if (resolve) return Promise.resolve(false);
  if (!store.hiddenCardCount) return Promise.resolve(true);
  forCopy.value = copy;
  dialog.value = true;
  // Gaze and keys must not reach the cards behind the question.
  previousEnabled = store.button.enabled;
  store.updateButton({ enabled: false });
  return new Promise((done) => (resolve = done));
}

function answer(agreed: boolean) {
  if (!resolve) return;
  dialog.value = false;
  store.updateButton({ enabled: previousEnabled });
  resolve(agreed);
  resolve = undefined;
}

onUnmounted(() => answer(false));
defineExpose({ confirm });
</script>

<style scoped>
.v-card-actions {
  flex-wrap: wrap;
  gap: 8px;
}
.v-card-title,
.v-card-actions :deep(.v-btn__content) {
  white-space: normal;
}
</style>
