import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.anvilite.mobile',
  appName: 'Anvilite',
  webDir: 'www',
  android: { allowMixedContent: false },
  server: { androidScheme: 'https' },
}
export default config
