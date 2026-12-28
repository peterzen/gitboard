<script setup lang="ts">
import ConnectionChip from './components/ConnectionChip.vue'
import RepoPicker from './components/RepoPicker.vue'
import { useBoard } from './useBoard.ts'

const { org, health } = useBoard()
</script>

<template>
  <v-app>
    <v-app-bar density="compact">
      <v-app-bar-title>gitboard<span v-if="org"> · {{ org }}</span></v-app-bar-title>
      <RepoPicker />
      <ConnectionChip :health="health" class="mx-3" />
    </v-app-bar>
    <v-main />
  </v-app>
</template>
