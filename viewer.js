import * as T from 'three'
import messages from './strings.json'
import {splitNormals} from './normals.mjs'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'

const vscode = acquireVsCodeApi()
const $ = id => document.getElementById(id)
const el = (tag, text, cls) => {
    const n = document.createElement(tag)
    if (text != null) n.textContent = text
    if (cls) n.className = cls
    return n
}
const on = id => $(id).classList.contains('on')
const checked = id => $(id).checked
const toggle = id => $(id).classList.toggle('on')
const post = msg => vscode.postMessage({...msg, id})
const vec = (x=0,y=0,z=0) => new T.Vector3(x,y,z)
const stage = $('stage'), canvas = $('model'), overlay = $('overlay'), ctx = overlay.getContext('2d')
const renderer = new T.WebGLRenderer({canvas,antialias:true,alpha:true})
const scene = new T.Scene(), rig = new T.Group()
const fill = new T.HemisphereLight(0xe2efff,0xb1b7c8,1.68)
const key = new T.DirectionalLight(0xfff5e5,2.1), rim = new T.DirectionalLight(0xb5e6ff,1.4)
key.position.set(3,-4,6)
rim.position.set(-2,3,2)
scene.add(fill,key,rim,rig)
const perspective = new T.PerspectiveCamera(36,1,.001,100)
const ortho = new T.OrthographicCamera(-1,1,1,-1,.001,100)
const panel = document.querySelector('aside')
panel.hidden = window.innerWidth < 701
let camera=perspective, controls, grid, width=1, height=1, size=1, center=vec(), frame
let id, model, meshes=[], parts=[], bodies=[], joints=[], rows=[], values={}, selected=-1, contacts=[], points=[]
let mode='iso', drag, start, reloadState
let language=document.documentElement.lang==='zh-CN'?'zh':'en'
let notice={key:'reading'}, contactCount=0
function t(key,...args){
    return messages[key][language==='zh'?1:0].replace(/\{(\d+)\}/g,(_,i)=>args[i])
}
function updateLanguage(next){
    language=next
    document.documentElement.lang=language==='zh'?'zh-CN':'en'
    for(const key of ['en','zh']){
        $(key).classList.toggle('on',key===language)
        $(key).setAttribute('aria-pressed',String(key===language))
    }
    for(const node of document.querySelectorAll('[data-label]'))node.textContent=t(node.dataset.label)
    for(const node of document.querySelectorAll('[data-tip]'))node.title=t(node.dataset.tip)
    $('filter').placeholder=t('filter')
    if(!$('notice').hidden)showNotice(notice)
    if(model){
        updateSummary()
        updateTree()
        updateDepth()
        updateLoops()
        makeSliders()
        invalidate()
    }
}
for(const key of ['en','zh'])$(key).onclick=()=>{
    if(language===key)return
    updateLanguage(key)
    post({type:'language',language:key})
}
const stored = vscode.getState() || {}
for (const k of ['collision','grid','axes','wire','flat','inertia','labels','branch','link']) {
    if (k in stored) $(k).checked = stored[k]
}
function remember(){
    vscode.setState(Object.fromEntries(['collision','grid','axes','wire','flat','inertia','labels','branch','link'].map(k=>[k,checked(k)])))
}

// A fixed near plane relative to model size loses depth precision as the
// camera moves back. A 50 µm relief can then fall in the same depth bin as
// its backing plate. Fit the range to the view without moving any geometry.
const viewCenter = vec()
function updateDepthRange() {
    camera.updateMatrixWorld()
    const distance = controls.getDistance()
    let closest = Infinity
    let farthest = camera.position.distanceTo(center) + 3 * size // include the grid
    for (const p of parts) {
        if (!p.visible || !p.parent.visible) continue
        if (!p.geometry.boundingSphere) p.geometry.computeBoundingSphere()
        const sphere = p.geometry.boundingSphere
        if (sphere.isEmpty()) continue
        // MJCF sizes and mesh scales are baked into vertices. These transforms
        // contain rotation and translation only.
        viewCenter.copy(sphere.center).applyMatrix4(p.matrixWorld).applyMatrix4(camera.matrixWorldInverse)
        const depth = -viewCenter.z
        if (depth + sphere.radius <= 0) continue
        closest = Math.min(closest, depth - sphere.radius)
        farthest = Math.max(farthest, depth + sphere.radius + size * .1)
    }
    const near = camera.isOrthographicCamera ? 0 : Math.max(
        size * 1e-6, distance * .01, Math.min(closest, distance) * .5)
    const far = Math.max(farthest, distance + size)
    if (camera.near !== near || camera.far !== far) {
        camera.near = near
        camera.far = far
        camera.updateProjectionMatrix()
    }
}

