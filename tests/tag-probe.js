// Appended to viewer.js by the browser test only. Compare rendered tag pixels
// with ray intersections on the black relief, independent of depth buffering.
window.sampleTags = async ([x,y,z]) => {
    // Let the panel resize and its ResizeObserver finish before positioning.
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
    controls.target.set(.026,0,-.003)
    camera.position.set(x,y,z).add(controls.target)
    controls.update()
    invalidate()
    await new Promise(resolve=>requestAnimationFrame(resolve))
    renderer.render(scene,camera)
    const gl=renderer.getContext()
    const pixels=new Uint8Array(width*height*4)
    gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
    const results=[]
    for (const b of bodies) {
        const tiles=parts.filter(p=>p.parent===b && p.info.name.endsWith('_tag_black'))
        if (!tiles.length) continue
        let misses=0, samples=0
        // Specialist's 9x9 cells have 2 mm pitch. Keep samples away from
        // antialiased boundaries and cover multiple scanlines per cell.
        for(let i=-4;i<=4;i++) for(let j=-4;j<=4;j++){
            const origin=b.localToWorld(vec(i*.002,j*.002,.00035))
            const ray=new T.Raycaster(origin,vec(0,0,-1))
            const dark=ray.intersectObjects(tiles,false).length>0
            for(let u=-2;u<=2;u++) for(let v=-2;v<=2;v++){
                const p=vec(i*.002+u*.00018,j*.002+v*.00018,.00015)
                const ndc=b.localToWorld(p).project(camera)
                const col=Math.floor((1+ndc.x)*width/2)
                const row=Math.floor((1+ndc.y)*height/2)
                const green=pixels[4*(col+row*width)+1]
                if (green===undefined || (green<140)!==dark) misses++
                samples++
            }
        }
        results.push({name:tiles[0].info.name,misses,samples})
    }
    return results
}
