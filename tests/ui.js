// Exercise the extension's message bridge and actual Python worker in Chromium.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {chromium} = require('playwright-core')
const Module=require('node:module')
const root=path.resolve(__dirname,'..')
let run, send, save, dispose, page, html, model, lastPose, loads=0
const vscode = {
    Uri:{file:fsPath=>({fsPath,scheme:'file'})},ViewColumn:{Beside:2},
    workspace:{isTrusted:true,textDocuments:[],getConfiguration:()=>({get:k=>k==='reloadOnSave'||process.env.MJCF_PYTHON}),
        onDidSaveTextDocument:fn=>{save=fn;return {dispose(){}}}},
    commands:{registerCommand:(k,fn)=>{run=fn}},
    window:{createWebviewPanel:()=>({
        webview:{cspSource:"'self'",asWebviewUri:()=>'/media',set html(v){html=v},
            postMessage:m=>{
                if(m.type==='model'){model=m; loads++}
                if(m.type==='pose')lastPose=m
                return page.evaluate(x=>window.dispatchEvent(new MessageEvent('message',{data:x})),m)
            },
            onDidReceiveMessage:fn=>{send=fn;return {dispose(){}}}},
        onDidDispose:fn=>{const previous=dispose;dispose=()=>{previous?.();fn()}}
    })}
}
const original=Module._load
Module._load=function(x,...args){return x==='vscode'?vscode:original.call(this,x,...args)}
const prefs = new Map()
require('../extension').activate({extensionPath:root,subscriptions:[],globalState:{
    get:key=>prefs.get(key),update:async(key,value)=>prefs.set(key,value)
}})
Module._load=original

