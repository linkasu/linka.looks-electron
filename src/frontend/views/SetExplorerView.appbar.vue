<template>
  <v-app-bar class="set-explorer-appbar" height="64">
    <div class="assistant-toolbar">
      <v-app-bar-title>
        {{ title }}
      </v-app-bar-title>
      <div v-if="config" class="page-indicator">
        {{ pageMode === "quiz" ? "Вопрос" : "Страница" }} {{ page + 1 }} из {{ totalPages }}
      </div>
      <div class="exit-zone">
        <eye-button
          v-if="exitGazeEnabled"
          color="accent"
          aria-label="Вернуться к наборам"
          @click="back"
        >
          <v-icon>mdi-folder-outline</v-icon>
          <span>К наборам</span>
        </eye-button>
        <v-btn v-else variant="tonal" aria-label="Вернуться к наборам" @click="back">
          <v-icon>mdi-folder-outline</v-icon>
          <span>К наборам</span>
        </v-btn>
      </div>
      <v-spacer />
      <notes-button v-if="config?.description" :config="config" />
      <gaze-pause-button
        v-if="pageMode === 'standard' && !interfaceOutputLine && !isSettingsOpened"
        class="output-hidden-pause"
      />
      <v-btn
        v-if="pageMode === 'standard'"
        flat
        icon
        :color="interfaceOutputLine ? 'primary' : ''"
        :title="(interfaceOutputLine ? 'Скрыть' : 'Показать') + ' строку вывода'"
        :aria-label="(interfaceOutputLine ? 'Скрыть' : 'Показать') + ' строку вывода'"
        @click="switchInterfaceOutputLine"
      >
        <v-icon>mdi-form-textbox</v-icon>
      </v-btn>
      <v-btn
        v-if="pageMode === 'standard'"
        flat
        icon
        :title="`Строка вывода: ${outputAtBottom ? 'Снизу' : 'Сверху'}. Переместить ${outputAtBottom ? 'вверх' : 'вниз'}`"
        :aria-label="`Строка вывода: ${outputAtBottom ? 'Снизу' : 'Сверху'}`"
        @click="store.updateUI({ outputPosition: outputAtBottom ? 'top' : 'bottom' })"
      >
        <v-icon>{{ outputAtBottom ? "mdi-dock-bottom" : "mdi-dock-top" }}</v-icon>
      </v-btn>
      <v-btn
        flat
        icon
        :color="buttonEnabled ? 'primary' : ''"
        :title="(buttonEnabled ? 'Выключить' : 'Включить') + ' управление глазами'"
        :aria-label="(buttonEnabled ? 'Выключить' : 'Включить') + ' управление глазами'"
        :aria-pressed="buttonEnabled"
        @click="switchButtonEnabled"
      >
        <v-icon>{{ buttonEnabled ? "mdi-eye" : "mdi-eye-off" }}</v-icon>
      </v-btn>
      <span v-if="!buttonEnabled" class="gaze-status" role="status">На паузе</span>
      <v-spacer />
      <v-btn
        flat
        icon
        title="Настройки отображения"
        aria-label="Настройки отображения"
        :disabled="operationBusy || !config"
        @click="toggleSettingsOpen"
      >
        <v-icon> mdi-view-dashboard-edit-outline </v-icon>
      </v-btn>
      <v-btn
        class="assistant-edit"
        variant="text"
        prepend-icon="mdi-pencil"
        :to="editLink"
        :disabled="!config || isSettingsOpened || operationBusy"
        aria-label="Редактировать набор"
        title="Редактировать набор"
      >
        <span class="assistant-label">Редактировать</span>
      </v-btn>
      <v-dialog v-model="toolsDialog" max-width="520">
        <template #activator="{ props }">
          <v-btn
            v-bind="props"
            class="assistant-tools"
            prepend-icon="mdi-tools"
            title="Инструменты помощника"
            aria-label="Инструменты помощника"
          >
            <span class="assistant-label">Помощнику</span>
          </v-btn>
        </template>
        <template #default="{ isActive }">
          <v-card title="Инструменты помощника">
            <p v-if="operationError && !mergeDialog" role="alert">{{ operationError }}</p>
            <v-card-text
              class="assistant-actions"
              :inert="operationBusy || undefined"
              :aria-busy="operationBusy"
            >
              <share-button text="Показать файл для отправки" />
              <v-btn :disabled="operationBusy" prepend-icon="mdi-content-copy" @click="duplicateSet"
                >Копировать набор</v-btn
              >
              <v-btn :disabled="operationBusy" prepend-icon="mdi-merge" @click="startMerge"
                >Объединить наборы</v-btn
              >
              <folder-button :file="file" text="Переместить набор" @move="move" />
              <delete-button :file="title" text="Удалить набор" @delete="del" />
            </v-card-text>
            <v-card-actions
              ><v-btn @click="isActive.value = false">Закрыть инструменты</v-btn></v-card-actions
            >
          </v-card>
        </template>
      </v-dialog>
      <v-dialog v-model="mergeDialog" max-width="560">
        <v-card>
          <v-card-title primary-title> Объединить наборы </v-card-title>
          <v-card-text>
            <p v-if="operationError" role="alert">{{ operationError }}</p>
            <div class="merge-subtitle">Основной: {{ title }}</div>
            <v-text-field
              v-model="mergeName"
              label="Имя нового набора"
              :placeholder="mergeDefaultName"
            />
            <v-select
              v-model="mergeTarget"
              :items="mergeOptions"
              label="Второй набор"
              item-title="title"
              item-value="value"
            />
            <p v-if="!mergeOptions.length">В этой папке нет других наборов для объединения.</p>
          </v-card-text>
          <v-card-actions>
            <v-btn
              color="primary"
              variant="flat"
              :disabled="!mergeTarget || operationBusy"
              @click="applyMerge"
            >
              Создать объединённый набор
            </v-btn>
            <v-btn @click="mergeDialog = false"> Отмена </v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>
      <hidden-cards-dialog ref="hiddenCards" />
      <p v-if="operationError && !toolsDialog && !mergeDialog" role="alert">{{ operationError }}</p>
    </div>
  </v-app-bar>
