const { app,dialog,shell }=require('electron')
const fs=require('node:fs'),path=require('node:path'),http=require('node:http')
const {pathToFileURL}=require('node:url')
const profile=process.env.ANV_TEST_PROFILE
if (!profile || fs.readFileSync(path.join(profile,'marker'),'utf8')!==process.env.ANV_TEST_MARKER) throw Error('Synthetic profile required')
app.setPath('userData',profile)
app.setPath('sessionData',path.join(profile,'session'))
app.disableHardwareAcceleration()
app.on('browser-window-created',(_e,win)=>{
  win.setOpacity(0);win.setSkipTaskbar(true);win.setFocusable(false);win.webContents.setBackgroundThrottling(false)
  win.show=win.showInactive=win.focus=()=>{};win.hide()
})
dialog.showOpenDialog=async (...args)=>{
  if (args.at(-1).properties.includes('openDirectory')) {
    const folder=path.join(profile,'folder-sync')
    fs.mkdirSync(folder,{recursive:true})
    return {canceled:false,filePaths:[folder]}
  }
  const cancel=path.join(profile,'cancel-picker-once')
  if (fs.existsSync(cancel)) {fs.unlinkSync(cancel);return {canceled:true,filePaths:[]}}
  return {canceled:false,filePaths:[path.join(profile,'desktop.json')]}
}
shell.openExternal=async uri=>{
  const u=new URL(uri),p=u.searchParams
  if(u.origin!=='https://accounts.google.com'||p.get('code_challenge_method')!=='S256') throw Error('Unexpected authorization request')
  const callback=new URL(p.get('redirect_uri'))
  if(callback.hostname!=='127.0.0.1') throw Error('Unexpected callback')
  callback.searchParams.set('code',p.get('code_challenge'));callback.searchParams.set('state',p.get('state'))
  http.get(callback,res=>res.resume()).on('error',()=>{})
}
const network=global.fetch
global.fetch=(url,init)=>{
  const u=new URL(url)
  if(!['https://oauth2.googleapis.com','https://www.googleapis.com'].includes(u.origin)) throw Error('Unexpected network destination')
  return network(process.env.ANV_TEST_ENDPOINT+u.pathname+u.search,{...init,headers:{...init.headers,'X-Test-Device':process.env.ANV_TEST_DEVICE}})
}
import(pathToFileURL(path.join(process.cwd(),'dist-electron/main.js')).href).catch(e=>{console.error(e);app.quit()})