async function wait(test){
    for(let i=0;i<350;i++){
        if(await test())return
        await page.waitForTimeout(50)
    }
    throw Error('Timed out: '+await page.locator('#notice').innerText())
}
async function main(){
    const browser=await chromium.launch({executablePath:process.env.CHROME || '/usr/bin/google-chrome',
        args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']})
    try{
        page=await browser.newPage({viewport:{width:980,height:680}})
        page.on('console',m=>{if(m.type()==='error')console.error(m.text())})
        page.on('pageerror',e=>console.error(e))
        await page.route('**/*',route=>{
            const p=new URL(route.request().url()).pathname
            if (p==='/')return route.fulfill({contentType:'text/html',body:html})
            if(['/media/viewer.css','/media/viewer.js'].includes(p))return route.fulfill({path:root+p})
            return route.abort()
        })
        await page.exposeFunction('submitPreview',m=>send(m))
        await page.addInitScript(()=>{window.acquireVsCodeApi=()=>({postMessage:m=>window.submitPreview(m),getState:()=>null,setState:()=>{}})})
        // Check the projected axis labels from the packaged renderer, including camera roll.
        await page.addInitScript(()=>{
            window.axisLabels={}
            const fill=CanvasRenderingContext2D.prototype.fillText
            CanvasRenderingContext2D.prototype.fillText=function(label,x,y,...args){
                if(this.canvas.id==='overlay' && /^[XYZ]$/.test(label))window.axisLabels[label]=[x,y]
                return fill.call(this,label,x,y,...args)
            }
        })
        async function checkIso(){
            await wait(()=>page.evaluate(()=>{
                const {X,Y,Z}=window.axisLabels
                return X && Y && Z && X[0]<Z[0] && Z[0]<Y[0] && Z[1]<X[1] &&
                    Math.abs(X[1]-Y[1])<.01 && Math.abs(X[0]+Y[0]-2*Z[0])<.01 &&
                    Math.abs((Y[0]-X[0])/(Y[1]-Z[1])-2/Math.sqrt(3))<.001
            }))
        }
        const base=process.env.MJCF_DATA || root
        async function open(file){
            if(dispose){dispose();dispose=undefined}
            model=lastPose=null
            const uri=vscode.Uri.file(path.resolve(base,file))
            await run(uri)
            await page.goto('http://preview.test/')
            await wait(()=>model)
            await page.waitForSelector('#notice',{state:'hidden',timeout:7000})
            await page.waitForTimeout(300)
            console.log(file,await page.locator('#stats').innerText(),await page.locator('#depth').innerText())
            return uri
        }
        await open(path.join(root,'examples/arm.xml'))
        assert.equal(model.joints.length,4)
        await checkIso()
        await page.click('#front')
        await wait(()=>page.evaluate(()=>Math.abs(window.axisLabels.Y[1]-window.axisLabels.Z[1]-36)<.01))
        await page.click('#iso')
        await checkIso()
        if(process.env.SNAP)await page.screenshot({path:path.join(process.env.SNAP,'preview.png')})
        await page.locator('input[type=range]:enabled').first().evaluate(e=>{e.value=30;e.dispatchEvent(new Event('input'))})
        await wait(()=>lastPose)
        assert(Math.abs(lastPose.q[0]-Math.PI/6)<.0001)
        assert(!await page.isVisible('#loopGroup'))
        await open(path.join(root,'examples/fourbar.xml'))
        assert.equal(model.loops.length,1)
        assert.deepEqual(model.loops[0].bodies,[3,4])
        assert.equal(model.closure,'closed')
        assert.equal(await page.locator('.loopEdge').count(),2)
        await page.click('.loopCard')
        assert.deepEqual(await page.locator('#tree .chosen .bodyName').allTextContents(),['coupler','rocker'])
        await page.click('#side')
        await page.click('#ortho')
        await page.waitForTimeout(250)
        const capture=async name=>{
            if(process.env.SNAP)await page.screenshot({path:path.join(process.env.SNAP,name+'.png')})
        }
        await capture('fourbar-start')
        // Probe the input crank halfway up its length in the orthographic side view.
        const canvas=await page.locator('#model').boundingBox()
        const x=canvas.x+canvas.width*.5-canvas.height*.274, y=canvas.y+canvas.height*.5
        await page.mouse.move(x,y)
        await page.mouse.down()
        await page.mouse.move(x+45,y,{steps:8})
        await page.mouse.up()
        await wait(()=>lastPose && lastPose.q[0]>.15)
        await page.waitForTimeout(250)
        assert.equal(lastPose.closure,'closed')
        assert(lastPose.anchors[0].gap<1e-7)
        assert(Math.abs(lastPose.q[1]+lastPose.q[0])<2e-6)
        assert(Math.abs(lastPose.q[2]-lastPose.q[0])<2e-6)
        console.log('Crank drag PASS',lastPose.q,lastPose.anchors[0].gap)
        const slider=page.locator('input[type=range]').first()
        const setAngle=async deg=>slider.evaluate((node,angle)=>{
            node.value=angle;node.dispatchEvent(new Event('input'))
        },deg)
        await setAngle(30)
        await wait(()=>Math.abs(lastPose.q[0]-Math.PI/6)<1e-6)
        await wait(()=>page.evaluate(()=>document.querySelectorAll('.joint input[type=number]')[2].value==='30'))
        assert.equal(await page.locator('.loopCard output').innerText(),'Closed · 0.0000 mm')
        await page.click('#zh')
        await page.waitForTimeout(180)
        assert((await page.locator('.loopCard output').innerText()).includes('已闭合'))
        await page.setViewportSize({width:1180,height:970})
        await page.waitForTimeout(200)
        await page.click('#fit')
        await page.waitForTimeout(180)
        await capture('fourbar')
        await page.locator('.loopEdge').first().click()
        assert.equal(await page.locator('#tree .chosen').count(),0)
        await page.locator('.loopEdge').last().click()
        assert.equal(await page.locator('#tree .chosen').count(),2)
        await page.uncheck('#solve')
        await wait(()=>lastPose.closure==='off')
        await setAngle(0)
        await wait(()=>lastPose.anchors[0].gap>.05)
        await page.waitForTimeout(150)
        await page.click('#fit')
        await page.waitForTimeout(180)
        await capture('fourbar-gap')
        await page.check('#solve')
        await wait(()=>lastPose.closure==='closed')
        assert(lastPose.anchors[0].gap<=1e-7)
        await page.click('#reset')
        await wait(()=>Object.values(lastPose.q).every(v=>Math.abs(v)<1e-9))
        await page.setViewportSize({width:980,height:680})
        await page.click('#en')
        await wait(()=>prefs.get('previewLanguage')==='en')
        if(!process.env.MJCF_DATA) return console.log('PASS desk arm')
        const uri=await open('robot_description/specialist_robot/specialist_robot.xml')
        assert.equal(model.count,0)
        const snap=async name=>{if(process.env.SNAP)await page.screenshot({path:path.join(process.env.SNAP,name+'.png')})}
        assert.equal(await page.locator('html').getAttribute('lang'),'en')
        assert.equal(await page.locator('#visual').innerText(),'Visuals')
        assert.equal(await page.locator('header #collision').count(),0)
        assert.equal(await page.locator('aside .options #collision').count(),1)
        const c = await page.locator('#collision').boundingBox()
        const b = await page.locator('#inertia').boundingBox()
        assert(Math.abs(c.y-b.y)<2)
        const visibleNames=()=>page.locator('#tree .bodyName:visible').allTextContents()
        const bodyRow=name=>page.locator('#tree .row').filter({has:page.getByText(name,{exact:true})})
        assert.equal((await visibleNames()).length,9)
        assert.equal(await page.locator('#tree .disclosure').count(),3)
        const bodySection=page.locator('details').filter({has:page.locator('#tree')})
        const treeShot=async name=>{
            if(process.env.SNAP)await bodySection.screenshot({path:path.join(process.env.SNAP,name+'.png')})
        }
        await treeShot('body-tree')
        const left=bodyRow('left_finger'), tag=bodyRow('left_finger_tag')
        await left.locator('.disclosure').click()
        assert(!await tag.isVisible())
        assert(await bodyRow('right_finger_tag').isVisible())
        assert.equal(await page.locator('#tree input:checked').count(),9)
        await left.locator('input').uncheck()
        assert(!await tag.locator('input').isChecked())
        assert(await bodyRow('right_finger').locator('input').isChecked())
        await page.click('#all')
        assert(!await tag.isVisible())
        await page.fill('#filter','LEFT_finger_tag')
        assert.deepEqual(await visibleNames(),['base','left_finger','left_finger_tag'])
        await treeShot('body-filter')
        await page.fill('#filter','no such body')
        assert(await page.isVisible('#noBodies'))
        await page.fill('#filter','')
        assert(!await tag.isVisible())
        await page.click('#collapseTree')
        assert.deepEqual(await visibleNames(),['base'])
        await page.click('#expandTree')
        assert.equal((await visibleNames()).length,9)
        await page.uncheck('#branch')
        await left.locator('input').uncheck()
        assert(await tag.locator('input').isChecked())
        await page.click('#all')
        await page.check('#branch')
        await tag.locator('.bodyName').click()
        assert(await page.locator('#tree .chosen').isVisible())
        await tag.locator('.bodyName').click()
        await page.locator('aside').evaluate(n=>n.scrollTop=0)
        await snap('specialist')
        await page.keyboard.press('c')
        assert(await page.isChecked('#collision'))
        await page.click('#inertia')
        assert(await page.isChecked('#collision'))
        await page.keyboard.press('c')
        assert(!await page.isChecked('#collision'))
        await page.click('#inertia')
        await page.click('#flat')
        assert(await page.isChecked('#flat'))
        await page.click('#flat')
        for(const k of ['collision','visual','contacts'])await page.click('#'+k)
        await page.waitForTimeout(300)
        await snap('collision')
        await page.locator('input[type=range]:enabled').first().evaluate(e=>{e.value=30;e.dispatchEvent(new Event('input'))})
        await wait(()=>lastPose)
        assert(Math.abs(lastPose.q[0]-Math.PI/6)<.0001)
        assert.equal(lastPose.q[0],lastPose.q[1])
        const countBefore=loads
        await page.click('#zh')
        await wait(()=>prefs.get('previewLanguage')==='zh')
        assert.equal(await page.locator('html').getAttribute('lang'),'zh-CN')
        assert.equal(await page.locator('#collision + span').innerText(),'碰撞体')
        assert.equal(await page.locator('#inertia + span').innerText(),'惯量盒')
        assert((await page.locator('#stats').innerText()).includes('连杆'))
        assert.equal(await page.locator('#depth').innerText(),'无接触')
        assert((await page.locator('#filter').getAttribute('placeholder')).includes('连杆'))
        assert(await page.isChecked('#collision'))
        assert.equal(await page.locator('input[type=range]:enabled').first().inputValue(),'30')
        assert.equal(loads,countBefore)
        await page.waitForTimeout(200)
        assert.equal(await page.locator('#collapseTree').getAttribute('title'),'全部折叠')
        assert.equal(await left.locator('.disclosure').getAttribute('aria-label'),'折叠 left_finger')
        await treeShot('body-tree-zh')
        await snap('zh')
        await page.click('#link')
        assert.equal(await page.locator('input[type=range]:enabled').count(),2)
        await page.click('#reset')
        await wait(()=>lastPose.q[0]===0)
        await page.click('#axes')
        await page.click('#ortho')
        await page.click('#top')
        await page.click('#tree input >> nth=0')
        await page.click('#all')
        await left.locator('.disclosure').click()
        const prev=loads
        save({uri})
        await wait(()=>loads===prev+1)
        await page.waitForSelector('#notice',{state:'hidden'})
        assert.equal(await left.locator('.disclosure').getAttribute('aria-expanded'),'false')
        await open('robot_description/specialist_handheld/specialist_handheld.xml')
        assert.equal(await page.locator('html').getAttribute('lang'),'zh-CN')
        await page.click('#en')
        await wait(()=>prefs.get('previewLanguage')==='en')
        assert.equal(await page.locator('#inertia + span').innerText(),'Inertia boxes')
        assert.equal(await page.locator('#depth').innerText(),'No contacts')
        await snap('handheld')
        await open('robot_description/umi_gripper/umi_gripper.xml')
        await checkIso()
        await snap('umi')
        await page.setViewportSize({width:620,height:610})
        await open('environment/assets/AirPodsPro2/AirPodsPro2Case.xml')
        assert.equal(await page.locator('html').getAttribute('lang'),'en')
        await page.click('#menu')
        await snap('narrow')
        await page.locator('input[type=range]:enabled').first().evaluate(e=>{e.value=90;e.dispatchEvent(new Event('input'))})
        await wait(()=>lastPose)
        assert(Math.abs(lastPose.q[model.joints[0].id]-Math.PI/2)<.0001)
        await page.click('#menu')
        await page.waitForTimeout(250)
        await snap('case')
        await open('robot_description/g1_29dof_with_hand/g1_29dof_with_hand.xml')
        await snap('g1')
        await open('environment/assets/XboxWirelessController1914/XboxWirelessController1914.xml')
        await snap('xbox')
        // Only this extra preview gets a test camera and depth probe.
        const source=['viewer.js','tests/tag-probe.js'].map(p=>fs.readFileSync(path.join(root,p),'utf8')).join('\n')
        const js=require('esbuild').buildSync({stdin:{contents:source,resolveDir:root},bundle:true,write:false})
        await page.route('**/media/viewer.js',route=>route.fulfill({
            contentType:'application/javascript',body:js.outputFiles[0].text
        }))
        await page.setViewportSize({width:808,height:1509})
        await open('robot_description/specialist_handheld/specialist_handheld.xml')
        await page.click('#menu')
        const views={top:[.034,.006,.274],angled:[.12,-.16,.318],far:[.19,.24,.66],ortho:[.034,.006,.274]}
        for (const [name, offset] of Object.entries(views)){
            if (name==='ortho')await page.click('#ortho')
            const tags=await page.evaluate(p=>window.sampleTags(p),offset)
            await snap("tags-"+name)
            assert.equal(tags.length,3)
            for(const tag of tags){
                assert.equal(tag.samples,2025)
                assert.equal(tag.misses,0,name+' '+tag.name)
            }
            console.log(name,'PASS',tags.length*2025,'AprilTag samples')
            if(name==='top' && process.env.SNAP)await page.screenshot({
                path:path.join(process.env.SNAP,'tags-detail.png'),clip:{x:30,y:420,width:736,height:680}
            })
        }
        console.log('PASS')
    }finally{dispose?.(); await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
