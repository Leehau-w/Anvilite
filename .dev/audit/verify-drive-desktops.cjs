const { _electron }=require('playwright')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http')
const {randomUUID,createHash}=require('node:crypto')
const root=process.cwd(), dir=fs.mkdtempSync(path.join(os.tmpdir(),'anvilite-paired-test-'))
const marker=randomUUID(),files=new Map(), changes=[],offline=new Set(),devices=[]
const requests=new Map()
let port,folder,folderCreates=0,logins=0,duplicates=0
const server=http.createServer(async(req,res)=>{
  try {
    const u=new URL(req.url,'http://localhost'), p=u.searchParams, device=req.headers['x-test-device']
    const body=Buffer.concat(await Array.fromAsync(req)).toString()
    const json=(obj,status=200)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(obj))
    requests.set(device,(requests.get(device) || 0)+1)
    if(offline.has(device)) return json({},503)
    if(u.pathname==='/token'){
      const f=new URLSearchParams(body)
      if(f.get('grant_type')==='authorization_code'){assert.equal(createHash('sha256').update(f.get('code_verifier')).digest('base64url'),f.get('code'));logins++}
      else assert.equal(f.get('refresh_token'),'synthetic-refresh')
      return json({access_token:'synthetic-access',refresh_token:'synthetic-refresh'})
    }
    assert.equal(req.headers.authorization,'Bearer synthetic-access')
    if(u.pathname==='/drive/v3/about')return json({user:{emailAddress:'test@example.invalid'}})
    if(u.pathname==='/drive/v3/files'&&req.method==='POST'){
      if (folder) return json({},409)
      folder={...JSON.parse(body),createdTime:new Date().toISOString()};folderCreates++;return json(folder)
    }
    if(u.pathname==='/drive/v3/changes/startPageToken')return json({startPageToken:String(changes.length)})
    if(u.pathname==='/drive/v3/files/generateIds')return json({ids:[randomUUID()]})
    if(u.pathname==='/upload/drive/v3/files'){
      const boundary=req.headers['content-type'].split('boundary=')[1]
      const parts=body.split('--'+boundary).slice(1,3).map(x=>x.slice(x.indexOf('\r\n\r\n')+4,-2))
      const meta=JSON.parse(parts[0])
      if(files.has(meta.id)){duplicates++;return json({},409)}
      files.set(meta.id,{meta,content:parts[1]});changes.push({fileId:meta.id,file:meta});return json({id:meta.id})
    }
    if(u.pathname==='/drive/v3/changes'){
      return json({changes:changes.slice(Number(p.get('pageToken'))),newStartPageToken:String(changes.length)})
    }
    if(u.pathname==='/drive/v3/files')return json({files:p.get('q')?.includes('appProperties has') ? (folder?[folder]:[]) : [...files.values()].map(f=>f.meta)})
    const id=u.pathname.split('/').at(-1)
    if(id===folder?.id)return json(folder)
    const f=files.get(id)
    if(!f)return json({},404)
    if(p.get('alt')==='media')return res.end(f.content)
    return json(f.meta)
  }catch(e){console.error(e);res.writeHead(500).end()}
})
async function launch(device){
  const profile=path.join(dir,device)
  fs.mkdirSync(profile,{recursive:true})
  fs.writeFileSync(path.join(profile,'marker'),marker)
  fs.writeFileSync(path.join(profile,'desktop.json'),JSON.stringify({installed:{client_id:'test.apps.googleusercontent.com',client_secret:'dummy'}}))
  const env={...process.env,ANV_TEST_PROFILE:profile,ANV_TEST_MARKER:marker,ANV_TEST_ENDPOINT:'http://127.0.0.1:'+port,ANV_TEST_DEVICE:device,NODE_ENV:'production'}
  delete env.ELECTRON_RUN_AS_NODE;delete env.VITE_DEV_SERVER_URL
  const app=await _electron.launch({executablePath:path.join(root,'node_modules/electron/dist/electron.exe'),args:[path.join(__dirname,'drive-fixture-bootstrap.cjs')],env,timeout:25000})
  devices.push(app)
  const page=await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForFunction(async()=>!!(await window.electronAPI?.mcpGetStatus())?.ready)
  return {page,app}
}
const open=async p=>{await p.locator('form[data-drive-draft]').waitFor({state:'detached'});await p.getByTitle('设置',{exact:true}).click();await method(p).waitFor()}
const close=async p=>{await p.getByRole('dialog',{name:'设置'}).locator('button').first().click();await method(p).waitFor({state:'detached'})}
const method=p=>p.getByRole('combobox',{name:'同步方式',exact:true})
const panel=p=>p.locator('[data-drive-panel]')
async function add(p,title){
  const field=p.locator('[data-dashboard-card] input[placeholder]').first()
  await field.fill(title);await field.press('Enter');await field.blur()
}
async function test(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port
  const {page:a,app:appA}=await launch('A'),{page:b}=await launch('B')
  await a.getByTitle('添加习惯',{exact:true}).first().click({force:true})
  await a.getByPlaceholder('例如：晨跑 30 分钟').fill('Synthetic habit')
  await a.locator('form[data-drive-draft]').evaluate(f=>f.requestSubmit())
  await a.locator('[data-habit-complete]').first().waitFor()
  await open(a)
  const name=a.locator('[data-settings-modal] input[placeholder]').first()
  await name.fill('Leehau')
  await name.press('Enter')
  await a.locator('[data-account-id="default"]').getByText('Leehau',{exact:true}).waitFor()
  await a.screenshot({path:path.join(dir,'desktop-settings.png')})
  const boxes=await a.locator('[data-mcp-copy],[data-mcp-copy-codex]').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().toJSON()))
  assert.equal(boxes.length,2);assert.ok(Math.abs(boxes[0].y-boxes[1].y)<1);assert.ok(boxes[1].x>=boxes[0].right)
  assert.equal(await a.getByText('修改权限后须重新复制配置',{exact:true}).count(),1)
  await appA.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(900,600))
  assert.equal(await method(a).inputValue(),'folder')
  await a.getByRole('button',{name:'选择文件夹',exact:true}).click()
  await a.getByRole('button',{name:'写入同步文件',exact:true}).click()
  const snapshot=path.join(dir,'A','folder-sync','anvilite-sync-default.json')
  await a.waitForFunction(()=>!!JSON.parse(localStorage.getItem('anvilite-sync-base')||'null')?.dataVersion)
  await a.getByRole('checkbox',{name:'自动写入同步文件'}).check()
  assert.ok(fs.existsSync(snapshot))
  const original=fs.readFileSync(snapshot,'utf8')
  await method(a).selectOption('drive')
  assert.equal(await a.getByRole('button',{name:'写入同步文件',exact:true}).count(),0)
  fs.writeFileSync(path.join(dir,'A','cancel-picker-once'),'')
  const connect=panel(a).getByRole('button',{name:'连接 Google Drive'})
  await connect.click()
  await panel(a).getByText('未连接',{exact:true}).waitFor()
  assert.equal(await panel(a).getByRole('alert').count(),0)
  await a.locator('.sync-settings').screenshot({path:path.join(dir,'drive-setup.png')})
  await connect.click()
  await panel(a).getByText('这个账号还没有可用资料库。').waitFor()
  assert.equal(folderCreates,0)
  await panel(a).getByRole('button',{name:'创建资料库'}).click()
  await panel(a).getByText(/已与 Drive 同步/).waitFor()
  await open(b)
  await method(b).selectOption('drive')
  await panel(b).getByRole('button',{name:'连接 Google Drive'}).click()
  assert.equal(await panel(b).getByRole('combobox',{name:'资料库',exact:true}).inputValue(),folder.id)
  await panel(b).getByRole('button',{name:'加入资料库',exact:true}).click()
  await panel(b).getByText(/已与 Drive 同步/).waitFor()
  assert.equal(folderCreates,1)
  await a.locator('.sync-settings').screenshot({path:path.join(dir,'drive-connected.png')})
  await method(a).selectOption('folder')
  assert.equal(await a.getByRole('checkbox',{name:'自动写入同步文件'}).isChecked(),true)
  const countBefore=requests.get('A')
  await a.evaluate(()=>window.dispatchEvent(new Event('online')))
  const fits=await a.locator('.sync-settings').evaluate(el=>[el,...el.querySelectorAll('button')].every(n=>n.scrollWidth<=n.clientWidth+1))
  assert.equal(fits,true,'Folder settings with long paths should fit inside the panel')
  await a.locator('.sync-settings').screenshot({path:path.join(dir,'folder-sync.png')})
  assert.equal(requests.get('A'),countBefore)
  await method(a).selectOption('drive')
  await panel(a).getByText(/已与 Drive 同步/).waitFor()
  await close(a);await close(b)
  offline.add('A');offline.add('B')
  for(const [p,title] of [[a,'A offline'],[b,'B offline']]){
    await add(p,title);await p.locator('[data-habit-complete]').first().click();
    await p.waitForFunction(title=>JSON.parse(localStorage.getItem('anvilite-tasks')).state.tasks.some(t=>t.title===title),title)
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('anvilite-habits')).state.habits[0].totalCompletions===1)
    await open(p);await panel(p).getByRole('button',{name:'立即同步'}).click({force:true})
    await panel(p).getByRole('alert').waitFor()
  }
  devices.splice(devices.indexOf(appA),1);await appA.close()
  const {page:a2}=await launch('A');await open(a2)
  offline.clear()
  // Opening the window and the automatic retry timer drive both replicas.
  for(const p of [a2,b]) {
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('anvilite-tasks')||'{}').state?.tasks.length===2,{},{timeout:90000})
    await panel(p).getByText(/已与 Drive 同步/).waitFor({timeout:35000})
  }
  for(const p of [a2,b]){
    const result=await p.evaluate(()=>({
      tasks:JSON.parse(localStorage.getItem('anvilite-tasks')).state.tasks.map(t=>t.title).sort(),
      habit:JSON.parse(localStorage.getItem('anvilite-habits')).state.habits[0],
      history:JSON.parse(localStorage.getItem('anvilite-growth-events')).state.events.filter(e=>e.type==='habit_complete')
    }))
    assert.deepEqual(result.tasks,['A offline','B offline'])
    assert.equal(result.habit.totalCompletions,1);assert.equal(result.history.length,1)
    assert.equal(result.habit.lastAction.id,result.history[0].details.completionId)
    assert.equal(await panel(p).locator('[data-drive-conflict]').count(),0)
  }
  offline.add('A');offline.add('B')
  for(const [p,title] of [[a2,'A proposal'],[b,'B proposal']]){
    await close(p)
    await p.locator('[data-task-title]').getByText('A offline',{exact:true}).first().click()
    const input=p.locator('form[data-task-drawer] input[placeholder="输入任务标题..."]')
    await input.fill(title);await input.press('Enter')
    await p.locator('form[data-task-drawer]').waitFor({state:'detached'})
    await open(p)
  }
  offline.clear()
  for(const p of [a2,b])await p.evaluate(()=>window.dispatchEvent(new Event('online')))
  const conflict=panel(b).locator('[data-drive-conflict]')
  await conflict.first().waitFor({timeout:60000})
  await conflict.locator('summary').click()
  const chosen=conflict.locator('.sync-version').filter({hasText:'B proposal'})
  await chosen.getByRole('button',{name:'采用此版本'}).click()
  for(const p of [a2,b]){
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('anvilite-tasks')).state.tasks.some(t=>t.title==='B proposal'),{},{timeout:60000})
    await panel(p).locator('[data-drive-conflict]').first().waitFor({state:'detached',timeout:60000})
  }
  // A kept its independently edited version even after choosing B and receiving later merges.
  const local=a2.locator('[data-local-recovery]')
  const id=await a2.evaluate(async()=>{
    const points=await window.electronAPI.localRecovery('default',{op:'list'})
    const latest=points.find(p=>p.reason==='local'), archive=points.find(p=>p.reason==='drive')
    if (!latest || !archive) throw Error('Missing protected version')
    const data=JSON.parse(await window.electronAPI.localRecovery('default',{op:'read',id:latest.id})).data
    if (!data.tasks.tasks.some(t=>t.title==='A proposal')) throw Error('Cloud replaced latest local edit')
    return latest.id
  })
  assert.equal(fs.readFileSync(snapshot,'utf8'),original)
  await local.locator('summary').click()
  await local.getByRole('combobox').selectOption(id)
  await local.getByRole('button',{name:'恢复所选版本'}).click()
  await local.getByRole('button',{name:'确认恢复'}).click()
  await a2.waitForFunction(()=>localStorage.getItem('anvilite-recovery-paused')==='true' &&
    JSON.parse(localStorage.getItem('anvilite-tasks')).state.tasks.some(t=>t.title==='A proposal'))
  await a2.waitForFunction(async()=>!!(await window.electronAPI.mcpGetStatus())?.ready)
  const count=files.size
  // Close this profile after the restored document has fully opened.
  await a2.getByRole('dialog',{name:'设置'}).waitFor({state:'detached'})
  const currentA=devices.at(-1)
  devices.splice(devices.indexOf(currentA),1);await currentA.close()
  const {page:a3}=await launch('A')
  await open(a3)
  await a3.getByRole('button',{name:'继续同步'}).waitFor()
  await a3.evaluate(()=>window.dispatchEvent(new Event('online')))
  assert.equal(await a3.evaluate(()=>JSON.parse(localStorage.getItem('anvilite-tasks')).state.tasks.some(t=>t.title==='A proposal')),true)
  assert.equal(await b.evaluate(()=>JSON.parse(localStorage.getItem('anvilite-tasks')).state.tasks.some(t=>t.title==='B proposal')),true)
  assert.equal(files.size,count)
  await a3.getByRole('button',{name:'继续同步'}).click()
  await b.waitForFunction(()=>JSON.parse(localStorage.getItem('anvilite-tasks')).state.tasks.some(t=>t.title==='A proposal'),{},{timeout:60000})
  assert.equal(logins,2)
  console.log(JSON.stringify({test:'two isolated Electron desktops',paired:true,methodSwitch:true,pickerCanceled:true,autoDiscovered:true,folderCreates,screenshots:dir,restartedOffline:true,bidirectional:true,oneHabitReceipt:true,copyButtonsSameRow:true,conflictingTitleResolved:true,protectedLocalEdit:true,restoredAfterRestart:true,explicitResume:true,logins,uploads:files.size,duplicates}))
}
test().catch(async e=>{console.error(e);for(const app of devices){try{console.error((await (await app.firstWindow()).locator('.sync-settings').innerText({timeout:800})).slice(0,1200));console.error(await (await app.firstWindow()).locator('[data-drive-panel] pre').allTextContents())}catch{}}process.exitCode=1}).finally(async()=>{
  for(const app of devices.reverse())await app.close().catch(()=>{})
  server.closeAllConnections();server.close()
})
