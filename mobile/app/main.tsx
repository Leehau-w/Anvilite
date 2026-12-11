import { createRoot } from 'react-dom/client'
import { Capacitor } from '@capacitor/core'
import { ToastProvider } from '@/components/feedback/Toast'
import { setMobileSyncPlatform } from '@/drive/platform'
import { startDrive } from '@/drive/service'
import { rememberSyncMethod } from '@/utils/syncMethod'
import { phoneDrive } from './drive'
import { setMobileReplicaStorage } from '@/drive/database'
import { journal, recovery } from './native'
import { App } from './App'
import '@/index.css'
import '@/components/layout/syncSettings.css'
import './mobile.css'

async function launch() {
  if (Capacitor.isNativePlatform()) {
    setMobileReplicaStorage(journal)
    setMobileSyncPlatform({drive:phoneDrive(),localRecovery:recovery})
    rememberSyncMethod('drive')
    if (await startDrive() === false) return
    document.addEventListener('visibilitychange',() => {
      if (!document.hidden) window.dispatchEvent(new Event('online'))
    })
  }
  createRoot(document.getElementById('root')!).render(<ToastProvider><App /></ToastProvider>)
}
void launch()
