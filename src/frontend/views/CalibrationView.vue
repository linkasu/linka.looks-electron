<template>
  <div class="content">
    <v-container grid-list-xs>
      <v-card>
        <v-card-title primary-title> Настройка масштаба экрана </v-card-title>
        <v-card-text>
          Эта настройка помогает согласовать положение взгляда с масштабом экрана. Она не заменяет
          калибровку Tobii.
          <br />
          Используйте переключатель ниже и проверьте выбор по кнопкам с мишенями. Выбор и реакция
          должны совпадать.
        </v-card-text>
        <v-card-text>
          <v-checkbox v-model="multiplyScale" label="Учитывать масштабирование экрана"></v-checkbox>
        </v-card-text>
        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn min-height="48" variant="tonal" @click="finishCalibration">Готово</v-btn>
        </v-card-actions>
      </v-card>
    </v-container>
    <div class="corner">
      <eye-button class="button" v-for="i in 4" :key="i" :aria-label="`Проверочная мишень ${i}`"
        ><span aria-hidden="true" class="fixation-point">⊙</span></eye-button
      >
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import EyeButton from "../components/EyeButton.vue";
import { useLooksStore } from "../store";

const router = useRouter();
const store = useLooksStore();

const multiplyScale = computed({
  get() {
    return store.button.multiplyScale;
  },
  set(v) {
    store.updateButton({ multiplyScale: v });
  }
});

function finishCalibration() {
  store.setFirstCalibration(true);
  router.push("/");
}
</script>

<style scoped>
.content {
  width: 100%;
  height: calc(100vh - 40px);
  display: grid;
  grid-template-columns: minmax(0, 1fr) min(50vh, 50%);
  grid-template-rows: minmax(0, 1fr);
}

.content > .v-container {
  min-height: 0;
  overflow-y: auto;
}

.corner {
  width: 100%;
  aspect-ratio: 1;
  align-self: end;
  display: grid;
  grid-template-rows: 1fr 1fr;
  grid-template-columns: 1fr 1fr;
}
.button {
  display: block;
  width: auto;
}
.fixation-point {
  font-size: 48px;
}
</style>