function invalidate() {
    if (!frame) frame = requestAnimationFrame(() => {
        frame=0
        updateDepthRange()
        renderer.render(scene,camera)
        drawOverlay()
    })
}
function resize(){
    const ratio=Math.min(devicePixelRatio,2)
    width=Math.max(1,stage.clientWidth)
    height=Math.max(1,stage.clientHeight)
    renderer.setPixelRatio(ratio)
    renderer.setSize(width,height,false)
    overlay.width=width*ratio
    overlay.height=height*ratio
    ctx.setTransform(ratio,0,0,ratio,0,0)
    perspective.aspect=width/height
    const r=size*.56
    Object.assign(ortho,{left:-r*width/height,right:r*width/height,top:r,bottom:-r})
    for(const c of [ortho,perspective]){
        c.updateProjectionMatrix()
    }
    invalidate()
}
function makeControls(){
    controls?.dispose()
    camera=on('ortho')?ortho:perspective
    camera.up.set(0,0,1)
    controls=new OrbitControls(camera,canvas)
    controls.addEventListener('change',invalidate)
    controls.zoomToCursor=true
}
makeControls()
new ResizeObserver(resize).observe(stage)
function orient(which){
    mode=which
    // Match the Z-up default in URDF Visualizer: +X down-left, +Y down-right.
    const d={iso:vec(1,1,1),front:vec(1,0,0),side:vec(0,-1,0),top:vec(0,-.00001,1)}[which]
    const aspect=Math.min(width/height,1)
    const distance=size*.49/(aspect*Math.sin(Math.PI/10))
    camera.position.copy(center).addScaledVector(d.normalize(),distance)
    camera.zoom=aspect
    if(camera===perspective) camera.zoom=1
    camera.updateProjectionMatrix()
    controls.target.copy(center)
    controls.minDistance=.01*size
    controls.maxDistance=100*size
    controls.update()
    invalidate()
}
function release(group){
    group.traverse(o=>{
        o.geometry?.dispose()
        if (o.material) for (const m of [].concat(o.material)) m.dispose()
    })
    group.clear()
}
function fit(){
    const bounds=new T.Box3()
    rig.updateMatrixWorld(true)
    for(const p of parts){
        if(p.visible && p.parent.visible && p.info.kind!=='plane')
            bounds.expandByObject(p)
    }
    if(bounds.isEmpty()) bounds.setFromCenterAndSize(vec(),vec(.4,.4,.4))
    size=Math.max(.001,bounds.getSize(vec()).length())
    center=bounds.getCenter(vec())
    if(grid){scene.remove(grid);release(grid)}
    grid=new T.GridHelper(size*3,30,0x80a0af,0x638090)
    grid.rotation.x=Math.PI/2
    grid.position.set(center.x,center.y,bounds.min.z-size*.004)
    grid.material.transparent=true
    grid.material.opacity=.24
    grid.visible=checked('grid')
    scene.add(grid)
    for(const b of bodies) b.axes.scale.setScalar(size*.098)
    resize()
    orient(mode)
}