</template>

<script lang="ts" setup>
import { computed, onUnmounted, ref, watch } from "vue";
import DeleteButton from "@/frontend/components/SetExplorer/DeleteButton.vue";
import FolderButton from "@/frontend/components/SetExplorer/FolderButton.vue";
import NotesButton from "@/frontend/components/SetExplorer/NotesButton.vue";
import HiddenCardsDialog from "@/frontend/components/HiddenCardsDialog.vue";
import GazePauseButton from "@/frontend/components/GazePauseButton.vue";
import EyeButton from "@/frontend/components/EyeButton.vue";

import { useLooksStore } from "@/frontend/store";
import { useRoute, useRouter } from "vue-router";

import { storageService } from "@/frontend/services/card-storage-service";
import ShareButton from "@/frontend/components/ShareButton.vue";
import { Telemetry } from "@/frontend/utils/Telemetry";
import pathModule from "path";
import { Directory } from "@/common/interfaces/Directory";
import { HOME_DIR } from "@/common/constants";
import { isNameTakenError, NAME_TAKEN } from "@/common/utils/storageName";
import { isPlayableMatchPage } from "@/frontend/utils/setGameLogic";

const route = useRoute();
const router = useRouter();
const store = useLooksStore();
const outputAtBottom = computed(() => store.ui.outputPosition === "bottom");
const hiddenCards = ref<InstanceType<typeof HiddenCardsDialog>>();
const toolsDialog = ref(false);
const operationBusy = ref(false);
const operationError = ref("");
let previousToolsEnabled: boolean | null = null;
watch(toolsDialog, (open) => {
  store.setGazeSuspension("tools", open);
  if (open) {
    previousToolsEnabled = store.button.enabled;
    store.updateButton({ enabled: false });
  } else if (previousToolsEnabled !== null) {
    store.updateButton({ enabled: previousToolsEnabled });
    previousToolsEnabled = null;
  }
});
const mergeDialog = ref(false);
const mergeTarget = ref("");
const mergeName = ref("");
const mergeOptions = ref<{ title: string; value: string }[]>([]);

