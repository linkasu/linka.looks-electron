<template>
  <v-app-bar class="home-appbar">
    <v-app-bar-title>
      {{ title || "LINKa. смотри" }}
    </v-app-bar-title>
    <v-spacer />
    <v-dialog v-model="toolsDialog" max-width="520">
      <template #activator="{ props }">
        <v-btn
          v-bind="props"
          class="assistant-tools"
          prepend-icon="mdi-tools"
          aria-label="Инструменты помощника"
          ><span class="assistant-label">Помощнику</span></v-btn
        >
      </template>
      <template #default="{ isActive }">
        <v-card title="Инструменты помощника">
          <v-card-text class="assistant-actions">
            <share-button text="Показать папку в проводнике" />
            <mkdir-button text="Создать папку" />
            <rmdir-button text="Удалить папку" />
          </v-card-text>
          <v-card-actions
            ><v-btn @click="isActive.value = false">Закрыть инструменты</v-btn></v-card-actions
          >
        </v-card>
      </template>
    </v-dialog>
    <v-tooltip v-if="$platform.isMacOS" location="bottom">
      <template #activator="{ props }">
        <v-chip
          v-bind="props"
          class="mr-2"
          :color="tobiiStatusColor"
          size="small"
          variant="tonal"
          @click="restartTobiiService"
        >
          <v-icon start>{{ tobiiStatusIcon }}</v-icon>
          {{ tobiiStatusTitle }}
        </v-chip>
      </template>
      <div>{{ tobiiStatusMessage }}</div>
      <div v-if="tobiiStatus?.lastError">Ошибка: {{ tobiiStatus.lastError }}</div>
      <div v-if="tobiiStatus?.lastGazeAt">
        Последний взгляд: {{ formatLastGazeAt(tobiiStatus.lastGazeAt) }}
      </div>
      <div v-if="tobiiStatus?.socketPath">Socket: {{ tobiiStatus.socketPath }}</div>
      <div>Нажмите, чтобы перезапустить службу Tobii.</div>
    </v-tooltip>
    <v-btn
      v-if="$platform.isMacOS"
      flat
      icon
      to="/tobii-calibration"
      aria-label="Калибровка Tobii"
      @click="trackTobiiCalibrationOpen"
    >
      <v-icon>mdi-eye</v-icon>
    </v-btn>
    <v-btn
      class="create-set"
      color="primary"
      variant="tonal"
      prepend-icon="mdi-plus"
      :to="newHref"
      aria-label="Создать набор"
      title="Создать набор"
    >
      <span class="create-label">Создать набор</span>
    </v-btn>
    <v-btn flat icon to="/settings" title="Настройки приложения" aria-label="Настройки приложения">
      <v-icon>mdi-cog</v-icon>
    </v-btn>
  </v-app-bar>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useLooksStore } from "@/frontend/store";
import { useRoute } from "vue-router";
import { ipcRenderer, type IpcRendererEvent } from "electron";

import MkdirButton from "@/frontend/components/HomeView/MkdirButton.vue";
import RmdirButton from "@/frontend/components/HomeView/RmdirButton.vue";
import ShareButton from "@/frontend/components/ShareButton.vue";
import { Telemetry } from "@/frontend/utils/Telemetry";
import type { TobiiStatus } from "@linkasu/tobii-electron/main";

const route = useRoute();
const store = useLooksStore();
const toolsDialog = ref(false);
let previousToolsEnabled: boolean | null = null;
watch(toolsDialog, (open) => {
  if (open) {
    previousToolsEnabled = store.button.enabled;
    store.updateButton({ enabled: false });
  } else if (previousToolsEnabled !== null) {
    store.updateButton({ enabled: previousToolsEnabled });
    previousToolsEnabled = null;
  }
});
const tobiiStatus = ref<TobiiStatus>();

const root = computed(() => {
  return route.params.path.toString();
});

const title = computed(() => {
  return root.value.slice(root.value.lastIndexOf("§") + 1);
});

const newHref = computed(() => {
  return "/edit/" + root.value.replace(/\//g, "§") + "§" + "new";
});

const tobiiStatusTitle = computed(() => {
  if (!tobiiStatus.value) return "Tobii";
  if (tobiiStatus.value.state === "tracking" || tobiiStatus.value.state === "connected")
    return "Tobii ok";
  if (tobiiStatus.value.state === "waiting_device") return "Tobii нет";
  if (tobiiStatus.value.state === "error" || tobiiStatus.value.state === "service_unavailable")
    return "Tobii ошибка";
  return "Tobii...";
});

const tobiiStatusMessage = computed(
  () => tobiiStatus.value?.message || "Статус Tobii пока неизвестен"
);

const tobiiStatusIcon = computed(() => {
  if (!tobiiStatus.value) return "mdi-eye";
  if (tobiiStatus.value.state === "tracking" || tobiiStatus.value.state === "connected")
    return "mdi-eye-check";
  if (tobiiStatus.value.state === "waiting_device") return "mdi-eye-off";
  if (tobiiStatus.value.state === "error" || tobiiStatus.value.state === "service_unavailable")
    return "mdi-alert-circle";
  return "mdi-sync";
});

const tobiiStatusColor = computed(() => {
  if (!tobiiStatus.value) return "grey";
  if (tobiiStatus.value.state === "tracking" || tobiiStatus.value.state === "connected")
    return "success";
  if (tobiiStatus.value.state === "waiting_device") return "warning";
  if (tobiiStatus.value.state === "error" || tobiiStatus.value.state === "service_unavailable")
    return "error";
  return "info";
});

function trackTobiiCalibrationOpen() {
  Telemetry.product("openTobiiCalibration");
}

function onTobiiStatus(event: IpcRendererEvent, status: TobiiStatus) {
  tobiiStatus.value = status;
}

async function loadTobiiStatus() {
  try {
    tobiiStatus.value = await ipcRenderer.invoke("tobii:status:get");
  } catch (error) {
    tobiiStatus.value = {
      state: "service_unavailable",
      mode: "socket-service",
      message: error instanceof Error ? error.message : String(error),
      deviceFound: false,
      updatedAt: Date.now()
    };
  }
}

async function restartTobiiService() {
  try {
    await ipcRenderer.invoke("tobii:service:restart");
  } catch (error) {
    tobiiStatus.value = {
      ...(tobiiStatus.value || {
        state: "service_unavailable",
        mode: "socket-service",
        message: "Служба Tobii недоступна",
        deviceFound: false,
        updatedAt: Date.now()
      }),
      state: "service_unavailable",
      message: error instanceof Error ? error.message : String(error),
      lastError: error instanceof Error ? error.message : String(error),
      updatedAt: Date.now()
    };
  }
}

function formatLastGazeAt(value: number) {
  return new Date(value).toLocaleTimeString();
}

onMounted(() => {
  void loadTobiiStatus();
  ipcRenderer.on("tobii:status", onTobiiStatus);
});

onBeforeUnmount(() => {
  if (previousToolsEnabled !== null) store.updateButton({ enabled: previousToolsEnabled });
  ipcRenderer.off("tobii:status", onTobiiStatus);
});
</script>

<style scoped>
.assistant-actions {
  display: grid;
  gap: 12px;
}
@media (max-width: 600px) {
  .assistant-label,
  .create-label {
    display: none;
  }
  .assistant-tools,
  .create-set {
    min-width: 44px;
    padding-inline: 12px;
  }
  .home-appbar :deep(.v-toolbar-title) {
    min-width: 0;
  }
}
</style>
