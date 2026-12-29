<template>
  <v-dialog v-model="dialog" max-width="640" scrollable>
    <template #activator="{ props }">
      <v-btn title="Заметки о наборе" aria-label="Заметки о наборе" flat icon="" v-bind="props">
        <v-icon>mdi-note-text</v-icon>
      </v-btn>
    </template>

    <v-card min-height="200px">
      <v-card-title primary-title> Заметки к набору </v-card-title>
      <v-card-text v-if="!edit">
        <pre>{{ description }} </pre>
      </v-card-text>
      <v-card-text v-else>
        <v-textarea v-model="description" label="Заметки к набору" multi-line />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn color="primary" @click="dialog = false"> Закрыть </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from "vue";
import { useLooksStore } from "@/frontend/store";
import { ConfigFile } from "@/common/interfaces/ConfigFile";

const store = useLooksStore();

const props = withDefaults(defineProps<{ config?: ConfigFile; edit?: boolean }>(), {
  edit: false
});

const dialog = ref(false);
const previousButtonEnabled = ref<boolean | null>(null);

watch(dialog, onDialog);

const description = computed({
  get() {
    return props.edit ? store.editor.description : props.config?.description;
  },
  set(text: string | undefined) {
    store.updateEditor({ description: text });
  }
});

function onDialog() {
  if (dialog.value) {
    previousButtonEnabled.value = store.button.enabled;
    store.updateButton({ enabled: false });
  } else if (previousButtonEnabled.value !== null) {
    store.updateButton({ enabled: previousButtonEnabled.value });
    previousButtonEnabled.value = null;
  }
}
</script>

<style scoped>
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
}
</style>
