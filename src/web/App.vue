<script setup lang="ts">
import { computed, provide, ref } from 'vue'
import { needsAttention } from '../shared/rules.ts'
import ConnectionChip from './components/ConnectionChip.vue'
import FeedList from './components/FeedList.vue'
import ItemModal from './components/ItemModal.vue'
import RepoGrid from './components/RepoGrid.vue'
import RepoPicker from './components/RepoPicker.vue'
import ViewAllModal from './components/ViewAllModal.vue'
import { useBoard } from './useBoard.ts'
import { useModalRoute } from './useModalRoute.ts'
import { unreadKey } from './unread.ts'

const { repos, feed, unread, health, loaded } = useBoard()
provide(unreadKey, unread)
const { route, close } = useModalRoute()

const attention = ref(false)
const attentionCount = computed(() => repos.value.flatMap(r => r.prs).filter(needsAttention).length)
const names = computed(() => repos.value.map(r => r.name))
</script>

<template>
  <v-app>
    <v-app-bar density="compact">
      <v-app-bar-title class="brand">gitboard</v-app-bar-title>
      <RepoPicker />
      <v-btn :active="attention" :aria-pressed="attention" variant="text" class="flex-shrink-0" @click="attention = !attention">
        Needs attention {{ attentionCount }}
      </v-btn>
      <ConnectionChip :health="health" class="health mx-3" />
    </v-app-bar>
    <v-main>
      <div class="board">
        <FeedList :feed="feed" :repos="names" :loaded="loaded" class="board-feed" />
        <RepoGrid :repos="repos" :attention="attention" :loaded="loaded" />
      </div>
    </v-main>
    <ViewAllModal
      v-if="route?.view === 'all'"
      :key="route.repo"
      :name="route.repo"
      :repo="repos.find(r => r.name === route!.repo)"
      @close="close"
    />
    <ItemModal
      v-else-if="route"
      :key="`${route.repo}/${route.view}/${route.number}`"
      :repo="route.repo"
      :number="route.number"
      :view="route.view"
      @close="close"
    />
  </v-app>
</template>

<style scoped>
/* The bar must never be wider than the screen: phones then widen the whole page, dialogs included. */
.brand {
  flex-shrink: 0;
}
.health {
  flex: 0 1 auto;
  min-width: 0;
}
.board {
  display: grid;
  grid-template-columns: 320px 1fr;
  gap: 16px;
  padding: 16px;
  height: calc(100dvh - 48px);
}
@media (max-width: 959px) {
  .board {
    grid-template-columns: minmax(0, 1fr);
    height: auto;
  }
  .board-feed {
    order: 1;
  }
}
@media (max-width: 599px) {
  .brand {
    display: none;
  }
  .health {
    margin-left: auto !important;
  }
  .board {
    gap: 8px;
    padding: 8px;
  }
}
</style>