function drawOverlay(){
    ctx.clearRect(0,0,width,height)
    if(!model) return
    const screen=p=>{
        const q=p.clone().project(camera)
        return [(q.x+1)*width/2,(1-q.y)*height/2,q.z]
    }
    const line=(a,b,color)=>{
        ctx.strokeStyle=color;ctx.lineWidth=2
        ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.stroke()
    }
    const dot=(x,y,r,color)=>{
        ctx.fillStyle=color
        ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill()
    }
    const text=(s,x,y,c)=>{
        ctx.font='12px monospace';ctx.lineWidth=3;ctx.strokeStyle='#0c1725'
        ctx.strokeText(s,x,y);ctx.fillStyle=c;ctx.fillText(s,x,y)
    }
    const inv=camera.quaternion.clone().invert()
    const a=[width-48,height-48]
    for(const [v,k,c] of [[vec(1),'X','#ff827e'],[vec(0,1),'Y','#66e9a9'],[vec(0,0,1),'Z','#72bcff']]){
        v.applyQuaternion(inv)
        line(a,[a[0]+v.x*26,a[1]-v.y*26],c)
        text(k,a[0]+v.x*36-3,a[1]-v.y*36+4,c)
    }
    if(checked('showLoops')) for(const [i,pair] of anchors.entries()){
        const link=model.loops[i]
        if(!link.active && activeLoop!==i)continue
        if(!link.bodies.every(n=>bodies[n].visible))continue
        const a=screen(vec(...pair.a)),b=screen(vec(...pair.b))
        if(Math.abs(a[2])>1 || Math.abs(b[2])>1)continue
        const focus=activeLoop===i
        const color=link.button.classList.contains('gap')?'#ff9474':'#5ef3cf'
        ctx.save()
        if(activeLoop>=0 && !focus)ctx.globalAlpha=.38
        if(focus){
            ctx.setLineDash([4,4])
            link.bodies.forEach((n,j)=>{
                if(n)line(screen(bodies[n].position),j?b:a,j?'#95baff':'#ffcb77')
            })
            ctx.setLineDash([])
        }
        line(a,b,color)
        for(const [x,y] of [a,b]){
            ctx.beginPath()
            ctx.arc(x,y,focus?9:7,0,2*Math.PI)
            ctx.strokeStyle='#102235';ctx.lineWidth=5;ctx.stroke()
            ctx.strokeStyle=color;ctx.lineWidth=2;ctx.stroke()
            dot(x,y,2.5,color)
        }
        if(focus){
            const label=link.name.slice(0,Math.max(1,Math.floor((width-20)/8)))
            const x=T.MathUtils.clamp(a[0]+12,8,width-label.length*7.4-9)
            text(label,x,a[1]>40?a[1]-26:a[1]+32,color)
        }
        ctx.restore()
    }
    if(checked('labels')) for (const [i,b] of bodies.entries()){
        if(!i || !b.visible)continue
        const [x,y]=screen(b.position)
        text(model.bodies[i].name,x+5,y-6,'#f1f7ff')
    }
    if(on('contacts')) for(const c of contacts){
        if(!c.pair.every(i=>parts[i]?.parent.visible))continue
        const [x,y,z]=screen(vec(...c.pos))
        if(Math.abs(z)>1)continue
        dot(x,y,5,'#1e0c0a')
        dot(x,y,3.5,c.distance<0?'#ff6855':'#fee28a')
    }
    let last, total=0
    for(const p of points){
        const q=p.body.localToWorld(p.local.clone())
        const [x,y]=screen(q)
        if(last){
            const mm=last.distanceTo(q)*1000
            total+=mm
            line(screen(last),[x,y],'#ffc764')
            const mid=screen(last.lerp(q,.5))
            text(mm.toFixed(2)+' mm',mid[0],mid[1]-5,'#ffe9ad')
        }
        dot(x,y,4,'#ffd581')
        last=q
    }
    $('ruler').hidden=!on('measure')
    $('ruler').textContent=(points.length>1?t('length',total.toFixed(2)):t('selectPoints'))+'  ·  '+t('clear')
}