watch(
  () => route.fullPath,
  () => {
    toolsDialog.value = false;
    mergeDialog.value = false;
  }
);

const file = computed(() => route.params.path.toString());
const config = computed(() => store.explorer.config);
const exitBlocked = computed(
  () =>
    store.explorer.interactionBlocked ||
    store.ui.disabled ||
    store.ui.gazeSuspended ||
    isSettingsOpened.value
);
const emergencyMatchExit = computed(() => {
  const currentPage = config.value?.pages?.[page.value];
  return (
    currentPage?.mode === "match" &&
    !isPlayableMatchPage(
      currentPage.cards,
      currentPage.topColumns ?? currentPage.columns,
      currentPage.bottomColumns ?? currentPage.columns
    )
  );
});
const exitGazeEnabled = computed(
  () =>
    (store.ui.exitButton || emergencyMatchExit.value) && store.button.enabled && !exitBlocked.value
);
const page = computed(() => store.explorer.page ?? 0);
const pageMode = computed(() => config.value?.pages?.[page.value]?.mode ?? "standard");

const totalPages = computed(() => {
  if (!config.value) return 1;
  return Math.max(1, config.value.pages?.length ?? 0);
});

const title = computed(() => {
  const arr = file.value.split("§");
  return pathModule.basename(arr[arr.length - 1]);
});

const editLink = computed(() => {
  return route.fullPath.replace("set", "edit");
});

const interfaceOutputLine = computed(() => {
  return store.ui.outputLine;
});

const buttonEnabled = computed(() => {
  return store.button.enabled;
});

function switchButtonEnabled() {
  store.updateButton({ enabled: !store.button.enabled });
}

function switchInterfaceOutputLine() {
  store.updateUI({ outputLine: !store.ui.outputLine });
}

function back() {
  if (file.value.includes(":")) {
    router.push("/");
    return;
  }
  router.push("/" + file.value.split("§").slice(0, -1).join("§"));
}

const isSettingsOpened = computed(() => {
  return store.layoutSettings.isOpened;
});

async function toggleSettingsOpen() {
  await runOperation(async () => {
    if (isSettingsOpened.value)
      await store.closeLayoutSettings(async () => (await hiddenCards.value?.confirm()) ?? false);
    else store.updateLayoutSettings({ isOpened: true });
  });
}

async function del() {
  await runOperation(async () => {
    await storageService.moveToTrash(file.value);
    back();
    Telemetry.product("trash");
  });
}

async function move(location: string) {
  await runOperation(async () => {
    const target = await storageService.moveSet(file.value, location);
    await router.push("/set/" + toRoutePath(target));
    Telemetry.product("move");
  });
}

async function duplicateSet() {
  await runOperation(async () => {
    const target = await storageService.duplicateItem(file.value);
    await router.push("/set/" + toRoutePath(target));
  });
}

async function startMerge() {
  await runOperation(async () => {
    const parentPath = file.value.split("§").slice(0, -1).join("§");
    const files = (await storageService.getFiles(parentPath)) as Directory;
    mergeOptions.value = (files ?? [])
      .filter((item) => !item.directory && pathModule.basename(item.file) !== title.value)
      .map((item) => ({
        title: pathModule.basename(item.file, ".linka"),
        value: item.file
      }));
    mergeTarget.value = "";
    mergeName.value = "";
    mergeDialog.value = true;
  });
}

