<template>
  <v-dialog v-model="dialog" max-width="720" scrollable>
    <template #activator="{ props: activator_props }">
      <v-btn
        :icon="!text"
        :prepend-icon="text ? 'mdi-folder-swap' : undefined"
        v-bind="activator_props"
        title="Переместить набор"
        aria-label="Переместить набор"
      >
        <v-icon v-if="!text">mdi-folder-swap</v-icon>
        {{ text }}
      </v-btn>
    </template>
    <v-card>
      <v-toolbar>
        <v-btn
          icon
          title="Отмена перемещения"
          aria-label="Отмена перемещения"
          @click="dialog = false"
        >
          <v-icon>mdi-close</v-icon>
        </v-btn>
        <v-btn
          icon
          title="Корневая папка наборов"
          aria-label="Корневая папка наборов"
          @click="open('/')"
        >
          <v-icon>mdi-home</v-icon>
        </v-btn>
        <v-toolbar-title>{{ toBasename(current === "/" ? "LINKa" : current) }}</v-toolbar-title>
        <v-spacer />
        <v-toolbar-items>
          <v-btn variant="text" @click="(emit('move', current), (dialog = false))">
            Переместить сюда
          </v-btn>
        </v-toolbar-items>
      </v-toolbar>
      <v-card-text>
        <v-list density="compact">
          <v-list-item v-for="(item, i) in dirs" :key="i" :value="item" @click="open(item.file)">
            <template #prepend>
              <v-icon>mdi-folder</v-icon>
            </template>

            <v-list-item-title>
              {{ toBasename(item.file) }}
            </v-list-item-title>
          </v-list-item>
        </v-list>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<script lang="ts" setup>
import type { Ref } from "vue";
import { ref, watch } from "vue";
import { useLooksStore } from "@/frontend/store";

import { HOME_DIR } from "@/common/constants";
import { storageService } from "@/frontend/services/card-storage-service";
import { Directory } from "@/common/interfaces/Directory";
import pathModule from "path";
import { DirectoryFile } from "../../../common/interfaces/Directory";

const store = useLooksStore();
const props = defineProps<{ file: string; text?: string }>();
const emit = defineEmits<{ (e: "move", payload: string): void }>();

const dialog = ref(false);
const dirs: Ref<Directory> = ref([]);
const current: Ref<string> = ref(props.file.split("§").slice(0, -1).join("/"));
const previousButtonEnabled = ref<boolean | null>(null);

watch(dialog, onDialog);

function onDialog(v: boolean) {
  if (v) {
    previousButtonEnabled.value = store.button.enabled;
    store.updateButton({ enabled: false });
    current.value = props.file.split("§").slice(0, -1).join("/");
    loadSet();
  } else if (previousButtonEnabled.value !== null) {
    store.updateButton({ enabled: previousButtonEnabled.value });
    previousButtonEnabled.value = null;
  }
}

function open(file: string) {
  current.value = pathModule.normalize(file);
  loadSet();
}

async function loadSet() {
  if (!current.value) return;
  const loadedDirectories = (await storageService.getFiles(current.value))?.filter(
    (f: DirectoryFile) => f.directory
  );
  if (!loadedDirectories) return;
  let c = current.value;
  if (!c.includes(HOME_DIR)) {
    c = pathModule.join(HOME_DIR, c);
  }
  c = pathModule.join(c);
  if (c.replace(HOME_DIR, "").length > 1) {
    loadedDirectories.unshift({
      directory: true,
      file: current.value + "/.."
    });
  }
  dirs.value = loadedDirectories;
}

function toBasename(s: string) {
  return pathModule.basename(s);
}
</script>
