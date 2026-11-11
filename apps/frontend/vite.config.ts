import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import viteTsconfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
    // Absolute asset URLs: deep links such as /media/:id or /meet/:id must load /assets/*,
    // not /media/assets/*. The app (and the HTTPS tunnel) is always served from the site root.
    base: '/',
    plugins: [react(), viteTsconfigPaths()],
    server: {
        // this ensures that the browser opens upon server start
        open: true,
        // this sets a default port to 3000
        port: 3000,
    },
})