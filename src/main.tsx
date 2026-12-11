import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { startMcpRendererBridge } from './mcp/rendererBootstrap'

import { startDrive } from './drive/service'

async function launch() {
  await startMcpRendererBridge()
  if (await startDrive() === false) return
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void launch()
