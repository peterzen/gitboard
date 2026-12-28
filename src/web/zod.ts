import { z } from 'zod'

// Zod otherwise tries to generate code, which the page's security policy blocks.
// Import this before any schema: they read the setting when they are created.
z.config({ jitless: true })
