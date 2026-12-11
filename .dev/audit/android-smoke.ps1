param([Parameter(Mandatory=$true)][string]$Sdk, [Parameter(Mandatory=$true)][string]$CommandLineBin, [Parameter(Mandatory=$true)][string]$Jdk)
$ErrorActionPreference='Stop'
$root=Resolve-Path (Join-Path $PSScriptRoot '../..')
$apk=Resolve-Path (Join-Path $root 'mobile/android/app/build/outputs/apk/debug/app-debug.apk')
$run=Join-Path $env:TEMP ('anvilite-android-smoke-'+[Guid]::NewGuid().ToString('N').Substring(0,8))
$null=New-Item -ItemType Directory -Path $run
$env:JAVA_HOME=$Jdk
$env:ANDROID_HOME=$Sdk
$env:ANDROID_AVD_HOME=$run
$env:NODE_PATH=Join-Path $PSScriptRoot 'mindmap-dependencies/node_modules'
$serial='emulator-5590'
$adb=Join-Path $Sdk 'platform-tools/adb.exe'
function Check([string]$what) { if ($LASTEXITCODE -ne 0) { throw "$what failed ($LASTEXITCODE)" } }
$name='AnviliteSmoke'
if ((& $adb devices) -match "^$serial\s") {throw "Test port already occupied"}
$manager=Join-Path $CommandLineBin 'avdmanager.bat'
'no' | & $manager create avd --name $name --package 'system-images;android-35;google_apis;x86_64' --device pixel_6
Check 'Isolated AVD creation'
$emulator=Join-Path $Sdk 'emulator/emulator.exe'
$avd=Start-Process -WindowStyle Hidden -FilePath $emulator -ArgumentList @('-avd',$name,'-port','5590','-no-window','-no-audio','-no-boot-anim','-no-snapshot','-gpu','swiftshader_indirect','-memory','2048','-cores','2') -PassThru -RedirectStandardOutput (Join-Path $run 'boot.log') -RedirectStandardError (Join-Path $run 'boot-error.log')
Write-Output "Started isolated Android emulator. Log directory: $run"
try {
  $ready=$false
  for($attempt=0;$attempt -lt 150;$attempt++) {
    if ($avd.HasExited) { Get-Content (Join-Path $run 'boot-error.log') -Tail 15;Get-Content (Join-Path $run 'boot.log') -Tail 15; throw "Emulator exited: $($avd.ExitCode)" }
    if ((& $adb -s $serial shell getprop sys.boot_completed 2>$null) -match '^1') {$ready=$true;break}
    Start-Sleep -Seconds 2
  }
  if (!$ready) {throw 'Android did not boot within five minutes'}
  & $adb -s $serial install $apk
  Check 'APK install'
  & $adb -s $serial shell input keyevent 82
  & $adb -s $serial shell cmd connectivity airplane-mode enable
  Check 'Enable airplane mode'
  function Connect-WebView {
    & $adb -s $serial shell am start -W -n com.anvilite.mobile/.MainActivity | Out-Null
    Check 'Offline launch'
    for($i=0;$i -lt 45;$i++){
      $appPid=(& $adb -s $serial shell pidof com.anvilite.mobile)
      if ($appPid -and ((& $adb -s $serial shell cat /proc/net/unix) -match "webview_devtools_remote_$appPid")) {
        return
      }
      Start-Sleep -Seconds 1
    }
    throw 'WebView debugger unavailable'
  }
  Connect-WebView
  Push-Location $root
  try { node .dev/audit/verify-android-ui.cjs --emulator; Check 'Android touch flow' } finally { Pop-Location }
  & $adb -s $serial shell am force-stop com.anvilite.mobile
  Check 'Stop test app'
  Connect-WebView
  Push-Location $root
  try { node .dev/audit/verify-android-ui.cjs --emulator --restart; Check 'Cold restart' } finally { Pop-Location }

  # Signing identities differ. This emulator was created above and contains only the test fixture.
  $release=Resolve-Path (Join-Path $root 'mobile/android/app/build/outputs/apk/release/app-release.apk')
  & $adb -s $serial uninstall com.anvilite.mobile | Out-Null
  Check 'Remove emulator fixture'
  & $adb -s $serial install $release | Out-Null
  Check 'Install signed release'
  & $adb -s $serial shell am start -W -n com.anvilite.mobile/.MainActivity | Out-Null
  Check 'Launch signed release'
  $rendered=$false
  for($i=0;$i -lt 12;$i++) {
    & $adb -s $serial shell uiautomator dump /sdcard/anvilite-release-ui.xml | Out-Null
    $tree=(& $adb -s $serial shell cat /sdcard/anvilite-release-ui.xml) -join ''
    if ($tree.Contains('android.webkit.WebView') -and $tree.Contains('待反馈')) { $rendered=$true; break }
    Start-Sleep -Seconds 1
  }
  if (!$rendered) {throw 'Signed release did not render the task page'}
  $releasePid=(& $adb -s $serial shell pidof com.anvilite.mobile).Trim()
  if ((& $adb -s $serial shell cat /proc/net/unix) -match "webview_devtools_remote_${releasePid}($|\s)") {
    throw 'Signed release exposes a WebView debugger'
  }
  Write-Output 'Signed release installed and rendered offline with WebView debugging disabled.'
} finally {
  if (!$avd.HasExited) { & $adb -s $serial emu kill 2>$null | Out-Null }
}
