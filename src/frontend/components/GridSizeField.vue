<template>
  <v-text-field
    :model-value="text"
    :label="label"
    :min="1"
    type="number"
    @update:model-value="update"
    @focusout="reset"
  />
</template>

<script lang="ts" setup>
import { ref, watch } from "vue";

const props = defineProps<{ modelValue: number; label: string }>();
const emit = defineEmits<{ "update:modelValue": [value: number] }>();

const text = ref("");
watch(() => props.modelValue, reset, { immediate: true });

function reset() {
  text.value = String(props.modelValue);
}

function update(value: string) {
  text.value = value;
  // An empty or partly typed number must not resize the page.
  if (/^\d+$/.test(value) && Number(value) > 0) emit("update:modelValue", Number(value));
}
</script>
