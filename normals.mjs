// MuJoCo welds STL positions. Keep smooth shading within a surface but split
// each indexed vertex at sharp CAD edges, e.g. the rim of a counterbore.
// Separate buffers are for rendering only. Do not weld nearby positions.
export function splitNormals(positions, triangles, creaseDegrees = 30) {
    const threshold = Math.cos(creaseDegrees * Math.PI / 180)
    const first = new Int32Array(positions.length / 3).fill(-1)
    const next = new Int32Array(triangles.length)
    const normals = new Float32Array(3 * triangles.length)
    const vertices = new Float32Array(3 * triangles.length)
    const indices = new Uint32Array(triangles.length)
    let count = 0

    // Use the corner angle as the weight. A large skinny triangle must not
    // tilt the lighting on a circular surface just because its far edge is long.
    function corner(k, x, y, z, weight) {
        const v = triangles[k]
        let j = first[v]
        while (j !== -1) {
            const a = normals[3*j], b = normals[3*j+1], c = normals[3*j+2]
            if (a*x + b*y + c*z >= threshold * Math.sqrt(a*a + b*b + c*c)) break
            j = next[j]
        }
        if (j === -1) {
            j = count++
            next[j] = first[v]
            first[v] = j
            for (let t=0; t<3; t++) vertices[3*j+t] = positions[3*v+t]
        }
        indices[k] = j
        normals[3*j] += weight*x
        normals[3*j+1] += weight*y
        normals[3*j+2] += weight*z
    }

    for (let k=0; k<triangles.length; k+=3) {
        const a=3*triangles[k], b=3*triangles[k+1], c=3*triangles[k+2]
        const ux=positions[b]-positions[a], uy=positions[b+1]-positions[a+1], uz=positions[b+2]-positions[a+2]
        const vx=positions[c]-positions[a], vy=positions[c+1]-positions[a+1], vz=positions[c+2]-positions[a+2]
        const nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx
        const len=Math.sqrt(nx*nx+ny*ny+nz*nz)
        if (!len) {
            for (let i=k; i<k+3; i++) corner(i,0,0,0,0)
            continue
        }
        const x=nx/len, y=ny/len, z=nz/len
        const dot=ux*vx+uy*vy+uz*vz
        const alpha=Math.atan2(len,dot)
        const beta=Math.atan2(len,ux*ux+uy*uy+uz*uz-dot)
        corner(k,x,y,z,alpha)
        corner(k+1,x,y,z,beta)
        corner(k+2,x,y,z,Math.max(0,Math.PI-alpha-beta))
    }
    for (let k=0; k<3*count; k+=3) {
        const s=Math.hypot(normals[k],normals[k+1],normals[k+2]) || 1
        for (let t=k; t<k+3; t++) normals[t]/=s
    }
    return {positions:vertices.slice(0,3*count), normals:normals.slice(0,3*count), indices}
}