const mergeDefaultName = computed(() => {
  if (!mergeTarget.value) return "";
  return `${title.value.replace(/\.linka$/i, "")} + ${pathModule.basename(mergeTarget.value, ".linka")}`;
});

async function applyMerge() {
  if (!mergeTarget.value) return;
  await runOperation(async () => {
    const target = await storageService.mergeSets(
      file.value,
      mergeTarget.value,
      mergeName.value.trim() || mergeDefaultName.value
    );
    mergeDialog.value = false;
    await router.push("/set/" + toRoutePath(target));
  });
}

async function runOperation(action: () => Promise<void>) {
  if (operationBusy.value || !config.value) return;
  operationBusy.value = true;
  operationError.value = "";
  try {
    await action();
  } catch (error) {
    operationError.value = isNameTakenError(error)
      ? `${NAME_TAKEN}. Действие отменено.`
      : "Не удалось выполнить действие. Попробуйте снова.";
  } finally {
    operationBusy.value = false;
  }
}

function toRoutePath(absolutePath: string) {
  return absolutePath.replace(HOME_DIR, "").replaceAll("/", "§").replaceAll("\\", "§");
}

onUnmounted(async () => {
  store.setGazeSuspension("tools", false);
  // Other screens cannot resume control, so a pause must not outlive the set.
  store.updateButton({ enabled: true });
  if (isSettingsOpened.value) {
    // Pending assistant work must not suppress the settings save on exit.
    try {
      // Nobody can be asked any more, so the file keeps the cards that do not fit.
      if (!store.hiddenCardCount) await store.saveEditor();
      store.updateLayoutSettings({ isOpened: !store.layoutSettings.isOpened });
    } catch (error) {
      console.error(error);
    }
  }
});
</script>

<style scoped>
.assistant-toolbar {
  display: flex;
  align-items: center;
  width: 100%;
  height: 64px;
}
.assistant-toolbar > * {
  flex-shrink: 0;
}
.assistant-toolbar :deep(.v-toolbar-title) {
  flex: 1 1 160px;
  min-width: 100px;
  max-width: 240px;
  margin-inline: 12px;
}
.exit-zone {
  flex: 0 0 140px;
  height: 44px;
  margin-inline: 16px;
}
.exit-zone > button {
  width: 100%;
  height: 100%;
  font-size: 14px;
}
.exit-zone span {
  margin-left: 8px;
}
.page-indicator {
  padding: 2px 10px;
  border: 1px solid var(--linka-border);
  border-radius: 12px;
  background: var(--linka-surface);
  color: var(--linka-text);
  font-weight: 600;
  white-space: nowrap;
}
.merge-subtitle {
  margin-bottom: 8px;
}
.assistant-actions {
  display: grid;
  gap: 12px;
}
.gaze-status {
  color: var(--linka-muted);
  font-size: 13px;
  white-space: nowrap;
}
@media (max-width: 1280px) {
  .assistant-toolbar > .v-btn {
    width: 44px;
    min-width: 44px;
    height: 44px;
  }
  .set-explorer-appbar :deep(.v-toolbar-title) {
    margin-inline-start: 4px;
    font-size: 1rem;
  }
  .page-indicator {
    padding-inline: 4px;
    font-size: 0.8rem;
  }
  .assistant-tools,
  .assistant-edit {
    min-width: 44px;
    width: 44px;
    padding-inline: 0;
  }
  .assistant-tools :deep(.v-btn__prepend),
  .assistant-edit :deep(.v-btn__prepend) {
    margin-inline: 0;
  }
  .assistant-label {
    display: none;
  }
  .assistant-toolbar > .output-hidden-pause {
    flex-basis: 100px;
    width: 100px;
  }
}
.output-hidden-pause {
  flex: 0 0 112px;
  width: 112px;
  height: 56px;
  margin: 0 8px;
}
.output-hidden-pause :deep(span),
.output-hidden-pause :deep(strong) {
  display: inline;
  margin: 0 0 0 4px;
  font-size: 12px;
}
</style>