function decode(encoded, format){
    const raw=atob(encoded), bytes=new Uint8Array(raw.length)
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
    return new format(bytes.buffer)
}
function shape(g){
    const [x,y,z]=g.size
    if(g.kind==='mesh'){
        const m=meshes[g.mesh], key=g.collision && m.hull?'hull':'faces'
        if(!m[key+'Geo']){
            const geo=new T.BufferGeometry()
            const {positions, normals, indices} = splitNormals(
                decode(m.vertices,Float32Array), decode(m[key],Uint32Array))
            geo.setAttribute('position',new T.BufferAttribute(positions,3))
            geo.setAttribute('normal',new T.BufferAttribute(normals,3))
            geo.setIndex(new T.BufferAttribute(indices,1))
            m[key+'Geo']=geo
        }
        return m[key+'Geo']
    }
    if(g.kind==='box') return new T.BoxGeometry(2*x,2*y,2*z)
    if(g.kind==='plane') return new T.PlaneGeometry(2*(x||1),2*(y||1))
    if(g.kind==='cylinder')return new T.CylinderGeometry(x,x,2*y,48).rotateX(Math.PI/2)
    if(g.kind==='capsule')return new T.CapsuleGeometry(x,2*y,12,32).rotateX(Math.PI/2)
    if(g.kind==='sphere')return new T.SphereGeometry(x,32,20)
    if(g.kind==='ellipsoid')return new T.SphereGeometry(1,32,20).scale(x,y,z)
    return null
}
function place(o,p,q){
    o.position.fromArray(p)
    o.quaternion.set(q[1],q[2],q[3],q[0])
}
function updateSummary(){
    const warnings=[]
    const missing=new Set(parts.filter(p=>p.unsupported).map(p=>p.info.kind))
    if(missing.size)warnings.push(t('missing',[...missing].join(', ')))
    $('warning').hidden=!warnings.length
    $('warning').textContent=warnings.join(' ')
    $('stats').textContent=['MuJoCo '+model.version,t('bodyCount',bodies.length-1),
        t('colliderCount',model.geoms.filter(g=>g.collision).length)].join('  ·  ')
}
function build(m){
    model=m
    const visual=new Set(m.geoms.filter(g=>!g.collision).map(g=>g.body))
    bodies=m.bodies.map(b=>{
        const group=new T.Group()
        group.axes=new T.AxesHelper(1)
        group.axes.material.depthTest=false
        group.axes.renderOrder=5
        group.add(group.axes)
        if(b.inertia){
            const box=new T.Mesh(new T.BoxGeometry(...b.inertia),
                new T.MeshBasicMaterial({color:0x67d2ff,transparent:true,opacity:.35,depthWrite:false}))
            place(box,b.pos,b.quat)
            group.inertia=box
            group.add(box)
        }
        rig.add(group)
        return group
    })
    parts=m.geoms.map((g,i)=>{
        const geo=shape(g)
        const mesh=new T.Mesh(geo||new T.BufferGeometry(),new T.MeshStandardMaterial({
            side:T.DoubleSide,roughness:.58,metalness:.07
        }))
        mesh.unsupported=!geo
        mesh.info=g
        mesh.index=i
        mesh.art=(!g.collision || !visual.has(g.body)) && g.rgba[3]>0
        mesh.paint=new T.Color().setRGB(...g.rgba.slice(0,3),T.SRGBColorSpace)
        mesh.tint=new T.Color().setHSL((.065+.307*g.body+.013*i)%1,.8,.57)
        place(mesh,g.pos,g.quat)
        bodies[g.body].add(mesh)
        return mesh
    })
    meshes=[]
    updateSummary()
    makeTree()
    makeLoops()
    makeSliders()
    setPose(m)
    refresh()
    fit()
    if(reloadState){
        camera.position.fromArray(reloadState.eye)
        controls.target.fromArray(reloadState.target)
        camera.zoom=reloadState.zoom
        camera.updateProjectionMatrix()
        controls.update()
        for(const j of joints){
            const val=reloadState.q[j.name]
            if(Number.isFinite(val))values[j.id]=T.MathUtils.clamp(val,...j.bounds)
        }
        move()
        reloadState=null
    }
    $('notice').hidden=true
}
function refresh(){
    if(!model)return
    grid && (grid.visible=checked('grid'))
    const linkedBodies=model.loops[activeLoop]?.bodies || []
    bodies.forEach((b,i)=>{
        b.axes.visible=checked('axes') || i===selected
        if(b.inertia)b.inertia.visible=checked('inertia')
        rows[i].row.classList.toggle('chosen',i===selected || linkedBodies.includes(i))
    })
    for(const p of parts){
        const g=p.info, collider=checked('collision')&&g.collision, art=on('visual')&&p.art
        p.visible=collider||art
        const mat=p.material
        mat.wireframe=checked('wire')
        const flat=checked('flat') && g.kind==='mesh'
        if(mat.flatShading!==flat){
            mat.flatShading=flat
            mat.needsUpdate=true
        }
        mat.color.copy(collider?p.tint:p.paint)
        mat.emissive.set(g.body===selected || linkedBodies.includes(g.body)?0x12483e:0)
        mat.opacity=collider?(on('visual')?.48:.87):(checked('collision')?.23:g.rgba[3])
        mat.transparent=mat.opacity<1
        mat.depthWrite=!mat.transparent || !on('visual')
        p.renderOrder=collider?2:1
    }
    invalidate()
}
function select(i,detail=''){
    if(activeLoop>=0){activeLoop=-1;updateLoops()}
    selected=i
    $('selection').hidden=i<0
    if(i>=0){
        const b=model.bodies[i]
        revealBody(i)
        $('selection').textContent=b.name+'  ·  '+(b.mass*1000).toFixed(2)+' g'+(detail?'\n'+detail:'')
    }
    refresh()
}
// Keep the mounting hierarchy separate from the scene graph. MuJoCo supplies
// world poses, and folding a branch must not change its geometry or visibility.
let folded=new Set(), searchFolded=new Set()
const folds=()=>$('filter').value.trim()?searchFolded:folded
function updateTree(){
    if(!model || !rows.length)return
    const query=$('filter').value.trim().toLowerCase()
    const closed=folds()
    let expandable=0, collapsed=0, matches=0
    // MuJoCo numbers parents before their children. Visit leaves first so that
    // a matching descendant keeps the entire path to its root visible.
    for(let i=rows.length-1;i>=0;i--){
        const {item,row,name,group,children,toggle}=rows[i]
        if(!item.parentNode)continue
        const match=name.toLowerCase().includes(query)
        const branch=children.some(n=>!rows[n].item.hidden)
        item.hidden=!match && !branch
        row.classList.toggle('match',!!query && match)
        if(match)matches++
        if(!toggle)continue
        toggle.hidden=!branch
        group.hidden=!branch || closed.has(i)
        if(branch){
            expandable++
            if(group.hidden)collapsed++
            toggle.setAttribute('aria-expanded',String(!group.hidden))
            toggle.title=t(group.hidden?'expandBody':'collapseBody',name)
            toggle.setAttribute('aria-label',toggle.title)
        }
    }
    $('noBodies').hidden=!!matches || !query
    $('expandTree').disabled=!collapsed
    $('collapseTree').disabled=expandable===collapsed
}
function revealBody(i){
    if(rows[i].item.hidden){
        $('filter').value=''
        updateTree()
    }
    let changed=false
    for(let n=rows[i].parent;n>=0;n=rows[n].parent){
        if(folds().delete(n))changed=true
    }
    if(changed)updateTree()
    if(!panel.hidden && $('tree').closest('details').open)
        rows[i].row.scrollIntoView({block:'nearest',inline:'nearest'})
}
function makeTree(){
    $('tree').replaceChildren()
    const showWorld=model.geoms.some(g=>g.body===0)
    $('nb').textContent=bodies.length-(showWorld?0:1)
    folded=new Set()
    searchFolded=new Set()
    rows=model.bodies.map((b,i)=>{
        const item=el('li'), row=el('div',null,'row'), group=el('ul')
        const check=el('input'), tag=el('button',b.name,'bodyName')
        check.type='checkbox'
        check.checked=true
        check.setAttribute('aria-label',b.name)
        check.onchange=()=>{
            const pending=[i]
            while(pending.length){
                const n=pending.pop()
                bodies[n].visible=rows[n].check.checked=check.checked
                if(checked('branch'))pending.push(...rows[n].children)
            }
            invalidate()
        }
        tag.title=b.name
        tag.onclick=()=>select(selected===i?-1:i)
        row.append(check,tag)
        item.append(row)
        const parent=i && (b.parent || showWorld)?b.parent:-1
        return {item,row,group,check,name:b.name,parent,children:[]}
    })
    rows.forEach(({item,parent},i)=>{
        if(!i && !showWorld)return
        if(parent<0)$('tree').append(item)
        else{
            rows[parent].children.push(i)
            rows[parent].group.append(item)
        }
    })
    rows.forEach((node,i)=>{
        if(!node.children.length)return
        const button=el('button',null,'disclosure')
        node.toggle=button
        node.group.id='children-'+i
        button.setAttribute('aria-controls',node.group.id)
        button.onclick=()=>{
            const closed=folds()
            if(closed.has(i))closed.delete(i)
            else closed.add(i)
            updateTree()
        }
        node.row.prepend(button)
        node.item.append(node.group)
        if(reloadState?.folded.has(node.name))folded.add(i)
    })
    updateTree()
}
$('filter').oninput=()=>{searchFolded.clear();updateTree()}
$('expandTree').onclick=()=>{folds().clear();updateTree()}
$('collapseTree').onclick=()=>{
    const closed=folds()
    rows.forEach((node,i)=>{if(node.toggle && !node.item.hidden)closed.add(i)})
    updateTree()
}
// Loop edges belong to the constraint graph, not the parent/child body tree.
let activeLoop=-1, anchors=[], closure='', revision=0
function chooseLoop(i){
    activeLoop=activeLoop===i?-1:i
    selected=-1
    $('selection').hidden=true
    if(activeLoop>=0){
        if(model.loops[i].bodies.some(n=>rows[n].item.hidden))$('filter').value=''
        for(const n of model.loops[i].bodies){
            for(let p=rows[n].parent;p>=0;p=rows[p].parent)folds().delete(p)
        }
        updateTree()
    }
    updateLoops()
    refresh()
}
function makeLoops(){
    $('loopList').replaceChildren()
    $('loopGroup').hidden=!model.loops.length
    $('nl').textContent=model.loops.length
    $('solve').disabled=!model.loops.some(l=>l.active)
    model.loops.forEach((link,i)=>{
        const pair=link.bodies.map(n=>model.bodies[n].name).join(' ↔ ')
        const button=el('button',null,'loopCard')
        button.append(el('span',link.kind+' · '+link.name),el('b',pair),el('output'))
        button.onclick=()=>chooseLoop(i)
        $('loopList').append(button)
        link.button=button
        for(const n of new Set(link.bodies)){
            const edge=el('button','↔','loopEdge')
            edge.title=link.name+' · '+pair
            edge.setAttribute('aria-label',edge.title)
            edge.onclick=()=>chooseLoop(i)
            rows[n].row.append(edge)
        }
    })
}
function updateLoops(){
    if(!model)return
    model.loops.forEach((link,i)=>{
        const data=anchors[i]
        if(!data)return
        const gap=(data.gap*1000).toFixed(4)+' mm'
        const angle=data.angle==null?'':' · '+T.MathUtils.radToDeg(data.angle).toFixed(4)+'°'
        const ok=data.gap<=1e-7 && (data.angle==null || data.angle<=2.1e-7)
        link.button.classList.toggle('gap',link.active && !ok)
        link.button.setAttribute('aria-pressed',String(activeLoop===i))
        link.button.lastChild.textContent=(link.active?t(ok?'closed':'gap'):t('inactive'))+' · '+gap+angle
    })
    const warning=closure==='open' || closure==='blocked'
    $('loopNotice').hidden=!warning
    $('loopNotice').textContent=warning?t(closure):''
}
function move(driver=null){
    post({type:'pose',values,linked:checked('link'),solve:checked('solve'),driver,revision:++revision})
}

