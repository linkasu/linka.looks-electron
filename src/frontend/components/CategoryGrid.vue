<template>
  <div class="category-grid">
    <section v-for="group in groups" :key="group.id" :aria-label="group.title">
      <h2>{{ group.title }}</h2>
      <div
        class="category-cards"
        :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }"
      >
        <div v-for="card in group.portion.cards" :key="card.id" class="category-card">
          <set-grid-button
            :card="card"
            :file="file"
            :disabled="interactionBlocked || group.id === 'placed'"
            :aria-pressed="selectedCardId === card.id"
            :class="{ 'category-selected': selectedCardId === card.id }"
            @click="group.id !== 'placed' && emit('card', card)"
          />
          <p v-if="group.id === 'placed'" class="category-membership">
            Категория: {{ categoryLabels.get(card.categoryId) }}
          </p>
        </div>
        <p v-if="!group.portion.cards.length" role="status">
          {{ group.id === "placed" ? "Пока нет распределённых предметов" : "Нет предметов" }}
        </p>
      </div>
      <nav v-if="group.portion.totalPages > 1" :aria-label="group.title + ': порции'">
        <eye-button
          lock
          :aria-label="group.previousLabel"
          :disabled="navigationBlocked || group.portion.page === 0"
          @click="portions[group.id] = group.portion.page - 1"
        >
          ←
        </eye-button>
        <span role="status">{{ group.portion.page + 1 }} / {{ group.portion.totalPages }}</span>
        <eye-button
          lock
          :aria-label="group.nextLabel"
          :disabled="navigationBlocked || group.portion.page === group.portion.totalPages - 1"
          @click="portions[group.id] = group.portion.page + 1"
        >
          →
        </eye-button>
      </nav>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { PageWatcher } from "@linkasu/tobii-electron/renderer";
import type { Card } from "@/common/interfaces/ConfigFile";
import { getCategoryPortion, type CategoryAttempt } from "@/frontend/utils/setGameLogic";
import EyeButton from "@/frontend/components/EyeButton.vue";
import SetGridButton from "@/frontend/components/SetGridButton.vue";

const props = defineProps<{
  attempt: CategoryAttempt;
  file: string;
  columns: number;
  rows: number;
  placedItemIds: string[];
  selectedCardId: string | null;
  interactionBlocked?: boolean;
  navigationBlocked?: boolean;
}>();
const emit = defineEmits<{ (e: "card", card: Card): void }>();
const portions = ref({ headers: 0, pool: 0, placed: 0 });
watch(
  () => props.attempt,
  () => {
    portions.value = { headers: 0, pool: 0, placed: 0 };
  },
  { flush: "sync" }
);
const columns = computed(() => Math.min(3, Math.max(1, Math.floor(props.columns) || 3)));
const capacity = computed(
  () => columns.value * Math.min(3, Math.max(1, Math.floor(props.rows) || 3))
);
const categoryLabels = computed(
  () =>
    new Map(props.attempt.headers.map((card) => [card.categoryId, card.title || card.categoryId]))
);
const groups = computed(() => {
  const placed = new Set(props.placedItemIds);
  const cards = {
    headers: props.attempt.headers,
    pool: props.attempt.items.filter((card) => !placed.has(card.id)),
    placed: props.attempt.items.filter((card) => placed.has(card.id))
  };
  return [
    {
      id: "headers" as const,
      title: "Категории",
      previousLabel: "Предыдущие категории",
      nextLabel: "Следующие категории"
    },
    {
      id: "pool" as const,
      title: "Предметы",
      previousLabel: "Предыдущие предметы",
      nextLabel: "Следующие предметы"
    },
    {
      id: "placed" as const,
      title: "Распределённые предметы",
      previousLabel: "Предыдущие распределённые предметы",
      nextLabel: "Следующие распределённые предметы"
    }
  ].map((group) => ({
    ...group,
    portion: getCategoryPortion(cards[group.id], portions.value[group.id], capacity.value)
  }));
});
let active = true;
onUnmounted(() => (active = false));
watch(
  [groups, () => props.interactionBlocked, () => props.navigationBlocked],
  async () => {
    await nextTick();
    if (active) PageWatcher.instance?.watchElementsChange(true);
  },
  { immediate: true, flush: "post" }
);
</script>

<style scoped>
.category-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  min-height: 0;
}
section {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 8px;
  min-height: 0;
}
h2 {
  font-size: clamp(16px, 2vw, 24px);
  margin: 0;
}
.category-cards {
  display: grid;
  grid-auto-rows: minmax(0, 1fr);
  gap: 4px;
  min-height: 0;
}
.category-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.category-card > button {
  flex: 1;
  min-height: 0;
  width: 100%;
}
.category-selected {
  outline: 4px solid rgb(var(--v-theme-primary));
  outline-offset: -4px;
}
.category-membership {
  margin: 0;
  font-size: 14px;
}
nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}
nav > button {
  min-height: 48px;
  min-width: 48px;
}
</style>
