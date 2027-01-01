<template>
  <v-app-bar>
    <exit-button :disabled="ui_disabled" :confirm="hasChanges" @exit="exitWithoutSaving" />
    <v-app-bar-title>
      {{ title }}
    </v-app-bar-title>
    <v-spacer />
    <notes-button v-if="path" edit />
    <set-settings v-if="path" />
    <save-button
      v-if="path"
      :path="path"
      :disabled="ui_disabled"
      @save="save"
      @saveAndExit="save(true)"
      @saveAs="(title: string) => saveAs(title)"
    />
    <hidden-cards-dialog ref="hiddenCards" />
    <v-snackbar v-model="saveError" :timeout="5000">
      {{
        nameTaken
          ? `${NAME_TAKEN}. Сохраните копию под другим именем.`
          : "Не удалось сохранить набор"
      }}
      <template #actions>
        <v-btn variant="text" @click="saveError = false"> Закрыть </v-btn>
      </template>
    </v-snackbar>
    <v-snackbar v-model="saveSuccess" :timeout="savedWithChanges ? 5000 : 2500" role="status">
      {{
        savedWithChanges
          ? "Есть новые несохранённые изменения. Сохраните их перед выходом."
          : "Набор сохранён"
      }}
    </v-snackbar>
  </v-app-bar>
</template>

<script lang="ts" setup>
import { computed, onUnmounted, ref } from "vue";
import { onBeforeRouteLeave, useRouter } from "vue-router";
import { useLooksStore } from "@/frontend/store";
import { isNameTakenError, NAME_TAKEN } from "@/common/utils/storageName";
import { confirmLeave, trackUnsavedChanges } from "@/frontend/utils/unsavedChanges";

import SaveButton from "@/frontend/components/EditorView/SaveButton.vue";
import ExitButton from "@/frontend/components/EditorView/ExitButton.vue";
import SetSettings from "@/frontend/components/EditorView/SetSettings.vue";
import HiddenCardsDialog from "@/frontend/components/HiddenCardsDialog.vue";
import NotesButton from "@/frontend/components/SetExplorer/NotesButton.vue";

const router = useRouter();
const store = useLooksStore();
const saveError = ref(false);
const nameTaken = ref(false);
const saveSuccess = ref(false);
const savedWithChanges = ref(false);

const hiddenCards = ref<InstanceType<typeof HiddenCardsDialog>>();
const saving = ref(false);
const ui_disabled = computed(() => store.ui.disabled || saving.value);
const hasChanges = computed(() => store.editorHasChanges);

let leaveConfirmed = false;
onUnmounted(trackUnsavedChanges(() => hasChanges.value));
onBeforeRouteLeave(() => leaveConfirmed || confirmLeave());

function exitWithoutSaving() {
  leaveConfirmed = true;
  router.back();
}

const path = computed((): string => {
  return store.editor.current;
});

const title = computed(() => {
  const arr = path.value.split("§");
  return arr[arr.length - 1];
});

async function save(exit = false) {
  if (ui_disabled.value) return;
  if (!(await hiddenCards.value?.confirm())) return;
  saving.value = true;
  saveError.value = false;
  saveSuccess.value = false;
  try {
    await store.saveEditor();
    savedWithChanges.value = hasChanges.value;
    if (exit && !savedWithChanges.value) router.back();
    else saveSuccess.value = true;
  } catch (error) {
    console.error(error);
    nameTaken.value = isNameTakenError(error);
    saveError.value = true;
  } finally {
    saving.value = false;
  }
}

async function saveAs(title: string) {
  if (ui_disabled.value) return;
  if (!(await hiddenCards.value?.confirm(true))) return;
  saving.value = true;
  saveError.value = false;
  saveSuccess.value = false;
  try {
    const result = await store.saveEditorAs(title);
    savedWithChanges.value = result.hasChanges;
    if (savedWithChanges.value) saveSuccess.value = true;
    else {
      // The original stays unsaved on purpose: all changes are in the copy.
      leaveConfirmed = true;
      router.push("/set/" + result.current);
    }
  } catch (error) {
    console.error(error);
    nameTaken.value = isNameTakenError(error);
    saveError.value = true;
  } finally {
    saving.value = false;
  }
}
</script>