function makeSliders(){
    $('jointList').replaceChildren()
    $('nj').textContent=model.joints.length
    $('reset').hidden=!model.joints.length
    if(!model.joints.length)$('jointList').append(el('div',t('noJoints'),'empty'))
    joints=model.joints.map(j=>{
        const scale=j.angle?180/Math.PI:1000
        const range=el('input'), num=el('input'), block=el('div',null,'joint'), title=el('div')
        const name=el('span',j.name)
        name.title=j.name
        name.onclick=()=>select(j.body)
        const locked=checked('link') && j.driver!==undefined
        if(locked){
            name.textContent='↳ '+j.name
            name.title+='  ·  '+(j.driver===-1?t('fixed'):t('follower',model.joints.find(k=>k.id===j.driver)?.name))
            block.classList.add('locked')
        }
        range.type='range'
        num.type='number'
        for(const input of [range,num]){
            input.min=j.bounds[0]*scale
            input.max=j.bounds[1]*scale
            input.step='any'
            input.disabled=locked
            input.setAttribute('aria-label',j.name)
        }
        const update=q=>{
            range.value=q*scale
            if(document.activeElement!==num)num.value=Number((q*scale).toFixed(3))
        }
        const apply=q=>{
            if(!Number.isFinite(q))return
            values[j.id]=T.MathUtils.clamp(q,...j.bounds)
            update(values[j.id])
            move(j.id)
        }
        values[j.id]??=j.start
        range.oninput=()=>apply(range.valueAsNumber/scale)
        num.onchange=()=>{apply(num.valueAsNumber/scale);num.blur();update(values[j.id])}
        title.append(name,num,el('small',j.angle?'°':'mm'))
        block.append(title,range)
        $('jointList').append(block)
        update(values[j.id])
        return {...j,update,apply,locked}
    })
}
function updateDepth(){
    $('depth').textContent=contacts.length ? t('contactCount',contactCount)+'  ·  '+
        t('maxDepth',Math.max(0,-1000*contacts[0].distance).toFixed(3)) : t('noContact')
}
function setPose(data){
    for(const [i,pose] of data.poses.entries())place(bodies[i],pose,pose.slice(3))
    rig.updateMatrixWorld(true)
    anchors=data.anchors
    closure=data.closure
    updateLoops()
    // A queued drag can supersede the response in flight. Do not overwrite
    // newer input with an old value while the worker is catching up.
    const current=data.revision==null || data.revision===revision
    for(const j of joints)if(current && (j.locked || model.loops.length)){
        values[j.id]=data.q[j.id]
        j.update(data.q[j.id])
    }
    contacts=data.contacts
    $('nc').textContent=data.count
    contactCount=data.count
    updateDepth()
    if($('contactList').open)renderPairs()
    invalidate()
}
function renderPairs(){
    $('pairs').replaceChildren()
    for(const c of contacts){
        const [a,b]=c.pair.map(i=>parts[i].info)
        const title=g=>model.bodies[g.body].name+' / '+g.name
        const btn=el('button',title(a)+' ↔ '+title(b)+'  ·  '+(c.distance*1000).toFixed(3)+' mm')
        btn.onclick=()=>{select(a.body,title(a)+' ↔ '+title(b));controls.target.fromArray(c.pos);controls.update()}
        $('pairs').append(btn)
    }
}

