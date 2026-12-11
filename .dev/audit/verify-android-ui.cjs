// Runs only with an isolated browser profile or the dedicated test emulator.
const {chromium,_android}=require('playwright')
const http=require('node:http'), path=require('node:path'), fs=require('node:fs'), assert=require('node:assert/strict')
const root=path.resolve('mobile/www'), out=path.resolve('.dev/audit/android-ui')
fs.mkdirSync(out,{recursive:true})
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost'), file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname))
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return res.writeHead(404).end()
  res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html')
  fs.createReadStream(file).pipe(res)
})
const native=process.argv.includes('--emulator')
async function test() {
  let browser, device
  try {
    let page
    async function attachApp() {
      const devices=await _android.devices({omitDriverInstall:true})
      device=devices.find(d=>d.serial()==='emulator-5590')
      assert.ok(device,'Expected the dedicated test emulator')
      const view=await device.webView({pkg:'com.anvilite.mobile'},{timeout:30000})
      page=await view.page()
      const candidates=page.context().pages().filter(candidate=>candidate.url().startsWith('https://localhost'))
      page=await Promise.any((candidates.length?candidates:[page]).map(async candidate=>{
        await candidate.locator('nav').waitFor({timeout:30000})
        return candidate
      }))
    }
    if(native) {
      await attachApp()
    } else {
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
      browser=await chromium.launch({channel:'chrome',headless:true})
      page=await browser.newPage({viewport:{width:360,height:760},isMobile:true,hasTouch:true})
      await page.goto('http://127.0.0.1:'+server.address().port)
    }
    page.setDefaultTimeout(10000)
    const errors=[]
    page.on('pageerror',err=>errors.push(err.message))
    if(process.argv.includes('--restart')) {
      await page.getByRole('heading',{name:'Tasks',exact:true}).waitFor()
      const result=await page.evaluate(()=>({
        task:JSON.parse(localStorage.getItem('anvilite-tasks')).state.tasks[0],
        habit:JSON.parse(localStorage.getItem('anvilite-habits')).state.habits[0],
        checks:JSON.parse(localStorage.getItem('anvilite-sops')).state.executionChecks,
      }))
      assert.equal(result.task.status,'waiting');assert.equal(result.habit.actualMinutes,23)
      assert.equal(result.habit.totalCompletions,1);assert.equal(Object.values(result.checks).flat().length,1)
      // Import a copy with a different task title, then recover the on-device version.
      const sync=()=>page.getByRole('button',{name:'Sync',exact:true}).click()
      await sync()
      // Force Android to destroy the Activity behind the picker. The export must
      // finish using the captured file even though its original JS promise is gone.
      await device.shell('settings put global always_finish_activities 1')
      await page.getByRole('button',{name:'Export Data',exact:true}).click()
      // Confirm the system file picker on this disposable Android profile.
      let saved=false
      let lastTree=''
      const deadline=Date.now()+45000
      while(Date.now()<deadline && !saved) {
        await device.shell('uiautomator dump /sdcard/window.xml')
        const tree=(await device.shell('cat /sdcard/window.xml')).toString()
        lastTree=tree
        const button=(tree.match(/<node\b[^>]*>/g) ?? []).find(node=>
          /package="(?:com\.google\.android|com\.android)\.documentsui"/.test(node) &&
          (/resource-id="(?:android:id\/button1|[^"]+:id\/button_save)"/.test(node) ||
           /text="(?:SAVE|Save|保存)"/.test(node) && /clickable="true"/.test(node)))
        const bounds=button?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
        if (bounds) {
          const [,left,top,right,bottom]=bounds.map(Number)
          await device.shell('input tap '+Math.floor((left+right)/2)+' '+Math.floor((top+bottom)/2))
          saved=true
        }
      }
      if (!saved) fs.writeFileSync(path.join(out,'picker-diagnostics.xml'),lastTree)
      assert.ok(saved,'Could not confirm the Android export document')
      let backup
      const expiry=Date.now()+45000
      while (!backup && Date.now()<expiry) {
        const text=(await device.shell('cat /sdcard/Download/Anvilite-backup.json')).toString()
        try { backup=JSON.parse(text) } catch { await new Promise(resolve=>setTimeout(resolve,400)) }
      }
      assert.ok(backup,'Expected a complete JSON document after Activity recreation')
      await device.shell('settings put global always_finish_activities 0')
      await device.close()
      await attachApp()
      page.setDefaultTimeout(20000)
      await sync()
      assert.equal(backup.data.tasks.tasks[0].title,'确认回信')
      assert.ok(backup.data.mindMaps.maps.some(map=>map.title==='本周安排'))
      assert.ok(backup.data.inspirations.inspirations.some(idea=>idea.content==='旅行灵感'))
      backup.data.tasks.tasks[0].title='Imported offline'
      const content=JSON.stringify(backup)
      await page.locator('input[type=file]').setInputFiles({name:'offline.json',mimeType:'application/json',buffer:Buffer.from(content)})
      await page.getByRole('button',{name:'Confirm Import',exact:true}).click()
      const taskList=()=>page.getByRole('button',{name:'Awaiting Feedback',exact:true})
      const waitForTitle=async title=>{
        await taskList().click()
        await page.getByRole('button',{name:title,exact:true}).waitFor()
      }
      await waitForTitle('Imported offline')
      await sync()
      await page.getByRole('button',{name:'Resume sync',exact:true}).first().waitFor()
      const versions=page.locator('[data-local-recovery]')
      await versions.locator('summary').click()
      const before=versions.locator('option').filter({hasText:'Before local restore'}).first()
      await before.waitFor({state:'attached'})
      await versions.locator('select').selectOption(await before.getAttribute('value'))
      await versions.getByRole('button',{name:'Restore selected version'}).click()
      await versions.getByRole('button',{name:'Confirm restore'}).click()
      await waitForTitle('确认回信')
      console.log(JSON.stringify({native,coldRestart:true,oneHabitCompletion:true,workflowCheck:true,offlineImportAndRestore:true}))
      return
    }
    const btn=(name,parent=page)=>parent.getByRole('button',{name,exact:true})
    const nav=name=>btn(name,page.locator('nav')).click()
    const back=async()=>{
      if(native) await device.shell('input keyevent 4')
      else await page.evaluate(()=>window.dispatchEvent(new Event('anvilite-back',{cancelable:true})))
    }
    await btn('创建任务').tap()
    await page.locator('[data-app-drawer]').waitFor()
    const dismiss=page.locator('[data-app-drawer] [data-back-dismiss]')
    const touchSize=await dismiss.boundingBox()
    assert.ok(touchSize.width>=44 && touchSize.height>=44)
    await back()
    await page.locator('[data-app-drawer]').waitFor({state:'detached'})
    await btn('创建任务').tap()
    await page.getByPlaceholder('输入任务标题...').fill('确认回信')
    await btn('创建',page.locator('form[data-task-drawer]')).click()
    await btn('移入待反馈').click()
    await btn('待反馈').click()
    await btn('完成任务').click()
    await btn('已完成').click()
    await btn('撤销').click()
    await btn('待反馈').click()
    await btn('确认回信').waitFor()
    await page.screenshot({path:path.join(out,native?'emulator-tasks.png':'phone-tasks.png')})
    const textStyles=await page.evaluate(()=>({
      title:getComputedStyle(document.querySelector('main h1')).fontSize,
      item:getComputedStyle(document.querySelector('.item-name')).fontSize,
      bodyFont:getComputedStyle(document.body).fontFamily,
      phoneFont:getComputedStyle(document.querySelector('.phone')).fontFamily,
    }))
    assert.equal(textStyles.title,'20px')
    assert.equal(textStyles.item,'14px')
    assert.equal(textStyles.bodyFont,textStyles.phoneFont)
    await nav('习惯')
    await btn('添加习惯').click()
    await page.getByPlaceholder('例如：晨跑 30 分钟').fill('阅读')
    await btn('创建',page.locator('[data-drive-draft]')).click()
    assert.equal(await page.locator('[data-habit-duration]').count(),0)
    await btn('跳过').click();await btn('撤销').click();await btn('打卡').click()
    await page.locator('[data-habit-duration]').click()
    await page.getByRole('spinbutton').fill('23')
    await btn('保存',page.getByRole('dialog')).click()
    await nav('流程')
    await page.locator('details.flow summary').first().click()
    await page.locator('details.flow[open] input[type=checkbox]').first().check()
    await page.reload()
    await nav('习惯')
    assert.match(await page.locator('[data-habit-duration]').innerText(),/23/)
    await nav('流程')
    await page.locator('details.flow summary').first().click()
    assert.ok(await page.locator('details.flow[open] input[type=checkbox]').first().isChecked())
    async function workspace(id) {
      await nav('更多')
      await page.locator('[data-workspace-page="'+id+'"]').click()
    }
    async function fits() {
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Workspace should fit phone width')
    }
    await workspace('dashboard')
    await page.locator('[data-dashboard-card]').first().waitFor()
    await fits()
    await workspace('tasks')
    await page.locator('[data-task-category-create]').waitFor()
    await fits()
    await workspace('sop')
    await page.getByText('+ 新建流程',{exact:true}).first().click()
    await page.getByPlaceholder('流程标题').fill('出门清单')
    await btn('保存',page.locator('[data-drive-draft]')).last().click()
    await page.locator('[data-sop-id]').filter({hasText:'出门清单'}).waitFor()
    await btn('复制流程').click()
    await page.locator('[data-sop-id]').filter({hasText:'出门清单'}).nth(1).waitFor()
    await fits()
    await workspace('mindmap')
    await page.locator('[data-mindmap-new]').click()
    await page.locator('[data-mindmap-name]').fill('本周安排')
    await btn('保存',page.getByRole('dialog')).click()
    await page.locator('[data-mindmap-add-child]').click()
    await btn('移到左侧').click()
    await btn('撤销').click()
    await page.locator('[data-mindmap-link]').click()
    await page.locator('[data-mindmap-link-task]').first().click()
    await fits()
    await workspace('milestone')
    await page.locator('[data-personal-stats]').waitFor()
    await page.locator('[data-add-activity]').click()
    await page.locator('[data-activity-title]').fill('首次出发')
    await btn('保存',page.locator('[data-activity-editor]')).click()
    await page.getByText('首次出发',{exact:true}).first().waitFor()
    await workspace('worldmap')
    await page.getByText('生活',{exact:true}).first().waitFor()
    await fits()
    await workspace('inspiration')
    await page.getByPlaceholder('记下这个想法…').fill('旅行灵感')
    await page.getByRole('button',{name:/保存.*↵/}).click()
    await page.getByText('旅行灵感',{exact:true}).first().waitFor()
    await btn('关闭',page.getByRole('dialog')).click()
    await workspace('settings')
    const username=page.locator('[data-settings-modal] input[placeholder]').first()
    await username.fill('Leehau')
    await username.press('Enter')
    const own=page.locator('[data-account-id="default"]')
    await own.getByText('Leehau',{exact:true}).waitFor()
    await username.fill('')
    await username.blur()
    assert.equal(await username.inputValue(),'Leehau')
    await page.screenshot({path:path.join(out,native?'emulator-settings.png':'phone-settings.png')})
    await page.locator('[data-theme-option="mint-paper"]').tap()
    assert.equal(await page.locator('html').getAttribute('data-theme'),'mint-paper')
    await back()
    await page.locator('[data-settings-modal]').waitFor({state:'detached'})
    await nav('同步')
    if(native) {
      await btn('连接 Google Drive').waitFor()
      await page.locator('[data-local-recovery] summary').click()
      await page.locator('[data-local-recovery] select option').first().waitFor({state:'attached'})
      // Exercise the actual SQLite bridge above CursorWindow's per-row limit and
      // keep this fixture outside the account's restorable version namespace.
      const stored=await page.evaluate(async()=>{
        const storage=window.Capacitor.Plugins.PhoneStorage
        const id='audit:large-snapshot', content='离线'.repeat(520000)
        await storage.save({id,kind:'audit',content})
        await storage.save({id,kind:'audit',content:'overwrite',keep:true})
        return (await storage.read({id})).content===content
      })
      assert.equal(stored,true)
    }
    await page.locator('select').filter({has:page.locator('option[value=en]')}).selectOption('en')
    assert.equal(await page.locator('html').getAttribute('lang'),'en')
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({native,waitingUndo:true,habitDuration:23,workflowCheckAfterReload:true,english:true,screenshots:out}))
  } finally { if(device) await device.close();if(browser) await browser.close();server.close() }
}
test().catch(e=>{console.error(e);process.exitCode=1})
