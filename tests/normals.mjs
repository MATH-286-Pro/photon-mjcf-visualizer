import assert from 'node:assert/strict'
import { splitNormals } from '../normals.mjs'

const p = new Float32Array([0,0,0, 2,0,0, 0,1,0, 0,0,1, 2,1,0])
const f = new Uint32Array([0,1,2, 1,4,2, 1,0,3])
const mesh = splitNormals(p,f)
assert.equal(mesh.positions.length / 3,7)
for (const [i,v] of f.entries()) {
    const j=3*mesh.indices[i]
    assert.deepEqual(mesh.positions.slice(j,j+3),p.slice(v*3,v*3+3))
    assert.deepEqual([...mesh.normals.slice(j,j+3)],i<6?[0,0,1]:[0,1,0])
}
// A shallow bend still shares the edge. Tiny and collapsed triangles must
// not propagate invalid values into the other faces.
p[11]=.1
p[10]=-1
const bend=splitNormals(p,new Uint32Array([...f,0,0,2]))
assert.equal(bend.indices[1],bend.indices[6])
assert.equal(bend.indices[0],bend.indices[7])
assert(bend.normals.every(Number.isFinite))
assert(bend.normals[1]>0 && bend.normals[2]>.99)
console.log('PASS sharp edges, coplanar faces, smooth bends and degenerates')
