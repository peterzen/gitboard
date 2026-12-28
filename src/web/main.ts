import './zod.ts'
import './style.css'
import 'vuetify/styles'
import { createApp } from 'vue'
import App from './App.vue'
import { createAppVuetify } from './vuetify.ts'

createApp(App).use(createAppVuetify()).mount('#app')
