import { ViewerError } from '../i18n.js'
import type { Point, Vec } from '../model.js'
import type { View } from './camera.js'
import { center, corners, cross, dot, scale, sub, unit } from './coords3d.js'
import type { Bounds3 } from './coords3d.js'
import { vertexFloats } from './glb.js'
import type { Batch, GlbScene, Material } from './glb.js'
import { attribute, Resources } from './gpu.js'
import type { GL, Program } from './gpu.js'

export type SurfaceDraw = {
  vao: WebGLVertexArrayObject, count: number, indexed: boolean, material: Material, at: Vec
}

const sun = unit([0.53, 1, 0.37])

function lightMatrix(bounds: Bounds3) {
  const origin = center(bounds)
  const right = unit(cross([0, 1, 0], sun)), up = cross(sun, right)
  const points = corners(bounds).map(p => sub(p, origin))
  const project = (axis: Vec) => scale(axis, 0.98 / Math.max(1, ...points.map(p => Math.abs(dot(axis, p)))))
  const x = project(right), y = project(up), z = project(scale(sun, -1))
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
    -dot(x, origin), -dot(y, origin), -dot(z, origin), 1])
}

export class Architecture {
  readonly opaque: SurfaceDraw[] = []
  readonly transparent: SurfaceDraw[] = []
  private resources: Resources
  private light: Float32Array
  private depth: WebGLTexture
  private shadowSize: number
  private levels: Point = [-1e20, 1e20]

  constructor(private gl: GL, readonly scene: GlbScene, shadow: Program, levels: Point) {
    this.resources = new Resources(gl)
    this.light = lightMatrix(scene.bounds)
    this.shadowSize = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE))
    try {
      for (const b of scene.batches) {
        const group = b.material.alphaMode === 'BLEND' ? this.transparent : this.opaque
        group.push(this.upload(b))
      }
      this.depth = this.shadowTexture()
      this.setLevels(shadow, levels)
    } catch (error) {
      this.dispose()
      throw error
    } finally {
      gl.bindVertexArray(null)
    }
  }

  dispose() { this.resources.dispose() }

  private upload(batch: Batch): SurfaceDraw {
    const { gl, resources } = this
    const vao = resources.vao()
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, resources.buffer())
    gl.bufferData(gl.ARRAY_BUFFER, batch.vertices, gl.STATIC_DRAW)
    attribute(gl, 0, 3, vertexFloats, 0)
    attribute(gl, 1, 3, vertexFloats, 3)
    attribute(gl, 2, 4, vertexFloats, 6)
    if (batch.indices) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, resources.buffer())
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, batch.indices, gl.STATIC_DRAW)
    }
    return { vao, indexed: !!batch.indices, count: batch.indices?.length ?? batch.vertices.length / vertexFloats,
      at: center(batch.bounds), material: batch.material }
  }

  private shadowTexture() {
    const { gl } = this
    const texture = this.resources.texture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL)
    gl.bindTexture(gl.TEXTURE_2D, null)
    return texture
  }

  /** Refresh only the depth pass on a floor change. Large static meshes and
   * their shadow texture stay resident while the user changes floors. */
  setLevels(program: Program, levels: Point) {
    const { gl } = this
    const framebuffer = gl.createFramebuffer()
    if (!framebuffer) throw new ViewerError('map3dGpu')
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.depth, 0)
      gl.drawBuffers([gl.NONE])
      gl.readBuffer(gl.NONE)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new ViewerError('map3dGpu')
      gl.viewport(0, 0, this.shadowSize, this.shadowSize)
      gl.enable(gl.DEPTH_TEST)
      gl.depthMask(true)
      gl.clear(gl.DEPTH_BUFFER_BIT)
      gl.useProgram(program.handle)
      gl.uniformMatrix4fv(program.uniforms.view, false, this.light)
      gl.uniform2fv(program.uniforms.levels, levels)
      for (const surface of this.opaque) this.draw(program, surface)
      if (gl.getError() !== gl.NO_ERROR) throw new ViewerError('map3dGpu')
      this.levels = levels
    } finally {
      gl.bindVertexArray(null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.disable(gl.CULL_FACE)
      gl.deleteFramebuffer(framebuffer)
    }
  }

  use({ handle, uniforms: u }: Program, view: View, matrix: Float32Array, cut: boolean) {
    const { gl } = this
    gl.useProgram(handle)
    gl.uniformMatrix4fv(u.view, false, matrix)
    gl.uniformMatrix4fv(u.light, false, this.light)
    gl.uniform3fv(u.eye, view.eye)
    gl.uniform3fv(u.sun, sun)
    gl.uniform1f(u.floorY, Math.max(this.scene.bounds.min[1], this.levels[0]))
    gl.uniform2fv(u.levels, cut ? this.levels : [-1e20, 1e20])
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.depth)
    gl.uniform1i(u.depth, 0)
  }

  draw({ uniforms: u }: Program, { vao, count, indexed, material }: SurfaceDraw) {
    const { gl } = this
    if (material.doubleSided) gl.disable(gl.CULL_FACE)
    else gl.enable(gl.CULL_FACE)
    gl.bindVertexArray(vao)
    gl.uniform4fv(u.factor, material.baseColorFactor)
    gl.uniform1f(u.cutoff, material.alphaMode === 'MASK' ? material.alphaCutoff : -1)
    if (u.blend) gl.uniform1i(u.blend, Number(material.alphaMode === 'BLEND'))
    if (indexed) gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0)
    else gl.drawArrays(gl.TRIANGLES, 0, count)
  }
}
