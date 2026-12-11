import { installWorkingStorage } from './workingStorage'

try {
  installWorkingStorage()
  void import('./main')
} catch {
  document.getElementById('root')!.textContent = '无法打开本机数据。请检查设备存储空间，再重新打开 Anvilite。'
}