const ray=new T.Raycaster()
function hit(e){
    const rect=canvas.getBoundingClientRect()
    ray.setFromCamera(new T.Vector2(2*(e.clientX-rect.left)/width-1,1-2*(e.clientY-rect.top)/height),camera)
    return ray.intersectObjects(parts.filter(p=>p.visible && p.parent.visible),false)[0]
}
canvas.addEventListener('pointerdown',e=>{
    if(!model || e.button!==0)return
    start=[e.clientX,e.clientY]
    const h=hit(e)
    if(!h || on('measure') || e.shiftKey)return
    const i=h.object.info.body
    const j=joints.find(a=>a.body===i)
    if(!j)return
    const driver=j.locked?joints.find(a=>a.id===j.driver):j
    if(!driver || driver.locked)return
    const axis=vec(...j.axis).applyQuaternion(bodies[i].quaternion)
    const anchor=bodies[i].localToWorld(vec(...j.anchor))
    const p=h.point.clone()
    const v=j.angle?axis.cross(p.clone().sub(anchor)):axis
    const a=p.clone().project(camera)
    const delta=p.addScaledVector(v,.001).project(camera).sub(a)
    const dx=delta.x*width*500,dy=-delta.y*height*500
    if(dx*dx+dy*dy<4)return
    drag={driver,dx,dy,q:values[driver.id],factor:j.locked?j.polynomial[1]||1:1}
    controls.enabled=false
    canvas.setPointerCapture(e.pointerId)
},true)
canvas.addEventListener('pointermove',e=>{
    if(!drag || !start)return
    const {driver,dx,dy,q,factor}=drag
    driver.apply(q+((e.clientX-start[0])*dx+(e.clientY-start[1])*dy)/((dx*dx+dy*dy)*factor))
})
canvas.addEventListener('pointercancel',()=>{start=drag=null; controls.enabled=true})
canvas.addEventListener('pointerup',e=>{
    controls.enabled=true
    drag=null
    const orig=start
    start=null
    if(!orig || !model || Math.hypot(e.clientX-orig[0],e.clientY-orig[1])>4)return
    const h=hit(e)
    if(!h)return select(-1)
    const g=h.object.info
    if(on('measure')){
        const b=bodies[g.body]
        points.push({body:b,local:b.worldToLocal(h.point.clone())})
        invalidate()
    }else{
        const detail=g.name+'  ·  '+g.kind+(g.kind==='box'?'  '+g.size.map(x=>(2000*x).toFixed(2)).join(' × ')+' mm':'')
        select(g.body,detail)
    }
})
$('menu').onclick=()=>{panel.hidden=!panel.hidden}
$('all').onclick=()=>{bodies.forEach((b,i)=>{b.visible=true;rows[i].check.checked=true});select(-1)}
$('solve').onchange=()=>{if(model)move()}
$('showLoops').onchange=invalidate
$('reload').onclick=()=>post({type:'reload'})
$('fit').onclick=()=>{if(model)fit()}
$('reset').onclick=()=>{for(const j of joints){values[j.id]=j.start;j.update(j.start)};move()}
$('contactList').ontoggle=()=>{if(model)renderPairs()}
for(const k of ['front','side','top','iso'])$(k).onclick=()=>orient(k)
$('ortho').onclick=()=>{toggle('ortho');makeControls();orient(mode)}
for(const k of ['collision','axes','inertia','wire','flat','grid','labels','branch','link']) $(k).onchange=()=>{
    remember()
    if(k==='link' && model){makeSliders();move()}
    refresh()
}
for(const k of ['visual','contacts','measure']) $(k).onclick=()=>{
    toggle(k)
    if(k==='contacts')$('contactList').open=on(k)
    if(k==='measure')points=[]
    refresh()
}
window.addEventListener('keydown',e=>{
    if(e.target.matches('input:not([type=checkbox])')||e.ctrlKey||e.metaKey||e.altKey)return
    const k={v:'visual',c:'collision',f:'fit'}[e.key.toLowerCase()]
    if(k)$(k).click()
    if(e.key==='Escape'){
        if(on('measure'))$('measure').click()
        select(-1)
    }
})
function showNotice(info){
    notice=info
    $('notice').hidden=false
    $('notice').textContent=[t(info.key || 'failed',info.name),info.message].filter(Boolean).join('\n')
}
window.addEventListener('message',({data:m})=>{
    try{
        if(m.type==='language'){
            if(language!==m.language)updateLanguage(m.language)
            return
        }
        if(m.type==='loading'){
            if(model)reloadState={folded:new Set([...folded].map(i=>rows[i].name)),eye:camera.position.toArray(),target:controls.target.toArray(),zoom:camera.zoom,
                q:Object.fromEntries(joints.map(j=>[j.name,values[j.id]]))}
            id=m.id
            model=drag=start=null
            controls.enabled=true
            points=[]; contacts=[]; parts=[]; bodies=[]; rows=[]; joints=[]; meshes=[]; values={}; selected=-1
            release(rig)
            anchors=[]; closure=''; activeLoop=-1; revision=0
            $('loopGroup').hidden=true
            $('loopList').replaceChildren()
            $('noBodies').hidden=true
            $('selection').hidden=true
            $('name').textContent=m.name
            $('name').title=m.name
            for(const k of ['stats','depth','tree','jointList','pairs','nb','nj','nc','warning'])$(k).replaceChildren()
            showNotice({key:'loading',name:m.name})
            invalidate()
        }
        if(m.id!==id)return
        if(m.type==='mesh')meshes[m.index]=m
        if(m.type==='model')build(m)
        if(m.type==='pose' && model)setPose(m)
        if(m.type==='error')showNotice(m)
    }catch(e){showNotice({message:e.message});console.error(e)}
})
updateLanguage(language)
resize()
post({type:'ready'})
